//! One connected Android phone. The picture and the input go through scrcpy's server (Genymobile,
//! Apache-2.0), a program that runs on the phone while it is connected and installs nothing.

use crate::{adb, hub::{Hub, Result, err, problem}, rtp::{self, Frame}, session::Contact, uhid::{self, Uhid, Want, Way, Ways}};
use serde_json::{Value, json};
use std::{collections::{HashMap, HashSet}, sync::{Arc, LazyLock, Mutex}, time::{Duration, Instant}};
use tokio::{io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader}, net::TcpStream, sync::{Notify, mpsc}, task::JoinHandle, time::{sleep, timeout}};

const SERVER: &[u8] = include_bytes!("../assets/scrcpy-server");
pub const VERSION: &str = "5.1"; // the server refuses any other
const PATH: &str = "/data/local/tmp/krajok-server.jar";
/// Marks an Android phone among the ids that the window uses.
pub const PREFIX: &str = "adb:";

fn server(args: &str) -> String {
    format!("CLASSPATH={PATH} app_process / com.genymobile.scrcpy.Server {VERSION} {args}")
}

/// Goes into a shell command, so nothing but what a package name may have.
fn package(id: &str) -> Result<&str> {
    if !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_') { Ok(id) } else { Err(err("ชื่อแอปไม่ถูกต้อง")) }
}

// ---- finding phones ----

static NAMES: LazyLock<Mutex<HashMap<String, (String, String)>>> = LazyLock::new(Mutex::default);

async fn name_of(serial: &str) -> Option<(String, String)> {
    if let Some(n) = NAMES.lock().unwrap().get(serial) {
        return Some(n.clone());
    }
    let cmd = "getprop ro.product.marketname; getprop ro.product.model; getprop ro.build.version.release";
    let r = timeout(Duration::from_secs(3), adb::run(serial, cmd, &[])).await.ok()?.ok()?;
    let l: Vec<&str> = r.lines().map(str::trim).collect();
    let [market, model, version] = l[..] else { return None };
    let n = (if market.is_empty() { model } else { market }.to_owned(), version.to_owned());
    NAMES.lock().unwrap().insert(serial.into(), n.clone());
    Some(n)
}

/// Empty without adb: the rest of the program does not need it.
pub async fn list() -> Vec<Value> {
    let l = match adb::ask("host:devices-l").await {
        Ok(l) => l,
        Err(_) if adb::start().await => adb::ask("host:devices-l").await.unwrap_or_default(),
        Err(_) => return vec![],
    };
    let mut out = Vec::new();
    for (serial, state) in adb::devices(&l) {
        let conn = if serial.contains(':') || serial.contains("._tcp") { "Network" } else { "USB" };
        let mut v = json!({ "udid": format!("{PREFIX}{serial}"), "os": "android", "conn": conn, "name": "Android", "paired": false, "mode": "android" });
        if state == "device" && let Some((name, version)) = name_of(&serial).await {
            (v["name"], v["version"], v["paired"]) = (name.into(), version.into(), true.into());
        } else if state != "unauthorized" {
            continue; // offline, or still starting
        }
        out.push(v);
    }
    out
}

/// Lets the phone be reached over Wi-Fi until it restarts.
pub async fn set_wifi(serial: &str, on: bool) -> Result<()> {
    if !on {
        for (s, _) in adb::devices(&adb::ask("host:devices-l").await?) {
            if s.ends_with(":5555") { let _ = adb::ask(&format!("host:disconnect:{s}")).await; }
        }
        let mut s = adb::open(serial, "usb:").await?;
        let _ = s.read_to_end(&mut Vec::new()).await;
        return Ok(());
    }
    let r = adb::run(serial, "ip -f inet addr show wlan0", &[]).await?;
    let ip = r.split_whitespace().skip_while(|w| *w != "inet").nth(1).and_then(|a| a.split('/').next())
        .ok_or_else(|| err("Android ยังไม่ได้ต่อ WiFi"))?.to_owned();
    let mut s = adb::open(serial, "tcpip:5555").await?;
    let _ = s.read_to_end(&mut Vec::new()).await;
    for _ in 0..10 {
        sleep(Duration::from_millis(700)).await;
        if by_address(&format!("{ip}:5555")).await.is_ok() { return Ok(()) }
    }
    Err(err("ต่อ Android ผ่าน WiFi ไม่ได้ ตรวจว่าอยู่ WiFi เดียวกัน"))
}

