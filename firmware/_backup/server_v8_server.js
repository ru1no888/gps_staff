/**
 * ==============================================================================
 * ESP32 GPS SOS — Realtime Server v3
 * ------------------------------------------------------------------------------
 *  - ESP32 ส่ง POST /api/alert ทุก 1 วินาที (alert_type = LIVE_TRACKING)
 *      -> อัปเดตตำแหน่งอุปกรณ์ + เส้นทาง แล้ว push ให้หน้าเว็บทันทีผ่าน WebSocket
 *  - กดปุ่ม SOS (alert_type อื่น เช่น SOS_BUTTON)
 *      -> สร้างเหตุ SOS, เก็บประวัติลงไฟล์, แจ้งหน้าเว็บ (+ Telegram ถ้าตั้งค่าไว้)
 *  - อุปกรณ์เงียบเกิน 5 วินาที -> แสดง OFFLINE ทันที
 *  - ESP32 หาเครื่องนี้เองผ่าน UDP (ไม่ต้องล็อค IP)
 *
 * WebSocket (/ws) ข้อความที่ส่งให้หน้าเว็บ:
 *   INIT_STATE   { devices[], alerts[] }
 *   POSITION     { device }                 ทุกครั้งที่อุปกรณ์ส่งพิกัด
 *   DEVICE_STATUS{ device_id, online }       เมื่อออนไลน์/ออฟไลน์
 *   NEW_ALERT    { alert }                  เมื่อมี SOS
 *   ALERT_UPDATED{ alert }                  เมื่อรับทราบ/ปิดเหตุ
 *   SYSTEM_RESET {}
 * ==============================================================================
 */
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const APIKEYS_FILE = path.join(DATA_DIR, 'apikeys.json');
const SESSION_MS = 12 * 3600 * 1000;   // เข้าสู่ระบบค้างไว้ได้ 12 ชม. (1 เวร)
const CAT_TH = { VIOLENCE: 'ความรุนแรง', PSYCH: 'จิตเวช', DISABILITY: 'ผู้พิการ', PATIENT: 'ผู้ป่วย/ผู้สูงอายุ', MEDICAL: 'ฉุกเฉินการแพทย์' };
const OFFLINE_AFTER_MS = 5000;     // ไม่ได้ข้อมูลเกิน 5 วิ = ออฟไลน์
const TRAIL_MAX_POINTS = 600;      // เก็บเส้นทางล่าสุด ~10 นาที (ส่งทุก 1 วิ)
const MIN_TRAIL_MOVE_M = 1.5;      // ขยับไม่ถึง 1.5 ม. ไม่ต้องเพิ่มจุดในเส้นทาง
const STATIONARY_RADIUS_M = 20;            // ขยับน้อยกว่านี้ถือว่าอยู่กับที่
const STATIONARY_AFTER_MS = 15 * 60 * 1000; // อยู่กับที่นานเกินนี้ (15 นาที) = เตือน
const SOS_LOG_FILE = path.join(__dirname, '..', 'data', 'sos_history.json');
const PATIENT_FILE = path.join(__dirname, '..', 'data', 'patients.json');
const VILLAGE_FILE = path.join(__dirname, '..', 'data', 'village.json');
// ข้อมูลครัวเรือนบ้านโนนกู่ (ใช้แสดงบนแผนที่ และสร้างเคสทดสอบที่บ้านจริง)
let village = [];
try {
  const parsed = JSON.parse(fs.readFileSync(VILLAGE_FILE, 'utf8'));
  village = Array.isArray(parsed.houses) ? parsed.houses : [];
} catch { village = []; }
const STATUSES = ['ACTIVE', 'ACKNOWLEDGED', 'DISPATCHED', 'RESOLVED'];
// หมวดเคส (ตามข้อเสนอแนะทีม รพ.ขอนแก่น/OSCC): ความรุนแรง, จิตเวช SMI-V, ผู้พิการ, ผู้ป่วย/ผู้สูงอายุ, ฉุกเฉินการแพทย์
const CATEGORIES = ['VIOLENCE', 'PSYCH', 'DISABILITY', 'PATIENT', 'MEDICAL'];
const DEFAULT_CATEGORY = 'PATIENT';
const CALLBACK_RESULTS = ['ANSWERED_SAFE', 'ANSWERED_HELP', 'NO_ANSWER'];
const RESOLUTIONS = ['HELPED', 'FALSE_ALARM', 'REFERRED', 'OTHER'];
const PROFILE_FIELDS = ['patient_name', 'age', 'blood_type', 'conditions', 'disability_type', 'phone', 'emergency_contact', 'emergency_phone', 'address',
  'category', 'consent', 'consent_date', 'consent_witness'];
const categoryOf = (deviceId) => (CATEGORIES.includes(patients[deviceId]?.category) ? patients[deviceId].category : DEFAULT_CATEGORY);

const app = express();
const server = http.createServer(app);
// ------------------------------------------------------------------------------
// บัญชีเจ้าหน้าที่ (เก็บรหัสผ่านแบบ scrypt + salt ไม่เก็บรหัสจริง)
// ------------------------------------------------------------------------------
let users = (() => {
  try { const u = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); return Array.isArray(u) ? u : []; } catch { return []; }
})();
function saveUsers() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(String(pw), salt, 64).toString('hex') };
}
function checkPassword(u, pw) {
  const h = crypto.scryptSync(String(pw), u.salt, 64);
  const stored = Buffer.from(u.hash, 'hex');
  return stored.length === h.length && crypto.timingSafeEqual(h, stored);
}
const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;
const cleanUsername = (s) => String(s || '').trim().toLowerCase();
const publicUser = (u) => ({ username: u.username, name: u.name, role: u.role, active: u.active !== false, created_at: u.created_at, last_login: u.last_login || null });
const isLocalReq = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
function validatePassword(pw) {
  return String(pw || '').length >= 8 ? null : 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร';
}

