/**
 * ==============================================================================
 * GPS DOCTOR — ESP32-S3 + โมดูล GPS (GY-GPS6MV2 / NEO-6M / NEO-7M / ของเลียนแบบ)
 * ------------------------------------------------------------------------------
 * ต่อสาย:  GPS VCC -> 5V (แนะนำ, บอร์ด GY มีเรกูเลเตอร์ 3.3V ในตัว) หรือ 3V3
 *          GPS GND -> GND | GPS TX -> GPIO 18 | GPS RX -> GPIO 17
 * Serial Monitor: 115200, เลือก "Both NL & CR"
 * ไลบรารี: ไม่ต้องใช้ (โปรแกรมนี้ถอด NMEA เอง)
 *
 * โปรแกรมนี้ตอบ 3 คำถาม:
 *   1) ชิปจริงๆ คืออะไร   -> u-blox แท้ / u-blox ปลอม / CASIC (AT6558) / MediaTek
 *      วิธี: สั่งรีบูตชิป แล้วดักข้อความ $GPTXT ตอนบูต + ถามรุ่นด้วยคำสั่ง 3 ภาษา
 *            (UBX MON-VER, CASIC $PCAS06, MTK $PMTK605)
 *   2) เสา/วงจรรับสัญญาณยังดีไหม -> UBX MON-HW (AGC, noise, สถานะเสา) + NAV-SVINFO
 *   3) ได้ยินดาวเทียมบ้างไหม   -> นับจาก $GPGSV/$GNGSV/$BDGSV ทุกระบบดาวเทียม
 *
 * คำสั่งพิมพ์ใน Serial Monitor:
 *   all   = ตรวจใหม่ทั้งหมด     raw  = เปิด/ปิด แสดง NMEA ดิบ
 *   reset = รีบูตชิป GPS + ดู TXT  hw   = ดูสุขภาพเสา (MON-HW)
 *   sv    = ดูช่องรับดาวเทียม     cold = cold start (ล้างข้อมูลดาวเทียมเก่า)
 * ==============================================================================
 */
#include <Arduino.h>

#define GPS_RX_PIN 18   // ต่อกับ TX ของ GPS
#define GPS_TX_PIN 17   // ต่อกับ RX ของ GPS
#define GPS_BAUD   9600

HardwareSerial gpsSerial(1);

// ---------------- ผลการตรวจ ----------------
String chipFamily = "ยังไม่รู้";
String txtLog;                 // ข้อความ $xxTXT ทั้งหมดที่ได้ยิน
bool   ubxAlive = false;       // ชิปตอบ UBX (ACK หรือ poll) อย่างน้อย 1 ครั้ง
bool   showRaw  = false;

// สถิติ NMEA (รีเซ็ตทุกรอบรายงาน)
uint32_t nmeaOk = 0, nmeaBad = 0;
int  inView[4]  = {0, 0, 0, 0};   // GP, GL, BD/GB, GA
int  bestSnr    = 0;
int  heard      = 0;              // ดาวเทียมที่มีค่า SNR (ได้ยินจริง)
char fixStat    = 'V';
String utcTime  = "";
String lastLat, lastLng;

// ==============================================================================
// UBX helper
// ==============================================================================
void ubxSend(uint8_t cls, uint8_t id, const uint8_t* p, uint16_t len) {
  uint8_t a = 0, b = 0;
  uint8_t h[4] = { cls, id, (uint8_t)(len & 0xFF), (uint8_t)(len >> 8) };
  gpsSerial.write(0xB5); gpsSerial.write(0x62);
  for (int i = 0; i < 4; i++) { gpsSerial.write(h[i]); a += h[i]; b += a; }
  for (uint16_t i = 0; i < len; i++) { gpsSerial.write(p[i]); a += p[i]; b += a; }
  gpsSerial.write(a); gpsSerial.write(b);
  gpsSerial.flush();
}

