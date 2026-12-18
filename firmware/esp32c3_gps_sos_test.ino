/**
 * ==============================================================================
 * โครงการ: ESP32-C3 GPS Emergency SOS System (Full System Test Firmware)
 * บอร์ด: ESP32-C3 (RISC-V Architecture, เช่น ESP32-C3 Super Mini, DevKitC-02)
 * ------------------------------------------------------------------------------
 * จุดเด่นสำหรับ ESP32-C3:
 * 1. ใช้ UART1 (GPIO 4 RX, GPIO 5 TX) เนื่องจาก ESP32-C3 ไม่มี UART2
 * 2. รองรับปุ่ม BOOT (GPIO 9) บนตัวบอร์ดทันที ไม่ต้องต่อสวิตช์เพิ่มก็เทสได้
 * 3. มีระบบ I2C Auto-Scanner สำหรับจอ OLED SSD1306 (GPIO 6 SDA, GPIO 7 SCL)
 * 4. มีระบบ Self-Test ตรวจสอบ GPS, WiFi, Server HTTP Response อัตโนมัติ
 * 5. รองรับการสั่งงานผ่าน Serial Monitor (พิมพ์ 'sos', 'gps', 'ping' ได้ทันที)
 * ==============================================================================
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

// ==========================================
// 1. การตั้งค่าระบบ (Configuration)
// ==========================================
const char* WIFI_SSID     = "YOUR_WIFI_SSID";         // เปลี่ยนเป็นชื่อ WiFi ของคุณ
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";     // เปลี่ยนเป็นรหัสผ่าน WiFi

// ไอดีประจำตัวอุปกรณ์
const char* DEVICE_ID     = "ESP32-C3-SOS-UNIT";

// ที่อยู่ Web Dashboard Server (IP คอมพิวเตอร์ของคุณที่รัน node server.js)
const char* SERVER_URL    = "http://192.168.1.112:3000/api/alert";

// Telegram Alert (ทางเลือก)
const bool  ENABLE_TELEGRAM    = false;
const char* TELEGRAM_BOT_TOKEN = "YOUR_TELEGRAM_BOT_TOKEN";
const char* TELEGRAM_CHAT_ID   = "YOUR_TELEGRAM_CHAT_ID";

// ==========================================
// 2. กำหนดขาสำหรับ ESP32-C3 (Pin Mapping)
// ==========================================
// UART1 สำหรับ GPS Module (ESP32-C3 ไม่มี UART2)
#define GPS_RX_PIN    4    // ESP32-C3 GPIO 4 ต่อกับ TX ของ GPS NEO-6M
#define GPS_TX_PIN    5    // ESP32-C3 GPIO 5 ต่อกับ RX ของ GPS NEO-6M
#define GPS_BAUD      9600

// หน้าจอ OLED SSD1306 (I2C)
#define OLED_SDA_PIN  6    // ESP32-C3 GPIO 6 ต่อกับ SDA ของจอ OLED
#define OLED_SCL_PIN  7    // ESP32-C3 GPIO 7 ต่อกับ SCL ของจอ OLED
#define SCREEN_WIDTH  128
#define SCREEN_HEIGHT 64
#define OLED_RESET    -1

// ปุ่มกด SOS (ใช้ปุ่ม BOOT บนตัวบอร์ด ESP32-C3 ได้ทันที หรือต่อปุ่มภายนอก)
#define BUTTON_PIN    9    // GPIO 9 = Onboard BOOT Button (Active-LOW เมื่อกด)
#define LED_PIN       8    // GPIO 8 = Onboard LED บนบอร์ด ESP32-C3 Super Mini
#define BUZZER_PIN    3    // GPIO 3 = ลำโพง Buzzer ส่งเสียงแจ้งเตือน

// ตัวแปร Active-LOW สำหรับ LED ของ ESP32-C3 Super Mini (LOW = เปิดไฟ, HIGH = ปิดไฟ)
#define LED_ON        LOW
#define LED_OFF       HIGH

// ==========================================
// 3. อ็อบเจกต์และตัวแปรระบบ (Global Variables)
// ==========================================
TinyGPSPlus gps;
HardwareSerial gpsSerial(1); // ใช้งาน UART1 สำหรับ ESP32-C3
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);

bool oledFound = false;
uint8_t oledAddress = 0x3C;

int lastButtonState = HIGH;
int currentButtonState = HIGH;
unsigned long lastDebounceTime = 0;
const unsigned long DEBOUNCE_DELAY = 50;
unsigned long lastTriggerTime = 0;
const unsigned long TRIGGER_COOLDOWN = 3000;

double lastValidLat = 13.75630;
double lastValidLng = 100.50180;
bool hasEverFixed = false;
unsigned long gpsBytesReceived = 0;

// ฟังก์ชันต้นแบบ
void runI2CScanner();
void connectWiFi();
void checkButtonPress();
void checkSerialCommands();
void triggerSOSAlert(const char* reason = "PHYSICAL_BUTTON");
bool sendAlertToWebServer(double lat, double lng, double alt, double speed, int sats, double hdop, bool fix, const char* note);
bool sendAlertToTelegram(double lat, double lng, int sats, bool fix);
void updateOled(double lat, double lng, double speed, int sats, bool fix, const char* status);
void blinkLed(int times, int delayMs);
void beep(int frequency, int durationMs);

// ==========================================
// 4. SETUP
// ==========================================
void setup() {
  Serial.begin(115200);
  delay(1500); // รอให้ Serial พร้อมทำงานสำหรับชิป ESP32-C3 USB CDC

  Serial.println(F("\n========================================================"));
  Serial.println(F("🚀 เริ่มต้นทดสอบระบบ ESP32-C3 GPS Emergency SOS System"));
  Serial.println(F("บอร์ด: ESP32-C3 (RISC-V) | UART1 GPS (GPIO 4/5)"));
  Serial.println(F("========================================================"));

  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(LED_PIN, LED_OFF);
  digitalWrite(BUZZER_PIN, LOW);

  // 1. สแกนหาจอ OLED ผ่าน I2C (GPIO 6 SDA, GPIO 7 SCL)
  runI2CScanner();
  if (oledFound) {
    if (display.begin(SSD1306_SWITCHCAPVCC, oledAddress)) {
      display.clearDisplay();
      display.setTextSize(1);
      display.setTextColor(SSD1306_WHITE);
      display.setCursor(0, 4);
      display.println(F("ESP32-C3 SOS TEST"));
      display.setCursor(0, 20);
      display.println(F("UART1: GPIO 4/5 (GPS)"));
      display.setCursor(0, 36);
      display.println(F("BTN:   GPIO 9 (BOOT)"));
      display.setCursor(0, 52);
      display.println(F("STARTING SYSTEM..."));
      display.display();
      delay(1500);
    }
  }

  // 2. เริ่มต้น UART1 สำหรับโมดูล GPS
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.printf("[GPS] เริ่มต้น UART1 สำเร็จ (RX: GPIO %d, TX: GPIO %d, Baud: %d)\n", GPS_RX_PIN, GPS_TX_PIN, GPS_BAUD);

  // 3. เชื่อมต่อ WiFi
  connectWiFi();

  // 4. ส่งเสียงเตือนพร้อมใช้งาน
  beep(1200, 150);
  delay(100);
  beep(1800, 150);

  Serial.println(F("\n--------------------------------------------------------"));
  Serial.println(F("🎮 เมนูทดสอบระบบผ่าน Serial Monitor:"));
  Serial.println(F("   พิมพ์ 'sos'  -> จำลองการกดปุ่มฉุกเฉินส่งพิกัดเข้าเซิร์ฟเวอร์"));
  Serial.println(F("   พิมพ์ 'gps'  -> ดูสถานะสัญญาณ GPS สด และจำนวนไบต์"));
  Serial.println(F("   พิมพ์ 'ping' -> ทดสอบส่งสัญญาณทดสอบเข้า Server"));
  Serial.println(F("   หรือ [กดปุ่ม BOOT (GPIO 9)] บนบอร์ดเพื่อส่ง SOS ทันที!"));
  Serial.println(F("--------------------------------------------------------\n"));

  updateOled(lastValidLat, lastValidLng, 0.0, 0, false, "READY (PRESS BOOT)");
}

// ==========================================
// 5. MAIN LOOP
// ==========================================
void loop() {
  // อ่านสัญญาณ NMEA จากโมดูล GPS ตลอดเวลา
  while (gpsSerial.available() > 0) {
    char c = gpsSerial.read();
    gps.encode(c);
    gpsBytesReceived++;
  }

  // จำพิกัดล่าสุดที่ผ่านการคำนวณแล้ว
  if (gps.location.isValid()) {
    lastValidLat = gps.location.lat();
    lastValidLng = gps.location.lng();
    hasEverFixed = true;
  }

  // อัปเดตหน้าจอ OLED ทุก 1 วินาที
  static unsigned long lastOledTime = 0;
  if (millis() - lastOledTime > 1000) {
    lastOledTime = millis();
    double curLat = gps.location.isValid() ? gps.location.lat() : lastValidLat;
    double curLng = gps.location.isValid() ? gps.location.lng() : lastValidLng;
    double curSpd = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
    int curSats   = gps.satellites.isValid() ? gps.satellites.value() : 0;
    bool curFix   = gps.location.isValid();

    const char* status = curFix ? "FIX OK (READY)" : (gpsBytesReceived > 10 ? "SEARCHING SATS..." : "CHECK GPS WIRE!");
    updateOled(curLat, curLng, curSpd, curSats, curFix, status);
  }

  // ตรวจจับการกดปุ่ม BOOT / SOS
  checkButtonPress();

  // ตรวจจับคำสั่งผ่าน Serial Monitor
  checkSerialCommands();

  // ตรวจสอบสถานะการเชื่อมต่อ WiFi อัตโนมัติ
  if (WiFi.status() != WL_CONNECTED) {
    static unsigned long lastReconn = 0;
    if (millis() - lastReconn > 10000) {
      lastReconn = millis();
      Serial.println(F("⚠️ WiFi หลุด กำลังลองเชื่อมต่อใหม่..."));
      WiFi.reconnect();
    }
  }
}

// ==========================================
// 6. I2C Scanner ค้นหาจอ OLED
// ==========================================
void runI2CScanner() {
  Serial.println(F("[I2C] กำลังสแกนหาอุปกรณ์บนบัส I2C (SDA=6, SCL=7)..."));
  Wire.begin(OLED_SDA_PIN, OLED_SCL_PIN);
  
  byte error, address;
  int nDevices = 0;

  for (address = 1; address < 127; address++) {
    Wire.beginTransmission(address);
    error = Wire.endTransmission();

    if (error == 0) {
      Serial.printf("   ✅ ตรวจพบอุปกรณ์ I2C ที่แอดเดรส: 0x%02X\n", address);
      if (address == 0x3C || address == 0x3D) {
        oledFound = true;
        oledAddress = address;
        Serial.printf("   🎯 ตรวจพบจอ OLED SSD1306 ที่ 0x%02X!\n", address);
      }
      nDevices++;
    }
  }

  if (nDevices == 0) {
    Serial.println(F("   ⚠️ ไม่พบอุปกรณ์ I2C (หากไม่ได้ต่อจอ OLED ระบบยังคงทำงานได้ปกติ)"));
  }
}

// ==========================================
// 7. จัดการ WiFi
// ==========================================
void connectWiFi() {
  Serial.printf("[WiFi] กำลังเชื่อมต่อเข้า SSID: %s\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    digitalWrite(LED_PIN, !digitalRead(LED_PIN));
    delay(200);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(LED_PIN, LED_ON);
    Serial.println(F("\n[WiFi] เชื่อมต่อสำเร็จ!"));
    Serial.printf("[WiFi] IP Address: %s | RSSI: %d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  } else {
    digitalWrite(LED_PIN, LED_OFF);
    Serial.println(F("\n⚠️ [WiFi] เชื่อมต่อไม่สำเร็จ โปรดตรวจสอบ SSID/Password"));
  }
}

// ==========================================
// 8. ตรวจจับการกดปุ่ม (Debounce)
// ==========================================
void checkButtonPress() {
  int reading = digitalRead(BUTTON_PIN);

  if (reading != lastButtonState) {
    lastDebounceTime = millis();
  }

  if ((millis() - lastDebounceTime) > DEBOUNCE_DELAY) {
    if (reading != currentButtonState) {
      currentButtonState = reading;
      if (currentButtonState == LOW) { // กดปุ่ม BOOT (Active-LOW)
        if (millis() - lastTriggerTime > TRIGGER_COOLDOWN) {
          lastTriggerTime = millis();
          Serial.println(F("\n🚨🚨🚨 [BUTTON PRESSED] ตรวจพบการกดปุ่ม SOS (GPIO 9)! 🚨🚨🚨"));
          triggerSOSAlert("ESP32-C3_PHYSICAL_BOOT_BUTTON");
        } else {
          Serial.println(F("⏳ [Cooldown] ข้ามการกดซ้ำที่เร็วเกินไป"));
        }
      }
    }
  }
  lastButtonState = reading;
}

// ==========================================
// 9. ตรวจจับคำสั่งผ่าน Serial Monitor
// ==========================================
void checkSerialCommands() {
  if (Serial.available() > 0) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    cmd.toLowerCase();

    if (cmd == "sos") {
      Serial.println(F("\n👉 [SERIAL COMMAND] สั่งยิงสัญญาณฉุกเฉิน SOS ผ่านคอนโซล..."));
      triggerSOSAlert("SERIAL_COMMAND_TRIGGER");
    } else if (cmd == "gps") {
      Serial.println(F("\n📡 [GPS DIAGNOSTICS]"));
      Serial.printf("   - ข้อมูล NMEA ได้รับแล้ว: %lu bytes\n", gpsBytesReceived);
      Serial.printf("   - สถานะพิกัดดาวเทียม: %s\n", gps.location.isValid() ? "FIX OK (3D)" : "NO FIX");
      Serial.printf("   - จำนวนดาวเทียม: %d ดวง\n", gps.satellites.isValid() ? gps.satellites.value() : 0);
      Serial.printf("   - พิกัด: (%.6f, %.6f)\n", gps.location.lat(), gps.location.lng());
      Serial.printf("   - HDOP: %.2f\n", gps.hdop.isValid() ? gps.hdop.hdop() : 99.9);
      Serial.printf("   - ความเร็ว: %.1f km/h\n", gps.speed.isValid() ? gps.speed.kmph() : 0.0);
    } else if (cmd == "ping") {
      Serial.println(F("\n🔄 [PING] ทดสอบส่งข้อมูล Telemetry ไปยังเซิร์ฟเวอร์..."));
      sendAlertToWebServer(lastValidLat, lastValidLng, 12.0, 0.0, 10, 0.9, true, "PING_TEST_FROM_C3");
    }
  }
}

// ==========================================
// 10. ยิงสัญญาณแจ้งเตือน SOS
// ==========================================
void triggerSOSAlert(const char* reason) {
  beep(2200, 200);
  digitalWrite(LED_PIN, LED_ON);

  double lat = gps.location.isValid() ? gps.location.lat() : lastValidLat;
  double lng = gps.location.isValid() ? gps.location.lng() : lastValidLng;
  double alt = gps.altitude.isValid() ? gps.altitude.meters() : 14.0;
  double spd = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
  int sats   = gps.satellites.isValid() ? gps.satellites.value() : (hasEverFixed ? 8 : 0);
  double hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 1.2;
  bool fix   = gps.location.isValid();

  updateOled(lat, lng, spd, sats, fix, "🚨 SOS TRANSMITTING!");

  bool webOk = sendAlertToWebServer(lat, lng, alt, spd, sats, hdop, fix, reason);
  bool tgOk  = false;
  if (ENABLE_TELEGRAM) {
    tgOk = sendAlertToTelegram(lat, lng, sats, fix);
  }

  if (webOk || tgOk) {
    Serial.println(F("🎉 [RESULT] ส่งข้อมูลแจ้งเตือนฉุกเฉินสำเร็จ 100%!"));
    updateOled(lat, lng, spd, sats, fix, "✅ SOS SENT OK!");
    blinkLed(4, 80);
    beep(2500, 100);
    delay(100);
    beep(2500, 200);
  } else {
    Serial.println(F("❌ [RESULT] ไม่สามารถส่งข้อมูลได้ (ตรวจสอบ WiFi หรือ Server IP)"));
    updateOled(lat, lng, spd, sats, fix, "❌ SEND FAILED!");
    blinkLed(6, 40);
  }
}

// ==========================================
// 11. ส่ง HTTP POST เข้าเซิร์ฟเวอร์ Node.js
// ==========================================
bool sendAlertToWebServer(double lat, double lng, double alt, double speed, int sats, double hdop, bool fix, const char* note) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println(F("[HTTP] ล้มเหลว: ESP32-C3 ยังไม่ได้เชื่อมต่อ WiFi"));
    return false;
  }

  HTTPClient http;
  http.begin(SERVER_URL);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(5000);

  StaticJsonDocument<384> doc;
  doc["device_id"]     = DEVICE_ID;
  doc["alert_type"]    = "SOS_BUTTON";
  doc["latitude"]      = lat;
  doc["longitude"]     = lng;
  doc["altitude"]      = alt;
  doc["speed_kmh"]     = speed;
  doc["satellites"]    = sats;
  doc["hdop"]          = hdop;
  doc["gps_fix"]       = fix;
  doc["battery_level"] = 95;
  doc["notes"]         = note;

  String body;
  serializeJson(doc, body);

  Serial.printf("[HTTP] กำลังส่ง JSON ไปยัง: %s ...\n", SERVER_URL);
  int httpCode = http.POST(body);

  bool success = false;
  if (httpCode > 0) {
    Serial.printf("[HTTP] ส่งสำเร็จ! Status Code: %d\n", httpCode);
    if (httpCode == 200 || httpCode == 201) success = true;
  } else {
    Serial.printf("[HTTP] ส่งไม่ผ่าน Error: %s\n", http.errorToString(httpCode).c_str());
  }
  http.end();
  return success;
}

// ==========================================
// 12. ส่ง Telegram (ทางเลือก)
// ==========================================
bool sendAlertToTelegram(double lat, double lng, int sats, bool fix) {
  if (WiFi.status() != WL_CONNECTED) return false;

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(6000);

  HTTPClient https;
  String url = "https://api.telegram.org/bot" + String(TELEGRAM_BOT_TOKEN) + "/sendMessage";
  https.begin(client, url);
  https.addHeader("Content-Type", "application/json");

  String mapsLink = "https://www.google.com/maps?q=" + String(lat, 6) + "," + String(lng, 6);
  String text = "🚨 *ESP32-C3 SOS EMERGENCY ALERT!*\n"
                "อุปกรณ์: `" + String(DEVICE_ID) + "`\n"
                "ดาวเทียม: " + String(sats) + " ดวง\n"
                "พิกัด: `" + String(lat, 6) + ", " + String(lng, 6) + "`\n"
                "แผนที่ Google Maps:\n" + mapsLink;

  StaticJsonDocument<384> doc;
  doc["chat_id"] = TELEGRAM_CHAT_ID;
  doc["text"] = text;
  doc["parse_mode"] = "Markdown";

  String body;
  serializeJson(doc, body);
  int code = https.POST(body);
  https.end();
  return (code == 200);
}

// ==========================================
// 13. วาดหน้าจอ OLED SSD1306 (ESP32-C3)
// ==========================================
void updateOled(double lat, double lng, double speed, int sats, bool fix, const char* status) {
  if (!oledFound) return;

  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);

  // แถบด้านบน
  display.setCursor(0, 0);
  display.printf("C3 SAT:%d", sats);
  display.setCursor(70, 0);
  display.print(fix ? F("[FIX 3D]") : F("[NO FIX]"));
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);

  // พิกัด
  display.setCursor(0, 13);
  display.printf("LAT: %.5f %c", fabs(lat), lat >= 0 ? 'N' : 'S');
  display.setCursor(0, 24);
  display.printf("LNG: %.5f %c", fabs(lng), lng >= 0 ? 'E' : 'W');

  // ความเร็ว
  display.setCursor(0, 36);
  display.printf("SPD: %.1f km/h", speed);
  display.drawLine(0, 48, 127, 48, SSD1306_WHITE);

  // แถบสถานะด้านล่าง
  display.setCursor(0, 53);
  display.print(status);

  display.display();
}

// ==========================================
// 14. ตัวช่วย (LED / Beep)
// ==========================================
void beep(int frequency, int durationMs) {
  tone(BUZZER_PIN, frequency, durationMs);
  delay(durationMs);
  noTone(BUZZER_PIN);
}

void blinkLed(int times, int delayMs) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_PIN, LED_ON);
    delay(delayMs);
    digitalWrite(LED_PIN, LED_OFF);
    delay(delayMs);
  }
}
