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
const DISABILITY_TYPES = ['การเห็น', 'การได้ยิน/สื่อความหมาย', 'การเคลื่อนไหว/ร่างกาย', 'จิตใจ/พฤติกรรม', 'สติปัญญา', 'การเรียนรู้', 'ออทิสติก'];

const state = {
  devices: new Map(),     // id -> { data, marker, trailCoords, anim, iconKey }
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
  me: null,               // บัญชีที่เข้าสู่ระบบ
  testCat: 'VIOLENCE',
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
const staffName = () => state.me?.name || '';
const testTag = (x) => (x?.test || x?.alert_type === 'SOS_TEST' ? '<span class="test-tag">ทดสอบ</span>' : '');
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
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { location.replace('/login.html'); return null; }
    if (!r.ok) { toast(j.error || 'บันทึกไม่สำเร็จ', 'err'); return null; }
    return j;
  } catch {
    toast('บันทึกไม่สำเร็จ ตรวจสอบการเชื่อมต่อเซิร์ฟเวอร์', 'err');
    return null;
  }
}

// ------------------------------------------------------------------------------
// บัญชีผู้ใช้ (เมนูมุมขวาบน)
// ------------------------------------------------------------------------------
const ROLE_TH = { admin: 'ผู้ดูแลระบบ', staff: 'เจ้าหน้าที่' };
function setMe(user) {
  state.me = user;
  $('meName').textContent = user.name;
  $('meRole').textContent = `${ROLE_TH[user.role] || user.role} · ${user.username}`;
  $('meAvatar').textContent = initials(user.name);
  $('mUsers').hidden = user.role !== 'admin';
  $('mKeys').hidden = user.role !== 'admin';
}
const openModal = (id) => { $('userMenu').open = false; $(id).hidden = false; };
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-close]');
  if (c) $(c.dataset.close).hidden = true;
  if (!e.target.closest('#userMenu')) $('userMenu').open = false;
});
$('mHelp').onclick = () => openModal('helpModal');
$('mPassword').onclick = () => { $('pwForm').reset(); openModal('pwModal'); $('pwForm').old_password.focus(); };
$('mUsers').onclick = () => { openModal('usersModal'); loadUsers(); };
$('mKeys').onclick = () => { openModal('keysModal'); loadKeys(); };
$('mLogout').onclick = async () => {
  const ok = await confirmDialog({ title: 'ออกจากระบบ', html: '<p>ต้องการออกจากระบบใช่ไหม?</p><p class="muted">หลังออกจากระบบ เครื่องนี้จะไม่ได้รับเสียงเตือนเหตุใหม่</p>', ok: 'ออกจากระบบ', cls: 'btn-danger' });
  if (!ok) return;
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.replace('/login.html');
};
$('pwForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.new_password.value !== f.new_password2.value) { toast('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน', 'warn'); return; }
  if (await api('/api/auth/password', 'POST', { old_password: f.old_password.value, new_password: f.new_password.value })) {
    $('pwModal').hidden = true;
    toast('เปลี่ยนรหัสผ่านแล้ว', 'ok');
  }
};

// จัดการบัญชี (ผู้ดูแลระบบ)
async function loadUsers() {
  const r = await api('/api/users', 'GET');
  if (!r) return;
  $('userList').innerHTML = r.users.map((u) => `
    <div class="user-row ${u.active ? '' : 'off'}">
      <span class="user-avatar sm">${esc(initials(u.name))}</span>
      <div class="user-info">
        <b>${esc(u.name)} ${u.username === state.me.username ? '<span class="muted small">(คุณ)</span>' : ''}</b>
        <small>${esc(u.username)} · ${u.last_login ? `เข้าล่าสุด ${esc(tDateTime(u.last_login))}` : 'ยังไม่เคยเข้าใช้'}</small>
      </div>
      <span class="role-tag ${u.role}">${ROLE_TH[u.role]}</span>
      ${u.active ? '' : '<span class="status offline">ปิดใช้งาน</span>'}
      <span class="user-acts">
        <button class="btn btn-sm btn-ghost" data-upw="${esc(u.username)}">ตั้งรหัสใหม่</button>
        ${u.username === state.me.username ? '' : `
          <button class="btn btn-sm btn-ghost" data-urole="${esc(u.username)}" data-to="${u.role === 'admin' ? 'staff' : 'admin'}">${u.role === 'admin' ? 'ลดเป็นเจ้าหน้าที่' : 'ตั้งเป็นผู้ดูแล'}</button>
          <button class="btn btn-sm ${u.active ? 'btn-ghost danger-txt' : 'btn-success'}" data-uact="${esc(u.username)}" data-to="${!u.active}">${u.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</button>`}
      </span>
    </div>`).join('');
}
$('userList').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.upw) {
    const v = await confirmDialog({
      title: `ตั้งรหัสผ่านใหม่ — ${b.dataset.upw}`,
      html: '<label class="cf-field">รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)<input name="password" type="text" minlength="8" autocomplete="new-password"></label><p class="muted small">แจ้งรหัสนี้ให้เจ้าหน้าที่ แล้วให้เปลี่ยนเองหลังเข้าสู่ระบบ</p>',
      ok: 'บันทึก', validate: (x) => (x.password.length < 8 ? 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร' : null),
    });
    if (v && await api(`/api/users/${encodeURIComponent(b.dataset.upw)}`, 'PATCH', { password: v.password })) toast('ตั้งรหัสผ่านใหม่แล้ว', 'ok');
  } else if (b.dataset.urole) {
    if (await api(`/api/users/${encodeURIComponent(b.dataset.urole)}`, 'PATCH', { role: b.dataset.to })) toast('เปลี่ยนสิทธิ์แล้ว', 'ok');
  } else if (b.dataset.uact) {
    if (await api(`/api/users/${encodeURIComponent(b.dataset.uact)}`, 'PATCH', { active: b.dataset.to === 'true' })) toast('บันทึกแล้ว', 'ok');
  }
  loadUsers();
});
$('userForm').onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  if (await api('/api/users', 'POST', data)) {
    toast(`เพิ่มบัญชี ${data.username} แล้ว`, 'ok');
    e.target.reset();
    loadUsers();
  }
};

