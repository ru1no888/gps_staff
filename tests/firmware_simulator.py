"""
ESP32 Hardware & GPS Firmware Simulator
จำลองการทำงานของบอร์ด ESP32 และโมดูล GPS NEO-6M เสมือนจริง
"""

import time
import json
import urllib.request
import urllib.error
import random
import sys

# Ensure UTF-8 output on Windows console
if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

SERVER_URL = "http://localhost:3000/api/alert"
DEVICE_ID = "ESP32-SIMULATED-HARDWARE"

def generate_nmea_fix():
    # Bangkok center base
    lat_base = 13.7563 + random.uniform(-0.015, 0.015)
    lng_base = 100.5018 + random.uniform(-0.015, 0.015)
    sats = random.randint(8, 14)
    speed = round(random.uniform(0.0, 45.0), 1)
    hdop = round(random.uniform(0.7, 1.4), 2)
    alt = round(random.uniform(10.0, 35.0), 1)
    return {
        "device_id": DEVICE_ID,
        "alert_type": "SOS_BUTTON",
        "latitude": round(lat_base, 6),
        "longitude": round(lng_base, 6),
        "altitude": alt,
        "speed_kmh": speed,
        "satellites": sats,
        "hdop": hdop,
        "gps_fix": True,
        "battery_level": random.randint(85, 99),
        "notes": "Triggered via ESP32 Hardware Simulator"
    }

def send_alert(payload):
    data = json.dumps(payload).encode('utf-8')
    req = urllib.request.Request(
        SERVER_URL,
        data=data,
        headers={"Content-Type": "application/json"}
    )
    start_time = time.time()
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            elapsed = (time.time() - start_time) * 1000
            res_body = json.loads(resp.read().decode('utf-8'))
            return True, resp.status, res_body, elapsed
    except urllib.error.URLError as e:
        return False, getattr(e, 'code', 500), str(e), 0

def main():
    print("=" * 65)
    print("🛰️  ESP32 & NEO-6M GPS HARDWARE SIMULATOR")
    print("=" * 65)
    print(f"📡 Target Server: {SERVER_URL}")
    print(f"🆔 Device ID: {DEVICE_ID}")
    print("=" * 65)

    if len(sys.argv) > 1 and sys.argv[1] == '--loop':
        count = int(sys.argv[2]) if len(sys.argv) > 2 else 5
        print(f"🚀 เริ่มการจำลองกดปุ่ม SOS อัตโนมัติ {count} ครั้ง...")
        for i in range(1, count + 1):
            p = generate_nmea_fix()
            ok, code, res, ms = send_alert(p)
            status_text = "✅ SUCCESS" if ok else "❌ FAILED"
            print(f"[{i}/{count}] {status_text} | Pos: ({p['latitude']}, {p['longitude']}) | Sats: {p['satellites']} | Time: {ms:.1f}ms")
            time.sleep(1)
        print("🎉 การจำลองเสร็จสมบูรณ์!")
    else:
        print("กด [Enter] เพื่อจำลองการกดปุ่ม SOS (หรือพิมพ์ 'exit' เพื่อออก):")
        while True:
            try:
                cmd = input("👉 กด Enter เพื่อส่ง SOS > ")
                if cmd.strip().lower() == 'exit':
                    break
                p = generate_nmea_fix()
                print(f"[GPIO 4] ตรวจพบการกดปุ่ม (Debounce 50ms)...")
                print(f"[GPS] ดึงข้อมูลพิกัดดาวเทียม: {p['latitude']}, {p['longitude']}")
                ok, code, res, ms = send_alert(p)
                if ok:
                    print(f"🎉 ส่งข้อมูลสำเร็จ! Alert ID: #{res.get('alert_id')} ({ms:.1f} ms)")
                else:
                    print(f"❌ ส่งข้อมูลล้มเหลว: {res}")
            except (KeyboardInterrupt, EOFError):
                break

if __name__ == "__main__":
    main()
