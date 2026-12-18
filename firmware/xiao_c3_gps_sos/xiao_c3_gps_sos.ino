/**
 * ==============================================================================
 * XIAO ESP32-C3 + GPS (ATGM336H) + ปุ่มขอความช่วยเหลือ (SOS)
 * ------------------------------------------------------------------------------
 * ทำงาน: อ่าน GPS ตลอดเวลา -> กดปุ่ม = ส่ง "ข้อความขอความช่วยเหลือ" พร้อมพิกัด
 *        (ตอนนี้แสดงทาง Serial Monitor + ลิงก์ Google Maps — ต่อยอดส่ง server/LINE ได้ทีหลัง)
 *
 * บอร์ด Arduino IDE: "XIAO_ESP32C3"   |   Serial Monitor = 115200
 * ไลบรารี: TinyGPSPlus (Mikal Hart)
 *
 * การต่อสาย:
 *   GPS VCC -> 3V3   (ATGM336H ใช้ 3.3V)
 *   GPS GND -> GND
 *   GPS TX  -> D5 (GPIO7)   (C3 รับข้อมูล)
 *   GPS RX  -> D4 (GPIO6)
 *   ปุ่ม: ขาหนึ่ง -> D1 (GPIO3) , อีกขา -> GND
 * ==============================================================================
 */
#include <TinyGPSPlus.h>
#include <HardwareSerial.h>

// ---------------- ตั้งค่าขา ----------------
static const int PIN_GPS_RX = 7;   // D5 = GPIO7  (ต่อกับ GPS TX)
static const int PIN_GPS_TX = 6;   // D4 = GPIO6  (ต่อกับ GPS RX)
static const int PIN_BUTTON = 3;   // D1 = GPIO3  (ปุ่ม SOS ลง GND)
static const uint32_t GPS_BAUD = 9600;

TinyGPSPlus    gps;
HardwareSerial gpsSerial(1);       // UART1

// ---------------- ตัวแปรปุ่ม (debounce) ----------------
int  lastBtn = HIGH;
unsigned long lastBtnMs = 0;
const unsigned long DEBOUNCE = 60;

unsigned long lastStatus = 0;

// ---------------- ส่งข้อความขอความช่วยเหลือ ----------------
void sendSOS() {
  Serial.println();
  Serial.println(F("=================================================="));
  Serial.println(F("  🆘🆘  ขอความช่วยเหลือ!  (SOS)  🆘🆘"));
  Serial.println(F("=================================================="));

  if (gps.location.isValid() && gps.location.age() < 5000) {
    double lat = gps.location.lat();
    double lng = gps.location.lng();
    Serial.printf("  พิกัด : %.6f, %.6f\n", lat, lng);
    Serial.printf("  แผนที่: https://www.google.com/maps?q=%.6f,%.6f\n", lat, lng);
    Serial.printf("  ดาวที่ใช้: %d  |  ความแม่น HDOP: %.1f\n",
                  gps.satellites.isValid() ? (int)gps.satellites.value() : 0,
                  gps.hdop.isValid() ? gps.hdop.hdop() : 99.9);
    if (gps.time.isValid() && gps.date.isValid() && gps.date.year() > 2000) {
      Serial.printf("  เวลา UTC: %04d-%02d-%02d %02d:%02d:%02d (ไทย +7)\n",
                    gps.date.year(), gps.date.month(), gps.date.day(),
                    gps.time.hour(), gps.time.minute(), gps.time.second());
    }
  } else {
    Serial.println(F("  ⚠️ ยังไม่ได้พิกัด (GPS ยังไม่ fix) — ส่งแจ้งเหตุแบบไม่มีพิกัด"));
    Serial.println(F("  แนะนำ: เอา GPS ออกที่โล่ง รอจับดาวให้ fix ก่อน"));
  }
  Serial.println(F("==================================================\n"));

  // TODO (ต่อยอด): ตรงนี้ใส่โค้ดส่งเข้า server / LINE / dashboard ได้
  // เช่น HTTP POST พิกัดไปที่ /api/alert ของ dashboard
}

void setup() {
  Serial.begin(115200);
  delay(400);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);

  Serial.println(F("\n=== XIAO C3 GPS + ปุ่ม SOS ==="));
  Serial.println(F("อ่าน GPS อยู่... กดปุ่มเพื่อส่งขอความช่วยเหลือ"));
  Serial.println(F("เอา GPS ออกที่โล่ง รอจับดาว (ครั้งแรก 1-5 นาที)\n"));
}

void loop() {
  // 1) ป้อนข้อมูล GPS ตลอดเวลา (สำคัญ อย่าให้ขาด)
  while (gpsSerial.available() > 0) gps.encode(gpsSerial.read());

  // 2) อ่านปุ่ม (debounce) — กด = LOW
  int b = digitalRead(PIN_BUTTON);
  if (b != lastBtn && millis() - lastBtnMs > DEBOUNCE) {
    lastBtnMs = millis();
    if (lastBtn == HIGH && b == LOW) {   // ขอบขาลง = เพิ่งกด
      sendSOS();
    }
    lastBtn = b;
  }

  // 3) แสดงสถานะทุก 3 วิ
  if (millis() - lastStatus >= 3000) {
    lastStatus = millis();
    bool fix = gps.location.isValid() && gps.location.age() < 5000;
    int sats = gps.satellites.isValid() ? (int)gps.satellites.value() : 0;
    if (fix) {
      Serial.printf("[%lus] ✅ fix | ดาว %d | %.6f, %.6f | HDOP %.1f  (กดปุ่มเพื่อ SOS)\n",
                    millis()/1000UL, sats,
                    gps.location.lat(), gps.location.lng(),
                    gps.hdop.isValid() ? gps.hdop.hdop() : 99.9);
    } else {
      Serial.printf("[%lus] ⏳ กำลังจับดาว... (แกะได้ %lu ตัวอักษร) เอาออกที่โล่ง\n",
                    millis()/1000UL, (unsigned long)gps.charsProcessed());
    }
  }
}
