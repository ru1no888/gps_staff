/*
 * ============================================================
 *  ESP32 DevKit V1 + Battery + GPS (NEO-7M/6M/ATGM336H) + ปุ่ม SOS
 *  โหมด: AP (ดูหน้าเว็บในตัว) + STA (เชื่อม WiFi บ้าน/มือถือ) + ส่ง API เข้า dashboard
 *  ---------------------------------------------------------------
 *  ★★★ แก้แค่ 3 ค่านี้ก็ใช้ได้เลย ★★★
 * ============================================================
 */
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>

// ===== (1) WiFi ที่จะให้อุปกรณ์เชื่อมออกเน็ต (บ้าน/ฮอตสปอตมือถือ) =====
const char* WIFI_SSID = "ชื่อWiFiของคุณ";
const char* WIFI_PASS = "รหัสWiFi";

// ===== (2) ปลายทาง dashboard/server : ต้องเป็น .../api/alert =====
//   - รันในเครื่อง/VM:  http://192.168.1.100:3000/api/alert
//   - ขึ้นคลาวด์ (Render/Vercel): https://ชื่อแอป.onrender.com/api/alert  (รองรับ https อัตโนมัติ)
//   - ยังไม่มี server ก็ปล่อยว่างไว้ ("") เครื่องจะข้ามการส่งเอง
const char* SERVER_URL = "http://192.168.1.100:3000/api/alert";

// ===== (3) ชื่ออุปกรณ์ + API key (ขอจากหน้า dashboard เมนูจัดการคีย์) =====
const char* DEVICE_ID = "SOS-01";
const char* API_KEY   = "";   // ถ้า dashboard เปิดใช้คีย์ ต้องใส่ ถ้าไม่เปิดปล่อยว่างได้

// ---------------- พินฮาร์ดแวร์ ----------------
#define GPS_RX_PIN    16        // RX2 (ต่อเข้าขา TX ของ GPS)
#define GPS_TX_PIN    17        // TX2 (ต่อเข้าขา RX ของ GPS)
#define GPS_BAUD      9600
#define BTN_PIN       18        // ปุ่ม อีกขาลง GND
#define LED_PIN       2         // ไฟฟ้าบนบอร์ด (ติดเมื่อ SOS)
#define SOS_HOLD_MS   2000      // กดค้าง 2 วิ = เปิด/ปิด SOS

// ---------------- AP สำรอง (ดูหน้าเว็บตรง ๆ ไม่ต้องมีเน็ต) ----------------
const char* AP_SSID = "ESP32-GPS-SOS";
const char* AP_PASS = "12345678";

const uint32_t TRACK_INTERVAL = 10000;  // ส่งพิกัดขึ้น server ทุก 10 วิ (เมื่อออนไลน์)

WebServer server(80);

struct GpsState {
  bool fixValid = false;
  bool hasEverFixed = false;
  double lat = 0.0, lng = 0.0;
  double lastLat = 0.0, lastLng = 0.0;
  int sats = 0;
  float altM = 0.0f, speedKmh = 0.0f;
  uint32_t ckGood = 0, ckBad = 0, bytesRx = 0;
} gps;

bool   sosActive = false;
bool   wifiOnline = false;
char   nmeaBuf[128];
size_t nmeaIdx = 0;

double nmeaToDecimal(const char* val, const char* hemi) {
  if (!val || !val[0]) return 0.0;
  double raw = atof(val);
  int deg = (int)(raw / 100.0);
  double dec = deg + ((raw - deg * 100.0) / 60.0);
  return (hemi && (hemi[0] == 'S' || hemi[0] == 'W')) ? -dec : dec;
}

bool verifyNmeaChecksum(const char* line) {
  if (line[0] != '$') return false;
  const char* star = strchr(line, '*');
  if (!star || strlen(star) < 3) return false;
  uint8_t calc = 0;
  for (const char* p = line + 1; p < star; p++) calc ^= (uint8_t)(*p);
  return calc == (uint8_t)strtol(star + 1, nullptr, 16);
}

int splitCsv(char* str, char* fields[], int maxFields) {
  int count = 0;
  fields[count++] = str;
  for (char* p = str; *p && count < maxFields; p++) {
    if (*p == ',' || *p == '*') { *p = '\0'; fields[count++] = p + 1; }
  }
  return count;
}

