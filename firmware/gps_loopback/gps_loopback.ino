/*
  gps_loopback.ino — เช็กว่าขา UART2 ของ ESP32 (GPIO13=RX, GPIO15=TX) ยังดีไหม
  --------------------------------------------------------------------
  วิธีใช้:
   1) ** ถอดสาย GPS ออกให้หมดก่อน **
   2) ใช้สาย jumper ต่อ GPIO15 --> GPIO13 (ตรง ๆ เส้นเดียว)
   3) อัปโหลด แล้วเปิด Serial Monitor ที่ 115200

  อ่านผล:
   - ถ้าขึ้น "✅ LOOPBACK OK" = ขา GPIO13/15 + UART2 ของ ESP32 ปกติดี
        => ปัญหาอยู่ที่ตัว GPS / สาย GPS / ไฟเลี้ยง GPS 100%
   - ถ้าขึ้น "❌ LOOPBACK FAIL" = ต่อ jumper ยังไม่แน่น หรือขา ESP32 มีปัญหา
        => ลองขยับสาย / เปลี่ยนเส้น jumper แล้วรีเซ็ตใหม่
*/

#include <HardwareSerial.h>

HardwareSerial Test(2);     // UART2
const int PIN_RX = 13;      // รับ
const int PIN_TX = 15;      // ส่ง

void runOnce() {
  // เคลียร์ของเก่าทิ้ง
  while (Test.available()) Test.read();

  const char* msg = "HELLO-ESP32\n";
  Test.print(msg);
  Test.flush();

  // รอรับกลับสูงสุด 200ms
  String got = "";
  unsigned long t0 = millis();
  while (millis() - t0 < 200) {
    while (Test.available()) {
      char c = Test.read();
      got += c;
    }
  }

  got.trim();
  Serial.print("ส่งไป: HELLO-ESP32   |   รับกลับ: \"");
  Serial.print(got);
  Serial.println("\"");

  if (got.indexOf("HELLO-ESP32") >= 0) {
    Serial.println("✅ LOOPBACK OK — ขา GPIO13/15 + UART2 ปกติดี!");
    Serial.println("   => ปัญหาอยู่ที่ GPS / สาย GPS / ไฟเลี้ยง GPS");
  } else if (got.length() > 0) {
    Serial.println("⚠️ รับได้บางส่วน — สาย jumper อาจหลวม ลองขยับ/เปลี่ยนเส้น");
  } else {
    Serial.println("❌ LOOPBACK FAIL — ไม่รับอะไรเลย");
    Serial.println("   เช็ก: ต่อ GPIO15 -> GPIO13 แน่นไหม / ถอด GPS ออกหรือยัง");
  }
  Serial.println("--------------------------------------------------");
}

void setup() {
  Serial.begin(115200);
  delay(400);
  Serial.println();
  Serial.println("==================================================");
  Serial.println("  gps_loopback : ทดสอบขา UART2 (RX=13 <-> TX=15)");
  Serial.println("  *** ถอด GPS ออก แล้วต่อ jumper GPIO15 -> GPIO13 ***");
  Serial.println("==================================================");
  Test.begin(9600, SERIAL_8N1, PIN_RX, PIN_TX);
  delay(200);
}

void loop() {
  runOnce();
  delay(1500);
}
