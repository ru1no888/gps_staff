/* ==============================================================================
 * ศูนย์รับแจ้งเหตุฉุกเฉิน — หน้าจอเจ้าหน้าที่ (เรียลไทม์ผ่าน WebSocket)
 * ขั้นตอนเหตุ: แจ้งเหตุ -> รับเรื่อง -> (โทรกลับยืนยัน) -> ส่งทีมช่วยเหลือ -> ปิดเหตุ
 * แยกหมวดเคส: ความรุนแรง / จิตเวช SMI-V / ผู้พิการ / ผู้ป่วย-ผู้สูงอายุ / ฉุกเฉินการแพทย์
 * ============================================================================== */
'use strict';

const DEFAULT_CENTER = [16.4282615, 102.8635969];   // มทร.อีสาน วิทยาเขตขอนแก่น
const MARK_COLOR = { real: '#12805c', sim: '#f59e0b', off: '#7b8a99' };
const STATUS_TH = {
  ACTIVE: 'รอรับเรื่อง', ACKNOWLEDGED: 'รับเรื่องแล้ว', DISPATCHED: 'ส่งทีมแล้ว', RESOLVED: 'ปิดเหตุแล้ว',
};
const NEXT_STEP = {
  ACTIVE:       { to: 'ACKNOWLEDGED', label: 'รับเรื่อง', cls: 'btn-danger', hint: 'กดเพื่อยืนยันว่ารับทราบเหตุและกำลังดำเนินการ' },
  ACKNOWLEDGED: { to: 'DISPATCHED', label: 'ส่งทีมช่วยเหลือ', cls: 'btn-warn', hint: 'โทรกลับยืนยันก่อน แล้วกดเมื่อส่งทีม/ประสานหน่วยงานแล้ว' },
  DISPATCHED:   { to: 'RESOLVED', label: 'ปิดเหตุ', cls: 'btn-success', hint: 'กดเมื่อช่วยเหลือเรียบร้อย หรือยืนยันว่าเป็นการกดผิด' },
};
const RESOLUTION_TH = {
  HELPED: 'ช่วยเหลือเรียบร้อย', FALSE_ALARM: 'กดผิด / แจ้งเตือนผิดพลาด', REFERRED: 'ส่งต่อหน่วยงานอื่น', OTHER: 'อื่น ๆ (ระบุในบันทึก)',
};
const CALLBACK_TH = {
  ANSWERED_SAFE: { label: 'รับสาย · ปลอดภัย/กดผิด', cls: 'cb-safe' },
  ANSWERED_HELP: { label: 'รับสาย · ต้องการความช่วยเหลือ', cls: 'cb-help' },
  NO_ANSWER:     { label: 'ไม่รับสาย', cls: 'cb-none' },
};

// หมวดเคส — สี ไอคอน สายด่วน และแนวทางปฏิบัติ (จากการประชุมทีม รพ.ศูนย์ขอนแก่น / OSCC)
const CATS = {
  VIOLENCE: {
    label: 'ความรุนแรง', icon: '🛡️', color: '#be123c', soft: '#ffe4e6',
    calls: [['191', '🚓 ตำรวจ 191'], ['1300', '🤝 พม. 1300']],
    proto: [
      'โทรกลับผู้ใช้อุปกรณ์ พูดสั้น ๆ ใช้คำถามที่ตอบ "ใช่/ไม่ใช่" ได้ (ผู้ก่อเหตุอาจอยู่ใกล้)',
      'โทรซ้ำได้ 2–3 ครั้ง ถ้าไม่รับสาย หรือยืนยันว่าอันตราย → ส่งทีม และแจ้ง 191',
      'ประสาน OSCC และบันทึกเหตุการณ์ไว้เป็นหลักฐาน',
    ],
  },
  PSYCH: {
    label: 'จิตเวช (SMI-V)', icon: '🧠', color: '#7c3aed', soft: '#ede9fe',
    calls: [['191', '🚓 ตำรวจ 191']],
    proto: [
      'โทร 191 ก่อนเสมอ เพื่อควบคุมสถานการณ์ — ห้ามโทร 1669 ก่อน',
      'เมื่อตำรวจถึงที่เกิดเหตุ ประสานทีมจิตเวชของโรงพยาบาล',
      'โทรแจ้งญาติ / ผู้ดูแล',
    ],
  },
  DISABILITY: {
    label: 'ผู้พิการ', icon: '♿', color: '#1d4ed8', soft: '#dbeafe',
    calls: [['1669', '🚑 การแพทย์ 1669']],
    proto: [
      'โทรกลับผู้ใช้อุปกรณ์ หรือผู้ดูแล',
      'ประสาน รพ.สต. / อสม. ในพื้นที่ให้ไปดู',
      'บาดเจ็บหรือเจ็บป่วยฉุกเฉิน → โทร 1669',
    ],
  },
  PATIENT: {
    label: 'ผู้ป่วย / ผู้สูงอายุ', icon: '🏠', color: '#047857', soft: '#d1fae5',
    calls: [['1669', '🚑 การแพทย์ 1669']],
    proto: [
      'โทรกลับผู้ใช้อุปกรณ์ แล้วโทรหาญาติ',
      'ประสาน อสม. / ผู้ใหญ่บ้าน ให้ไปดู',
      'อาการหนัก → โทร 1669',
    ],
  },
  MEDICAL: {
    label: 'ฉุกเฉินการแพทย์', icon: '🚑', color: '#c2410c', soft: '#ffedd5',
    calls: [['1669', '🚑 การแพทย์ 1669']],
    proto: [
      'โทร 1669 ทันที (Stroke / Fast Track — ทุกนาทีมีค่า)',
      'แจ้งพิกัดและโรคประจำตัวให้ทีมการแพทย์ฉุกเฉิน',
      'โทรแจ้งญาติ',
    ],
  },
};
const CAT_KEYS = Object.keys(CATS);

const state = {
  devices: new Map(),     // id -> { data, marker, trail, anim, iconKey }
  alerts: [],
  patients: {},
  sel: null,              // { type: 'alert'|'device', id }
  filter: 'open',
  cat: 'ALL',
  tab: 'incidents',
  follow: true,
  dismissed: new Set(),   // เหตุที่กด "ดูภายหลัง"
  offline: new Map(),     // device_id -> เวลาที่หลุด
  serverOffset: 0,
  centeredOnce: false,
};

