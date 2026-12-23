# ตัวทดลอง Kajok บน Tauri

`app/ui` และ `krajok-core` ตัวเดิมโดยไม่แก้ แต่ใช้ WebView ของ macOS แทน Electron มีหน้าต่างเดียว และเฉพาะ Mac
`src/host.js` ทำหน้าที่แทน `app/preload.js` และ `src/main.rs` แทนบางส่วนของ `app/main.js`

    ./build.sh      # ได้ out/Kajok Tauri Spike.app ; ใช้ CORE=<krajok-core> ADB=<adb> ถ้ามีอยู่แล้ว
    node measure.mjs "out/Kajok Tauri Spike.app" <Krajok.app> <โฟลเดอร์ dev ที่มี node_modules>

## ผลวัด 2026-12-23

macOS 27.2.1, Apple silicon, มือถือจำลอง `dev/fake_adb.py` (864x1920 H.264, ภาพมาราว 52 เฟรมต่อวินาที, เสียง Opus) ช่วงละ 10 วินาที
Tauri คือรอบ `covered` สุดท้าย ความหน่วงนับจากเฟรมถึงหน้าเว็บจนวาดลง canvas ไม่รวมมือถือ สาย และจอ

| | Electron (ตัดแล้ว) | Tauri |
|---|---|---|
| ขนาดแอป | 261 MB | 29 MB |
| zip | 119 MB | 10 MB |
| ภาพ | 52.5 fps | 52.7 fps |
| หน่วง p50 / p95 | 1.4 / 8.4 ms | 2 / 3 ms |
| CPU รวมทุก process | 32% | 41% (รอบอื่น 34-38%) |
| แรม (footprint รวม) | 336 MB | 224 MB |
| อัด MP4 (H.264 + AAC) | ได้ | ได้ |

- **ทุกรอบของ Tauri วัดตอนหน้าต่างไม่อยู่ในสายตา** (อยู่คนละ Space) ส่วน Electron รายงานว่ามองเห็น ความหน่วงจึงยังเทียบกันตรง ๆ ไม่ได้
- สองรอบจากห้ามีภาพสะดุดราว 285 ms และเสียงขาด 3-5 ครั้ง ตอนนั้นเครื่องโหลดสูง ยังไม่รู้สาเหตุแน่
- WebKit หยุด `requestAnimationFrame` เมื่อหน้าต่างไม่อยู่ในสายตา แม้ปิด background throttling แล้ว ภาพและการอัดจะหยุด `host.js` ใช้ตัวจับเวลาแทนในช่วงนั้น

## ยังไม่ได้ทดสอบ

มือถือจริง, iPhone, HEVC จริง (WebKit บอกว่ารองรับ), Windows และ macOS รุ่นเก่า (`AudioDecoder` อาจไม่มี)

## ยังไม่มี

หลายหน้าต่าง, App Mode, หน้าต่างลอย, กระจกใส, จำตำแหน่งหน้าต่าง, ยืมเมาส์, ลากไฟล์เข้าออก, เลือกไฟล์, เมนู, MCP, แจ้งรุ่นใหม่
