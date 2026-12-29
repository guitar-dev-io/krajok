//! krajok-core talks to the iPhone, through the `idevice` crate alone. The window starts it,
//! reads one line of JSON with the port and a one-time token, and then uses a single websocket.

mod adb;
mod airplay;
mod android;
mod aoa;
mod bt;
mod device;
mod files;
mod handoff;
mod hub;
mod mcp;
mod ctl;
mod ports;
mod mp4;
mod phone;
mod pointer;
mod receiver;
mod record;
mod rtp;
mod session;
mod term;
mod uhid;
mod usb;
mod wireless;

use futures_util::{SinkExt, StreamExt};
use bt::Bt;
use hub::{Client, Hub, Result, err, problem, unsupported};
use serde::Deserialize;
use serde_json::{Value, json};
use phone::Phone;
use session::{Contact, Session};
use std::cell::Cell;
use std::sync::{Arc, Mutex, atomic::AtomicBool};
use tokio::{io::AsyncReadExt, net::{TcpListener, TcpStream}, sync::mpsc, task::{AbortHandle, LocalSet, spawn_local}};
use tokio_tungstenite::tungstenite::{Message, handshake::server::{ErrorResponse, Request, Response}, http::StatusCode};

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Req {
    id: i64,
    op: String,
    c: Vec<Contact>,
    u: u64,
    d: bool,
    on: bool,
    on2: bool,
    mute: bool,
    text: String,
    name: String,
    /// where on the phone a file goes
    to: String,
    udid: String,
    x: f64,
    y: f64,
    n: i64,
    p: [[f64; 2]; 3],
    aspect: f64,
    /// the UHID mouse: buttons that are down, wheel up, wheel right
    b: u8,
    v: f64,
    h: f64,
    input: uhid::Want,
    curve: Option<bt::hid::Curve>,
    axes: Vec<f64>,
    args: Connect,
    air: receiver::Want,
    #[serde(rename = "move")]
    to_way: handoff::Move,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Connect {
    udid: String,
    addr: String,
    known: Vec<String>,
    /// The picture will come through AirPlay, so the cable is not asked for a live one.
    air: bool,
    input: uhid::Want,
    stream: android::Want,
    /// App Mode: the package that opens on a display of its own (Android)
    app: String,
    /// the screen and power of an Android
    power: android::Power,
    /// USB Companion: switch the phone although another program works with it
    force: bool,
}

#[derive(Default)]
struct App {
    hub: Arc<Hub>,
    connecting: Mutex<Option<AbortHandle>>,
    turn: Cell<u64>, // counts what was asked last, to connect or to leave: an older one that is still under way gives up
    bt: Mutex<Option<Arc<Bt>>>,
    pairing: Mutex<Option<wireless::Waiting>>,
    /// the Android that is open, by whichever way
    kept: handoff::Kept,
}

impl App {
    fn cancel(&self) {
        if let Some(a) = self.connecting.lock().unwrap().take() {
            a.abort();
        }
    }

    fn bt(&self, what: &str) -> Result<Arc<Bt>> {
        self.bt.lock().unwrap().clone().ok_or_else(|| unsupported(what))
    }

    async fn connect(&self, r: Connect) -> Result<Value> {
        self.cancel();
        let turn = self.turn.get() + 1;
        self.turn.set(turn);
        let canceled = || problem("canceled", "ยกเลิกแล้ว");
        // one stream after another, as for another quality: the phone does not go to sleep in between
        if let Ok(s) = self.hub.session() { let _ = s.power("sleep", false).await; }
        self.hub.disconnect().await;
        self.hub.ended().await;
        if self.turn.get() != turn { return Err(canceled()) }
        let (hub, kept) = (self.hub.clone(), self.kept.clone());
        *kept.lock().unwrap() = None;
        let keep = move |serial: &str, (d, me): (Arc<android::Droid>, android::Me)| { *kept.lock().unwrap() = Some(handoff::Last { serial: serial.into(), me }); Phone::Android(d) };
        let s = self.wait(spawn_local(async move {
            if let Some(id) = r.udid.strip_prefix(aoa::PREFIX) {
                aoa::Companion::open(&hub, id, r.stream, r.input, r.force).await.map(Phone::Aoa)
            } else if let Some(serial) = r.udid.strip_prefix(android::PREFIX) {
                android::Droid::open(&hub, serial, r.stream, r.input, (!r.app.is_empty()).then(|| r.app.clone()), r.power).await.map(|d| keep(serial, d))
            } else if r.addr.contains(':') {
                let serial = android::by_address(r.addr.trim()).await?;
                android::Droid::open(&hub, &serial, r.stream, r.input, (!r.app.is_empty()).then(|| r.app.clone()), r.power).await.map(|d| keep(&serial, d))
            } else if r.addr.is_empty() {
                let (p, usb) = device::by_udid(&r.udid).await?;
                Session::open(&hub, p, &r.udid, false, usb && !r.air, r.stream.mbps).await.map(Phone::Ios)
            } else {
                let (p, udid) = device::by_address(&r.addr, &r.known).await?;
                Session::open(&hub, p, &udid, true, false, 0.0).await.map(Phone::Ios)
            }
        })).await?;
        if self.turn.get() != turn { s.close().await; return Err(canceled()) }
        let mut v = s.describe();
        if let Some(l) = &*self.kept.lock().unwrap() && !l.me.serial.is_empty() { v["serial"] = l.me.serial.as_str().into() }
        *self.hub.session.lock().unwrap() = Some(s);
        self.hub.restart_video();
        Ok(v)
    }

    /// One connection is made at a time, and it can be canceled.
    async fn wait<T: 'static>(&self, t: tokio::task::JoinHandle<Result<T>>) -> Result<T> {
        *self.connecting.lock().unwrap() = Some(t.abort_handle());
        match t.await {
            Ok(r) => r,
            Err(e) if e.is_cancelled() => Err(problem("canceled", "ยกเลิกแล้ว")),
            Err(e) => Err(err(format!("ส่วนเชื่อมต่อขัดข้อง: {e}"))),
        }
    }

    async fn handoff(&self, m: handoff::Move) -> Result<Value> {
        if self.connecting.lock().unwrap().as_ref().is_some_and(|a| !a.is_finished()) { return Err(problem("busy", "กำลังเชื่อมต่ออยู่")) }
        self.wait(spawn_local(handoff::go(self.hub.clone(), self.kept.clone(), m))).await
    }

    async fn handle(&self, q: Req) -> Result<Value> {
        let h = &self.hub;
        Ok(match q.op.as_str() {
            "devices" => {
                // `text` is the connection mode: which ways to an Android are offered
                let (ios, mut droids) = tokio::join!(device::list(), droids(&q.text, |on| h.event("adbhung", on)));
                match ios {
                    Ok(Value::Array(mut v)) => { v.append(&mut droids); v.into() }
                    Err(_) if !droids.is_empty() => droids.into(),
                    r => r?,
                }
            }
            "connect" => self.connect(q.args).await?,
            // the ways to the phone that is open, and going over to another of them
            "ways" => { let l = self.kept.lock().unwrap().clone(); match l { Some(l) => handoff::ways(&l).await, None => json!([]) } }
            "handoff" => self.handoff(q.to_way).await?,
            "disconnect" => { self.cancel(); self.turn.set(self.turn.get() + 1); *self.kept.lock().unwrap() = None; h.disconnect().await; Value::Null }
            "wifi" => {
                match q.udid.strip_prefix(android::PREFIX) {
                    Some(s) => android::set_wifi(s, q.on).await?,
                    None => device::set_wifi(&q.udid, q.on).await?,
                }
                Value::Null
            }
            "keyframe" => { h.restart_video(); Value::Null }
            "airplay" => {
                let old = h.air.lock().unwrap().take();
                if old.is_some() {
                    drop(old);
                    h.prefer_air(false);
                    h.event("airplay", json!({ "on": false }));
                }
                if q.on {
                    let a = airplay::start(h.clone(), &q.text, &q.name, q.on2, q.mute).await?;
                    *h.air.lock().unwrap() = Some(a);
                }
                Value::Null
            }
            // AirPlay alone, for a phone that is not connected in another way
            "receiver" => {
                let old = h.air.lock().unwrap().take();
                if old.is_some() { drop(old); h.prefer_air(false) }
                { let mut s = h.session.lock().unwrap(); if matches!(*s, Some(Phone::Air(_))) { *s = None } }
                if !q.on { return Ok(Value::Null) }
                let (a, v) = receiver::start(h.clone(), q.air).await?;
                *h.air.lock().unwrap() = Some(a);
                v
            }
            "airstatus" => receiver::status(&q.text).await,
            "airtrusted" => receiver::trusted(&q.air.dir),
            "airforget" => { receiver::forget(&q.air.dir, &q.udid)?; receiver::again(h.air.lock().unwrap().as_ref()); receiver::trusted(&q.air.dir) }
            // the phone's own channel where it has one, and Bluetooth otherwise
            "touch" => { let s = h.session()?; if s.direct() { s.touch(q.c)? } else { self.bt("แตะหน้าจอ")?.touch(&q.c)? } Value::Null }
            "hover" => { let s = h.session()?; if s.led() { s.hover(q.x, q.y)? } else { self.bt("จุดชี้")?.hover(q.x, q.y)? } Value::Null }
            "wheel" => { let s = h.session()?; if s.led() { s.wheel(q.x, q.y, q.n as i32)? } else { self.bt("เลื่อนหน้าจอ")?.wheel(q.x, q.y, q.n as i32)? } Value::Null }
            "key" => { let s = h.session()?; if s.direct() { s.key(q.u, q.d)? } else { self.bt("คีย์บอร์ด")?.key(q.u, q.d)? } Value::Null }
            "mouse" => { h.session()?.mouse(q.b, [q.x, q.y, q.v, q.h])?; Value::Null }
            "release" => {
                h.session()?.release();
                if let Some(b) = &*self.bt.lock().unwrap() { b.release() }
                Value::Null
            }
            "input" => h.session()?.set_input(q.input).await?,
            "button" => { let s = h.session()?; if s.direct() { s.button(&q.name).await? } else { self.bt("ปุ่มของเครื่อง")?.button(&q.name)? } Value::Null }
            "text" => {
                let s = h.session()?;
                let b = self.bt.lock().unwrap().clone().filter(|b| b.is_ready());
                match b {
                    Some(b) if !s.clipboard() => { b.text(&q.text).await?; json!({ "pasted": true }) }
                    b => {
                        let mut pasted = s.text(&q.text).await?;
                        if !pasted && let Some(b) = b { b.paste()?; pasted = true }
                        json!({ "pasted": pasted })
                    }
                }
            }
            "bt" => {
                let old = self.bt.lock().unwrap().take();
                if old.is_some() {
                    drop(old);
                    h.event("bt", json!({ "state": "stopped" }));
                }
                if q.on {
                    let b = Bt::start(h, &q.name)?;
                    *self.bt.lock().unwrap() = Some(Arc::new(b));
                }
                Value::Null
            }
            // the pointer that is led by steps: `aspect` is of the screen as it is held now, and may be left out
            "btmode" => {
                let c = q.curve.map(|c| c.turned(q.aspect));
                match h.session() { Ok(s) if s.led() => s.curve(c)?, _ => self.bt("จุดชี้")?.mode(c)? }
                Value::Null
            }
            "bttest" => {
                match h.session() { Ok(s) if s.led() => s.test(q.n as usize).await?, _ => self.bt("จุดชี้")?.test(q.n as usize).await? }
                h.settle().await;
                Value::Null
            }
            "btmeasure" => json!(bt::hid::Curve::measure(&q.p, q.aspect)?),
            "about" => { let (path, on) = adb::about().await; json!({ "core": env!("CARGO_PKG_VERSION"), "scrcpy": android::VERSION, "adb": path, "adbOn": on, "usbLive": usb::Usb::HERE }) }
            "ui" => h.session()?.ui().await?,
            // wireless debugging, and what is wrong with a connection
            "nearby" => wireless::nearby().await.into(),
            "pair" => wireless::pair(&q.name, &q.text).await?,
            "pairqr" => {
                self.pairing.lock().unwrap().take();
                if !q.on { return Ok(Value::Null) }
                let (code, wait) = wireless::qr(h).await?;
                *self.pairing.lock().unwrap() = Some(wait);
                code
            }
            "apkqr" => wireless::squares("https://github.com/guitar-dev-io/krajok/releases/latest/download/Kajok-Companion.apk")?,
            "forget" => {
                let addr = q.udid.strip_prefix(android::PREFIX).unwrap_or(&q.udid);
                if addr.parse::<std::net::SocketAddr>().is_ok() { let _ = adb::ask(&format!("host:disconnect:{addr}")).await; }
                Value::Null
            }
            "diag" => self.diagnose().await,
            "adbrestart" => adb::restart().await?.into(),
            // only where the session has it: the window shows these by the capabilities
            "pad" => { h.session()?.pad(q.n as u8, q.on, q.u as u32, &q.axes)?; Value::Null }
            "clip" => { h.session()?.copy(&q.text)?; Value::Null }
            "tap" => { h.session()?.tap(&h, q.on).await?; Value::Null }
            "volume" => { h.session()?.volume(q.x); Value::Null }
            "apps" => h.session()?.apps().await?,
            "front" => h.session()?.front().await?.into(),
            "icons" => h.session()?.icons().await?,
            "notifications" => h.session()?.notifications().await?,
            "push" => h.session()?.push(&q.text, &q.to).await?.into(),
            // what is in a folder of the phone, and one of its files to a folder here
            "files" => h.session()?.files(&q.text).await?,
            "pull" => h.session()?.pull(&h, &q.text, &q.to, q.u, q.x as u64).await?.into(),
            "unpull" => { files::stop(); Value::Null }
            // a command that the user typed; not among the tools of an AI (mcp.rs)
            "shell" => h.session()?.shell(&q.text).await?,
            // ports between this computer and the phone; not for an AI or a script either
            "ports" => ports::list(h.session()?.serial()?).await?,
            "port" => {
                let (s, p) = (h.session()?, ports::port(q.name == "reverse", q.x, q.y)?);
                if q.on { ports::add(s.serial()?, p).await? } else { ports::drop(s.serial()?, p).await? }
                Value::Null
            }
            "app" => { h.session()?.app(&q.name, &q.text).await?; Value::Null }
            "power" => h.session()?.power(&q.name, q.on).await?,
            "resize" => { h.session()?.resize(q.x as u32, q.y as u32)?; Value::Null }
            o => return Err(err(format!("unknown op {o:?}"))),
        })
    }
}