// API key ของอุปกรณ์ (ผู้ดูแลระบบ)
async function loadKeys() {
  const r = await api('/api/keys', 'GET');
  if (!r) return;
  $('keyEnforce').className = `key-note ${r.enforced ? 'on' : 'off'}`;
  $('keyEnforce').innerHTML = r.enforced
    ? '🔒 <b>เปิดการป้องกันอยู่</b> — อุปกรณ์ต้องแนบ API key ที่ถูกต้องจึงจะส่งข้อมูลเข้าได้'
    : '🔓 <b>ยังไม่ได้ป้องกัน</b> — ตอนนี้รับข้อมูลจากทุกอุปกรณ์ในเครือข่าย เมื่อสร้างคีย์แรก ระบบจะเริ่มบังคับให้ใช้คีย์';
  $('keyList').innerHTML = r.keys.length ? r.keys.map((k) => `
    <div class="key-row ${k.active ? '' : 'off'}">
      <span class="key-ic">🔑</span>
      <div class="key-info">
        <b>${esc(k.label)}</b>
        <small><code>${esc(k.prefix)}…</code>${k.device_id ? ` · ผูกกับ ${esc(k.device_id)}` : ' · ใช้ได้ทุกกล่อง'} · ${k.last_used ? `ใช้ล่าสุด ${esc(tDateTime(k.last_used))}` : 'ยังไม่เคยใช้'}</small>
      </div>
      ${k.active ? '' : '<span class="status offline">ยกเลิกแล้ว</span>'}
      <span class="user-acts">
        <button class="btn btn-sm ${k.active ? 'btn-ghost danger-txt' : 'btn-success'}" data-ktoggle="${esc(k.id)}" data-to="${!k.active}">${k.active ? 'ยกเลิกคีย์' : 'เปิดใช้อีกครั้ง'}</button>
        <button class="btn btn-sm btn-ghost danger-txt" data-kdel="${esc(k.id)}">ลบ</button>
      </span>
    </div>`).join('') : '<div class="hint">ยังไม่มีคีย์ — สร้างคีย์ด้านล่างเพื่อเริ่มป้องกันช่องรับข้อมูล</div>';
}
$('keyList').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.ktoggle) {
    if (await api(`/api/keys/${b.dataset.ktoggle}`, 'PATCH', { active: b.dataset.to === 'true' })) toast('บันทึกแล้ว', 'ok');
  } else if (b.dataset.kdel) {
    const ok = await confirmDialog({ title: 'ลบคีย์', html: '<p>ลบคีย์นี้ถาวร อุปกรณ์ที่ใช้คีย์นี้จะส่งข้อมูลไม่ได้ทันที</p>', ok: 'ลบคีย์', cls: 'btn-danger' });
    if (ok && await api(`/api/keys/${b.dataset.kdel}`, 'DELETE', {})) toast('ลบคีย์แล้ว', 'ok');
  }
  loadKeys();
});
$('keyForm').onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  const r = await api('/api/keys', 'POST', data);
  if (!r) return;
  e.target.reset();
  $('newKeyValue').textContent = r.api_key;
  $('keyExample').textContent = `x-api-key: ${r.api_key}`;
  openModal('keysModal');   // ปิดเมนูที่อาจค้าง
  $('newKeyModal').hidden = false;
  loadKeys();
};
$('newKeyCopy').onclick = () => {
  navigator.clipboard?.writeText($('newKeyValue').textContent).then(() => toast('คัดลอกคีย์แล้ว', 'ok'));
};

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
    ($('cfBody').querySelector('input:not([type=radio])') || $('cfOk')).focus();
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
// พิกัด: MapLibre ใช้ [lng,lat] ส่วนข้อมูลของเราเป็น lat/lng — แปลงที่ขอบเขตด้วย LL()
const LL = (lat, lng) => [lng, lat];
function el(html) { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; }
function distM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
// กลุ่มหมุด HTML (MapLibre ไม่มี layerGroup)
function markerGroup() {
  const arr = []; let on = false, _map = null;
  return {
    add(m) { arr.push(m); if (on && _map) m.addTo(_map); },
    addTo(mp) { _map = mp; on = true; arr.forEach((m) => m.addTo(mp)); return this; },
    remove() { on = false; arr.forEach((m) => m.remove()); },
    clear() { arr.forEach((m) => m.remove()); arr.length = 0; },
    get markers() { return arr; },
  };
}

const STREET_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const SAT_STYLE = { version: 8, sources: { sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, attribution: '© Esri' } }, layers: [{ id: 'sat', type: 'raster', source: 'sat' }] };
let currentStyle = 'road';
const map = new maplibregl.Map({ container: 'map', style: STREET_STYLE, center: LL(...DEFAULT_CENTER), zoom: 15 });
map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-left');
const sosLayer = markerGroup().addTo(map);
const facLayer = markerGroup().addTo(map);
map.on('dragstart', () => setFollow(false));

