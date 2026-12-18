/**
 * ==============================================================================
 * โครงการ: ESP32-S3 Live GPS Tracker & SOS Monitor (v3 - ใช้แค่ ESP32-S3 + GPS)
 * บอร์ด: ESP32-S3 (DevKitC-1 / N8R2 / N16R8 ฯลฯ)
 * โมดูล GPS: u-blox NEO-6M/7M/M8/M10 หรือ ATGM336H (9600 baud)
 * ------------------------------------------------------------------------------
 * ต่อสาย (มีแค่ 4 เส้น):
 *   GPS VCC -> 3V3 (หรือ 5V)      GPS GND -> GND
 *   GPS TX  -> GPIO 18             GPS RX  -> GPIO 17
 * ไม่ต้องมี OLED / Buzzer / ปุ่มเพิ่ม (ใช้ปุ่ม BOOT และไฟ RGB บนบอร์ด)
 *
 * ความสามารถ:
 *  - ไม่ล็อค WiFi: ใช้ WiFi ที่ตั้งผ่านหน้า Portal ก่อน แล้วลองรายชื่อสำรอง KNOWN_NETWORKS
 *    ถ้าไม่เจอ -> เปิด Hotspot "ESP32-S3-SOS-CONFIG" 3 นาที แล้วรีบูตลองใหม่
 *  - ไม่ล็อค IP: หา server.js ในวง WiFi เดียวกันเองผ่าน UDP
 *  - ยังไม่ได้ GPS -> ส่งตำแหน่งจริงล่าสุดที่จำไว้ใน NVS ก่อน (ถ้าไม่เคยจับได้เลยจึงใช้ตำแหน่งจำลอง setpos)
 *
 * ใช้งาน:
 *  - กดปุ่ม BOOT 1 ครั้ง          = ส่ง SOS
 *  - กดปุ่ม BOOT ค้าง 5 วินาที     = เปิดหน้าตั้งค่า WiFi
 *  - Serial (115200): sos | raw | status | portal | find | reset
 *                     ver | hw | cold | fix(คืนค่าโรงงาน GPS) | walk | setpos lat,lng | gpsclear
 *  - ไฟ RGB บนบอร์ด: เขียว = ต่อ WiFi แล้ว, น้ำเงินกะพริบ = โหมดตั้งค่า, แดง = ส่ง SOS
 *
 * Arduino IDE: Board = "ESP32S3 Dev Module"
 *   เสียบสายที่ช่อง "COM/UART" -> USB CDC On Boot = Disabled
 *   เสียบสายที่ช่อง "USB"      -> USB CDC On Boot = Enabled (ไม่งั้น Serial Monitor จะว่าง)
 * ไลบรารีที่ต้องติดตั้ง: TinyGPSPlus, ArduinoJson (v6 หรือ v7)
 * ==============================================================================
 */
#include <WiFi.h>
#include <WiFiMulti.h>
#include <WiFiUdp.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <ArduinoJson.h>

// ==============================================================================
// ⚙️ 1. ตั้งค่า (แก้เฉพาะตรงนี้ก็พอ)
// ==============================================================================
// รายชื่อ WiFi สำรอง (บอร์ดจะเลือกตัวที่เจอและแรงสุดเอง) — เพิ่ม/ลบได้ตามต้องการ
struct KnownNet { const char* ssid; const char* pass; };
const KnownNet KNOWN_NETWORKS[] = {
  { "IOT-RMUTI", "" },
  // { "findme",    "รหัสผ่าน" },
  // { "MyHotspot", "12345678" },
};

// URL สำรอง (ใช้เฉพาะตอนยังหาเซิร์ฟเวอร์อัตโนมัติไม่เจอ) — เว้นว่างได้
const char* FALLBACK_SERVER_URL = "";

const unsigned long SEND_INTERVAL_MS = 1000;   // ส่งพิกัดทุก 1 วินาที
const uint16_t DISCOVERY_PORT_SERVER = 4210;   // ต้องตรงกับ server.js
const uint16_t DISCOVERY_PORT_DEVICE = 4211;   // ต้องตรงกับ server.js
const unsigned long PORTAL_TIMEOUT_MS = 180000; // หน้าตั้งค่าเปิดค้าง 3 นาที (ถ้าไม่มีคนต่อ) แล้วรีบูตลองใหม่

// พิกัดจำลองตอนยังไม่มี GPS (มทร.อีสาน วิทยาเขตขอนแก่น)
const double BASE_LAT = 16.4282615;
const double BASE_LNG = 102.8635969;
double baseLat = BASE_LAT;   // ตั้งใหม่ได้ด้วยคำสั่ง setpos lat,lng (จำไว้ใน NVS)
double baseLng = BASE_LNG;
bool   simWalk = true;       // true = จำลองเดินวน / false = อยู่กับที่ (คำสั่ง walk)

// ==============================================================================
// 🔌 2. ขา ESP32-S3 (มีแค่ GPS 4 เส้น)
// ==============================================================================
#define GPS_RX_PIN    18   // ESP32 รับ  <- ต่อกับขา TX ของ GPS
#define GPS_TX_PIN    17   // ESP32 ส่ง  -> ต่อกับขา RX ของ GPS
#define GPS_BAUD      9600
#define BUTTON_PIN    0    // ปุ่ม BOOT บนบอร์ด (Active-LOW)

// ==============================================================================
// 🌐 3. ตัวแปรระบบ
// ==============================================================================
const char* AP_SSID = "ESP32-S3-SOS-CONFIG";
const byte DNS_PORT = 53;
DNSServer dnsServer;
WebServer server(80);
Preferences preferences;
WiFiMulti wifiMulti;
WiFiUDP udp;

String savedSSID     = "";
String savedPassword = "";
String serverUrl     = "";              // URL ที่ใช้งานอยู่จริง
String savedDeviceId = "ESP32-S3-GPS-UNIT";
bool   serverFromDiscovery = false;

bool isConfigMode = false;
unsigned long portalStartedAt = 0;
String cachedScanHtml = "";

TinyGPSPlus gps;
// ดาวเทียมที่ "มองเห็น" (จาก GSV) + ความแรงสัญญาณ เพื่อวินิจฉัยเสา/ที่โล่ง
TinyGPSCustom gsvInView(gps, "GPGSV", 3);
TinyGPSCustom gsvMsgNum(gps, "GPGSV", 2);
TinyGPSCustom gsvSnr[4] = {
  TinyGPSCustom(gps, "GPGSV", 7),  TinyGPSCustom(gps, "GPGSV", 11),
  TinyGPSCustom(gps, "GPGSV", 15), TinyGPSCustom(gps, "GPGSV", 19)
};
int satsInView = 0;
int bestSnr = 0;          // dB-Hz สูงสุดของดาวเทียมที่ได้ยิน (>=25 ถึงจะเริ่มล็อคได้)
int bestSnrCycle = 0;
HardwareSerial gpsSerial(1);

