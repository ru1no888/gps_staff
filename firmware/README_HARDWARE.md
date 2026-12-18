# ผังการต่อวงจรและคู่มือฮาร์ดแวร์ (Hardware Wiring & Schematics)

## 1. รายการอุปกรณ์ (Bill of Materials)
1. **ESP32 Development Board** (NodeMCU-32S หรือ ESP32 DevKit V1)
2. **GPS Module** (U-blox NEO-6M, NEO-7M หรือ NEO-8M พร้อมเสาอากาศ Patch Antenna)
3. **หน้าจอ OLED I2C 0.96 นิ้ว** (SSD1306 128x64 จอสีฟ้า/เหลือง)
4. **Push Button** (สวิตช์ปุ่มกดฉุกเฉิน Tactile Switch หรือปุ่มฉุกเฉินพร้อมไฟ LED)
5. **Active Buzzer 5V/3.3V** (ลำโพงส่งเสียงเตือน Beep)
6. **สาย Jumper Wires** (ตัวเมีย-ตัวเมีย / ตัวผู้-ตัวเมีย)
7. **แหล่งจ่ายไฟ**: สาย Micro-USB หรือ แบตเตอรี่ Li-Po 3.7V / Power Bank 5V

---

## 2. ตารางการเชื่อมต่อขา (Pin Connections)

| อุปกรณ์ | ขาอุปกรณ์ | ขาบนบอร์ด ESP32 | หน้าที่ / หมายเหตุ |
| :--- | :--- | :--- | :--- |
| **GPS NEO-6M** | **VCC** | **3.3V หรือ 5V** | ไฟเลี้ยงโมดูล GPS |
| **GPS NEO-6M** | **GND** | **GND** | กราวด์ร่วม |
| **GPS NEO-6M** | **TX** | **GPIO 16 (RX2)** | ส่งข้อมูล NMEA เข้า ESP32 (Hardware Serial 2) |
| **GPS NEO-6M** | **RX** | **GPIO 17 (TX2)** | ส่งคำสั่งตั้งค่าจาก ESP32 ไปโมดูล |
| **OLED SSD1306** | **VCC** | **3.3V** | ไฟเลี้ยงหน้าจอ OLED |
| **OLED SSD1306** | **GND** | **GND** | กราวด์ร่วม |
| **OLED SSD1306** | **SDA** | **GPIO 21** | สัญญาณ I2C Data |
| **OLED SSD1306** | **SCL** | **GPIO 22** | สัญญาณ I2C Clock |
| **Push Button** | ขา 1 | **GPIO 4** | ขาสัญญาณตรวจจับการกด (ใช้ Internal PULLUP ในโค้ด) |
| **Push Button** | ขา 2 | **GND** | ต่อเข้ากราวด์ (เมื่อกดจะดึงเป็นระดับ LOW) |
| **Buzzer (ตัวส่งเสียง)** | ขาบวก (+) | **GPIO 18** | สัญญาณส่งเสียงเตือน |
| **Buzzer (ตัวส่งเสียง)** | ขาลบ (-) | **GND** | กราวด์ |
| **Status LED** | Onboard | **GPIO 2** | ไฟแสดงสถานะบนตัวบอร์ด ESP32 อัตโนมัติ |

---

## 3. แผนผังการต่อวงจร (ASCII Schematic Diagram)

```text
       +---------------------------------------------+
       |                 ESP32 BOARD                 |
       |                                             |
       |  [3.3V/5V] ------> VCC (GPS NEO-6M)         |
       |  [GND] ----------> GND (GPS NEO-6M)         |
       |  [GPIO 16] <------ TX  (GPS NEO-6M)         |
       |  [GPIO 17] ------> RX  (GPS NEO-6M)         |
       |                                             |
       |  [3.3V] ---------> VCC (OLED SSD1306)       |
       |  [GND] ----------> GND (OLED SSD1306)       |
       |  [GPIO 21] ------> SDA (OLED SSD1306)       |
       |  [GPIO 22] ------> SCL (OLED SSD1306)       |
       |                                             |
       |  [GPIO 4]  <------+                         |
       |                   |                         |
       |                 [===]  PUSH BUTTON (SOS)    |
       |                   |                         |
       |  [GND]  <---------+                         |
       |                                             |
       |  [GPIO 18] ------> (+) BUZZER               |
       |  [GND]     ------> (-) BUZZER               |
       +---------------------------------------------+
```
