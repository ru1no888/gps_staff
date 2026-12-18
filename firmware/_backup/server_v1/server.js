/**
 * ESP32 GPS Emergency SOS Monitoring Server
 * Real-time WebSocket + REST API for emergency alerts
 */

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-Memory Database for Alerts
let alerts = [];
let nextAlertId = 1;

// Broadcast to all connected WebSocket clients
function broadcast(data) {
  const payload = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

// Optional Telegram Bot Alert Dispatcher
async function sendTelegramAlert(alert) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  const fixStatus = alert.gps_fix ? '✅ ระบุตำแหน่งสำเร็จ (3D Fix)' : '⚠️ กำลังค้นหาสัญญาณดาวเทียม (No Fix)';
  const message = `🚨 *แจ้งเตือนเหตุฉุกเฉิน (SOS ALERT)!*\n\n` +
    `👤 *อุปกรณ์:* \`${alert.device_id}\`\n` +
    `⏰ *เวลา:* ${new Date(alert.received_at).toLocaleString('th-TH')}\n` +
    `📡 *สถานะ GPS:* ${fixStatus}\n` +
    `🛰️ *ดาวเทียม:* ${alert.satellites || 0} ดวง (HDOP: ${alert.hdop || 'N/A'})\n` +
    `📍 *พิกัด:* \`${alert.latitude.toFixed(6)}, ${alert.longitude.toFixed(6)}\`\n` +
    `⚡ *ความเร็ว:* ${alert.speed_kmh || 0} กม./ชม.\n` +
    `🔋 *แบตเตอรี่:* ${alert.battery_level !== undefined ? alert.battery_level + '%' : 'N/A'}\n\n` +
    `🗺️ *แผนที่ Google Maps:*\n${alert.google_maps_url}`;

  try {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: 'Markdown',
        disable_web_page_preview: false
      })
    });
    const result = await response.json();
    if (!result.ok) {
      console.error('[Telegram] Failed to send alert:', result.description);
    }
  } catch (err) {
    console.error('[Telegram] Error sending notification:', err.message);
  }
}

// REST API Endpoints

// 1. Receive Alert from ESP32 or Simulator
app.get('/api/alert', (req, res) => {
  res.redirect('/');
});

app.post('/api/alert', async (req, res) => {
  const {
    device_id = 'ESP32-SOS-DEFAULT',
    alert_type = 'SOS_BUTTON',
    timestamp,
    latitude,
    longitude,
    altitude = 0,
    speed_kmh = 0,
    satellites = 0,
    hdop = 0,
    gps_fix = true,
    battery_level = 100,
    notes = ''
  } = req.body;

  // Validate critical fields
  if (latitude === undefined || longitude === undefined) {
    return res.status(400).json({
      success: false,
      error: 'Missing required coordinates: latitude and longitude'
    });
  }

  const numLat = parseFloat(latitude);
  const numLng = parseFloat(longitude);

  if (isNaN(numLat) || isNaN(numLng)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid coordinates: latitude and longitude must be numbers'
    });
  }

  const mapsUrl = `https://www.google.com/maps?q=${numLat},${numLng}`;
  const now = new Date();

  const newAlert = {
    id: nextAlertId++,
    device_id,
    alert_type,
    received_at: now.toISOString(),
    device_timestamp: timestamp || now.toISOString(),
    latitude: numLat,
    longitude: numLng,
    altitude: parseFloat(altitude) || 0,
    speed_kmh: parseFloat(speed_kmh) || 0,
    satellites: parseInt(satellites, 10) || 0,
    hdop: parseFloat(hdop) || 0,
    gps_fix: Boolean(gps_fix),
    battery_level: parseFloat(battery_level) || 100,
    google_maps_url: mapsUrl,
    status: 'ACTIVE', // ACTIVE, ACKNOWLEDGED, RESOLVED
    notes
  };

  // Prepend to alerts list (most recent first)
  alerts.unshift(newAlert);
  if (alerts.length > 500) alerts.pop(); // Keep last 500 records

  console.log(`[ALERT RECEIVED #${newAlert.id}] From: ${device_id} | Pos: (${numLat.toFixed(5)}, ${numLng.toFixed(5)}) | Sat: ${satellites} | Speed: ${speed_kmh} km/h`);

  // Broadcast in real-time to all connected browsers
  broadcast({
    type: 'NEW_ALERT',
    alert: newAlert
  });

  // Relay to Telegram (if configured)
  sendTelegramAlert(newAlert).catch(() => {});

  return res.status(201).json({
    success: true,
    message: 'Emergency SOS alert recorded and dispatched successfully',
    alert_id: newAlert.id,
    timestamp: newAlert.received_at
  });
});