// ตำแหน่งจริงล่าสุดที่ GPS จับได้ (จำใน NVS) — แนวทางเดียวกับ sensor_common/gps_service.h ของ wildfire_lora
// รับพิกัดทันทีที่ GPS ส่งค่าใหม่ที่ valid แล้วบันทึกลงแฟลช เพื่อให้หลังรีบูต/หลุดสัญญาณยังมีตำแหน่งจริงใช้
// แทนการส่งตำแหน่งจำลอง (ตำแหน่งจำลองใช้เฉพาะตอนยังไม่เคยจับ GPS ได้เลย)
struct GpsLocation {
  double lat = 0.0;
  double lng = 0.0;
  double alt = 0.0;
  bool   valid = false;
};
GpsLocation lastFix;                       // ตำแหน่งล่าสุด (จาก GPS สด หรือโหลดจาก NVS)
GpsLocation savedFix;                      // ค่าที่อยู่ใน NVS ตอนนี้ (ใช้เทียบว่าควรเขียนใหม่ไหม)
unsigned long lastFixMs = 0;               // millis() ตอนได้พิกัดสดล่าสุด (0 = ยังไม่ได้ในรอบบูตนี้)
unsigned long lastFixSaveMs = 0;
const double GPS_SAVE_MIN_MOVE_M = 25.0;   // เขียนแฟลชใหม่เมื่อย้ายเกินนี้...
const unsigned long GPS_SAVE_MIN_INTERVAL_MS = 60000;  // ...และห่างจากครั้งก่อนอย่างน้อย 1 นาที (ถนอมแฟลช)
const unsigned long GPS_LIVE_MAX_AGE_MS = 3000;        // พิกัดเก่ากว่านี้ไม่นับเป็น fix สด

// ตำแหน่งที่จะส่งขึ้นเว็บ + บอกที่มา
enum GpsSource { SRC_LIVE, SRC_LAST_KNOWN, SRC_SIMULATED };
struct PositionReport {
  double lat, lng, alt, spd, hdop;
  bool fix;
  GpsSource source;
};

int lastButtonState = HIGH;
int currentButtonState = HIGH;
unsigned long lastDebounceTime = 0;
const unsigned long DEBOUNCE_DELAY = 50;
unsigned long lastTriggerTime = 0;
const unsigned long TRIGGER_COOLDOWN = 2000;

bool showRawNmea = false;
double walkAngle = 0.0;
int lastHttpResultCode = 0;
int consecutiveFails = 0;

// prototypes
void loadConfig();
void saveWifi(const String& ssid, const String& pass);
void saveServerUrl(const String& url);
void saveDeviceId(const String& id);
bool connectWiFi(unsigned long timeoutMs);
void maintainWiFi();
void handleDiscovery();
void sendDiscoveryRequest();
void startConfigPortal();
void handlePortalRoot();
void handlePortalSave();
void checkButton();
void triggerSOSAlert();
void pumpGps();
void captureGpsFix();
void loadLastFixFromNvs();
void saveLastFixToNvs();
void clearLastFixFromNvs();
PositionReport currentPosition(bool advanceSimulation);
const char* sourceLabel(GpsSource s);
bool sendToWebDashboard(const PositionReport& p, int sats, const char* alertType);
void printStatus();
void setLed(uint8_t r, uint8_t g, uint8_t b);
void ledOn();
void ledOff();
void toggleLed();
String htmlEscape(const String& s);

// ==============================================================================
// 🚀 SETUP
// ==============================================================================
void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.println(F("\n========================================================"));
  Serial.println(F("🚀 ESP32-S3 Live GPS Tracker v3 (Auto WiFi + Auto Server)"));
  Serial.println(F("========================================================"));

  pinMode(BUTTON_PIN, INPUT_PULLUP);
  ledOff();

  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.printf("[GPS] UART1 RX=GPIO%d TX=GPIO%d @%d\n", GPS_RX_PIN, GPS_TX_PIN, GPS_BAUD);

  loadConfig();
  loadLastFixFromNvs();
  gpsDetectBaud();
  gpsVersion();
  gpsHwStatus();

  // ขอเปิดหน้าตั้งค่าไว้จากรอบก่อน (กดค้าง 5 วิ / พิมพ์ portal)
  preferences.begin("sos_config", false);
  bool forcePortal = preferences.getBool("portal", false);
  if (forcePortal) preferences.putBool("portal", false);
  preferences.end();

  if (forcePortal) {
    Serial.println(F("[BOOT] Portal requested -> เปิดหน้าตั้งค่า WiFi"));
    startConfigPortal();
    return;
  }

  if (!connectWiFi(20000)) {
    Serial.println(F("[WIFI] ไม่เจอ WiFi ที่รู้จัก -> เปิดหน้าตั้งค่า (3 นาที)"));
    startConfigPortal();
    return;
  }

  udp.begin(DISCOVERY_PORT_DEVICE);
  sendDiscoveryRequest();

  Serial.println(F("✅ [READY] กำลังส่งพิกัดทุก 1 วินาที (หาเซิร์ฟเวอร์อัตโนมัติ)"));
  Serial.println(F("   คำสั่ง: sos | raw | status | portal | find | reset | ver | hw | cold | fix | walk | setpos lat,lng | gpsclear"));
  printStatus();
}

