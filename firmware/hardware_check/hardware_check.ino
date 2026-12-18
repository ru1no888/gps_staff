/**
 * ==============================================================================
 * HARDWARE CHECK — ESP32-C3 + NEO-7M + OLED + ปุ่ม + LED + Buzzer + WiFi
 * ------------------------------------------------------------------------------
 * อัปโหลดแล้วเปิด Serial Monitor 115200 (เลือก "Both NL & CR" หรือ "Newline")
 * โค้ดจะเช็คอุปกรณ์ทีละตัวแล้วสรุปผล PASS / FAIL จากนั้นเข้าโหมดดู GPS สด
 *
 * ขั้นตอนที่เช็ค:
 *   1. LED บนบอร์ด (GPIO 8)       -> กะพริบ 3 ครั้ง (ดูด้วยตา)
 *   2. Buzzer (GPIO 3)            -> ดัง 3 โทน (ฟังด้วยหู)
 *   3. OLED I2C (SDA 6 / SCL 7)   -> สแกนหา 0x3C/0x3D แล้วแสดงข้อความ
 *   4. ปุ่ม BOOT (GPIO 9)         -> กดภายใน 8 วินาที
 *   5. GPS UART                   -> หา Baud + เช็คสายสลับ (4/5 และ 5/4) อัตโนมัติ
 *   6. WiFi                       -> สแกนรายชื่อ WiFi รอบตัว
 *   7. GPS Live                   -> ดาวเทียมที่เห็น, SNR ทีละดวง, Fix, HDOP ทุก 5 วิ
 *
 * คำสั่ง Serial: raw | all | wifi | cold | ver | hw | factory | fix (ทำทุกอย่างรวดเดียว)
 * ไลบรารี: TinyGPSPlus, Adafruit SSD1306, Adafruit GFX
 * ==============================================================================
 */
#include <WiFi.h>
#include <Wire.h>
#include <TinyGPSPlus.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

#define PIN_A         4      // ที่ตั้งใจ: ESP32 RX  (ต่อกับ TX ของ GPS)
#define PIN_B         5      // ที่ตั้งใจ: ESP32 TX  (ต่อกับ RX ของ GPS)
#define OLED_SDA_PIN  6
#define OLED_SCL_PIN  7
#define BUTTON_PIN    9
#define LED_PIN       8
#define BUZZER_PIN    3
#define LED_ON        LOW
#define LED_OFF       HIGH

HardwareSerial gpsSerial(1);
TinyGPSPlus gps;
Adafruit_SSD1306 display(128, 64, &Wire, -1);

// GSV: ดาวเทียมที่มองเห็น + PRN/SNR ทีละดวง (สูงสุด 4 ดวงต่อประโยค)
TinyGPSCustom gsvTotal(gps, "GPGSV", 1);
TinyGPSCustom gsvNum(gps, "GPGSV", 2);
TinyGPSCustom gsvInView(gps, "GPGSV", 3);
TinyGPSCustom gsvPrn[4] = { TinyGPSCustom(gps, "GPGSV", 4),  TinyGPSCustom(gps, "GPGSV", 8),
                            TinyGPSCustom(gps, "GPGSV", 12), TinyGPSCustom(gps, "GPGSV", 16) };
TinyGPSCustom gsvSnr[4] = { TinyGPSCustom(gps, "GPGSV", 7),  TinyGPSCustom(gps, "GPGSV", 11),
                            TinyGPSCustom(gps, "GPGSV", 15), TinyGPSCustom(gps, "GPGSV", 19) };
TinyGPSCustom txtMsg(gps, "GPTXT", 4);   // ข้อความจากโมดูล เช่น ANTSTATUS=OK/OPEN/SHORT

struct SatInfo { int prn; int snr; };
SatInfo sats[32]; int satCount = 0;           // รอบปัจจุบัน
SatInfo shown[32]; int shownCount = 0;        // รอบที่สมบูรณ์ล่าสุด
int inView = 0;

