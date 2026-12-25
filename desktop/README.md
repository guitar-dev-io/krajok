# Kajok บน Tauri

หน้าต่างของ Kajok ที่ใช้ WebView ของระบบแทน Electron โดยใช้ `app/ui` และ `krajok-core` ตัวเดิมโดยไม่แก้
โค้ดชุดเดียวใช้ทั้ง macOS และ Windows ระหว่างนี้ตัวที่ปล่อยให้ผู้ใช้ยังเป็น Electron (`app/main.js`)

| ไฟล์ | แทนอะไรใน Electron |
|---|---|
| `src/main.rs`, `src/windows.rs`, `src/host.rs` | `app/main.js` |
| `src/host.js` | `app/preload.js` และส่วนที่ WebKit ไม่มี |
| `src/ai.rs`, `src/args.rs` | `app/ai.js`, `app/args.js` |
| `src/sys.rs` | สิ่งที่แต่ละระบบทำต่างกัน |
| `src/picture.rs` | ไม่มีใน Electron: ให้ macOS แสดงภาพเอง ดู [docs/NATIVE_RENDERER_ARCHITECTURE.md](../docs/NATIVE_RENDERER_ARCHITECTURE.md) |
| `src/driver.rs`, `src/driver.js` | ใช้ในเทสต์เท่านั้น (feature `driver`) |

## Build และทดสอบ

    desktop/build.sh        # Mac: out/Kajok - Mirror.app ; ใช้ CORE= และ ADB= ถ้ามีไฟล์อยู่แล้ว ; --zip และ arm64|x64 ทำไฟล์แบบที่ปล่อย
    (cd desktop && cargo test && cargo build --release --features driver)
    (cd core && cargo build --release --features fake-bt,fake-aoa)   # มือถือจริงที่เสียบอยู่ไม่เข้ามาในเทสต์
    KAJOK_APP=desktop/target/release/kajok node dev/e2e_android.js   # เทสต์เดิม บน Tauri ; ไม่ใส่ KAJOK_APP = Electron

การตั้งค่าอยู่ใน `Krajok Tauri` แยกจากตัว Electron และคัดลอกของเดิมมาให้ครั้งแรก

## ยังไม่ได้ทดสอบ

- Windows: GitHub build ให้ทุกครั้งที่ push branch `tauri` และเปิดทดสอบกับมือถือจำลอง (`.github/workflows/tauri.yml`) ได้สองแบบ: `…-windows-x64-portable.zip` แตกแล้วเปิดได้เลย และ `….msi` (`kajok.wxs`) ติดตั้งให้ผู้ใช้คนเดียว ไม่ต้องเป็นผู้ดูแลเครื่อง ทั้งสองเก็บการตั้งค่าไว้ที่ `%APPDATA%\Krajok Tauri` ยังไม่เคยลองบนเครื่อง Windows ของผู้ใช้กับมือถือจริง
- ยืมเมาส์บน Mac (Relative Pointer, UHID): เขียนแล้ว `e2e_uhid.js` และท้าย `e2e_direct.js` ต้องรันตอนไม่มีใครใช้เครื่อง
- ย่อหน้าต่าง (เทสต์ใช้ซ่อนแทนด้วย `KAJOK_HIDE=1`), ลากไฟล์เข้าออก, เลือกไฟล์, คัดลอกภาพ, กระจกใส และ iPhone จริง: ต้องลองด้วยมือ
- `AudioDecoder` มีใน Safari 26 ขึ้นไป macOS ที่เก่ากว่านั้นอาจไม่มีเสียง