// ==============================================================================
// 🔄 LOOP
// ==============================================================================
void loop() {
  if (isConfigMode) {
    dnsServer.processNextRequest();
    server.handleClient();
    static unsigned long lastBlink = 0;
    if (millis() - lastBlink > 300) {
      lastBlink = millis();
      static bool on = false; on = !on;
      setLed(0, 0, on ? 50 : 0);   // น้ำเงินกะพริบ = โหมดตั้งค่า
    }
    // ไม่มีใครมาต่อ Hotspot นานเกินไป -> รีบูตไปลอง WiFi ใหม่
    if (WiFi.softAPgetStationNum() == 0 && millis() - portalStartedAt > PORTAL_TIMEOUT_MS) {
      Serial.println(F("[PORTAL] Timeout -> รีบูตเพื่อลองต่อ WiFi ใหม่"));
      delay(200);
      ESP.restart();
    }
    return;
  }

  pumpGps();
  maintainWiFi();
  handleDiscovery();
  checkButton();

  bool hasRealFix = lastFixMs != 0 && millis() - lastFixMs < GPS_LIVE_MAX_AGE_MS;
  int satsCount   = gps.satellites.isValid() ? gps.satellites.value() : 0;

  // ส่งข้อมูล: ปกติทุก 1 วิ / ถ้าส่งพลาดติดกันจะเว้นห่างเป็น 3 วิ ระหว่างรอหาเซิร์ฟเวอร์
  unsigned long interval = (consecutiveFails >= 3) ? 3000 : SEND_INTERVAL_MS;
  static unsigned long lastSend = 0;
  if (WiFi.status() == WL_CONNECTED && serverUrl.length() > 0 && millis() - lastSend >= interval) {
    lastSend = millis();
    PositionReport p = currentPosition(true);
    sendToWebDashboard(p, satsCount, "LIVE_TRACKING");
  }

  // พิมพ์สถานะ GPS อัตโนมัติทุก 15 วินาที จนกว่าจะ fix
  static unsigned long lastGpsReport = 0;
  if (!hasRealFix && millis() - lastGpsReport > 15000) {
    lastGpsReport = millis();
    Serial.printf("🛰️ [GPS] กำลังหาดาวเทียม... เห็น %d ดวง | SNR สูงสุด %d dB-Hz | ข้อมูลดี %lu / เสีย %lu | เปิดมา %lu วิ\n",
                  satsInView, bestSnr, (unsigned long)gps.passedChecksum(), (unsigned long)gps.failedChecksum(), millis() / 1000);
  }

  // คำสั่ง Serial
  if (Serial.available() > 0) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim(); cmd.toLowerCase();
    if (cmd == "sos") {
      triggerSOSAlert();
    } else if (cmd == "raw") {
      showRawNmea = !showRawNmea;
      Serial.printf("[GPS] Raw NMEA: %s\n", showRawNmea ? "ON" : "OFF");
    } else if (cmd == "status") {
      printStatus();
      gpsHwStatus();
    } else if (cmd == "ver") {
      gpsVersion();
    } else if (cmd == "hw") {
      gpsHwStatus();
    } else if (cmd == "cold") {
      gpsColdStart();
    } else if (cmd == "factory" || cmd == "fix") {
      gpsFixAll();
    } else if (cmd == "walk") {
      simWalk = !simWalk;
      preferences.begin("sos_config", false); preferences.putBool("walk", simWalk); preferences.end();
      Serial.printf("[SIM] เดินจำลอง: %s\n", simWalk ? "ON" : "OFF (ส่งตำแหน่งคงที่)");
    } else if (cmd.startsWith("setpos")) {
      int comma = cmd.indexOf(',');
      if (comma > 7) {
        double la = cmd.substring(7, comma).toDouble(), lo = cmd.substring(comma + 1).toDouble();
        if (la != 0 && lo != 0 && fabs(la) <= 90 && fabs(lo) <= 180) {
          baseLat = la; baseLng = lo;
          preferences.begin("sos_config", false);
          preferences.putDouble("blat", la); preferences.putDouble("blng", lo);
          preferences.end();
          Serial.printf("[SIM] ตั้งตำแหน่งสำรองเป็น %.6f, %.6f แล้ว\n", la, lo);
        } else Serial.println(F("[SIM] รูปแบบผิด ตัวอย่าง: setpos 14.98580,102.11580"));
      } else Serial.println(F("[SIM] ตัวอย่าง: setpos 14.98580,102.11580"));
    } else if (cmd == "gpsclear") {
      clearLastFixFromNvs();
      Serial.println(F("[GPS] ล้างตำแหน่งล่าสุดที่บันทึกไว้แล้ว -> รอ GPS จับใหม่ (ระหว่างนี้ใช้ตำแหน่งจำลอง)"));
    } else if (cmd == "find") {
      serverUrl = ""; serverFromDiscovery = false; consecutiveFails = 0;
      Serial.println(F("[DISCOVERY] ล้าง URL เดิม -> ค้นหาเซิร์ฟเวอร์ใหม่"));
      sendDiscoveryRequest();
    } else if (cmd == "portal") {
      preferences.begin("sos_config", false);
      preferences.putBool("portal", true);
      preferences.end();
      Serial.println(F("[PORTAL] รีบูตเข้าหน้าตั้งค่า..."));
      delay(300); ESP.restart();
    } else if (cmd == "reset") {
      preferences.begin("sos_config", false);
      preferences.clear();
      preferences.end();
      Serial.println(F("[RESET] ล้างค่าทั้งหมดแล้ว -> รีบูต"));
      delay(300); ESP.restart();
    }
  }
}

// ==============================================================================
// 💾 CONFIG (NVS) — ค่าที่ตั้งจาก Portal มีผลจริง ไม่ถูกโค้ดทับ
// ==============================================================================
void loadConfig() {
  preferences.begin("sos_config", true);
  savedSSID     = preferences.getString("ssid", "");
  savedPassword = preferences.getString("pass", "");
  String srv    = preferences.getString("srv", "");
  String dev    = preferences.getString("dev", "");
  preferences.end();

  if (dev.length() > 0) savedDeviceId = dev;
  preferences.begin("sos_config", true);
  baseLat = preferences.getDouble("blat", BASE_LAT);
  baseLng = preferences.getDouble("blng", BASE_LNG);
  simWalk = preferences.getBool("walk", true);
  preferences.end();
  Serial.printf("[CONFIG] ตำแหน่งสำรอง (ตอนไม่มี GPS): %.6f, %.6f | เดินจำลอง: %s\n", baseLat, baseLng, simWalk ? "ON" : "OFF");
  serverUrl = srv.length() > 0 ? srv : String(FALLBACK_SERVER_URL);

  Serial.printf("[CONFIG] WiFi ที่บันทึก: %s\n", savedSSID.length() ? savedSSID.c_str() : "(ไม่มี - ใช้รายชื่อสำรอง)");
  Serial.printf("[CONFIG] Server เริ่มต้น: %s\n", serverUrl.length() ? serverUrl.c_str() : "(หาอัตโนมัติ)");
  Serial.printf("[CONFIG] Device ID: %s\n", savedDeviceId.c_str());
}

void saveWifi(const String& ssid, const String& pass) {
  preferences.begin("sos_config", false);
  preferences.putString("ssid", ssid);
  preferences.putString("pass", pass);
  preferences.end();
}

void saveServerUrl(const String& url) {
  preferences.begin("sos_config", false);
  preferences.putString("srv", url);
  preferences.end();
}

void saveDeviceId(const String& id) {
  preferences.begin("sos_config", false);
  preferences.putString("dev", id);
  preferences.end();
}

// ==============================================================================
// 📶 WIFI — เลือก WiFi ที่รู้จักและแรงสุดเอง + ต่อใหม่อัตโนมัติ
// ==============================================================================
bool connectWiFi(unsigned long timeoutMs) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);

  if (savedSSID.length() > 0) {
    wifiMulti.addAP(savedSSID.c_str(), savedPassword.c_str());
  }
  for (const KnownNet& n : KNOWN_NETWORKS) {
    if (savedSSID != n.ssid) wifiMulti.addAP(n.ssid, n.pass);
  }

  Serial.print(F("[WiFi] กำลังสแกนและเชื่อมต่อ"));
  unsigned long start = millis();
  while (millis() - start < timeoutMs) {
    if (wifiMulti.run(5000) == WL_CONNECTED) {
      ledOn();
      Serial.printf("\n[WiFi] ✅ ต่อแล้ว: %s | IP: %s | RSSI: %d dBm\n",
                    WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), WiFi.RSSI());
      return true;
    }
    Serial.print('.');
    toggleLed();
  }
  Serial.println(F("\n[WiFi] ❌ เชื่อมต่อไม่ได้"));
  ledOff();
  return false;
}

