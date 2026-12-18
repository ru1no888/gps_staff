/* ============================================================
   gps_check — ตรวจอุปกรณ์ GPS (NEO-7M / NEO-M8N) กับ ESP32 DevKit
   ------------------------------------------------------------
   จุดประสงค์: ฟันธงว่าปัญหาคือ "สาย/ไฟ" หรือ "baud ไม่ตรง"
   - ไล่อ่านทีละ baud (9600 → 38400 → 115200 → 57600 → 4800) อันละ 6 วิ
   - โชว์ไบต์ดิบที่เข้ามา + นับจำนวนไบต์ + นับประโยค NMEA ($....*)
   - เจอ baud ที่อ่าน NMEA ได้ → พิมพ์ตัวอย่างบรรทัด แล้วหยุดค้างที่ baud นั้น

   การต่อสาย (เหมือนโค้ดหลัก):
     GPS VCC -> ESP32 VIN (5V)
     GPS GND -> ESP32 GND
     GPS TX  -> ESP32 GPIO13   (ESP32 รับ = RX2)
     GPS RX  -> ESP32 GPIO15   (ESP32 ส่ง = TX2)  ← ต่อหรือไม่ต่อก็ได้

   วิธีใช้: อัปโหลด แล้วเปิด Serial Monitor ที่ 115200
   ============================================================ */

#include <Arduino.h>

HardwareSerial GPS(2);          // UART2
const int PIN_RX = 13;          // ESP32 รับ  <- ต่อกับ TX ของ GPS
const int PIN_TX = 15;          // ESP32 ส่ง  -> ต่อกับ RX ของ GPS

const long BAUDS[] = { 9600, 38400, 115200, 57600, 4800 };
const int  N_BAUD  = sizeof(BAUDS) / sizeof(BAUDS[0]);

int           idx      = 0;     // baud ที่กำลังทดสอบ
unsigned long tStart   = 0;     // เวลาเริ่มทดสอบ baud นี้
long          nBytes   = 0;     // ไบต์ที่ได้ในรอบนี้
int           nSentence= 0;     // ประโยค NMEA ที่ครบ ($...*) ในรอบนี้
bool          locked   = false; // เจอ baud ที่ใช่แล้ว (หยุดไล่)

char line[120];                 // บัฟเฟอร์เก็บบรรทัด NMEA
int  lineLen = 0;
bool sampleShown = false;       // โชว์ตัวอย่างบรรทัดแล้วหรือยังในรอบนี้

const unsigned long WINDOW_MS = 6000;

void startBaud() {
  GPS.end();
  delay(50);
  GPS.begin(BAUDS[idx], SERIAL_8N1, PIN_RX, PIN_TX);
  nBytes = 0; nSentence = 0; lineLen = 0; sampleShown = false;
  tStart = millis();
  Serial.println();
  Serial.printf(">>> ทดสอบที่ %ld baud ... (ดูไบต์ดิบด้านล่าง)\n", BAUDS[idx]);
}

void setup() {
  Serial.begin(115200);
  delay(400);
  Serial.println();
  Serial.println("================================================");
  Serial.println("  gps_check : ตรวจ GPS <-> ESP32 (RX=GPIO13)");
  Serial.println("  Serial Monitor = 115200");
  Serial.println("================================================");
  startBaud();
}

void loop() {
  // อ่านไบต์ที่เข้ามา
  while (GPS.available()) {
    char c = GPS.read();
    nBytes++;
    Serial.write(c);                       // โชว์ไบต์ดิบ (ถ้า baud ถูกจะอ่านออก)

    // ประกอบบรรทัด NMEA เพื่อนับประโยคที่สมบูรณ์
    if (c == '$') { lineLen = 0; line[lineLen++] = c; }
    else if (lineLen > 0 && lineLen < (int)sizeof(line) - 1) {
      if (c == '\n' || c == '\r') {
        line[lineLen] = '\0';
        // ประโยค NMEA จริงจะมี '*' (checksum) และตัวอักษรอ่านออก
        if (lineLen > 6 && strchr(line, '*')) {
          nSentence++;
          if (!sampleShown) {
            Serial.printf("\n[ตัวอย่าง NMEA] %s\n", line);
            sampleShown = true;
          }
        }
        lineLen = 0;
      } else {
        line[lineLen++] = c;
      }
    }
  }

  // ครบ 6 วิ → สรุปผล baud นี้
  if (!locked && millis() - tStart > WINDOW_MS) {
    Serial.println();
    Serial.printf("--- สรุป %ld baud : ได้ %ld bytes | NMEA %d ประโยค ---\n",
                  BAUDS[idx], nBytes, nSentence);

    if (nSentence > 0) {
      locked = true;
      Serial.println();
      Serial.println("************************************************");
      Serial.printf("  เจอแล้ว! GPS ตัวนี้ใช้ %ld baud\n", BAUDS[idx]);
      if (BAUDS[idx] != 9600)
        Serial.printf("  >> แก้โค้ดหลักเป็น GPS.begin(%ld, SERIAL_8N1, 13, 15);\n", BAUDS[idx]);
      else
        Serial.println("  >> ตรงกับโค้ดหลัก (9600) อยู่แล้ว — เรื่องสายโอเค");
      Serial.println("  (ค้างที่ baud นี้ ปล่อยให้เห็น NMEA ไหลต่อไป)");
      Serial.println("************************************************");
      return;
    }

    if (nBytes > 0) {
      Serial.println("   ! มีไบต์เข้ามาแต่ยังไม่เป็น NMEA — น่าจะ baud ยังไม่ตรง หรือเป็น UBX binary");
    } else {
      Serial.println("   ! ได้ 0 ไบต์ — baud นี้ไม่ใช่ หรือสาย TX/ไฟยังไม่มา");
    }

    idx++;
    if (idx >= N_BAUD) {
      idx = 0;
      Serial.println();
      Serial.println("====== วนครบทุก baud แล้ว ======");
      Serial.println("ถ้าทุก baud ได้ 0 ไบต์ = ปัญหาสาย/ไฟ ไม่ใช่ baud :");
      Serial.println("  1) GPS มีไฟไหม (LED ติด? วัด VCC ~3.3/5V)");
      Serial.println("  2) ขา TX ของ GPS ต่อเข้า GPIO13 จริงไหม (ไม่ใช่ RX/ไม่ใช่ 15)");
      Serial.println("  3) GND ร่วมกันไหม  4) ลองเปลี่ยนเส้นสาย Dupont");
      Serial.println("เริ่มไล่ใหม่อีกรอบ...");
    }
    startBaud();
  }
}