// เส้นทางอุปกรณ์ทั้งหมดใน source เดียว (ต้องเพิ่มใหม่ทุกครั้งหลัง setStyle เพราะ setStyle ล้าง source/layer)
function addCustomLayers() {
  if (!map.getSource('device-trails')) {
    map.addSource('device-trails', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'device-trails-line', type: 'line', source: 'device-trails', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#1d5fbf', 'line-width': 3, 'line-opacity': 0.55 } });
  }
  // ---- Step 2: เลเยอร์ 3D (เพิ่มใหม่ทุกครั้งหลัง setStyle) ----
  const vis = is3D ? 'visible' : 'none';
  if (!map.getSource('terrain-dem')) {
    map.addSource('terrain-dem', { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Terrain: Terrarium / AWS' });
  }
  const firstSymbol = (map.getStyle().layers || []).find((l) => l.type === 'symbol');
  const beforeId = firstSymbol ? firstSymbol.id : undefined;
  if (!map.getLayer('hillshade')) {
    map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'terrain-dem', layout: { visibility: vis } }, beforeId);
  }
  if (!map.getSource('village-3d')) {
    map.addSource('village-3d', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  }
  if (!map.getLayer('village-3d-extrusion')) {
    map.addLayer({ id: 'village-3d-extrusion', type: 'fill-extrusion', source: 'village-3d', layout: { visibility: vis }, paint: { 'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': 0.95, 'fill-extrusion-vertical-gradient': true } });
  }
  buildVillage3D();
  apply3DVisibility();
  if (is3D) map.setTerrain({ source: 'terrain-dem', exaggeration: 1.3 });
  if (!map.getSource('dispatch-line')) {
    map.addSource('dispatch-line', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  }
  if (!map.getLayer('dispatch-line-layer')) {
    map.addLayer({ id: 'dispatch-line-layer', type: 'line', source: 'dispatch-line', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#dc2626', 'line-width': 2.5, 'line-opacity': 0.8, 'line-dasharray': [2, 2] } });
  }
  updateTrails();
  updateDispatchLine();
}
// ---- ส่งหน่วยใกล้สุด (คำนวณฝั่งเบราว์เซอร์ ไม่เรียก API ภายนอก) ----
function nearestFacilities(lat, lng) {
  const hospitals = [], police = [];
  for (const f of (window.FACILITIES || [])) {
    const fl = Number(f.lat), fg = Number(f.lng);
    if (!Number.isFinite(fl) || !Number.isFinite(fg)) continue;
    const m = distM(LL(lat, lng), LL(fl, fg));
    const item = { name: f.name, phone: f.phone, type: f.type, lat: fl, lng: fg, km: m / 1000 };
    if (f.type === 'hospital') hospitals.push(item);
    else if (f.type === 'police') police.push(item);
  }
  hospitals.sort((a, b) => a.km - b.km);
  police.sort((a, b) => a.km - b.km);
  return { hospitals, police };
}
const mapsDir = (oLat, oLng, dLat, dLng) => 'https://www.google.com/maps/dir/?api=1&origin=' + oLat + ',' + oLng + '&destination=' + dLat + ',' + dLng;
function updateDispatchLine() {
  const src = map.getSource('dispatch-line');
  if (!src) return;
  const empty = { type: 'FeatureCollection', features: [] };
  const loc = state.sel ? focusTarget() : null;
  const h = loc && Number.isFinite(loc[0]) && Number.isFinite(loc[1]) ? nearestFacilities(loc[0], loc[1]).hospitals[0] : null;
  if (!h) { src.setData(empty); return; }
  src.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [LL(loc[0], loc[1]), LL(h.lat, h.lng)] } }] });
}
let is3D = false;
let viewPitch = 0, viewBearing = 0;  // มุมกล้องที่ตั้งใจ (3D/ผู้ใช้หมุนเอง) ให้ follow เคารพ ไม่รีเซ็ตตอน re-center
let village3DHouses = [];
const V3D_COLORS = { general: '#2563eb', homebound: '#d97706', bedbound: '#dc2626', chronic: '#9333ea', disabled: '#0891b2', osm: '#16a34a', community: '#64748b' };  // ตรงกับ VillageModel.CATEGORIES
const V3D_HEIGHT = { general: 10, homebound: 11, bedbound: 12, chronic: 12, disabled: 13, osm: 14, community: 9 };
// ---- ตัวช่วยสร้างโมเดลบ้าน 3D (ลาน + ตัวบ้าน + หลังคา) จากพิกัดจุด ----
// สี่เหลี่ยมหมุนได้รอบจุดศูนย์กลาง (ขนาดเป็นเมตร)
function rectPolygon(lat, lng, wMeters, dMeters, angleRad) {
  const mLat = 1 / 111320, mLng = 1 / (111320 * Math.cos(lat * Math.PI / 180));
  const hw = wMeters / 2, hd = dMeters / 2;
  const cos = Math.cos(angleRad), sin = Math.sin(angleRad);
  const ring = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([x, y]) =>
    [lng + (x * cos - y * sin) * mLng, lat + (x * sin + y * cos) * mLat]);
  ring.push(ring[0]);
  return [ring];
}
// สุ่มแบบคงที่จาก key เดิม → บ้านหลังเดิมหน้าตาเหมือนเดิมทุกครั้ง (0..1)
function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < String(str).length; i++) { h ^= String(str).charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
// ทำสีให้เข้มขึ้น (f<1) สำหรับหลังคา
function shade(hex, f) {
  const n = parseInt(String(hex).slice(1), 16);
  const r = Math.min(255, Math.round(((n >> 16) & 255) * f));
  const g = Math.min(255, Math.round(((n >> 8) & 255) * f));
  const b = Math.min(255, Math.round((n & 255) * f));
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}
function buildVillage3D() {
  const src = map.getSource('village-3d');
  if (!src) return;
  const features = [];
  for (const h of village3DHouses) {
    const lat = Number(h.lat), lng = Number(h.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const cat = V3D_COLORS[h.category] ? h.category : 'general';
    const col = V3D_COLORS[cat];
    const key = h.id || h.house_no || `${lat},${lng}`;
    const s1 = hash01(key), s2 = hash01(key + '#r');
    const ang = s1 * Math.PI;                       // หมุนบ้าน 0–180°
    const w = 7 + s1 * 3;                            // กว้าง 7–10 ม.
    const d = 6 + s2 * 3;                            // ลึก 6–9 ม.
    const wallH = (V3D_HEIGHT[cat] || 10) * 0.5 + 2 + s2 * 1.5;  // ผนังสูง ~5–8 ม.
    const eaveH = wallH + 1.3;                        // ชายคา (ชั้นหลังคาล่าง กว้าง)
    const ridgeH = eaveH + 2 + s1 * 1.3;             // สันหลังคา (ชั้นบน แคบ) → ทรงจั่ว
    const wallCol = s2 > 0.5 ? '#f2ede4' : '#e8dfce'; // ผนังสลับเฉดเล็กน้อย
    // 1) ลานบ้าน/พื้น (เตี้ย ๆ กว้างกว่าตัวบ้าน)
    features.push({ type: 'Feature', properties: { base: 0, height: 0.4, color: '#d7d0c0' },
      geometry: { type: 'Polygon', coordinates: rectPolygon(lat, lng, w + 5, d + 5, ang) } });
    // 2) ตัวบ้าน/ผนัง
    features.push({ type: 'Feature', properties: { base: 0.4, height: wallH, color: wallCol },
      geometry: { type: 'Polygon', coordinates: rectPolygon(lat, lng, w, d, ang) } });
    // 3) ชายคา (กว้างกว่าตัวบ้าน) สีตามหมวด
    features.push({ type: 'Feature', properties: { base: wallH, height: eaveH, color: shade(col, 0.82) },
      geometry: { type: 'Polygon', coordinates: rectPolygon(lat, lng, w + 1.6, d + 1.6, ang) } });
    // 4) สันหลังคา (แคบลง สูงขึ้น) → ดูเป็นทรงจั่ว
    features.push({ type: 'Feature', properties: { base: eaveH, height: ridgeH, color: shade(col, 0.68) },
      geometry: { type: 'Polygon', coordinates: rectPolygon(lat, lng, w * 0.5, d + 1.6, ang) } });
    // 5) ต้นไม้หน้าบ้าน (บางหลัง) — ลำต้น + พุ่ม
    if (s1 > 0.3) {
      const off = w / 2 + 3;
      const ox = off * Math.cos(ang + Math.PI / 2), oy = off * Math.sin(ang + Math.PI / 2);
      const mLat = 1 / 111320, mLng = 1 / (111320 * Math.cos(lat * Math.PI / 180));
      const tLat = lat + oy * mLat, tLng = lng + ox * mLng;
      features.push({ type: 'Feature', properties: { base: 0, height: 1.6, color: '#8a5a33' },
        geometry: { type: 'Polygon', coordinates: rectPolygon(tLat, tLng, 0.9, 0.9, 0) } });
      features.push({ type: 'Feature', properties: { base: 1.4, height: 4.2 + s2 * 1.5, color: s2 > 0.5 ? '#5a8f4e' : '#6ba45a' },
        geometry: { type: 'Polygon', coordinates: rectPolygon(tLat, tLng, 3.4, 3.4, s1 * 0.8) } });
    }
  }
  src.setData({ type: 'FeatureCollection', features });
}
// จุดศูนย์กลางเฉลี่ยของบ้านทั้งหมด (ไว้บินไปดูตอนเปิด 3D)
function villageCentroid() {
  let sx = 0, sy = 0, n = 0;
  for (const h of village3DHouses) {
    const lat = Number(h.lat), lng = Number(h.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) { sx += lng; sy += lat; n++; }
  }
  return n ? [sx / n, sy / n] : null;
}
function apply3DVisibility() {
  for (const id of ['hillshade', 'village-3d-extrusion']) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', is3D ? 'visible' : 'none');
  }
}
function set3D(on) {
  is3D = !!on;
  const t = $('toggle3D'); if (t) t.checked = is3D;
  if (map.getSource('terrain-dem')) map.setTerrain(is3D ? { source: 'terrain-dem', exaggeration: 1.3 } : null);
  apply3DVisibility();
  viewPitch = is3D ? 60 : 0;
  viewBearing = is3D ? -18 : 0;
  // เปิด 3D แล้วยังไม่ได้เลือกเคส → บินไปที่หมู่บ้านให้เห็นโมเดลเลย
  const c = is3D && !state.sel ? villageCentroid() : null;
  if (c) map.easeTo({ center: c, zoom: Math.max(map.getZoom(), 17.2), pitch: viewPitch, bearing: viewBearing, duration: 900 });
  else map.easeTo({ pitch: viewPitch, bearing: viewBearing, duration: 600 });
  // ซ่อนหมุด 2D หมู่บ้านตอนเปิด 3D (บล็อก 3 มิติแทน) คืนตามสถานะ villageToggle เมื่อปิด 3D
  if (is3D) villageLayer.remove();
  else if ($('villageToggle').checked) villageLayer.addTo(map);
}
function updateTrails() {
  const src = map.getSource('device-trails');
  if (!src) return;
  const features = [];
  for (const d of state.devices.values()) {
    if (d.trailCoords && d.trailCoords.length > 1) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: d.trailCoords } });
  }
  src.setData({ type: 'FeatureCollection', features });
}
map.on('style.load', addCustomLayers);
map.on('pitchend', () => { viewPitch = map.getPitch(); });
map.on('rotateend', () => { viewBearing = map.getBearing(); });