void maintainWiFi() {
  static unsigned long lastTry = 0;
  static bool wasConnected = true;
  if (WiFi.status() == WL_CONNECTED) {
    if (!wasConnected) {
      Serial.printf("[WiFi] ✅ กลับมาออนไลน์: %s | IP: %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
      ledOn();
      udp.stop();
      udp.begin(DISCOVERY_PORT_DEVICE);
      sendDiscoveryRequest();
    }
    wasConnected = true;
    return;
  }
  if (wasConnected) {
    Serial.println(F("[WiFi] ⚠️ หลุดการเชื่อมต่อ -> กำลังต่อใหม่"));
    ledOff();
    wasConnected = false;
  }
  if (millis() - lastTry > 5000) {
    lastTry = millis();
    wifiMulti.run(3000);   // ลองทุก WiFi ที่รู้จัก (อาจย้ายไปวงอื่นที่แรงกว่าได้)
  }
}

// ==============================================================================
// 🔎 AUTO SERVER DISCOVERY (UDP)
// server.js จะ broadcast "GPSSOS|<port>" ทุก 1 วินาที และตอบกลับเมื่อได้รับ "GPSSOS?"
// ==============================================================================
void sendDiscoveryRequest() {
  if (WiFi.status() != WL_CONNECTED) return;
  IPAddress ip = WiFi.localIP();
  IPAddress mask = WiFi.subnetMask();
  IPAddress bcast(ip[0] | ~mask[0], ip[1] | ~mask[1], ip[2] | ~mask[2], ip[3] | ~mask[3]);
  udp.beginPacket(bcast, DISCOVERY_PORT_SERVER);
  udp.print("GPSSOS?");
  udp.endPacket();
  udp.beginPacket(IPAddress(255, 255, 255, 255), DISCOVERY_PORT_SERVER);
  udp.print("GPSSOS?");
  udp.endPacket();
}

void handleDiscovery() {
  if (WiFi.status() != WL_CONNECTED) return;

  int len = udp.parsePacket();
  while (len > 0) {
    char buf[48];
    int n = udp.read(buf, sizeof(buf) - 1);
    buf[n > 0 ? n : 0] = '\0';
    if (strncmp(buf, "GPSSOS|", 7) == 0) {
      int port = atoi(buf + 7);
      if (port <= 0) port = 3000;
      String url = "http://" + udp.remoteIP().toString() + ":" + String(port) + "/api/alert";
      // เปลี่ยนเซิร์ฟเวอร์เมื่อ: ยังไม่มี / ตัวเดิมส่งไม่ผ่าน
      bool needSwitch = serverUrl.length() == 0 || consecutiveFails >= 3;
      if (url != serverUrl && needSwitch) {
        serverUrl = url;
        serverFromDiscovery = true;
        consecutiveFails = 0;
        saveServerUrl(url);
        Serial.printf("🔎 [DISCOVERY] เจอเซิร์ฟเวอร์: %s\n", url.c_str());
      } else if (url == serverUrl) {
        serverFromDiscovery = true;
      }
    }
    len = udp.parsePacket();
  }

  // ยังไม่มีเซิร์ฟเวอร์ หรือส่งพลาดติดกัน -> ถามหาทุก 2 วินาที
  static unsigned long lastAsk = 0;
  if ((serverUrl.length() == 0 || consecutiveFails >= 3) && millis() - lastAsk > 2000) {
    lastAsk = millis();
    sendDiscoveryRequest();
  }
}

// ==============================================================================
// 📱 CONFIG PORTAL (Hotspot)
// ==============================================================================
void startConfigPortal() {
  isConfigMode = true;
  portalStartedAt = millis();
  ledOn();

  WiFi.disconnect(true);
  WiFi.mode(WIFI_AP_STA);
  // สแกนครั้งเดียวก่อนเปิด Hotspot (สแกนตอนมีคนต่ออยู่จะทำให้หลุด)
  int n = WiFi.scanNetworks();
  cachedScanHtml = "";
  for (int i = 0; i < n; ++i) {
    String s = htmlEscape(WiFi.SSID(i));
    if (s.length() == 0) continue;
    cachedScanHtml += "<option value=\"" + s + "\">" + s + " (" + String(WiFi.RSSI(i)) + " dBm)</option>";
  }
  WiFi.scanDelete();

  WiFi.softAP(AP_SSID);
  delay(300);
  IPAddress apIP = WiFi.softAPIP();
  dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
  dnsServer.start(DNS_PORT, "*", apIP);
  server.on("/", handlePortalRoot);
  server.on("/save", HTTP_POST, handlePortalSave);
  server.onNotFound(handlePortalRoot);
  server.begin();

  Serial.printf("[PORTAL] ต่อ WiFi \"%s\" แล้วเปิด http://%s\n", AP_SSID, apIP.toString().c_str());
}

void handlePortalRoot() {
  String srvShown = serverFromDiscovery ? "" : serverUrl;
  String html = R"rawliteral(<!DOCTYPE html><html lang="th"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ESP32-S3 WiFi Setup</title><style>
body{font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:20px}
.card{max-width:420px;margin:auto;background:#1e293b;padding:25px;border-radius:12px}
h2{color:#38bdf8;text-align:center}label{display:block;margin-top:15px;font-weight:bold;color:#94a3b8}
input,select{width:100%;padding:12px;margin-top:6px;border:1px solid #334155;border-radius:8px;background:#0f172a;color:#fff;box-sizing:border-box}
small{color:#64748b}button{width:100%;padding:14px;margin-top:25px;background:#2563eb;color:#fff;border:none;border-radius:8px;font-size:16px;font-weight:bold}
</style></head><body><div class="card"><h2>🛰️ ตั้งค่า WiFi อุปกรณ์ GPS</h2>
<form action="/save" method="POST">
<label>เลือก WiFi:</label>
<select onchange="document.getElementById('ssid').value=this.value;"><option value="">-- เลือก WiFi --</option>)rawliteral";
  html += cachedScanHtml;
  html += R"rawliteral(</select>
<label>หรือพิมพ์ชื่อ WiFi:</label><input type="text" id="ssid" name="ssid" value=")rawliteral" + htmlEscape(savedSSID) + R"rawliteral(" required>
<label>🔑 รหัสผ่าน (เว้นว่างถ้าไม่มี):</label><input type="password" name="password" value="">
<label>🌐 Server URL (ไม่บังคับ):</label><input type="text" name="server_url" placeholder="เว้นว่าง = ค้นหาอัตโนมัติ" value=")rawliteral" + htmlEscape(srvShown) + R"rawliteral(">
<small>ปกติเว้นว่างไว้ บอร์ดจะหาคอมที่รัน server.js ในวง WiFi เดียวกันเอง</small>
<label>🆔 Device ID:</label><input type="text" name="device_id" value=")rawliteral" + htmlEscape(savedDeviceId) + R"rawliteral(" required>
<button type="submit">💾 บันทึกและเชื่อมต่อ</button></form></div></body></html>)rawliteral";
  server.send(200, "text/html; charset=utf-8", html);
}

void handlePortalSave() {
  String newSSID = server.arg("ssid");
  String newPass = server.arg("password");
  String newSrv  = server.arg("server_url");
  String newDev  = server.arg("device_id");
  newSSID.trim(); newSrv.trim(); newDev.trim();
  if (newSSID.length() == 0) {
    server.send(400, "text/plain; charset=utf-8", "Error: SSID is empty");
    return;
  }
  // ไม่กรอกรหัสใหม่ + WiFi เดิม = ใช้รหัสเดิม
  if (newPass.length() == 0 && newSSID == savedSSID) newPass = savedPassword;
  saveWifi(newSSID, newPass);
  saveServerUrl(newSrv);  // ว่าง = ค้นหาอัตโนมัติ
  if (newDev.length() > 0) saveDeviceId(newDev);
  server.send(200, "text/html; charset=utf-8",
              "<meta charset='UTF-8'><h2 style='font-family:sans-serif'>บันทึกแล้ว! บอร์ดกำลังรีบูตและเชื่อมต่อ...</h2>");
  delay(1500);
  ESP.restart();
}

String htmlEscape(const String& s) {
  String o; o.reserve(s.length());
  for (unsigned i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '&') o += "&amp;"; else if (c == '<') o += "&lt;"; else if (c == '>') o += "&gt;";
    else if (c == '"') o += "&quot;"; else if (c == '\'') o += "&#39;"; else o += c;
  }
  return o;
}

// ==============================================================================
// 🚨 ปุ่ม: กด = SOS, ค้าง 5 วิ = เปิดหน้าตั้งค่า WiFi
// (หมายเหตุ: กด BOOT ค้างตอนเสียบไฟจะเข้าโหมดแฟลช จึงใช้กดค้างระหว่างทำงานแทน)
// ==============================================================================
void checkButton() {
  static unsigned long holdStart = 0;
  int reading = digitalRead(BUTTON_PIN);
  if (reading != lastButtonState) lastDebounceTime = millis();
  if ((millis() - lastDebounceTime) > DEBOUNCE_DELAY && reading != currentButtonState) {
    currentButtonState = reading;
    if (currentButtonState == LOW) {
      holdStart = millis();
      if (millis() - lastTriggerTime > TRIGGER_COOLDOWN) {
        lastTriggerTime = millis();
        Serial.println(F("\n🚨 [SOS] กดปุ่ม BOOT"));
        triggerSOSAlert();
      }
    }
  }
  lastButtonState = reading;

  if (currentButtonState == LOW && holdStart > 0 && millis() - holdStart > 5000) {
    Serial.println(F("[PORTAL] กดค้าง 5 วิ -> รีบูตเข้าหน้าตั้งค่า WiFi"));
    preferences.begin("sos_config", false);
    preferences.putBool("portal", true);
    preferences.end();
    delay(500);
    ESP.restart();
  }
}

void triggerSOSAlert() {
  setLed(60, 0, 0);   // แดง = กำลังส่ง SOS
  pumpGps();
  PositionReport p = currentPosition(false);   // SOS: ใช้ fix สด > ตำแหน่งล่าสุดที่บันทึก > ตำแหน่งสำรอง
  int sats = gps.satellites.isValid() ? gps.satellites.value() : 0;
  Serial.printf("🚨 [SOS] ใช้ตำแหน่ง: %s (%.6f, %.6f)\n", sourceLabel(p.source), p.lat, p.lng);

  bool ok = false;
  for (int attempt = 0; attempt < 3 && !ok; attempt++) {   // SOS ลองซ้ำสูงสุด 3 ครั้ง
    ok = sendToWebDashboard(p, sats, "SOS_BUTTON");
    if (!ok) delay(300);
  }
  if (ok) {
    Serial.println(F("🚨 [SOS] ส่งสำเร็จ!"));
    delay(500);
  } else {
    Serial.println(F("⚠️ [SOS] ส่งไม่สำเร็จ (ดู status)"));
  }
}

// ==============================================================================
// 📡 ส่งข้อมูลขึ้นเว็บ
// ==============================================================================
void pumpGps() {
  while (gpsSerial.available() > 0) {
    char c = gpsSerial.read();
    gps.encode(c);
    if (showRawNmea) Serial.write(c);
  }
  if (gsvInView.isUpdated()) {
    satsInView = atoi(gsvInView.value());
    if (atoi(gsvMsgNum.value()) == 1) {     // เริ่มชุด GSV ใหม่ -> สรุปรอบก่อน
      bestSnr = bestSnrCycle;
      bestSnrCycle = 0;
    }
    for (int i = 0; i < 4; i++) {
      int snr = atoi(gsvSnr[i].value());
      if (snr > bestSnrCycle) bestSnrCycle = snr;
    }
    if (satsInView == 0) bestSnr = 0;
  }
  captureGpsFix();
}

// ==============================================================================
// 📍 ตำแหน่งล่าสุด (NVS) — ดัดแปลงจาก sensor_common/gps_service.h (wildfire_lora)
// ==============================================================================
// captureGpsFix: รับพิกัดทันทีเมื่อ GPS ส่งค่าใหม่ที่ valid (isValid && isUpdated) แล้วจำไว้
// เรียกท้าย pumpGps() เสมอ เพราะการอ่าน gps.location.lat() ที่อื่นจะล้างธง isUpdated
void captureGpsFix() {
  if (!(gps.location.isValid() && gps.location.isUpdated())) return;
  double la = gps.location.lat();
  double lo = gps.location.lng();
  if (la == 0.0 && lo == 0.0) return;   // บางโมดูลส่ง 0,0 ตอนยังไม่ล็อคจริง

  bool firstLiveFix = (lastFixMs == 0);
  lastFix.lat   = la;
  lastFix.lng   = lo;
  lastFix.alt   = gps.altitude.isValid() ? gps.altitude.meters() : lastFix.alt;
  lastFix.valid = true;
  lastFixMs     = millis();
  if (firstLiveFix) Serial.printf("📍 [GPS] จับตำแหน่งจริงได้แล้ว: %.6f, %.6f\n", la, lo);

  // เขียนแฟลชเฉพาะ fix แรกของรอบบูต หรือเมื่อย้ายไกลพอและเว้นช่วงพอ
  bool movedFar = !savedFix.valid ||
                  TinyGPSPlus::distanceBetween(la, lo, savedFix.lat, savedFix.lng) >= GPS_SAVE_MIN_MOVE_M;
  bool intervalOk = lastFixSaveMs == 0 || millis() - lastFixSaveMs >= GPS_SAVE_MIN_INTERVAL_MS;
  if ((firstLiveFix && movedFar) || (movedFar && intervalOk)) saveLastFixToNvs();
}

// loadLastFixFromNvs: โหลดพิกัดจริงที่จับได้ครั้งล่าสุด เพื่อให้หลังรีบูตยังส่งตำแหน่งจริงได้ระหว่างรอ GPS ล็อค
void loadLastFixFromNvs() {
  preferences.begin("gps_fix", true);
  savedFix.valid = preferences.getBool("valid", false);
  savedFix.lat   = preferences.getDouble("lat", 0.0);
  savedFix.lng   = preferences.getDouble("lng", 0.0);
  savedFix.alt   = preferences.getDouble("alt", 0.0);
  preferences.end();

  if (savedFix.valid) {
    lastFix = savedFix;
    Serial.printf("[GPS] โหลดตำแหน่งล่าสุดจาก NVS: %.6f, %.6f (ใช้ระหว่างรอ GPS ล็อค)\n", savedFix.lat, savedFix.lng);
  } else {
    Serial.println(F("[GPS] ยังไม่มีตำแหน่งล่าสุดใน NVS -> ใช้ตำแหน่งจำลองจนกว่า GPS จะล็อค"));
  }
}

void saveLastFixToNvs() {
  if (!lastFix.valid) return;
  preferences.begin("gps_fix", false);
  preferences.putBool("valid", true);
  preferences.putDouble("lat", lastFix.lat);
  preferences.putDouble("lng", lastFix.lng);
  preferences.putDouble("alt", lastFix.alt);
  preferences.end();
  savedFix = lastFix;
  lastFixSaveMs = millis();
  Serial.printf("💾 [GPS] บันทึกตำแหน่งล่าสุดลง NVS: %.6f, %.6f\n", lastFix.lat, lastFix.lng);
}

// clearLastFixFromNvs: ล้างตำแหน่งที่จำไว้ (ใช้หลังย้ายจุดติดตั้ง/อยากให้หาใหม่)
void clearLastFixFromNvs() {
  preferences.begin("gps_fix", false);
  preferences.clear();
  preferences.end();
  savedFix = GpsLocation();
  lastFix = GpsLocation();
  lastFixMs = 0;
  lastFixSaveMs = 0;
}

// currentPosition: เลือกตำแหน่งที่จะส่ง — fix สด > ตำแหน่งจริงล่าสุด (NVS/ก่อนหลุดสัญญาณ) > ตำแหน่งจำลอง
PositionReport currentPosition(bool advanceSimulation) {
  PositionReport p;
  bool live = lastFixMs != 0 && millis() - lastFixMs < GPS_LIVE_MAX_AGE_MS;

  if (live) {
    p.lat = lastFix.lat;
    p.lng = lastFix.lng;
    p.alt = lastFix.alt;
    p.spd = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
    p.hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 0.0;
    p.fix = true;
    p.source = SRC_LIVE;
  } else if (lastFix.valid) {
    p.lat = lastFix.lat;
    p.lng = lastFix.lng;
    p.alt = lastFix.alt;
    p.spd = 0.0;
    p.hdop = 99.0;
    p.fix = false;            // ไม่ใช่ fix สด -> หน้าเว็บจะไม่นับเป็น REAL FIX
    p.source = SRC_LAST_KNOWN;
  } else {
    if (advanceSimulation && simWalk) walkAngle += 0.07;
    p.lat = baseLat + (simWalk ? sin(walkAngle) * 0.00030 : 0);
    p.lng = baseLng + (simWalk ? cos(walkAngle) * 0.00030 : 0);
    p.alt = 185.0;
    p.spd = simWalk ? 3.5 + (sin(walkAngle * 3) * 0.8) : 0.0;
    p.hdop = 99.0;
    p.fix = false;
    p.source = SRC_SIMULATED;
  }
  return p;
}

const char* sourceLabel(GpsSource s) {
  switch (s) {
    case SRC_LIVE:       return "REAL FIX";
    case SRC_LAST_KNOWN: return "LAST KNOWN";
    default:             return "SIM";
  }
}

bool sendToWebDashboard(const PositionReport& p, int sats, const char* alertType) {
  const double lat = p.lat, lng = p.lng, alt = p.alt, speed = p.spd, hdop = p.hdop;
  const bool fix = p.fix;
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println(F("❌ [HTTP] WiFi ไม่ได้เชื่อมต่อ"));
    return false;
  }
  if (serverUrl.length() == 0) {
    Serial.println(F("❌ [HTTP] ยังหาเซิร์ฟเวอร์ไม่เจอ (เปิด server.js บนคอม + ต่อ WiFi วงเดียวกัน)"));
    return false;
  }
  pumpGps();

  HTTPClient http;
  http.setConnectTimeout(1500);
  http.setTimeout(1500);
  if (!http.begin(serverUrl)) {
    Serial.printf("❌ [HTTP] URL ไม่ถูกต้อง: %s\n", serverUrl.c_str());
    lastHttpResultCode = -1;
    consecutiveFails++;
    return false;
  }
  http.addHeader("Content-Type", "application/json");

  StaticJsonDocument<512> doc;   // ใช้ได้ทั้ง ArduinoJson v6 และ v7
  doc["device_id"]     = savedDeviceId;
  doc["alert_type"]    = alertType;
  doc["latitude"]      = lat;
  doc["longitude"]     = lng;
  doc["altitude"]      = alt;
  doc["speed_kmh"]     = speed;
  doc["satellites"]    = sats;
  doc["hdop"]          = hdop;
  doc["gps_fix"]       = fix;
  doc["sats_in_view"]  = satsInView;
  doc["snr"]           = bestSnr;
  doc["rssi"]          = WiFi.RSSI();
  doc["battery_level"] = 98;
  doc["gps_source"]    = sourceLabel(p.source);
  doc["notes"]         = p.source == SRC_LIVE       ? "ตำแหน่งดาวเทียมจริง (Real Fix)"
                       : p.source == SRC_LAST_KNOWN ? "ตำแหน่งจริงล่าสุดที่บันทึกไว้ (Last Known)"
                                                    : "จำลองการเคลื่อนที่ (Indoor Simulation)";
  String body;
  serializeJson(doc, body);

  int httpCode = http.POST(body);
  http.end();
  lastHttpResultCode = httpCode;
  bool success = (httpCode == 200 || httpCode == 201);

  if (success) {
    consecutiveFails = 0;
    Serial.printf("✅ [%s %d] Lat %.5f Lng %.5f | %.1f km/h | Sats %d ใช้/%d เห็น SNR %d (%s)\n",
                  alertType, httpCode, lat, lng, speed, sats, satsInView, bestSnr, sourceLabel(p.source));
  } else {
    consecutiveFails++;
    Serial.printf("❌ [HTTP FAIL %d] %s -> %s (พลาดติดกัน %d)\n",
                  httpCode, serverUrl.c_str(),
                  httpCode < 0 ? HTTPClient::errorToString(httpCode).c_str() : "server error",
                  consecutiveFails);
    if (consecutiveFails == 3) Serial.println(F("🔎 [DISCOVERY] ส่งพลาด 3 ครั้ง -> กำลังหาเซิร์ฟเวอร์ใหม่..."));
  }
  pumpGps();
  return success;
}

void printStatus() {
  Serial.println(F("------------------ STATUS ------------------"));
  Serial.printf("WiFi   : %s | SSID: %s | IP: %s | RSSI: %d\n",
                WiFi.status() == WL_CONNECTED ? "CONNECTED" : "DISCONNECTED",
                WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), WiFi.RSSI());
  Serial.printf("Server : %s (%s)\n", serverUrl.length() ? serverUrl.c_str() : "(ยังไม่เจอ)",
                serverFromDiscovery ? "auto" : "saved/manual");
  Serial.printf("HTTP   : last=%d fails=%d\n", lastHttpResultCode, consecutiveFails);
  Serial.printf("GPS    : chars=%lu sats=%d fix=%s\n", (unsigned long)gps.charsProcessed(),
                gps.satellites.isValid() ? (int)gps.satellites.value() : 0,
                gps.location.isValid() ? "YES" : "NO");
  if (lastFix.valid) {
    Serial.printf("         ตำแหน่งล่าสุด=%.6f, %.6f (%s) | NVS=%s\n", lastFix.lat, lastFix.lng,
                  lastFixMs ? "จับได้ในรอบบูตนี้" : "โหลดจาก NVS", savedFix.valid ? "มี" : "ไม่มี");
  } else {
    Serial.println(F("         ตำแหน่งล่าสุด=(ยังไม่เคยจับได้ -> ส่งตำแหน่งจำลอง)"));
  }
  Serial.printf("         ดาวเทียมที่มองเห็น=%d  SNR สูงสุด=%d dB-Hz  (ต้อง >=25 และเห็น >=4 ดวงถึงจะ fix)\n", satsInView, bestSnr);
  Serial.printf("         ข้อมูลดี=%lu  เสีย(checksum fail)=%lu\n", (unsigned long)gps.passedChecksum(), (unsigned long)gps.failedChecksum());
  if (gps.charsProcessed() > 1000 && gps.passedChecksum() == 0) Serial.println(F("         ⚠️ มีข้อมูลแต่อ่านไม่ออก: Baud ไม่ตรง (ลอง 4800/38400) หรือสายรบกวน"));
  else if (gps.charsProcessed() > 1000 && satsInView == 0) Serial.println(F("         ⚠️ ไม่เห็นดาวเทียมเลย: ออกที่โล่ง, หันเสาเซรามิกขึ้นฟ้า, เช็คเสา u.FL เสียบแน่น, รอ 5-15 นาที"));
  else if (satsInView > 0 && bestSnr < 25) Serial.println(F("         ⚠️ เห็นดาวเทียมแต่สัญญาณอ่อน: ย้ายเสา GPS ให้ห่างบอร์ด ESP32/WiFi, ไปที่โล่งกว่านี้"));
  if (gps.charsProcessed() < 10) Serial.println(F("         ⚠️ ไม่มีข้อมูลจาก GPS: เช็คสาย TX(GPS)->GPIO18, RX(GPS)->GPIO17, VCC, GND"));
  Serial.println(F("--------------------------------------------"));
}

