# เทียบ Kajok กับ ya-webadb และ QtScrcpy

อ่านซอร์สเมื่อ 23 ธันวาคม 2026 โดยอ่านอย่างเดียว ไม่ได้รันโค้ดของทั้งสองโปรเจกต์ และไม่ได้คัดลอกโค้ดมาใช้ ส่วนที่เพิ่มใน Kajok เขียนใหม่ทั้งหมด

| โปรเจกต์ | commit | สัญญาอนุญาต | สิ่งที่ต้องพึ่ง |
|---|---|---|---|
| [ya-webadb](https://github.com/yume-chan/ya-webadb) | `3722d66` (16 ธ.ค. 2026) | MIT | เบราว์เซอร์ที่มี WebUSB และ WebCodecs หรือ Node.js |
| [QtScrcpy](https://github.com/barry-ran/QtScrcpy) | `b018bec` (15 ต.ค. 2026) | Apache-2.0 | Qt, FFmpeg |
| QtScrcpyCore (submodule) | `9e388b8` (8 ส.ค. 2026) | Apache-2.0 | Qt, FFmpeg |
| Kajok | สาขา `tauri` | MIT | รอบนี้ไม่เพิ่ม crate ใหม่ เปิดใช้ `signal` ของ `tokio` ที่มีอยู่แล้ว |

ทั้ง MIT และ Apache-2.0 ใช้ร่วมกับ MIT ของ Kajok ได้ แต่ถ้าวันหน้าคัดลอกโค้ดจริงต้องแนบข้อความสัญญาอนุญาตของต้นทางไปด้วย

## สรุป

| # | เรื่อง | ก่อนรอบนี้ | ตอนนี้ | ที่ทำ |
|---|---|---|---|---|
| 1 | WebUSB / WebADB | Missing | Missing | ไม่ทำ มีเหตุผลด้านล่าง |
| 2 | Browser Mirroring | Missing | Missing | ไม่ทำ มีเหตุผลด้านล่าง |
| 3 | Alternative ADB Transport | Partial | Partial | ไม่ทำทาง USB ตรง ใช้ adb server เดิม |
| 4 | Group Control | Missing | Existing | เพิ่ม |
| 5 | Headless Recording | Missing | Existing (Android) | เพิ่ม |
| 6 | APK Drag & Drop | Partial | Existing | แก้ RAM และบอกความคืบหน้า |
| 7 | File Drag & Drop | Partial | Existing | แก้ RAM วันที่ของไฟล์ และบอกความคืบหน้า |
| 8 | Pixel-perfect Resize | Partial | Existing | จัดขอบภาพให้ตรงพิกเซลของจอ |
| 9 | Black Border Removal | Existing | Existing | ไม่ต้องแก้ |
| 10 | Custom ADB Commands | Missing | Existing | เพิ่ม |
| 11 | Native Rendering | Existing (Mac) | Existing (Mac) | ไม่ต้องแก้ |
| 12 | Frame Buffer Management | Existing | Existing | ไม่ต้องแก้ |
| 13 | Asynchronous Video Pipeline | Existing | Existing | ไม่ต้องแก้ |

## Feature and Function Mapping

ในคอลัมน์ต้นทาง `ya:` คือ `ya-webadb/libraries/`, `Qt:` คือ `QtScrcpy/QtScrcpy/` และ `Core:` คือ `QtScrcpyCore/src/`

| # | ไฟล์ต้นทาง | ฟังก์ชันหรือคลาส | วิธีทำงาน | ที่ตรงกันใน Kajok |
|---|---|---|---|---|
| 1 | `ya:adb-daemon-webusb/src/device.ts` | `AdbDaemonWebUsbDevice.connect`, `AdbDaemonWebUsbConnection` | จองช่อง USB ของ adb ในหน้าเว็บ แล้วส่งแพ็กเก็ต adb หัว 24 ไบต์ด้วย `transferOut` / `transferIn` | ไม่มี Kajok คุยกับ adb server ที่ `core/src/adb.rs` `open` |
| 2 | `ya:adb-scrcpy/src/client.ts`, `ya:scrcpy-decoder-webcodecs/` | `AdbScrcpyClient.start` และตัวถอดรหัส WebCodecs | หน้าเว็บเปิด scrcpy server ผ่าน adb เอง แล้วถอดรหัสและวาดในแท็บ | `core/src/android.rs` `Droid::open`, `app/ui/video.js` `Screen` ใช้ในหน้าต่างของโปรแกรมเท่านั้น |
| 3 | `ya:adb/src/daemon/transport.ts`, `dispatcher.ts`, `ya:adb/src/server/client.ts` | `AdbDaemonTransport`, `AdbPacketDispatcher`, `AdbServerClient` | เลือกได้ว่าจะคุยกับมือถือตรงหรือผ่าน adb server | `core/src/adb.rs` ตรงกับ `AdbServerClient` ส่วน `core/src/aoa/` เป็นทาง USB ที่ไม่ใช้ adb |
| 4 | `Qt:groupcontroller/groupcontroller.cpp` | `GroupController::mouseEvent`, `keyEvent`, `postTextInput` | เครื่องนำส่งเหตุการณ์เมาส์และคีย์ให้ทุกเครื่อง โดยแปลงตามขนาดภาพของแต่ละเครื่อง | **ใหม่** `app/ui/group.js` `lead`, `relay` และ `app/ui/input.js` `Input.echo` |
| 5 | `Core:device/recorder/recorder.cpp`, `Qt:ui/dialog.cpp` | `Recorder::write`, `Recorder::run` และตัวเลือกไม่แสดงภาพ | เขียนแพ็กเก็ต H.264 ลงไฟล์ด้วย FFmpeg โดยไม่เข้ารหัสซ้ำ | **ใหม่** `core/src/record.rs` และ `core/src/mp4.rs` `Mp4` |
| 6 | `Core:device/filehandler/filehandler.cpp`, `ya:android-bin/src/pm.ts` | `FileHandler::onInstallApkRequest`, `PackageManager.installStream` | Qt เรียก `adb install` ส่วน ya-webadb ส่ง APK เป็นสายเข้า `cmd package install` | `app/ui/drop.js` `sendFile` → `android.rs` `Droid::app` → **แก้** `adb.rs` `run_from` |
| 7 | `Core:device/filehandler/filehandler.cpp`, `ya:adb/src/service/sync/service.ts` | `FileHandler::onPushFileRequest`, `Service.write` | Qt เรียก `adb push` แล้วแจ้งแกลเลอรี ส่วน ya-webadb เขียนโปรโตคอล sync เป็นสาย | `drop.js` → `android.rs` `Droid::push` → **แก้** `adb.rs` `send_file` |
| 8 | `Qt:ui/videoform.cpp` | `VideoForm::resizeSquare` | ย่อขยายหน้าต่างให้เท่าขนาดภาพจริง | `app/ui/app.js` `layoutView` โหมด `orig` **แก้**ให้ขอบตรงพิกเซล |
| 9 | `Qt:ui/videoform.cpp`, `Qt:uibase/keepratiowidget.cpp` | `VideoForm::removeBlackRect`, `KeepRatioWidget::goodSize` | คำนวณขนาดที่พอดีภาพ แล้วปรับหน้าต่าง | `app.js` `refit` → `desktop/src/windows.rs` `fit` ปรับเองเมื่อภาพเปลี่ยนรูปด้วย |
| 10 | `Qt:ui/dialog.cpp`, `Core:adb/adbprocess.cpp` | ช่อง `adbCommandEdt` | ส่งข้อความที่พิมพ์ให้โปรแกรม `adb` | **ใหม่** `app/ui/shell.js` → `android.rs` `Droid::shell` → `adb.rs` `hear` |
| 11 | `Qt:render/qyuvopenglwidget.cpp`, `Core:device/decoder/vtdecoder.mm` | `QYUVOpenGLWidget::updateTextures` และ VideoToolbox กับ Metal | อัปโหลด YUV เป็น texture แล้วแปลงสีด้วย shader หรือถอดด้วยชิปแล้ววาดด้วย Metal | `desktop/src/picture.rs` `show`, `sample` ส่งภาพที่ยังไม่ถอดให้ `AVSampleBufferDisplayLayer` |
| 12 | `Core:device/decoder/videobuffer.cpp`, `ya:scrcpy-decoder-webcodecs/src/video/render/flow-control.ts` | `VideoBuffer::offerDecodedFrame`, `RendererController` | เก็บภาพล่าสุดไว้ภาพเดียว ภาพที่วาดไม่ทันถูกทิ้งและนับไว้ | `core/src/hub.rs` ช่องภาพ 12 ภาพ และ `video.js` `Screen.push`, `Screen.paint` เก็บภาพใหม่สุดภาพเดียว |
| 13 | `Core:device/demuxer/demuxer.cpp`, `ya:scrcpy-decoder-webcodecs/src/video/utils/video-decoder-stream.ts` | `Demuxer::run`, `VideoDecoderStream` | Qt อ่าน socket ในเธรดแยก ส่วน ya-webadb ต่อเป็น stream และเริ่มตัวถอดใหม่เมื่อเบราว์เซอร์เรียกคืน | `android.rs` `pump` งาน async ของ Tokio และ `video.js` `Screen.check` เริ่มตัวถอดที่เงียบใหม่ |

## ข้อดี ข้อจำกัด และผลต่อทรัพยากร

| # | ข้อดีของต้นทาง | ข้อจำกัดของต้นทาง | ผลต่อ RAM / CPU / ขนาดแอปใน Kajok | ปรับให้เข้ากับ Rust + Tauri |
|---|---|---|---|---|
| 1 | ไม่ต้องลงโปรแกรม | ใช้ได้เฉพาะเบราว์เซอร์ตระกูล Chromium และจองสายพร้อม adb server ไม่ได้ | ยังไม่ได้วัดเพราะไม่ได้ทำ | WKWebView ของ Tauri บน Mac ไม่มี WebUSB |
| 2 | เปิดจากเบราว์เซอร์ได้ | ต้องเปิดช่องทางให้หน้าเว็บคุมมือถือ | ยังไม่ได้วัดเพราะไม่ได้ทำ | ต้องเพิ่มเซิร์ฟเวอร์ การยืนยันตัวตน และ TLS |
| 3 | ไม่ต้องมีโปรแกรม adb | ต้องดูแลกุญแจ RSA และการจับคู่ TLS เอง | ตัดไฟล์ adb ออกได้ แต่เพิ่มโค้ดโปรโตคอลทั้งชุด | ทำได้ด้วย `nusb` ที่มีอยู่ แต่จะเป็น backend ซ้ำ |
| 4 | คุมหลายเครื่องจากเครื่องเดียว | เครื่องที่จอคนละแบบอาจแตะไม่ตรงปุ่ม | ไม่มีโปรเซสหรือ manager เพิ่ม | หน้าต่างคุยกันด้วย `BroadcastChannel` และแต่ละหน้าต่างแปลงพิกัดให้เครื่องของตน |
| 5 | ไม่เสียคุณภาพและใช้ CPU น้อย | Qt อัดเฉพาะภาพ ไม่มีเสียง | ดูผลวัดข้อ 5 | เขียน MP4 แบบแบ่งท่อนใน Rust ไม่ต้องใช้ FFmpeg |
| 6–7 | ส่งไฟล์ใหญ่ได้โดยไม่กิน RAM | Qt ต้องเปิดโปรเซส `adb` ทุกไฟล์ | ดูผลวัดข้อ 6 และ 7 | อ่านจากดิสก์ทีละ 64 KB ลงโปรโตคอลเดิม |
| 8–9 | ภาพคมและไม่มีขอบดำ | ผู้ใช้ต้องกดเอง | ไม่มีผลที่วัดได้ | คำนวณใน `layoutView` จุดเดียว |
| 10 | ใช้คำสั่งที่โปรแกรมยังไม่มีปุ่มได้ | Qt ไม่จำกัดชนิดคำสั่ง | จำกัดคำตอบ 256 KB และ 30 วินาที | รันเฉพาะบนมือถือที่เปิดอยู่ |
| 11 | ไม่ต้องคัดลอกภาพผ่านหน้าเว็บ | QtScrcpy ต้องพก Qt และ FFmpeg | ผลวัดเดิมอยู่ใน [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md) | มีแล้วบน Mac ปิดไว้เป็นค่าเริ่มต้น บน Windows ยังไม่มี |
| 12–13 | ความหน่วงต่ำ ภาพไม่ค้างสะสม | – | Kajok ใช้หลักเดียวกันอยู่แล้ว | ไม่มีส่วนที่คุ้มจะแก้ |

## สิ่งที่เพิ่มและวิธีใช้

### ควบคุมหลายเครื่องพร้อมกัน

เปิดมือถือหลายเครื่อง เครื่องละหน้าต่าง แล้วกด “ควบคุมทุกเครื่องพร้อมกัน” ในเมนูเพิ่มเติมของเครื่องที่จะใช้นำ

- การแตะ ลาก เลื่อน พิมพ์ วางข้อความ และปุ่มย้อนกลับ หน้าโฮม สลับแอป เสียง ไปทุกเครื่อง
- ปุ่มล็อกไปเฉพาะเครื่องที่กด เพราะเครื่องที่จอติดกับจอดับจะสลับกัน
- เครื่องที่ตั้ง “ดูอย่างเดียว” และหน้าต่างของ App Mode ไม่ทำตาม เมาส์แบบ Relative และจอยเกมก็ไม่ส่งต่อ
- ปิดเสมอเมื่อเปิดโปรแกรม ไม่จำค่า และปิดเองเมื่อ AI เริ่มสั่งงานในเครื่องที่นำ เพื่อไม่ให้ AI สั่งหลายเครื่องพร้อมกัน

### คำสั่ง ADB

อยู่ในเมนูเพิ่มเติม ใช้ได้กับ Android ที่ต่อผ่าน adb รันแบบ `adb shell` บนเครื่องที่เปิดอยู่ แสดงคำตอบกับรหัสจบ และบันทึกคำสั่งไว้ใช้ซ้ำได้ คำสั่งของคอมพิวเตอร์ เช่น `adb install` ใช้ในช่องนี้ไม่ได้ เครื่องมือของ AI ไม่มีคำสั่งนี้

### อัดโดยไม่เปิดหน้าต่าง

    krajok-core record เกม.mp4 --time-limit 60
    krajok-core record เกม.mp4 -s SERIAL -m 1080 --max-fps 60 -b 12 --no-audio --turn-screen-off

บน Mac ไฟล์นี้อยู่ที่ `Kajok - Mirror.app/Contents/Resources/krajok-core` หยุดด้วย Ctrl+C ไฟล์ที่มีอยู่แล้วจะไม่ถูกเขียนทับ ถ้าหมุนมือถือจะขึ้นไฟล์ใหม่ `-2.mp4` และถ้าโปรแกรมถูกปิดกลางคัน ส่วนที่เขียนแล้วยังเปิดได้ ใช้ได้เฉพาะ Android ผ่าน adb และ H.264

## ผลวัด Before / After

วัดบน Mac เครื่องพัฒนา กับ Android จำลอง (`dev/fake_adb.py`) ภาพ 864×1920 ราว 53 ภาพต่อวินาที การส่งและติดตั้งไฟล์วัดแบบละห้าครั้ง แสดงค่ากลาง การอัดวัดหนึ่งครั้ง ทั้งหมดไม่ใช่ตัวเลขของมือถือจริง

| รายการ | Before | After |
|---|---|---|
| RAM สูงสุดของแกน ตอนส่งไฟล์ 500 MB | 510 MB | 12 MB |
| RAM สูงสุดของแกน ตอนติดตั้ง APK 500 MB | 510 MB | 11 MB |
| เวลาส่งไฟล์ 500 MB เข้าเครื่องจำลอง | 0.39 วินาที | 0.39 วินาที |
| เวลาติดตั้ง APK 500 MB เข้าเครื่องจำลอง | 0.32 วินาที | 0.25 วินาที |
| ขนาดไฟล์สูงสุดที่ส่งได้ | 2 GB | ไม่จำกัดในโปรแกรม ทดสอบถึง 3 GB |
| วันที่ของไฟล์บนมือถือ | พฤศจิกายน 2023 ทุกไฟล์ | วันที่ของไฟล์จริง |

เวลาแกว่งระหว่างรอบ (ส่งไฟล์ 0.29–0.44 วินาทีก่อนแก้ และ 0.21–0.58 วินาทีหลังแก้) จึงสรุปได้เฉพาะว่า RAM ลดลง ไม่ใช่ว่าเร็วขึ้น

การอัดสองแบบทำงานต่างกัน แบบเปิดหน้าต่างแสดงภาพไปด้วย:

| อัดวิดีโอ | CPU | RAM | การเข้ารหัส |
|---|---|---|---|
| ในหน้าต่าง (มีอยู่เดิม) | 74.3% และตัวถอดรหัสของ macOS 15.8% | 258 MB | เข้ารหัสใหม่ |
| แสดงภาพอย่างเดียว ไม่อัด | 45.5% และตัวถอดรหัสของ macOS 19.6% | 215 MB | – |
| `krajok-core record` (ใหม่) | 1.2% | 14 MB | ใช้ภาพและเสียงเดิมจากมือถือ |

RAM ของสองแถวแรกเป็น footprint รวมทุกโปรเซส ส่วนแถวสุดท้ายเป็น RSS ของโปรเซสเดียว CPU 100% คือหนึ่งแกนประมวลผล

ขนาดไฟล์แกน `krajok-core` (Mac arm64) เพิ่มจาก 9.99 MB เป็น 10.20 MB จากงานรอบนี้ ตอนแรกเพิ่มเกือบ 1 MB เพราะ scrcpy-server ถูกฝังซ้ำสองชุด แก้แล้วโดยประกาศเป็น `static`

## ทำไมไม่ทำข้อ 1–3

- **WebUSB ใช้ใน Kajok ไม่ได้บน Mac** เพราะ WKWebView ไม่มี และ Kajok ไม่พก Chromium
- **คุย adb ผ่าน USB เองจะเป็น backend ซ้ำ** ต้องเขียนกุญแจ RSA การจับคู่ TLS และการแบ่งช่องใหม่ และมือถือเครื่องเดียวใช้พร้อม adb server ไม่ได้ Android Studio และเครื่องมืออื่นจะหลุด
- **เปิดภาพให้เบราว์เซอร์คือเปิดทางคุมมือถือเพิ่ม** ตอนนี้แกนรับเฉพาะ `127.0.0.1` พร้อมรหัสที่สุ่มใหม่ทุกครั้ง

ถ้าวันหน้าต้องใช้โดยไม่มีโปรแกรม adb จริง ๆ จุดที่ควรต่อคือ `adb::open` เพราะทุกคำสั่งผ่านฟังก์ชันนี้

## ยังไม่ได้ทดสอบ

- ทุกอย่างในรอบนี้ทดสอบกับ Android จำลอง ยังไม่ได้ลองกับ Android จริง ทั้งส่งไฟล์ ติดตั้ง APK คำสั่ง ADB คุมหลายเครื่อง และการอัด
- คุมหลายเครื่องที่มี iPhone อยู่ในกลุ่ม และเครื่องที่ขนาดจอต่างกัน
- การอัดแบบไม่เปิดหน้าต่างนานเป็นชั่วโมง และการเทียบเวลาเสียงกับภาพด้วยหูและตาจริง
- ภาพ 1:1 บนจอ Windows ที่ตั้งขยาย 125% หรือ 150%
- ทุกข้อบน Windows จริง
- `dev/e2e_uhid.js` หลังรอบนี้ยังรันไม่จบ เพราะเทสต์นี้ยืมเมาส์จริงและมีคนใช้เครื่องอยู่ ผ่านได้ไกลสุด 5 ข้อแรก รวมข้อคีย์บอร์ด

## รันเทสต์ของรอบนี้

    node dev/e2e_files.js    # ส่งไฟล์ ติดตั้ง APK และคำสั่ง ADB
    node dev/e2e_group.js    # คุมหลายเครื่องพร้อมกัน
    node dev/e2e_record.js   # อัดโดยไม่เปิดหน้าต่าง ใช้ ffmpeg ตรวจไฟล์
    node dev/e2e_view.js     # ภาพ 1:1 ตรงพิกเซล
    REC=1 KAJOK_APP=desktop/target/release/kajok node dev/measure.js   # CPU และ RAM ตอนอัด
