# คู่มือการทดสอบระบบบนบอร์ด ESP32-C3 (ESP32-C3 Super Mini / DevKitC-02)

บอร์ด **ESP32-C3** ใช้สถาปัตยกรรม RISC-V 32-bit (Single-Core 160MHz) ซึ่งมีความแตกต่างจาก ESP32 รุ่นดั้งเดิม (ESP32-WROOM/32S) ดังนี้:
1. **ESP32-C3 ไม่มี UART2**: ในโค้ดจึงเปลี่ยนมาใช้ **UART1** และแมปขาไปที่ **GPIO 4 (RX)** และ **GPIO 5 (TX)**
2. **ปุ่ม BOOT ในตัว (GPIO 9)**: สามารถใช้ปุ่ม **BOOT** บนตัวบอร์ดกดส่งสัญญาณ SOS ได้ทันทีโดยไม่ต้องต่อสวิตช์ภายนอกเพิ่ม
3. **พิน I2C สำหรับจอ OLED**: ใช้ **GPIO 6 (SDA)** และ **GPIO 7 (SCL)** พร้อมระบบ I2C Auto-Scanner ตรวจหาแอดเดรสจออัตโนมัติ (0x3C / 0x3D)

---

## 🔌 1. ตารางการต่อวงจรสำหรับ ESP32-C3 (Wiring Table)

| อุปกรณ์ภายนอก | ขาอุปกรณ์ | ขาบน ESP32-C3 | คำอธิบาย / หมายเหตุ |
| :--- | :--- | :--- | :--- |
| **GPS NEO-6M** | **VCC** | **3.3V หรือ 5V** | ไฟเลี้ยงโมดูล GPS |
| **GPS NEO-6M** | **GND** | **GND** | กราวด์ร่วม |
| **GPS NEO-6M** | **TX** | **GPIO 4** | ขา RX1 ของ ESP32-C3 รับข้อมูล NMEA |
| **GPS NEO-6M** | **RX** | **GPIO 5** | ขา TX1 ของ ESP32-C3 |
| **OLED SSD1306** | **VCC** | **3.3V** | ไฟเลี้ยงหน้าจอ 0.96 นิ้ว |
| **OLED SSD1306** | **GND** | **GND** | กราวด์ร่วม |
| **OLED SSD1306** | **SDA** | **GPIO 6** | ขาสัญญาณข้อมูล I2C Data |
| **OLED SSD1306** | **SCL** | **GPIO 7** | ขาสัญญาณนาฬิกา I2C Clock |
| **ปุ่มกด SOS** | ขาใดก็ได้ | **GPIO 9 (ปุ่ม BOOT)** | **มีปุ่ม BOOT บนบอร์ดให้กดได้เลย** หรือต่อปุ่มภายนอกเข้า GND |
| **Buzzer ลำโพง**| ขั้วบวก (+) | **GPIO 3** | สัญญาณเสียง Beep (ถ้ามี) |
| **Buzzer ลำโพง**| ขั้วลบ (-) | **GND** | กราวด์ |
| **Onboard LED** | - | **GPIO 8** | ไฟ LED สีน้ำเงินบนบอร์ด ESP32-C3 Super Mini |

---

## ⚙️ 2. การตั้งค่าใน Arduino IDE ก่อนอัปโหลด

1. ไปที่เมนู **Tools (เครื่องมือ)**:
   - **Board**: เลือก `ESP32C3 Dev Module`
   - **USB CDC On Boot**: เลือก `Enabled` *(สำคัญมาก เพื่อให้มองเห็น Serial Monitor)*
   - **CPU Frequency**: `160MHz`
   - **Flash Frequency**: `80MHz`
   - **Flash Mode**: `DIO` หรือ `QIO`
   - **Port**: เลือกพอร์ต COM ของบอร์ด ESP32-C3
2. เปิดไฟล์: [`firmware/esp32c3_gps_sos_test.ino`](file:///c:/Users/USER/Downloads/ALL_PROKJECT/esp32-gps-sos-system/firmware/esp32c3_gps_sos_test.ino)
3. ตรวจสอบชื่อ WiFi และ IP ของเซิร์ฟเวอร์คอมพิวเตอร์:
   ```cpp
   const char* WIFI_SSID     = "ชื่อWiFiของคุณ";
   const char* WIFI_PASSWORD = "รหัสWiFiของคุณ";
   const char* SERVER_URL    = "http://192.168.1.112:3000/api/alert";
   ```
4. กดปุ่ม **Upload** 

---

## 🎮 3. คำสั่งทดสอบผ่าน Serial Monitor (Baud: 115200)

เมื่อเปิด Serial Monitor คุณสามารถทดสอบระบบได้ 3 รูปแบบ:
1. **กดปุ่ม BOOT (GPIO 9) บนตัวบอร์ด**: บอร์ดจะส่งเสียง Beep และส่งข้อมูลพิกัดดาวเทียมเข้า Web Dashboard และ Google Maps ทันที
2. **พิมพ์คำสั่งผ่านคอนโซล Serial Monitor**:
   - พิมพ์ `sos` แล้วกด Enter ➔ สั่งยิงสัญญาณฉุกเฉินจำลองทันที
   - พิมพ์ `gps` แล้วกด Enter ➔ ตรวจสอบสถานะการรับส่งข้อมูลของ GPS NEO-6M และดูจำนวนไบต์
   - พิมพ์ `ping` แล้วกด Enter ➔ ส่งสัญญาณ Ping เช็คสถานะการเชื่อมต่อไปยัง Node.js Server