void handleNmeaByte(char c);   // ประกาศล่วงหน้า

// รอ UBX ตามคลาส/ID — ไบต์อื่นส่งต่อให้ตัวถอด NMEA (จะได้ไม่พลาด TXT)
int ubxWait(uint8_t wc, uint8_t wi, uint8_t* buf, uint16_t maxLen, uint32_t ms) {
  int st = 0; uint8_t cls = 0, id = 0, a = 0, b = 0; uint16_t len = 0, idx = 0;
  unsigned long t0 = millis();
  while (millis() - t0 < ms) {
    if (!gpsSerial.available()) { delay(1); continue; }
    uint8_t c = gpsSerial.read();
    switch (st) {
      case 0: if (c == 0xB5) st = 1; else handleNmeaByte((char)c); break;
      case 1: st = (c == 0x62) ? 2 : 0; break;
      case 2: cls = c; a = c; b = a; st = 3; break;
      case 3: id = c; a += c; b += a; st = 4; break;
      case 4: len = c; a += c; b += a; st = 5; break;
      case 5: len |= (uint16_t)c << 8; a += c; b += a; idx = 0; st = len ? 6 : 7;
              if (len > 1024) st = 0; break;
      case 6: if (idx < maxLen) buf[idx] = c; idx++; a += c; b += a; if (idx >= len) st = 7; break;
      case 7: st = (c == a) ? 8 : 0; break;
      case 8:
        st = 0;
        if (c != b) break;
        ubxAlive = true;
        if (cls == wc && id == wi) return len;
        if (wc == 0x05 && cls == 0x05 && id == 0x00) return -2;   // NAK
        break;
    }
  }
  return -1;
}

int ubxPoll(uint8_t cls, uint8_t id, uint8_t* buf, uint16_t maxLen, int tries = 3) {
  for (int t = 0; t < tries; t++) {
    ubxSend(cls, id, nullptr, 0);
    int n = ubxWait(cls, id, buf, maxLen, 1200);
    if (n >= 0) return n;
  }
  return -1;
}

bool ubxAck(uint8_t cls, uint8_t id, const uint8_t* p, uint16_t len) {
  ubxSend(cls, id, p, len);
  uint8_t b[4];
  unsigned long t0 = millis();
  while (millis() - t0 < 1500) {
    int r = ubxWait(0x05, 0x01, b, sizeof(b), 1500);
    if (r == -2) return false;
    if (r >= 2 && b[0] == cls && b[1] == id) return true;
    if (r < 0) break;
  }
  return false;
}

void sendNmeaCmd(const char* body) {      // ใส่ $ และ checksum ให้อัตโนมัติ
  uint8_t cs = 0;
  for (const char* p = body; *p; p++) cs ^= (uint8_t)*p;
  gpsSerial.printf("$%s*%02X\r\n", body, cs);
}

// ==============================================================================
// ตัวถอด NMEA แบบง่าย (รองรับ GP/GN/GL/BD/GB/GA)
// ==============================================================================
char line[120]; int lineLen = 0;

int field(const char* s, int n, char* out, int outLen) {   // ดึงช่องที่ n (นับจาก 0)
  int f = 0; int o = 0;
  for (const char* p = s; *p && *p != '*'; p++) {
    if (*p == ',') { if (f == n) break; f++; continue; }
    if (f == n && o < outLen - 1) out[o++] = *p;
  }
  out[o] = 0;
  return o;
}