// ------------------------------------------------------------------------------
// เครื่องมือ
// ------------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => Date.now() + state.serverOffset;
const fmtCoord = (lat, lng, d = 5) => `${Number(lat).toFixed(d)}, ${Number(lng).toFixed(d)}`;
const tTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '-');
const tHM = (ms) => new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
const tDateTime = (iso) => (iso ? new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '-');
const isToday = (iso) => iso && new Date(iso).toDateString() === new Date().toDateString();
function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`;
}
function ago(ms) {
  const s = Math.max(0, ms / 1000);
  if (s < 2) return 'เมื่อสักครู่';
  if (s < 60) return `${Math.round(s)} วินาทีที่แล้ว`;
  if (s < 3600) return `${Math.floor(s / 60)} นาทีที่แล้ว`;
  return `${Math.floor(s / 3600)} ชั่วโมงที่แล้ว`;
}
const patientOf = (deviceId) => state.patients[deviceId] || {};
const nameOf = (deviceId) => patientOf(deviceId).patient_name || deviceId;
const catOfDevice = (deviceId) => (CATS[patientOf(deviceId).category] ? patientOf(deviceId).category : 'PATIENT');
const catOfAlert = (a) => (CATS[a.category] ? a.category : catOfDevice(a.device_id));
const catBadge = (key, small = false) => {
  const c = CATS[key];
  return `<span class="cat-badge ${small ? 'sm' : ''}" style="--cc:${c.color};--cs:${c.soft}">${c.icon} ${esc(c.label)}</span>`;
};
const initials = (name) => String(name).replace(/^(นาย|นางสาว|นาง|ด\.ช\.|ด\.ญ\.)\s*/, '').trim().charAt(0).toUpperCase() || '?';
const staffName = () => $('staffName').value.trim();
const gmapsDir = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, '')}`;

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

async function api(url, method, body) {
  try {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'บันทึกไม่สำเร็จ', 'err'); return null; }
    return j;
  } catch {
    toast('บันทึกไม่สำเร็จ ตรวจสอบการเชื่อมต่อเซิร์ฟเวอร์', 'err');
    return null;
  }
}

// ชื่อเจ้าหน้าที่เวร (จำไว้ในเครื่อง)
try { $('staffName').value = localStorage.getItem('staffName') || ''; } catch { /* ไม่มี storage */ }
$('staffName').addEventListener('input', () => {
  try { localStorage.setItem('staffName', staffName()); } catch { /* ignore */ }
  $('staffName').classList.remove('need');
});

// ------------------------------------------------------------------------------
// หน้าต่างยืนยัน (แทน confirm() ของเบราว์เซอร์)
// ------------------------------------------------------------------------------
function confirmDialog({ title, html, ok = 'ยืนยัน', cls = 'btn-primary', validate }) {
  return new Promise((resolve) => {
    $('cfTitle').textContent = title;
    $('cfBody').innerHTML = html;
    $('cfOk').textContent = ok;
    $('cfOk').className = `btn ${cls}`;
    $('confirmModal').hidden = false;
    $('cfOk').focus();
    const done = (v) => { $('confirmModal').hidden = true; $('cfOk').onclick = $('cfCancel').onclick = null; resolve(v); };
    $('cfCancel').onclick = () => done(null);
    $('cfOk').onclick = () => {
      const values = Object.fromEntries([...$('cfBody').querySelectorAll('[name]')]
        .filter((el) => el.type !== 'radio' || el.checked).map((el) => [el.name, el.value]));
      const err = validate?.(values);
      if (err) { toast(err, 'warn'); return; }
      done(values);
    };
  });
}

// ------------------------------------------------------------------------------
// แผนที่
// ------------------------------------------------------------------------------
const roadLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&hl=th&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, attribution: '© Google' });
const satLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&hl=th&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, attribution: '© Google' });
const map = L.map('map', { layers: [roadLayer] }).setView(DEFAULT_CENTER, 16);
const sosLayer = L.layerGroup().addTo(map);
map.on('dragstart', () => setFollow(false));

function setLayer(layer, btn) {
  [roadLayer, satLayer].forEach((l) => map.removeLayer(l));
  layer.addTo(map);
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
}
$('layerRoad').onclick = () => setLayer(roadLayer, $('layerRoad'));
$('layerSat').onclick = () => setLayer(satLayer, $('layerSat'));
$('followToggle').onchange = (e) => setFollow(e.target.checked);
function setFollow(on) {
  state.follow = on;
  $('followToggle').checked = on;
  if (on) focusMap();
}

$('legend').innerHTML =
  '<span><i class="lg lg-green"></i>GPS จริง</span><span><i class="lg lg-amber"></i>ตำแหน่งโดยประมาณ</span><span><i class="lg lg-grey"></i>ขาดการเชื่อมต่อ</span>' +
  '<span class="lg-sep">จุดแจ้งเหตุ:</span>' +
  CAT_KEYS.map((k) => `<span><i class="lg" style="background:${CATS[k].color}"></i>${esc(CATS[k].label)}</span>`).join('');

function markerIcon(d) {
  const kind = !d.online ? 'off' : d.gps_fix ? 'real' : 'sim';
  return L.divIcon({
    className: '',
    html: `<div class="pmark ${kind === 'off' ? 'off' : ''}" style="--c:${MARK_COLOR[kind]}"><div class="ring"></div><div class="core"></div></div>`,
    iconSize: [24, 24], iconAnchor: [12, 12],
  });
}
const labelOf = (id) => `${CATS[catOfDevice(id)].icon} ${esc(nameOf(id))}`;

function animateMarker(dev, to, ms) {
  if (dev.anim) cancelAnimationFrame(dev.anim);
  const from = dev.marker.getLatLng();
  const dist = map.distance(from, to);
  if (dist < 0.05 || dist > 2000) { dev.marker.setLatLng(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    dev.marker.setLatLng([from.lat + (to[0] - from.lat) * e, from.lng + (to[1] - from.lng) * e]);
    dev.anim = k < 1 ? requestAnimationFrame(step) : null;
  };
  dev.anim = requestAnimationFrame(step);
}

// ตำแหน่งที่ควรโฟกัส: ผู้ใช้ของเหตุที่เลือก (ตำแหน่งสด) หรือจุดแจ้งเหตุ
function focusTarget() {
  if (!state.sel) {
    const first = [...state.devices.values()][0];
    return first ? [first.data.latitude, first.data.longitude] : null;
  }
  if (state.sel.type === 'device') {
    const d = state.devices.get(state.sel.id);
    return d ? [d.data.latitude, d.data.longitude] : null;
  }
  const a = state.alerts.find((x) => x.id === state.sel.id);
  if (!a) return null;
  const d = state.devices.get(a.device_id);
  if (d && d.data.online && a.status !== 'RESOLVED') return [d.data.latitude, d.data.longitude];
  return [a.latitude, a.longitude];
}
function focusMap(zoom) {
  const t = focusTarget();
  if (!t) return;
  if (zoom) map.setView(t, zoom, { animate: true });
  else if (!map.getBounds().pad(-0.3).contains(t)) map.panTo(t, { animate: true, duration: 0.8 });
}

// ------------------------------------------------------------------------------
// อุปกรณ์ / ตำแหน่งสด
// ------------------------------------------------------------------------------
function upsertDevice(data, trail) {
  let dev = state.devices.get(data.device_id);
  const pos = [data.latitude, data.longitude];
  if (!dev) {
    const marker = L.marker(pos, { icon: markerIcon(data), zIndexOffset: 1000 })
      .bindTooltip(labelOf(data.device_id), { permanent: true, direction: 'top', offset: [0, -14], className: 'plabel' })
      .on('click', () => select({ type: 'device', id: data.device_id }))
      .addTo(map);
    const line = L.polyline((trail || []).map((p) => [p[0], p[1]]), { color: '#1d5fbf', weight: 3, opacity: 0.55 }).addTo(map);
    dev = { data, marker, trail: line, anim: null, iconKey: '' };
    state.devices.set(data.device_id, dev);
    if (!state.centeredOnce) { state.centeredOnce = true; map.setView(pos, 17); }
  } else {
    animateMarker(dev, pos, Math.min(Math.max(data.interval_ms || 1000, 300), 1500) * 0.9);
    dev.data = data;
  }
  const key = `${data.online}|${data.gps_fix}`;
  if (key !== dev.iconKey) { dev.marker.setIcon(markerIcon(data)); dev.iconKey = key; }
  $('mapWait').hidden = true;
  return dev;
}

function refreshLabels() {
  for (const [id, dev] of state.devices) dev.marker.setTooltipContent(labelOf(id));
}

// ------------------------------------------------------------------------------
// แถบหมวดเคส
// ------------------------------------------------------------------------------
function renderCats() {
  const open = state.alerts.filter((a) => a.status !== 'RESOLVED');
  const countIn = (k) => (state.tab === 'incidents'
    ? open.filter((a) => k === 'ALL' || catOfAlert(a) === k).length
    : patientIds().filter((id) => k === 'ALL' || catOfDevice(id) === k).length);
  const urgent = (k) => state.alerts.some((a) => a.status === 'ACTIVE' && (k === 'ALL' || catOfAlert(a) === k));
  const chip = (k, label, color) => `
    <button class="cat-chip ${state.cat === k ? 'active' : ''} ${urgent(k) ? 'urgent' : ''}" data-cat="${k}" style="--cc:${color}">
      <span>${label}</span><b>${countIn(k)}</b>
    </button>`;
  $('catBar').innerHTML = chip('ALL', 'ทุกหมวด', '#0b7a75') +
    CAT_KEYS.map((k) => chip(k, `${CATS[k].icon} ${esc(CATS[k].label)}`, CATS[k].color)).join('');
}
$('catBar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  state.cat = b.dataset.cat;
  renderCats();
  renderIncidents();
  renderPatients();
});

