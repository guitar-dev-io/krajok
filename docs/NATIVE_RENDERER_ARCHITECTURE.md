# ตัวแสดงภาพ native

บน macOS ให้ระบบถอดรหัสและแสดงภาพเองได้ (`AVSampleBufferDisplayLayer`) เป็นตัวเลือกทดลองใน ตั้งค่า > ทั่วไป > หน้าต่าง
ค่าเริ่มต้นยังเป็น canvas ในหน้าเว็บ Windows และ Electron ใช้ canvas อย่างเดียว ผลวัดอยู่ใน [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md)

## ทางเดินของภาพ

    canvas (เดิม):  มือถือ -> krajok-core -> WebSocket -> หน้าเว็บ: VideoDecoder -> canvas
    macOS:          มือถือ -> krajok-core -> WebSocket ที่สอง (?view=1) -> desktop/src/picture.rs -> layer ใต้ WebView
                                          -> WebSocket เดิม: หัวของเฟรม 6 ไบต์ เสียง คำตอบ และเหตุการณ์

| ไฟล์ | หน้าที่ |
|---|---|
| `core/src/hub.rs` (`viewer`) | ส่งเฟรม H.264/HEVC ให้แอปแทนหน้าเว็บ ระหว่างที่แอปต่ออยู่ ภาพ JPEG/PNG และ AirPlay ไปหน้าเว็บเสมอ |
| `desktop/src/picture.rs` | แปลงเป็น `CMSampleBuffer` ส่งให้ layer และวางตำแหน่ง หมุน ตัดขอบ |
| `app/ui/native.js` | เจาะช่องในหน้าเว็บตรงที่ภาพอยู่ บอกตำแหน่ง และสลับไปกลับ |
| `app/ui/video.js` (`sys`) | ขนาดของภาพตอนที่ระบบเป็นผู้แสดง |

- canvas ยังอยู่ที่เดิมแต่โปร่งใส input จึงคำนวณตำแหน่งเหมือนเดิม ปุ่ม กรอบ เมนู และผังเกมอยู่บนภาพได้
- หัวของเฟรมมีเวลาของภาพ เสียงจึงเทียบกับภาพได้เหมือนเดิม
- ข้อมูลที่เข้ารหัสอยู่ถูกคัดลอกผ่าน CPU (WebSocket และ `CMBlockBuffer`) จึงไม่ใช่ zero-copy ภาพที่ถอดแล้วไม่ผ่าน WebView

## ทางกลับ

- จับภาพ อัดวิดีโอ และภาพสำหรับ AI: ขอเฟรมคืนให้หน้าเว็บก่อน แล้วคืนให้ระบบหลังจากนั้น 3 วินาที ระหว่างอัดจึงใช้ CPU เท่าเดิม
- layer ผิดพลาด: ล้างแล้วเริ่มจาก key frame ใหม่ ครบ 4 ครั้งกลับไปใช้ canvas และบอกผู้ใช้
- ตามไม่ทันเกิน 30 เฟรม: ข้ามไปที่ key frame ใหม่ ไม่ทิ้งเฟรมกลางทาง
- ย่อหรือซ่อนหน้าต่าง: ไม่ถอดรหัส กลับมาแล้วเริ่มจาก key frame
- ปิดได้ทันทีที่สวิตช์ ไม่ต้องเปิดแอปใหม่ (ค่า `native` ใน settings.json)

## ทดสอบ

    KAJOK_APP=desktop/target/release/kajok node dev/e2e_native.js              # LOOK= ตรวจภาพบนจอจริง ดูในไฟล์
    KAJOK_APP=desktop/target/release/kajok node dev/e2e_native.js view         # ซูม เต็มจอ ข้ามจอ ซ่อนแล้วแสดง
    KAJOK_NATIVE=1 KAJOK_APP=desktop/target/release/kajok node dev/e2e_more.js  # เทสต์เดิม โดยให้ macOS แสดงภาพ

## ยังไม่ได้ทำหรือยังไม่ได้ลอง

- มือถือจริงที่ลองแล้ว: Xiaomi 17 Ultra (สาย H.264 และ HEVC, WiFi เฉพาะจอนิ่ง) และ iPhone 8 (ภาพสดผ่านสาย) ยังไม่ได้ลองเครื่องหลับแล้วตื่น, เปิดต่อเนื่องหลายชั่วโมง
- ลากขอบหน้าต่าง: ภาพกับหน้าเว็บมาคนละทาง อาจเหลื่อมกันชั่วขณะ
- Windows: build และเปิดได้บนเครื่องของ GitHub กับมือถือจำลอง (`.github/workflows/tauri.yml`, `dev/smoke.js`) ภาพยังแสดงผ่าน WebView2 ตัวแสดงภาพ native ต้องเขียนแยก (Media Foundation + Direct3D) ควรวัด WebView2 บนเครื่องจริงก่อน