void processLine(char* s) {
  // ตรวจ checksum
  char* star = strchr(s, '*');
  if (s[0] != '$' || !star) { nmeaBad++; return; }
  uint8_t cs = 0;
  for (char* p = s + 1; p < star; p++) cs ^= (uint8_t)*p;
  if (strtol(star + 1, nullptr, 16) != cs) { nmeaBad++; return; }
  nmeaOk++;
  if (showRaw) Serial.println(s);

  const char* talker = s + 1;      // เช่น "GPGSV"
  const char* type = s + 3;
  char f[24];

  if (!strncmp(type, "TXT", 3)) {
    field(s, 4, f, sizeof(f));
    char full[100]; int i = 0;
    for (char* p = s; *p && *p != '*' && i < 99; p++) full[i++] = *p;
    full[i] = 0;
    String t = String(full);
    if (txtLog.indexOf(t.substring(14)) < 0 && txtLog.length() < 1500) txtLog += "    " + t + "\n";
    String u = t; u.toUpperCase();
    if (u.indexOf("CASIC") >= 0 || u.indexOf("MA=") >= 0) chipFamily = "CASIC (AT6558 / ATGM336H แบบจีน)";
    else if (u.indexOf("U-BLOX") >= 0 || u.indexOf("ROM CORE") >= 0) { if (chipFamily == "ยังไม่รู้") chipFamily = "ตระกูล u-blox (จาก TXT)"; }
    else if (u.indexOf("MTK") >= 0 || u.indexOf("MEDIATEK") >= 0) chipFamily = "MediaTek";
    return;
  }
  if (!strncmp(talker, "PCAS", 4) || !strncmp(talker, "PMTK", 4)) {
    txtLog += "    " + String(s) + "\n";
    if (!strncmp(talker, "PCAS", 4)) chipFamily = "CASIC (AT6558 / ATGM336H แบบจีน)";
    else chipFamily = "MediaTek";
    return;
  }
  if (!strncmp(type, "GSV", 3)) {
    int sys = !strncmp(talker, "GP", 2) ? 0 : !strncmp(talker, "GL", 2) ? 1
            : (!strncmp(talker, "BD", 2) || !strncmp(talker, "GB", 2)) ? 2 : 3;
    field(s, 3, f, sizeof(f)); inView[sys] = atoi(f);
    for (int k = 0; k < 4; k++) {               // ดาวเทียม 4 ดวงต่อบรรทัด, SNR อยู่ช่อง 7,11,15,19
      if (field(s, 7 + k * 4, f, sizeof(f)) > 0) {
        int snr = atoi(f); heard++;
        if (snr > bestSnr) bestSnr = snr;
      }
    }
    return;
  }
  if (!strncmp(type, "RMC", 3)) {
    field(s, 1, f, sizeof(f)); if (strlen(f) >= 6) utcTime = String(f).substring(0, 6);
    field(s, 2, f, sizeof(f)); fixStat = f[0] ? f[0] : 'V';
    if (fixStat == 'A') {
      char la[16], ns[4], lo[16], ew[4];
      field(s, 3, la, 16); field(s, 4, ns, 4); field(s, 5, lo, 16); field(s, 6, ew, 4);
      double lat = atof(la), lng = atof(lo);
      lat = (int)(lat / 100) + fmod(lat, 100) / 60.0; if (ns[0] == 'S') lat = -lat;
      lng = (int)(lng / 100) + fmod(lng, 100) / 60.0; if (ew[0] == 'W') lng = -lng;
      lastLat = String(lat, 6); lastLng = String(lng, 6);
    }
  }
}

void handleNmeaByte(char c) {
  if (c == '$') lineLen = 0;
  if (c == '\r') return;
  if (c == '\n') { line[lineLen] = 0; if (lineLen > 6) processLine(line); lineLen = 0; return; }
  if (lineLen < (int)sizeof(line) - 1) line[lineLen++] = c; else lineLen = 0;
}

void pump(uint32_t ms) {
  unsigned long t0 = millis();
  do { while (gpsSerial.available()) handleNmeaByte(gpsSerial.read()); delay(1); } while (millis() - t0 < ms);
}

