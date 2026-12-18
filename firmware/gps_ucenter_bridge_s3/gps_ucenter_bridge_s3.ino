/**
 * ==============================================================================
 * GPS -> u-center BRIDGE — ESP32-S3 เป็นสาย USB-TTL ให้โปรแกรม u-center ของ u-blox
 * ------------------------------------------------------------------------------
 * ต่อสาย: GPS VCC -> 5V | GND -> GND | GPS TX -> GPIO 18 | GPS RX -> GPIO 17
 *
 * วิธีใช้:
 *   1) อัปโหลดโค้ดนี้ แล้ว "ปิด Serial Monitor ของ Arduino" (ห้ามเปิดพร้อมกัน)
 *   2) ติดตั้ง u-center (เวอร์ชัน 1 สำหรับ NEO-6/7) จากเว็บ u-blox
 *   3) u-center: Receiver > Connection > เลือก COM ของ ESP32
 *                Receiver > Baudrate > 9600
 *   4) เปิดหน้าต่าง View > Messages View  -> UBX > MON > VER  (ดูรุ่นชิป)
 *                      View > Messages View  -> UBX > MON > HW   (ดูเสา / AGC / jamming)
 *                      View > Sky View / Satellite Level        (ดูดาวเทียมแต่ละดวง)
 *
 * ESP32 ส่งต่อไบต์สองทางตรง ๆ ไม่แก้ไขข้อมูลใด ๆ
 * USB ใช้ 9600 เท่ากับ GPS เพื่อให้ u-center เปลี่ยน baud ได้ (คำสั่ง CFG-PRT จะถูกตามไปด้วย)
 * ==============================================================================
 */
#include <Arduino.h>

#define GPS_RX_PIN 18
#define GPS_TX_PIN 17
#define GPS_BAUD   9600

HardwareSerial gpsSerial(1);
uint32_t usbBaud = GPS_BAUD;

void setup() {
  Serial.begin(GPS_BAUD);
  gpsSerial.setRxBufferSize(4096);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
}

void loop() {
  // GPS -> PC
  uint8_t buf[256];
  size_t n = gpsSerial.available();
  if (n) { if (n > sizeof(buf)) n = sizeof(buf); n = gpsSerial.readBytes(buf, n); Serial.write(buf, n); }
  // PC -> GPS
  n = Serial.available();
  if (n) { if (n > sizeof(buf)) n = sizeof(buf); n = Serial.readBytes(buf, n); gpsSerial.write(buf, n); }

#if ARDUINO_USB_CDC_ON_BOOT
  // พอร์ต USB native: ถ้า u-center เปลี่ยน baud ให้เปลี่ยนฝั่ง GPS ตาม
  uint32_t b = Serial.baudRate();
  if (b && b != usbBaud) { usbBaud = b; gpsSerial.updateBaudRate(b); }
#endif
}