// ------------------------------------------------------------------------------
// กันเน็ตล่ม: ถ้าโหลดแผนที่ base ออนไลน์ไม่ได้ → สลับเป็นพื้นหลังออฟไลน์อัตโนมัติ
// (หมุด SOS / สถานที่ / หมู่บ้าน ยังทำงานปกติ ไม่ค้างหน้าจอว่าง)
// ------------------------------------------------------------------------------
const OFFLINE_STYLE = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#dfe7ef' } }] };
let usingOfflineBasemap = false;
let styleEverLoaded = false;   // style แรกเคยโหลดสำเร็จหรือยัง (กันเข้าใจผิดว่า tile 404 = style ล้ม)
let basemapTimer = null;
map.on('style.load', () => { styleEverLoaded = true; });

function fallbackToOffline(reason) {
  if (usingOfflineBasemap) return;
  usingOfflineBasemap = true;
  currentStyle = 'offline';
  if (basemapTimer) { clearTimeout(basemapTimer); basemapTimer = null; }
  console.warn('[map] โหลดแผนที่ออนไลน์ไม่ได้ → ใช้โหมดออฟไลน์:', reason || '');
  try { map.setStyle(OFFLINE_STYLE, { diff: false }); } catch (_) {}
  try { toast('โหลดแผนที่ออนไลน์ไม่ได้ ใช้โหมดออฟไลน์ (หมุดยังทำงานปกติ)', 'err'); } catch (_) {}
}

// เฝ้าเฉพาะ "style แรก" ว่าขึ้นไหม — ใช้ตอนเริ่ม และตอนลองกลับมาออนไลน์
function armBasemapWatch() {
  styleEverLoaded = false;
  if (basemapTimer) clearTimeout(basemapTimer);
  // เน็ตเงียบ/ค้าง 12 วิ แล้ว style แรกยังไม่ขึ้น → ออฟไลน์
  basemapTimer = setTimeout(() => { if (!styleEverLoaded) fallbackToOffline('timeout'); }, 12000);
}
armBasemapWatch();
map.on('load', () => { if (basemapTimer) { clearTimeout(basemapTimer); basemapTimer = null; } });

// error: สนใจเฉพาะ "style แรกโหลดไม่ขึ้น" เท่านั้น — tile/source 404 ระหว่างแพน/ซูม ปล่อยผ่าน
map.on('error', (e) => {
  if (usingOfflineBasemap || styleEverLoaded) return;      // ผ่าน style แรกแล้ว = ไม่ล็อกออฟไลน์จาก tile ย่อย
  if (e && (e.sourceId || e.tile || e.source)) return;      // error ของ tile/source ไม่ถือว่า fatal
  fallbackToOffline((e && e.error && e.error.message) || 'style load error');
});

// เน็ตกลับมา → ลองโหลดแผนที่ออนไลน์ใหม่อัตโนมัติ (กู้คืนได้เอง ไม่ต้องรีเฟรช)
window.addEventListener('online', () => {
  if (!usingOfflineBasemap) return;
  usingOfflineBasemap = false;
  currentStyle = 'road';
  armBasemapWatch();
  try { map.setStyle(STREET_STYLE, { diff: false }); } catch (_) {}
  try { toast('เน็ตกลับมาแล้ว กำลังโหลดแผนที่ออนไลน์อีกครั้ง', ''); } catch (_) {}
});

// ตรวจว่าจุดอยู่ในกรอบแผนที่ที่หดเข้า insetFrac ของแต่ละด้าน (เทียบกับ Leaflet getBounds().pad(-insetFrac))
function boundsContainInset(ll, insetFrac) {
  const b = map.getBounds();
  const w = b.getWest(), e = b.getEast(), n = b.getNorth(), s = b.getSouth();
  const dx = (e - w) * insetFrac, dy = (n - s) * insetFrac;
  return ll[0] >= w + dx && ll[0] <= e - dx && ll[1] >= s + dy && ll[1] <= n - dy;
}