// ==============================================================================
// 💡 ไฟ RGB บนบอร์ด ESP32-S3 (ถ้าบอร์ดไม่มีไฟ ก็ไม่มีผลอะไร)
// ==============================================================================
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR < 3
  #define rgbLedWrite neopixelWrite
#endif
static bool ledIsOn = false;
void setLed(uint8_t r, uint8_t g, uint8_t b) {
  ledIsOn = (r | g | b) != 0;
#ifdef RGB_BUILTIN
  rgbLedWrite(RGB_BUILTIN, r, g, b);
#endif
}
void ledOn()     { setLed(0, 40, 0); }          // เขียว
void ledOff()    { setLed(0, 0, 0); }
void toggleLed() { if (ledIsOn) ledOff(); else ledOn(); }

// ==============================================================================
// 🛰️ UBX (คำสั่งตรงถึงชิป u-blox) — ตรวจชิปแท้/เสา, คืนค่าโรงงาน, cold reset
// ==============================================================================
void ubxSend(uint8_t cls, uint8_t id, const uint8_t* payload, uint16_t len) {
  uint8_t ckA = 0, ckB = 0;
  uint8_t hdr[4] = { cls, id, (uint8_t)(len & 0xFF), (uint8_t)(len >> 8) };
  gpsSerial.write(0xB5); gpsSerial.write(0x62);
  for (int i = 0; i < 4; i++) { ckA += hdr[i]; ckB += ckA; gpsSerial.write(hdr[i]); }
  for (uint16_t i = 0; i < len; i++) { ckA += payload[i]; ckB += ckA; gpsSerial.write(payload[i]); }
  gpsSerial.write(ckA); gpsSerial.write(ckB);
  gpsSerial.flush();
}

