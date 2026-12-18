/**
 * ==============================================================================
 * GPS SATELLITE FINDER + WEB — ESP32-S3 + GPS 7M/Techtotop (GPIO18/17, 9600)
 * ------------------------------------------------------------------------------
 * โหมด WiFi AP: ESP32-S3 "ปล่อย WiFi เอง" + "โฮสต์หน้าเว็บในตัว"
 * ใช้ตั้งภาคสนามข้างนอก — ไม่ต้องใช้อินเทอร์เน็ตเลย
 *
 * วิธีใช้:
 *   1) Arduino IDE: Board = "ESP32S3 Dev Module", USB CDC On Boot = Enabled
 *   2) อัปโหลดลงบอร์ด
 *   3) ที่มือถือ/โน้ตบุ๊ก ต่อ WiFi ชื่อ  "GPS-Finder-SOS"  รหัส  "12345678"
 *   4) เปิดเบราว์เซอร์ไปที่   http://192.168.4.1
 *   5) วางเสา GPS หงายขึ้นฟ้าที่โล่ง รอ 2–15 นาที ดูจำนวนดาวเทียมขึ้น
 *
 * หน้าเว็บโชว์สด ๆ (รีเฟรชทุก 1 วิ): จำนวนดาวเทียมที่มองเห็น, ที่ใช้คำนวณ,
 *   สถานะ fix, ละติจูด/ลองจิจูด (+ปุ่ม Google Maps), ความสูง, HDOP,
 *   สุขภาพสัญญาณ UART (checksum ดี/เสีย), เวลาทำงาน
 *
 * ต่อสาย: GPS VCC->5V | GND->GND | TX->GPIO18 | RX->GPIO17 (ไม่ต่อก็ได้)
 * ไลบรารี: TinyGPSPlus (Mikal Hart)  +  WiFi/WebServer (มากับ ESP32 core)
 * ==============================================================================
 */
#include <WiFi.h>
#include <WebServer.h>
#include <TinyGPSPlus.h>

// ---------------- ตั้งค่า ----------------
const char* AP_SSID = "GPS-Finder-SOS";
const char* AP_PASS = "12345678";          // อย่างน้อย 8 ตัว (ใส่ "" = เปิดโล่งไม่มีรหัส)
static const int      GPS_RX_PIN = 18;      // ต่อกับ TX ของ GPS
static const int      GPS_TX_PIN = 17;      // ต่อกับ RX ของ GPS (ไม่ต่อก็ได้)
static const uint32_t GPS_BAUD   = 9600;    // โมดูลนี้ใช้ 9600

TinyGPSPlus    gps;
HardwareSerial gpsSerial(1);                // UART1 (S3)
WebServer      server(80);

// นับ "ดาวเทียมในสายตา" แยกตามกลุ่มดาว (ช่องที่ 3 ของประโยค GSV)
TinyGPSCustom satsGP(gps, "GPGSV", 3);      // GPS
TinyGPSCustom satsGL(gps, "GLGSV", 3);      // GLONASS
TinyGPSCustom satsBD(gps, "BDGSV", 3);      // BeiDou

int satsInView() {
  int t = 0;
  if (satsGP.isValid()) t += atoi(satsGP.value());
  if (satsGL.isValid()) t += atoi(satsGL.value());
  if (satsBD.isValid()) t += atoi(satsBD.value());
  return t;
}