// ------------------------------------------------------------------------------
// รายการเหตุ
// ------------------------------------------------------------------------------
function visibleAlerts() {
  const order = { ACTIVE: 0, ACKNOWLEDGED: 1, DISPATCHED: 2, RESOLVED: 3 };
  let list = state.alerts;
  if (state.filter === 'open') list = list.filter((a) => a.status !== 'RESOLVED');
  if (state.filter === 'closed') list = list.filter((a) => a.status === 'RESOLVED');
  if (state.cat !== 'ALL') list = list.filter((a) => catOfAlert(a) === state.cat);
  return [...list].sort((a, b) => (order[a.status] - order[b.status]) || (new Date(b.received_at) - new Date(a.received_at)));
}

function renderIncidents() {
  const list = visibleAlerts();
  const open = state.alerts.filter((a) => a.status !== 'RESOLVED').length;
  $('tabIncidentCount').textContent = open;
  $('tabIncidentCount').classList.toggle('hot', state.alerts.some((a) => a.status === 'ACTIVE'));
  if (!list.length) {
    const catTxt = state.cat === 'ALL' ? '' : ` ในหมวด "${CATS[state.cat].label}"`;
    $('incidentList').innerHTML = state.filter === 'open'
      ? `<div class="list-empty"><b>ไม่มีเหตุค้างอยู่${esc(catTxt)}</b>เมื่อมีการกดปุ่ม SOS เหตุจะแสดงที่นี่ทันที</div>`
      : '<div class="list-empty">ไม่มีรายการ</div>';
    return;
  }
  $('incidentList').innerHTML = list.map((a) => {
    const p = patientOf(a.device_id);
    const ck = catOfAlert(a);
    const since = a.status === 'RESOLVED'
      ? `ใช้เวลา ${elapsed(new Date(a.resolved_at) - new Date(a.received_at))}`
      : `<span class="inc-wait" data-since="${new Date(a.received_at).getTime()}">${elapsed(now() - new Date(a.received_at))}</span>`;
    const next = NEXT_STEP[a.status];
    const sel = state.sel?.type === 'alert' && state.sel.id === a.id ? 'sel' : '';
    const calls = (a.callbacks || []).length;
    const offline = state.offline.has(a.device_id) && a.status !== 'RESOLVED';
    return `
      <div class="inc ${a.status} ${sel}" data-alert="${a.id}" style="--cc:${CATS[ck].color};--cs:${CATS[ck].soft}">
        <div class="inc-top">
          ${catBadge(ck, true)}
          <span class="status ${a.status}">${STATUS_TH[a.status]}</span>
        </div>
        <div class="inc-name">${esc(nameOf(a.device_id))}</div>
        <div class="inc-id">เหตุ #${a.id} · ${esc(tDateTime(a.received_at))}${p.age ? ` · อายุ ${esc(p.age)} ปี` : ''}</div>
        <div class="inc-meta">
          <span>⏱ ${since}</span>
          <span>${a.gps_fix ? '📍 GPS จริง' : '📍 โดยประมาณ'}</span>
          ${calls ? `<span>📞 โทรกลับ ${calls} ครั้ง</span>` : ''}
          ${a.staff ? `<span>👤 ${esc(a.staff)}</span>` : ''}
          ${a.resolution ? `<span>✔ ${esc(RESOLUTION_TH[a.resolution] || '')}</span>` : ''}
          ${offline ? '<span class="warn-txt">⚠️ อุปกรณ์หลุด</span>' : ''}
        </div>
        ${next ? `<div class="inc-foot"><button class="btn btn-sm ${next.cls}" data-step="${a.id}">${next.label}</button></div>` : ''}
      </div>`;
  }).join('');
}

$('incidentList').addEventListener('click', (e) => {
  const step = e.target.closest('[data-step]');
  if (step) { e.stopPropagation(); advance(Number(step.dataset.step)); return; }
  const card = e.target.closest('[data-alert]');
  if (card) select({ type: 'alert', id: Number(card.dataset.alert) }, true);
});
document.querySelectorAll('.chip-btn').forEach((b) => b.onclick = () => {
  state.filter = b.dataset.filter;
  document.querySelectorAll('.chip-btn').forEach((x) => x.classList.toggle('active', x === b));
  renderIncidents();
});