// ------------------------------------------------------------------------------
// API Key สำหรับอุปกรณ์ส่งข้อมูลเข้า (POST /api/alert)
//  - ผู้ดูแลสร้างคีย์ให้แต่ละกล่อง เก็บเฉพาะค่าแฮช ไม่เก็บคีย์จริง (เห็นเต็ม ๆ ครั้งเดียวตอนสร้าง)
//  - ถ้ามีคีย์ที่เปิดใช้งานอยู่อย่างน้อย 1 อัน อุปกรณ์ต้องแนบคีย์ (header x-api-key หรือ body.api_key) เสมอ
//  - ถ้ายังไม่มีคีย์เลย ระบบยังรับข้อมูลแบบเปิด (ให้ ESP32 เดิมใช้ได้ก่อนตั้งค่า)
// ------------------------------------------------------------------------------
let apiKeys = (() => {
  try { const a = JSON.parse(fs.readFileSync(APIKEYS_FILE, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; }
})();
function saveApiKeys() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(APIKEYS_FILE, JSON.stringify(apiKeys, null, 2));
}
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const publicKey = (k) => ({ id: k.id, label: k.label, prefix: k.prefix, device_id: k.device_id || null, active: k.active !== false, created_at: k.created_at, created_by: k.created_by, last_used: k.last_used || null });
function makeApiKey(label, deviceId, byName) {
  const raw = 'sos_' + crypto.randomBytes(24).toString('base64url');   // คีย์จริงที่อุปกรณ์ใช้
  const key = {
    id: crypto.randomBytes(6).toString('hex'),
    label: String(label || '').trim().slice(0, 60) || 'ไม่ระบุชื่อ',
    device_id: String(deviceId || '').trim().slice(0, 64) || null,
    prefix: raw.slice(0, 12), hash: sha256(raw),
    active: true, created_at: new Date().toISOString(), created_by: byName,
  };
  apiKeys.push(key);
  saveApiKeys();
  return { key, raw };
}
function verifyApiKey(raw) {
  if (!raw) return null;
  const h = sha256(raw);
  const k = apiKeys.find((x) => x.active !== false && x.hash === h);
  if (k) { k.last_used = new Date().toISOString(); saveApiKeys(); }
  return k || null;
}
const activeKeyCount = () => apiKeys.filter((k) => k.active !== false).length;

const sessions = new Map();   // token -> { username, exp }
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionFrom(cookieHeader) {
  const token = parseCookies(cookieHeader).sid;
  const s = token && sessions.get(token);
  if (!s) return null;
  const user = users.find((u) => u.username === s.username && u.active !== false);
  if (!user || s.exp < Date.now()) { sessions.delete(token); return null; }
  s.exp = Date.now() + SESSION_MS;
  return { token, user };
}
function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { username: user.username, exp: Date.now() + SESSION_MS });
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
  user.last_login = new Date().toISOString();
  saveUsers();
}
function endSessionsOf(username, exceptToken) {
  for (const [t, s] of sessions) if (s.username === username && t !== exceptToken) sessions.delete(t);
}
function requireAuth(req, res, next) {
  const s = sessionFrom(req.headers.cookie);
  if (!s) return res.status(401).json({ success: false, error: 'กรุณาเข้าสู่ระบบ' });
  req.user = s.user;
  req.sid = s.token;
  next();
}
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ success: false, error: 'เฉพาะผู้ดูแลระบบ' });
    next();
  });
}

// กันเดารหัสผ่าน: ผิด 5 ครั้ง ล็อก 1 นาที (ต่อเครื่อง + ชื่อผู้ใช้)
const loginFails = new Map();
function loginLocked(ip) {
  const f = loginFails.get(ip);
  return f && f.count >= 5 && Date.now() - f.at < 60000;
}
function noteLoginFail(ip) {
  const f = loginFails.get(ip);
  const fresh = !f || Date.now() - f.at > 60000;
  loginFails.set(ip, { count: fresh ? 1 : f.count + 1, at: Date.now() });
}

const wss = new WebSocket.Server({
  server, path: '/ws',
  verifyClient: (info) => !!sessionFrom(info.req.headers.cookie),
});

