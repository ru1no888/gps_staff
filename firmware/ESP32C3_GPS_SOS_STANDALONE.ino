/**
 * โค้ดฉบับเต็ม: ESP32-C3 GPS Emergency SOS with Smart WiFi Config Portal
 */

#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

// 1. ขา Hardware ESP32-C3
#define GPS_RX_PIN    4    // ต่อ TX ของ GPS เข้า GPIO 4 (UART1)
#define GPS_TX_PIN    5    // ต่อ RX ของ GPS เข้า GPIO 5 (UART1)
#define GPS_BAUD      9600

#define OLED_SDA_PIN  6    // ขา SDA ของจอ OLED
#define OLED_SCL_PIN  7    // ขา SCL ของจอ OLED
#define SCREEN_WIDTH  128
#define SCREEN_HEIGHT 64

#define BUTTON_PIN    9    // GPIO 9 = ปุ่ม BOOT บนบอร์ด (Active-LOW)
#define LED_PIN       8    // GPIO 8 = ไฟ Onboard LED (ESP32-C3 Super Mini)
#define BUZZER_PIN    3    // GPIO 3 = ลำโพง Buzzer

#define LED_ON        LOW  // ESP32-C3 Super Mini Active-LOW
#define LED_OFF       HIGH

// 2. ตัวแปรสำหรับ Config Portal
const char* AP_SSID = "ESP32-C3-SOS-CONFIG";
const byte DNS_PORT = 53;
DNSServer dnsServer;
WebServer server(80);
Preferences preferences;

String savedSSID      = "";
String savedPassword  = "";
String savedServerUrl = "http://192.168.1.112:3000/api/alert";
String savedDeviceId  = "ESP32-C3-SOS-UNIT";

bool isConfigMode = false;

// 3. ตัวแปร GPS และแจ้งเตือน
TinyGPSPlus gps;
HardwareSerial gpsSerial(1); // ใช้งาน UART1 สำหรับ ESP32-C3
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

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

void loadConfig();
void saveConfig(String ssid, String pass, String srvUrl, String devId);
void startConfigPortal();
void handlePortalRoot();
void handlePortalSave();
void runI2CScanner();
bool connectToSavedWiFi();
void checkButtonPress();
void checkResetButtonHold();
void triggerSOSAlert();
bool sendAlertToWebServer(double lat, double lng, double alt, double speed, int sats, double hdop, bool fix);
void updateOled(double lat, double lng, double speed, int sats, bool fix, const char* status);
void beep(int frequency, int durationMs);

void setup() {
  Serial.begin(115200);
  delay(1200);

  Serial.println(F("\n========================================================"));
  Serial.println(F("🚀 เริ่มต้นระบบ ESP32-C3 GPS Emergency SOS"));
  Serial.println(F("========================================================"));

  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(LED_PIN, LED_OFF);

  // 1. ตรวจสอบจอ OLED
  runI2CScanner();
  if (oledFound) {
    if (display.begin(SSD1306_SWITCHCAPVCC, oledAddress)) {
      display.clearDisplay();
      display.setTextSize(1);
      display.setTextColor(SSD1306_WHITE);
      display.setCursor(0, 8);
      display.println(F("ESP32-C3 SOS BOOT"));
      display.setCursor(0, 26);
      display.println(F("SMART WIFI SYSTEM"));
      display.setCursor(0, 46);
      display.println(F("CHECKING CONFIG..."));
      display.display();
      delay(1000);
    }
  }

  // 2. เริ่มต้น GPS ผ่าน UART1 (RX=4, TX=5)
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.printf("[GPS] เริ่มต้น UART1 สำเร็จ (RX: GPIO %d, TX: GPIO %d)\n", GPS_RX_PIN, GPS_TX_PIN);

  // 3. โหลดการตั้งค่า WiFi จาก Flash Memory
  loadConfig();

  // 4. ตรวจสอบการกดปุ่ม BOOT ตอนเปิดเครื่อง
  if (digitalRead(BUTTON_PIN) == LOW) {
    Serial.println(F("⚠️ [BOOT] กดปุ่ม BOOT ตอนเปิดเครื่อง -> เข้าโหมดตั้งค่า WiFi ทันที!"));
    startConfigPortal();
    return;
  }

  // 5. พยายามเชื่อมต่อ WiFi เดิมที่บันทึกไว้
  if (savedSSID.length() > 0) {
    bool connected = connectToSavedWiFi();
    if (!connected) {
      Serial.println(F("⚠️ ต่อ WiFi เดิมไม่สำเร็จ -> เริ่มต้นปล่อย WiFi Hotspot เพื่อตั้งค่า"));
      startConfigPortal();
    }
  } else {
    Serial.println(F("ℹ️ ยังไม่มีการบันทึก WiFi -> ปล่อย Hotspot เพื่อตั้งค่าครั้งแรก"));
    startConfigPortal();
  }

  if (!isConfigMode) {
    beep(1200, 150); delay(100); beep(1800, 150);
    Serial.println(F("✅ ระบบพร้อมใช้งานเต็มรูปแบบ! (กดปุ่ม BOOT หรือพิมพ์ 'sos' เพื่อส่งพิกัดฉุกเฉิน)"));
    updateOled(lastValidLat, lastValidLng, 0.0, 0, false, "READY (PRESS BOOT)");
  }
}