// ------------------------------------------------------------------------------
// รายชื่อผู้ใช้อุปกรณ์
// ------------------------------------------------------------------------------
const patientIds = () => [...new Set([...state.devices.keys(), ...Object.keys(state.patients)])];
function renderPatients() {
  const all = patientIds();
  $('tabPatientCount').textContent = all.length;
  const ids = all.filter((id) => state.cat === 'ALL' || catOfDevice(id) === state.cat);
  if (!ids.length) {
    $('patientList').innerHTML = all.length
      ? '<div class="list-empty">ไม่มีผู้ใช้อุปกรณ์ในหมวดนี้</div>'
      : '<div class="list-empty"><b>ยังไม่มีผู้ใช้อุปกรณ์ในระบบ</b>อุปกรณ์จะแสดงที่นี่อัตโนมัติเมื่อเริ่มส่งข้อมูล</div>';
    return;
  }
  $('patientList').innerHTML = ids.map((id) => {
    const d = state.devices.get(id)?.data;
    const p = patientOf(id);
    const ck = catOfDevice(id);
    const sel = state.sel?.type === 'device' && state.sel.id === id ? 'sel' : '';
    const online = d?.online;
    return `
      <div class="pt ${sel}" data-device="${esc(id)}" style="--cc:${CATS[ck].color};--cs:${CATS[ck].soft}">
        <div class="avatar">${CATS[ck].icon}</div>
        <div class="pt-body">
          <div class="pt-name">${esc(nameOf(id))}</div>
          <div class="pt-sub">${p.patient_name ? `${esc(CATS[ck].label)} · อุปกรณ์ ${esc(id)}` : '<span class="warn-txt">ยังไม่ลงทะเบียน / ยังไม่มีความยินยอม</span>'}</div>
        </div>
        <span class="status ${online ? 'online' : 'offline'}">${online ? 'ออนไลน์' : 'ออฟไลน์'}</span>
      </div>`;
  }).join('');
}
$('patientList').addEventListener('click', (e) => {
  const card = e.target.closest('[data-device]');
  if (card) select({ type: 'device', id: card.dataset.device }, true);
});

// แท็บ
document.querySelectorAll('.tab').forEach((t) => t.onclick = () => {
  state.tab = t.dataset.tab;
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $('paneIncidents').hidden = state.tab !== 'incidents';
  $('panePatients').hidden = state.tab !== 'patients';
  renderCats();
});

// ------------------------------------------------------------------------------
// ตัวเลขสรุป + หมุด SOS
// ------------------------------------------------------------------------------
function renderKpis() {
  const c = (s) => state.alerts.filter((a) => a.status === s).length;
  const fresh = c('ACTIVE');
  $('kpiNew').textContent = fresh;
  $('kpiNew').parentElement.classList.toggle('alarm', fresh > 0);
  $('kpiProgress').textContent = c('ACKNOWLEDGED') + c('DISPATCHED');
  $('kpiDone').textContent = state.alerts.filter((a) => a.status === 'RESOLVED' && isToday(a.resolved_at)).length;
  const devs = [...state.devices.values()];
  $('kpiOnline').textContent = `${devs.filter((d) => d.data.online).length}/${devs.length}`;
  document.title = fresh ? `(${fresh}) 🚨 เหตุใหม่ — ศูนย์รับแจ้งเหตุ` : 'ศูนย์รับแจ้งเหตุฉุกเฉิน — ระบบติดตามและแจ้งเหตุ SOS';
}

function renderSosMarkers() {
  sosLayer.clearLayers();
  for (const a of state.alerts) {
    const selected = state.sel?.type === 'alert' && state.sel.id === a.id;
    if (a.status === 'RESOLVED' && !selected) continue;
    const c = CATS[catOfAlert(a)];
    L.marker([a.latitude, a.longitude], {
      icon: L.divIcon({
        className: '',
        html: `<div class="smark ${a.status === 'ACTIVE' ? 'live' : ''} ${a.status === 'RESOLVED' ? 'done' : ''}" style="--cc:${c.color}">${c.icon}</div>`,
        iconSize: [34, 34], iconAnchor: [17, 17],
      }),
      zIndexOffset: 500,
      title: `จุดแจ้งเหตุ #${a.id} (${c.label})`,
    }).on('click', () => select({ type: 'alert', id: a.id }))
      .addTo(sosLayer);
  }
}

// ------------------------------------------------------------------------------
// แถบเตือนอุปกรณ์หลุด
// ------------------------------------------------------------------------------
function renderOfflineBar() {
  const items = [...state.offline.entries()];
  $('offlineBar').hidden = !items.length;
  $('offlineBar').innerHTML = items.map(([id, since]) => {
    const ck = catOfDevice(id);
    const open = state.alerts.some((a) => a.device_id === id && a.status !== 'RESOLVED');
    return `
      <div class="off-item ${ck === 'VIOLENCE' || open ? 'serious' : ''}">
        <span>⚠️ อุปกรณ์ของ <b>${esc(nameOf(id))}</b> (${esc(CATS[ck].label)}) ขาดการเชื่อมต่อตั้งแต่ ${tHM(since)}
        ${ck === 'VIOLENCE' ? ' — อาจถูกยึดหรือทำลายอุปกรณ์ ควรโทรตรวจสอบ' : ''}${open ? ' — มีเหตุที่ยังไม่ปิด' : ''}</span>
        <span class="off-actions">
          <button class="btn btn-sm btn-ghost" data-offsee="${esc(id)}">ดูตำแหน่งล่าสุด</button>
          <button class="btn btn-sm btn-ghost" data-offhide="${esc(id)}" title="ซ่อนการแจ้งเตือนนี้">✕</button>
        </span>
      </div>`;
  }).join('');
}
$('offlineBar').addEventListener('click', (e) => {
  const see = e.target.closest('[data-offsee]');
  if (see) { select({ type: 'device', id: see.dataset.offsee }, true); return; }
  const hide = e.target.closest('[data-offhide]');
  if (hide) { state.offline.delete(hide.dataset.offhide); renderOfflineBar(); }
});

// ------------------------------------------------------------------------------
// รายละเอียด (ขวา)
// ------------------------------------------------------------------------------
function select(sel, zoom = false) {
  state.sel = sel;
  renderIncidents();
  renderPatients();
  renderSosMarkers();
  renderDetail();
  setFollow(true);
  if (zoom) focusMap(18);
}

function deviceIdOfSel() {
  if (!state.sel) return null;
  if (state.sel.type === 'device') return state.sel.id;
  return state.alerts.find((a) => a.id === state.sel.id)?.device_id || null;
}

// คำแนะนำจากผลการโทรกลับ
function callbackAdvice(a, ck) {
  const cbs = a.callbacks || [];
  if (ck === 'PSYCH') return { cls: 'adv-red', text: 'หมวดจิตเวช: โทร 191 ก่อน แล้วจึงโทรกลับ / ประสานทีมจิตเวช' };
  if (ck === 'MEDICAL') return { cls: 'adv-red', text: 'ฉุกเฉินการแพทย์: โทร 1669 ก่อน แล้วจึงโทรกลับผู้ใช้/ญาติ' };
  if (cbs.some((c) => c.result === 'ANSWERED_HELP')) return { cls: 'adv-red', text: 'ยืนยันว่าต้องการความช่วยเหลือ → ส่งทีมได้ทันที' };
  if (cbs.some((c) => c.result === 'ANSWERED_SAFE')) return { cls: 'adv-green', text: 'ผู้ใช้แจ้งว่าปลอดภัย → ปิดเหตุได้ (เลือกเหตุผล "กดผิด")' };
  const miss = cbs.filter((c) => c.result === 'NO_ANSWER').length;
  if (miss >= 3) return { cls: 'adv-red', text: `ไม่รับสาย ${miss} ครั้ง → ส่งทีมลงพื้นที่${ck === 'VIOLENCE' ? ' และแจ้ง 191' : ''}` };
  if (miss > 0) return { cls: 'adv-amber', text: `ไม่รับสาย ${miss} ครั้ง → โทรซ้ำ (แนะนำไม่เกิน 3 ครั้ง)` };
  return { cls: 'adv-blue', text: 'โทรกลับเพื่อยืนยันเหตุก่อนส่งทีม (กันการกดผิด)' };
}