bool resLed = true, resBuzzer = true, resOled = false, resButton = false, resGps = false, resWifi = false;
uint8_t oledAddr = 0;
int gpsRx = PIN_A, gpsTx = PIN_B; long gpsBaud = 9600;
bool showRaw = false;

// ------------------------------------------------------------------------------
void line() { Serial.println(F("------------------------------------------------------------")); }
void result(const char* name, bool ok, const char* note = "") {
  Serial.printf("  %-14s : %s %s\n", name, ok ? "✅ PASS" : "❌ FAIL", note);
}
void oled(const char* a, const char* b = "", const char* c = "", const char* d = "") {
  if (!resOled) return;
  display.clearDisplay(); display.setTextSize(1); display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);  display.println(a);
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);
  display.setCursor(0, 16); display.println(b);
  display.setCursor(0, 30); display.println(c);
  display.setCursor(0, 44); display.println(d);
  display.display();
}

// ------------------------------------------------------------------------------
void testLed() {
  Serial.println(F("\n[1] LED GPIO 8: ดูไฟบนบอร์ด ควรกะพริบ 3 ครั้ง"));
  pinMode(LED_PIN, OUTPUT);
  for (int i = 0; i < 3; i++) { digitalWrite(LED_PIN, LED_ON); delay(250); digitalWrite(LED_PIN, LED_OFF); delay(250); }
}

void testBuzzer() {
  Serial.println(F("[2] Buzzer GPIO 3: ควรได้ยิน 3 โทน (ถ้าไม่ได้ต่อ Buzzer ข้ามได้)"));
  pinMode(BUZZER_PIN, OUTPUT);
  int f[] = {1000, 1600, 2400};
  for (int i = 0; i < 3; i++) { tone(BUZZER_PIN, f[i], 150); delay(200); }
  noTone(BUZZER_PIN);
}

void testOled() {
  Serial.println(F("[3] I2C สแกน SDA=GPIO6 SCL=GPIO7"));
  Wire.begin(OLED_SDA_PIN, OLED_SCL_PIN);
  int found = 0;
  for (byte a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      Serial.printf("    เจออุปกรณ์ I2C ที่ 0x%02X\n", a);
      found++;
      if (a == 0x3C || a == 0x3D) oledAddr = a;
    }
  }
  if (found == 0) Serial.println(F("    ไม่เจออุปกรณ์ I2C เลย (ถ้าไม่ได้ต่อ OLED ข้ามได้)"));
  if (oledAddr && display.begin(SSD1306_SWITCHCAPVCC, oledAddr)) {
    resOled = true;
    oled("HARDWARE CHECK", "OLED OK", "ESP32-C3 + NEO-7M");
  }
}

void testButton() {
  Serial.println(F("[4] ปุ่ม BOOT GPIO 9: กดปุ่มภายใน 8 วินาที..."));
  oled("HARDWARE CHECK", "PRESS BOOT BUTTON", "within 8 sec");
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  unsigned long t = millis();
  while (millis() - t < 8000) {
    if (digitalRead(BUTTON_PIN) == LOW) { resButton = true; tone(BUZZER_PIN, 2000, 80); break; }
    delay(10);
  }
  while (digitalRead(BUTTON_PIN) == LOW) delay(10);
  Serial.println(resButton ? F("    กดแล้ว ✅") : F("    ไม่มีการกด ❌"));
}

// นับประโยค NMEA ที่ checksum ถูก ภายในเวลาที่กำหนด
uint32_t probeGps(int rx, int tx, long baud, uint32_t ms, uint32_t& bytesOut) {
  gpsSerial.end();
  delay(20);
  gpsSerial.begin(baud, SERIAL_8N1, rx, tx);
  TinyGPSPlus probe;
  bytesOut = 0;
  unsigned long t = millis();
  while (millis() - t < ms) {
    while (gpsSerial.available()) { probe.encode(gpsSerial.read()); bytesOut++; }
    delay(2);
  }
  return probe.passedChecksum();
}

