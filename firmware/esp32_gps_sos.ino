/**
 * ==============================================================================
 * โครงการ: ESP32 GPS Emergency SOS Notification System with OLED Display
 * คำอธิบาย: ระบบแจ้งเตือนฉุกเฉินพร้อมส่งพิกัด GPS แบบเรียลไทม์เมื่อกดปุ่ม
 *          มีหน้าจอจำลองสถานะบนตัวเครื่องผ่าน OLED SSD1306 (128x64)
 * แจ้งเตือน 2 ช่องทาง:
 *   1. Web Dashboard & Realistic Virtual Simulator (REST API + WebSocket)
 *   2. Mobile Push Notification ผ่าน Telegram Bot API (iOS & Android)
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
// 1. การตั้งค่าการเชื่อมต่อ (Configuration)
// ==========================================
const char* WIFI_SSID     = "YOUR_WIFI_SSID";         // เปลี่ยนเป็นชื่อ WiFi ของคุณ
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";     // เปลี่ยนเป็นรหัสผ่าน WiFi

const char* DEVICE_ID     = "ESP32-SOS-UNIT-01";

// ที่อยู่ Web Dashboard Server (IP หรือ โดเมนของเซิร์ฟเวอร์ Node.js)
const char* SERVER_URL    = "http://192.168.1.112:3000/api/alert"; 

// การตั้งค่าแจ้งเตือนเข้ามือถือผ่าน Telegram Bot
const bool  ENABLE_TELEGRAM      = false; // ปรับเป็น true เมื่อใส่ Token แล้ว
const char* TELEGRAM_BOT_TOKEN   = "YOUR_TELEGRAM_BOT_TOKEN";
const char* TELEGRAM_CHAT_ID     = "YOUR_TELEGRAM_CHAT_ID";

// เปิด/ปิด การใช้งานหน้าจอแสดงผล OLED SSD1306 (I2C)
#define ENABLE_OLED true
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_RESET    -1
#define SCREEN_ADDRESS 0x3C // หรือ 0x3D ขึ้นกับโมดูล

// ==========================================
// 2. กำหนดขา Hardware (Pin Assignments)
// ==========================================
#define GPS_RX_PIN    16   // ESP32 GPIO16 ต่อกับ TX ของ GPS Module (NEO-6M/8M)
#define GPS_TX_PIN    17   // ESP32 GPIO17 ต่อกับ RX ของ GPS Module
#define GPS_BAUD_RATE 9600 // อัตรา Baud ปกติของ NEO-6M

#define OLED_SDA_PIN  21   // ขา I2C Data ของจอ OLED
#define OLED_SCL_PIN  22   // ขา I2C Clock ของจอ OLED

#define BUTTON_PIN    4    // สวิตช์ปุ่มกด SOS (ต่อขา 4 กับ GND ภายในมี Pull-up)
#define LED_PIN       2    // ไฟแสดงสถานะ (Onboard LED บนบอร์ด ESP32)
#define BUZZER_PIN    18   // ขาขับ Buzzer ส่งเสียงแจ้งเตือน

// ==========================================
// 3. ตัวแปรระบบ (Global Variables & Objects)
// ==========================================
TinyGPSPlus gps;
HardwareSerial gpsSerial(2); // ใช้งาน UART2 ของ ESP32
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);

// ระบบ Debounce สำหรับปุ่มกด
int lastButtonState       = HIGH;
int currentButtonState    = HIGH;
unsigned long lastDebounceTime = 0;
const unsigned long DEBOUNCE_DELAY = 50; // 50 ms

// ระบบ Cooldown ป้องกันการกดย้ำรัวๆ (Rate Limiting)
unsigned long lastTriggerTime = 0;
const unsigned long TRIGGER_COOLDOWN = 3000; // 3 วินาที

// ตัวแปรเก็บพิกัดล่าสุดที่สมบูรณ์ (Fallback Position)
double lastValidLat = 13.75630;
double lastValidLng = 100.50180;
bool hasEverFixed = false;
bool isTransmitting = false;

// ฟังก์ชันต้นแบบ
void checkButtonPress();
void triggerSOSAlert();
bool sendAlertToWebServer(double lat, double lng, double alt, double speed, int sats, double hdop, bool fix);
bool sendAlertToTelegram(double lat, double lng, int sats, bool fix);
void updateOledScreen(double lat, double lng, double speed, int sats, bool fix, const char* statusMsg);
void beep(int frequency, int durationMs);
void blinkLed(int times, int delayMs);

// ==========================================
// 4. ฟังก์ชัน Setup เริ่มการทำงาน
// ==========================================
void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println(F("\n========================================================"));
  Serial.println(F("🚀 เริ่มต้นระบบ ESP32 GPS Emergency SOS System"));
  Serial.println(F("========================================================"));

  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  digitalWrite(BUZZER_PIN, LOW);

  // เริ่มต้นจอแสดงผล OLED
#if ENABLE_OLED
  Wire.begin(OLED_SDA_PIN, OLED_SCL_PIN);
  if (display.begin(SSD1306_SWITCHCAPVCC, SCREEN_ADDRESS)) {
    Serial.println(F("[OLED] เริ่มต้นหน้าจอสำเร็จ"));
    display.clearDisplay();
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(10, 16);
    display.println(F("ESP32 GPS SOS"));
    display.setCursor(10, 32);
    display.println(F("SYSTEM BOOTING..."));
    display.display();
  } else {
    Serial.println(F("⚠️ [OLED] ไม่พบจอ SSD1306 (ตรวจสอบที่อยู่ I2C 0x3C)"));
  }
#endif

  // เริ่มต้น Hardware Serial สำหรับ GPS Module
  gpsSerial.begin(GPS_BAUD_RATE, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.println(F("[GPS] กำลังเริ่มต้นการเชื่อมต่อโมดูล GPS (UART2)..."));

  connectWiFi();

  beep(1000, 150);
  delay(100);
  beep(1500, 150);
  Serial.println(F("✅ ระบบพร้อมใช้งาน! รอรับคำสั่งจากการกดปุ่ม SOS..."));

  updateOledScreen(lastValidLat, lastValidLng, 0.0, 0, false, "READY - WAITING FIX");
}

// ==========================================
// 5. วงรอบการทำงานหลัก (Main Loop)
// ==========================================
void loop() {
  // อ่านข้อมูล NMEA จาก GPS ตลอดเวลาแบบ Non-blocking
  while (gpsSerial.available() > 0) {
    char c = gpsSerial.read();
    gps.encode(c);
  }

  // จดจำพิกัดล่าสุดที่ผ่านการ Fix แล้วไว้สำรองกรณีฉุกเฉิน
  if (gps.location.isValid()) {
    lastValidLat = gps.location.lat();
    lastValidLng = gps.location.lng();
    hasEverFixed = true;
  }

  // อัปเดตหน้าจอ OLED ทุกๆ 1 วินาที
  static unsigned long lastOledUpdate = 0;
  if (!isTransmitting && (millis() - lastOledUpdate > 1000)) {
    lastOledUpdate = millis();
    double currentLat = gps.location.isValid() ? gps.location.lat() : lastValidLat;
    double currentLng = gps.location.isValid() ? gps.location.lng() : lastValidLng;
    double currentSpeed = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
    int currentSats = gps.satellites.isValid() ? gps.satellites.value() : 0;
    bool hasFix = gps.location.isValid();

    const char* status = hasFix ? "SYSTEM READY (FIX OK)" : "SEARCHING SATELLITES...";
    updateOledScreen(currentLat, currentLng, currentSpeed, currentSats, hasFix, status);
  }

  // ตรวจจับการกดปุ่ม SOS
  checkButtonPress();

  // ตรวจสอบสถานะ WiFi อัตโนมัติ
  if (WiFi.status() != WL_CONNECTED) {
    static unsigned long lastWifiCheck = 0;
    if (millis() - lastWifiCheck > 10000) {
      lastWifiCheck = millis();
      Serial.println(F("⚠️ WiFi หลุด กำลังพยายามเชื่อมต่อใหม่..."));
      WiFi.reconnect();
    }
  }
}

// ==========================================
// 6. ฟังก์ชันจัดการการเชื่อมต่อ WiFi
// ==========================================
void connectWiFi() {
  Serial.printf("[WiFi] กำลังเชื่อมต่อเข้าเครือข่าย: %s\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 15000) {
    digitalWrite(LED_PIN, !digitalRead(LED_PIN));
    delay(200);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(LED_PIN, HIGH);
    Serial.println(F("\n[WiFi] เชื่อมต่อสำเร็จ!"));
    Serial.printf("[WiFi] IP Address: %s\n", WiFi.localIP().toString().c_str());
  } else {
    digitalWrite(LED_PIN, LOW);
    Serial.println(F("\n⚠️ [WiFi] เชื่อมต่อไม่สำเร็จ จะพยายามเชื่อมต่อใหม่ในพื้นหลัง"));
  }
}

// ==========================================
// 7. ตรวจจับการกดปุ่ม SOS (Software Debounce)
// ==========================================
void checkButtonPress() {
  int reading = digitalRead(BUTTON_PIN);

  if (reading != lastButtonState) {
    lastDebounceTime = millis();
  }

  if ((millis() - lastDebounceTime) > DEBOUNCE_DELAY) {
    if (reading != currentButtonState) {
      currentButtonState = reading;
      if (currentButtonState == LOW) {
        if (millis() - lastTriggerTime > TRIGGER_COOLDOWN) {
          lastTriggerTime = millis();
          Serial.println(F("\n🚨🚨🚨 [SOS TRIGGERED] ตรวจพบการกดปุ่มฉุกเฉิน! 🚨🚨🚨"));
          triggerSOSAlert();
        } else {
          Serial.println(F("⏳ [Cooldown] ข้ามการกดซ้ำที่รวดเร็วเกินไป"));
        }
      }
    }
  }

  lastButtonState = reading;
}

// ==========================================
// 8. ขั้นตอนการส่งสัญญาณแจ้งเตือนฉุกเฉิน
// ==========================================
void triggerSOSAlert() {
  isTransmitting = true;
  beep(2200, 250);

  double lat = 0.0;
  double lng = 0.0;
  double alt = 0.0;
  double speed = 0.0;
  int sats = gps.satellites.isValid() ? gps.satellites.value() : 0;
  double hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 99.9;
  bool hasFix = false;

  if (gps.location.isValid()) {
    lat = gps.location.lat();
    lng = gps.location.lng();
    alt = gps.altitude.isValid() ? gps.altitude.meters() : 0.0;
    speed = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
    hasFix = true;
  } else if (hasEverFixed) {
    lat = lastValidLat;
    lng = lastValidLng;
    hasFix = false;
  } else {
    lat = 13.75630;
    lng = 100.50180;
    hasFix = false;
  }

  // อัปเดตหน้าจอ OLED ให้กระพริบเตือนฉุกเฉิน
  updateOledScreen(lat, lng, speed, sats, hasFix, "🚨 SOS TRANSMITTING!");

  bool webSuccess = sendAlertToWebServer(lat, lng, alt, speed, sats, hdop, hasFix);
  bool telegramSuccess = false;
  if (ENABLE_TELEGRAM) {
    telegramSuccess = sendAlertToTelegram(lat, lng, sats, hasFix);
  }

  if (webSuccess || telegramSuccess) {
    Serial.println(F("🎉 [RESULT] ส่งข้อมูลแจ้งเตือนฉุกเฉินเรียบร้อยแล้ว!"));
    updateOledScreen(lat, lng, speed, sats, hasFix, "✅ SOS SENT OK!");
    blinkLed(3, 100);
    beep(2500, 100);
    delay(100);
    beep(2500, 200);
  } else {
    Serial.println(F("❌ [RESULT] ล้มเหลวในการส่งข้อมูล"));
    updateOledScreen(lat, lng, speed, sats, hasFix, "❌ SEND FAILED!");
    blinkLed(6, 50);
  }

  delay(2000);
  isTransmitting = false;
}

// ==========================================
// 9. ฟังก์ชันแสดงผลบนหน้าจอ OLED SSD1306
// ==========================================
void updateOledScreen(double lat, double lng, double speed, int sats, bool fix, const char* statusMsg) {
#if ENABLE_OLED
  display.clearDisplay();

  // แถบด้านบน: ดาวเทียม และ สถานะ Fix
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.printf("SAT:%2d %s", sats, fix ? "[3D FIX]" : "[NO FIX]");

  display.setCursor(88, 0);
  display.print(F("BAT:92%"));
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);

  // พิกัด ละติจูด / ลองจิจูด
  display.setCursor(0, 13);
  display.printf("LAT: %.5f %c", fabs(lat), lat >= 0 ? 'N' : 'S');

  display.setCursor(0, 24);
  display.printf("LNG: %.5f %c", fabs(lng), lng >= 0 ? 'E' : 'W');

  // ความเร็ว
  display.setCursor(0, 36);
  display.printf("SPD: %4.1f km/h", speed);

  display.drawLine(0, 48, 127, 48, SSD1306_WHITE);

  // แถบสถานะด้านล่าง
  display.setCursor(0, 52);
  display.print(statusMsg);

  display.display();
#endif
}

// ==========================================
// 10. ส่งข้อมูลเข้า Web Dashboard Server
// ==========================================
bool sendAlertToWebServer(double lat, double lng, double alt, double speed, int sats, double hdop, bool fix) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println(F("[HTTP] ไม่สามารถส่งได้: ไม่ได้เชื่อมต่อ WiFi"));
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
  doc["battery_level"] = 92;
  doc["notes"]         = fix ? "ตำแหน่งแม่นยำจากดาวเทียม" : "สัญญาณดาวเทียมอ่อน/อยู่ในอาคาร";

  String requestBody;
  serializeJson(doc, requestBody);

  Serial.printf("[HTTP] กำลังส่งข้อมูลไปยัง %s ...\n", SERVER_URL);
  int httpResponseCode = http.POST(requestBody);

  bool success = false;
  if (httpResponseCode > 0) {
    Serial.printf("[HTTP] ส่งสำเร็จ! Response Code: %d\n", httpResponseCode);
    if (httpResponseCode == 200 || httpResponseCode == 201) {
      success = true;
    }
  } else {
    Serial.printf("[HTTP] ส่งล้มเหลว! Error: %s\n", http.errorToString(httpResponseCode).c_str());
  }

  http.end();
  return success;
}

// ==========================================
// 11. ส่งแจ้งเตือนตรงเข้า Telegram Bot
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

  String fixText = fix ? "✅ ระบุพิกัดสำเร็จ" : "⚠️ สัญญาณดาวเทียมอ่อน (No Fix)";
  String mapsLink = "https://www.google.com/maps?q=" + String(lat, 6) + "," + String(lng, 6);

  String messageText = "🚨 *แจ้งเตือนเหตุฉุกเฉิน (ESP32 SOS)!*\n"
                       "อุปกรณ์: `" + String(DEVICE_ID) + "`\n"
                       "สถานะ: " + fixText + "\n"
                       "ดาวเทียม: " + String(sats) + " ดวง\n"
                       "พิกัด: `" + String(lat, 6) + ", " + String(lng, 6) + "`\n\n"
                       "🗺️ แผนที่นำทาง:\n" + mapsLink;

  StaticJsonDocument<512> doc;
  doc["chat_id"] = TELEGRAM_CHAT_ID;
  doc["text"] = messageText;
  doc["parse_mode"] = "Markdown";

  String payload;
  serializeJson(doc, payload);

  int code = https.POST(payload);
  https.end();

  return (code == 200);
}

// ==========================================
// 12. ฟังก์ชันเสริม (Helper Functions)
// ==========================================
void beep(int frequency, int durationMs) {
  tone(BUZZER_PIN, frequency, durationMs);
  delay(durationMs);
  noTone(BUZZER_PIN);
}

void blinkLed(int times, int delayMs) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_PIN, HIGH);
    delay(delayMs);
    digitalWrite(LED_PIN, LOW);
    delay(delayMs);
  }
}