// รอข้อความ UBX ที่ cls/id ตรง (ไบต์ NMEA อื่นส่งต่อให้ TinyGPS) คืนความยาว payload หรือ -1
int ubxWait(uint8_t wantCls, uint8_t wantId, uint8_t* buf, int maxLen, uint32_t timeoutMs) {
  int st = 0; uint8_t cls = 0, id = 0, ckA = 0, ckB = 0; uint16_t len = 0, idx = 0;
  unsigned long t0 = millis();
  while (millis() - t0 < timeoutMs) {
    if (!gpsSerial.available()) { delay(1); continue; }
    uint8_t c = gpsSerial.read();
    if (st == 0) { if (c == 0xB5) st = 1; else gps.encode(c); continue; }
    if (st == 1) { st = (c == 0x62) ? 2 : 0; continue; }
    if (st == 2) { cls = c; ckA = c; ckB = ckA; st = 3; continue; }
    if (st == 3) { id = c; ckA += c; ckB += ckA; st = 4; continue; }
    if (st == 4) { len = c; ckA += c; ckB += ckA; st = 5; continue; }
    if (st == 5) { len |= (uint16_t)c << 8; ckA += c; ckB += ckA; idx = 0; st = (len == 0) ? 7 : 6; continue; }
    if (st == 6) { if (idx < maxLen) buf[idx] = c; idx++; ckA += c; ckB += ckA; if (idx >= len) st = 7; continue; }
    if (st == 7) { st = (c == ckA) ? 8 : 0; continue; }
    if (st == 8) {
      st = 0;
      if (c != ckB) continue;
      if (cls == wantCls && id == wantId) return len;
      // ACK-NAK ของคำสั่งที่รอ
      if (wantCls == 0x05 && cls == 0x05 && id == 0x00) return -2;
    }
  }
  return -1;
}

