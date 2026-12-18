/*
  gps_detail_s3.ino — เช็ก GPS M8N แบบละเอียด (ESP32-S3)
  ---------------------------------------------------------------
  การต่อสาย (ESP32-S3-DevKitC-1):
     M8N VCC -> ESP32-S3 5V (หรือ 3V3)
     M8N GND -> ESP32-S3 GND
     M8N TX  -> ESP32-S3 GPIO18   (ESP รับ)   <-- เปลี่ยนได้ที่ PIN_RX
     M8N RX  -> ESP32-S3 GPIO17   (ESP ส่ง)   <-- เปลี่ยนได้ที่ PIN_TX

  ** ถ้าจะใช้ขา 13/15 เหมือนตัวเก่า: แก้ PIN_RX=13, PIN_TX=15 **

  ตั้งบอร์ดใน Arduino IDE:
     Board: "ESP32S3 Dev Module"
     USB CDC On Boot: "Enabled"   (ไม่งั้น Serial Monitor อาจไม่ขึ้น)
  Serial Monitor = 115200
  ต้องมีไลบรารี TinyGPSPlus

  อ่านผล:
   - เห็น "ดิบ: $GP..." ไหลมา = GPS ส่งข้อมูลแล้ว ✅
   - "ไบต์/วินาที = 0" ตลอด = ยังไม่มีข้อมูล (ไฟ/สาย TX)
   - "fix = ได้แล้ว" + พิกัด = ใช้งานได้จริง 🎉
*/

#include <TinyGPSPlus.h>
#include <HardwareSerial.h>

TinyGPSPlus gps;
HardwareSerial GPS(1);          // UART1 (S3 แนะนำใช้ UART1/2 กับขาอิสระ)

const int   PIN_RX   = 18;      // ESP รับ  <- M8N TX
const int   PIN_TX   = 17;      // ESP ส่ง  -> M8N RX
const long  GPS_BAUD = 9600;    // M8N ปกติ 9600

// ---- ตัวนับ ----
unsigned long lastReport = 0;
unsigned long bytesThisSec = 0;
unsigned long totalBytes   = 0;
unsigned long sentences    = 0;
unsigned long cntGGA=0, cntRMC=0, cntGSV=0, cntGSA=0, cntGLL=0, cntVTG=0, cntTXT=0, cntOther=0;

char   line[120];
uint8_t lineLen = 0;

void classify(const char* s) {
  if      (strstr(s, "GGA")) cntGGA++;
  else if (strstr(s, "RMC")) cntRMC++;
  else if (strstr(s, "GSV")) cntGSV++;
  else if (strstr(s, "GSA")) cntGSA++;
  else if (strstr(s, "GLL")) cntGLL++;
  else if (strstr(s, "VTG")) cntVTG++;
  else if (strstr(s, "TXT")) cntTXT++;
  else                       cntOther++;
}

void setup() {
  Serial.begin(115200);
  delay(600);
  Serial.println();
  Serial.println("==================================================");
  Serial.print  ("  gps_detail_s3 : เช็ก M8N (RX=");
  Serial.print(PIN_RX); Serial.print(", TX="); Serial.print(PIN_TX); Serial.println(")");
  Serial.println("  GPS 9600 baud | Serial Monitor 115200");
  Serial.println("==================================================");
  Serial.println("กำลังรอข้อมูลจาก GPS ... (ครั้งแรกจับดาวอาจ 30 วิ - 2 นาที)");
  Serial.println("แนะนำ: เอาเสาอากาศ GPS ไว้ใกล้หน้าต่าง/กลางแจ้ง");
  Serial.println();

  GPS.begin(GPS_BAUD, SERIAL_8N1, PIN_RX, PIN_TX);
  lastReport = millis();
}

void loop() {
  while (GPS.available()) {
    char c = GPS.read();
    bytesThisSec++;
    totalBytes++;
    gps.encode(c);

    if (c == '\n' || c == '\r') {
      if (lineLen > 0) {
        line[lineLen] = '\0';
        if (line[0] == '$') {
          sentences++;
          classify(line);
          Serial.print("ดิบ: ");
          Serial.println(line);
        }
        lineLen = 0;
      }
    } else if (lineLen < sizeof(line) - 1) {
      line[lineLen++] = c;
    }
  }

  if (millis() - lastReport >= 1000) {
    lastReport = millis();

    Serial.println("--------------------------------------------------");
    Serial.print("ไบต์/วินาที = ");
    Serial.print(bytesThisSec);
    Serial.print("  | รวมทั้งหมด = ");
    Serial.print(totalBytes);
    Serial.print(" ไบต์ | ประโยค NMEA = ");
    Serial.println(sentences);

    if (bytesThisSec == 0 && totalBytes == 0) {
      Serial.println("  ! ยังไม่ได้รับข้อมูลเลย => เช็กไฟ M8N (LED ติด?) และสาย TX->GPIO18");
    } else {
      Serial.print("  ชนิด: GGA="); Serial.print(cntGGA);
      Serial.print(" RMC=");        Serial.print(cntRMC);
      Serial.print(" GSV=");        Serial.print(cntGSV);
      Serial.print(" GSA=");        Serial.print(cntGSA);
      Serial.print(" GLL=");        Serial.print(cntGLL);
      Serial.print(" VTG=");        Serial.print(cntVTG);
      Serial.print(" TXT=");        Serial.print(cntTXT);
      Serial.print(" อื่นๆ=");       Serial.println(cntOther);

      Serial.print("  ดาวที่ใช้ (ใน fix) = ");
      if (gps.satellites.isValid()) Serial.print(gps.satellites.value());
      else                          Serial.print("-");
      Serial.print(" | HDOP = ");
      if (gps.hdop.isValid())       Serial.println(gps.hdop.hdop(), 1);
      else                          Serial.println("-");

      if (gps.location.isValid()) {
        Serial.print("  ✅ fix = ได้แล้ว! lat=");
        Serial.print(gps.location.lat(), 6);
        Serial.print(" lng=");
        Serial.print(gps.location.lng(), 6);
        if (gps.altitude.isValid()) {
          Serial.print(" | สูง ");
          Serial.print(gps.altitude.meters(), 0);
          Serial.print(" ม.");
        }
        Serial.println();
      } else {
        Serial.print("  ⏳ fix = ยังไม่ได้ (กำลังจับดาว... แกะได้ ");
        Serial.print(gps.charsProcessed());
        Serial.println(" ตัวอักษร)");
      }

      if (gps.date.isValid() && gps.time.isValid()) {
        char buf[48];
        snprintf(buf, sizeof(buf), "  เวลา UTC = %04d-%02d-%02d %02d:%02d:%02d (ไทย +7)",
                 gps.date.year(), gps.date.month(), gps.date.day(),
                 gps.time.hour(), gps.time.minute(), gps.time.second());
        Serial.println(buf);
      }

      if (totalBytes > 200 && gps.charsProcessed() < 10) {
        Serial.println("  ⚠️ มีไบต์แต่ไม่เป็น NMEA — ลองแก้ GPS_BAUD เป็น 38400 แล้วอัปโหลดใหม่");
      }
    }

    bytesThisSec = 0;
  }
}