app.use(cors());
app.use(express.json({ limit: '32kb' }));
// หน้าหลักต้องเข้าสู่ระบบก่อน
app.get(['/', '/index.html'], (req, res) => {
  if (!sessionFrom(req.headers.cookie)) return res.redirect('/login.html');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// ------------------------------------------------------------------------------
// State
// ------------------------------------------------------------------------------
const devices = new Map();   // device_id -> device
let alerts = loadSosHistory();
let nextAlertId = alerts.reduce((m, a) => Math.max(m, a.id), 0) + 1;

function loadSosHistory() {
  try {
    const list = JSON.parse(fs.readFileSync(SOS_LOG_FILE, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// ข้อมูลผู้ป่วยที่ผูกกับอุปกรณ์ (device_id -> profile)
let patients = (() => {
  try { return JSON.parse(fs.readFileSync(PATIENT_FILE, 'utf8')) || {}; } catch { return {}; }
})();
function savePatients() {
  fs.promises.mkdir(path.dirname(PATIENT_FILE), { recursive: true })
    .then(() => fs.promises.writeFile(PATIENT_FILE, JSON.stringify(patients, null, 2)))
    .catch((err) => console.error('[PATIENT] save failed:', err.message));
}

let saveTimer = null;
function saveSosHistory() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.promises.mkdir(path.dirname(SOS_LOG_FILE), { recursive: true })
      .then(() => fs.promises.writeFile(SOS_LOG_FILE, JSON.stringify(alerts.slice(0, 500), null, 2)))
      .catch((err) => console.error('[SOS LOG] save failed:', err.message));
  }, 300);
}

function broadcast(msg) {
  const payload = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}

function num(v, fallback = 0) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// อุปกรณ์ที่ส่งให้หน้าเว็บ (ไม่รวม trail ทั้งหมด ยกเว้นตอน INIT)
function publicDevice(d, withTrail = false) {
  const { trail, dwellAnchor, dwellSince, ...rest } = d;
  return withTrail ? { ...rest, trail } : rest;
}

// ------------------------------------------------------------------------------
// อัปเดตตำแหน่งอุปกรณ์ (ทุกข้อความจาก ESP32)
// ------------------------------------------------------------------------------
function updateDevice(body, ip) {
  const id = String(body.device_id || 'ESP32-UNKNOWN').slice(0, 64);
  const now = Date.now();
  let d = devices.get(id);
  const isNew = !d;
  if (!d) {
    d = { device_id: id, trail: [], first_seen: new Date(now).toISOString(), packets: 0, test: id.startsWith('TEST-') };
    devices.set(id, d);
  }
  const wasOnline = d.online === true;
  const lat = num(body.latitude), lng = num(body.longitude);
  const prevAt = d.last_seen_ms || 0;

  Object.assign(d, {
    latitude: lat,
    longitude: lng,
    altitude: num(body.altitude),
    speed_kmh: num(body.speed_kmh),
    satellites: Math.trunc(num(body.satellites)),
    sats_in_view: Math.trunc(num(body.sats_in_view)),
    snr: Math.trunc(num(body.snr)),
    hdop: num(body.hdop),
    gps_fix: body.gps_fix === true || body.gps_fix === 'true' || body.gps_fix === 1,
    battery_level: num(body.battery_level, 100),
    rssi: body.rssi !== undefined ? Math.trunc(num(body.rssi)) : null,
    ip,
    online: true,
    last_seen: new Date(now).toISOString(),
    last_seen_ms: now,
    interval_ms: prevAt ? now - prevAt : null,
    packets: d.packets + 1,
  });

  const last = d.trail[d.trail.length - 1];
  if (!last || distanceM(last[0], last[1], lat, lng) >= MIN_TRAIL_MOVE_M) {
    d.trail.push([lat, lng, now]);
    if (d.trail.length > TRAIL_MAX_POINTS) d.trail.shift();
  }

  // ตรวจ "อยู่กับที่นานเกินไป"
  if (!d.dwellAnchor || distanceM(d.dwellAnchor[0], d.dwellAnchor[1], lat, lng) > STATIONARY_RADIUS_M) {
    d.dwellAnchor = [lat, lng];
    d.dwellSince = now;
  }
  d.stationary = (now - d.dwellSince) >= STATIONARY_AFTER_MS;
  d.stationary_since = d.stationary ? d.dwellSince : null;

  if (isNew) console.log(`[DEVICE] 🆕 ${id} เชื่อมต่อจาก ${ip}`);
  else if (!wasOnline) console.log(`[DEVICE] ✅ ${id} กลับมาออนไลน์`);
  if (!wasOnline) broadcast({ type: 'DEVICE_STATUS', device_id: id, online: true });

  broadcast({ type: 'POSITION', device: publicDevice(d), point: [lat, lng, now] });
  return d;
}

// ตรวจออฟไลน์ทุก 1 วินาที
setInterval(() => {
  const now = Date.now();
  for (const d of devices.values()) {
    if (d.online && now - d.last_seen_ms > OFFLINE_AFTER_MS) {
      d.online = false;
      d.stationary = false; d.stationary_since = null; d.dwellAnchor = null;
      console.log(`[DEVICE] ⚠️ ${d.device_id} ออฟไลน์ (ไม่ได้ข้อมูล ${Math.round((now - d.last_seen_ms) / 1000)} วิ)`);
      broadcast({ type: 'DEVICE_STATUS', device_id: d.device_id, online: false });
    }
  }
}, 1000);

// ------------------------------------------------------------------------------
// Telegram (ถ้าตั้ง TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)
// ------------------------------------------------------------------------------
async function sendTelegramAlert(alert) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;
  const text =
    `🚨 SOS จาก ${alert.device_id}\n` +
    `⏰ ${new Date(alert.received_at).toLocaleString('th-TH')}\n` +
    `📡 ${alert.gps_fix ? 'GPS จริง' : 'ตำแหน่งจำลอง/ยังไม่ fix'} | ดาวเทียม ${alert.satellites}\n` +
    `📍 ${alert.latitude.toFixed(6)}, ${alert.longitude.toFixed(6)}\n` +
    `🗺️ ${alert.google_maps_url}`;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    const j = await r.json();
    if (!j.ok) console.error('[Telegram] ส่งไม่สำเร็จ:', j.description);
  } catch (err) {
    console.error('[Telegram] error:', err.message);
  }
}

// ------------------------------------------------------------------------------
// REST API
// ------------------------------------------------------------------------------
app.get('/api/alert', (req, res) => res.redirect('/'));

// ESP32 ส่งพิกัด / SOS มาที่นี่
app.post('/api/alert', (req, res) => {
  const body = req.body || {};
  // ตรวจ API key ของอุปกรณ์ (ถ้าตั้งค่าคีย์ไว้แล้ว)
  if (activeKeyCount() > 0) {
    const raw = req.get('x-api-key') || req.get('authorization')?.replace(/^Bearer\s+/i, '') || body.api_key;
    const k = verifyApiKey(raw);
    if (!k) return res.status(401).json({ success: false, error: 'API key ไม่ถูกต้องหรือถูกยกเลิก' });
    if (k.device_id && body.device_id && k.device_id !== String(body.device_id)) {
      return res.status(403).json({ success: false, error: `API key นี้ใช้ได้กับอุปกรณ์ ${k.device_id} เท่านั้น` });
    }
  }
  const lat = parseFloat(body.latitude), lng = parseFloat(body.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ success: false, error: 'latitude/longitude ไม่ถูกต้อง' });
  }
  const ip = (req.ip || '').replace('::ffff:', '');
  const alertType = String(body.alert_type || 'SOS_BUTTON');
  const d = updateDevice(body, ip);

  if (alertType === 'LIVE_TRACKING') {
    return res.status(201).json({ success: true, type: 'LIVE_TRACKING', packets: d.packets });
  }

  const alert = createAlert(d, alertType, body.category, body.notes, d.test);
  return res.status(201).json({ success: true, alert_id: alert.id, timestamp: alert.received_at });
});

