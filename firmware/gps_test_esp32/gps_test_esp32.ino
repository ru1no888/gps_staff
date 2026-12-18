/**
 * ==============================================================================
 * GPS SNIFFER + AUTO-BAUD — ESP32 DevKit (WROOM/DevKitC) + NEO-7M / NEO-6M
 * ------------------------------------------------------------------------------
 * ตัวนี้ "เทส/วินิจฉัยล้วน" ยังไม่ส่งขึ้นเซิร์ฟเวอร์
 *
 * อัปเกรดรอบนี้: นับ "จำนวนไบต์ดิบ" ที่เข้ามาแต่ละ baud + โชว์ตัวอย่างข้อมูล
 * เพื่อแยกปัญหาให้ชัด 3 กรณี:
 *   (A) ทุก baud ไบต์ = 0        -> ไม่มีข้อมูลเลย = ปัญหาสาย/ไฟ (GPS TX->GPIO13, VCC->VIN 5V, GND)
 *   (B) มีไบต์ แต่ NMEA = 0       -> มีข้อมูลแต่เพี้ยน (baud คาบเกี่ยว/สายหลวม/กราวด์ไม่ร่วม/โหมด UBX)
 *   (C) มีไบต์ + NMEA > 0        -> อ่านได้! ล็อก baud นั้นแล้วแสดงพิกัด
 *
 * การต่อสาย (ต่อไขว้):
 *   NEO-7M VCC -> ESP32 VIN (5V) | GND -> GND
 *   NEO-7M TX  -> ESP32 GPIO 13  | NEO-7M RX -> ESP32 GPIO 15 (ไม่ต่อก็ได้)
 *
 * Serial Monitor: 115200 | ไลบรารี: TinyGPSPlus (Mikal Hart)
 * ==============================================================================
 */
#include <TinyGPSPlus.h>

static const int GPS_RX_PIN = 13;   // ต่อกับ TX ของ NEO-7M
static const int GPS_TX_PIN = 15;   // ต่อกับ RX ของ NEO-7M (ไม่ต่อก็ได้)

const uint32_t BAUD_LIST[] = { 9600, 38400, 57600, 115200, 4800 };
const int BAUD_COUNT = sizeof(BAUD_LIST) / sizeof(BAUD_LIST[0]);

TinyGPSPlus    gps;
HardwareSerial gpsSerial(2);   // UART2

uint32_t lockedBaud = 0;
const unsigned long PRINT_INTERVAL = 2000;
unsigned long lastPrint = 0;

struct ProbeResult { uint32_t bytes; uint16_t nmea; char sample[48]; };

