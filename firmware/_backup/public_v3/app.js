/* ==============================================================================
 * ศูนย์รับแจ้งเหตุฉุกเฉิน — หน้าจอเจ้าหน้าที่ (เรียลไทม์ผ่าน WebSocket)
 * ขั้นตอนเหตุ: แจ้งเหตุ -> รับเรื่อง -> ส่งทีมช่วยเหลือ -> ปิดเหตุ
 * ============================================================================== */
'use strict';

const DEFAULT_CENTER = [16.4282615, 102.8635969];   // มทร.อีสาน วิทยาเขตขอนแก่น
const MARK_COLOR = { real: '#12805c', sim: '#f59e0b', off: '#7b8a99' };
const STATUS_TH = {
  ACTIVE: 'รอรับเรื่อง', ACKNOWLEDGED: 'รับเรื่องแล้ว', DISPATCHED: 'ส่งทีมแล้ว', RESOLVED: 'ปิดเหตุแล้ว',
};
const NEXT_STEP = {
  ACTIVE:       { to: 'ACKNOWLEDGED', label: 'รับเรื่อง', cls: 'btn-danger', hint: 'กดเพื่อยืนยันว่ารับทราบเหตุและกำลังดำเนินการ' },
  ACKNOWLEDGED: { to: 'DISPATCHED', label: 'ส่งทีมช่วยเหลือแล้ว', cls: 'btn-warn', hint: 'กดเมื่อส่งรถพยาบาล/ทีมออกไปยังจุดเกิดเหตุแล้ว' },
  DISPATCHED:   { to: 'RESOLVED', label: 'ปิดเหตุ (ช่วยเหลือเรียบร้อย)', cls: 'btn-success', hint: 'กดเมื่อทีมถึงผู้ป่วยและให้การช่วยเหลือเรียบร้อยแล้ว' },
};

const state = {
  devices: new Map(),     // id -> { data, marker, trail, anim, iconKey }
  alerts: [],
  patients: {},
  sel: null,              // { type: 'alert'|'device', id }
  filter: 'open',
  follow: true,
  dismissed: new Set(),   // เหตุที่กด "ดูภายหลัง"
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

// ชื่อเจ้าหน้าที่เวร (จำไว้ในเครื่อง)
$('staffName').value = localStorage.getItem('staffName') || '';
$('staffName').addEventListener('input', () => {
  localStorage.setItem('staffName', staffName());
  $('staffName').classList.remove('need');
});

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

function markerIcon(d) {
  const kind = !d.online ? 'off' : d.gps_fix ? 'real' : 'sim';
  return L.divIcon({
    className: '',
    html: `<div class="pmark ${kind === 'off' ? 'off' : ''}" style="--c:${MARK_COLOR[kind]}"><div class="ring"></div><div class="core"></div></div>`,
    iconSize: [24, 24], iconAnchor: [12, 12],
  });
}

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

// ตำแหน่งที่ควรโฟกัส: ผู้ป่วยของเหตุที่เลือก (ตำแหน่งสด) หรือจุดแจ้งเหตุ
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
      .bindTooltip(esc(nameOf(data.device_id)), { permanent: true, direction: 'top', offset: [0, -14], className: 'plabel' })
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
  for (const [id, dev] of state.devices) dev.marker.setTooltipContent(esc(nameOf(id)));
}

// ------------------------------------------------------------------------------
// รายการเหตุ
// ------------------------------------------------------------------------------
function visibleAlerts() {
  const order = { ACTIVE: 0, ACKNOWLEDGED: 1, DISPATCHED: 2, RESOLVED: 3 };
  let list = state.alerts;
  if (state.filter === 'open') list = list.filter((a) => a.status !== 'RESOLVED');
  if (state.filter === 'closed') list = list.filter((a) => a.status === 'RESOLVED');
  return [...list].sort((a, b) => (order[a.status] - order[b.status]) || (new Date(b.received_at) - new Date(a.received_at)));
}

