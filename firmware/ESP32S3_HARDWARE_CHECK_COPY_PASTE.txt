/**
 * ==============================================================================
 * HARDWARE CHECK — ESP32-S3 + GPS (ใช้แค่ 2 อย่างนี้)
 * ------------------------------------------------------------------------------
 * ต่อสาย:  GPS VCC -> 3V3 (หรือ 5V) | GND -> GND | TX -> GPIO 18 | RX -> GPIO 17
 * อัปโหลดแล้วเปิด Serial Monitor 115200 (เลือก "Newline")
 *
 * ขั้นตอนที่เช็ค:
 *   1. ไฟ RGB บนบอร์ด          -> แดง เขียว น้ำเงิน (ดูด้วยตา)
 *   2. ปุ่ม BOOT (GPIO 0)       -> กดภายใน 8 วินาที
 *   3. GPS ขาที่ตั้งใจ 18/17    -> หา Baud + เช็คสายสลับ
 *   4. ถ้าไม่เจอ: ไล่หาว่าสาย TX ของ GPS ไปเสียบอยู่ขาไหน (สแกนทุกขาที่ใช้ได้)
 *   5. WiFi                     -> สแกนรายชื่อ WiFi รอบตัว
 *   6. GPS Live                 -> ดาวเทียมที่เห็น, SNR ทีละดวง, Fix ทุก 5 วิ
 *
 * คำสั่ง Serial: raw | all | scan | wifi | cold | ver | hw | factory | fix
 * Arduino IDE: Board = "ESP32S3 Dev Module"
 *   เสียบช่อง "COM/UART" -> USB CDC On Boot = Disabled
 *   เสียบช่อง "USB"      -> USB CDC On Boot = Enabled
 * ไลบรารี: TinyGPSPlus
 * ==============================================================================
 */
#include <WiFi.h>
#include <TinyGPSPlus.h>

#define PIN_A       18     // ที่ตั้งใจ: ESP32 RX (ต่อกับ TX ของ GPS)
#define PIN_B       17     // ที่ตั้งใจ: ESP32 TX (ต่อกับ RX ของ GPS)
#define BUTTON_PIN  0      // ปุ่ม BOOT

#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR < 3
  #define rgbLedWrite neopixelWrite
#endif

// ขาที่ปลอดภัยสำหรับไล่หา TX ของ GPS (ไม่รวมขา flash/PSRAM/USB/strapping/ไฟ RGB)
const int SCAN_PINS[] = { 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 2, 1, 21, 38, 39, 40, 41, 42, 47 };

HardwareSerial gpsSerial(1);
TinyGPSPlus gps;

TinyGPSCustom gsvTotal(gps, "GPGSV", 1);
TinyGPSCustom gsvNum(gps, "GPGSV", 2);
TinyGPSCustom gsvInView(gps, "GPGSV", 3);
TinyGPSCustom gsvPrn[4] = { TinyGPSCustom(gps, "GPGSV", 4),  TinyGPSCustom(gps, "GPGSV", 8),
                            TinyGPSCustom(gps, "GPGSV", 12), TinyGPSCustom(gps, "GPGSV", 16) };
TinyGPSCustom gsvSnr[4] = { TinyGPSCustom(gps, "GPGSV", 7),  TinyGPSCustom(gps, "GPGSV", 11),
                            TinyGPSCustom(gps, "GPGSV", 15), TinyGPSCustom(gps, "GPGSV", 19) };
TinyGPSCustom txtMsg(gps, "GPTXT", 4);

struct SatInfo { int prn; int snr; };
SatInfo sats[32]; int satCount = 0;
SatInfo shown[32]; int shownCount = 0;
int inView = 0;

bool resButton = false, resGps = false, resWifi = false;
int gpsRx = PIN_A, gpsTx = PIN_B; long gpsBaud = 9600;
bool showRaw = false;

// ------------------------------------------------------------------------------
void line() { Serial.println(F("------------------------------------------------------------")); }
void result(const char* name, bool ok, const char* note = "") {
  Serial.printf("  %-14s : %s %s\n", name, ok ? "✅ PASS" : "❌ FAIL", note);
}
void led(uint8_t r, uint8_t g, uint8_t b) {
#ifdef RGB_BUILTIN
  rgbLedWrite(RGB_BUILTIN, r, g, b);
#endif
}

// ------------------------------------------------------------------------------
void testLed() {
  Serial.println(F("\n[1] ไฟ RGB บนบอร์ด: ควรเห็น แดง -> เขียว -> น้ำเงิน (บางบอร์ดไม่มีไฟนี้ ข้ามได้)"));
  led(60, 0, 0); delay(400); led(0, 60, 0); delay(400); led(0, 0, 60); delay(400); led(0, 0, 0);
}

