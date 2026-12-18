# 🛰️ งานระบบแจ้งเหตุฉุกเฉินและติดตามพิกัด GPS (ESP32-C3 GPS Emergency SOS System)

โฟลเดอร์นี้รวบรวมไฟล์ข้อมูล ซอร์สโค้ด ฮาร์ดแวร์ และระบบเว็บแดชบอร์ดสำหรับ **ระบบแจ้งเหตุฉุกเฉินและส่งพิกัด GPS พกพา** อย่างเป็นหมวดหมู่

---

## 📁 1. โครงสร้างไฟล์ทั้งหมดภายในโฟลเดอร์นี้

```
01_งานระบบ_GPS_SOS_Emergency/
├── data/                                 # 📂 คลังไฟล์ข้อมูลเฉพาะของงาน GPS
│   ├── gps_hardware_pinmap.csv           # ตารางผังการต่อขา GPIO ของ ESP32-C3 กับอุปกรณ์ต่างๆ
│   ├── gps_test_scenarios_30.json        # ชุดข้อมูลพิกัด GPS จำลอง 30 สถานการณ์ (กทม. และ ขอนแก่น)
│   └── api_spec_emergency_alert.json     # สเปก JSON Schema และ REST/WebSocket API ของระบบ Alert
│
├── firmware/                             # 📂 ซอร์สโค้ดสำหรับไมโครคอนโทรลเลอร์ ESP32-C3
│   ├── esp32c3_gps_wifimanager.ino       # โค้ดหลัก: บอร์ด ESP32-C3 + GPS + Smart WiFi Captive Portal
│   ├── esp32_gps_sos.ino                 # โค้ดเวอร์ชันดั้งเดิม (ESP32 ทั่วไป)
│   ├── esp32c3_gps_sos_test.ino          # โค้ดทดสอบโมดูล GPS NEO-6M แยกต่างหาก
│   ├── ESP32C3_FULL_SYSTEM_COPY_PASTE.txt # รวมโค้ดพร้อมคัดลอกลง Arduino IDE ได้ในคลิกเดียว
│   ├── ESP32C3_GPS_SOS_STANDALONE.ino    # โค้ดสำรองแบบ Standalone พร้อมคอมไพล์
│   ├── README_ESP32C3.md                 # คู่มือตั้งค่า Board Manager และ Tools ใน Arduino IDE
│   └── README_HARDWARE.md                # แผนผังฮาร์ดแวร์และการใช้พลังงานแบตเตอรี่
│
├── server/                               # 📂 เซิร์ฟเวอร์ Node.js และเว็บแดชบอร์ด Google Maps
│   ├── server.js                         # Node.js Express + WebSocket Server กระจายแจ้งเตือนเรียลไทม์
│   ├── package.json                      # รายการแพ็กเกจ dependencies
│   ├── public/                           # หน้าเว็บแดชบอร์ดศูนย์ควบคุม (Web Dashboard)
│   │   ├── index.html                    # หน้าจอติดตามแผนที่ Google Maps (Roadmap & Satellite)
│   │   ├── app.js                        # สคริปต์หน้าบ้าน เชื่อมต่อ WebSocket ปักหมุด และส่งเสียงไซเรน
│   │   ├── style.css                     # สไตล์หน้าตาศูนย์รับแจ้งเหตุฉุกเฉิน
│   │   └── assets/                       # ไฟล์ภาพและไอคอนประกอบ
│   └── node_modules/                     # โมดูลติดตั้งพร้อมรันได้ทันที
│
├── tests/                                # 📂 เครื่องมือทดสอบระบบอัตโนมัติ
│   ├── firmware_simulator.py             # สคริปต์ Python จำลองบอร์ด ESP32 ยิงพิกัด GPS สดเข้าเซิร์ฟเวอร์
│   └── test_30_rounds.js                 # สคริปต์รัน Stress Test 30 รูปแบบ (ผ่าน 100%)
│
├── QUICK_START_FOR_NEW_CHAT.txt          # สรุปคู่มือเริ่มใช้งานฉบับย่อ
├── esp32-gps-sos-system.zip              # ไฟล์ Zip สำรองชุดสมบูรณ์
└── README_งานระบบ_GPS.md                 # เอกสารอธิบายหน้านี้
```

---

## 📊 2. รายละเอียดไฟล์ข้อมูล (Data Files Breakdown)

| ไฟล์ข้อมูล | ประเภท | คำอธิบายและประโยชน์ |
| :--- | :---: | :--- |
| **`data/gps_hardware_pinmap.csv`** | CSV | ตารางบันทึกการต่อขาฮาร์ดแวร์อย่างละเอียด ระบุขา GPS RX/TX, OLED SDA/SCL, ปุ่ม BOOT (SOS), หลอด LED แสดงสถานะ และ Buzzer ไซเรน |
| **`data/gps_test_scenarios_30.json`** | JSON | ข้อมูลพิกัดละติจูด-ลองจิจูดจริง 30 จุดสำคัญ (รพ.ศรีนครินทร์, รพ.ขอนแก่น, สยาม, สนามบิน ฯลฯ) พร้อมค่าความเร็ว, จำนวนดาวเทียม, HDOP และประเภทการแจ้งเตือน เพื่อใช้เทสต์ระบบโดยไม่ต้องออกภาคสนาม |
| **`data/api_spec_emergency_alert.json`** | OpenAPI JSON | โครงสร้างข้อมูล JSON Payload ที่เซิร์ฟเวอร์รับจากบอร์ด ESP32 เพื่อใช้อ้างอิงการเชื่อมต่อกับระบบอื่น |

---

## 🚀 3. วิธีการเปิดใช้งานระบบ (Quick Start)

### ขั้นตอนที่ 1: เปิดเซิร์ฟเวอร์ Web Dashboard บนคอมพิวเตอร์
เปิด PowerShell แล้วเข้าไปที่โฟลเดอร์ `server`:
```powershell
cd "c:\Users\User\Downloads\intership\01_งานระบบ_GPS_SOS_Emergency\server"
node server.js
```
เปิดเบราว์เซอร์ไปที่: `http://localhost:3000`

### ขั้นตอนที่ 2: ทดสอบระบบโดยไม่ต้องใช้ฮาร์ดแวร์จริง (Simulation)
เปิด PowerShell อีกหน้าต่างหนึ่ง:
```powershell
# รันจำลองการกดปุ่ม SOS จากพิกัดสุ่มใน กทม.:
python "c:\Users\User\Downloads\intership\01_งานระบบ_GPS_SOS_Emergency\tests\firmware_simulator.py"

# หรือรันเทสต์ครบ 30 สถานการณ์อัตโนมัติ:
node "c:\Users\User\Downloads\intership\01_งานระบบ_GPS_SOS_Emergency\tests\test_30_rounds.js"
```
หน้าเว็บ `http://localhost:3000` จะส่งเสียงไซเรนฉุกเฉินและปักหมุดสีแดงบนแผนที่ทันที

### ขั้นตอนที่ 3: การต่อวงจรฮาร์ดแวร์จริง (ESP32-C3)
- **โมดูล GPS NEO-6M**: ขา TX ต่อเข้า **GPIO 4** / ขา RX ต่อเข้า **GPIO 5**
- **จอ OLED SSD1306**: ขา SDA ต่อเข้า **GPIO 6** / ขา SCL ต่อเข้า **GPIO 7**
- **ปุ่มกดฉุกเฉิน SOS**: กดปุ่ม **BOOT (GPIO 9)** บนตัวบอร์ด ESP32-C3 ได้ทันที
- **ลำโพง Buzzer**: ขั้วบวกต่อเข้า **GPIO 3**