// ==============================================================================
// การตรวจแต่ละขั้น
// ==============================================================================
void stepReboot() {
  Serial.println(F("\n[1] รีบูตชิป GPS แล้วดักข้อความตอนบูต ($GPTXT) 6 วินาที..."));
  txtLog = "";
  const uint8_t hwReset[4] = { 0x00, 0x00, 0x00, 0x00 };   // UBX CFG-RST: hot start + watchdog reset
  ubxSend(0x06, 0x04, hwReset, 4);
  sendNmeaCmd("PCAS10,0");                                  // CASIC: hot start
  pump(6000);
  if (txtLog.length()) { Serial.println(F("    ข้อความจากชิป:")); Serial.print(txtLog); }
  else Serial.println(F("    (ชิปไม่ส่ง TXT เลย — u-blox ปลอมบางรุ่นเป็นแบบนี้)"));
}

void stepIdentify() {
  Serial.println(F("\n[2] ถามรุ่นชิปด้วยคำสั่ง 3 แบบ"));
  uint8_t b[260];
  int n = ubxPoll(0x0A, 0x04, b, sizeof(b));
  if (n >= 40) {
    char sw[31], hw[11]; memcpy(sw, b, 30); sw[30] = 0; memcpy(hw, b + 30, 10); hw[10] = 0;
    Serial.printf("    UBX MON-VER ✅  SW=\"%s\"  HW=\"%s\"\n", sw, hw);
    for (int off = 40; off + 30 <= n && off + 30 <= (int)sizeof(b); off += 30) {
      char e[31]; memcpy(e, b + off, 30); e[30] = 0; Serial.printf("                   ext=\"%s\"\n", e);
    }
    if (!strcmp(hw, "00070000")) chipFamily = "u-blox 7 (NEO-7M) — ตอบตรงสเปก";
    else if (!strcmp(hw, "00040007")) chipFamily = "u-blox 6 (NEO-6M) — ถ้าชิปพิมพ์ว่า 7M แปลว่าป้ายไม่ตรง";
    else chipFamily = "ตอบ UBX แต่รหัส HW ไม่ใช่ u-blox 6/7 → ของเลียนแบบ";
  } else {
    Serial.println(F("    UBX MON-VER ❌  ไม่ตอบ (u-blox แท้ต้องตอบเสมอ)"));
  }

  // ทดสอบว่ารับคำสั่ง UBX ได้ไหม (CFG-MSG poll ไม่เปลี่ยนค่าใดๆ)
  const uint8_t pollMsg[2] = { 0xF0, 0x04 };   // ถามค่า rate ของ RMC
  ubxSend(0x06, 0x01, pollMsg, 2);
  int r = ubxWait(0x06, 0x01, b, sizeof(b), 1200);
  Serial.printf("    UBX CFG-MSG poll %s\n", r >= 0 ? "✅ ตอบ" : "❌ ไม่ตอบ");

  sendNmeaCmd("PCAS06,0");   // CASIC: ขอเวอร์ชันเฟิร์มแวร์
  pump(1200);
  sendNmeaCmd("PMTK605");    // MediaTek: ขอเวอร์ชันเฟิร์มแวร์
  pump(1200);

  if (chipFamily == "ยังไม่รู้" || chipFamily.startsWith("ตระกูล")) {
    if (n < 40 && ubxAlive) chipFamily = "u-blox ปลอม (รับ ACK ได้แต่ไม่ตอบ MON-VER)";
    else if (n < 40 && !ubxAlive) chipFamily = "ไม่ตอบคำสั่งใดเลย → ของเลียนแบบ หรือสาย GPS RX -> GPIO17 หลุด";
  }
  Serial.printf("    👉 สรุปชิป: %s\n", chipFamily.c_str());
}