void parseNmeaLine(char* line) {
  if (!verifyNmeaChecksum(line)) { gps.ckBad++; return; }
  gps.ckGood++;
  char* f[20];
  int n = splitCsv(line, f, 20);
  if (n < 8) return;

  if (strstr(f[0], "RMC") && n >= 8) {
    gps.fixValid = (f[2][0] == 'A');
    if (gps.fixValid && f[3][0] && f[5][0]) {
      gps.lat = gps.lastLat = nmeaToDecimal(f[3], f[4]);
      gps.lng = gps.lastLng = nmeaToDecimal(f[5], f[6]);
      gps.hasEverFixed = true;
      gps.speedKmh = atof(f[7]) * 1.852f;
    }
  } else if (strstr(f[0], "GGA") && n >= 10) {
    gps.sats = atoi(f[7]);
    if (f[9][0]) gps.altM = atof(f[9]);
    if (atoi(f[6]) > 0 && f[2][0] && f[4][0]) {
      gps.fixValid = gps.hasEverFixed = true;
      gps.lat = gps.lastLat = nmeaToDecimal(f[2], f[3]);
      gps.lng = gps.lastLng = nmeaToDecimal(f[4], f[5]);
    }
  }
}

void pollGps() {
  while (Serial2.available()) {
    char c = (char)Serial2.read();
    gps.bytesRx++;
    if (c == '\r') continue;
    if (c == '\n') {
      if (nmeaIdx > 6) { nmeaBuf[nmeaIdx] = '\0'; parseNmeaLine(nmeaBuf); }
      nmeaIdx = 0;
    } else if (nmeaIdx < sizeof(nmeaBuf) - 1) {
      if (nmeaIdx == 0 && c != '$') continue;
      nmeaBuf[nmeaIdx++] = c;
    } else nmeaIdx = 0;
  }
}

// ---------------- ส่งข้อมูลขึ้น server/dashboard ----------------
//   alertType ตรงกับ server: "LIVE_TRACKING" (ติดตามปกติ) หรือ "SOS_BUTTON" (กดปุ่ม)
void sendToServer(const char* alertType) {
  if (!wifiOnline || WiFi.status() != WL_CONNECTED) return;
  if (strlen(SERVER_URL) < 8) return;              // ยังไม่ได้ตั้ง server -> ข้าม
  double lat = gps.fixValid ? gps.lat : gps.lastLat;
  double lng = gps.fixValid ? gps.lng : gps.lastLng;
  if (lat == 0.0 && lng == 0.0) return;            // ยังไม่เคยได้พิกัด -> ยังไม่ส่ง

  char body[360];
  snprintf(body, sizeof(body),
    "{\"device_id\":\"%s\",\"alert_type\":\"%s\",\"latitude\":%.6f,\"longitude\":%.6f,"
    "\"altitude\":%.1f,\"speed_kmh\":%.1f,\"satellites\":%d,\"gps_fix\":%s}",
    DEVICE_ID, alertType, lat, lng, gps.altM, gps.speedKmh, gps.sats,
    gps.fixValid ? "true" : "false");

  bool isHttps = (strncmp(SERVER_URL, "https", 5) == 0);
  HTTPClient http;
  http.setConnectTimeout(4000);
  if (isHttps) {
    static WiFiClientSecure sclient;
    sclient.setInsecure();                         // ข้ามตรวจใบรับรอง (ง่ายสุดสำหรับ ESP32)
    http.begin(sclient, SERVER_URL);
  } else {
    static WiFiClient client;
    http.begin(client, SERVER_URL);
  }
  http.addHeader("Content-Type", "application/json");
  if (strlen(API_KEY) > 0) http.addHeader("x-api-key", API_KEY);
  int code = http.POST((uint8_t*)body, strlen(body));
  Serial.printf("[POST %s] -> HTTP %d\n", alertType, code);
  http.end();
}

void printStatus(const char* tag) {
  double lat = gps.fixValid ? gps.lat : gps.lastLat;
  double lng = gps.fixValid ? gps.lng : gps.lastLng;
  Serial.printf("[%s | %lus] SOS=%s | Fix=%s | Sats=%d | WiFi=%s | ck=%lu/%lu\n",
                tag, (unsigned long)(millis() / 1000),
                sosActive ? "ACTIVE" : "NORMAL",
                gps.fixValid ? "YES" : "NO", gps.sats,
                wifiOnline ? "ONLINE" : "AP-ONLY",
                (unsigned long)gps.ckGood, (unsigned long)gps.ckBad);
  if (gps.hasEverFixed)
    Serial.printf("  https://maps.google.com/?q=%.6f,%.6f\n", lat, lng);
}