void loop() {
  if (isConfigMode) {
    dnsServer.processNextRequest();
    server.handleClient();
    static unsigned long lastBlink = 0;
    if (millis() - lastBlink > 300) {
      lastBlink = millis();
      digitalWrite(LED_PIN, !digitalRead(LED_PIN));
    }
    return;
  }

  while (gpsSerial.available() > 0) {
    char c = gpsSerial.read();
    gps.encode(c);
    gpsBytesReceived++;
  }

  if (gps.location.isValid()) {
    lastValidLat = gps.location.lat();
    lastValidLng = gps.location.lng();
    hasEverFixed = true;
  }

  static unsigned long lastOled = 0;
  if (millis() - lastOled > 1000) {
    lastOled = millis();
    double lat = gps.location.isValid() ? gps.location.lat() : lastValidLat;
    double lng = gps.location.isValid() ? gps.location.lng() : lastValidLng;
    double spd = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
    int sats   = gps.satellites.isValid() ? gps.satellites.value() : 0;
    bool fix   = gps.location.isValid();

    const char* status = fix ? "FIX OK (READY)" : (gpsBytesReceived > 10 ? "SEARCHING SATS..." : "CHECK GPS WIRE!");
    updateOled(lat, lng, spd, sats, fix, status);
  }

  checkButtonPress();
  checkResetButtonHold();

  if (Serial.available() > 0) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim(); cmd.toLowerCase();
    if (cmd == "sos") triggerSOSAlert();
    else if (cmd == "reset") {
      preferences.begin("sos_config", false);
      preferences.clear();
      preferences.end();
      Serial.println(F("🧹 ล้างค่า WiFi เรียบร้อย! กำลังรีสตาร์ท..."));
      delay(500); ESP.restart();
    }
  }
}

void loadConfig() {
  preferences.begin("sos_config", true);
  savedSSID      = preferences.getString("ssid", "");
  savedPassword  = preferences.getString("pass", "");
  savedServerUrl = preferences.getString("srv", "http://192.168.1.112:3000/api/alert");
  savedDeviceId  = preferences.getString("dev", "ESP32-C3-SOS-UNIT");
  preferences.end();
  Serial.printf("[CONFIG] บันทึกในชิป -> SSID: '%s', Server: '%s'\n", savedSSID.c_str(), savedServerUrl.c_str());
}

void saveConfig(String ssid, String pass, String srvUrl, String devId) {
  preferences.begin("sos_config", false);
  preferences.putString("ssid", ssid);
  preferences.putString("pass", pass);
  preferences.putString("srv", srvUrl);
  preferences.putString("dev", devId);
  preferences.end();
  Serial.println(F("[CONFIG] บันทึกการตั้งค่าลง Flash สำเร็จ!"));
}