// สร้างเหตุ SOS (ใช้ทั้งจากอุปกรณ์จริงและโหมดทดสอบ)
function createAlert(d, alertType, category, notes, test = false) {
  const now = new Date().toISOString();
  const lat = d.latitude, lng = d.longitude;
  const alert = {
    id: nextAlertId++,
    device_id: d.device_id,
    alert_type: alertType,
    test: test === true,
    category: CATEGORIES.includes(category) ? category : categoryOf(d.device_id),
    received_at: now,
    latitude: lat,
    longitude: lng,
    altitude: d.altitude,
    speed_kmh: d.speed_kmh,
    satellites: d.satellites,
    hdop: d.hdop,
    gps_fix: d.gps_fix,
    battery_level: d.battery_level,
    google_maps_url: `https://www.google.com/maps?q=${lat},${lng}`,
    status: 'ACTIVE',
    notes: String(notes || '').slice(0, 200),
  };
  alerts.unshift(alert);
  if (alerts.length > 500) alerts.length = 500;
  saveSosHistory();
  console.log(`[SOS #${alert.id}] 🚨 ${alert.test ? '(ทดสอบ) ' : ''}${alert.device_id} @ ${lat.toFixed(5)}, ${lng.toFixed(5)} (${alert.gps_fix ? 'GPS' : 'SIM'})`);
  broadcast({ type: 'NEW_ALERT', alert });
  if (!alert.test) sendTelegramAlert(alert).catch(() => {});
  return alert;
}

// ------------------------------------------------------------------------------
// เข้าสู่ระบบ / บัญชีเจ้าหน้าที่
// ------------------------------------------------------------------------------
app.get('/api/auth/status', (req, res) => {
  const s = sessionFrom(req.headers.cookie);
  res.json({ success: true, setup_needed: users.length === 0, setup_allowed: isLocalReq(req), user: s ? publicUser(s.user) : null });
});

