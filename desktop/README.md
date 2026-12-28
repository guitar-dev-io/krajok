# หน้าต่างของ Kajok

ใช้ [Tauri](https://tauri.app) และ WebView ของระบบ แสดงหน้าเว็บใน `app/ui` และเปิด `krajok-core` หนึ่งตัวต่อหนึ่งหน้าต่าง
โค้ดชุดเดียวใช้ทั้ง macOS และ Windows ถึงรุ่น 1.6.3 มีอีกตัวที่ใช้ Electron ซึ่งเอาออกแล้ว

| ไฟล์ | ทำอะไร |
|---|---|
| `src/main.rs`, `src/windows.rs` | เปิดโปรแกรม เมนู และหน้าต่าง |
| `src/host.rs`, `src/host.js` | `window.host` ที่หน้าเว็บเรียก และส่วนที่ WebKit ไม่มี |
| `src/ai.rs`, `src/args.rs` | การต่อกับโปรแกรม AI และตัวเลือกใน command line |
| `src/sys.rs` | สิ่งที่แต่ละระบบทำต่างกัน |
| `src/picture.rs` | ให้ macOS แสดงภาพเอง ดู [docs/NATIVE_RENDERER_ARCHITECTURE.md](../docs/NATIVE_RENDERER_ARCHITECTURE.md) |
| `src/driver.rs`, `src/driver.js` | ใช้ในเทสต์เท่านั้น (feature `driver`) |

## Build และทดสอบ

    desktop/build.sh        # Mac: out/Kajok - Mirror.app ; ใช้ CORE= และ ADB= ถ้ามีไฟล์อยู่แล้ว ; --zip และ arm64|x64 ทำไฟล์แบบที่ปล่อย
    (cd desktop && cargo test && cargo build --release --features driver)
    (cd core && cargo build --release --features fake-bt,fake-aoa)   # มือถือจริงที่เสียบอยู่ไม่เข้ามาในเทสต์
    node dev/e2e_android.js

การตั้งค่าอยู่ใน `Krajok Tauri` ครั้งแรกจะคัดลอกของตัวเดิม (`Krajok`) มาให้

## ยังไม่ได้ทดสอบ

- Windows: GitHub build ให้ทุกครั้งที่ push และเปิดทดสอบกับมือถือจำลอง (`.github/workflows/tauri.yml`) ได้สองแบบ: `…-windows-x64-portable.zip` แตกแล้วเปิดได้เลย และ `….msi` (`kajok.wxs`) ติดตั้งให้ผู้ใช้คนเดียว ไม่ต้องเป็นผู้ดูแลเครื่อง ทั้งสองเก็บการตั้งค่าไว้ที่ `%APPDATA%\Krajok Tauri` ยังไม่เคยลองบนเครื่อง Windows ของผู้ใช้กับมือถือจริง
- ยืมเมาส์บน Mac (Relative Pointer, UHID): เขียนแล้ว `e2e_uhid.js` และท้าย `e2e_direct.js` ต้องรันตอนไม่มีใครใช้เครื่อง
- ย่อหน้าต่าง (เทสต์ใช้ซ่อนแทนด้วย `KAJOK_HIDE=1`), ลากไฟล์เข้าออก, เลือกไฟล์, คัดลอกภาพ, กระจกใส และ iPhone จริง: ต้องลองด้วยมือ
- `AudioDecoder` มีใน Safari 26 ขึ้นไป macOS ที่เก่ากว่านั้นอาจไม่มีเสียง
