// โมดูลแผนที่หมู่บ้าน/ครัวเรือน (ใช้ซ้ำได้กับ MapLibre GL map ใด ๆ)
// พึ่งพาเฉพาะ MapLibre (maplibregl) — ไม่ผูกกับ global/DOM ของแอปนี้
// ตัวอย่าง: VillageModel.addTo(map, { data: houses })
(function (global) {
  const CATEGORIES = {
    general: { label: 'ทั่วไป', color: '#2563eb', icon: '🏠' },
    homebound: { label: 'ติดบ้าน', color: '#d97706', icon: '🏠' },
    bedbound: { label: 'ติดเตียง', color: '#dc2626', icon: '🛏️' },
    chronic: { label: 'โรคเรื้อรัง', color: '#9333ea', icon: '💊' },
    disabled: { label: 'ผู้พิการ', color: '#0891b2', icon: '♿' },
    osm: { label: 'เขต อสม.', color: '#16a34a', icon: '🩺' },
    community: { label: 'วิถีชุมชน', color: '#64748b', icon: '🧑‍🤝‍🧑' },
  };

  let store = [];

  // escape HTML แบบเล็ก ๆ ภายในโมดูล (ไม่พึ่ง esc() ของแอป)
  const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const catOf = (h) => CATEGORIES[h && h.category] || CATEGORIES.general;

  function popupHtml(h) {
    const c = catOf(h);
    const rows = [`<b>${c.icon} บ้านเลขที่ ${escape(h.house_no)}</b>`, escape(c.label)];
    if (h.head_name) rows.push(escape(h.head_name));
    if (h.age) rows.push(`อายุ ${escape(h.age)} ปี`);
    if (h.phone) {
      const digits = String(h.phone).replace(/[^\d+]/g, '');
      rows.push(`<a href="tel:${escape(digits)}">📞 โทร ${escape(h.phone)}</a>`);
    }
    if (h.members) rows.push(`สมาชิก: ${escape(h.members)} คน`);
    if (h.conditions) rows.push(`อาการ/โรค: ${escape(h.conditions)}`);
    if (h.disability_type) rows.push(`ประเภทความพิการ: ${escape(h.disability_type)}`);
    if (h.note) rows.push(`หมายเหตุ: ${escape(h.note)}`);
    return rows.join('<br>');
  }

  function addTo(map, opts) {
    opts = opts || {};
    if (opts.data) setData(opts.data);
    const arr = []; let on = false, _map = null;
    const group = {
      addTo(mp) { _map = mp; on = true; arr.forEach((m) => m.addTo(mp)); return group; },
      remove() { on = false; arr.forEach((m) => m.remove()); },
      clear() { arr.forEach((m) => m.remove()); arr.length = 0; },
      get markers() { return arr; },
    };
    for (const h of store) {
      if (!h || !Number.isFinite(h.lat) || !Number.isFinite(h.lng)) continue;
      const c = catOf(h);
      const d = document.createElement('div');
      d.innerHTML = `<div class="vmark" style="--vc:${c.color}">${c.icon}</div>`;
      const element = d.firstElementChild;
      element.title = `${c.icon} บ้านเลขที่ ${h.house_no ?? ''}`;
      arr.push(new maplibregl.Marker({ element, anchor: 'center' })
        .setLngLat([h.lng, h.lat])
        .setPopup(new maplibregl.Popup({ offset: 14 }).setHTML(popupHtml(h))));
    }
    if (map) group.addTo(map);
    return group;
  }

  function setData(arr) { store = Array.isArray(arr) ? arr : []; }

  function randomHouse(opts) {
    if (!store.length) return null;
    const cat = opts && opts.category;
    const pool = cat ? store.filter((h) => h.category === cat) : [];
    const list = pool.length ? pool : store;
    return list[Math.floor(Math.random() * list.length)];
  }

  function toProfile(h) {
    h = h || {};
    return {
      patient_name: h.head_name || '',
      age: h.age ? String(h.age) : '',
      phone: h.phone || '',
      address: `บ้านเลขที่ ${h.house_no ?? ''} บ้านโนนกู่ ม.5 ต.สาวะถี`,
      conditions: h.conditions || '',
      disability_type: h.disability_type || '',
    };
  }

  async function load(url) {
    try {
      const r = await fetch(url);
      const j = await r.json();
      const arr = Array.isArray(j) ? j : (j && Array.isArray(j.houses) ? j.houses : []);
      setData(arr);
      return arr;
    } catch {
      return [];
    }
  }

  global.VillageModel = {
    CATEGORIES,
    setData,
    get data() { return store; },
    addTo,
    randomHouse,
    toProfile,
    load,
  };
})(window);