// 2. Get All Alerts
app.get('/api/alerts', (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 50;
  res.json({
    success: true,
    total: alerts.length,
    alerts: alerts.slice(0, limit)
  });
});

// 3. Get Latest Alert
app.get('/api/alerts/latest', (req, res) => {
  if (alerts.length === 0) {
    return res.status(404).json({
      success: false,
      message: 'No alerts recorded yet'
    });
  }
  res.json({
    success: true,
    alert: alerts[0]
  });
});

// 4. Resolve / Acknowledge an Alert
app.post('/api/alerts/:id/resolve', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const target = alerts.find(a => a.id === id);
  if (!target) {
    return res.status(404).json({ success: false, error: 'Alert not found' });
  }

  target.status = req.body.status || 'RESOLVED';
  target.resolved_at = new Date().toISOString();

  broadcast({
    type: 'ALERT_UPDATED',
    alert: target
  });

  res.json({ success: true, alert: target });
});

// 5. System Health Check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ONLINE',
    uptime_seconds: Math.floor(process.uptime()),
    active_alerts: alerts.filter(a => a.status === 'ACTIVE').length,
    total_alerts: alerts.length,
    connected_clients: wss.clients.size,
    timestamp: new Date().toISOString()
  });
});

// 6. Reset Alerts (For testing/simulation purposes)
app.post('/api/reset', (req, res) => {
  alerts = [];
  nextAlertId = 1;
  broadcast({ type: 'SYSTEM_RESET' });
  res.json({ success: true, message: 'Alert history cleared' });
});

// WebSocket Connection Management
wss.on('connection', (ws) => {
  console.log('[WebSocket] Client connected. Total active:', wss.clients.size);
  // Send initial state & latest alert
  ws.send(JSON.stringify({
    type: 'INIT_STATE',
    alerts: alerts.slice(0, 20),
    total: alerts.length
  }));

  ws.on('close', () => {
    console.log('[WebSocket] Client disconnected. Total active:', wss.clients.size);
  });
});

// ---------------------------------------------------------------------------
// Auto-discovery: ESP32 finds this PC by itself, so the PC's IP can change freely.
//  - Every 1s broadcast "GPSSOS|<port>" to UDP 4211 on every LAN interface
//  - Reply "GPSSOS|<port>" to any "GPSSOS?" request received on UDP 4210
// ---------------------------------------------------------------------------
const dgram = require('dgram');
const os = require('os');
const DISCOVERY_PORT_SERVER = 4210;
const DISCOVERY_PORT_DEVICE = 4211;

function lanInterfaces() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      const bcast = ip.map((o, i) => (o | (~mask[i] & 255))).join('.');
      out.push({ name, address: a.address, broadcast: bcast });
    }
  }
  return out;
}

function startDiscovery() {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const beacon = Buffer.from(`GPSSOS|${PORT}`);

  sock.on('message', (msg, rinfo) => {
    if (msg.toString().startsWith('GPSSOS?')) {
      sock.send(beacon, rinfo.port, rinfo.address);
    }
  });
  sock.on('error', (err) => console.error('[Discovery] UDP error:', err.message));

  sock.bind(DISCOVERY_PORT_SERVER, () => {
    sock.setBroadcast(true);
    setInterval(() => {
      for (const ifc of lanInterfaces()) {
        sock.send(beacon, DISCOVERY_PORT_DEVICE, ifc.broadcast, () => {});
      }
    }, 1000);
  });
}

// Start Server
if (require.main === module) {
  server.listen(PORT, () => {
    startDiscovery();
    console.log(`====================================================`);
    console.log(`🚨 ESP32 GPS SOS Emergency Monitor Server Running!`);
    console.log(`📡 Dashboard (เครื่องนี้): http://localhost:${PORT}`);
    for (const ifc of lanInterfaces()) {
      console.log(`🌐 ${ifc.name}: http://${ifc.address}:${PORT}  (ESP32 -> /api/alert)`);
    }
    console.log(`🔎 Auto-discovery ON: ESP32 จะหาเครื่องนี้เองผ่าน UDP ${DISCOVERY_PORT_SERVER}/${DISCOVERY_PORT_DEVICE}`);
    console.log(`====================================================`);
  });
}

module.exports = { app, server };
