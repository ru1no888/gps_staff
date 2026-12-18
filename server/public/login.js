'use strict';
const $ = (id) => document.getElementById(id);

function showErr(el, text) { el.textContent = text; el.hidden = !text; }

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'เกิดข้อผิดพลาด กรุณาลองใหม่');
  return j;
}

document.querySelectorAll('.pw-eye').forEach((b) => b.onclick = () => {
  const input = b.previousElementSibling;
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('[type=submit]');
  btn.disabled = true;
  showErr($('loginErr'), '');
  try {
    await post('/api/auth/login', { username: f.username.value, password: f.password.value });
    location.replace('/');
  } catch (err) {
    showErr($('loginErr'), err.message);
    f.password.value = '';
    f.password.focus();
  } finally { btn.disabled = false; }
};

$('setupForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.password.value !== f.password2.value) { showErr($('setupErr'), 'รหัสผ่านทั้งสองช่องไม่ตรงกัน'); return; }
  try {
    await post('/api/auth/setup', { name: f.elements.name.value, username: f.username.value, password: f.password.value });
    location.replace('/');
  } catch (err) { showErr($('setupErr'), err.message); }
};

fetch('/api/auth/status').then((r) => r.json()).then((s) => {
  if (s.user) { location.replace('/'); return; }
  if (s.setup_needed) {
    (s.setup_allowed ? $('setupForm') : $('setupRemote')).hidden = false;
    if (s.setup_allowed) $('setupForm').elements.name.focus();
  } else {
    $('loginForm').hidden = false;
    $('loginForm').username.focus();
  }
}).catch(() => { $('loginForm').hidden = false; showErr($('loginErr'), 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้'); });
