# 🛰️ ระบบแจ้งเตือนฉุกเฉิน ESP32 GPS Emergency SOS System (Full-Stack IoT)

ระบบแจ้งเตือนภัยและระบุพิกัดขอความช่วยเหลือฉุกเฉิน (SOS) ทำงานร่วมกันระหว่าง **ESP32 + GPS NEO-6M + สวิตช์ปุ่มกดฉุกเฉิน** ส่งสัญญาณแจ้งเตือนเข้า **Web Dashboard แบบเรียลไทม์** พร้อมระบบ **Push Notification ส่งเข้ามือถือ (iOS / Android)** และ **Telegram Bot** อัตโนมัติ

---

## 📌 จุดเด่นของระบบ (Key Features)

1. **เฟิร์มแวร์ ESP32 เสถียรภาพสูง (Industrial Grade)**:
   - อ่านสัญญาณ GPS ผ่าน Hardware Serial (UART2) แบบ Non-blocking ไม่มีคำสั่งหน่วงเวลา `delay()` ให้ระบบค้าง
   - ระบบ **Hardware & Software Debounce (50ms)** ป้องกันการสั่นของหน้าสัมผัสสวิตช์
   - ระบบ **Cooldown Protection (3 วินาที)** ป้องกันผู้ประสบภัยกดปุ่มรัวช่วงตกใจ (Rate Limiting)
   - ระบบ **Indoor / Cold Start Fallback**: หากกดปุ่มในอาคารหรือจุดอับสัญญาณ ระบบจะส่งพิกัดล่าสุดที่เคยจำได้ พร้อมส่งสถานะ `No Fix` โดยไม่ทำให้เครื่องแฮงก์
   - ระบบเชื่อมต่อ WiFi อัตโนมัติเมื่อสัญญาณหลุด (Auto-reconnect with Watchdog)

2. **Web Dashboard ล้ำสมัย (Cyber Emergency Monitor)**:
   - แผนที่สดตอบสนองทันที (Interactive Leaflet Map + OpenStreetMap) พร้อมเอฟเฟกต์ Radar Pulse จุดเกิดเหตุ
   - เสียงไซเรนแจ้งเตือนอัตโนมัติ (Web Audio API Synthesizer) ไม่ต้องโหลดไฟล์ MP3 ภายนอก
   - การแจ้งเตือนบนหน้าจอมือถือและคอมพิวเตอร์ผ่าน Web Notification API
   - ตารางบันทึกเหตุการณ์ (Audit Log) พร้อมปุ่มเปิด Google Maps นำทาง และปุ่มยืนยันรับทราบเหตุ

3. **แจ้งเตือนเข้าสมาร์ตโฟน (Mobile Push Notifications)**:
   - ส่งเข้า Telegram App (ทั้ง iOS และ Android) แจ้งเตือนแบบ Push เด้งหน้าจอล็อคทันที พร้อมพิกัด จำนวนดาวเทียม และลิงก์ Google Maps 1-Click
   - หน้าเว็บเป็น Responsive รองรับการเปิดบน Safari / Chrome บนมือถือ

4. **ผ่านการทดสอบโหด 30 รูปแบบ (30-Round Stress & Verification Passed)**:
   - ผ่านการทดสอบ 30 สถานการณ์จำลอง (กทม., เชียงใหม่, ภูเก็ต, ในรถยนต์ความเร็วสูง, สัญญาณอ่อน, ใต้ตึก, ในอาคาร, การกดรัว ฯลฯ) ผ่าน 100% (30/30)

---

## 🔌 การต่อวงจรฮาร์ดแวร์ (Hardware Wiring)

| ขาอุปกรณ์ (Module) | ขาบนบอร์ด ESP32 | หน้าที่ / คำอธิบาย |
| :--- | :--- | :--- |
| **GPS NEO-6M (VCC)** | **5V หรือ 3.3V** | ไฟเลี้ยงโมดูล GPS |
| **GPS NEO-6M (GND)** | **GND** | กราวด์ร่วม |
| **GPS NEO-6M (TX)**  | **GPIO 16 (RX2)** | ส่งข้อมูลพิกัด NMEA เข้า ESP32 |
| **GPS NEO-6M (RX)**  | **GPIO 17 (TX2)** | รับสัญญาณตั้งค่า |
| **Push Button (ขา 1)** | **GPIO 4** | ขาอ่านสัญญาณปุ่มกด (Active-LOW, Internal Pull-up) |
| **Push Button (ขา 2)** | **GND** | ต่อลงกราวด์ |
| **Buzzer (ขั้วบวก +)** | **GPIO 18** | สัญญาณส่งเสียง Beep แจ้งเตือน |
| **Buzzer (ขั้วลบ -)**  | **GND** | ต่อลงกราวด์ |
| **Status LED**       | **GPIO 2** | ไฟ Onboard LED แสดงสถานะเครื่อง |