function renderDetail() {
  const el = $('detail');
  if (!state.sel) {
    el.innerHTML = `<div class="detail-empty"><div class="detail-empty-icon">🩺</div><b>เลือกเหตุหรือผู้ใช้อุปกรณ์</b><span>เพื่อดูข้อมูล ตำแหน่ง และขั้นตอนการช่วยเหลือ</span></div>`;
    return;
  }
  const alert = state.sel.type === 'alert' ? state.alerts.find((a) => a.id === state.sel.id) : null;
  const devId = deviceIdOfSel();
  if (!devId) { state.sel = null; renderDetail(); return; }
  const p = patientOf(devId);
  const ck = alert ? catOfAlert(alert) : catOfDevice(devId);
  const cat = CATS[ck];
  const next = alert && NEXT_STEP[alert.status];
  const noteVal = alert?.staff_note || '';
  const openAlert = alert && alert.status !== 'RESOLVED';
  const adv = openAlert ? callbackAdvice(alert, ck) : null;
  const cbs = alert?.callbacks || [];

  el.innerHTML = `
    <div class="d-head" style="--cc:${cat.color};--cs:${cat.soft}">
      <div class="d-head-top">
        <div>
          ${catBadge(ck)}
          <div class="d-name">${esc(nameOf(devId))}</div>
          <div class="d-sub">${[p.age && `อายุ ${esc(p.age)} ปี`, p.blood_type && `กรุ๊ปเลือด ${esc(p.blood_type)}`, `อุปกรณ์ ${esc(devId)}`].filter(Boolean).join(' · ')}</div>
        </div>
        <button class="btn btn-sm btn-ghost" id="dEdit">${p.patient_name ? 'แก้ไขข้อมูล' : '+ ลงทะเบียน'}</button>
      </div>
      ${alert ? `
        <div class="d-alert ${alert.status}">
          <span>เหตุ #${alert.id} · ${STATUS_TH[alert.status]}${alert.resolution ? ` · ${esc(RESOLUTION_TH[alert.resolution])}` : ''}</span>
          <span class="mono">${alert.status === 'RESOLVED'
            ? `ใช้เวลา ${elapsed(new Date(alert.resolved_at) - new Date(alert.received_at))}`
            : `<span data-since="${new Date(alert.received_at).getTime()}">${elapsed(now() - new Date(alert.received_at))}</span>`}</span>
        </div>` : ''}
      ${!p.consent ? '<div class="d-warn">ยังไม่ได้ลงทะเบียนและรับความยินยอมของผู้ใช้อุปกรณ์นี้</div>' : ''}
    </div>

    ${next ? `
      <div class="d-next">
        <div class="d-next-label">ขั้นตอนถัดไป · ${next.hint}</div>
        <button class="btn btn-lg btn-block ${next.cls}" id="dNext">${next.label}</button>
      </div>` : ''}

    <div class="d-sec">
      <div class="d-sec-head"><span class="d-sec-title">แนวทางหมวด${esc(cat.label)}</span></div>
      <ol class="proto">${cat.proto.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
      <div class="btn-row">
        ${cat.calls.map(([n, label]) => `<a class="btn btn-hot" href="tel:${n}">${label}</a>`).join('')}
      </div>
    </div>

    ${openAlert ? `
      <div class="d-sec">
        <div class="d-sec-head"><span class="d-sec-title">โทรกลับยืนยันเหตุ</span><span class="muted small">ครั้งที่ ${cbs.length + 1}</span></div>
        <div class="advice ${adv.cls}">${esc(adv.text)}</div>
        <div class="btn-row">
          ${p.phone ? `<a class="btn btn-primary" href="${esc(telHref(p.phone))}">📞 โทร ${esc(p.phone)}</a>` : '<div class="hint" style="flex:1">ยังไม่มีเบอร์ของผู้ใช้อุปกรณ์</div>'}
        </div>
        <div class="cb-btns">
          ${Object.entries(CALLBACK_TH).map(([k, v]) => `<button class="btn btn-sm ${v.cls}" data-cb="${k}">${v.label}</button>`).join('')}
        </div>
        ${cbs.length ? `<ul class="cb-list">${cbs.map((c, i) => `<li><b>ครั้งที่ ${i + 1}</b> · ${tTime(c.at)} · <span class="${CALLBACK_TH[c.result]?.cls || ''}-txt">${esc(CALLBACK_TH[c.result]?.label || c.result)}</span>${c.staff ? ` · ${esc(c.staff)}` : ''}</li>`).join('')}</ul>` : ''}
      </div>` : ''}

    <div class="d-sec">
      <div class="d-sec-head"><span class="d-sec-title">ข้อมูลสุขภาพ / ข้อควรระวัง</span></div>
      ${p.conditions ? `<div class="cond">⚕️ ${esc(p.conditions)}</div>` : '<div class="hint">ยังไม่มีข้อมูล — กด “ลงทะเบียน / แก้ไขข้อมูล” เพื่อเพิ่ม</div>'}
    </div>

    <div class="d-sec">
      <div class="d-sec-head"><span class="d-sec-title">ติดต่อ</span></div>
      <div class="kv">
        <div><span>ผู้ใช้อุปกรณ์</span><b>${p.phone ? esc(p.phone) : '-'}</b></div>
        <div><span>ผู้ติดต่อฉุกเฉิน</span><b>${p.emergency_contact ? esc(p.emergency_contact) : '-'}</b></div>
        ${p.address ? `<div class="full"><span>ที่อยู่ / จุดสังเกต</span><b>${esc(p.address)}</b></div>` : ''}
      </div>
      <div class="btn-row">
        ${p.emergency_phone ? `<a class="btn btn-ghost" href="${esc(telHref(p.emergency_phone))}">📞 โทรผู้ติดต่อฉุกเฉิน</a>` : ''}
        ${!openAlert && p.phone ? `<a class="btn btn-ghost" href="${esc(telHref(p.phone))}">📞 โทรผู้ใช้อุปกรณ์</a>` : ''}
      </div>
    </div>

    <div class="d-sec">
      <div class="d-sec-head">
        <span class="d-sec-title">ตำแหน่งปัจจุบัน</span>
        <span id="dOnline"></span>
      </div>
      <div class="kv">
        <div class="full"><span>พิกัด</span><b class="mono" id="dCoord">-</b></div>
        <div><span>อัปเดตล่าสุด</span><b id="dAgo">-</b></div>
        <div><span>ความแม่นยำ</span><b id="dGps">-</b></div>
        <div><span>ความเร็ว</span><b id="dSpeed">-</b></div>
        <div><span>สัญญาณ</span><b id="dSignal">-</b></div>
      </div>
      <div class="btn-row">
        <a class="btn btn-primary" id="dNav" target="_blank" rel="noopener">🧭 นำทาง Google Maps</a>
        <button class="btn btn-ghost" id="dCopy">คัดลอกพิกัด</button>
      </div>
    </div>

    ${alert ? `
      <div class="d-sec">
        <div class="d-sec-head"><span class="d-sec-title">ขั้นตอนการช่วยเหลือ</span></div>
        <ul class="steps">${timeline(alert)}</ul>
        ${openAlert ? `
          <label class="cat-change">เปลี่ยนหมวดเคสนี้
            <select id="dCat">${CAT_KEYS.map((k) => `<option value="${k}" ${k === ck ? 'selected' : ''}>${CATS[k].icon} ${esc(CATS[k].label)}</option>`).join('')}</select>
          </label>` : ''}
      </div>
      <div class="d-sec">
        <div class="d-sec-head"><span class="d-sec-title">บันทึกเหตุการณ์</span></div>
        <textarea class="note" id="dNote" maxlength="500" placeholder="เช่น โทรครั้งที่ 2 รับสาย เสียงสั่น ส่งทีม อสม. ไปดู ...">${esc(noteVal)}</textarea>
        <div class="btn-row"><button class="btn btn-ghost" id="dSaveNote">บันทึก</button></div>
      </div>` : ''}
  `;

  $('dEdit').onclick = () => openPatientForm(devId);
  if (next) $('dNext').onclick = () => advance(alert.id);
  $('dCopy').onclick = () => {
    const t = focusTarget();
    if (t) navigator.clipboard?.writeText(fmtCoord(t[0], t[1], 6)).then(() => toast('คัดลอกพิกัดแล้ว', 'ok'));
  };
  if (alert) {
    $('dSaveNote').onclick = () => api(`/api/alerts/${alert.id}/resolve`, 'POST', { status: alert.status, staff: staffName(), note: $('dNote').value })
      .then((ok) => ok && toast('บันทึกแล้ว', 'ok'));
    el.querySelectorAll('[data-cb]').forEach((b) => b.onclick = () => logCallback(alert.id, b.dataset.cb));
    if ($('dCat')) $('dCat').onchange = (e) => api(`/api/alerts/${alert.id}/resolve`, 'POST', { status: alert.status, category: e.target.value })
      .then((ok) => ok && toast(`เปลี่ยนเป็นหมวด ${CATS[e.target.value].label}`, 'ok'));
  }
  updateDetailLive();
}