pub async fn by_address(addr: &str) -> Result<String> {
    if addr.parse::<std::net::SocketAddr>().is_err() { return Err(err("ที่อยู่ไม่ถูกต้อง เช่น 192.168.1.23:5555")) }
    if !adb::start().await { return Err(problem("noadb", "ไม่พบ adb")) }
    let r = adb::ask(&format!("host:connect:{addr}")).await?;
    if r.contains("connected to") { Ok(addr.into()) } else { Err(err(format!("ต่อ Android ไม่ได้: {r}"))) }
}

// ---- a connection ----

pub struct Droid {
    serial: String,
    version: String,
    size: Arc<Mutex<(u16, u16)>>,
    ctl: mpsc::UnboundedSender<Vec<u8>>,
    fingers: Mutex<HashSet<u8>>,
    keys: Mutex<HashMap<u64, u32>>, // held, with the number of repeats
    asked: Mutex<Option<Instant>>,
    hub: Arc<Hub>,
    mode: Mutex<Input>,
    turn: tokio::sync::Mutex<()>, // one change of the mode at a time
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

/// How input gets into the phone. Whoever sends input holds the lock on it, so that a change of the mode comes between two events.
#[derive(Default)]
struct Input {
    want: Want,
    uhid: Uhid,
    /// Android refused an injected event (INJECT_EVENTS)
    denied: bool,
    /// Android does not let its shell open /dev/uhid
    blocked: bool,
    /// whether Android lists the devices, and its buttons, once that is known
    ready: Option<bool>,
    ways: Option<Ways>,
}
impl Input {
    fn describe(&self) -> Value {
        let name = |on| if on { "uhid" } else { "sdk" };
        json!({ "mouse": name(self.uhid.has_mouse()), "keyboard": name(self.uhid.has_keyboard()), "denied": self.denied, "blocked": self.blocked, "ready": self.ready, "buttons": self.ways })
    }
    fn way(&self, name: &str) -> Way { self.ways.as_ref().and_then(|w| w.get(name).copied()).unwrap_or(Way::Hid) }
}

impl Drop for Droid {
    fn drop(&mut self) {
        self.tasks.lock().unwrap().iter().for_each(|t| t.abort()); // the server ends with its sockets
    }
}

/// Tasks of a connection that is still being made.
struct Guard(Vec<JoinHandle<()>>);
impl Drop for Guard {
    fn drop(&mut self) { self.0.iter().for_each(|t| t.abort()) }
}

impl Droid {
    pub async fn open(hub: &Arc<Hub>, serial: &str, want: Want) -> Result<Arc<Self>> {
        hub.stage("กำลังเตรียม Android");
        if !adb::start().await { return Err(problem("noadb", "ไม่พบ adb")) }
        let version = adb::run(serial, "getprop ro.build.version.release", &[]).await?.trim().to_owned();
        adb::push(serial, PATH, SERVER).await?;
        hub.stage("กำลังเปิดภาพหน้าจอ");
        let scid = uuid::Uuid::new_v4().as_u128() as u32 & 0x7fff_ffff;
        let cmd = server(&format!("scid={scid:08x} log_level=info tunnel_forward=true audio=false video_codec=h264 max_size=1920 max_fps=120 \
            video_bit_rate=16000000 stay_awake=true clipboard_autosync=false"));
        let out = adb::open(serial, &format!("exec:{cmd} 2>&1")).await?;
        let last = Arc::new(Mutex::new(String::new()));
        let denied = Arc::new(Notify::new());
        let mut g = Guard(vec![tokio::spawn(log(hub.clone(), out, last.clone(), denied.clone()))]);
        let name = format!("localabstract:scrcpy_{scid:08x}");
        // it takes a moment until the server listens; a byte comes when it does
        let start = Instant::now();
        let mut video = loop {
            if let Ok(mut s) = adb::open(serial, &name).await && s.read_u8().await.is_ok() { break s }
            if start.elapsed() > Duration::from_secs(12) || g.0[0].is_finished() {
                let why = last.lock().unwrap().clone();
                return Err(err(format!("เปิดภาพจาก Android ไม่ได้ {why}")));
            }
            sleep(Duration::from_millis(120)).await;
        };
        let control = adb::open(serial, &name).await?;
        let mut head = [0; 68]; // the phone's name, then the codec
        timeout(Duration::from_secs(10), video.read_exact(&mut head)).await.map_err(|_| err("Android ไม่ส่งภาพ ปลดล็อกหน้าจอแล้วลองใหม่"))??;
        if &head[64..] != b"h264" { return Err(err("Android ส่งภาพในรูปแบบที่ไม่รู้จัก")) }

        let (mut r, mut w) = control.into_split();
        let (ctl, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
        g.0.push(tokio::spawn(async move {
            while let Some(b) = rx.recv().await {
                if w.write_all(&b).await.is_err() { return }
            }
        }));
        g.0.push(tokio::spawn(async move { while matches!(r.read(&mut [0; 4096]).await, Ok(1..)) {} }));
        let size = Arc::new(Mutex::new((0, 0)));
        let (h, z) = (hub.clone(), size.clone());
        g.0.push(tokio::spawn(async move {
            let _ = pump(BufReader::with_capacity(1 << 18, video), &z, |f| h.frame(f)).await;
            h.lost("การเชื่อมต่อกับ Android หลุด");
        }));
        let d = Arc::new(Self {
            serial: serial.into(), version, size, ctl, fingers: Mutex::default(), keys: Mutex::default(), asked: Mutex::default(),
            hub: hub.clone(), mode: Mutex::default(), turn: Default::default(), tasks: Mutex::new(std::mem::take(&mut g.0)),
        });
        d.set_input(want).await;
        let me = Arc::downgrade(&d);
        d.tasks.lock().unwrap().push(tokio::spawn(async move {
            denied.notified().await;
            if let Some(d) = me.upgrade() { d.refused().await }
        }));
        Ok(d)
    }

    // ---- the way in: Android's own injection, or a mouse and a keyboard made by its kernel ----

    /// What was asked for, as far as this phone goes along. The picture goes on meanwhile.
    pub async fn set_input(self: &Arc<Self>, want: Want) -> Value {
        let _turn = self.turn.lock().await;
        self.mode.lock().unwrap().want = want;
        self.apply().await
    }

    /// The event that was refused is not sent again: the user may not want it any more.
    async fn refused(self: &Arc<Self>) {
        let _turn = self.turn.lock().await;
        self.mode.lock().unwrap().denied = true;
        let v = self.apply().await;
        self.hub.event("input", v);
    }

    async fn apply(self: &Arc<Self>) -> Value {
        let (mut mouse, mut keyboard, fresh) = { let m = self.mode.lock().unwrap(); let (a, b) = m.want.uhid(m.denied); (a, b, !m.uhid.any()) };
        let mut blocked = false;
        if (mouse || keyboard) && fresh {
            let r = timeout(Duration::from_secs(5), adb::run(&self.serial, uhid::PROBE, &[])).await;
            blocked = !matches!(r, Ok(Ok(a)) if uhid::probed(&a));
            if blocked { (mouse, keyboard) = (false, false) }
        }
        let mut m = self.mode.lock().unwrap();
        if mouse && !m.uhid.has_mouse() { self.lift_fingers(m.denied) }
        if keyboard && !m.uhid.has_keyboard() { self.lift_keys(m.denied) }
        let was = (m.uhid.has_mouse(), m.uhid.has_keyboard());
        let _ = self.send_all(m.uhid.set(mouse, keyboard));
        m.blocked = blocked;
        if was != (mouse, keyboard) {
            (m.ready, m.ways) = (None, None);
            if m.uhid.any() {
                let me = Arc::downgrade(self);
                let t = tokio::spawn(async move {
                    for (wait, last) in [(300, false), (700, false), (1500, true)] {
                        sleep(Duration::from_millis(wait)).await;
                        let Some(d) = me.upgrade() else { return };
                        if d.look((mouse, keyboard), last).await { return }
                    }
                });
                self.tasks.lock().unwrap().push(t);
            }
        }
        m.describe()
    }

    /// Asks Android what became of the devices. True when there is nothing more to find out.
    async fn look(&self, of: (bool, bool), last: bool) -> bool {
        let r = timeout(Duration::from_secs(5), adb::run(&self.serial, uhid::LOOK, &[])).await;
        let mut m = self.mode.lock().unwrap();
        if (m.uhid.has_mouse(), m.uhid.has_keyboard()) != of { return true } // it changed again
        let version = self.version.split('.').next().and_then(|v| v.parse().ok()).unwrap_or(0);
        let Some((ready, ways)) = r.ok().and_then(|r| r.ok()).and_then(|r| uhid::ways(&r, &m.uhid, version)) else { return false };
        if !ready && !last { return false } // Android may still be adding them
        (m.ready, m.ways) = (Some(ready), Some(ways));
        self.hub.event("input", m.describe());
        ready
    }

    fn send_all(&self, all: Vec<Vec<u8>>) -> Result<()> { all.into_iter().try_for_each(|b| self.send(b)) }

    /// Lifts what the injected input holds. A phone that refuses it never took it, and gets nothing.
    fn lift_fingers(&self, denied: bool) {
        if denied { self.fingers.lock().unwrap().clear() }
        let up: Vec<_> = self.fingers.lock().unwrap().iter().map(|id| Contact { id: *id, x: 0.5, y: 0.5, down: false }).collect();
        let _ = self.inject_touch(up);
    }
    fn lift_keys(&self, denied: bool) {
        if denied { self.keys.lock().unwrap().clear() }
        let held: Vec<_> = self.keys.lock().unwrap().keys().copied().collect();
        for u in held { let _ = self.inject_key(u, false); }
    }

    /// Nothing may stay pressed on the phone when the window stops listening.
    pub fn release(&self) {
        let mut m = self.mode.lock().unwrap();
        self.lift_fingers(m.denied);
        self.lift_keys(m.denied);
        let _ = self.send_all(m.uhid.release());
    }

    /// The UHID mouse: the buttons that are down, and how far it goes and scrolls.
    pub fn mouse(&self, held: u8, by: [f64; 4]) -> Result<()> {
        let mut m = self.mode.lock().unwrap();
        self.send_all(m.uhid.mouse(held, by))
    }

    pub fn describe(&self) -> Value {
        json!({ "mode": "android", "os": "android", "ios": self.version, "input": self.mode.lock().unwrap().describe(), "caps": {
            "stream": true, "touch": true, "multi": true, "keys": true, "buttons": true, "back": true, "clipboard": true, "launch": true } })
    }

    fn send(&self, b: Vec<u8>) -> Result<()> {
        self.ctl.send(b).map_err(|_| err("ช่องทางควบคุม Android ปิดไปแล้ว"))
    }

    pub async fn close(&self) {
        self.release();
        let _ = self.send_all(self.mode.lock().unwrap().uhid.set(false, false));
        sleep(Duration::from_millis(60)).await;
        self.tasks.lock().unwrap().iter().for_each(|t| t.abort());
    }

    /// The encoder starts anew for this, so not more often than it can.
    pub fn keyframe(&self) {
        let mut a = self.asked.lock().unwrap();
        if a.is_none_or(|t| t.elapsed() > Duration::from_millis(700)) {
            *a = Some(Instant::now());
            let _ = self.send(vec![17]);
        }
    }

    pub fn touch(&self, all: Vec<Contact>) -> Result<()> {
        let m = self.mode.lock().unwrap();
        if m.uhid.has_mouse() { return Err(problem("uhid", "โหมด UHID แตะตามตำแหน่งไม่ได้")) } // a mouse knows no places
        self.inject_touch(all)
    }

    fn inject_touch(&self, all: Vec<Contact>) -> Result<()> {
        let size = *self.size.lock().unwrap();
        for c in all {
            if !c.x.is_finite() || !c.y.is_finite() { return Err(err("bad touch")) }
            let action = {
                let mut f = self.fingers.lock().unwrap();
                match (c.down, f.contains(&c.id)) {
                    (true, false) => { f.insert(c.id); 0 }
                    (true, true) => 2,
                    (false, true) => { f.remove(&c.id); 1 }
                    (false, false) => continue,
                }
            };
            self.send(touch(action, &c, size))?;
        }
        Ok(())
    }

    pub fn key(&self, usage: u64, down: bool) -> Result<()> {
        let mut m = self.mode.lock().unwrap();
        if m.uhid.has_keyboard() { return self.send_all(m.uhid.key(usage, down)) }
        self.inject_key(usage, down)
    }

    fn inject_key(&self, usage: u64, down: bool) -> Result<()> {
        let Some(code) = keycode(usage) else { return Ok(()) };
        let mut k = self.keys.lock().unwrap();
        let repeat = if down {
            *k.entry(usage).and_modify(|n| *n += 1).or_insert(0)
        } else {
            if k.remove(&usage).is_none() { return Ok(()) }
            0
        };
        let meta = k.keys().fold(0, |m, u| m | meta(*u));
        drop(k);
        self.send(key(!down as u8, code, repeat, meta))
    }

    pub async fn button(&self, name: &str) -> Result<()> {
        let code = match name { "home" => 3, "back" => 4, "switcher" => 187, "lock" => 26, "volumeUp" => 24, "volumeDown" => 25, _ => return Err(err(format!("unknown button {name}"))) };
        if self.mode.lock().unwrap().uhid.any() {
            return if self.press(name).await? { Ok(()) } else { Err(problem("nobutton", "Android เครื่องนี้ไม่รองรับปุ่มนี้ผ่าน UHID")) };
        }
        self.send(key(0, code, 0, 0))?;
        sleep(Duration::from_millis(40)).await;
        self.send(key(1, code, 0, 0))
    }

    /// A button of the UHID devices. False if this phone has no way for it: nothing is injected instead.
    async fn press(&self, name: &str) -> Result<bool> {
        let step = |f: &dyn Fn(&mut Uhid) -> Vec<Vec<u8>>| self.send_all(f(&mut self.mode.lock().unwrap().uhid));
        let way = self.mode.lock().unwrap().way(name);
        match way {
            Way::No => return Ok(false),
            Way::Keys(c) => step(&|u| u.chord(c))?,
            Way::Hid => {
                step(&|u| u.press(name, true))?;
                sleep(Duration::from_millis(40)).await;
                step(&|u| u.press(name, false))?;
            }
        }
        Ok(true)
    }

    /// Any language: through the clipboard, and pasted at once. Returns whether it was pasted.
    pub async fn text(&self, s: &str) -> Result<bool> {
        let uhid = self.mode.lock().unwrap().uhid.any();
        self.clipboard(s, !uhid)?;
        if uhid { self.press("paste").await } else { Ok(true) }
    }

    fn clipboard(&self, s: &str, paste: bool) -> Result<()> {
        let mut end = s.len().min(200_000);
        while !s.is_char_boundary(end) { end -= 1 }
        let mut b = vec![9, 0, 0, 0, 0, 0, 0, 0, 0, paste as u8];
        b.extend_from_slice(&(end as u32).to_be_bytes());
        b.extend_from_slice(&s.as_bytes()[..end]);
        self.send(b)
    }

    /// What Android's accessibility tree says about the screen, after the size of that screen.
    pub async fn ui(&self) -> Result<Value> {
        const F: &str = "/data/local/tmp/krajok-ui.xml";
        let cmd = format!("rm -f {F}; uiautomator dump {F} >/dev/null; wm size; cat {F}; rm -f {F}");
        let r = timeout(Duration::from_secs(20), adb::run(&self.serial, &cmd, &[])).await.map_err(|_| err("Android ไม่ตอบรายการบนหน้าจอ"))??;
        let (head, xml) = r.split_once("<?xml").ok_or_else(|| err("อ่านรายการบนหน้าจอไม่ได้ในตอนนี้ ใช้ภาพหน้าจอแทน"))?;
        // the last line is the size in use, where the user changed it
        let size: Vec<u32> = head.lines().filter_map(|l| l.split_once("size:")).next_back()
            .map(|(_, s)| s.trim().split('x').filter_map(|n| n.parse().ok()).collect()).unwrap_or_default();
        if size.len() != 2 { return Err(err("อ่านขนาดหน้าจอไม่ได้")) }
        Ok(json!({ "size": size, "xml": format!("<?xml{xml}") }))
    }

    pub async fn apps(&self) -> Result<Value> {
        let l = timeout(Duration::from_secs(40), adb::run(&self.serial, &server("list_apps=true cleanup=false"), &[])).await.map_err(|_| err("อ่านรายการแอปไม่ทัน"))??;
        let run = adb::run(&self.serial, "ps -A -o NAME", &[]).await.unwrap_or_default();
        let run: HashSet<&str> = run.lines().map(str::trim).collect();
        let mut v = parse_apps(&l);
        if v.is_empty() { return Err(err("อ่านรายการแอปไม่ได้")) }
        v.sort_by_key(|(system, name, _)| (*system, name.to_lowercase()));
        Ok(v.into_iter().map(|(system, name, id)| json!({ "running": run.contains(id.as_str()), "system": system, "name": name, "id": id, "version": "" })).collect())
    }

    pub async fn app(&self, action: &str, id: &str) -> Result<()> {
        let done = |r: String| if r.contains("Success") { Ok(()) } else { Err(err(r.trim().lines().last().unwrap_or("ไม่สำเร็จ"))) };
        match action {
            "launch" => {
                let id = package(id)?;
                let mut b = vec![16, id.len().min(255) as u8];
                b.extend_from_slice(&id.as_bytes()[..id.len().min(255)]);
                self.send(b)
            }
            "stop" => adb::run(&self.serial, &format!("am force-stop {}", package(id)?), &[]).await.map(|_| ()),
            "uninstall" => done(adb::run(&self.serial, &format!("pm uninstall {}", package(id)?), &[]).await?),
            "install" => {
                let b = tokio::fs::read(id).await?;
                done(adb::run(&self.serial, &format!("cmd package install -r -S {}", b.len()), &b).await?)
            }
            _ => Err(err(format!("unknown action {action}"))),
        }
    }
}

/// What the server says. The last complaint explains a connection that fails.
async fn log(hub: Arc<Hub>, s: TcpStream, last: Arc<Mutex<String>>, denied: Arc<Notify>) {
    let mut l = BufReader::new(s).lines();
    let mut told = false;
    while let Ok(Some(s)) = l.next_line().await {
        hub.event("log", format!("scrcpy-server: {s}"));
        if s.contains("INJECT_EVENTS") && !told {
            told = true;
            denied.notify_one();
        }
        if s.contains("ERROR") || s.contains("Exception") { *last.lock().unwrap() = s }
    }
}

/// Reads the video socket: packets of 12 bytes and their picture.
async fn pump(mut r: impl AsyncRead + Unpin, size: &Mutex<(u16, u16)>, mut out: impl FnMut(Frame)) -> std::io::Result<()> {
    let mut config = Vec::new();
    loop {
        let mut h = [0; 12];
        r.read_exact(&mut h).await?;
        let n = |a: usize| u32::from_be_bytes([h[a], h[a + 1], h[a + 2], h[a + 3]]);
        if h[0] & 0x80 != 0 { // the picture's size, first and after each turn
            *size.lock().unwrap() = (n(4) as u16, n(8) as u16);
            continue;
        }
        if n(8) > 64 << 20 { return Err(std::io::ErrorKind::InvalidData.into()) }
        let mut d = vec![0; n(8) as usize];
        r.read_exact(&mut d).await?;
        if h[0] & 0x40 != 0 {
            config = d;
            continue;
        }
        let key = h[0] & 0x20 != 0;
        // decoding can start at any key frame, so each has its parameter sets
        out(Frame { codec: rtp::H264, key, ts: n(4), data: if key { [&config[..], &d].concat() } else { d } });
    }
}

fn touch(action: u8, c: &Contact, (w, h): (u16, u16)) -> Vec<u8> {
    let at = |v: f64, n: u16| ((v.clamp(0.0, 1.0) * n as f64) as u32).min((n as u32).saturating_sub(1));
    let mut b = vec![2, action];
    b.extend_from_slice(&(c.id as u64).to_be_bytes());
    b.extend_from_slice(&at(c.x, w).to_be_bytes());
    b.extend_from_slice(&at(c.y, h).to_be_bytes());
    b.extend_from_slice(&w.to_be_bytes());
    b.extend_from_slice(&h.to_be_bytes());
    b.extend_from_slice(&if action == 1 { 0u16 } else { 0xffff }.to_be_bytes());
    b.extend_from_slice(&[0; 8]);
    b
}

fn key(action: u8, code: u32, repeat: u32, meta: u32) -> Vec<u8> {
    let mut b = vec![0, action];
    for v in [code, repeat, meta] { b.extend_from_slice(&v.to_be_bytes()) }
    b
}

/// USB HID usage to Android key code. Command does what Ctrl does there.
fn keycode(u: u64) -> Option<u32> {
    Some(match u {
        0x04..=0x1d => 29 + (u as u32 - 0x04),
        0x1e..=0x26 => 8 + (u as u32 - 0x1e),
        0x27 => 7, 0x28 => 66, 0x29 => 111, 0x2a => 67, 0x2b => 61, 0x2c => 62, 0x2d => 69, 0x2e => 70, 0x2f => 71, 0x30 => 72, 0x31 | 0x64 => 73,
        0x33 => 74, 0x34 => 75, 0x35 => 68, 0x36 => 55, 0x37 => 56, 0x38 => 76, 0x39 => 115, 0x4a => 122, 0x4b => 92, 0x4c => 112, 0x4d => 123, 0x4e => 93,
        0x4f => 22, 0x50 => 21, 0x51 => 20, 0x52 => 19, 0xe0 | 0xe3 => 113, 0xe1 => 59, 0xe2 => 57, 0xe4 | 0xe7 => 114, 0xe5 => 60, 0xe6 => 58,
        _ => return None,
    })
}
fn meta(u: u64) -> u32 {
    match u { 0xe0 | 0xe3 => 0x3000, 0xe4 | 0xe7 => 0x5000, 0xe1 => 0x41, 0xe5 => 0x81, 0xe2 => 0x12, 0xe6 => 0x22, _ => 0 }
}

/// (system, name, package). A long name has its package on the next line.
fn parse_apps(s: &str) -> Vec<(bool, String, String)> {
    let mut out = Vec::new();
    let mut l = s.lines().peekable();
    while let Some(x) = l.next() {
        let Some((system, rest)) = x.strip_prefix(" * ").map(|r| (true, r)).or_else(|| x.strip_prefix(" - ").map(|r| (false, r))) else { continue };
        let (name, id) = if l.peek().is_some_and(|n| n.starts_with("     ")) {
            (rest, l.next().unwrap_or_default().trim())
        } else {
            let Some(x) = rest.trim_end().rsplit_once(char::is_whitespace) else { continue };
            x
        };
        out.push((system, name.trim().into(), id.into()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_as_scrcpy_tests_them() {
        // values of app/tests/test_control_msg_serialize.c, with a finger
        let b = touch(0, &Contact { id: 3, x: 0.5, y: 2.0, down: true }, (1080, 1920));
        assert_eq!(b.len(), 32);
        assert_eq!(b, [vec![2, 0, 0, 0, 0, 0, 0, 0, 0, 3], vec![0, 0, 2, 28, 0, 0, 7, 127, 4, 56, 7, 128, 255, 255], vec![0; 8]].concat());
        assert_eq!(key(1, 66, 5, 0x41), [0, 1, 0, 0, 0, 66, 0, 0, 0, 5, 0, 0, 0, 0x41]);
    }

    #[test]
    fn keys() {
        assert_eq!([0x04, 0x1d, 0x1e, 0x27, 0xe3].map(keycode), [Some(29), Some(54), Some(8), Some(7), Some(113)]);
        assert_eq!(keycode(0x46), None);
        assert!(package("com.example.app_1").is_ok() && package("a;reboot").is_err() && package("").is_err());
    }

    #[test]
    fn app_list() {
        let s = "[server] INFO: List of apps:\n * Settings                       com.android.settings\n - A name that is longer than thirty letters\n                                  th.co.example\n - LINE                           jp.naver.line.android\n";
        assert_eq!(parse_apps(s), [(true, "Settings", "com.android.settings"), (false, "A name that is longer than thirty letters", "th.co.example"), (false, "LINE", "jp.naver.line.android")]
            .map(|(s, n, p)| (s, n.to_owned(), p.to_owned())));
    }

    #[tokio::test]
    async fn video_packets() {
        let mut b = vec![0x80, 0, 0, 0, 0, 0, 4, 56, 0, 0, 7, 128];
        let mut p = |flags: u8, d: &[u8]| { b.extend_from_slice(&[flags, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, d.len() as u8]); b.extend_from_slice(d) };
        p(0x40, b"cfg"); p(0x20, b"KEY"); p(0, b"d");
        let (size, mut v) = (Mutex::new((0, 0)), Vec::new());
        assert!(pump(&b[..], &size, |f| v.push((f.key, f.data))).await.is_err()); // it ends with the stream
        assert_eq!(*size.lock().unwrap(), (1080, 1920));
        assert_eq!(v, [(true, b"cfgKEY".to_vec()), (false, b"d".to_vec())]);
    }
}