/// The Android phones of the chosen connection mode: "adb" (cable), "wireless", "aoa", or all of them. A phone that
/// adb has is not offered a second time for USB Companion, so that choosing nothing never switches a phone away from adb.
async fn droids(mode: &str, hung: impl Fn(bool)) -> Vec<Value> {
    let (mut adb, aoa) = tokio::join!(async { if mode == "aoa" { vec![] } else { android::list(hung).await } }, async { if matches!(mode, "adb" | "wireless") { vec![] } else { aoa::list().await } });
    match mode {
        "adb" => adb.retain(|d| d["conn"] == "USB"),
        "wireless" => adb.retain(|d| d["conn"] == "Network"),
        _ => {}
    }
    let known: Vec<Value> = adb.iter().flat_map(|d| [d["serial"].clone(), d["udid"].as_str().and_then(|u| u.strip_prefix(android::PREFIX)).into()]).filter(|s| s.is_string()).collect();
    adb.extend(aoa.into_iter().filter(|d| !known.contains(&d["serial"])));
    adb
}

impl App {
    /// Each part of the way to a phone: what it is, whether it works, and what was found.
    async fn diagnose(&self) -> Value {
        let line = |name: &str, ok: bool, text: String| json!({ "name": name, "ok": ok, "text": text });
        let (ver, mdns, list, near, ios) = tokio::join!(adb::ask("host:version"), adb::ask("host:mdns:check"), adb::ask("host:devices-l"), wireless::nearby(), device::list());
        let mut v = Vec::new();
        match ver.as_deref().map(|v| u32::from_str_radix(v, 16)) {
            Ok(Ok(n)) => {
                v.push(line("ADB", true, format!("ใช้เซิร์ฟเวอร์ที่เปิดอยู่ในเครื่อง รุ่น 1.0.{n}")));
                let ok = mdns.as_ref().is_ok_and(|m| !m.contains("ERROR"));
                v.push(line("ค้นหา Android ใน WiFi", ok, if ok { format!("ใช้ได้ พบที่ยังไม่ได้ต่อ {} เครื่อง", near.len()) } else { "adb รุ่นนี้ค้นหาไม่ได้ ใช้ที่อยู่ IP แทน".into() }));
            }
            _ if adb::about().await.1 => v.push(line("ADB", false, "เปิดอยู่แต่ไม่ตอบ ลองรีสตาร์ต adb".into())),
            _ => v.push(line("ADB", false, "ไม่พบเซิร์ฟเวอร์ adb ใช้ได้เฉพาะ iPhone".into())),
        }
        for (serial, state) in adb::devices(&list.unwrap_or_default()) {
            let text = match state.as_str() { "device" => "พร้อม", "unauthorized" => "รอแตะอนุญาตบนมือถือ", "offline" => "ไม่ตอบ ถอดสายแล้วเสียบใหม่ หรือปิดเปิด WiFi", s => s };
            v.push(line(&format!("Android {serial}"), state == "device", text.into()));
        }
        match ios {
            Ok(l) => {
                let l = l.as_array().cloned().unwrap_or_default();
                v.push(line("บริการ USB ของ Apple", true, format!("ใช้ได้ พบ iPhone {} เครื่อง", l.len())));
                for d in l.iter().filter(|d| d["paired"] != true) { v.push(line("iPhone", false, format!("{} ยังไม่ได้จับคู่หรือไม่ตอบ", d["udid"].as_str().unwrap_or_default()))) }
            }
            Err(e) => v.push(line("บริการ USB ของ Apple", false, e.msg)),
        }
        if let Ok(Phone::Android(d)) = self.hub.session() {
            v.push(match d.ping().await {
                Ok(ms) => line("เวลาตอบของมือถือ", ms < 150, format!("{ms} ms")),
                Err(e) => line("เวลาตอบของมือถือ", false, e.msg),
            });
        }
        v.into()
    }
}

