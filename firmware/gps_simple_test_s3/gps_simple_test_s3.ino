/**
 * ==============================================================================
 * GPS SIMPLE TEST (แบบเดียวกับคลิปสอน NEO-6M/7M + TinyGPS++) — ESP32-S3
 * ------------------------------------------------------------------------------
 * ต่อสาย: GPS VCC -> 3V3 | GND -> GND | TX -> GPIO 18 | RX -> GPIO 17
 * Serial Monitor 115200
 *
 * ทำ 2 อย่างเหมือนในคลิป:
 *   1) พิมพ์ข้อความ NMEA ดิบจาก GPS ($GPRMC, $GPGGA ...) ออก Serial Monitor
 *   2) ถอดพิกัดด้วย TinyGPS++ แล้วพิมพ์ลิงก์ Google Maps เมื่อได้ตำแหน่ง
 *
 * วิธีอ่านผล:
 *   $GPRMC,,V,,,,,,,,,,N*53            -> ยังไม่ได้ตำแหน่ง (V = invalid, ช่องว่างหมด)
 *   $GPRMC,083559.00,A,1625.69,N,...   -> ได้ตำแหน่งแล้ว (A = active)
 *   $GPGSV,1,1,00*79                   -> มองเห็นดาวเทียม 0 ดวง (เลขช่องที่ 3)
 *   ไฟ LED บนโมดูล GPS กะพริบทุก 1 วิ   -> ได้ตำแหน่งแล้ว (ไม่กะพริบ = ยังไม่ได้)
 * ไลบรารี: TinyGPSPlus (Mikal Hart)
 * ==============================================================================
 */
#include <TinyGPSPlus.h>

#define GPS_RX_PIN 18   // ต่อกับ TX ของ GPS
#define GPS_TX_PIN 17   // ต่อกับ RX ของ GPS
#define GPS_BAUD   9600

TinyGPSPlus gps;
HardwareSerial gpsSerial(1);

void setup() {
  Serial.begin(115200);
  delay(1500);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.println(F("\n=== GPS SIMPLE TEST (TinyGPS++) ==="));
  Serial.println(F("NMEA ดิบจาก GPS จะแสดงด้านล่าง / สรุปพิกัดทุก 2 วินาที"));
}

void loop() {
  // 1) อ่านทุกตัวอักษรจาก GPS: พิมพ์ออกจอ + ส่งให้ TinyGPS++ ถอด
  while (gpsSerial.available()) {
    char c = gpsSerial.read();
    Serial.write(c);
    gps.encode(c);
  }

  // 2) สรุปผลทุก 2 วินาที
  static unsigned long last = 0;
  if (millis() - last < 2000) return;
  last = millis();

  Serial.println(F("\n----------------------------------------"));
  if (gps.charsProcessed() < 10) {
    Serial.println(F("❌ ไม่มีข้อมูลจาก GPS: เช็คสาย TX->18, RX->17, VCC, GND"));
  } else if (gps.location.isValid()) {
    Serial.printf("✅ Lat: %.6f  Lng: %.6f  ดาวเทียม: %d  HDOP: %.1f\n",
                  gps.location.lat(), gps.location.lng(),
                  (int)gps.satellites.value(), gps.hdop.hdop());
    Serial.printf("   https://www.google.com/maps?q=%.6f,%.6f\n", gps.location.lat(), gps.location.lng());
  } else {
    Serial.printf("⏳ ยังไม่ได้ตำแหน่ง | ใช้ดาวเทียม %d ดวง | ข้อมูลดี %lu เสีย %lu | เวลา UTC: %s\n",
                  gps.satellites.isValid() ? (int)gps.satellites.value() : 0,
                  (unsigned long)gps.passedChecksum(), (unsigned long)gps.failedChecksum(),
                  gps.time.isValid() && gps.time.value() ? "ได้แล้ว (ได้ยินดาวเทียม)" : "ยังไม่ได้");
  }
  Serial.println(F("----------------------------------------"));
}
