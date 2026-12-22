//! krajok-core talks to the iPhone, through the `idevice` crate alone. The window starts it,
//! reads one line of JSON with the port and a one-time token, and then uses a single websocket.

mod adb;
mod airplay;
mod android;
mod bt;
mod device;
mod hub;
mod mcp;
mod phone;
mod rtp;
mod session;
mod uhid;
mod usb;

use futures_util::{SinkExt, StreamExt};
use bt::Bt;
use hub::{Client, Hub, Result, err, problem, unsupported};
use serde::Deserialize;
use serde_json::{Value, json};
use phone::Phone;
use session::{Contact, Session};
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
    text: String,
    name: String,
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
    args: Connect,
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
}

#[derive(Default)]
struct App {
    hub: Arc<Hub>,
    connecting: Mutex<Option<AbortHandle>>,
    bt: Mutex<Option<Arc<Bt>>>,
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
        self.hub.disconnect().await;
        let hub = self.hub.clone();
        let t = spawn_local(async move {
            if let Some(serial) = r.udid.strip_prefix(android::PREFIX) {
                android::Droid::open(&hub, serial, r.input).await.map(Phone::Android)
            } else if r.addr.contains(':') {
                let serial = android::by_address(r.addr.trim()).await?;
                android::Droid::open(&hub, &serial, r.input).await.map(Phone::Android)
            } else if r.addr.is_empty() {
                let (p, usb) = device::by_udid(&r.udid).await?;
                Session::open(&hub, p, Some(&r.udid), false, usb && !r.air).await.map(Phone::Ios)
            } else {
                let p = device::by_address(&r.addr, &r.known).await?;
                Session::open(&hub, p, None, true, false).await.map(Phone::Ios)
            }
        });
        *self.connecting.lock().unwrap() = Some(t.abort_handle());
        let s = match t.await {
            Ok(r) => r?,
            Err(e) if e.is_cancelled() => return Err(problem("canceled", "ยกเลิกแล้ว")),
            Err(e) => return Err(err(format!("ส่วนเชื่อมต่อขัดข้อง: {e}"))),
        };
        let v = s.describe();
        *self.hub.session.lock().unwrap() = Some(s);
        self.hub.restart_video();
        Ok(v)
    }

    async fn handle(&self, q: Req) -> Result<Value> {
        let h = &self.hub;
        Ok(match q.op.as_str() {
            "devices" => {
                let (ios, mut droids) = tokio::join!(device::list(), android::list());
                match ios {
                    Ok(Value::Array(mut v)) => { v.append(&mut droids); v.into() }
                    Err(_) if !droids.is_empty() => droids.into(),
                    r => r?,
                }
            }
            "connect" => self.connect(q.args).await?,
            "disconnect" => { self.cancel(); h.disconnect().await; Value::Null }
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
                    let a = airplay::start(h.clone(), &q.text, &q.name, q.on2).await?;
                    *h.air.lock().unwrap() = Some(a);
                }
                Value::Null
            }
            // the phone's own channel where it has one, and Bluetooth otherwise
            "touch" => { let s = h.session()?; if s.direct() { s.touch(q.c)? } else { self.bt("แตะหน้าจอ")?.touch(&q.c)? } Value::Null }
            "hover" => { h.session()?; self.bt("จุดชี้")?.hover(q.x, q.y)?; Value::Null }
            "wheel" => { h.session()?; self.bt("เลื่อนหน้าจอ")?.wheel(q.x, q.y, q.n as i32)?; Value::Null }
            "key" => { let s = h.session()?; if s.direct() { s.key(q.u, q.d)? } else { self.bt("คีย์บอร์ด")?.key(q.u, q.d)? } Value::Null }
            "mouse" => { h.session()?.mouse(q.b, [q.x, q.y, q.v, q.h])?; Value::Null }
            "release" => { h.session()?.release(); Value::Null }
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
            "btmode" => { self.bt("จุดชี้")?.mode(q.curve)?; Value::Null }
            "bttest" => { self.bt("จุดชี้")?.test(q.n as usize).await?; h.settle().await; Value::Null }
            "btmeasure" => json!(bt::hid::Curve::measure(&q.p, q.aspect)?),
            "about" => { let (path, on) = adb::about().await; json!({ "core": env!("CARGO_PKG_VERSION"), "scrcpy": android::VERSION, "adb": path, "adbOn": on, "usbLive": usb::Usb::HERE }) }
            "ui" => h.session()?.ui().await?,
            "apps" => h.session()?.apps().await?,
            "app" => { h.session()?.app(&q.name, &q.text).await?; Value::Null }
            o => return Err(err(format!("unknown op {o:?}"))),
        })
    }
}

async fn serve(app: Arc<App>, sock: TcpStream, token: Arc<String>) {
    let _ = sock.set_nodelay(true);
    #[allow(clippy::result_large_err)]
    let check = |r: &Request, ok: Response| {
        if r.uri().query() == Some(&format!("token={token}")) { return Ok(ok) }
        let mut e = ErrorResponse::new(None);
        *e.status_mut() = StatusCode::FORBIDDEN;
        Err(e)
    };
    let Ok(ws) = tokio_tungstenite::accept_hdr_async(sock, check).await else { return };
    let (mut out, mut inp) = ws.split();
    let (ctl, mut ctl_rx) = mpsc::unbounded_channel::<String>();
    let (video, mut video_rx) = mpsc::channel::<Vec<u8>>(12);
    let me = Arc::new(Client { ctl: ctl.clone(), video, wait_key: AtomicBool::new(true) });
    *app.hub.client.lock().unwrap() = Some(me.clone());
    app.hub.ask_key();
    let writer = tokio::spawn(async move {
        loop {
            let m = tokio::select! {
                biased; // replies and events go ahead of pictures
                Some(s) = ctl_rx.recv() => Message::text(s),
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
        if matches!(q.op.as_str(), "touch" | "key" | "hover" | "wheel" | "mouse" | "release") {
            // in order, and without a reply
            if let Err(e) = app.handle(q).await && e.code.is_none() {
                app.hub.event("warn", e.msg);
            }
            continue;
        }
        let (app, ctl) = (app.clone(), ctl.clone());
        spawn_local(async move {
            let id = q.id;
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
    }
}

fn main() -> std::io::Result<()> {
    let a: Vec<_> = std::env::args_os().collect();
    if a.len() == 3 && a[1] == "mcp" { return mcp::run(a[2].as_ref()) }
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
    drop(app.hub.air.lock().unwrap().take());
    drop(app.bt.lock().unwrap().take());
    let _ = tokio::time::timeout(std::time::Duration::from_secs(4), app.hub.disconnect()).await;
    std::process::exit(0) // stdin's blocking reader would hold the runtime
}