// ---------------- หน้าเว็บ (เก็บใน PROGMEM) ----------------
const char INDEX_HTML[] PROGMEM = R"HTML(
<!DOCTYPE html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GPS Finder</title>
<style>
 *{box-sizing:border-box;margin:0;padding:0}
 body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0b1020;color:#e8edf7;padding:16px;max-width:560px;margin:auto}
 h1{font-size:18px;margin-bottom:4px}
 .sub{color:#8ea0c0;font-size:12px;margin-bottom:16px}
 .big{background:#111831;border-radius:16px;padding:20px;text-align:center;margin-bottom:12px;border:1px solid #1e2a4a}
 .sat{font-size:64px;font-weight:800;line-height:1}
 .satlbl{color:#8ea0c0;font-size:13px;margin-top:4px}
 .badge{display:inline-block;padding:6px 14px;border-radius:999px;font-weight:700;margin-top:10px;font-size:14px}
 .ok{background:#0f5132;color:#5cf2a0}
 .wait{background:#5c3b0f;color:#f2c25c}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
 .card{background:#111831;border-radius:12px;padding:14px;border:1px solid #1e2a4a}
 .k{color:#8ea0c0;font-size:12px}
 .v{font-size:20px;font-weight:700;margin-top:2px;word-break:break-all}
 .bar{height:10px;background:#1e2a4a;border-radius:6px;overflow:hidden;margin-top:8px}
 .bar>i{display:block;height:100%;background:linear-gradient(90deg,#f2c25c,#5cf2a0);width:0;transition:width .4s}
 a.map{display:block;text-align:center;background:#1d4ed8;color:#fff;text-decoration:none;padding:12px;border-radius:12px;margin-top:12px;font-weight:700}
 .foot{color:#55648a;font-size:11px;text-align:center;margin-top:14px}
 .dim{opacity:.35;pointer-events:none}
</style></head><body>
<h1>🛰️ GPS Satellite Finder</h1>
<div class="sub">วางเสาหงายขึ้นฟ้าที่โล่ง · อัปเดตอัตโนมัติทุก 1 วินาที</div>

<div class="big">
  <div class="sat" id="sat">–</div>
  <div class="satlbl">ดาวเทียมที่มองเห็น (ในสายตา)</div>
  <div class="bar"><i id="bar"></i></div>
  <div class="badge wait" id="fix">กำลังค้นหา…</div>
</div>

<div class="grid">
  <div class="card"><div class="k">ใช้คำนวณพิกัด</div><div class="v" id="used">0</div></div>
  <div class="card"><div class="k">ความแม่น (HDOP)</div><div class="v" id="hdop">–</div></div>
  <div class="card"><div class="k">ละติจูด</div><div class="v" id="lat">–</div></div>
  <div class="card"><div class="k">ลองจิจูด</div><div class="v" id="lng">–</div></div>
  <div class="card"><div class="k">ความสูง (ม.)</div><div class="v" id="alt">–</div></div>
  <div class="card"><div class="k">เวลาทำงาน</div><div class="v" id="up">0 วิ</div></div>
</div>

<a class="map dim" id="maplink" href="#" target="_blank" rel="noopener">📍 เปิดใน Google Maps</a>

<div class="card" style="margin-top:12px">
  <div class="k">สุขภาพสัญญาณ UART (ดิบจากโมดูล)</div>
  <div class="v" id="health" style="font-size:14px">–</div>
</div>

<div class="foot" id="foot">—</div>

<script>
function fmt(s){s=Math.floor(s);var m=Math.floor(s/60),h=Math.floor(m/60);
 if(h)return h+" ชม "+(m%60)+" น";if(m)return m+" น "+(s%60)+" วิ";return s+" วิ";}
async function tick(){
 try{
  var r=await fetch('/data',{cache:'no-store'});var d=await r.json();
  document.getElementById('sat').textContent=d.inview;
  document.getElementById('used').textContent=d.used;
  document.getElementById('bar').style.width=Math.min(100,d.inview*8)+'%';
  var fix=document.getElementById('fix');
  if(d.fix){fix.textContent='✅ ได้พิกัดแล้ว (FIX)';fix.className='badge ok';}
  else if(d.inview>0){fix.textContent='📡 เจอดาวเทียม '+d.inview+' ดวง กำลังรอ fix';fix.className='badge wait';}
  else{fix.textContent='🔍 กำลังค้นหา… (ออกที่โล่ง หงายเสาขึ้นฟ้า)';fix.className='badge wait';}
  document.getElementById('hdop').textContent=d.fix?d.hdop.toFixed(1):'–';
  document.getElementById('lat').textContent=d.fix?d.lat.toFixed(6):'–';
  document.getElementById('lng').textContent=d.fix?d.lng.toFixed(6):'–';
  document.getElementById('alt').textContent=d.fix?d.alt.toFixed(0):'–';
  document.getElementById('up').textContent=fmt(d.up);
  var ml=document.getElementById('maplink');
  if(d.fix){ml.href='https://www.google.com/maps?q='+d.lat+','+d.lng;ml.classList.remove('dim');}
  else{ml.href='#';ml.classList.add('dim');}
  document.getElementById('health').textContent='รับอักขระ '+d.chars+' | checksum ดี '+d.ck+' / เสีย '+d.bad;
  document.getElementById('foot').textContent='baud '+d.baud+' · UTC '+(d.utc||'ยังไม่มี');
 }catch(e){document.getElementById('foot').textContent='เชื่อมต่อ ESP32 ไม่ได้ กำลังลองใหม่…';}
}
setInterval(tick,1000);tick();
</script>
</body></html>
)HTML";

// ---------------- handlers ----------------
void handleRoot() { server.send_P(200, "text/html", INDEX_HTML); }

void handleData() {
  bool fix = gps.location.isValid() && gps.location.age() < 5000;
  double lat = gps.location.isValid() ? gps.location.lat() : 0.0;
  double lng = gps.location.isValid() ? gps.location.lng() : 0.0;
  double alt = gps.altitude.isValid() ? gps.altitude.meters() : 0.0;
  double hd  = gps.hdop.isValid()     ? gps.hdop.hdop()       : 99.9;
  int    used = gps.satellites.isValid() ? (int)gps.satellites.value() : 0;

  char utc[24] = "";
  if (gps.time.isValid() && gps.date.isValid() && gps.date.year() > 2000) {
    snprintf(utc, sizeof(utc), "%04d-%02d-%02d %02d:%02d:%02d",
             gps.date.year(), gps.date.month(), gps.date.day(),
             gps.time.hour(), gps.time.minute(), gps.time.second());
  }

  char buf[360];
  snprintf(buf, sizeof(buf),
    "{\"inview\":%d,\"used\":%d,\"fix\":%s,\"lat\":%.6f,\"lng\":%.6f,"
    "\"alt\":%.1f,\"hdop\":%.1f,\"up\":%lu,\"chars\":%lu,\"ck\":%lu,\"bad\":%lu,"
    "\"baud\":%lu,\"utc\":\"%s\"}",
    satsInView(), used, (fix ? "true" : "false"), lat, lng, alt, hd,
    (unsigned long)(millis() / 1000UL),
    (unsigned long)gps.charsProcessed(),
    (unsigned long)gps.passedChecksum(),
    (unsigned long)gps.failedChecksum(),
    (unsigned long)GPS_BAUD, utc);

  server.send(200, "application/json", buf);
}

// ---------------- setup / loop ----------------
unsigned long lastLog = 0;

void setup() {
  Serial.begin(115200);
  delay(300);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  WiFi.mode(WIFI_AP);
  bool hasPass = (strlen(AP_PASS) >= 8);
  WiFi.softAP(AP_SSID, hasPass ? AP_PASS : NULL);
  IPAddress ip = WiFi.softAPIP();

  Serial.println(F("\n=== GPS Satellite Finder + Web (ESP32-S3 AP) ==="));
  Serial.printf("WiFi SSID : %s\n", AP_SSID);
  Serial.printf("รหัสผ่าน  : %s\n", hasPass ? AP_PASS : "(เปิดโล่ง ไม่มีรหัส)");
  Serial.printf("เปิดเว็บที่: http://%s\n", ip.toString().c_str());
  Serial.println(F("วางเสา GPS หงายขึ้นฟ้าที่โล่ง รอ 2-15 นาที..."));

  server.on("/", handleRoot);
  server.on("/data", handleData);
  server.onNotFound(handleRoot);   // กันกรณีมือถือเด้ง captive-portal ไป path อื่น
  server.begin();
}

void loop() {
  // ป้อนข้อมูล GPS ตลอดเวลา (สำคัญ อย่าให้ขาด)
  while (gpsSerial.available() > 0) gps.encode(gpsSerial.read());

  // ให้บริการหน้าเว็บ
  server.handleClient();

  // แสดงสถานะทาง Serial USB ทุก 3 วิ (เผื่อดูผ่านสาย ไม่ต้องเปิดเว็บ)
  if (millis() - lastLog >= 3000) {
    lastLog = millis();
    bool fix = gps.location.isValid() && gps.location.age() < 5000;
    Serial.printf("[%lus] ในสายตา %d | ใช้ %d | fix %s | ck ดี %lu/เสีย %lu\n",
                  millis() / 1000UL, satsInView(),
                  gps.satellites.isValid() ? (int)gps.satellites.value() : 0,
                  fix ? "YES" : "no",
                  (unsigned long)gps.passedChecksum(),
                  (unsigned long)gps.failedChecksum());
  }
}