bool ubxCmdAck(uint8_t cls, uint8_t id, const uint8_t* payload, uint16_t len) {
  ubxSend(cls, id, payload, len);
  uint8_t b[8];
  unsigned long t0 = millis();
  while (millis() - t0 < 1500) {
    int r = ubxWait(0x05, 0x01, b, sizeof(b), 1500 - (millis() - t0));
    if (r == -2) return false;
    if (r >= 2 && b[0] == cls && b[1] == id) return true;
    if (r < 0) break;
  }
  return false;
}

// gpsDetectBaud: ฟังสาย TX ของ GPS ทีละ baud แล้วนับไบต์/ประโยค NMEA ที่ checksum ผ่าน
// (แนวคิดเดียวกับ gps_tx_diagnostic ของ wildfire_lora) — NEO-6M/7M ปกติ 9600 แต่โมดูลที่เคยถูกตั้งค่าอาจจำ baud อื่นไว้
uint32_t gpsBaud = GPS_BAUD;
bool gpsNmeaOk = false;   // true = ได้ NMEA ที่อ่านออกแล้ว (สาย TX ของ GPS + ไฟเลี้ยง + baud ถูก)
void gpsDetectBaud() {
  const uint32_t bauds[] = { GPS_BAUD, 38400, 4800, 115200, 57600, 19200 };
  Serial.println(F("[GPS-CHK] ตรวจข้อมูลจาก GPS (TX ของ GPS -> GPIO18)..."));
  bool anyBytes = false;
  for (uint32_t baud : bauds) {
    gpsSerial.updateBaudRate(baud);
    while (gpsSerial.available()) gpsSerial.read();   // ทิ้งเศษของ baud ก่อนหน้า
    uint32_t okBefore = gps.passedChecksum();
    uint32_t bytes = 0;
    unsigned long t0 = millis();
    while (millis() - t0 < 2200) {                    // GPS ส่ง NMEA ทุก 1 วิ -> ฟัง 2.2 วิ
      while (gpsSerial.available()) { gps.encode(gpsSerial.read()); bytes++; }
      delay(2);
    }
    uint32_t good = gps.passedChecksum() - okBefore;
    Serial.printf("          @%-6lu bytes=%-5lu NMEA ที่อ่านออก=%lu\n", (unsigned long)baud, (unsigned long)bytes, (unsigned long)good);
    if (bytes > 0) anyBytes = true;
    if (good >= 2) {
      gpsBaud = baud;
      gpsNmeaOk = true;
      Serial.printf("[GPS-CHK] ✅ GPS ส่งข้อมูลมาที่ %lu baud -> สาย TX/ไฟเลี้ยง/GND ใช้ได้\n", (unsigned long)baud);
      if (baud != GPS_BAUD) Serial.printf("          (โมดูลไม่ได้ใช้ %d ตามปกติ -> ใช้ %lu ต่อไปอัตโนมัติ)\n", GPS_BAUD, (unsigned long)baud);
      return;
    }
  }
  gpsSerial.updateBaudRate(GPS_BAUD);
  gpsBaud = GPS_BAUD;
  if (!anyBytes) {
    Serial.println(F("[GPS-CHK] ❌ ไม่มีข้อมูลจาก GPS เลยสักไบต์ -> ปัญหาสาย/ไฟ ไม่ใช่เรื่องรุ่น 6M/7M"));
    Serial.println(F("          1) ไฟ LED บนโมดูลติดไหม? ไม่ติด = ไม่มีไฟเลี้ยง (ลอง VCC -> 5V ถ้าโมดูลมีเรกูเลเตอร์)"));
    Serial.println(F("          2) TX ของ GPS ต้องไป GPIO18 (ไขว้กัน TX->RX) ลองสลับสาย 17/18 ดู"));
    Serial.println(F("          3) GND ของ GPS ต้องต่อร่วมกับ GND ของ ESP32"));
  } else {
    Serial.println(F("[GPS-CHK] ⚠️ มีไบต์เข้ามาแต่อ่านไม่ออกทุก baud -> สายหลวม/สัญญาณรบกวน หรือสาย TX ต่อผิดขา"));
  }
}