void startConfigPortal() {
  isConfigMode = true;
  digitalWrite(LED_PIN, LED_ON);

  Serial.println(F("\n--------------------------------------------------------"));
  Serial.println(F("📱 เริ่มต้น WiFi Config Portal:"));
  Serial.printf("   1. ใช้มือถือเชื่อมต่อ WiFi ชื่อ: '%s'\n", AP_SSID);
  Serial.println(F("   2. หน้าต่างจะเด้งขึ้นมาอัตโนมัติ (หรือเปิดไปที่ http://192.168.4.1)"));
  Serial.println(F("--------------------------------------------------------\n"));

  WiFi.mode(WIFI_AP);
  WiFi.softAP(AP_SSID);
  delay(500);

  IPAddress apIP = WiFi.softAPIP();
  dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
  dnsServer.start(DNS_PORT, "*", apIP);

  server.on("/", handlePortalRoot);
  server.on("/save", HTTP_POST, handlePortalSave);
  server.onNotFound(handlePortalRoot);
  server.begin();

  if (oledFound) {
    display.clearDisplay();
    display.setTextSize(1);
    display.setCursor(0, 0);
    display.println(F("WIFI CONFIG MODE"));
    display.drawLine(0, 9, 127, 9, SSD1306_WHITE);
    display.setCursor(0, 16);
    display.println(F("CONNECT TO WIFI:"));
    display.setCursor(0, 28);
    display.printf("%s\n", AP_SSID);
    display.setCursor(0, 42);
    display.println(F("OPEN BROWSER:"));
    display.setCursor(0, 54);
    display.println(F("http://192.168.4.1"));
    display.display();
  }
}