void stepHw() {
  Serial.println(F("\n[3] สุขภาพเสา/วงจรรับสัญญาณ (UBX MON-HW)"));
  uint8_t b[80];
  int n = ubxPoll(0x0A, 0x09, b, sizeof(b));
  if (n < 22) { Serial.println(F("    ❌ ไม่ได้คำตอบ (ชิปนี้ไม่รองรับ → ใช้ผลข้อ [4] แทน)")); return; }
  uint16_t noise = b[16] | (b[17] << 8);
  uint16_t agc   = b[18] | (b[19] << 8);
  uint8_t aSt = b[20], aPw = b[21], jam = (n > 45) ? b[45] : 0;
  const char* st[] = { "INIT", "ไม่ทราบ (บอร์ดไม่มีวงจรตรวจเสา)", "OK", "ลัดวงจร!", "เสาหลุด!" };
  Serial.printf("    สถานะเสา=%s | noise=%u | AGC=%u/8191 | jam=%u/255\n",
                aSt < 5 ? st[aSt] : "?", noise, agc, jam);
  if (aSt == 3 || aSt == 4) Serial.println(F("    ❌ ชิปยืนยันว่าเสามีปัญหา → เสียบ u.FL ใหม่ / เปลี่ยนเสา"));
  if (agc > 7500) Serial.println(F("    ❌ AGC เต็มสเกล = ขยายสุดแล้วยังไม่มีสัญญาณ → เสา/สายเสา/LNA เสีย"));
  else if (agc < 300) Serial.println(F("    ⚠️ AGC ต่ำมาก = สัญญาณรบกวนแรงเกิน (อยู่ใกล้ WiFi/USB/สายไฟ?)"));
  else Serial.println(F("    ✅ AGC อยู่ในช่วงปกติ (วงจรรับสัญญาณทำงาน)"));
  if (jam > 100) Serial.println(F("    ⚠️ ตรวจพบสัญญาณรบกวน (jamming) → ย้ายเสาออกห่างบอร์ด ESP32"));
}

void stepSvInfo() {
  Serial.println(F("\n[4] ช่องรับดาวเทียม (UBX NAV-SVINFO)"));
  uint8_t b[8 + 12 * 32];
  int n = ubxPoll(0x01, 0x30, b, sizeof(b), 2);
  if (n < 8) { Serial.println(F("    ❌ ไม่ได้คำตอบ")); return; }
  int ch = b[4], searching = 0, signal = 0, maxCno = 0;
  for (int i = 0; i < ch && 8 + i * 12 + 12 <= (int)sizeof(b); i++) {
    uint8_t* p = b + 8 + i * 12;
    uint8_t q = p[3] & 0x0F, cno = p[4];
    if (q == 1) searching++;
    if (cno > 0) signal++;
    if (cno > maxCno) maxCno = cno;
  }
  Serial.printf("    ช่องทั้งหมด=%d | กำลังค้นหา=%d | ได้ยินสัญญาณ=%d | แรงสุด=%d dB-Hz\n", ch, searching, signal, maxCno);
  if (ch == 0) Serial.println(F("    ❌ ไม่มีช่องรับทำงานเลย → ชิปไม่ได้ค้นหาดาวเทียม (ลองคำสั่ง cold)"));
}

void coldStart() {
  const uint8_t rst[4] = { 0xFF, 0xFF, 0x02, 0x00 };
  ubxSend(0x06, 0x04, rst, 4);
  sendNmeaCmd("PCAS10,2");
  Serial.println(F("[COLD] ส่ง cold start แล้ว (UBX + CASIC) → วางกลางแจ้ง รอ 2-15 นาที"));
}

void runAll() {
  Serial.println(F("\n============================================================"));
  Serial.println(F("🩺 GPS DOCTOR — ตรวจชิปและเสา GPS"));
  Serial.println(F("============================================================"));
  pump(2500);
  Serial.printf("[0] การเชื่อมต่อ: NMEA ถูกต้อง=%lu เสีย=%lu → %s\n", (unsigned long)nmeaOk, (unsigned long)nmeaBad,
                nmeaOk >= 3 ? "✅ สาย TX ของ GPS + ไฟเลี้ยง + baud ถูก" : "❌ ไม่มีข้อมูล: เช็คสาย TX->18, VCC, GND");
  stepReboot();
  stepIdentify();
  stepHw();
  stepSvInfo();
  Serial.println(F("\n[5] ต่อไปรายงานทุก 10 วินาที — วางกลางแจ้ง หันเสาด้านเรียบขึ้นฟ้า ห่างบอร์ด ESP32 >10 ซม."));
  nmeaOk = nmeaBad = 0;
}

