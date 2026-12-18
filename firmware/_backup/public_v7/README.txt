public_v7 — สแนปช็อตหลังย้ายแผนที่จาก Leaflet เป็น MapLibre GL JS 4.7.1
วันที่: 2026-12-08
การเปลี่ยนแปลง:
- app.js / index.html / village-model.js / style.css: ย้าย engine แผนที่เป็น MapLibre (2D ครบ parity)
  + เพิ่มโหมด 3D (ปุ่ม "⛰️ 3D"): terrain (AWS Terrarium), hillshade, อาคาร 3D (OpenFreeMap),
    บล็อกบ้านในหมู่บ้าน 3D ตามหมวด
- ไทล์ฟรีไม่ต้องใช้คีย์: OpenFreeMap (ถนน) + Esri World Imagery (ดาวเทียม)
- server.js ไม่ถูกแก้ในเฟสนี้ (ใช้ server_v6_server.js เดิม)
หมายเหตุ: ทดสอบผ่านเบราว์เซอร์แล้ว (2D: หมุด/trail/toggle/follow; 3D: เอียงกล้อง/บล็อก/รอดการสลับดาวเทียม)

[อัปเดต 2026-12-08] ขัดเกลา 3D: ลบ buildings-3d ที่ซ้ำกับ Liberty, ซ่อนหมุดบ้าน 2D ตอนเปิด 3D, แก้บั๊ก follow ค้าง pitch (follow เคารพ viewPitch/viewBearing + จำการหมุนเอง)
[Phase 2 - ฟีเจอร์ 1 เสร็จ 2026-12-08] ส่งหน่วยใกล้สุด: ส่วน "หน่วยใกล้สุด" ในแผงเคส (รพ.เรียงระยะ haversine + ตำรวจใกล้สุด + ปุ่มนำทาง Google Maps ฟรี) + เส้นประแดงจุดเหตุ->รพ.ใกล้สุดบนแผนที่ (dispatch-line) แก้ app.js อย่างเดียว
[Phase 2 - ฟีเจอร์ 2 เสร็จ 2026-12-08] แจ้งเตือนอยู่กับที่นานเกินไป: ฝั่งเซิร์ฟเวอร์ (server.js) ตรวจ dwell — อยู่ในรัศมี 20 ม. นานเกิน 15 นาที = stationary (ส่งผ่าน POSITION/INIT_STATE); ฝั่งไคลเอนต์ (app.js) ป้าย "⏱️ อยู่กับที่นาน" ในรายการ+แผงเคส, วงแหวนสีเหลืองกะพริบบนหมุดแผนที่ (style.css .dev-marker.stationary), เสียงเตือนเบา (playSoftChime) ตอนเปลี่ยนเป็น stationary
  * เพิ่มไฟล์สำรองเซิร์ฟเวอร์: firmware/_backup/server_v7_server.js (มีฟีเจอร์ 2)
  * ทดสอบผ่านเบราว์เซอร์แล้ว: เซิร์ฟเวอร์ broadcast stationary:true, ไคลเอนต์ขึ้นป้าย+วงแหวน, sim ที่ขยับไม่ถูกแจ้งผิด (ไม่มี false positive)
[Phase 2 - ฟีเจอร์ 3 เสร็จ 2026-12-08] ประเภทผู้พิการ 7 ชนิด (การเห็น/การได้ยิน-สื่อความหมาย/การเคลื่อนไหว-ร่างกาย/จิตใจ-พฤติกรรม/สติปัญญา/การเรียนรู้/ออทิสติก):
  - server.js: เพิ่ม 'disability_type' ใน PROFILE_FIELDS (whitelist — ถ้าไม่เพิ่มค่าจะไม่ถูกบันทึก) + ค่าคงที่ DISABILITY_TYPES_TH + createSimDevice กำหนด disability_type ให้เคสหมวด DISABILITY (ดึงจากบ้าน village ถ้ามี ไม่งั้นสุ่ม)
  - app.js: ค่าคงที่ DISABILITY_TYPES + แถว "♿ ประเภทความพิการ: …" ในแผงเคส (เฉพาะหมวดผู้พิการที่มีค่า) + dropdown ในฟอร์ม (เติม option จาก DISABILITY_TYPES, โชว์เฉพาะตอนเลือกหมวดผู้พิการ ผ่าน syncDisabilityVisibility) + onsubmit ลบ disability_type ถ้าไม่ใช่หมวด DISABILITY (กันค่าค้าง)
  - index.html: <select name="disability_type"> ใน #pfDisabilityWrap (hidden เริ่มต้น) ใต้ช่องโรคประจำตัว
  - village-model.js: toProfile ส่ง disability_type
  - village.json: แก้บ้านผู้พิการ 2 หลังให้ disability_type ตรง conditions (การเคลื่อนไหว/ร่างกาย, การเห็น)
  * ไฟล์สำรอง: server_v8_server.js + data_v8/village.json + public_v7 (app.js/index.html/village-model.js อัปเดตแล้ว)
  * ทดสอบผ่านเบราว์เซอร์: สร้าง sim หมวดผู้พิการ -> ได้ disability_type จากบ้าน village, แผงเคสขึ้นแถวประเภท, ฟอร์ม dropdown 7 ตัวเลือกโชว์/ซ่อนตามหมวดถูกต้อง + จำค่าเดิม, workflow Opus->implementer->reviewer (reviewer ผ่าน ไม่มีบั๊ก)