function renderIncidents() {
  const list = visibleAlerts();
  const open = state.alerts.filter((a) => a.status !== 'RESOLVED').length;
  $('tabIncidentCount').textContent = open;
  if (!list.length) {
    $('incidentList').innerHTML = state.filter === 'open'
      ? '<div class="list-empty"><b>ไม่มีเหตุค้างอยู่</b>เมื่อผู้ป่วยกดปุ่ม SOS เหตุจะแสดงที่นี่ทันที</div>'
      : '<div class="list-empty">ไม่มีรายการ</div>';
    return;
  }
  $('incidentList').innerHTML = list.map((a) => {
    const p = patientOf(a.device_id);
    const since = a.status === 'RESOLVED'
      ? `ใช้เวลา ${elapsed(new Date(a.resolved_at) - new Date(a.received_at))}`
      : `<span class="inc-wait" data-since="${new Date(a.received_at).getTime()}">${elapsed(now() - new Date(a.received_at))}</span>`;
    const next = NEXT_STEP[a.status];
    const sel = state.sel?.type === 'alert' && state.sel.id === a.id ? 'sel' : '';
    return `
      <div class="inc ${a.status} ${sel}" data-alert="${a.id}">
        <div class="inc-top">
          <div>
            <div class="inc-name">${esc(nameOf(a.device_id))}</div>
            <div class="inc-id">เหตุ #${a.id} · ${esc(tDateTime(a.received_at))}${p.age ? ` · อายุ ${esc(p.age)} ปี` : ''}</div>
          </div>
          <span class="status ${a.status}">${STATUS_TH[a.status]}</span>
        </div>
        <div class="inc-meta">
          <span>⏱ ${since}</span>
          <span>${a.gps_fix ? '📍 GPS จริง' : '📍 ตำแหน่งโดยประมาณ'}</span>
          ${a.staff ? `<span>👤 ${esc(a.staff)}</span>` : ''}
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
// รายชื่อผู้ป่วย
// ------------------------------------------------------------------------------
function renderPatients() {
  const ids = new Set([...state.devices.keys(), ...Object.keys(state.patients)]);
  $('tabPatientCount').textContent = ids.size;
  if (!ids.size) {
    $('patientList').innerHTML = '<div class="list-empty"><b>ยังไม่มีผู้ป่วยในระบบ</b>อุปกรณ์จะแสดงที่นี่อัตโนมัติเมื่อเริ่มส่งข้อมูล</div>';
    return;
  }
  $('patientList').innerHTML = [...ids].map((id) => {
    const d = state.devices.get(id)?.data;
    const p = patientOf(id);
    const sel = state.sel?.type === 'device' && state.sel.id === id ? 'sel' : '';
    const online = d?.online;
    return `
      <div class="pt ${sel}" data-device="${esc(id)}">
        <div class="avatar">${esc(initials(nameOf(id)))}</div>
        <div class="pt-body">
          <div class="pt-name">${esc(nameOf(id))}</div>
          <div class="pt-sub">${p.patient_name ? `อุปกรณ์ ${esc(id)}` : 'ยังไม่ได้ลงทะเบียนข้อมูลผู้ป่วย'}${p.conditions ? ` · ${esc(p.conditions)}` : ''}</div>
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
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $('paneIncidents').hidden = t.dataset.tab !== 'incidents';
  $('panePatients').hidden = t.dataset.tab !== 'patients';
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
  document.title = fresh ? `(${fresh}) 🚨 เหตุใหม่ — ศูนย์รับแจ้งเหตุ` : 'ศูนย์รับแจ้งเหตุฉุกเฉิน — ระบบติดตามผู้ป่วย';
}

function renderSosMarkers() {
  sosLayer.clearLayers();
  for (const a of state.alerts) {
    const selected = state.sel?.type === 'alert' && state.sel.id === a.id;
    if (a.status === 'RESOLVED' && !selected) continue;
    L.marker([a.latitude, a.longitude], {
      icon: L.divIcon({
        className: '',
        html: `<div class="smark ${a.status === 'ACTIVE' ? 'live' : ''} ${a.status === 'RESOLVED' ? 'done' : ''}">!</div>`,
        iconSize: [30, 30], iconAnchor: [15, 15],
      }),
      zIndexOffset: 500,
      title: `จุดแจ้งเหตุ #${a.id}`,
    }).on('click', () => select({ type: 'alert', id: a.id }))
      .addTo(sosLayer);
  }
}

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

function renderDetail() {
  const el = $('detail');
  if (!state.sel) {
    el.innerHTML = `<div class="detail-empty"><div class="detail-empty-icon">🩺</div><b>เลือกเหตุหรือผู้ป่วย</b><span>เพื่อดูข้อมูลผู้ป่วย ตำแหน่ง และขั้นตอนการช่วยเหลือ</span></div>`;
    return;
  }
  const alert = state.sel.type === 'alert' ? state.alerts.find((a) => a.id === state.sel.id) : null;
  const devId = deviceIdOfSel();
  if (!devId) { state.sel = null; renderDetail(); return; }
  const p = patientOf(devId);
  const next = alert && NEXT_STEP[alert.status];
  const noteVal = alert?.staff_note || '';

  el.innerHTML = `
    <div class="d-head">
      <div class="d-head-top">
        <div>
          <div class="d-name">${esc(nameOf(devId))}</div>
          <div class="d-sub">${[p.age && `อายุ ${esc(p.age)} ปี`, p.blood_type && `กรุ๊ปเลือด ${esc(p.blood_type)}`, `อุปกรณ์ ${esc(devId)}`].filter(Boolean).join(' · ')}</div>
        </div>
        <button class="btn btn-sm btn-ghost" id="dEdit">${p.patient_name ? 'แก้ไขข้อมูล' : '+ ลงทะเบียนผู้ป่วย'}</button>
      </div>
      ${alert ? `
        <div class="d-alert ${alert.status}">
          <span>เหตุ #${alert.id} · ${STATUS_TH[alert.status]}</span>
          <span class="mono">${alert.status === 'RESOLVED'
            ? `ใช้เวลา ${elapsed(new Date(alert.resolved_at) - new Date(alert.received_at))}`
            : `<span data-since="${new Date(alert.received_at).getTime()}">${elapsed(now() - new Date(alert.received_at))}</span>`}</span>
        </div>` : ''}
    </div>

    ${next ? `
      <div class="d-next">
        <div class="d-next-label">ขั้นตอนถัดไป · ${next.hint}</div>
        <button class="btn btn-lg btn-block ${next.cls}" id="dNext">${next.label}</button>
      </div>` : ''}

    <div class="d-sec">
      <div class="d-sec-head"><span class="d-sec-title">ข้อมูลทางการแพทย์</span></div>
      ${p.conditions ? `<div class="cond">⚕️ ${esc(p.conditions)}</div>` : '<div class="hint">ยังไม่มีข้อมูลโรคประจำตัว/การแพ้ยา — กด “ลงทะเบียนผู้ป่วย” เพื่อเพิ่ม</div>'}
    </div>

    <div class="d-sec">
      <div class="d-sec-head"><span class="d-sec-title">ติดต่อ</span></div>
      <div class="kv">
        <div><span>ผู้ป่วย</span><b>${p.phone ? esc(p.phone) : '-'}</b></div>
        <div><span>ผู้ติดต่อฉุกเฉิน</span><b>${p.emergency_contact ? esc(p.emergency_contact) : '-'}</b></div>
        ${p.address ? `<div class="full"><span>ที่อยู่ / จุดสังเกต</span><b>${esc(p.address)}</b></div>` : ''}
      </div>
      <div class="btn-row">
        ${p.phone ? `<a class="btn btn-primary" href="${esc(telHref(p.phone))}">📞 โทรหาผู้ป่วย</a>` : ''}
        ${p.emergency_phone ? `<a class="btn btn-ghost" href="${esc(telHref(p.emergency_phone))}">📞 โทรผู้ติดต่อฉุกเฉิน</a>` : ''}
        ${!p.phone && !p.emergency_phone ? '<div class="hint" style="flex:1">ยังไม่มีเบอร์โทร</div>' : ''}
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
        <a class="btn btn-primary" id="dNav" target="_blank" rel="noopener">🧭 นำทางไปหาผู้ป่วย</a>
        <button class="btn btn-ghost" id="dCopy">คัดลอกพิกัด</button>
      </div>
    </div>

    ${alert ? `
      <div class="d-sec">
        <div class="d-sec-head"><span class="d-sec-title">ขั้นตอนการช่วยเหลือ</span></div>
        <ul class="steps">${timeline(alert)}</ul>
      </div>
      <div class="d-sec">
        <div class="d-sec-head"><span class="d-sec-title">บันทึกเหตุการณ์</span></div>
        <textarea class="note" id="dNote" maxlength="500" placeholder="เช่น ผู้ป่วยหน้ามืด ส่งรถพยาบาลคันที่ 2 ...">${esc(noteVal)}</textarea>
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
    $('dSaveNote').onclick = () => updateAlert(alert.id, alert.status, $('dNote').value).then((ok) => ok && toast('บันทึกแล้ว', 'ok'));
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
// เปลี่ยนสถานะเหตุ
// ------------------------------------------------------------------------------
async function updateAlert(id, status, note) {
  try {
    const body = { status, staff: staffName() };
    if (note !== undefined) body.note = note;
    const r = await fetch(`/api/alerts/${id}/resolve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error();
    return true;
  } catch {
    toast('บันทึกไม่สำเร็จ ตรวจสอบการเชื่อมต่อเซิร์ฟเวอร์', 'err');
    return false;
  }
}

async function advance(id) {
  const a = state.alerts.find((x) => x.id === id);
  const next = a && NEXT_STEP[a.status];
  if (!next) return;
  if (!staffName()) {
    $('staffName').classList.add('need');
    toast('แนะนำ: ใส่ชื่อเจ้าหน้าที่เวรด้านบน เพื่อบันทึกผู้รับผิดชอบเหตุ', 'warn');
  }
  if (next.to === 'RESOLVED' && !confirm(`ยืนยันปิดเหตุ #${id} ของ ${nameOf(a.device_id)}?`)) return;
  if (await updateAlert(id, next.to)) toast(`เหตุ #${id}: ${STATUS_TH[next.to]}`, 'ok');
}

// ------------------------------------------------------------------------------
// หน้าต่างแจ้งเหตุใหม่ + เสียงเตือน
// ------------------------------------------------------------------------------
let audioCtx = null, sirenTimer = null, modalAlertId = null;

function unlockAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    $('btnSound').textContent = '🔊 เสียงเตือนพร้อม';
  } catch { /* เบราว์เซอร์ไม่รองรับ */ }
}
document.addEventListener('pointerdown', unlockAudio, { once: true });
$('btnSound').onclick = () => { unlockAudio(); tone(880, 0.15); };

function tone(freq, dur, vol = 0.2) {
  if (!audioCtx || audioCtx.state !== 'running') return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'square'; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
  o.connect(g).connect(audioCtx.destination);
  o.start(); o.stop(audioCtx.currentTime + dur);
}

// เสียง: ดังต่อเนื่องเมื่อมีหน้าต่างแจ้งเหตุ / เตือนเบา ๆ ทุก 6 วิ ถ้ายังมีเหตุรอรับเรื่อง
function updateSiren() {
  const modalOpen = !$('sosModal').hidden;
  const pending = state.alerts.some((a) => a.status === 'ACTIVE');
  clearInterval(sirenTimer);
  sirenTimer = null;
  if (modalOpen) {
    let hi = false;
    sirenTimer = setInterval(() => { tone(hi ? 1040 : 780, 0.35); hi = !hi; }, 420);
  } else if (pending) {
    sirenTimer = setInterval(() => { tone(880, 0.12, 0.12); setTimeout(() => tone(880, 0.12, 0.12), 180); }, 6000);
  }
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
  modalAlertId = a.id;
  $('sosName').textContent = nameOf(a.device_id);
  $('sosSub').textContent = [p.age && `อายุ ${p.age} ปี`, p.blood_type && `กรุ๊ปเลือด ${p.blood_type}`, `อุปกรณ์ ${a.device_id}`].filter(Boolean).join(' · ');
  $('sosTime').textContent = tTime(a.received_at);
  $('sosWait').dataset.since = new Date(a.received_at).getTime();
  $('sosWait').textContent = elapsed(now() - new Date(a.received_at));
  $('sosLoc').textContent = a.gps_fix ? 'GPS จริง' : 'โดยประมาณ';
  $('sosCond').hidden = !p.conditions;
  $('sosCond').innerHTML = p.conditions ? `<div class="cond">⚕️ ${esc(p.conditions)}</div>` : '';
  $('sosMore').textContent = pending.length > 1 ? `รออีก ${pending.length - 1} เหตุ` : '';
  $('sosModal').hidden = false;
  updateSiren();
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
  await fetch('/api/alert', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: devId || 'ทดสอบระบบ', alert_type: 'SOS_TEST', latitude: lat, longitude: lng, gps_fix: d ? d.gps_fix : false, notes: 'ทดสอบจากหน้าเว็บ' }),
  });
};