function timeline(a) {
  const byStatus = {};
  for (const h of a.history || []) byStatus[h.status] = h;
  const steps = [
    ['ACTIVE', 'ได้รับแจ้งเหตุ', { at: a.received_at }],
    ['ACKNOWLEDGED', 'รับเรื่อง', byStatus.ACKNOWLEDGED],
    ['DISPATCHED', 'ส่งทีมช่วยเหลือ', byStatus.DISPATCHED],
    ['RESOLVED', 'ปิดเหตุ', byStatus.RESOLVED],
  ];
  const order = ['ACTIVE', 'ACKNOWLEDGED', 'DISPATCHED', 'RESOLVED'];
  const cur = order.indexOf(a.status);
  return steps.map(([key, label, info], i) => {
    const cls = i <= cur ? 'done' : i === cur + 1 ? 'now' : '';
    const sub = info?.at ? `${tTime(info.at)}${info.staff ? ` · ${esc(info.staff)}` : ''}` : i === cur + 1 ? 'รอดำเนินการ' : '';
    return `<li class="${cls}">${label}${sub ? `<small>${sub}</small>` : ''}</li>`;
  }).join('');
}

// อัปเดตเฉพาะช่องตำแหน่ง (ไม่ล้างช่องบันทึกที่กำลังพิมพ์)
function updateDetailLive() {
  if (!$('dCoord')) return;
  const devId = deviceIdOfSel();
  const d = state.devices.get(devId)?.data;
  const alert = state.sel?.type === 'alert' ? state.alerts.find((a) => a.id === state.sel.id) : null;
  const t = focusTarget();
  if (t) {
    $('dCoord').textContent = fmtCoord(t[0], t[1], 6);
    $('dNav').href = gmapsDir(t[0], t[1]);
  }
  if (!d) {
    $('dOnline').innerHTML = '<span class="status offline">ไม่มีสัญญาณ</span>';
    $('dAgo').textContent = alert ? `จุดแจ้งเหตุ ${tTime(alert.received_at)}` : '-';
    $('dGps').textContent = alert ? (alert.gps_fix ? 'GPS จริง' : 'โดยประมาณ') : '-';
    $('dSpeed').textContent = '-';
    $('dSignal').textContent = '-';
    return;
  }
  $('dOnline').innerHTML = d.online ? '<span class="status online">ออนไลน์</span>' : '<span class="status offline">ขาดการเชื่อมต่อ</span>';
  $('dAgo').dataset.ago = d.last_seen_ms;
  $('dAgo').textContent = ago(now() - d.last_seen_ms);
  $('dGps').innerHTML = d.gps_fix
    ? `<span class="status real">GPS จริง</span> <small class="muted">${d.satellites} ดวง</small>`
    : `<span class="status sim">โดยประมาณ</span> <small class="muted">ดาวเทียม ${d.sats_in_view || 0}</small>`;
  $('dSpeed').textContent = `${Number(d.speed_kmh || 0).toFixed(1)} กม./ชม.`;
  $('dSignal').textContent = d.rssi != null ? `WiFi ${d.rssi} dBm` : '-';
}

// ------------------------------------------------------------------------------
// เปลี่ยนสถานะเหตุ / บันทึกการโทรกลับ
// ------------------------------------------------------------------------------
async function logCallback(id, result) {
  const r = await api(`/api/alerts/${id}/callback`, 'POST', { result, staff: staffName() });
  if (r) toast(`บันทึกการโทร: ${CALLBACK_TH[result].label}`, 'ok');
}

async function advance(id) {
  const a = state.alerts.find((x) => x.id === id);
  const next = a && NEXT_STEP[a.status];
  if (!next) return;
  if (!staffName()) {
    $('staffName').classList.add('need');
    toast('กรุณาใส่ชื่อเจ้าหน้าที่เวรด้านบน เพื่อบันทึกผู้รับผิดชอบเหตุ', 'warn');
  }
  const who = esc(nameOf(a.device_id));
  const cat = CATS[catOfAlert(a)];
  const body = { status: next.to, staff: staffName() };

  if (next.to === 'DISPATCHED') {
    const cbs = a.callbacks || [];
    const ok = await confirmDialog({
      title: `ส่งทีมช่วยเหลือ — เหตุ #${id}`,
      html: `<p>ยืนยันว่า<b>ส่งทีม / ประสานหน่วยงาน</b>ไปหา <b>${who}</b> (${esc(cat.label)}) แล้ว</p>
             <p class="${cbs.length ? 'muted' : 'warn-txt'}">${cbs.length ? `โทรกลับยืนยันแล้ว ${cbs.length} ครั้ง` : 'ยังไม่ได้บันทึกการโทรกลับยืนยันเหตุ'}</p>`,
      ok: 'ยืนยันส่งทีม', cls: 'btn-warn',
    });
    if (!ok) return;
  }
  if (next.to === 'RESOLVED') {
    const res = await confirmDialog({
      title: `ปิดเหตุ #${id}`,
      html: `<p>ปิดเหตุของ <b>${who}</b> — เลือกผลการดำเนินการ</p>
             <div class="radio-list">${Object.entries(RESOLUTION_TH).map(([k, v]) =>
               `<label><input type="radio" name="resolution" value="${k}"> ${esc(v)}</label>`).join('')}</div>`,
      ok: 'ยืนยันปิดเหตุ', cls: 'btn-success',
      validate: (v) => (!v.resolution ? 'กรุณาเลือกผลการดำเนินการ' : null),
    });
    if (!res) return;
    body.resolution = res.resolution;
  }
  if (await api(`/api/alerts/${id}/resolve`, 'POST', body)) toast(`เหตุ #${id}: ${STATUS_TH[next.to]}`, 'ok');
}