// ------------------------------------------------------------------------------
// สถานที่สำคัญ (โรงพยาบาล / ตำรวจ) จาก facilities.js
// ------------------------------------------------------------------------------
const FAC_TYPE = {
  hospital: { icon: '🏥', label: 'โรงพยาบาล', color: '#047857' },
  police: { icon: '🚓', label: 'สถานีตำรวจ', color: '#1d4ed8' },
};
function renderFacilities() {
  facLayer.clear();
  for (const f of (window.FACILITIES || [])) {
    const t = FAC_TYPE[f.type] || FAC_TYPE.hospital;
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng)) continue;
    const element = el(`<div class="fmark" style="--fc:${t.color}">${t.icon}</div>`);
    element.title = `${t.icon} ${f.name}`;
    const popup = new maplibregl.Popup({ offset: 16 }).setHTML(`<b>${t.icon} ${esc(f.name)}</b><br>${esc(t.label)}${f.phone ? `<br><a href="${esc(telHref(f.phone))}">📞 โทร ${esc(f.phone)}</a>` : ''}`);
    facLayer.add(new maplibregl.Marker({ element, anchor: 'center' }).setLngLat(LL(f.lat, f.lng)).setPopup(popup));
  }
}
renderFacilities();
$('facToggle').onchange = (e) => { if (e.target.checked) facLayer.addTo(map); else facLayer.remove(); };

// ------------------------------------------------------------------------------
// ครัวเรือนในหมู่บ้าน (บ้านโนนกู่) จาก /api/village ผ่านโมดูล village-model.js
// ------------------------------------------------------------------------------
let villageLayer = VillageModel.addTo(map, { data: [] });
api('/api/village', 'GET').then((houses) => {
  if (!Array.isArray(houses) || !houses.length) return;
  village3DHouses = houses;
  buildVillage3D();
  villageLayer.remove();
  villageLayer = VillageModel.addTo(map, { data: houses });
  if (!$('villageToggle').checked || is3D) villageLayer.remove();
});
$('villageToggle').onchange = (e) => { if (e.target.checked && !is3D) villageLayer.addTo(map); else villageLayer.remove(); };

function setLayer(kind, btn) {
  if (usingOfflineBasemap) { toast('อยู่ในโหมดออฟไลน์ (ไม่มีเน็ต) สลับชั้นแผนที่ไม่ได้', 'err'); return; }
  if (kind !== currentStyle) {
    currentStyle = kind;
    map.setStyle(kind === 'sat' ? SAT_STYLE : STREET_STYLE, { diff: false });  // diff:false บังคับให้ 'style.load' fire ทุกครั้ง → addCustomLayers() เพิ่ม trail กลับมา (หมุด HTML ไม่หาย)
  }
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
}
$('layerRoad').onclick = () => setLayer('road', $('layerRoad'));
$('layerSat').onclick = () => setLayer('sat', $('layerSat'));
$('followToggle').onchange = (e) => setFollow(e.target.checked);
$('toggle3D').onchange = (e) => set3D(e.target.checked);
function setFollow(on) {
  state.follow = on;
  $('followToggle').checked = on;
  if (on) focusMap();
}

$('legend').innerHTML =
  '<span><i class="lg lg-green"></i>GPS จริง</span><span><i class="lg lg-amber"></i>ตำแหน่งโดยประมาณ</span><span><i class="lg lg-grey"></i>ขาดการเชื่อมต่อ</span>' +
  '<span class="lg-sep">จุดแจ้งเหตุ:</span>' +
  CAT_KEYS.map((k) => `<span><i class="lg" style="background:${CATS[k].color}"></i>${esc(CATS[k].label)}</span>`).join('') +
  '<span class="lg-sep">สถานที่:</span><span>🏥 โรงพยาบาล</span><span>🚓 ตำรวจ</span>' +
  '<span class="lg-sep">ครัวเรือน:</span><span>🏠 ทั่วไป</span><span>🛏️ ติดเตียง</span><span>♿ ผู้พิการ</span><span>🩺 อสม.</span>';

function pmarkKind(d) { return !d.online ? 'off' : d.gps_fix ? 'real' : 'sim'; }
function setPmark(dev, d) {
  const kind = pmarkKind(d);
  const pm = dev.pm;
  pm.className = `pmark ${kind === 'off' ? 'off' : ''}`;
  pm.style.setProperty('--c', MARK_COLOR[kind]);
}
// ป้ายเตือน "อยู่กับที่นานเกินไป" (ใช้ทั้งในรายการและรายละเอียด)
function statBadgeHtml(d) {
  if (!d || !d.stationary) return '';
  const dur = d.stationary_since ? ` (${elapsed(now() - d.stationary_since)})` : '';
  return `<span class="stat-badge">⏱️ อยู่กับที่นาน${dur}</span>`;
}
const labelOf = (id) => `${CATS[catOfDevice(id)].icon} ${esc(nameOf(id))}`;

