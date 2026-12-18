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

const PORT = process.env.PORT || 3000;
const OFFLINE_AFTER_MS = 5000;     // ไม่ได้ข้อมูลเกิน 5 วิ = ออฟไลน์
const TRAIL_MAX_POINTS = 600;      // เก็บเส้นทางล่าสุด ~10 นาที (ส่งทุก 1 วิ)
const MIN_TRAIL_MOVE_M = 1.5;      // ขยับไม่ถึง 1.5 ม. ไม่ต้องเพิ่มจุดในเส้นทาง
const SOS_LOG_FILE = path.join(__dirname, '..', 'data', 'sos_history.json');
const PATIENT_FILE = path.join(__dirname, '..', 'data', 'patients.json');
const STATUSES = ['ACTIVE', 'ACKNOWLEDGED', 'DISPATCHED', 'RESOLVED'];
// หมวดเคส (ตามข้อเสนอแนะทีม รพ.ขอนแก่น/OSCC): ความรุนแรง, จิตเวช SMI-V, ผู้พิการ, ผู้ป่วย/ผู้สูงอายุ, ฉุกเฉินการแพทย์
const CATEGORIES = ['VIOLENCE', 'PSYCH', 'DISABILITY', 'PATIENT', 'MEDICAL'];
const DEFAULT_CATEGORY = 'PATIENT';
const CALLBACK_RESULTS = ['ANSWERED_SAFE', 'ANSWERED_HELP', 'NO_ANSWER'];
const RESOLUTIONS = ['HELPED', 'FALSE_ALARM', 'REFERRED', 'OTHER'];
const PROFILE_FIELDS = ['patient_name', 'age', 'blood_type', 'conditions', 'phone', 'emergency_contact', 'emergency_phone', 'address',
  'category', 'consent', 'consent_date', 'consent_witness'];
const categoryOf = (deviceId) => (CATEGORIES.includes(patients[deviceId]?.category) ? patients[deviceId].category : DEFAULT_CATEGORY);

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

app.use(cors());
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));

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
  const { trail, ...rest } = d;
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
    d = { device_id: id, trail: [], first_seen: new Date(now).toISOString(), packets: 0 };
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

  // ---- SOS ----
  const now = new Date().toISOString();
  const alert = {
    id: nextAlertId++,
    device_id: d.device_id,
    alert_type: alertType,
    category: CATEGORIES.includes(body.category) ? body.category : categoryOf(d.device_id),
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
    notes: String(body.notes || '').slice(0, 200),
  };
  alerts.unshift(alert);
  if (alerts.length > 500) alerts.length = 500;
  saveSosHistory();
  console.log(`[SOS #${alert.id}] 🚨 ${alert.device_id} @ ${lat.toFixed(5)}, ${lng.toFixed(5)} (${alert.gps_fix ? 'GPS' : 'SIM'})`);
  broadcast({ type: 'NEW_ALERT', alert });
  sendTelegramAlert(alert).catch(() => {});
  return res.status(201).json({ success: true, alert_id: alert.id, timestamp: now });
});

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
  const staff = String(body.staff || '').trim().slice(0, 60);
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
    staff: String(body.staff || '').trim().slice(0, 60) || null,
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

// ล้างประวัติ SOS + เส้นทาง
app.post('/api/reset', (req, res) => {
  alerts = [];
  nextAlertId = 1;
  for (const d of devices.values()) d.trail = d.trail.slice(-1);
  saveSosHistory();
  broadcast({ type: 'SYSTEM_RESET' });
  res.json({ success: true });
});

// ------------------------------------------------------------------------------
// WebSocket
// ------------------------------------------------------------------------------
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.send(JSON.stringify({
    type: 'INIT_STATE',
    server_time: Date.now(),
    devices: [...devices.values()].map((d) => publicDevice(d, true)),
    alerts: alerts.slice(0, 100),
    patients,
    total: alerts.length,
  }));
});

// ตัดการเชื่อมต่อที่ค้าง (เช่น มือถือปิดจอ) ทุก 15 วิ
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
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

if (require.main === module) {
  server.listen(PORT, () => {
    startDiscovery();
    console.log('====================================================');
    console.log('🚨 GPS SOS Realtime Server v3');
    console.log(`📡 Dashboard: http://localhost:${PORT}`);
    for (const ifc of lanInterfaces()) console.log(`🌐 ${ifc.name}: http://${ifc.address}:${PORT}`);
    console.log(`🔎 ESP32 จะหาเครื่องนี้เองผ่าน UDP ${DISCOVERY_PORT_SERVER}/${DISCOVERY_PORT_DEVICE}`);
    console.log(`💾 ประวัติ SOS: ${SOS_LOG_FILE}`);
    console.log('====================================================');
  });
}

module.exports = { app, server };