// ------------------------------------------------------------------------------
// เสียงเตือน (ไซเรนดัง) + แจ้งเตือนของเบราว์เซอร์
// ------------------------------------------------------------------------------
let audioCtx = null, master = null, siren = null, reminderTimer = null, modalAlertId = null;

function unlockAudio() {
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const comp = audioCtx.createDynamicsCompressor();
      master = audioCtx.createGain();
      master.gain.value = 0.9;
      master.connect(comp).connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().then(() => { if (!$('sosModal').hidden && !siren) updateSiren(); });
    }
    $('btnSound').textContent = '🔊 เสียงเตือนพร้อม';
    $('btnSound').classList.add('on');
  } catch { /* เบราว์เซอร์ไม่รองรับ */ }
}
document.addEventListener('pointerdown', unlockAudio, { once: true });
$('btnSound').onclick = () => {
  unlockAudio();
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  playBurst('yelp', 1.2);
};

// เสียงไซเรน 2 แบบ: wail (ขึ้นลงช้า) / yelp (เร็ว เร่งด่วน) — ใช้ 2 oscillator ให้เสียงหนาและดัง
function makeSiren(kind) {
  if (!audioCtx || audioCtx.state !== 'running') return null;
  const g = audioCtx.createGain();
  g.gain.value = 0.0001;
  g.gain.exponentialRampToValueAtTime(0.5, audioCtx.currentTime + 0.05);
  g.connect(master);
  const oscs = ['sawtooth', 'square'].map((type, i) => {
    const o = audioCtx.createOscillator();
    o.type = type;
    o.detune.value = i ? 7 : 0;
    o.connect(g);
    o.start();
    return o;
  });
  const [lo, hi, period] = kind === 'yelp' ? [700, 1600, 0.28] : [600, 1450, 1.6];
  let t = audioCtx.currentTime;
  const schedule = () => {
    for (let k = 0; k < 6; k++) {
      for (const o of oscs) {
        o.frequency.setValueAtTime(lo, t);
        o.frequency.linearRampToValueAtTime(hi, t + period / 2);
        o.frequency.linearRampToValueAtTime(lo, t + period);
      }
      t += period;
    }
  };
  schedule();
  const timer = setInterval(() => { if (t - audioCtx.currentTime < period * 3) schedule(); }, 200);
  return {
    stop() {
      clearInterval(timer);
      g.gain.cancelScheduledValues(audioCtx.currentTime);
      g.gain.setValueAtTime(g.gain.value, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.1);
      oscs.forEach((o) => o.stop(audioCtx.currentTime + 0.12));
    },
  };
}
function playBurst(kind, seconds) {
  const s = makeSiren(kind);
  if (s) setTimeout(() => s.stop(), seconds * 1000);
}

// ดังต่อเนื่องเมื่อมีหน้าต่างแจ้งเหตุ / เตือนซ้ำทุก 8 วิ ถ้ายังมีเหตุรอรับเรื่อง
function updateSiren() {
  const modalOpen = !$('sosModal').hidden;
  const pending = state.alerts.filter((a) => a.status === 'ACTIVE');
  clearInterval(reminderTimer);
  reminderTimer = null;
  if (siren) { siren.stop(); siren = null; }
  if (modalOpen) {
    const a = state.alerts.find((x) => x.id === modalAlertId);
    const urgent = a && ['VIOLENCE', 'PSYCH', 'MEDICAL'].includes(catOfAlert(a));
    siren = makeSiren(urgent ? 'yelp' : 'wail');
  } else if (pending.length) {
    reminderTimer = setInterval(() => playBurst('yelp', 1.2), 8000);
  }
}

function notifyBrowser(a) {
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  const c = CATS[catOfAlert(a)];
  const n = new Notification(`🚨 SOS ${c.label}: ${nameOf(a.device_id)}`, { body: `เหตุ #${a.id} — กดเพื่อเปิดหน้าศูนย์รับแจ้งเหตุ`, requireInteraction: true });
  n.onclick = () => { window.focus(); n.close(); };
}

function showNextSosModal() {
  const pending = state.alerts
    .filter((a) => a.status === 'ACTIVE' && !state.dismissed.has(a.id))
    .sort((a, b) => new Date(a.received_at) - new Date(b.received_at));
  if (!pending.length) {
    $('sosModal').hidden = true;
    modalAlertId = null;
    updateSiren();
    return;
  }
  const a = pending[0];
  const p = patientOf(a.device_id);
  const ck = catOfAlert(a);
  const c = CATS[ck];
  const changed = modalAlertId !== a.id;
  modalAlertId = a.id;
  $('sosModal').querySelector('.modal-sos').style.setProperty('--cc', c.color);
  $('sosTitle').textContent = `แจ้งเหตุใหม่ · ${c.label}`;
  $('sosCat').innerHTML = catBadge(ck);
  $('sosName').textContent = nameOf(a.device_id);
  $('sosSub').textContent = [p.age && `อายุ ${p.age} ปี`, p.blood_type && `กรุ๊ปเลือด ${p.blood_type}`, `อุปกรณ์ ${a.device_id}`].filter(Boolean).join(' · ');
  $('sosTime').textContent = tTime(a.received_at);
  $('sosWait').dataset.since = new Date(a.received_at).getTime();
  $('sosWait').textContent = elapsed(now() - new Date(a.received_at));
  $('sosLoc').textContent = a.gps_fix ? 'GPS จริง' : 'โดยประมาณ';
  $('sosCond').hidden = !p.conditions;
  $('sosCond').innerHTML = p.conditions ? `<div class="cond">⚕️ ${esc(p.conditions)}</div>` : '';
  $('sosProto').innerHTML = `<b>ขั้นแรก:</b> ${esc(c.proto[0])}`;
  $('sosMore').textContent = pending.length > 1 ? `รออีก ${pending.length - 1} เหตุ` : '';
  $('sosModal').hidden = false;
  if (changed) updateSiren();
}
$('sosAccept').onclick = async () => {
  const id = modalAlertId;
  state.dismissed.add(id);
  select({ type: 'alert', id }, true);
  showNextSosModal();
  await advance(id);
};
$('sosLater').onclick = () => { state.dismissed.add(modalAlertId); showNextSosModal(); };

$('btnTest').onclick = async () => {
  const devId = deviceIdOfSel() || [...state.devices.keys()][0];
  const d = state.devices.get(devId)?.data;
  const [lat, lng] = d ? [d.latitude, d.longitude] : DEFAULT_CENTER;
  const body = { device_id: devId || 'ทดสอบระบบ', alert_type: 'SOS_TEST', latitude: lat, longitude: lng, gps_fix: d ? d.gps_fix : false, notes: 'ทดสอบจากหน้าเว็บ' };
  if (state.cat !== 'ALL') body.category = state.cat;
  await api('/api/alert', 'POST', body);
};