void handlePortalRoot() {
  int n = WiFi.scanNetworks();
  String optionsHtml = "";
  for (int i = 0; i < n; ++i) {
    String netSSID = WiFi.SSID(i);
    int netRSSI = WiFi.RSSI(i);
    optionsHtml += "<option value='" + netSSID + "'>" + netSSID + " (" + String(netRSSI) + " dBm)</option>";
  }

  String html = R"rawliteral(
<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ตั้งค่า WiFi - ESP32-C3 SOS</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc; padding: 20px; margin: 0; }
    .card { background: #1e293b; border-radius: 14px; padding: 24px; max-width: 420px; margin: 0 auto; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
    h2 { margin-top: 0; color: #38bdf8; text-align: center; }
    p { font-size: 0.9rem; color: #94a3b8; text-align: center; }
    label { display: block; font-weight: 600; margin-top: 14px; font-size: 0.85rem; color: #cbd5e1; }
    select, input { width: 100%; box-sizing: border-box; padding: 12px; margin-top: 6px; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #fff; font-size: 0.95rem; }
    select:focus, input:focus { border-color: #38bdf8; outline: none; }
    button { width: 100%; background: linear-gradient(135deg, #0284c7, #0369a1); color: #fff; border: none; padding: 14px; border-radius: 8px; font-size: 1rem; font-weight: 700; margin-top: 24px; cursor: pointer; }
    button:active { filter: brightness(0.9); }
    .footer { text-align: center; font-size: 0.75rem; color: #64748b; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="card">
    <h2>🛰️ ESP32-C3 SOS Setup</h2>
    <p>เลือก WiFi ที่ต้องการให้อุปกรณ์เชื่อมต่อ</p>
    <form action="/save" method="POST">
      <label>📡 เลือก WiFi ที่ตรวจพบ:</label>
      <select name="ssid_select" onchange="if(this.value) document.getElementById('ssid_input').value=this.value;">
        <option value="">-- แตะเลือกชื่อ WiFi --</option>
        )rawliteral" + optionsHtml + R"rawliteral(
      </select>

      <label>หรือพิมพ์ชื่อ WiFi เอง:</label>
      <input type="text" id="ssid_input" name="ssid" placeholder="ชื่อ WiFi (SSID)" value=")rawliteral" + savedSSID + R"rawliteral(" required>

      <label>🔑 รหัสผ่าน WiFi:</label>
      <input type="password" name="password" placeholder="รหัสผ่าน WiFi" value=")rawliteral" + savedPassword + R"rawliteral(">

      <label>🌐 ที่อยู่เซิร์ฟเวอร์ (Server URL):</label>
      <input type="text" name="server_url" value=")rawliteral" + savedServerUrl + R"rawliteral(" required>

      <label>🆔 รหัสประจำอุปกรณ์ (Device ID):</label>
      <input type="text" name="device_id" value=")rawliteral" + savedDeviceId + R"rawliteral(" required>

      <button type="submit">💾 บันทึกและเชื่อมต่อทันที</button>
    </form>
    <div class="footer">ESP32-C3 Smart Captive Portal • Antigravity</div>
  </div>
</body>
</html>
)rawliteral";

  server.send(200, "text/html", html);
}

void handlePortalSave() {
  String newSSID = server.arg("ssid");
  String newPass = server.arg("password");
  String newSrv  = server.arg("server_url");
  String newDev  = server.arg("device_id");

  newSSID.trim(); newPass.trim(); newSrv.trim(); newDev.trim();

  if (newSSID.length() > 0) {
    saveConfig(newSSID, newPass, newSrv, newDev);

    String successHtml = R"rawliteral(
<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>บันทึกสำเร็จ</title>
  <style>
    body { font-family: sans-serif; background: #0f172a; color: #fff; text-align: center; padding: 40px 20px; }
    .box { background: #1e293b; padding: 30px; border-radius: 12px; max-width: 360px; margin: auto; }
    h2 { color: #34d399; }
  </style>
</head>
<body>
  <div class="box">
    <h2>✅ บันทึกข้อมูลสำเร็จ!</h2>
    <p>อุปกรณ์กำลังรีบูตและเชื่อมต่อไปยัง WiFi: <b>)rawliteral" + newSSID + R"rawliteral(</b></p>
    <p>คุณสามารถปิดหน้านี้ และเชื่อมต่อเน็ตตามปกติได้เลยครับ</p>
  </div>
</body>
</html>
)rawliteral";
    server.send(200, "text/html", successHtml);
    delay(1500);
    ESP.restart();
  } else {
    server.send(400, "text/plain", "Error: SSID is empty");
  }
}

bool connectToSavedWiFi() {
  Serial.printf("[WiFi] กำลังเชื่อมต่อเข้า SSID: %s\n", savedSSID.c_str());
  WiFi.mode(WIFI_STA);
  WiFi.begin(savedSSID.c_str(), savedPassword.c_str());

  if (oledFound) {
    display.clearDisplay();
    display.setTextSize(1);
    display.setCursor(0, 10);
    display.println(F("CONNECTING WIFI..."));
    display.setCursor(0, 28);
    display.println(savedSSID);
    display.display();
  }

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 12000) {
    digitalWrite(LED_PIN, !digitalRead(LED_PIN));
    delay(200);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(LED_PIN, LED_ON);
    Serial.println(F("\n[WiFi] เชื่อมต่อสำเร็จ!"));
    Serial.printf("[WiFi] IP: %s | RSSI: %d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
    return true;
  } else {
    digitalWrite(LED_PIN, LED_OFF);
    Serial.println(F("\n⚠️ [WiFi] เชื่อมต่อไม่สำเร็จ"));
    return false;
  }
}

void checkResetButtonHold() {
  static unsigned long holdStartTime = 0;
  static bool isHolding = false;

  if (digitalRead(BUTTON_PIN) == LOW) {
    if (!isHolding) {
      isHolding = true;
      holdStartTime = millis();
    } else {
      if (millis() - holdStartTime > 5000) {
        beep(1000, 100); delay(100); beep(1000, 100); delay(100); beep(2000, 500);
        Serial.println(F("\n🧹 [RESET] กดปุ่ม BOOT ค้าง 5 วิ -> ล้างค่า WiFi!"));
        
        preferences.begin("sos_config", false);
        preferences.clear();
        preferences.end();

        if (oledFound) {
          display.clearDisplay();
          display.setTextSize(1);
          display.setCursor(0, 20);
          display.println(F("WIFI CLEARED!"));
          display.setCursor(0, 36);
          display.println(F("RESTARTING AP..."));
          display.display();
        }
        delay(1200);
        ESP.restart();
      }
    }
  } else {
    isHolding = false;
  }
}

void checkButtonPress() {
  int reading = digitalRead(BUTTON_PIN);
  if (reading != lastButtonState) lastDebounceTime = millis();

  if ((millis() - lastDebounceTime) > DEBOUNCE_DELAY) {
    if (reading != currentButtonState) {
      currentButtonState = reading;
      if (currentButtonState == LOW) {
        if (millis() - lastTriggerTime > TRIGGER_COOLDOWN) {
          lastTriggerTime = millis();
          Serial.println(F("\n🚨🚨🚨 [SOS TRIGGERED] ตรวจพบการกดปุ่มฉุกเฉิน (GPIO 9)! 🚨🚨🚨"));
          triggerSOSAlert();
        }
      }
    }
  }
  lastButtonState = reading;
}

void triggerSOSAlert() {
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
  bool ok = sendAlertToWebServer(lat, lng, alt, spd, sats, hdop, fix);

  if (ok) {
    Serial.println(F("🎉 [RESULT] ส่งสัญญาณแจ้งเตือนเข้า Web Dashboard สำเร็จ!"));
    updateOled(lat, lng, spd, sats, fix, "✅ SOS SENT OK!");
    beep(2500, 100); delay(100); beep(2500, 200);
  } else {
    Serial.println(F("❌ [RESULT] ส่งข้อมูลไม่สำเร็จ"));
    updateOled(lat, lng, spd, sats, fix, "❌ SEND FAILED!");
  }
}

bool sendAlertToWebServer(double lat, double lng, double alt, double speed, int sats, double hdop, bool fix) {
  if (WiFi.status() != WL_CONNECTED) return false;

  HTTPClient http;
  http.begin(savedServerUrl.c_str());
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(5000);

  StaticJsonDocument<384> doc;
  doc["device_id"]     = savedDeviceId;
  doc["alert_type"]    = "SOS_BUTTON";
  doc["latitude"]      = lat;
  doc["longitude"]     = lng;
  doc["altitude"]      = alt;
  doc["speed_kmh"]     = speed;
  doc["satellites"]    = sats;
  doc["hdop"]          = hdop;
  doc["gps_fix"]       = fix;
  doc["battery_level"] = 95;
  doc["notes"]         = fix ? "ตำแหน่งแม่นยำจากดาวเทียม" : "สัญญาณดาวเทียมอ่อน/อยู่ในอาคาร";

  String body;
  serializeJson(doc, body);

  Serial.printf("[HTTP] กำลังส่งข้อมูลไปยัง %s ...\n", savedServerUrl.c_str());
  int httpCode = http.POST(body);
  bool success = (httpCode == 200 || httpCode == 201);
  Serial.printf("[HTTP] ผลการส่ง Status: %d\n", httpCode);
  http.end();
  return success;
}

void updateOled(double lat, double lng, double speed, int sats, bool fix, const char* status) {
  if (!oledFound) return;
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.printf("C3 SAT:%d %s", sats, fix ? "[FIX]" : "[NO FIX]");
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);
  display.setCursor(0, 14);
  display.printf("LAT: %.5f", lat);
  display.setCursor(0, 26);
  display.printf("LNG: %.5f", lng);
  display.setCursor(0, 38);
  display.printf("SPD: %.1f km/h", speed);
  display.drawLine(0, 49, 127, 49, SSD1306_WHITE);
  display.setCursor(0, 53);
  display.print(status);
  display.display();
}

void runI2CScanner() {
  Wire.begin(OLED_SDA_PIN, OLED_SCL_PIN);
  for (byte address = 1; address < 127; address++) {
    Wire.beginTransmission(address);
    if (Wire.endTransmission() == 0) {
      if (address == 0x3C || address == 0x3D) {
        oledFound = true;
        oledAddress = address;
        return;
      }
    }
  }
}

void beep(int frequency, int durationMs) {
  tone(BUZZER_PIN, frequency, durationMs);
  delay(durationMs);
  noTone(BUZZER_PIN);
}