void testGps() {
  Serial.println(F("[5] GPS UART: ค้นหา Baud และทิศสาย (ใช้เวลาประมาณ 15 วิ)"));
  oled("HARDWARE CHECK", "GPS: probing", "baud & pins...");
  const long bauds[] = {9600, 4800, 38400, 115200, 57600, 19200};
  const int pins[2][2] = { {PIN_A, PIN_B}, {PIN_B, PIN_A} };
  uint32_t anyBytes = 0;
  for (int p = 0; p < 2 && !resGps; p++) {
    for (long b : bauds) {
      uint32_t bytes = 0;
      uint32_t ok = probeGps(pins[p][0], pins[p][1], b, 1300, bytes);
      anyBytes += bytes;
      Serial.printf("    RX=GPIO%d TX=GPIO%d @%-6ld : bytes=%-5lu ประโยคถูกต้อง=%lu\n",
                    pins[p][0], pins[p][1], b, (unsigned long)bytes, (unsigned long)ok);
      if (ok >= 2) { resGps = true; gpsRx = pins[p][0]; gpsTx = pins[p][1]; gpsBaud = b; break; }
    }
  }
  if (resGps) {
    Serial.printf("    ✅ GPS ตอบสนองที่ RX=GPIO%d TX=GPIO%d Baud=%ld\n", gpsRx, gpsTx, gpsBaud);
    if (gpsRx != PIN_A) Serial.println(F("    ⚠️ สายสลับกัน! TX ของ GPS ต่ออยู่ที่ GPIO5 -> ย้ายไป GPIO4 หรือแก้ GPS_RX_PIN=5, GPS_TX_PIN=4 ในโค้ดหลัก"));
    if (gpsBaud != 9600)  Serial.printf("    ⚠️ Baud ไม่ใช่ 9600 -> แก้ GPS_BAUD=%ld ในโค้ดหลัก\n", gpsBaud);
  } else {
    Serial.println(anyBytes == 0
      ? F("    ❌ ไม่มีข้อมูลเข้าเลยทั้งสองขา: เช็คไฟเลี้ยง VCC/GND ของ GPS, ไฟ LED บนโมดูลติดไหม, สายหลวม")
      : F("    ❌ มีข้อมูลเข้าแต่อ่านไม่ออก: สายรบกวน/GND ไม่ร่วม หรือ Baud แปลก"));
    gpsSerial.end();
    gpsSerial.begin(9600, SERIAL_8N1, PIN_A, PIN_B);
  }
  // เริ่มพอร์ตจริงตามที่เจอ
  if (resGps) { gpsSerial.end(); delay(20); gpsSerial.begin(gpsBaud, SERIAL_8N1, gpsRx, gpsTx); }
}

void testWifi() {
  Serial.println(F("[6] WiFi: สแกนเครือข่ายรอบตัว"));
  oled("HARDWARE CHECK", "WiFi scanning...");
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(100);
  int n = WiFi.scanNetworks();
  resWifi = n > 0;
  if (n <= 0) { Serial.println(F("    ❌ ไม่เจอ WiFi เลย (เสา/ชิป WiFi อาจมีปัญหา)")); return; }
  for (int i = 0; i < n && i < 15; i++) {
    Serial.printf("    %2d. %-28s %4d dBm  ch%-2d %s\n", i + 1, WiFi.SSID(i).c_str(), WiFi.RSSI(i), WiFi.channel(i),
                  WiFi.encryptionType(i) == WIFI_AUTH_OPEN ? "(open)" : "");
  }
  WiFi.scanDelete();
  WiFi.mode(WIFI_OFF);   // ปิด WiFi ระหว่างดู GPS เพื่อไม่ให้รบกวนสัญญาณ
  Serial.println(F("    (ปิด WiFi แล้ว เพื่อทดสอบ GPS แบบไม่มีสัญญาณรบกวน)"));
}