void setSos(bool on) {
  sosActive = on;
  digitalWrite(LED_PIN, on ? HIGH : LOW);
  printStatus(on ? "SOS-ON" : "SOS-OFF");
  if (on) sendToServer("SOS_BUTTON");   // แจ้งเหตุ SOS ขึ้น server ทันที
}

void pollButton() {
  static bool lastR = HIGH, stable = HIGH, held = false;
  static uint32_t tDeb = 0, tDown = 0;
  bool r = digitalRead(BTN_PIN);
  if (r != lastR) { tDeb = millis(); lastR = r; }
  if (millis() - tDeb > 45) {
    if (r != stable) {
      stable = r;
      if (stable == LOW) { tDown = millis(); held = false; }
      else if (!held) printStatus("BTN-SHORT");
    }
    if (stable == LOW && !held && (millis() - tDown >= SOS_HOLD_MS)) {
      held = true;
      setSos(!sosActive);
    }
  }
}

const char INDEX_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="th"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ESP32 GPS SOS</title>
<style>
  body{margin:0;font-family:system-ui,sans-serif;background:#0d1318;color:#ecf4f8;padding:16px}
  .wrap{max-width:460px;margin:0 auto;display:grid;gap:12px}
  .card{background:#15202b;border:1px solid #263849;border-radius:14px;padding:14px}
  .sos{background:#991b1b;border:2px solid #f87171;color:#fff;text-align:center;font-weight:800;font-size:1.1rem;padding:14px;border-radius:14px;display:none}
  .sos.on{display:block}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}
  .stat{background:#0e161d;border-radius:10px;padding:10px}
  .k{font-size:.75rem;color:#94a3b8}.v{font-size:1.08rem;font-weight:700;font-family:monospace;margin-top:2px}
  .net{font-size:.78rem;color:#94a3b8;margin-top:6px}
  .dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;vertical-align:middle}
  .btn{display:block;width:100%;box-sizing:border-box;text-align:center;padding:12px;border-radius:10px;border:none;font-weight:700;font-size:.95rem;cursor:pointer;text-decoration:none;margin-top:8px}
  .b1{background:#0ea5e9;color:#031521}.b2{background:#dc2626;color:#fff}.b3{background:#22c55e;color:#052e16}
</style></head><body>
<div class="wrap">
  <div id="sosB" class="sos">🆘 แจ้งเหตุฉุกเฉิน SOS กำลังทำงาน!</div>
  <div class="card">
    <h2 style="margin:0 0 4px;font-size:1.1rem">🔋 ESP32 GPS SOS</h2>
    <div class="net"><span id="netDot" class="dot" style="background:#64748b"></span><span id="net">...</span></div>
    <div class="grid">
      <div class="stat"><div class="k">สถานะ Fix</div><div id="fix" class="v">...</div></div>
      <div class="stat"><div class="k">ดาวเทียม</div><div id="sats" class="v">0</div></div>
      <div class="stat"><div class="k">ละติจูด</div><div id="lat" class="v">---</div></div>
      <div class="stat"><div class="k">ลองจิจูด</div><div id="lng" class="v">---</div></div>
      <div class="stat"><div class="k">ความเร็ว / สูง</div><div id="spd" class="v">0</div></div>
      <div class="stat"><div class="k">NMEA ดี/เสีย</div><div id="ck" class="v">0/0</div></div>
    </div>
    <a id="mapBtn" class="btn b1" href="#" target="_blank">🗺️ เปิดพิกัดใน Google Maps</a>
    <button id="sosBtn" class="btn b2" onclick="toggleSos()">🆘 กดส่ง SOS</button>
  </div>
</div>
<script>
let isSos=false;
async function rf(){
  try{
    const d=await(await fetch('/api/status')).json();
    isSos=d.sos;
    document.getElementById('sosB').className='sos'+(d.sos?' on':'');
    document.getElementById('fix').textContent=d.fixValid?'3D FIX':(d.hasFix?'จำล่าสุด':'รอสัญญาณ');
    document.getElementById('sats').textContent=d.sats+' ดวง';
    document.getElementById('lat').textContent=d.hasFix?d.lat.toFixed(6):'---';
    document.getElementById('lng').textContent=d.hasFix?d.lng.toFixed(6):'---';
    document.getElementById('spd').textContent=d.speed.toFixed(1)+' km/h / '+d.alt.toFixed(0)+'m';
    document.getElementById('ck').textContent=d.ckGood+'/'+d.ckBad;
    document.getElementById('net').textContent=d.online?('ออนไลน์ · '+d.ip):'โหมด AP (ไม่ได้เชื่อมเน็ต)';
    document.getElementById('netDot').style.background=d.online?'#22c55e':'#f59e0b';
    const m=document.getElementById('mapBtn');
    m.href=d.hasFix?`https://maps.google.com/?q=${d.lat.toFixed(6)},${d.lng.toFixed(6)}`:'#';
    const b=document.getElementById('sosBtn');
    b.textContent=d.sos?'✅ ยกเลิก SOS':'🆘 กดส่ง SOS';
    b.className='btn '+(d.sos?'b3':'b2');
  }catch(e){}
}
async function toggleSos(){ await fetch(isSos?'/api/sos/clear':'/api/sos/on',{method:'POST'}); rf(); }
rf(); setInterval(rf,2000);
</script></body></html>
)rawliteral";

void handleStatus() {
  double lat = gps.fixValid ? gps.lat : gps.lastLat;
  double lng = gps.fixValid ? gps.lng : gps.lastLng;
  String ip = wifiOnline ? WiFi.localIP().toString() : WiFi.softAPIP().toString();
  char j[360];
  snprintf(j, sizeof(j),
    "{\"sos\":%s,\"fixValid\":%s,\"hasFix\":%s,\"lat\":%.6f,\"lng\":%.6f,"
    "\"sats\":%d,\"speed\":%.1f,\"alt\":%.1f,\"ckGood\":%lu,\"ckBad\":%lu,"
    "\"online\":%s,\"ip\":\"%s\"}",
    sosActive ? "true" : "false", gps.fixValid ? "true" : "false",
    gps.hasEverFixed ? "true" : "false", lat, lng, gps.sats,
    gps.speedKmh, gps.altM, (unsigned long)gps.ckGood, (unsigned long)gps.ckBad,
    wifiOnline ? "true" : "false", ip.c_str());
  server.send(200, "application/json", j);
}

void setup() {
  Serial.begin(115200);
  delay(1200);
  pinMode(BTN_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  Serial2.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  // AP + STA พร้อมกัน: AP ไว้ดูหน้าเว็บตรง ๆ, STA ไว้ออกเน็ต+ส่ง API
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(AP_SSID, AP_PASS);
  WiFi.begin(WIFI_SSID, WIFI_PASS);   // ไม่บล็อก รอเช็กใน loop
  Serial.printf("AP: %s / %s -> http://%s\n", AP_SSID, AP_PASS, WiFi.softAPIP().toString().c_str());
  Serial.printf("กำลังเชื่อม WiFi: %s ...\n", WIFI_SSID);

  server.on("/", HTTP_GET, []() { server.send_P(200, "text/html", INDEX_HTML); });
  server.on("/api/status", HTTP_GET, handleStatus);
  server.on("/api/sos/on",    HTTP_POST, []() { setSos(true);  server.send(200, "text/plain", "OK"); });
  server.on("/api/sos/clear", HTTP_POST, []() { setSos(false); server.send(200, "text/plain", "OK"); });
  server.begin();
}

void loop() {
  pollGps();
  pollButton();
  server.handleClient();

  // เช็กสถานะ WiFi + พิมพ์ IP ครั้งแรกที่ต่อติด
  static bool announced = false;
  bool nowOnline = (WiFi.status() == WL_CONNECTED);
  if (nowOnline != wifiOnline) {
    wifiOnline = nowOnline;
    if (wifiOnline && !announced) {
      announced = true;
      Serial.printf("✅ WiFi ต่อแล้ว -> http://%s\n", WiFi.localIP().toString().c_str());
    } else if (!wifiOnline) {
      announced = false;
      WiFi.reconnect();
    }
  }

  // ส่งพิกัดขึ้น server เป็นระยะ (เมื่อออนไลน์)
  static uint32_t tTrack = 0;
  if (wifiOnline && millis() - tTrack >= TRACK_INTERVAL) {
    tTrack = millis();
    sendToServer("LIVE_TRACKING");
  }

  static uint32_t tLog = 0;
  if (millis() - tLog >= 3000) { tLog = millis(); printStatus("AUTO"); }
}