void testButton() {
  Serial.println(F("[2] ปุ่ม BOOT (GPIO 0): กดปุ่มภายใน 8 วินาที..."));
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  unsigned long t = millis();
  while (millis() - t < 8000) {
    if (digitalRead(BUTTON_PIN) == LOW) { resButton = true; led(0, 40, 0); break; }
    delay(10);
  }
  while (digitalRead(BUTTON_PIN) == LOW) delay(10);
  led(0, 0, 0);
  Serial.println(resButton ? F("    กดแล้ว ✅") : F("    ไม่มีการกด (ไม่เป็นไร ถ้าไม่ได้กด)"));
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

// ไล่ทุกขาที่ใช้ได้ เพื่อหาว่าสาย TX ของ GPS เสียบอยู่ขาไหนจริง (ที่ 9600)
bool scanAllPins() {
  Serial.println(F("    🔍 ไล่หาสาย TX ของ GPS ทุกขา (ประมาณ 30 วิ)..."));
  for (int pin : SCAN_PINS) {
    uint32_t bytes = 0;
    uint32_t ok = probeGps(pin, -1, 9600, 1200, bytes);
    if (bytes > 0 || ok > 0) Serial.printf("      GPIO%-2d : bytes=%-5lu ประโยคถูกต้อง=%lu\n", pin, (unsigned long)bytes, (unsigned long)ok);
    if (ok >= 2) {
      Serial.printf("    ✅ เจอแล้ว! สาย TX ของ GPS เสียบอยู่ที่ GPIO%d\n", pin);
      Serial.printf("       -> ย้ายสายไป GPIO%d  หรือแก้โค้ดหลัก: #define GPS_RX_PIN %d\n", PIN_A, pin);
      gpsRx = pin; gpsTx = (pin == PIN_B) ? PIN_A : PIN_B; gpsBaud = 9600;
      return true;
    }
  }
  Serial.println(F("    ❌ ไม่เจอ GPS ที่ขาไหนเลย -> โมดูลไม่มีไฟเลี้ยง / GND ไม่ต่อ / สาย TX ขาด / โมดูลเสีย"));
  Serial.println(F("       วัดไฟที่ขา VCC-GND บนโมดูล GPS ต้องได้ 3.3V หรือ 5V"));
  return false;
}

void testGps() {
  Serial.printf("[3] GPS UART: ทดสอบขาที่ตั้งใจ RX=GPIO%d TX=GPIO%d\n", PIN_A, PIN_B);
  const long bauds[] = {9600, 4800, 38400, 115200, 57600, 19200};
  const int pins[2][2] = { {PIN_A, PIN_B}, {PIN_B, PIN_A} };
  for (int p = 0; p < 2 && !resGps; p++) {
    for (long b : bauds) {
      uint32_t bytes = 0;
      uint32_t ok = probeGps(pins[p][0], pins[p][1], b, 1300, bytes);
      Serial.printf("    RX=GPIO%d TX=GPIO%d @%-6ld : bytes=%-5lu ประโยคถูกต้อง=%lu\n",
                    pins[p][0], pins[p][1], b, (unsigned long)bytes, (unsigned long)ok);
      if (ok >= 2) { resGps = true; gpsRx = pins[p][0]; gpsTx = pins[p][1]; gpsBaud = b; break; }
    }
  }
  if (resGps) {
    Serial.printf("    ✅ GPS ตอบสนองที่ RX=GPIO%d TX=GPIO%d Baud=%ld\n", gpsRx, gpsTx, gpsBaud);
    if (gpsRx != PIN_A) Serial.printf("    ⚠️ สายสลับกัน! สลับสาย TX/RX ของ GPS (TX ต้องไป GPIO%d)\n", PIN_A);
    if (gpsBaud != 9600) Serial.printf("    ⚠️ Baud ไม่ใช่ 9600 -> แก้ GPS_BAUD=%ld ในโค้ดหลัก\n", gpsBaud);
  } else {
    Serial.println(F("[4] ขาที่ตั้งใจไม่มี GPS ตอบ"));
    resGps = scanAllPins();
  }
  gpsSerial.end(); delay(20);
  gpsSerial.begin(gpsBaud, SERIAL_8N1, gpsRx, gpsTx);
}

void testWifi() {
  Serial.println(F("[5] WiFi: สแกนเครือข่ายรอบตัว"));
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(100);
  int n = WiFi.scanNetworks();
  resWifi = n > 0;
  if (n <= 0) { Serial.println(F("    ❌ ไม่เจอ WiFi เลย")); return; }
  for (int i = 0; i < n && i < 10; i++) {
    Serial.printf("    %2d. %-28s %4d dBm  ch%-2d\n", i + 1, WiFi.SSID(i).c_str(), WiFi.RSSI(i), WiFi.channel(i));
  }
  WiFi.scanDelete();
  WiFi.mode(WIFI_OFF);
  Serial.println(F("    (ปิด WiFi แล้ว เพื่อทดสอบ GPS แบบไม่มีสัญญาณรบกวน)"));
}

void summary() {
  Serial.println();
  line();
  Serial.println(F("📋 สรุปผล ESP32-S3 + GPS"));
  line();
  result("ปุ่ม BOOT", resButton, resButton ? "" : "(ไม่ได้กด = ไม่เป็นไร)");
  char g[64]; snprintf(g, sizeof(g), "RX=GPIO%d TX=GPIO%d @%ld", gpsRx, gpsTx, gpsBaud);
  result("GPS UART", resGps, resGps ? g : "<- ต้องแก้สาย/ไฟ GPS");
  result("WiFi", resWifi);
  line();
  Serial.println(F("🛰️ ต่อไป: โหมดดู GPS สด รายงานทุก 5 วิ (นำออกไปที่โล่ง หันเสาขึ้นฟ้า)"));
  Serial.println(F("   คำสั่ง: raw | all | scan | wifi | cold | ver | hw | factory | fix"));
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
      sats[satCount].snr = atoi(gsvSnr[i].value());
      satCount++;
    }
    if (num == total) { memcpy(shown, sats, sizeof(sats)); shownCount = satCount; }
    if (inView == 0) shownCount = 0;
  }
  if (txtMsg.isUpdated()) Serial.printf("    [GPS TXT] %s\n", txtMsg.value());
}