async fn serve(app: Arc<App>, sock: TcpStream, token: Arc<String>) {
    let _ = sock.set_nodelay(true);
    let (mut viewer, mut terminal) = (false, false);
    #[allow(clippy::result_large_err)]
    let check = |r: &Request, ok: Response| {
        viewer = r.uri().query() == Some(&format!("token={token}&view=1"));
        terminal = r.uri().query() == Some(&format!("token={token}&term=1"));
        if viewer || terminal || r.uri().query() == Some(&format!("token={token}")) { return Ok(ok) }
        let mut e = ErrorResponse::new(None);
        *e.status_mut() = StatusCode::FORBIDDEN;
        Err(e)
    };
    let Ok(ws) = tokio_tungstenite::accept_hdr_async(sock, check).await else { return };
    if terminal { return term::serve(ws).await }
    let (mut out, mut inp) = ws.split();
    if viewer {
        let (to, mut frames) = mpsc::channel::<Vec<u8>>(12);
        *app.hub.viewer.lock().unwrap() = Some(to.clone());
        app.hub.restart_video();
        loop {
            tokio::select! {
                Some(b) = frames.recv() => if out.send(Message::binary(b)).await.is_err() { break },
                m = inp.next() => if !matches!(m, Some(Ok(Message::Text(_) | Message::Binary(_)))) { break },
            }
        }
        let mine = app.hub.viewer.lock().unwrap().take_if(|v| v.same_channel(&to)).is_some();
        if mine { app.hub.restart_video() } // the window decodes again, from a key frame
        return;
    }
    let (ctl, mut ctl_rx) = mpsc::unbounded_channel::<String>();
    let (video, mut video_rx) = mpsc::channel::<Vec<u8>>(12);
    let (sound, mut sound_rx) = mpsc::channel::<Vec<u8>>(50); // a second
    let me = Arc::new(Client { ctl: ctl.clone(), video, sound, wait_key: AtomicBool::new(true) });
    *app.hub.client.lock().unwrap() = Some(me.clone());
    app.hub.ask_key();
    let writer = tokio::spawn(async move {
        loop {
            let m = tokio::select! {
                biased; // replies and events go ahead of pictures
                Some(s) = ctl_rx.recv() => Message::text(s),
                Some(b) = sound_rx.recv() => Message::binary(b),
                Some(b) = video_rx.recv() => Message::binary(b),
                else => return,
            };
            if out.send(m).await.is_err() {
                return;
            }
        }
    });
    while let Some(Ok(m)) = inp.next().await {
        let Message::Text(t) = m else { continue };
        let q: Req = match serde_json::from_str(&t) {
            Ok(q) => q,
            Err(e) => { app.hub.event("log", format!("bad request: {e}")); continue }
        };
        if matches!(q.op.as_str(), "touch" | "key" | "hover" | "wheel" | "mouse" | "release" | "pad") {
            if app.hub.moving.load(std::sync::atomic::Ordering::SeqCst) > 1 { continue } // to neither of the two ways
            // in order, and without a reply
            if let Err(e) = app.handle(q).await && e.code.is_none() {
                app.hub.event("warn", e.msg);
            }
            continue;
        }
        let (app, ctl) = (app.clone(), ctl.clone());
        spawn_local(async move {
            let id = q.id;
            if app.hub.moving.load(std::sync::atomic::Ordering::SeqCst) > 1 && matches!(q.op.as_str(), "text" | "button" | "clip" | "app" | "push" | "files" | "pull") {
                let _ = ctl.send(json!({ "id": id, "ok": false, "error": "กำลังสลับการเชื่อมต่อ ลองอีกครั้งในอีกสักครู่", "code": "moving" }).to_string());
                return;
            }
            let v = match app.handle(q).await {
                Ok(v) => json!({ "id": id, "ok": true, "result": v }),
                Err(e) => json!({ "id": id, "ok": false, "error": e.msg, "code": e.code }),
            };
            let _ = ctl.send(v.to_string());
        });
    }
    writer.abort();
    let mut c = app.hub.client.lock().unwrap();
    if c.as_ref().is_some_and(|c| Arc::ptr_eq(c, &me)) {
        *c = None;
        if let Ok(s) = app.hub.session() { s.release() }
        if let Some(b) = &*app.bt.lock().unwrap() { b.release() }
    }
}