// ลองอ่านที่ baud หนึ่ง ~2 วิ: นับไบต์ดิบ + NMEA ที่ checksum ผ่าน + เก็บตัวอย่าง
ProbeResult probeBaud(uint32_t baud) {
  gpsSerial.begin(baud, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  delay(120);
  while (gpsSerial.available()) gpsSerial.read();   // ล้างบัฟเฟอร์เก่า

  ProbeResult r; r.bytes = 0; r.nmea = 0; r.sample[0] = 0;
  TinyGPSPlus probe; int si = 0;
  unsigned long t0 = millis();
  while (millis() - t0 < 2000) {
    while (gpsSerial.available()) {
      char c = gpsSerial.read();
      r.bytes++;
      if (si < (int)sizeof(r.sample) - 1) r.sample[si++] = (c >= 32 && c < 127) ? c : '.';
      probe.encode(c);
    }
  }
  r.sample[si] = 0;
  r.nmea = (uint16_t)probe.passedChecksum();
  return r;
}

void scanBaud() {
  Serial.println(F("\n[SCAN] กำลังสแกนความเร็ว GPS (นับไบต์ + NMEA)..."));
  int bestNmea = 0;      uint32_t bestNmeaBaud = 0;
  uint32_t bestBytes = 0; uint32_t bestBytesBaud = 0;

  for (int i = 0; i < BAUD_COUNT; i++) {
    ProbeResult r = probeBaud(BAUD_LIST[i]);
    Serial.printf("  %6u -> ไบต์ %lu | NMEA %u | ตัวอย่าง: %s\n",
                  BAUD_LIST[i], (unsigned long)r.bytes, r.nmea, r.sample);
    if (r.nmea > bestNmea)   { bestNmea = r.nmea;   bestNmeaBaud = BAUD_LIST[i]; }
    if (r.bytes > bestBytes) { bestBytes = r.bytes; bestBytesBaud = BAUD_LIST[i]; }
  }

  if (bestNmeaBaud && bestNmea >= 1) {
    // (C) อ่าน NMEA ได้จริง
    lockedBaud = bestNmeaBaud;
    gpsSerial.begin(lockedBaud, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
    Serial.printf("[SCAN] ✅ ล็อกที่ %u (อ่าน NMEA ได้ %d ประโยค)\n\n", lockedBaud, bestNmea);
  } else if (bestBytes > 0) {
    // (B) มีข้อมูลแต่เพี้ยน — เปิดค้างที่ baud ที่ไบต์เยอะสุด ให้ดูข้อมูลดิบต่อ
    gpsSerial.begin(bestBytesBaud, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
    Serial.printf("[SCAN] ⚠️ มีข้อมูลเข้ามา (มากสุดที่ %u) แต่ไม่เป็น NMEA ที่ถูกต้อง\n", bestBytesBaud);
    Serial.println(F("  เป็นไปได้: สายหลวม/ขยับได้, GND ไม่ร่วมกับ ESP32, ไฟ 3.3V แทน 5V, หรือโมดูลอยู่โหมด UBX"));
    Serial.println(F("  ลอง: กดสายให้แน่น, ย้าย VCC ไป VIN(5V), ต่อ GND ร่วมอีกเส้น, แล้วรีเซ็ตบอร์ด"));
  } else {
    // (A) ไม่มีไบต์เลย
    Serial.println(F("[SCAN] ❌ ไม่มีไบต์เข้ามาเลยทุก baud = ไม่มีข้อมูลจากโมดูล"));
    Serial.println(F("  เช็ก: GPS TX -> GPIO13 (ไขว้), VCC -> VIN(5V), GND ร่วม, ไฟ LED บนโมดูลติดไหม"));
    Serial.println(F("  ลองสลับสาย TX<->RX ดูด้วย (เผื่อป้ายขาบนบอร์ดสลับ)"));
  }
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println(F("\n=== ESP32 DevKit + NEO-7M GPS SNIFFER (GPIO13/15) ==="));
  scanBaud();
  if (!lockedBaud) gpsSerial.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.println(F("กำลังรอสัญญาณดาวเทียม... (cold start 2-10 นาที ต้องอยู่กลางแจ้ง)"));
}

void loop() {
  while (gpsSerial.available() > 0) {
    char c = gpsSerial.read();
    Serial.write(c);     // โชว์ข้อมูลดิบเสมอ (ล็อกแล้วจะเป็น NMEA, ยังไม่ล็อกจะเห็นว่ามีอะไรเข้ามา)
    gps.encode(c);
  }

  if (millis() - lastPrint >= PRINT_INTERVAL) {
    lastPrint = millis();
    if (!lockedBaud) { scanBaud(); return; }   // ยังไม่ล็อก -> สแกนใหม่เรื่อย ๆ
    printStatus();
  }
}

void printStatus() {
  Serial.println(F("\n----------------------------------------"));
  Serial.printf("baud: %u | เวลาทำงาน: %lu วิ | รับอักขระ: %lu | checksum ดี %lu / เสีย %lu\n",
                lockedBaud, millis() / 1000UL,
                (unsigned long)gps.charsProcessed(),
                (unsigned long)gps.passedChecksum(),
                (unsigned long)gps.failedChecksum());

  int sats = gps.satellites.isValid() ? (int)gps.satellites.value() : 0;
  if (gps.location.isValid()) {
    Serial.printf("[FIX] Lat: %.6f  Lng: %.6f  ดาวเทียม: %d  HDOP: %.1f  ความเร็ว: %.1f กม./ชม.\n",
                  gps.location.lat(), gps.location.lng(), sats,
                  gps.hdop.isValid() ? gps.hdop.hdop() : 99.9,
                  gps.speed.isValid() ? gps.speed.kmph() : 0.0);
    Serial.printf("      Maps: https://www.google.com/maps?q=%.6f,%.6f\n",
                  gps.location.lat(), gps.location.lng());
  } else {
    Serial.printf("[รอ FIX] ยังไม่ได้พิกัด | มองเห็นดาวเทียม %d ดวง | สถานะ: %s\n",
                  sats,
                  (sats > 0)
                    ? "เริ่มได้ยินดาวเทียมแล้ว กำลังรอ fix"
                    : "ยังไม่ได้ยินดาวเทียมเลย -> ออกที่โล่ง หงายเสาขึ้นฟ้า");
  }
  Serial.println(F("----------------------------------------"));
}