// ------------------------------------------------------------------------------
// ฟอร์มข้อมูลผู้ป่วย
// ------------------------------------------------------------------------------
let formDeviceId = null;
function openPatientForm(devId) {
  formDeviceId = devId;
  const p = patientOf(devId);
  const f = $('patientForm');
  for (const el of f.elements) if (el.name) el.value = p[el.name] || '';
  $('pfDevice').textContent = `อุปกรณ์ ${devId}`;
  $('patientModal').hidden = false;
  f.elements.patient_name.focus();
}
$('pfCancel').onclick = () => { $('patientModal').hidden = true; };
$('patientForm').onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try {
    const r = await fetch(`/api/patients/${encodeURIComponent(formDeviceId)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    if (!r.ok) throw new Error();
    $('patientModal').hidden = true;
    toast('บันทึกข้อมูลผู้ป่วยแล้ว', 'ok');
  } catch {
    toast('บันทึกไม่สำเร็จ', 'err');
  }
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('patientModal').hidden) $('patientModal').hidden = true;
});

// ------------------------------------------------------------------------------
// WebSocket
// ------------------------------------------------------------------------------
function renderAll() {
  renderKpis();
  renderIncidents();
  renderPatients();
  renderSosMarkers();
  renderDetail();
}

const handlers = {
  INIT_STATE(m) {
    state.serverOffset = (m.server_time || Date.now()) - Date.now();
    for (const d of state.devices.values()) { map.removeLayer(d.marker); map.removeLayer(d.trail); }
    state.devices.clear();
    state.patients = m.patients || {};
    for (const d of m.devices || []) upsertDevice(d, d.trail);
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
    if (m.device.packets === 1) { renderPatients(); renderKpis(); }
  },
  DEVICE_STATUS(m) {
    const dev = state.devices.get(m.device_id);
    if (!dev) return;
    dev.data.online = m.online;
    dev.iconKey = '';
    dev.marker.setIcon(markerIcon(dev.data));
    renderPatients();
    renderKpis();
    updateDetailLive();
    toast(m.online ? `${nameOf(m.device_id)}: อุปกรณ์กลับมาออนไลน์` : `${nameOf(m.device_id)}: อุปกรณ์ขาดการเชื่อมต่อ`, m.online ? 'ok' : 'warn');
  },
  NEW_ALERT(m) {
    state.alerts.unshift(m.alert);
    if (!state.sel || state.sel.type === 'device') state.sel = { type: 'alert', id: m.alert.id };
    renderAll();
    showNextSosModal();
  },
  ALERT_UPDATED(m) {
    const i = state.alerts.findIndex((a) => a.id === m.alert.id);
    if (i >= 0) state.alerts[i] = m.alert; else state.alerts.unshift(m.alert);
    const noteFocused = document.activeElement?.id === 'dNote';
    renderKpis();
    renderIncidents();
    renderSosMarkers();
    if (!noteFocused) renderDetail();
    showNextSosModal();
  },
  PATIENT_UPDATED(m) {
    state.patients[m.device_id] = m.patient;
    refreshLabels();
    renderIncidents();
    renderPatients();
    renderDetail();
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