// ==============================================================================
// รายงานสด + คำวินิจฉัย
// ==============================================================================
unsigned long bootMs = 0;
void report() {
  int total = inView[0] + inView[1] + inView[2] + inView[3];
  unsigned long sec = (millis() - bootMs) / 1000;
  Serial.println(F("------------------------------------------------------------"));
  Serial.printf("⏱ %lus | NMEA ok=%lu bad=%lu | ชิป: %s\n", sec, (unsigned long)nmeaOk, (unsigned long)nmeaBad, chipFamily.c_str());
  Serial.printf("🛰  เห็น GPS=%d GLONASS=%d BeiDou=%d Galileo=%d | ได้ยินจริง=%d ดวง | SNR สูงสุด=%d | UTC=%s | fix=%c\n",
                inView[0], inView[1], inView[2], inView[3], heard, bestSnr,
                utcTime.length() ? utcTime.c_str() : "-", fixStat);
  if (fixStat == 'A') {
    Serial.printf("✅ ได้ตำแหน่ง: %s, %s\n   https://www.google.com/maps?q=%s,%s\n",
                  lastLat.c_str(), lastLng.c_str(), lastLat.c_str(), lastLng.c_str());
  } else if (nmeaOk == 0) {
    Serial.println(F("❌ ไม่มีข้อมูลจาก GPS: เช็คสาย TX(GPS)->GPIO18, VCC, GND"));
  } else if (heard > 0 || utcTime.length()) {
    Serial.println(F("⏳ ได้ยินดาวเทียมแล้ว = เสาใช้ได้! รอต่อ (ต้องได้ยิน >=4 ดวง SNR>=25)"));
  } else if (sec > 900) {
    Serial.println(F("❌ วินิจฉัย: 15 นาทีแล้วไม่ได้ยินดาวเทียมสักดวง และไม่ได้เวลา UTC"));
    Serial.println(F("   = ภาครับสัญญาณ (เสา / หัว u.FL / LNA ในชิป) เสีย — แก้ด้วยโค้ดไม่ได้"));
    Serial.println(F("   ทางแก้: 1) VCC ย้ายไป 5V  2) กดหัว u.FL ให้แน่น  3) เปลี่ยนเสา  4) เปลี่ยนโมดูล (ATGM336H / NEO-M8N)"));
  } else {
    Serial.println(F("⏳ ยังไม่ได้ยินดาวเทียม (ปกติใช้ 1-5 นาทีกลางแจ้ง ถ้าเกิน 15 นาทีจะสรุปให้)"));
  }
  nmeaOk = nmeaBad = 0; heard = 0; bestSnr = 0;
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  gpsSerial.setRxBufferSize(2048);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  bootMs = millis();
  runAll();
}

void loop() {
  while (gpsSerial.available()) handleNmeaByte(gpsSerial.read());

  if (Serial.available()) {
    String c = Serial.readStringUntil('\n'); c.trim(); c.toLowerCase();
    if (c == "all") runAll();
    else if (c == "raw") { showRaw = !showRaw; Serial.printf("[RAW] %s\n", showRaw ? "ON" : "OFF"); }
    else if (c == "reset") stepReboot();
    else if (c == "hw") stepHw();
    else if (c == "sv") stepSvInfo();
    else if (c == "cold") { coldStart(); bootMs = millis(); }
    else if (c.length()) Serial.println(F("คำสั่ง: all | raw | reset | hw | sv | cold"));
  }

  static unsigned long last = 0;
  if (millis() - last >= 10000) { last = millis(); report(); }
}