void report() {
  int heard = 0, strong = 0;
  for (int i = 0; i < shownCount; i++) {
    if (shown[i].snr > 0) heard++;
    if (shown[i].snr >= 25) strong++;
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
  if (fix) {
    Serial.printf("   ✅ FIX! Lat %.6f Lng %.6f | HDOP %.1f\n", gps.location.lat(), gps.location.lng(), gps.hdop.hdop());
    Serial.printf("   https://maps.google.com/?q=%.6f,%.6f\n", gps.location.lat(), gps.location.lng());
  } else if (gps.passedChecksum() == 0) {
    Serial.println(F("   ❌ ไม่มีข้อมูล GPS ที่อ่านได้ -> เช็คสาย/ไฟเลี้ยง (พิมพ์ scan เพื่อไล่หาขา)"));
  } else if (inView == 0) {
    Serial.println(F("   ⏳ ยังไม่เห็นดาวเทียม: อยู่ที่โล่ง หันเสาขึ้นฟ้า เสียบเสา u.FL แน่น (cold start 1-15 นาที)"));
  } else if (heard == 0) {
    Serial.println(F("   ⚠️ ไม่ได้ยินสัญญาณดาวเทียมเลย -> เสาหลุด/เสีย/ถูกบัง"));
  } else if (strong < 4) {
    Serial.printf("   ⏳ ได้ยิน %d ดวง แรงพอ %d (ต้อง >=4 ดวง SNR>=25)\n", heard, strong);
  } else {
    Serial.println(F("   ⏳ สัญญาณดีแล้ว กำลังคำนวณตำแหน่ง รอ 30 วิ - 2 นาที"));
  }
  led(0, fix ? 40 : 0, 0);
}

void runAll() {
  resButton = resGps = resWifi = false;
  gpsRx = PIN_A; gpsTx = PIN_B; gpsBaud = 9600;
  testLed();
  testButton();
  testGps();
  testWifi();
  if (resGps) { gpsVersion(); gpsHwStatus(); }   // แค่ตรวจ ไม่รีเซ็ต (รีเซ็ตเองด้วยคำสั่ง fix)
  summary();
}

// ------------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(2000);
  Serial.println(F("\n\n============================================================"));
  Serial.println(F("🔧 HARDWARE CHECK: ESP32-S3 + GPS"));
  Serial.println(F("============================================================"));
  runAll();
}

void loop() {
  pumpGps();

  static unsigned long last = 0;
  if (millis() - last > 5000) { last = millis(); report(); }
  static unsigned long lastHw = 0;
  if (resGps && millis() - lastHw > 30000) { lastHw = millis(); gpsHwStatus(); }

  if (Serial.available()) {
    String c = Serial.readStringUntil('\n'); c.trim(); c.toLowerCase();
    if (c == "raw")       { showRaw = !showRaw; Serial.printf("NMEA ดิบ: %s\n", showRaw ? "ON" : "OFF"); }
    else if (c == "all")  { runAll(); }
    else if (c == "scan") { if (scanAllPins()) resGps = true; gpsSerial.end(); delay(20); gpsSerial.begin(gpsBaud, SERIAL_8N1, gpsRx, gpsTx); }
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
    Serial.println(F("          เช็ค: ขา RX ของโมดูล GPS -> GPIO17 ของ ESP32"));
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
