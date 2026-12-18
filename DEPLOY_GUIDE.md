# คู่มือ Deploy + เซ็ตระบบ GPS SOS ให้พร้อมใช้งาน

> สรุปสำหรับพี่ฟิล์มตอนกลับมา — ผมเตรียมของให้หมดแล้ว เหลือแค่ขั้นที่ต้องใช้บัญชี/ล็อกอินของพี่เองครับ

---

## ⚠️ เรื่องสำคัญเกี่ยวกับ Vercel (อ่านก่อน)

**server นี้ใช้ Vercel ตรง ๆ ไม่ได้** เพราะมันเป็น server แบบรันค้างตลอด (stateful) ซึ่ง Vercel (serverless) ไม่รองรับ:

| server ใช้ | Vercel | เหตุผล |
|---|---|---|
| WebSocket รันค้าง (`ws`) | ❌ | Vercel ตัดการเชื่อมต่อทุกครั้งที่จบ request |
| UDP ค้นหาอุปกรณ์ (`dgram`) | ❌ | serverless ไม่มี UDP |
| เขียนไฟล์ `data/*.json` | ❌ | ดิสก์ Vercel อ่านได้อย่างเดียว |
| จำ device/alert ในหน่วยความจำ | ❌ | แต่ละ request แยกกัน ข้อมูลหาย |

**แปลว่า:** ถ้าฝืนขึ้น Vercel หน้าเว็บจะเปิดได้แต่ **realtime/ประวัติ/ติดตามพังหมด** → ไม่คุ้ม

**สิ่งที่ควรทำแทน (เรียงตามแนะนำ):**
1. ✅ **รันบนคอม/VM** (ดีสุด ใช้ได้ทันที ไม่ต้อง deploy) — ดูข้อ A
2. ✅ **ขึ้น Render.com** (ฟรี, รัน Node ค้างได้จริง, รองรับ WebSocket) — ดูข้อ B
3. ⚠️ Vercel เก็บไว้โชว์หน้าเว็บเฉย ๆ ได้ แต่ไม่แนะนำเป็นระบบจริง

---

## A) ใช้งานทันทีบนคอม/VM (ไม่ต้อง deploy — พร้อมเดี๋ยวนี้)

1. เปิด terminal ที่โฟลเดอร์ `server/`
   ```
   npm install
   npm start
   ```
   จะขึ้น `http://localhost:3000` (เปิดในเบราว์เซอร์ตั้งบัญชีเจ้าหน้าที่ครั้งแรก)

2. หา IP ของเครื่องนี้ในวง LAN (เช่น `192.168.1.50`) → `ipconfig`

3. ในไฟล์ firmware `firmware/esp32_batt_gps_sos_wifi/esp32_batt_gps_sos_wifi.ino` แก้:
   ```cpp
   const char* WIFI_SSID  = "WiFiเดียวกับคอม";
   const char* WIFI_PASS  = "รหัส";
   const char* SERVER_URL = "http://192.168.1.50:3000/api/alert";
   const char* DEVICE_ID  = "SOS-01";
   const char* API_KEY    = "";   // ใส่ถ้าเปิดใช้คีย์ (ข้อ C)
   ```
4. อัปโหลดลงบอร์ด → อุปกรณ์จะส่งพิกัดขึ้น dashboard อัตโนมัติ ✅

> อุปกรณ์กับคอมต้องอยู่ **WiFi วงเดียวกัน**

---

## B) ขึ้นคลาวด์ด้วย Render.com (ใช้จากที่ไหนก็ได้)

Render รัน Node แบบค้างได้จริง + ฟรี + รองรับ WebSocket (ต่างจาก Vercel)

**ขั้นที่พี่ฟิล์มต้องทำเอง (ต้องล็อกอิน — ผมทำแทนไม่ได้):**
1. push โฟลเดอร์นี้ขึ้น GitHub (ยังไม่เป็น git repo — ผมช่วย `git init` + สร้าง repo ให้ได้ตอนกลับมา)
2. ไป render.com → New → **Web Service** → เลือก repo
3. ตั้งค่า:
   - Root Directory: `01_งานระบบ_GPS_SOS_Emergency/server`
   - Build: `npm install`
   - Start: `node server.js`
4. ได้ URL เช่น `https://gps-sos.onrender.com`
5. แก้ firmware → `SERVER_URL = "https://gps-sos.onrender.com/api/alert"`
   (firmware รองรับ https อยู่แล้ว ไม่ต้องแก้อย่างอื่น)

> ⚠️ Render ฟรี: ดิสก์ไม่ถาวร (ประวัติ SOS หายเมื่อ redeploy) + เครื่อง sleep หลังไม่มีคนใช้ 15 นาที
> ถ้าจะใช้จริงจัง → เพิ่ม Disk ($ เล็กน้อย) หรือใช้ VM

---

## C) เปิดใช้ API key (กันคนอื่นยิงข้อมูลมั่ว) — ไม่บังคับ

1. ล็อกอิน dashboard ด้วยบัญชี admin → เมนูจัดการ API key → สร้างคีย์ (ผูกกับ `SOS-01`)
2. ก๊อปคีย์ไปใส่ใน firmware: `const char* API_KEY = "คีย์ที่ได้";`
3. อัปโหลดใหม่

ถ้าไม่สร้างคีย์เลย → อุปกรณ์ส่งได้โดยไม่ต้องมีคีย์ (สะดวกตอนทดสอบ)

---

## สิ่งที่ผมทำให้แล้ว ✅
- firmware `esp32_batt_gps_sos_wifi.ino` — AP + เชื่อม WiFi + ส่ง `/api/alert` ตรงรูปแบบ server จริง (device_id, latitude, longitude, alert_type, x-api-key) + รองรับ https
- ปุ่มกดค้าง 2 วิ = SOS, ส่ง `SOS_BUTTON`; ปกติส่ง `LIVE_TRACKING` ทุก 10 วิ

## สิ่งที่ต้องรอพี่ฟิล์ม (ผมทำแทนไม่ได้เพราะต้องล็อกอิน)
- [ ] เลือกทาง A (คอม/VM) หรือ B (Render)
- [ ] ถ้าเอา B: push GitHub + สมัคร/ล็อกอิน Render
- [ ] ใส่ WiFi SSID/PASS จริง + API key (ถ้าใช้) ใน firmware แล้วอัปโหลด