// สร้างบัญชีผู้ดูแลคนแรก (ทำได้ครั้งเดียว และต้องทำจากเครื่องเซิร์ฟเวอร์เท่านั้น)
app.post('/api/auth/setup', (req, res) => {
  if (users.length) return res.status(409).json({ success: false, error: 'ตั้งค่าบัญชีผู้ดูแลไปแล้ว' });
  if (!isLocalReq(req)) return res.status(403).json({ success: false, error: 'ต้องตั้งค่าจากเครื่องที่รันเซิร์ฟเวอร์ (localhost) เท่านั้น' });
  const { name, password } = req.body || {};
  const username = cleanUsername(req.body?.username);
  if (!String(name || '').trim()) return res.status(400).json({ success: false, error: 'กรุณาใส่ชื่อ' });
  if (!USERNAME_RE.test(username)) return res.status(400).json({ success: false, error: 'ชื่อผู้ใช้ใช้ a-z 0-9 . _ - ยาว 3–32 ตัว' });
  const pwErr = validatePassword(password);
  if (pwErr) return res.status(400).json({ success: false, error: pwErr });
  const user = { username, name: String(name).trim().slice(0, 60), role: 'admin', active: true, created_at: new Date().toISOString(), ...hashPassword(password) };
  users.push(user);
  saveUsers();
  startSession(res, user);
  console.log(`[AUTH] 👑 สร้างผู้ดูแลระบบ ${username}`);
  res.json({ success: true, user: publicUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const username = cleanUsername(req.body?.username);
  const ip = `${req.socket.remoteAddress}|${username}`;   // ล็อกเฉพาะชื่อผู้ใช้นั้นจากเครื่องนั้น
  if (loginLocked(ip)) return res.status(429).json({ success: false, error: 'ใส่รหัสผิดหลายครั้ง กรุณารอ 1 นาที' });
  const user = users.find((u) => u.username === username);
  if (!user || !checkPassword(user, req.body?.password || '')) {
    noteLoginFail(ip);
    return res.status(401).json({ success: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
  }
  if (user.active === false) return res.status(403).json({ success: false, error: 'บัญชีนี้ถูกปิดการใช้งาน ติดต่อผู้ดูแลระบบ' });
  loginFails.delete(ip);
  startSession(res, user);
  console.log(`[AUTH] ✅ ${username} เข้าสู่ระบบ`);
  res.json({ success: true, user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ success: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => res.json({ success: true, user: publicUser(req.user) }));

app.post('/api/auth/password', requireAuth, (req, res) => {
  const { old_password, new_password } = req.body || {};
  if (!checkPassword(req.user, old_password || '')) return res.status(400).json({ success: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' });
  const pwErr = validatePassword(new_password);
  if (pwErr) return res.status(400).json({ success: false, error: pwErr });
  Object.assign(req.user, hashPassword(new_password));
  saveUsers();
  endSessionsOf(req.user.username, req.sid);   // ออกจากระบบเครื่องอื่นทั้งหมด
  res.json({ success: true });
});

// จัดการบัญชี (ผู้ดูแลระบบ)
app.get('/api/users', requireAdmin, (req, res) => res.json({ success: true, users: users.map(publicUser) }));

app.post('/api/users', requireAdmin, (req, res) => {
  const { name, password, role } = req.body || {};
  const username = cleanUsername(req.body?.username);
  if (!String(name || '').trim()) return res.status(400).json({ success: false, error: 'กรุณาใส่ชื่อ-นามสกุล' });
  if (!USERNAME_RE.test(username)) return res.status(400).json({ success: false, error: 'ชื่อผู้ใช้ใช้ a-z 0-9 . _ - ยาว 3–32 ตัว' });
  if (users.some((u) => u.username === username)) return res.status(409).json({ success: false, error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' });
  const pwErr = validatePassword(password);
  if (pwErr) return res.status(400).json({ success: false, error: pwErr });
  const user = { username, name: String(name).trim().slice(0, 60), role: role === 'admin' ? 'admin' : 'staff', active: true, created_at: new Date().toISOString(), ...hashPassword(password) };
  users.push(user);
  saveUsers();
  console.log(`[AUTH] ➕ ${req.user.username} เพิ่มบัญชี ${username} (${user.role})`);
  res.json({ success: true, user: publicUser(user) });
});

app.patch('/api/users/:username', requireAdmin, (req, res) => {
  const user = users.find((u) => u.username === cleanUsername(req.params.username));
  if (!user) return res.status(404).json({ success: false, error: 'ไม่พบบัญชีนี้' });
  const body = req.body || {};
  const self = user.username === req.user.username;
  const otherAdmins = users.filter((u) => u.role === 'admin' && u.active !== false && u.username !== user.username).length;
  if ((body.active === false || body.role === 'staff') && user.role === 'admin' && (self || !otherAdmins)) {
    return res.status(400).json({ success: false, error: self ? 'ปิดหรือลดสิทธิ์บัญชีของตัวเองไม่ได้' : 'ต้องมีผู้ดูแลระบบอย่างน้อย 1 คน' });
  }
  if (typeof body.name === 'string' && body.name.trim()) user.name = body.name.trim().slice(0, 60);
  if (body.role === 'admin' || body.role === 'staff') user.role = body.role;
  if (typeof body.active === 'boolean') user.active = body.active;
  if (body.password !== undefined) {
    const pwErr = validatePassword(body.password);
    if (pwErr) return res.status(400).json({ success: false, error: pwErr });
    Object.assign(user, hashPassword(body.password));
  }
  if (user.active === false || body.password !== undefined) endSessionsOf(user.username, self ? req.sid : null);
  saveUsers();
  res.json({ success: true, user: publicUser(user) });
});

// จัดการ API key ของอุปกรณ์ (ผู้ดูแลระบบ)
app.get('/api/keys', requireAdmin, (req, res) => res.json({ success: true, keys: apiKeys.map(publicKey), enforced: activeKeyCount() > 0 }));

app.post('/api/keys', requireAdmin, (req, res) => {
  if (apiKeys.length >= 100) return res.status(400).json({ success: false, error: 'มีคีย์มากเกินไป' });
  const { key, raw } = makeApiKey(req.body?.label, req.body?.device_id, req.user.name);
  console.log(`[APIKEY] ➕ ${req.user.username} สร้างคีย์ ${key.prefix}… (${key.label})`);
  res.json({ success: true, key: publicKey(key), api_key: raw });   // ส่งคีย์เต็มกลับครั้งเดียว
});

app.patch('/api/keys/:id', requireAdmin, (req, res) => {
  const k = apiKeys.find((x) => x.id === req.params.id);
  if (!k) return res.status(404).json({ success: false, error: 'ไม่พบคีย์นี้' });
  if (typeof req.body?.active === 'boolean') k.active = req.body.active;
  if (typeof req.body?.label === 'string' && req.body.label.trim()) k.label = req.body.label.trim().slice(0, 60);
  saveApiKeys();
  res.json({ success: true, key: publicKey(k) });
});

app.delete('/api/keys/:id', requireAdmin, (req, res) => {
  const before = apiKeys.length;
  apiKeys = apiKeys.filter((x) => x.id !== req.params.id);
  if (apiKeys.length === before) return res.status(404).json({ success: false, error: 'ไม่พบคีย์นี้' });
  saveApiKeys();
  res.json({ success: true });
});

// ทุก API ด้านล่างนี้ต้องเข้าสู่ระบบ (ยกเว้น POST /api/alert ของอุปกรณ์ ที่อยู่ด้านบน)
app.use(['/api/patients', '/api/devices', '/api/alerts', '/api/reset', '/api/test', '/api/village'], requireAuth);
app.get('/api/village', (req, res) => res.json(village));

// ข้อมูลผู้ป่วย
app.get('/api/patients', (req, res) => res.json({ success: true, patients }));
app.put('/api/patients/:deviceId', (req, res) => {
  const id = String(req.params.deviceId).slice(0, 64);
  const profile = {};
  for (const k of PROFILE_FIELDS) {
    if (req.body?.[k] !== undefined) profile[k] = String(req.body[k]).trim().slice(0, 200);
  }
  const merged = { ...(patients[id] || {}), ...profile };
  // ต้องมีความยินยอม (consent) ของผู้รับอุปกรณ์ก่อนผูกชื่อกับอุปกรณ์
  if (!patients[id]?.consent_witness && !merged.consent_witness) merged.consent_witness = req.user.name;
  if (merged.consent !== 'yes') {
    return res.status(400).json({ success: false, error: 'ต้องได้รับความยินยอมจากผู้รับอุปกรณ์ก่อนบันทึกข้อมูล' });
  }
  if (!CATEGORIES.includes(merged.category)) merged.category = DEFAULT_CATEGORY;
  if (!merged.consent_date) merged.consent_date = new Date().toISOString().slice(0, 10);
  patients[id] = { ...merged, updated_at: new Date().toISOString() };
  savePatients();
  broadcast({ type: 'PATIENT_UPDATED', device_id: id, patient: patients[id] });
  res.json({ success: true, patient: patients[id] });
});

app.get('/api/devices', (req, res) => {
  res.json({ success: true, devices: [...devices.values()].map((d) => publicDevice(d, true)) });
});

app.get('/api/alerts', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  res.json({ success: true, total: alerts.length, alerts: alerts.slice(0, limit) });
});

app.get('/api/alerts/latest', (req, res) => {
  if (!alerts.length) return res.status(404).json({ success: false, message: 'ยังไม่มี SOS' });
  res.json({ success: true, alert: alerts[0] });
});

// เปลี่ยนสถานะเหตุ: ACKNOWLEDGED (รับเรื่อง) / DISPATCHED (ส่งทีมแล้ว) / RESOLVED (ปิดเหตุ)
app.post('/api/alerts/:id/resolve', (req, res) => {
  const a = alerts.find((x) => x.id === parseInt(req.params.id, 10));
  if (!a) return res.status(404).json({ success: false, error: 'ไม่พบเหตุนี้' });
  const body = req.body || {};
  const status = STATUSES.includes(body.status) ? body.status : 'RESOLVED';
  const staff = req.user.name;   // ชื่อจากบัญชีที่เข้าสู่ระบบ (ปลอมไม่ได้)
  const now = new Date().toISOString();
  a.history = a.history || [];
  if (a.status !== status) {
    a.status = status;
    a[`${status.toLowerCase()}_at`] = now;
    a.history.push({ status, at: now, staff: staff || null });
    if (staff) a.staff = staff;
  }
  if (typeof body.note === 'string') a.staff_note = body.note.slice(0, 500);
  if (status === 'RESOLVED' && RESOLUTIONS.includes(body.resolution)) a.resolution = body.resolution;
  if (CATEGORIES.includes(body.category)) a.category = body.category;   // เจ้าหน้าที่เปลี่ยนหมวดเคสได้
  saveSosHistory();
  broadcast({ type: 'ALERT_UPDATED', alert: a });
  res.json({ success: true, alert: a });
});

// บันทึกการโทรกลับเพื่อยืนยันเหตุ (กันกดผิด): ANSWERED_SAFE / ANSWERED_HELP / NO_ANSWER
app.post('/api/alerts/:id/callback', (req, res) => {
  const a = alerts.find((x) => x.id === parseInt(req.params.id, 10));
  if (!a) return res.status(404).json({ success: false, error: 'ไม่พบเหตุนี้' });
  const body = req.body || {};
  if (!CALLBACK_RESULTS.includes(body.result)) return res.status(400).json({ success: false, error: 'ผลการโทรไม่ถูกต้อง' });
  a.callbacks = a.callbacks || [];
  if (a.callbacks.length >= 10) return res.status(400).json({ success: false, error: 'บันทึกการโทรครบแล้ว' });
  a.callbacks.push({
    result: body.result,
    at: new Date().toISOString(),
    staff: req.user.name,
  });
  saveSosHistory();
  broadcast({ type: 'ALERT_UPDATED', alert: a });
  res.json({ success: true, alert: a });
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ONLINE',
    uptime_seconds: Math.floor(process.uptime()),
    devices_online: [...devices.values()].filter((d) => d.online).length,
    active_alerts: alerts.filter((a) => a.status === 'ACTIVE').length,
    total_alerts: alerts.length,
    connected_clients: wss.clients.size,
    timestamp: new Date().toISOString(),
  });
});

// ล้างประวัติ SOS + เส้นทาง (ผู้ดูแลระบบเท่านั้น)
app.post('/api/reset', requireAdmin, (req, res) => {
  alerts = [];
  nextAlertId = 1;
  for (const d of devices.values()) d.trail = d.trail.slice(-1);
  saveSosHistory();
  broadcast({ type: 'SYSTEM_RESET' });
  res.json({ success: true });
});

// ------------------------------------------------------------------------------
// โหมดทดสอบ: อุปกรณ์จำลอง (TEST-xx) เดินไปมารอบจุดศูนย์กลาง ส่งพิกัดทุก 1 วิ
// ------------------------------------------------------------------------------
const SIM_CENTER = [16.4282615, 102.8635969];
const SIM_INFO = {
  VIOLENCE: ['ผู้ก่อเหตุอยู่บ้านเดียวกัน โทรแล้วพูดสั้น ๆ', 'ถูกคู่ครองทำร้ายซ้ำ ๆ หวาดกลัว', 'มีประวัติความรุนแรงในครอบครัว'],
  PSYCH: ['ผู้ป่วยจิตเวช SMI-V ขาดยา 2 สัปดาห์', 'เคยพยายามทำร้ายตัวเอง', 'หูแว่ว ประสาทหลอน เริ่มก้าวร้าว'],
  DISABILITY: ['ใช้รถเข็น อยู่บ้านคนเดียวช่วงกลางวัน', 'พิการทางการได้ยิน สื่อสารทางข้อความ', 'ตาบอด ต้องการคนนำทาง'],
  PATIENT: ['เบาหวาน ความดันโลหิตสูง', 'ผู้สูงอายุ 80 ปี อยู่ลำพัง', 'โรคหัวใจ มียาประจำตัว'],
  MEDICAL: ['เคยเป็นหลอดเลือดสมอง (Stroke)', 'เจ็บหน้าอกเฉียบพลัน', 'หกล้ม ศีรษะกระแทก'],
};
// ชุดข้อมูลสุ่ม (ชื่อ ที่อยู่ กรุ๊ปเลือด) สำหรับโหมดทดสอบ
const RND = {
  prefix: ['นาย', 'นาง', 'นางสาว'],
  first: ['สมชาย', 'สมหญิง', 'สมใจ', 'วิไล', 'ประเสริฐ', 'มานี', 'ปิติ', 'ชูใจ', 'บุญมา', 'สายทอง', 'อรุณ', 'กนก', 'ดวงจันทร์', 'ธนา', 'พิมพ์', 'วีระ'],
  last: ['ใจดี', 'รักษ์ไทย', 'มั่นคง', 'ศรีสุข', 'ทองดี', 'แก้วมณี', 'พูนทรัพย์', 'สุขสันต์', 'บุญเรือง', 'วงศ์ใหญ่'],
  blood: ['A', 'B', 'AB', 'O', ''],
  place: ['หน้าตลาดสด', 'ใกล้วัดกลางเมือง', 'ซอยข้างโรงเรียน', 'ริมบึงแก่นนคร', 'หมู่บ้านมิตรภาพ', 'ปากซอย 12', 'ใกล้ รพ.สต.', 'ตรงข้ามปั๊มน้ำมัน'],
};
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const randPhone = () => '08' + Math.floor(Math.random() * 9) + '-' + String(Math.floor(Math.random() * 9000000) + 1000000).replace(/(\d{3})(\d{4})/, '$1-$2');
function randomProfile(cat) {
  return {
    patient_name: `${pick(RND.prefix)}${pick(RND.first)} ${pick(RND.last)} (ทดสอบ)`,
    age: String(18 + Math.floor(Math.random() * 70)),
    blood_type: pick(RND.blood),
    phone: randPhone(),
    address: `${pick(RND.place)} (ข้อมูลสุ่มทดสอบ)`,
    emergency_contact: `${pick(RND.first)} (${pick(['ญาติ', 'ลูก', 'เพื่อนบ้าน', 'คู่สมรส'])})`,
    emergency_phone: randPhone(),
    conditions: pick(SIM_INFO[cat]),
  };
}
const sims = new Map();   // device_id -> { lat, lng, heading, paused }
function simTick() {
  for (const [id, s] of sims) {
    if (s.paused) continue;
    const home = s.home || SIM_CENTER;   // วนรอบบ้านของตัวเอง
    const away = distanceM(s.lat, s.lng, home[0], home[1]);
    if (away > 250) s.heading = Math.atan2(home[1] - s.lng, home[0] - s.lat);
    else s.heading += (Math.random() - 0.5) * 0.5;
    s.lat += Math.cos(s.heading) * 0.000012;
    s.lng += Math.sin(s.heading) * 0.000012;
    updateDevice({ device_id: id, latitude: s.lat, longitude: s.lng, speed_kmh: 4.6, satellites: 9, sats_in_view: 12, snr: 34, hdop: 0.9, gps_fix: true, rssi: -58, battery_level: 90 }, 'จำลอง');
  }
}
setInterval(simTick, 1000);

// ครัวเรือน -> หมวดเคส SOS (null = สุ่มหมวดเอง)
const HOUSE_TO_SOS = { disabled: 'DISABILITY', bedbound: 'PATIENT', homebound: 'PATIENT', chronic: 'PATIENT', general: null, osm: null, community: null };
function pickVillageHouse(sosCat) {
  if (!village.length) return null;
  if (sosCat) {
    const match = village.filter((h) => HOUSE_TO_SOS[h.category] === sosCat);
    if (match.length) return pick(match);
  }
  return pick(village);
}

const DISABILITY_TYPES_TH = ['การเห็น', 'การได้ยิน/สื่อความหมาย', 'การเคลื่อนไหว/ร่างกาย', 'จิตใจ/พฤติกรรม', 'สติปัญญา', 'การเรียนรู้', 'ออทิสติก'];
function createSimDevice(category, random = false, fromVillage = true) {
  let n = 1;
  while (devices.has(`TEST-${String(n).padStart(2, '0')}`) || patients[`TEST-${String(n).padStart(2, '0')}`]) n++;
  const id = `TEST-${String(n).padStart(2, '0')}`;
  let cat = CATEGORIES.includes(category) ? category : (random ? pick(CATEGORIES) : DEFAULT_CATEGORY);
  const house = fromVillage && village.length ? pickVillageHouse(CATEGORIES.includes(category) ? category : null) : null;
  let base;
  if (house) {
    // วางเคสที่บ้านจริงในหมู่บ้าน + โปรไฟล์จากข้อมูลครัวเรือน
    if (!CATEGORIES.includes(category)) cat = HOUSE_TO_SOS[house.category] || pick(CATEGORIES);
    const jit = () => (Math.random() - 0.5) * 0.0004;
    sims.set(id, { lat: house.lat + jit(), lng: house.lng + jit(), heading: Math.random() * 6.28, paused: false, home: [house.lat, house.lng] });
    // ใช้อาการจากบ้านเฉพาะเมื่อหมวดครัวเรือนตรงกับหมวดเคส ไม่งั้นใช้อาการตามหมวดเคสให้สอดคล้อง
    const coherent = HOUSE_TO_SOS[house.category] === cat;
    base = {
      patient_name: `${String(house.head_name || '').replace('(ข้อมูลจำลอง)', '').trim()} (ทดสอบ)`,
      age: String(house.age || ''),
      phone: house.phone || '',
      address: `บ้านเลขที่ ${house.house_no} บ้านโนนกู่ ม.5 ต.สาวะถี (ข้อมูลจำลอง)`,
      conditions: coherent && house.conditions ? house.conditions : pick(SIM_INFO[cat]),
      blood_type: '',
      emergency_contact: `${pick(RND.first)} (${pick(['ญาติ', 'ลูก', 'เพื่อนบ้าน', 'คู่สมรส'])})`,
      emergency_phone: randPhone(),
    };
  } else {
    // ตำแหน่งสุ่ม: โหมดสุ่มกระจายรอบจุดศูนย์กลาง (~200–700 ม. ให้ยังอยู่ในกรอบแผนที่) ปกติวนใกล้จุดกลาง
    const ang = Math.random() * Math.PI * 2;
    const r = random ? 0.002 + Math.random() * 0.005 : 0.0008;
    sims.set(id, { lat: SIM_CENTER[0] + Math.cos(ang) * r, lng: SIM_CENTER[1] + Math.sin(ang) * r, heading: Math.random() * 6.28, paused: false });
    base = random
      ? randomProfile(cat)
      : { patient_name: `ผู้ทดสอบ ${n} (${CAT_TH[cat]})`, age: String(30 + n * 7), phone: '', conditions: pick(SIM_INFO[cat]) };
  }
  if (cat === 'DISABILITY') base.disability_type = (house && house.disability_type) || pick(DISABILITY_TYPES_TH);
  patients[id] = {
    ...base, category: cat, consent: 'yes', consent_date: new Date().toISOString().slice(0, 10), consent_witness: 'โหมดทดสอบ',
    test: 'yes', updated_at: new Date().toISOString(),
  };
  broadcast({ type: 'PATIENT_UPDATED', device_id: id, patient: patients[id] });
  simTick();
  return id;
}

app.post('/api/test/device', (req, res) => {
  if (sims.size >= 8) return res.status(400).json({ success: false, error: 'อุปกรณ์จำลองได้สูงสุด 8 เครื่อง' });
  res.json({ success: true, device_id: createSimDevice(req.body?.category, req.body?.random === true) });
});

app.post('/api/test/sos', (req, res) => {
  let id = String(req.body?.device_id || '');
  if (!devices.has(id)) id = createSimDevice(req.body?.category, req.body?.random === true);
  const alert = createAlert(devices.get(id), 'SOS_TEST', req.body?.category, `ทดสอบโดย ${req.user.name}`, true);
  res.json({ success: true, alert_id: alert.id, device_id: id, category: alert.category });
});

// สุ่มทุกอย่าง: สร้างผู้ทดสอบใหม่ หมวด/ข้อมูล/ตำแหน่งสุ่มทั้งหมด แล้วแจ้งเหตุทันที
app.post('/api/test/random', (req, res) => {
  if (sims.size >= 8) return res.status(400).json({ success: false, error: 'อุปกรณ์จำลองได้สูงสุด 8 เครื่อง — ลบข้อมูลทดสอบก่อน' });
  const id = createSimDevice(null, true);
  const alert = createAlert(devices.get(id), 'SOS_TEST', patients[id].category, `สุ่มทดสอบโดย ${req.user.name}`, true);
  res.json({ success: true, alert_id: alert.id, device_id: id, category: alert.category, patient: patients[id] });
});

// จำลองอุปกรณ์หลุด / กลับมาออนไลน์
app.post('/api/test/signal', (req, res) => {
  const s = sims.get(String(req.body?.device_id || ''));
  if (!s) return res.status(404).json({ success: false, error: 'ไม่พบอุปกรณ์จำลองนี้' });
  s.paused = req.body?.online === false;
  res.json({ success: true });
});

// ลบข้อมูลทดสอบทั้งหมด (อุปกรณ์จำลอง + เหตุทดสอบ)
app.post('/api/test/clear', (req, res) => {
  sims.clear();
  let removed = 0;
  for (const id of [...devices.keys()]) if (id.startsWith('TEST-')) devices.delete(id);
  for (const id of Object.keys(patients)) if (patients[id].test === 'yes') delete patients[id];
  const before = alerts.length;
  alerts = alerts.filter((a) => !a.test && a.alert_type !== 'SOS_TEST');
  removed = before - alerts.length;
  savePatients();
  saveSosHistory();
  for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(initState()));
  res.json({ success: true, removed_alerts: removed });
});

// ------------------------------------------------------------------------------
// WebSocket
// ------------------------------------------------------------------------------
function initState() {
  return {
    type: 'INIT_STATE',
    server_time: Date.now(),
    devices: [...devices.values()].map((d) => publicDevice(d, true)),
    alerts: alerts.slice(0, 100),
    patients,
    total: alerts.length,
  };
}
wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.cookie = req.headers.cookie;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.send(JSON.stringify(initState()));
});

// ตัดการเชื่อมต่อที่ค้าง (เช่น มือถือปิดจอ) หรือที่ออกจากระบบแล้ว ทุก 15 วิ
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive || !sessionFrom(ws.cookie)) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

// ------------------------------------------------------------------------------
// Auto-discovery (UDP): ESP32 หาเครื่องนี้เอง
//  - ประกาศ "GPSSOS|<port>" ไป UDP 4211 ทุก 1 วิ ทุกวง LAN
//  - ตอบ "GPSSOS|<port>" เมื่อได้รับ "GPSSOS?" ที่ UDP 4210
// ------------------------------------------------------------------------------
const DISCOVERY_PORT_SERVER = 4210;
const DISCOVERY_PORT_DEVICE = 4211;

function lanInterfaces() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.push({ name, address: a.address, broadcast: ip.map((o, i) => o | (~mask[i] & 255)).join('.') });
    }
  }
  return out;
}

function startDiscovery() {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const beacon = Buffer.from(`GPSSOS|${PORT}`);
  sock.on('message', (msg, rinfo) => {
    if (msg.toString().startsWith('GPSSOS?')) sock.send(beacon, rinfo.port, rinfo.address);
  });
  sock.on('error', (err) => console.error('[Discovery] UDP error:', err.message));
  sock.bind(DISCOVERY_PORT_SERVER, () => {
    sock.setBroadcast(true);
    setInterval(() => {
      for (const ifc of lanInterfaces()) sock.send(beacon, DISCOVERY_PORT_DEVICE, ifc.broadcast, () => {});
    }, 1000);
  });
}

// รีเซ็ตรหัสผ่านจากเครื่องเซิร์ฟเวอร์ (กรณีลืมรหัสผู้ดูแล):  node server.js reset-password <ชื่อผู้ใช้> <รหัสใหม่>
if (require.main === module && process.argv[2] === 'reset-password') {
  const u = users.find((x) => x.username === cleanUsername(process.argv[3]));
  const err = validatePassword(process.argv[4]);
  if (!u) { console.error('ไม่พบชื่อผู้ใช้นี้'); process.exit(1); }
  if (err) { console.error(err); process.exit(1); }
  Object.assign(u, hashPassword(process.argv[4]), { active: true });
  saveUsers();
  console.log(`เปลี่ยนรหัสผ่านของ ${u.username} แล้ว`);
  process.exit(0);
// สร้าง/แก้บัญชีผู้ดูแลจากเครื่องเซิร์ฟเวอร์:  node server.js add-admin <ชื่อผู้ใช้> <รหัสผ่าน> [ชื่อ-นามสกุล]
} else if (require.main === module && process.argv[2] === 'add-admin') {
  const username = cleanUsername(process.argv[3]);
  const err = validatePassword(process.argv[4]);
  if (!USERNAME_RE.test(username)) { console.error('ชื่อผู้ใช้ใช้ a-z 0-9 . _ - ยาว 3–32 ตัว'); process.exit(1); }
  if (err) { console.error(err); process.exit(1); }
  const name = String(process.argv[5] || username).slice(0, 60);
  const existing = users.find((u) => u.username === username);
  if (existing) {
    Object.assign(existing, hashPassword(process.argv[4]), { role: 'admin', active: true, name });
    console.log(`อัปเดตบัญชีผู้ดูแล ${username} (ตั้งรหัสใหม่) แล้ว`);
  } else {
    users.push({ username, name, role: 'admin', active: true, created_at: new Date().toISOString(), ...hashPassword(process.argv[4]) });
    console.log(`สร้างบัญชีผู้ดูแล ${username} แล้ว`);
  }
  saveUsers();
  process.exit(0);
} else if (require.main === module) {
  server.listen(PORT, () => {
    startDiscovery();
    console.log('====================================================');
    console.log('🚨 GPS SOS Realtime Server v3');
    console.log(`📡 Dashboard: http://localhost:${PORT}`);
    for (const ifc of lanInterfaces()) console.log(`🌐 ${ifc.name}: http://${ifc.address}:${PORT}`);
    console.log(`🔎 ESP32 จะหาเครื่องนี้เองผ่าน UDP ${DISCOVERY_PORT_SERVER}/${DISCOVERY_PORT_DEVICE}`);
    console.log(`💾 ประวัติ SOS: ${SOS_LOG_FILE}`);
    console.log(users.length ? `👤 บัญชีเจ้าหน้าที่: ${users.length} บัญชี` : `👤 ยังไม่มีบัญชี — เปิด http://localhost:${PORT} เพื่อสร้างบัญชีผู้ดูแลระบบ`);
    console.log(activeKeyCount() ? `🔑 API key อุปกรณ์: ${activeKeyCount()} คีย์ (อุปกรณ์ต้องแนบคีย์)` : '🔑 API key: ยังไม่ตั้งค่า (รับข้อมูลแบบเปิด) — ตั้งได้ในเมนูผู้ดูแลระบบ');
    console.log('====================================================');
  });
}

module.exports = { app, server };