---

## 📂 โครงสร้างโฟลเดอร์ของโปรเจกต์

```text
esp32-gps-sos-system/
├── firmware/
│   ├── esp32_gps_sos.ino      # ซอร์สโค้ด Arduino สำหรับบอร์ด ESP32
│   ├── platformio.ini         # ไฟล์คอนฟิกสำหรับ VSCode / PlatformIO
│   └── README_HARDWARE.md     # คู่มือและผังวงจรฮาร์ดแวร์ละเอียด
├── server/
│   ├── server.js              # Node.js Express + WebSocket Server
│   ├── package.json           # การตั้งค่า dependencies
│   └── public/
│       ├── index.html         # หน้า Web Dashboard ศูนย์เฝ้าระวัง
│       ├── style.css          # ธีม Emergency Dark Glassmorphism
│       └── app.js             # ตัวควบคุม WebSocket, แผนที่ Leaflet, เสียงไซเรน
└── tests/
    ├── test_30_rounds.js      # ชุดทดสอบอัตโนมัติ 30 รอบ (30-Round Test)
    └── firmware_simulator.py  # โปรแกรมจำลองการกดปุ่มและส่งพิกัด ESP32
```

---

## 🚀 ขั้นตอนการติดตั้งและเริ่มใช้งาน

### ขั้นตอนที่ 1: ติดตั้งและเปิด Web Dashboard Server
1. เข้าไปที่โฟลเดอร์เซิร์ฟเวอร์:
   ```bash
   cd esp32-gps-sos-system/server
   ```
2. ติดตั้งแพ็กเกจ (ทำครั้งแรก):
   ```bash
   npm install
   ```
3. เริ่มต้นรันเซิร์ฟเวอร์:
   ```bash
   node server.js
   ```
4. เปิดเบราว์เซอร์เข้าไปที่:
   - **บนคอมพิวเตอร์**: `http://localhost:3000`
   - **บนมือถือในเครือข่ายเดียวกัน**: `http://[IP_คอมพิวเตอร์ของคุณ]:3000`

---

### ขั้นตอนที่ 2: อัปโหลดโค้ดลงบอร์ด ESP32
1. เปิดไฟล์ `firmware/esp32_gps_sos.ino` ด้วย **Arduino IDE** (หรือใช้ PlatformIO)
2. ติดตั้งไลบรารีผ่าน Library Manager:
   - **TinyGPSPlus** (โดย Mikal Hart)
   - **ArduinoJson** (โดย Benoît Blanchon เวอร์ชัน 6.x)
3. แก้ไขการตั้งค่าหัวไฟล์:
   ```cpp
   const char* WIFI_SSID     = "ชื่อไวไฟของคุณ";
   const char* WIFI_PASSWORD = "รหัสไวไฟของคุณ";
   const char* SERVER_URL    = "http://192.168.1.XXX:3000/api/alert"; // IP ของคอมที่รัน Node.js
   ```
4. เลือกบอร์ดเป็น `ESP32 Dev Module` และเลือกพอร์ต COM ที่ถูกต้อง แล้วกด **Upload**

---

### ขั้นตอนที่ 3 (เสริม): ตั้งค่าแจ้งเตือนเข้า Telegram บนมือถือ
หากต้องการให้แจ้งเตือนเข้าแอป Telegram บนมือถือของคุณโดยตรง:
1. เปิดแอป Telegram ค้นหาบอท `@BotFather` พิมพ์ `/newbot` เพื่อรับ **Bot Token**
2. ค้นหาบอท `@userinfobot` พิมพ์ `/start` เพื่อดู **Id ของคุณ (Chat ID)**
3. นำ Token และ Chat ID ไปใส่ใน `esp32_gps_sos.ino`:
   ```cpp
   const bool  ENABLE_TELEGRAM    = true;
   const char* TELEGRAM_BOT_TOKEN = "123456789:ABCdef...";
   const char* TELEGRAM_CHAT_ID   = "987654321";
   ```

---

## 🧪 การรันชุดทดสอบ 30 รอบ (Verification 30 Rounds)

ผู้ใช้สามารถตรวจสอบความเสถียรของระบบด้วยการรันชุดทดสอบอัตโนมัติ 30 รอบได้ตลอดเวลา โดยเปิด Terminal แล้วสั่ง:

```bash
node esp32-gps-sos-system/tests/test_30_rounds.js
```

หรือสามารถใช้โปรแกรมจำลองฮาร์ดแวร์เพื่อกดทดสอบเองทีละครั้งได้ผ่าน Python:
```bash
python esp32-gps-sos-system/tests/firmware_simulator.py
```