// ------------------------------------------------------------------------------
// ฟอร์มลงทะเบียนผู้ใช้อุปกรณ์ (ต้องมีความยินยอม)
// ------------------------------------------------------------------------------
let formDeviceId = null;
$('pfCats').innerHTML = CAT_KEYS.map((k) => `
  <label class="cat-opt" style="--cc:${CATS[k].color};--cs:${CATS[k].soft}">
    <input type="radio" name="category" value="${k}" required>
    <span>${CATS[k].icon} ${esc(CATS[k].label)}</span>
  </label>`).join('');

function openPatientForm(devId) {
  formDeviceId = devId;
  const p = patientOf(devId);
  const f = $('patientForm');
  for (const el of f.elements) {
    if (!el.name) continue;
    if (el.type === 'radio') el.checked = el.value === (p.category || '');
    else if (el.type === 'checkbox') el.checked = p[el.name] === 'yes';
    else el.value = p[el.name] || '';
  }
  if (!f.elements.consent_date.value) f.elements.consent_date.value = new Date().toISOString().slice(0, 10);
  if (!f.elements.consent_witness.value) f.elements.consent_witness.value = staffName();
  $('pfDevice').textContent = `อุปกรณ์ ${devId}`;
  $('patientModal').hidden = false;
  f.elements.patient_name.focus();
}
$('pfCancel').onclick = () => { $('patientModal').hidden = true; };
$('patientForm').onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  if (data.consent !== 'yes') { toast('ต้องได้รับความยินยอมก่อนบันทึก', 'warn'); return; }
  const r = await api(`/api/patients/${encodeURIComponent(formDeviceId)}`, 'PUT', data);
  if (r) {
    $('patientModal').hidden = true;
    toast('บันทึกข้อมูลแล้ว', 'ok');
  }
};
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('patientModal').hidden) $('patientModal').hidden = true;
  else if (!$('confirmModal').hidden) $('cfCancel').click();
});

// ------------------------------------------------------------------------------
// WebSocket
// ------------------------------------------------------------------------------
function renderAll() {
  renderKpis();
  renderCats();
  renderIncidents();
  renderPatients();
  renderSosMarkers();
  renderOfflineBar();
  renderDetail();
}

const handlers = {
  INIT_STATE(m) {
    state.serverOffset = (m.server_time || Date.now()) - Date.now();
    for (const d of state.devices.values()) { map.removeLayer(d.marker); map.removeLayer(d.trail); }
    state.devices.clear();
    state.offline.clear();
    state.patients = m.patients || {};
    for (const d of m.devices || []) {
      upsertDevice(d, d.trail);
      if (!d.online) state.offline.set(d.device_id, d.last_seen_ms || Date.now());
    }
    state.alerts = m.alerts || [];
    if (state.sel?.type === 'alert' && !state.alerts.some((a) => a.id === state.sel.id)) state.sel = null;
    if (!state.sel) {
      const open = state.alerts.find((a) => a.status !== 'RESOLVED');
      if (open) state.sel = { type: 'alert', id: open.id };
      else if (state.devices.size) state.sel = { type: 'device', id: [...state.devices.keys()][0] };
    }
    renderAll();
    showNextSosModal();
  },
  POSITION(m) {
    const dev = upsertDevice(m.device);
    if (m.point) {
      const pts = dev.trail.getLatLngs();
      const last = pts[pts.length - 1];
      if (!last || map.distance(last, [m.point[0], m.point[1]]) >= 1.5) dev.trail.addLatLng([m.point[0], m.point[1]]);
      if (pts.length > 600) dev.trail.setLatLngs(pts.slice(-600));
    }
    if (!state.sel) { state.sel = { type: 'device', id: m.device.device_id }; renderDetail(); }
    if (deviceIdOfSel() === m.device.device_id) {
      updateDetailLive();
      if (state.follow) focusMap();
    }
    if (m.device.packets === 1) { renderPatients(); renderKpis(); renderCats(); }
  },
  DEVICE_STATUS(m) {
    const dev = state.devices.get(m.device_id);
    if (!dev) return;
    dev.data.online = m.online;
    dev.iconKey = '';
    dev.marker.setIcon(markerIcon(dev.data));
    if (m.online) {
      state.offline.delete(m.device_id);
      toast(`${nameOf(m.device_id)}: อุปกรณ์กลับมาออนไลน์`, 'ok');
    } else {
      state.offline.set(m.device_id, Date.now());
      const serious = catOfDevice(m.device_id) === 'VIOLENCE' || state.alerts.some((a) => a.device_id === m.device_id && a.status !== 'RESOLVED');
      if (serious) playBurst('yelp', 1.5);
    }
    renderPatients();
    renderKpis();
    renderIncidents();
    renderOfflineBar();
    updateDetailLive();
  },
  NEW_ALERT(m) {
    state.alerts.unshift(m.alert);
    if (!state.sel || state.sel.type === 'device') state.sel = { type: 'alert', id: m.alert.id };
    renderAll();
    showNextSosModal();
    notifyBrowser(m.alert);
  },
  ALERT_UPDATED(m) {
    const i = state.alerts.findIndex((a) => a.id === m.alert.id);
    if (i >= 0) state.alerts[i] = m.alert; else state.alerts.unshift(m.alert);
    const noteFocused = document.activeElement?.id === 'dNote';
    renderKpis();
    renderCats();
    renderIncidents();
    renderSosMarkers();
    renderOfflineBar();
    if (!noteFocused) renderDetail();
    showNextSosModal();
  },
  PATIENT_UPDATED(m) {
    state.patients[m.device_id] = m.patient;
    refreshLabels();
    renderAll();
  },
  SYSTEM_RESET() {
    state.alerts = [];
    state.dismissed.clear();
    if (state.sel?.type === 'alert') state.sel = null;
    for (const d of state.devices.values()) d.trail.setLatLngs([d.marker.getLatLng()]);
    renderAll();
    showNextSosModal();
  },
};

let ws, retry = 0;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { retry = 0; setConn(true); };
  ws.onclose = () => { setConn(false); setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000)); };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    handlers[m.type]?.(m);
  };
}
function setConn(ok) {
  $('conn').className = `conn ${ok ? 'ok' : 'bad'}`;
  $('connText').textContent = ok ? 'เชื่อมต่อระบบแล้ว' : 'ขาดการเชื่อมต่อ กำลังเชื่อมใหม่';
}

// นาฬิกา + ตัวจับเวลา
function tick() {
  const d = new Date();
  $('clockTime').textContent = d.toLocaleTimeString('th-TH', { hour12: false });
  $('clockDate').textContent = d.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const t = now();
  document.querySelectorAll('[data-since]').forEach((el) => { el.textContent = elapsed(t - Number(el.dataset.since)); });
  const agoEl = $('dAgo');
  if (agoEl?.dataset.ago) agoEl.textContent = ago(t - Number(agoEl.dataset.ago));
}
setInterval(tick, 1000);
tick();
connect();
