/*
  gps_detail.ino — เช็ก GPS M8N แบบละเอียด (ESP32)
  ---------------------------------------------------------------
  การต่อสาย (ยืนยันแล้วว่าถูก):
     M8N VCC -> ESP32 VIN (5V)
     M8N GND -> ESP32 GND
     M8N TX  -> ESP32 GPIO13   (ESP รับ)
     M8N RX  -> ESP32 GPIO15   (ESP ส่ง)

  Serial Monitor = 115200
  โค้ดนี้ตั้ง GPS ไว้ที่ 9600 (ค่ามาตรฐาน M8N)

  ต้องมีไลบรารี TinyGPSPlus (Sketch > Include Library > Manage Libraries > ค้น "TinyGPSPlus")

  อ่านผล:
   - เห็น "ดิบ:" ตามด้วยบรรทัด $GPGGA,$GPRMC,$GPGSV ... = GPS ส่งข้อมูลมาแล้ว ✅
   - "ดาวที่เห็น" ค่อย ๆ เพิ่ม = เสาอากาศเริ่มจับดาว
   - "fix = ได้แล้ว" + มีพิกัด = ใช้งานได้จริง 🎉
   - ถ้า "ไบต์/วินาที = 0" ตลอด = ยังไม่มีข้อมูล (ไฟ/สาย TX)
*/

#include <TinyGPSPlus.h>
#include <HardwareSerial.h>

TinyGPSPlus gps;
HardwareSerial GPS(2);          // UART2

const int   PIN_RX   = 13;      // ESP รับ  <- M8N TX
const int   PIN_TX   = 15;      // ESP ส่ง  -> M8N RX
const long  GPS_BAUD = 9600;    // M8N ปกติ 9600

// ---- ตัวนับ ----
unsigned long lastReport = 0;
unsigned long bytesThisSec = 0;
unsigned long totalBytes   = 0;
unsigned long sentences    = 0;     // ประโยค NMEA ที่จบสมบูรณ์
unsigned long cntGGA=0, cntRMC=0, cntGSV=0, cntGSA=0, cntGLL=0, cntVTG=0, cntTXT=0, cntOther=0;

// ---- สร้างบรรทัด NMEA ทีละตัว เพื่อโชว์ดิบ + แยกชนิด ----
char   line[120];
uint8_t lineLen = 0;

void classify(const char* s) {
  // s ขึ้นต้นด้วย '$' เช่น $GPGGA / $GNRMC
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
  delay(400);
  Serial.println();
  Serial.println("==================================================");
  Serial.println("  gps_detail : เช็ก M8N ละเอียด (RX=13, TX=15)");
  Serial.println("  GPS 9600 baud | Serial Monitor 115200");
  Serial.println("==================================================");
  Serial.println("กำลังรอข้อมูลจาก GPS ... (ครั้งแรกจับดาวอาจ 30 วิ - 2 นาที)");
  Serial.println("แนะนำ: เอาเสาอากาศ GPS ไว้ใกล้หน้าต่าง/กลางแจ้ง");
  Serial.println();

  GPS.begin(GPS_BAUD, SERIAL_8N1, PIN_RX, PIN_TX);
  lastReport = millis();
}

void loop() {
  // 1) อ่านทุกไบต์ที่เข้ามา
  while (GPS.available()) {
    char c = GPS.read();
    bytesThisSec++;
    totalBytes++;

    gps.encode(c);          // ป้อนให้ TinyGPS แกะ

    // เก็บเป็นบรรทัดเพื่อโชว์ดิบ + แยกชนิด
    if (c == '\n' || c == '\r') {
      if (lineLen > 0) {
        line[lineLen] = '\0';
        if (line[0] == '$') {
          sentences++;
          classify(line);
          Serial.print("ดิบ: ");
          Serial.println(line);     // โชว์ NMEA จริง
        }
        lineLen = 0;
      }
    } else if (lineLen < sizeof(line) - 1) {
      line[lineLen++] = c;
    }
  }

  // 2) รายงานสรุปทุก 1 วินาที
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
      Serial.println("  ! ยังไม่ได้รับข้อมูลเลย => เช็กไฟ M8N (LED ติด?) และสาย TX->GPIO13");
    } else {
      // แยกชนิดประโยค
      Serial.print("  ชนิด: GGA="); Serial.print(cntGGA);
      Serial.print(" RMC=");        Serial.print(cntRMC);
      Serial.print(" GSV=");        Serial.print(cntGSV);
      Serial.print(" GSA=");        Serial.print(cntGSA);
      Serial.print(" GLL=");        Serial.print(cntGLL);
      Serial.print(" VTG=");        Serial.print(cntVTG);
      Serial.print(" TXT=");        Serial.print(cntTXT);
      Serial.print(" อื่นๆ=");       Serial.println(cntOther);

      // ดาว
      Serial.print("  ดาวที่ใช้ (ใน fix) = ");
      if (gps.satellites.isValid()) Serial.print(gps.satellites.value());
      else                          Serial.print("-");
      Serial.print(" | ค่าความแม่น HDOP = ");
      if (gps.hdop.isValid())       Serial.println(gps.hdop.hdop(), 1);
      else                          Serial.println("-");

      // พิกัด / fix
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
        Serial.print("  ⏳ fix = ยังไม่ได้ (กำลังจับดาว... มีข้อมูลไหลแล้ว ");
        Serial.print(gps.charsProcessed());
        Serial.println(" ตัวอักษร)");
      }

      // วันเวลา (UTC)
      if (gps.date.isValid() && gps.time.isValid()) {
        char buf[40];
        snprintf(buf, sizeof(buf), "  เวลา UTC = %04d-%02d-%02d %02d:%02d:%02d",
                 gps.date.year(), gps.date.month(), gps.date.day(),
                 gps.time.hour(), gps.time.minute(), gps.time.second());
        Serial.println(buf);
        Serial.println("  (เวลาไทย = +7 ชม.)");
      }

      // เตือนถ้ามีไบต์แต่ TinyGPS แกะไม่ได้เลย
      if (totalBytes > 200 && gps.charsProcessed() < 10) {
        Serial.println("  ⚠️ มีไบต์เข้ามาแต่ไม่เป็น NMEA — อาจ baud ไม่ใช่ 9600");
        Serial.println("     ลองแก้ GPS_BAUD เป็น 38400 แล้วอัปโหลดใหม่");
      }
    }

    bytesThisSec = 0;
  }
}