void summary() {
  Serial.println();
  line();
  Serial.println(F("📋 สรุปผลการเช็คอุปกรณ์"));
  line();
  result("LED GPIO8", resLed, "(ยืนยันด้วยตาว่ากะพริบ)");
  result("Buzzer GPIO3", resBuzzer, "(ยืนยันด้วยหูว่ามีเสียง)");
  result("OLED I2C", resOled, resOled ? "" : "(ไม่ได้ต่อ = ไม่เป็นไร)");
  result("ปุ่ม BOOT", resButton);
  char g[64]; snprintf(g, sizeof(g), "RX=%d TX=%d @%ld", gpsRx, gpsTx, gpsBaud);
  result("GPS UART", resGps, resGps ? g : "");
  result("WiFi", resWifi);
  line();
  Serial.println(F("🛰️ ต่อไป: โหมดดู GPS สด รายงานทุก 5 วิ (นำออกไปที่โล่ง หันเสาขึ้นฟ้า)"));
  Serial.println(F("   คำสั่ง: raw | all | wifi | cold | ver | hw | factory | fix"));
  line();
}

// ------------------------------------------------------------------------------
void pumpGps() {
  while (gpsSerial.available()) {
    char c = gpsSerial.read();
    gps.encode(c);
    if (showRaw) Serial.write(c);
  }
  if (gsvNum.isUpdated()) {
    int num = atoi(gsvNum.value()), total = atoi(gsvTotal.value());
    if (num == 1) satCount = 0;
    inView = atoi(gsvInView.value());
    for (int i = 0; i < 4; i++) {
      if (satCount >= 32) break;
      if (strlen(gsvPrn[i].value()) == 0) continue;
      sats[satCount].prn = atoi(gsvPrn[i].value());
      sats[satCount].snr = atoi(gsvSnr[i].value());   // ว่าง = 0 = ไม่ได้ยิน
      satCount++;
    }
    if (num == total) { memcpy(shown, sats, sizeof(sats)); shownCount = satCount; }
    if (inView == 0) shownCount = 0;
  }
  if (txtMsg.isUpdated()) Serial.printf("    [GPS TXT] %s\n", txtMsg.value());
}

void report() {
  int heard = 0, strong = 0, best = 0;
  for (int i = 0; i < shownCount; i++) {
    if (shown[i].snr > 0) heard++;
    if (shown[i].snr >= 25) strong++;
    if (shown[i].snr > best) best = shown[i].snr;
  }
  bool fix = gps.location.isValid() && gps.location.age() < 3000;
  line();
  Serial.printf("🛰️ GPS @%lus | bytes=%lu ok=%lu bad=%lu | เห็น %d ดวง ได้ยิน %d แรง(>=25) %d | ใช้ fix %d\n",
                millis() / 1000, (unsigned long)gps.charsProcessed(), (unsigned long)gps.passedChecksum(),
                (unsigned long)gps.failedChecksum(), inView, heard, strong,
                gps.satellites.isValid() ? (int)gps.satellites.value() : 0);
  if (shownCount) {
    Serial.print(F("   PRN:SNR  "));
    for (int i = 0; i < shownCount; i++) Serial.printf("%d:%d  ", shown[i].prn, shown[i].snr);
    Serial.println();
  }
  if (gps.time.isValid() && gps.time.second() + gps.time.minute() + gps.time.hour() > 0)
    Serial.printf("   เวลา UTC จากดาวเทียม: %02d:%02d:%02d\n", gps.time.hour(), gps.time.minute(), gps.time.second());
  if (fix) {
    Serial.printf("   ✅ FIX! Lat %.6f Lng %.6f | HDOP %.1f | Alt %.1f m\n", gps.location.lat(), gps.location.lng(),
                  gps.hdop.hdop(), gps.altitude.meters());
    Serial.printf("   https://maps.google.com/?q=%.6f,%.6f\n", gps.location.lat(), gps.location.lng());
  } else if (gps.charsProcessed() < 50) {
    Serial.println(F("   ❌ ไม่มีข้อมูลจาก GPS -> เช็คสาย/ไฟเลี้ยง"));
  } else if (inView == 0) {
    Serial.println(F("   ⏳ ยังไม่เห็นดาวเทียม: ต้องอยู่ที่โล่ง, เสาเซรามิกหันขึ้นฟ้า, เสา u.FL เสียบแน่น (cold start 1-15 นาที)"));
  } else if (heard == 0) {
    Serial.println(F("   ⚠️ รู้ตำแหน่งดาวเทียม (almanac) แต่ไม่ได้ยินสัญญาณเลย -> เสาหลุด/เสีย/ถูกบัง"));
  } else if (strong < 4) {
    Serial.printf("   ⏳ ได้ยิน %d ดวง แต่แรงพอแค่ %d (ต้อง >=4 ดวงที่ SNR>=25) -> ที่โล่งกว่านี้/ห่างตัวบอร์ด\n", heard, strong);
  } else {
    Serial.println(F("   ⏳ สัญญาณดีพอแล้ว กำลังคำนวณตำแหน่ง รอ 30 วิ - 2 นาที"));
  }

  char l1[24], l2[24], l3[24], l4[24];
  snprintf(l1, sizeof(l1), "GPS %s %lus", fix ? "FIX" : "SEARCH", millis() / 1000);
  snprintf(l2, sizeof(l2), "View:%d Hear:%d", inView, heard);
  snprintf(l3, sizeof(l3), "Strong:%d Best:%d", strong, best);
  if (fix) snprintf(l4, sizeof(l4), "%.5f,%.5f", gps.location.lat(), gps.location.lng());
  else     snprintf(l4, sizeof(l4), "bytes:%lu", (unsigned long)gps.charsProcessed());
  oled(l1, l2, l3, l4);
  digitalWrite(LED_PIN, fix ? LED_ON : LED_OFF);
}