void gpsVersion() {
  uint8_t b[200];
  ubxSend(0x0A, 0x04, nullptr, 0);
  int n = ubxWait(0x0A, 0x04, b, sizeof(b), 1500);
  if (n < 40) {
    if (gpsNmeaOk) {
      Serial.println(F("[GPS-VER] ℹ️ ชิปไม่ตอบ UBX แต่ NMEA เข้ามาปกติ -> ใช้หาพิกัดได้ตามปกติ"));
      Serial.println(F("          (แค่คำสั่ง ver/hw/cold/fix ใช้ไม่ได้: สาย RX ของ GPS -> GPIO17 ไม่ได้ต่อ หรือเป็นชิปเลียนแบบ)"));
    } else {
      Serial.println(F("[GPS-VER] ❌ ชิปไม่ตอบคำสั่ง UBX และยังไม่มี NMEA -> ดูผล [GPS-CHK] ด้านบน"));
    }
    return;
  }
  char sw[31], hw[11];
  memcpy(sw, b, 30); sw[30] = 0; memcpy(hw, b + 30, 10); hw[10] = 0;
  Serial.printf("[GPS-VER] ✅ ชิปตอบ UBX | SW: %s | HW: %s\n", sw, hw);
  for (int off = 40; off + 30 <= n && off + 30 <= (int)sizeof(b); off += 30) {
    char ext[31]; memcpy(ext, b + off, 30); ext[30] = 0;
    Serial.printf("          ext: %s\n", ext);
  }
  if (strstr(hw, "00070000")) Serial.println(F("          = u-blox 7 (NEO-7M) ตรงรุ่น"));
  else if (strstr(hw, "00040007")) Serial.println(F("          = u-blox 6 (NEO-6M)"));
  else Serial.println(F("          ⚠️ รหัส HW ไม่ตรง u-blox 6/7 -> อาจเป็นชิปเลียนแบบ"));
}

void gpsHwStatus() {
  uint8_t b[80];
  ubxSend(0x0A, 0x09, nullptr, 0);
  int n = ubxWait(0x0A, 0x09, b, sizeof(b), 1500);
  if (n < 22) { Serial.println(F("[GPS-HW] ไม่ได้รับ MON-HW")); return; }
  uint16_t noise = b[16] | (b[17] << 8);
  uint16_t agc   = b[18] | (b[19] << 8);
  uint8_t aStat  = b[20], aPow = b[21];
  const char* st[] = { "INIT", "DONTKNOW", "OK", "SHORT(ลัดวงจร)", "OPEN(เสาหลุด!)" };
  const char* pw[] = { "OFF", "ON", "DONTKNOW" };
  Serial.printf("[GPS-HW] Antenna=%s Power=%s | Noise=%u | AGC=%u/8191\n",
                aStat < 5 ? st[aStat] : "?", aPow < 3 ? pw[aPow] : "?", noise, agc);
  if (aStat == 4) Serial.println(F("          ❌ ชิปรายงานว่าเสาไม่ได้ต่อ -> เสียบ u.FL ใหม่/เปลี่ยนเสา"));
  if (aStat == 3) Serial.println(F("          ❌ เสาลัดวงจร -> เปลี่ยนเสา"));
  if (agc < 300) Serial.println(F("          ⚠️ AGC ต่ำมาก = แทบไม่มีสัญญาณเข้าจากเสา (เสาเสีย/หลุด)"));
}

void gpsFactoryReset() {
  // CFG-CFG: clear + load ค่าโรงงาน ใน BBR/Flash/EEPROM
  const uint8_t cfg[13] = { 0xFF,0xFF,0x00,0x00, 0x00,0x00,0x00,0x00, 0xFF,0xFF,0x00,0x00, 0x17 };
  bool ok = ubxCmdAck(0x06, 0x09, cfg, sizeof(cfg));
  Serial.printf("[GPS] คืนค่าโรงงาน: %s\n", ok ? "✅ ACK" : "⚠️ ไม่มี ACK (ส่งแล้ว)");
  // CFG-RST: cold start + hardware reset
  const uint8_t rst[4] = { 0xFF, 0xFF, 0x00, 0x00 };
  ubxSend(0x06, 0x04, rst, sizeof(rst));
  Serial.println(F("[GPS] รีเซ็ตชิปแล้ว (cold) -> รอ 1-15 นาทีกลางแจ้ง"));
  delay(1500);
  while (gpsSerial.available()) gps.encode(gpsSerial.read());
}

void gpsColdStart() {
  const uint8_t rst[4] = { 0xFF, 0xFF, 0x02, 0x00 };
  ubxSend(0x06, 0x04, rst, sizeof(rst));
  Serial.println(F("[GPS] ส่ง Cold Start แล้ว"));
}

// ทำทุกอย่างรวดเดียว: เวอร์ชัน -> สถานะเสา -> คืนค่าโรงงาน -> ตรวจเสาอีกครั้ง
void gpsFixAll() {
  Serial.println(F("\n========== 🔧 GPS FIX-ALL =========="));
  gpsVersion();
  gpsHwStatus();
  gpsFactoryReset();
  delay(1000);
  gpsHwStatus();
  Serial.println(F("====================================\n"));
}