fn main() -> std::io::Result<()> {
    let a: Vec<_> = std::env::args_os().collect();
    if a.len() == 3 && a[1] == "mcp" { return mcp::run(a[2].as_ref()) }
    if a.get(1).is_some_and(|w| w == "ctl") { std::process::exit(ctl::run(a.into_iter().skip(2))) }
    let work = || {
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
        // idevice's generic service futures are not provably `Send`: requests stay on this thread
        rt.block_on(LocalSet::new().run_until(run()))
    };
    let t = std::thread::Builder::new().name("main-loop".into()).stack_size(8 << 20).spawn(work)?;
    // macOS tells about capture devices through the main thread
    #[cfg(target_os = "macos")]
    while !t.is_finished() {
        use objc2_core_foundation::{CFRunLoop, kCFRunLoopDefaultMode};
        CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, 0.25, false);
        std::thread::sleep(std::time::Duration::from_millis(5)); // it returns at once while nothing listens
    }
    t.join().unwrap_or_else(|_| std::process::exit(101))
}

async fn run() -> std::io::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("record") { std::process::exit(record::main(&std::env::args().skip(2).collect::<Vec<_>>()).await) }
    let token = Arc::new(uuid::Uuid::new_v4().simple().to_string() + &uuid::Uuid::new_v4().simple().to_string());
    let l = TcpListener::bind("127.0.0.1:0").await?;
    println!("{}", json!({ "port": l.local_addr()?.port(), "token": *token }));
    let app = Arc::new(App::default());
    let a = app.clone();
    let accept = spawn_local(async move {
        while let Ok((s, _)) = l.accept().await {
            spawn_local(serve(a.clone(), s, token.clone()));
        }
    });
    let mut b = [0; 64];
    while tokio::io::stdin().read(&mut b).await.unwrap_or(0) > 0 {} // it ends with the window
    accept.abort();
    app.cancel();
    let air = app.hub.air.lock().unwrap().take().map(|mut a| std::mem::take(&mut a.tasks)).unwrap_or_default();
    air.iter().for_each(|t| t.abort());
    // UxPlay ends with its task: exiting before that would leave a receiver behind
    let _ = tokio::time::timeout(std::time::Duration::from_secs(1), futures_util::future::join_all(air)).await;
    drop(app.bt.lock().unwrap().take());
    let _ = tokio::time::timeout(std::time::Duration::from_secs(4), app.hub.disconnect()).await;
    std::process::exit(0) // stdin's blocking reader would hold the runtime
}