function animateMarker(dev, to, ms) {
  if (dev.anim) cancelAnimationFrame(dev.anim);
  const f = dev.marker.getLngLat();
  const from = { lat: f.lat, lng: f.lng };
  const dist = distM([from.lng, from.lat], [to[1], to[0]]);
  if (dist < 0.05 || dist > 2000) { dev.marker.setLngLat(LL(to[0], to[1])); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    dev.marker.setLngLat(LL(from.lat + (to[0] - from.lat) * e, from.lng + (to[1] - from.lng) * e));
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
  const c = LL(t[0], t[1]);
  if (zoom) map.easeTo({ center: c, zoom: zoom - 1, pitch: viewPitch, bearing: viewBearing });
  else if (!boundsContainInset(c, 0.3)) map.easeTo({ center: c, pitch: viewPitch, bearing: viewBearing, duration: 800 });
}

// ------------------------------------------------------------------------------
// อุปกรณ์ / ตำแหน่งสด
// ------------------------------------------------------------------------------
function upsertDevice(data, trail) {
  let dev = state.devices.get(data.device_id);
  const pos = [data.latitude, data.longitude];
  if (!dev) {
    const element = el(`<div class="dev-marker"><div class="pmark"><div class="ring"></div><div class="core"></div></div><div class="plabel dev-label"></div></div>`);
    element.querySelector('.dev-label').innerHTML = labelOf(data.device_id);
    element.style.zIndex = 1000;
    element.addEventListener('click', () => select({ type: 'device', id: data.device_id }));
    const marker = new maplibregl.Marker({ element, anchor: 'center' }).setLngLat(LL(pos[0], pos[1])).addTo(map);
    dev = { data, marker, el: element, pm: element.querySelector('.pmark'), label: element.querySelector('.dev-label'), trailCoords: (trail || []).map((p) => LL(p[0], p[1])), anim: null, iconKey: '' };
    state.devices.set(data.device_id, dev);
    updateTrails();
    // อุปกรณ์ใหม่: โฟกัสให้เห็นบนแผนที่เสมอ (เครื่องแรกจัดกึ่งกลาง เครื่องถัด ๆ ไปถ้าอยู่นอกกรอบก็เลื่อนไปหา)
    const pc = LL(pos[0], pos[1]);
    if (!state.centeredOnce) { state.centeredOnce = true; map.easeTo({ center: pc, zoom: 16 }); }
    else if (!boundsContainInset(pc, 0.15)) map.panTo(pc, { duration: 800 });
  } else {
    animateMarker(dev, pos, Math.min(Math.max(data.interval_ms || 1000, 300), 1500) * 0.9);
    dev.data = data;
  }
  dev.el.classList.toggle('stationary', !!data.stationary && !!data.online);
  const key = `${data.online}|${data.gps_fix}`;
  if (key !== dev.iconKey) { setPmark(dev, data); dev.iconKey = key; }
  $('mapWait').hidden = true;
  return dev;
}

function refreshLabels() {
  for (const [id, dev] of state.devices) dev.label.innerHTML = labelOf(id);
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
        <div class="inc-name">${esc(nameOf(a.device_id))} ${testTag(a)}</div>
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
          <div class="pt-name">${esc(nameOf(id))} ${testTag({ test: p.test === 'yes' })}</div>
          <div class="pt-sub">${p.patient_name ? `${esc(CATS[ck].label)} · อุปกรณ์ ${esc(id)}` : '<span class="warn-txt">ยังไม่ลงทะเบียน / ยังไม่มีความยินยอม</span>'}</div>
          ${online ? statBadgeHtml(d) : ''}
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
  sosLayer.clear();
  for (const a of state.alerts) {
    const selected = state.sel?.type === 'alert' && state.sel.id === a.id;
    if (a.status === 'RESOLVED' && !selected) continue;
    const c = CATS[catOfAlert(a)];
    const element = el(`<div class="smark ${a.status === 'ACTIVE' ? 'live' : ''} ${a.status === 'RESOLVED' ? 'done' : ''}" style="--cc:${c.color}">${c.icon}</div>`);
    element.title = `จุดแจ้งเหตุ #${a.id} (${c.label})`;
    element.style.zIndex = 500;
    element.addEventListener('click', () => select({ type: 'alert', id: a.id }));
    sosLayer.add(new maplibregl.Marker({ element, anchor: 'center' }).setLngLat(LL(a.latitude, a.longitude)));
  }
  // มีหมุดเหตุหรืออุปกรณ์แล้ว ให้ซ่อนป้าย "รอสัญญาณจากอุปกรณ์"
  if (sosLayer.markers.length || state.devices.size) $('mapWait').hidden = true;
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
    updateDispatchLine();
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
  const loc = focusTarget();
  let dispatchHtml = '';
  if (loc) {
    const near = nearestFacilities(loc[0], loc[1]);
    const picks = [...near.hospitals.slice(0, 3), ...near.police.slice(0, 1)];
    if (picks.length) {
      dispatchHtml = `
    <div class="d-sec">
      <div class="d-sec-head"><span class="d-sec-title">🚑 หน่วยใกล้สุด</span></div>
      <div class="kv">
        ${picks.map((f) => `<div class="full"><span>${f.type === 'police' ? '🚓' : '🏥'} ${esc(f.name)}</span><b>${f.km.toFixed(1)} กม.</b></div>
        <div class="btn-row full">
          <a class="btn btn-sm btn-ghost" target="_blank" rel="noopener" href="${esc(mapsDir(loc[0], loc[1], f.lat, f.lng))}">📍 นำทาง</a>
          ${f.phone ? `<a class="btn btn-sm btn-ghost" href="${esc(telHref(f.phone))}">📞 ${esc(f.phone)}</a>` : ''}
        </div>`).join('')}
      </div>
    </div>`;
    }
  }

  el.innerHTML = `
    <div class="d-head" style="--cc:${cat.color};--cs:${cat.soft}">
      <div class="d-head-top">
        <div>
          ${catBadge(ck)}
          <div class="d-name">${esc(nameOf(devId))} ${testTag(alert || { test: p.test === 'yes' })}</div>
          <div class="d-sub">${[p.age && `อายุ ${esc(p.age)} ปี`, p.blood_type && `กรุ๊ปเลือด ${esc(p.blood_type)}`, `อุปกรณ์ ${esc(devId)}`].filter(Boolean).join(' · ')}</div>
          ${ck === 'DISABILITY' && p.disability_type ? `<div class="d-sub">♿ ประเภทความพิการ: ${esc(p.disability_type)}</div>` : ''}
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
      <div id="dStat">${state.devices.get(devId)?.data.online ? statBadgeHtml(state.devices.get(devId)?.data) : ''}</div>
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

    ${dispatchHtml}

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
  updateDispatchLine();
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
  updateDispatchLine();
  if (!$('dCoord')) return;
  const devId = deviceIdOfSel();
  const d = state.devices.get(devId)?.data;
  if ($('dStat')) $('dStat').innerHTML = d && d.online ? statBadgeHtml(d) : '';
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
// เคสทดสอบ (โหมดทดสอบ) ไม่ต้องเล่นเสียงไซเรน — เล่นเฉพาะเคสจริง
const isTestAlert = (a) => !!(a && (a.test || a.alert_type === 'SOS_TEST'));
// อุปกรณ์ทดสอบ (โหมดทดสอบ) — ใช้เลี่ยงการเล่นเสียงทุกกรณีตอนทดสอบ
const isTestDevice = (id) => {
  const p = patientOf(id);
  return !!((p && p.test) || String(id).startsWith('TEST-') || state.alerts.some((a) => a.device_id === id && isTestAlert(a)));
};
// เสียงเตือน "อยู่กับที่นาน" — นุ่ม สั้น เบา (ไม่ใช่ไซเรน) ใช้เกตเดียวกับไซเรน: ต้องกดเปิดเสียงก่อน
const stationaryAlerted = new Set();
function playSoftChime() {
  if (!audioCtx || audioCtx.state !== 'running') return;
  [660, 880].forEach((f, i) => {
    const t = audioCtx.currentTime + i * 0.18;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + 0.17);
  });
}
function checkStationaryTransition(id, d) {
  if (d.stationary === true && d.online !== false) {
    if (!stationaryAlerted.has(id)) {
      stationaryAlerted.add(id);
      if (!isTestDevice(id)) playSoftChime();
      return true;
    }
  } else {
    stationaryAlerted.delete(id);
  }
  return false;
}
function updateSiren() {
  const modalOpen = !$('sosModal').hidden;
  const pending = state.alerts.filter((a) => a.status === 'ACTIVE');
  clearInterval(reminderTimer);
  reminderTimer = null;
  if (siren) { siren.stop(); siren = null; }
  if (modalOpen) {
    const a = state.alerts.find((x) => x.id === modalAlertId);
    if (a && !isTestAlert(a)) {
      const urgent = ['VIOLENCE', 'PSYCH', 'MEDICAL'].includes(catOfAlert(a));
      siren = makeSiren(urgent ? 'yelp' : 'wail');
    }
  } else if (pending.some((a) => !isTestAlert(a))) {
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
  $('sosTitle').textContent = `${a.test || a.alert_type === 'SOS_TEST' ? '🧪 ทดสอบ · ' : ''}แจ้งเหตุใหม่ · ${c.label}`;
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

// ------------------------------------------------------------------------------
// โหมดทดสอบ (ฝึก/สาธิต โดยไม่ต้องมีอุปกรณ์จริง)
// ------------------------------------------------------------------------------
function renderTestPanel() {
  $('testCats').innerHTML = CAT_KEYS.map((k) => `
    <label class="cat-opt" style="--cc:${CATS[k].color};--cs:${CATS[k].soft}">
      <input type="radio" name="testCat" value="${k}" ${state.testCat === k ? 'checked' : ''}>
      <span>${CATS[k].icon} ${esc(CATS[k].label)}</span>
    </label>`).join('');
  const ids = patientIds().filter((id) => id.startsWith('TEST-'));
  $('testDevices').innerHTML = ids.length ? ids.map((id) => {
    const d = state.devices.get(id)?.data;
    const ck = catOfDevice(id);
    return `
      <div class="test-dev" style="--cc:${CATS[ck].color};--cs:${CATS[ck].soft}">
        <span class="avatar">${CATS[ck].icon}</span>
        <div class="pt-body"><b>${esc(nameOf(id))}</b><small>${esc(id)} · <span class="${d?.online ? 'ok-txt' : 'muted'}">${d?.online ? 'ออนไลน์' : 'ขาดการเชื่อมต่อ'}</span></small></div>
        <button class="btn btn-sm btn-danger" data-tsos="${esc(id)}">🚨 SOS</button>
        ${d?.online
          ? `<button class="btn btn-sm btn-ghost" data-toff="${esc(id)}">📴 ทำให้หลุด</button>`
          : `<button class="btn btn-sm btn-ghost" data-ton="${esc(id)}">📶 ต่อสัญญาณ</button>`}
      </div>`;
  }).join('') : '<div class="hint">ยังไม่มีอุปกรณ์จำลอง — กด “จำลองกดปุ่ม SOS” หรือ “เพิ่มอุปกรณ์จำลอง”</div>';
}
$('btnTest').onclick = () => { renderTestPanel(); openModal('testModal'); };
$('testCats').addEventListener('change', (e) => { state.testCat = e.target.value; });
$('tRandom').onclick = async () => {
  const r = await api('/api/test/random', 'POST', {});
  if (r) { toast(`สุ่มเหตุ ${CATS[r.category]?.label || ''}: ${r.patient.patient_name}`, 'ok'); $('testModal').hidden = true; }
};
$('tSos').onclick = async () => {
  if (await api('/api/test/sos', 'POST', { category: state.testCat })) $('testModal').hidden = true;
};
$('tDevice').onclick = async () => {
  const r = await api('/api/test/device', 'POST', { category: state.testCat });
  if (r) { toast(`เพิ่ม ${r.device_id} แล้ว`, 'ok'); setTimeout(renderTestPanel, 300); }
};
$('testDevices').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.tsos) { if (await api('/api/test/sos', 'POST', { device_id: b.dataset.tsos })) $('testModal').hidden = true; return; }
  const id = b.dataset.toff || b.dataset.ton;
  if (await api('/api/test/signal', 'POST', { device_id: id, online: !!b.dataset.ton })) {
    toast(b.dataset.toff ? `${id} จะขาดการเชื่อมต่อภายใน 5 วินาที` : `${id} กลับมาส่งสัญญาณ`, 'ok');
    b.disabled = true;
  }
});
$('tClear').onclick = async () => {
  const n = state.alerts.filter((a) => a.test || a.alert_type === 'SOS_TEST').length;
  const devs = patientIds().filter((id) => id.startsWith('TEST-')).length;
  const ok = await confirmDialog({
    title: 'ลบข้อมูลทดสอบทั้งหมด',
    html: `<p>จะลบ <b>เหตุทดสอบ ${n} รายการ</b> และ <b>อุปกรณ์จำลอง ${devs} เครื่อง</b></p><p class="muted">เหตุจริงและผู้ใช้อุปกรณ์จริงจะไม่ถูกลบ · ลบแล้วกู้คืนไม่ได้</p>`,
    ok: 'ลบข้อมูลทดสอบ', cls: 'btn-danger',
  });
  if (!ok) return;
  const r = await api('/api/test/clear', 'POST', {});
  if (r) { toast(`ลบข้อมูลทดสอบแล้ว (${r.removed_alerts} เหตุ)`, 'ok'); renderTestPanel(); }
};
$('helpLegend').innerHTML = CAT_KEYS.map((k) => `<div class="help-cat" style="--cc:${CATS[k].color};--cs:${CATS[k].soft}">${catBadge(k)}<span>${esc(CATS[k].proto[0])}</span></div>`).join('');

// ------------------------------------------------------------------------------
// ฟอร์มลงทะเบียนผู้ใช้อุปกรณ์ (ต้องมีความยินยอม)
// ------------------------------------------------------------------------------
let formDeviceId = null;
$('pfCats').innerHTML = CAT_KEYS.map((k) => `
  <label class="cat-opt" style="--cc:${CATS[k].color};--cs:${CATS[k].soft}">
    <input type="radio" name="category" value="${k}" required>
    <span>${CATS[k].icon} ${esc(CATS[k].label)}</span>
  </label>`).join('');

// เติมตัวเลือกประเภทความพิการ + ซ่อน/แสดงตามหมวดเคส
const pfDisSelect = document.querySelector('#patientForm select[name="disability_type"]');
if (pfDisSelect) pfDisSelect.innerHTML = '<option value="">— ระบุประเภท —</option>' + DISABILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
const pfDisWrap = document.getElementById('pfDisabilityWrap');
function syncDisabilityVisibility() {
  const sel = document.querySelector('#patientForm input[name="category"]:checked');
  if (pfDisWrap) pfDisWrap.hidden = !(sel && sel.value === 'DISABILITY');
}
document.getElementById('pfCats')?.addEventListener('change', syncDisabilityVisibility);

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
  syncDisabilityVisibility();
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
  if (data.category !== 'DISABILITY') delete data.disability_type;   // ไม่ใช่หมวดผู้พิการ ไม่ต้องเก็บค่าค้าง
  const r = await api(`/api/patients/${encodeURIComponent(formDeviceId)}`, 'PUT', data);
  if (r) {
    $('patientModal').hidden = true;
    toast('บันทึกข้อมูลแล้ว', 'ok');
  }
};
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('confirmModal').hidden) { $('cfCancel').click(); return; }
  for (const id of ['newKeyModal', 'patientModal', 'testModal', 'helpModal', 'pwModal', 'usersModal', 'keysModal']) if (!$(id).hidden) { $(id).hidden = true; return; }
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
    for (const d of state.devices.values()) { if (d.anim) cancelAnimationFrame(d.anim); d.marker.remove(); }
    state.devices.clear();
    updateTrails();
    state.offline.clear();
    state.patients = m.patients || {};
    for (const d of m.devices || []) {
      upsertDevice(d, d.trail);
      if (d.stationary && d.online) stationaryAlerted.add(d.device_id); // โหลดหน้าใหม่: ไม่ส่งเสียงซ้ำ
      else stationaryAlerted.delete(d.device_id);
      if (!d.online) state.offline.set(d.device_id, d.last_seen_ms || Date.now());
    }
    state.alerts = m.alerts || [];
    if (state.sel?.type === 'alert' && !state.alerts.some((a) => a.id === state.sel.id)) state.sel = null;
    if (state.sel?.type === 'device' && !state.devices.has(state.sel.id) && !state.patients[state.sel.id]) state.sel = null;
    state.dismissed = new Set([...state.dismissed].filter((id) => state.alerts.some((a) => a.id === id)));
    if (!state.sel) {
      const open = state.alerts.find((a) => a.status !== 'RESOLVED');
      if (open) state.sel = { type: 'alert', id: open.id };
      else if (state.devices.size) state.sel = { type: 'device', id: [...state.devices.keys()][0] };
    }
    renderAll();
    showNextSosModal();
  },
  POSITION(m) {
    const wasStat = !!state.devices.get(m.device.device_id)?.data.stationary;
    const dev = upsertDevice(m.device);
    checkStationaryTransition(m.device.device_id, m.device);
    if (wasStat !== !!m.device.stationary) renderPatients();
    if (m.point) {
      const pts = dev.trailCoords;
      const last = pts[pts.length - 1];
      const np = LL(m.point[0], m.point[1]);
      if (!last || distM(last, np) >= 1.5) { pts.push(np); if (pts.length > 600) pts.splice(0, pts.length - 600); updateTrails(); }
    }
    if (!state.sel) { state.sel = { type: 'device', id: m.device.device_id }; renderDetail(); }
    if (deviceIdOfSel() === m.device.device_id) {
      updateDetailLive();
      if (state.follow) focusMap();
    }
    if (m.device.packets === 1) { renderPatients(); renderKpis(); renderCats(); if (!$('testModal').hidden) renderTestPanel(); }
  },
  DEVICE_STATUS(m) {
    const dev = state.devices.get(m.device_id);
    if (!dev) return;
    dev.data.online = m.online;
    if (!m.online) { dev.data.stationary = false; dev.data.stationary_since = null; }
    dev.el.classList.toggle('stationary', !!dev.data.stationary && !!m.online);
    if (!m.online) stationaryAlerted.delete(m.device_id);
    dev.iconKey = '';
    setPmark(dev, dev.data);
    if (m.online) {
      state.offline.delete(m.device_id);
      toast(`${nameOf(m.device_id)}: อุปกรณ์กลับมาออนไลน์`, 'ok');
    } else {
      state.offline.set(m.device_id, Date.now());
      const serious = catOfDevice(m.device_id) === 'VIOLENCE' || state.alerts.some((a) => a.device_id === m.device_id && a.status !== 'RESOLVED');
      if (serious && !isTestDevice(m.device_id)) playBurst('yelp', 1.5);
    }
    renderPatients();
    renderKpis();
    renderIncidents();
    renderOfflineBar();
    updateDetailLive();
    if (!$('testModal').hidden) renderTestPanel();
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
    for (const d of state.devices.values()) d.trailCoords = [d.marker.getLngLat().toArray()];
    updateTrails();
    renderAll();
    showNextSosModal();
  },
};

let ws, retry = 0;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { retry = 0; setConn(true); };
  ws.onclose = () => {
    setConn(false);
    // ถ้าหมดเวลาเข้าสู่ระบบ ให้กลับไปหน้าเข้าสู่ระบบ
    fetch('/api/auth/me').then((r) => { if (r.status === 401) location.replace('/login.html'); }).catch(() => {});
    setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000));
  };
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

// ===== ปุ่มปรับหน้าทดสอบ (คอม / มือถือ) =====
(function setupViewportToggle() {
  if (document.documentElement.classList.contains('vp-embed')) return; // อยู่ในกรอบมือถืออยู่แล้ว ไม่ต้องมีปุ่มซ้อน
  const back = $('vpFrameBack');
  const frame = $('vpFrame');
  const close = $('vpClose');
  if (!back || !frame) return;
  const btns = document.querySelectorAll('.vp-btn');
  function setMode(mode) {
    btns.forEach((b) => b.classList.toggle('active', b.dataset.vp === mode));
    if (mode === 'mobile') {
      frame.src = `${location.pathname}?vp=embed`; // โหลดหน้าเดิมในกรอบมือถือ (media query ทำงานจริง)
      back.hidden = false;
    } else {
      back.hidden = true;
      frame.removeAttribute('src'); // ปิดการเชื่อมต่อของกรอบเมื่อกลับไปมุมมองคอม
    }
  }
  btns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.vp)));
  close?.addEventListener('click', () => setMode('desktop'));
  back.addEventListener('click', (e) => { if (e.target === back) setMode('desktop'); }); // คลิกฉากหลังเพื่อปิด
})();
fetch('/api/auth/me').then((r) => (r.ok ? r.json() : Promise.reject())).then((j) => {
  setMe(j.user);
  connect();
  try {   // แสดงวิธีใช้งานครั้งแรกที่บัญชีนี้เข้าใช้ในเครื่องนี้
    const k = `helpSeen:${j.user.username}`;
    const embed = document.documentElement.classList.contains('vp-embed');
    if (!embed && !localStorage.getItem(k)) { openModal('helpModal'); localStorage.setItem(k, '1'); }
  } catch { /* ไม่มี storage */ }
}).catch(() => location.replace('/login.html'));