void runAll() {
  resLed = resBuzzer = true; resOled = resButton = resGps = resWifi = false; oledAddr = 0;
  testLed();
  testBuzzer();
  testOled();
  testButton();
  testGps();
  testWifi();
  if (resGps) gpsFixAll();   // ตรวจชิป/เสา + คืนค่าโรงงาน อัตโนมัติ
  summary();
}

// ------------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println(F("\n\n============================================================"));
  Serial.println(F("🔧 HARDWARE CHECK: ESP32-C3 + NEO-7M"));
  Serial.println(F("============================================================"));
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LED_OFF);
  runAll();
}

void loop() {
  pumpGps();

  static unsigned long last = 0;
  if (millis() - last > 5000) { last = millis(); report(); }
  static unsigned long lastHw = 0;
  if (millis() - lastHw > 30000) { lastHw = millis(); gpsHwStatus(); }

  if (Serial.available()) {
    String c = Serial.readStringUntil('\n'); c.trim(); c.toLowerCase();
    if (c == "raw")       { showRaw = !showRaw; Serial.printf("NMEA ดิบ: %s\n", showRaw ? "ON" : "OFF"); }
    else if (c == "all")  { runAll(); }
    else if (c == "wifi") { testWifi(); }
    else if (c == "cold") { gpsColdStart(); }
    else if (c == "ver")  { gpsVersion(); }
    else if (c == "hw")   { gpsHwStatus(); }
    else if (c == "factory") { gpsFactoryReset(); }
    else if (c == "fix")  { gpsFixAll(); }
  }
}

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

void gpsVersion() {
  uint8_t b[200];
  ubxSend(0x0A, 0x04, nullptr, 0);
  int n = ubxWait(0x0A, 0x04, b, sizeof(b), 1500);
  if (n < 40) {
    Serial.println(F("[GPS-VER] ❌ ชิปไม่ตอบคำสั่ง UBX (สาย RX ของ GPS ไม่ได้ต่อ/ชิปไม่ใช่ u-blox แท้)"));
    Serial.println(F("          เช็ค: ขา RX ของโมดูล GPS -> GPIO5 ของ ESP32"));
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
