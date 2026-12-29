//! One connected Android phone. The picture and the input go through scrcpy's server (Genymobile,
//! Apache-2.0), a program that runs on the phone while it is connected and installs nothing.

use crate::{adb, hub::{Hub, Result, err, problem}, rtp::{self, Frame}, session::Contact, uhid::{self, Kind, Pointer, Uhid, View, Want as InputWant, Way, Ways},
    bt::hid::{Curve, RELATIVE}, pointer::{Cmd, Out, Pad}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::{HashMap, HashSet}, sync::{Arc, LazyLock, Mutex, atomic::{AtomicBool, AtomicU32, Ordering::SeqCst}}, time::{Duration, Instant}};
use tokio::{io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader}, net::TcpStream, sync::{Notify, mpsc, oneshot}, task::JoinHandle, time::{sleep, timeout}};

pub(crate) mod pad;

/// Tells the icons of the apps: core/icons/Icons.java
static ICONS: &[u8] = include_bytes!("../assets/icons.dex");
const ICONS_PATH: &str = "/data/local/tmp/krajok-icons.dex";
// static, not const: a const is put into the program again for each part that uses it
static SERVER: &[u8] = include_bytes!("../assets/scrcpy-server");
pub const VERSION: &str = "5.2"; // the server refuses any other
const PATH: &str = "/data/local/tmp/krajok-server.jar";
/// The same file for reading the app list. The server that streams removes its own file as it starts, so that one is gone by then.
const LIST_PATH: &str = "/data/local/tmp/krajok-list.jar";
/// App Mode: a display of its own, as large as the phone's (within max_size), without the phone's bars and home screen;
/// what is on it ends with it, and the app goes on running.
/// It takes the shape of its window (flex_display, RESIZE_DISPLAY), and Android's keyboard shows on it, not on the phone's own screen.
/// `dpi`: the phone's own, as much smaller as the display is than its screen, so the app has the room it has on the phone
/// (with a size alone the server takes 160, and everything is small).
fn app_display(size: Option<(u32, u32)>, dpi: u32) -> String {
    let size = size.map(|(w, h)| if dpi > 0 { format!("{w}x{h}/{dpi}") } else { format!("{w}x{h}") }).unwrap_or_default();
    format!(" new_display={size} vd_system_decorations=false vd_destroy_content=true flex_display=true display_ime_policy=local")
}
/// A flex display is the picture: each side is cut to max_size, not made smaller. So it is the phone's shape made to fit, upright
/// (without a size it starts as the server's own 1280×960), and what the window asks for is kept within it the same way.
fn fit_display(w: u32, h: u32, max: u32) -> Option<(u32, u32)> {
    if w == 0 || h == 0 { return None }
    let k = (max as f64 / w.max(h) as f64).min(1.0);
    let side = |v: u32| (((v as f64 * k) as u32).max(240) + 4) & !7;
    Some((side(w), side(h)))
}

/// Not yet known: the server tells the number of the display when it starts the app on it.
const NO_DISPLAY: u32 = u32::MAX;
/// Marks an Android phone among the ids that the window uses.
pub const PREFIX: &str = "adb:";

fn server(args: &str) -> String { server_at(PATH, args) }
fn server_at(path: &str, args: &str) -> String {
    format!("CLASSPATH={path} app_process / com.genymobile.scrcpy.Server {VERSION} {args}")
}

/// Goes into a shell command, so nothing but what a package name may have.
fn package(id: &str) -> Result<&str> {
    if !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_') { Ok(id) } else { Err(err("ชื่อแอปไม่ถูกต้อง")) }
}

/// What was typed, also when it was copied with `adb shell` before it.
fn shell_command(cmd: &str) -> Result<&str> {
    let cmd = cmd.trim();
    let mut c = cmd;
    if let Some(r) = c.strip_prefix("adb ") {
        c = r.trim_start();
        if let Some(r) = c.strip_prefix("-s ") { c = r.trim_start().split_once(' ').map_or("", |s| s.1).trim_start() }
        c = c.strip_prefix("shell ").ok_or_else(|| err("ใช้ได้เฉพาะคำสั่งที่รันบนมือถือ (adb shell …)"))?.trim();
    }
    if c.is_empty() || c.len() > 4000 { return Err(err("คำสั่งว่างหรือยาวเกินไป")) }
    Ok(c)
}

/// The message that starts an app, on the display that the server shows.
fn launch(id: &str) -> Vec<u8> {
    let id = &id.as_bytes()[..id.len().min(255)];
    [&[16, id.len() as u8], id].concat()
}

// ---- what is asked of the phone ----

/// The stream that the window wants. Zeros are Krajok's own values, as before there was a choice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Want {
    /// the short side in pixels, as in "1080p"
    pub size: u32,
    pub fps: u32,
    pub mbps: f64,
    pub hevc: bool,
    /// the sound plays on this computer instead of on the phone
    pub audio: bool,
    /// the phone tells when something is copied
    pub clip: bool,
    /// the sound plays on the phone too (audio_dup, Android 13 and later): what apps let be captured
    pub dup: bool,
    /// the picture keeps one orientation when the phone turns (capture_orientation): 0 turns with it, 1 as it was at the start,
    /// 2 to 5 upright, 90°, 180° and 270°
    pub lock: u8,
}

const LOCKS: [&str; 6] = ["", "@", "@0", "@90", "@180", "@270"];

/// What the phone does with its screen and power while Kajok shows it: scrcpy's own options, which its server
/// puts back as they were when it ends. The default is what Kajok always did: awake while charging, the screen turned on.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Power {
    /// stays on while charging (stay_on_while_plugged_in)
    pub awake: bool,
    /// stays on without charging too: the server tells Android now and then that it is in use
    pub active: bool,
    /// the screen is turned on at the start
    pub wake: bool,
    /// seconds until the screen goes off, while this lasts; 0 leaves the phone's own
    pub timeout: u32,
    /// the phone's own screen dark from the start; the picture and the input go on
    pub dark: bool,
    /// the phone goes to sleep when this ends: the window asks for it only for the last one of the phone
    pub sleep: bool,
    /// the phone shows where it is touched (show_touches), for those who watch
    pub touches: bool,
}

impl Default for Power {
    fn default() -> Self { Self { awake: true, active: false, wake: true, timeout: 0, dark: false, sleep: false, touches: false } }
}

impl Power {
    /// After the stream's own arguments: the server takes the last of each, so nothing is added for the default.
    fn args(&self) -> String {
        let mut s = String::new();
        if !self.awake { s += " stay_awake=false" }
        if self.active { s += " keep_active=true" }
        if !self.wake { s += " power_on=false" }
        if self.timeout > 0 { s += &format!(" screen_off_timeout={}", self.timeout.min(86_400) as u64 * 1000) }
        if self.touches { s += " show_touches=true" }
        s
    }
}

/// The answer to `settings get` of stay_on_while_plugged_in, then screen_off_timeout, against what was asked.
fn settled(p: &Power, r: &str) -> bool {
    let l: Vec<&str> = r.lines().map(str::trim).collect();
    (!p.awake || l.first().is_some_and(|v| !v.is_empty() && *v != "0")) && (p.timeout == 0 || l.get(1) == Some(&(p.timeout.min(86_400) as u64 * 1000).to_string().as_str()))
        && (!p.touches || l.get(2) == Some(&"1"))
}

impl Want {
    /// `screen` is the phone's own size; 0 where it did not tell.
    /// The longest side of the picture. scrcpy limits the long side, and never makes the picture larger than the screen.
    fn max_side(&self, (a, b): (u32, u32)) -> u32 {
        let (short, long) = (a.min(b), a.max(b));
        match self.size {
            0 => 1920,
            s if short > 0 => (s.clamp(240, 4320) * long / short + 7) & !7,
            s => s.clamp(240, 4320) * 16 / 9,
        }
    }

    fn args(&self, scid: u32, screen: (u32, u32)) -> String {
        let max = self.max_side(screen);
        let fps = if self.fps == 0 { 120 } else { self.fps.clamp(1, 240) };
        let rate = if self.mbps.is_finite() && self.mbps > 0.0 { (self.mbps.clamp(0.5, 100.0) * 1e6) as u32 } else { 16_000_000 };
        format!("scid={scid:08x} log_level=info tunnel_forward=true audio={}{} video_codec={} max_size={max} max_fps={fps} \
            video_bit_rate={rate} stay_awake=true clipboard_autosync={}", self.audio, if self.audio { " audio_codec=opus" } else { "" },
            if self.hevc { "h265" } else { "h264" }, self.clip)
            + if self.audio && self.dup { " audio_source=playback audio_dup=true" } else { "" }
            + &LOCKS.get(self.lock as usize).filter(|l| !l.is_empty()).map(|l| format!(" capture_orientation={l}")).unwrap_or_default()
    }

    /// What to try, best first: the last one is what every phone took before.
    fn tries(self) -> Vec<Self> {
        let mut v = vec![self];
        for w in [Self { hevc: false, ..self }, Self { hevc: false, audio: false, ..self }, Self { clip: self.clip, ..Self::default() }] {
            if !v.contains(&w) { v.push(w) }
        }
        v
    }
}

/// Facts about a phone that decide what it is offered.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct About {
    name: String,
    version: String,
    sdk: u32,
    screen: (u32, u32),
    /// dots per inch of the screen as it is set (wm density); 0 where it did not tell
    density: u32,
    uhid: bool,
}

const ABOUT: &str = "getprop ro.build.version.release; getprop ro.build.version.sdk; wm size; wm density; [ -w /dev/uhid ] && echo uhid; echo \"me=$(getprop ro.serialno)/$(settings get secure android_id)\"";

/// Which phone it is, by any way to it: its serial, and the id that Android made for it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Me { pub serial: String, pub android: String }
fn me(s: &str) -> Me {
    s.lines().rev().find_map(|l| l.trim().strip_prefix("me=")?.rsplit_once('/')).map(|(a, b)| Me { serial: a.trim().into(), android: b.trim().into() }).unwrap_or_default()
}

fn about(s: &str) -> About {
    let l: Vec<&str> = s.lines().map(str::trim).collect();
    // an override comes after the physical size, and is the one that counts
    let screen = l.iter().rev().find_map(|l| {
        let (w, h) = l.strip_prefix("Override size:").or_else(|| l.strip_prefix("Physical size:"))?.trim().split_once('x')?;
        Some((w.parse().ok()?, h.parse().ok()?))
    }).unwrap_or_default();
    let density = l.iter().rev().find_map(|l| l.strip_prefix("Override density:").or_else(|| l.strip_prefix("Physical density:"))?.trim().parse().ok()).unwrap_or(0);
    About { name: String::new(), version: l.first().copied().unwrap_or_default().into(), sdk: l.get(1).and_then(|v| v.parse().ok()).unwrap_or(0), screen, density, uhid: l.contains(&"uhid") }
}

// ---- finding phones ----

/// What a phone is called: (name, version, maker, model, serial). The model lets the window draw the frame of that phone;
/// the serial is the same on a cable and on Wi-Fi, so the window can go from one to the other.
type Named = (String, String, String, String, String);
static NAMES: LazyLock<Mutex<HashMap<String, Named>>> = LazyLock::new(Mutex::default);

async fn name_of(serial: &str) -> Option<Named> {
    if let Some(n) = NAMES.lock().unwrap().get(serial) {
        return Some(n.clone());
    }
    let cmd = "getprop ro.product.marketname; getprop ro.product.model; getprop ro.build.version.release; getprop ro.product.manufacturer; getprop ro.serialno";
    let r = adb::quick(serial, cmd, 3).await.ok()?;
    let l: Vec<&str> = r.lines().map(str::trim).collect();
    let (market, model, version, maker, me) = match l[..] { [a, b, c, d, e, ..] => (a, b, c, d, e), [a, b, c, d] => (a, b, c, d, ""), [a, b, c] => (a, b, c, "", ""), _ => return None };
    let n = (if market.is_empty() { model } else { market }.to_owned(), version.to_owned(), maker.to_owned(), model.to_owned(), me.to_owned());
    NAMES.lock().unwrap().insert(serial.into(), n.clone());
    Some(n)
}

pub async fn serial_of(serial: &str) -> String { name_of(serial).await.map(|n| n.4).unwrap_or_default() }

/// Empty without adb: the rest of the program does not need it. `hung` hears whether there is one that does not answer.
pub async fn list(hung: impl Fn(bool)) -> Vec<Value> {
    let all = match adb::phones(6).await {
        Ok(l) => l,
        Err(_) => match adb::start().await { Ok(()) => adb::phones(6).await.unwrap_or_default(), Err(e) => { hung(e.code == Some("adbhung")); return vec![] } },
    };
    hung(false);
    // an address can belong to another phone the next time
    NAMES.lock().unwrap().retain(|s, _| all.iter().any(|(a, state)| a == s && state == "device"));
    // side by side: one that does not answer holds up only itself
    let rows = futures_util::future::join_all(all.into_iter().map(|(serial, state)| async move {
        let conn = if serial.contains(':') || serial.contains("._tcp") { "Network" } else { "USB" };
        let mut v = json!({ "udid": format!("{PREFIX}{serial}"), "os": "android", "conn": conn, "name": "Android", "paired": false, "mode": "android" });
        if state == "device" && let Some((name, version, maker, model, me)) = name_of(&serial).await {
            (v["name"], v["version"], v["paired"]) = (name.into(), version.into(), true.into());
            (v["maker"], v["model"]) = (maker.into(), model.into());
            if !me.is_empty() { v["serial"] = me.into() }
        } else if state != "unauthorized" {
            return None; // offline, or still starting
        }
        Some(v)
    })).await.into_iter().flatten().collect::<Vec<_>>();
    one_each(rows, adb::services).await
}

/// adb can hold one phone more than once: on the cable, at its address, and under the name it announces on the network
/// (adb connects to that by itself). One row for each phone: the cable first, then the address; the others are `also`.
async fn one_each<F: std::future::Future<Output = Vec<(String, String, String)>>>(all: Vec<Value>, services: impl FnOnce() -> F) -> Vec<Value> {
    let rank = |v: &Value| if v["conn"] == "USB" { 0 } else if v["udid"].as_str().is_some_and(|u| u.contains("._tcp")) { 2 } else { 1 };
    let mut out: Vec<Value> = Vec::new();
    for v in all {
        let same = v["serial"].as_str().filter(|s| !s.is_empty()).and_then(|s| out.iter().position(|o| o["serial"] == s));
        let Some(i) = same else { out.push(v); continue };
        let (keep, other) = if rank(&v) < rank(&out[i]) { (v, out.remove(i)) } else { (out.remove(i), v) };
        let mut keep = keep;
        let mut also: Vec<Value> = keep["also"].as_array().cloned().unwrap_or_default();
        also.push(other["udid"].clone());
        also.extend(other["also"].as_array().cloned().unwrap_or_default());
        if other["conn"] == "Network" || other["wifi"] == true { keep["wifi"] = true.into() }
        keep["also"] = also.into();
        out.insert(i, keep);
    }
    // a phone known only by its announced name: its address, so the window knows it is the one it saw before
    if out.iter().any(|v| v["udid"].as_str().is_some_and(|u| u.contains("._tcp"))) {
        let near = services().await;
        for v in &mut out {
            let Some(serial) = v["udid"].as_str().and_then(|u| u.strip_prefix(PREFIX)).map(str::to_owned) else { continue };
            if let Some((_, _, addr)) = near.iter().find(|(name, _, _)| crate::wireless::is(&serial, name)) { v["addr"] = addr.clone().into() }
        }
    }
    out
}

#[cfg(test)]
mod one_each_tests {
    use super::*;
    fn row(udid: &str, conn: &str, serial: &str) -> Value { json!({ "udid": format!("{PREFIX}{udid}"), "conn": conn, "serial": serial }) }
    #[tokio::test]
    async fn one_row_for_each_phone() {
        let near = || async { vec![("adb-67d2-x".to_owned(), "_adb-tls-connect._tcp".to_owned(), "192.168.21.30:41197".to_owned())] };
        let l = one_each(vec![row("1.2.3.4:5", "Network", "B"), row("192.168.21.30:41197", "Network", "A"), row("adb-67d2-x._adb-tls-connect._tcp", "Network", "A"), row("R5C", "USB", "A")], near).await;
        assert_eq!(l.len(), 2);
        assert_eq!(l[1]["udid"], "adb:R5C"); assert_eq!(l[1]["wifi"], true);
        assert_eq!(l[1]["also"], json!(["adb:192.168.21.30:41197", "adb:adb-67d2-x._adb-tls-connect._tcp"]));
        let l = one_each(vec![row("adb-67d2-x._adb-tls-connect._tcp", "Network", "A"), row("9.9.9.9:1", "Network", "")], near).await;
        assert_eq!(l.len(), 2, "no serial: not joined"); assert_eq!(l[0]["addr"], "192.168.21.30:41197");
    }
}

/// Lets the phone be reached over Wi-Fi until it restarts.
pub async fn set_wifi(serial: &str, on: bool) -> Result<()> {
    if !on {
        // only this phone's own address: others may be in use, here or in another program
        let me = adb::quick(serial, "getprop ro.serialno", 4).await.unwrap_or_default().trim().to_owned();
        for (s, state) in adb::devices(&adb::ask("host:devices-l").await?) {
            if s == serial || state != "device" || !s.ends_with(":5555") || me.is_empty() { continue }
            if adb::quick(&s, "getprop ro.serialno", 4).await.is_ok_and(|o| o.trim() == me) {
                let _ = adb::ask(&format!("host:disconnect:{s}")).await;
            }
        }
        let mut s = adb::open(serial, "usb:").await?;
        let _ = s.read_to_end(&mut Vec::new()).await;
        return Ok(());
    }
    let r = adb::quick(serial, "ip -f inet addr show wlan0", 6).await?;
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
    adb::start().await?;
    let r = adb::ask_for(&format!("host:connect:{addr}"), 15).await?;
    if r.contains("connected to") { Ok(addr.into()) } else { Err(err(format!("ต่อ Android ไม่ได้: {r}"))) }
}

// ---- a connection ----

pub struct Droid {
    pub serial: String,
    about: About,
    want: Want,
    size: Arc<Mutex<(u16, u16)>>,
    turned: Arc<Turned>,
    ctl: mpsc::UnboundedSender<Vec<u8>>,
    fingers: Mutex<HashSet<u8>>,
    keys: Mutex<HashMap<u64, u32>>, // held, with the number of repeats
    asked: Mutex<Option<Instant>>,
    hub: Arc<Hub>,
    mode: Mutex<Input>,
    turn: tokio::sync::Mutex<()>, // one change of the mode at a time
    pads: Mutex<HashSet<u8>>,
    /// App Mode: the app that has a display of its own on the phone, shown in a window of its own
    window_app: Option<String>,
    /// the phone's screen dark, and whether it goes to sleep at the end
    dark: AtomicBool,
    sleep: AtomicBool,
    power: Power,
    /// App Mode: the number of the app's display on the phone
    shown: Arc<AtomicU32>,
    /// the phone refuses to have its settings changed
    fixed: Arc<AtomicBool>,
    /// the first is the server's own: it ends last
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

/// How input gets into the phone. Whoever sends input holds the lock on it, so that a change of the mode comes between two events.
#[derive(Default)]
struct Input {
    want: InputWant,
    uhid: Uhid,
    /// Android refused an injected event (INJECT_EVENTS)
    denied: bool,
    /// Android does not let its shell open /dev/uhid
    blocked: bool,
    /// whether Android lists the devices, and its buttons, once that is known
    ready: Option<bool>,
    ways: Option<Ways>,
    /// Whether Android took the touch screen for one; None until it is asked
    screen: Option<bool>,
    /// how the picture lies on the panel, and which turn of the picture that was found out for
    view: Option<(u32, View)>,
    /// leads the UHID mouse to places
    steer: Option<Steer>,
}

/// Counts the starts of the picture. Each turn of the phone is one, also a half turn, which leaves the size as it is.
#[derive(Default)]
struct Turned { n: AtomicU32, news: Notify, unfit: Notify /* the touch screen was not taken for one */ }

pub(crate) struct Steer { pub tx: mpsc::UnboundedSender<Cmd>, pub task: JoinHandle<()> }
impl Drop for Steer {
    fn drop(&mut self) { self.task.abort() }
}
/// Takes the reports of a mouse that is led to the UHID mouse.
pub(crate) struct Wire(pub mpsc::UnboundedSender<Vec<u8>>);
impl Out for Wire {
    // Android's slowest pointer speed makes 0.3 px of a count: this is far enough also for the largest screens
    const SLAM: (u32, Duration, Duration) = (32, Duration::from_millis(6), Duration::from_millis(200));
    fn send(&self, report: u8, data: Vec<u8>) {
        if report == RELATIVE { let _ = self.0.send(uhid::moved(&data)); }
    }
}
impl Input {
    fn describe(&self) -> Value {
        let name = |on| if on { "uhid" } else { "sdk" };
        json!({ "mouse": name(self.uhid.kind().is_some()), "pointer": self.pointer(), "screen": self.screen, "keyboard": name(self.uhid.has_keyboard()), "denied": self.denied, "blocked": self.blocked, "ready": self.ready, "buttons": self.ways })
    }
    /// What a click in the window becomes now.
    fn pointer(&self) -> &'static str {
        match self.uhid.kind() {
            None => "inject",
            Some(Kind::Touch) if self.screen == Some(true) => "touch",
            Some(Kind::Touch) => "check", // Android has not said yet what it takes the device for
            Some(Kind::Mouse) if self.steer.is_some() => "steps",
            Some(Kind::Mouse) => "capture",
        }
    }
    fn way(&self, name: &str) -> Way { self.ways.as_ref().and_then(|w| w.get(name).copied()).unwrap_or(Way::Hid) }
}

/// How the stream is doing, for the window and for noticing one that has stopped.
#[derive(Default)]
pub(crate) struct Flow {
    pub frames: u32,
    pub bytes: usize,
    pub last: Option<Instant>,
    pub lag: Lag,
}

/// How far pictures are behind the best that this connection has done, in ms. A connection that is too slow
/// for the stream lets them queue up, and this grows.
#[derive(Default)]
pub(crate) struct Lag { last: u32, at: i64, best: Option<i64>, pub now: i64 }
impl Lag {
    /// `pts` is the phone's clock in µs, cut to 32 bits; `here` is this computer's.
    pub fn add(&mut self, pts: u32, here: i64) {
        self.at += if self.best.is_none() { 0 } else { pts.wrapping_sub(self.last) as i32 as i64 };
        self.last = pts;
        let d = here - self.at;
        let best = self.best.map_or(d, |b| b.min(d));
        self.best = Some(best);
        self.now = (d - best) / 1000;
    }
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
    /// `app`: App Mode, the package to start on a display of its own, which is what the picture shows.
    pub async fn open(hub: &Arc<Hub>, serial: &str, want: Want, input: InputWant, app: Option<String>, power: Power) -> Result<(Arc<Self>, Me)> {
        let (about, me) = Self::ready(hub, serial).await?;
        Ok((Self::begin(hub, serial, about, want, input, app, power).await?, me))
    }

    /// All that can be done before a stream starts, also while another one goes on.
    pub async fn ready(hub: &Arc<Hub>, serial: &str) -> Result<(About, Me)> {
        hub.stage("กำลังเตรียม Android");
        adb::start().await?;
        // a phone on Wi-Fi that went out of reach has to be called again
        if serial.parse::<std::net::SocketAddr>().is_ok()
            && !adb::devices(&adb::ask("host:devices-l").await?).iter().any(|(s, st)| s == serial && st == "device") {
            by_address(serial).await?;
        }
        let said = adb::quick(serial, ABOUT, 8).await?;
        let mut about = about(&said);
        about.name = name_of(serial).await.map(|n| n.0).unwrap_or_default();
        timeout(Duration::from_secs(20), adb::push(serial, PATH, SERVER)).await.map_err(|_| err("คัดลอกไฟล์ไปที่ Android ไม่ทัน"))??;
        Ok((about, me(&said)))
    }

    pub async fn begin(hub: &Arc<Hub>, serial: &str, about: About, want: Want, input: InputWant, app: Option<String>, power: Power) -> Result<Arc<Self>> {
        if let Some(a) = &app {
            package(a)?;
            if about.sdk < 29 { return Err(problem("noappwindow", format!("Android {} เปิดแอปเป็นหน้าต่างแยกไม่ได้ ต้องเป็น Android 10 ขึ้นไป", about.version))) }
        }
        // the sound of the phone is not one app's own: a window of an app does not play it
        let want = if app.is_some() { Want { audio: false, ..want } } else { want };
        let mut tries = want.tries().into_iter().peekable();
        while let Some(w) = tries.next() {
            hub.stage("กำลังเปิดภาพหน้าจอ");
            // for every try: a server that got as far as starting has removed it
            timeout(Duration::from_secs(20), adb::push(serial, PATH, SERVER)).await.map_err(|_| err("คัดลอกไฟล์ไปที่ Android ไม่ทัน"))??;
            match Self::stream(hub, serial, w, &about, app.clone(), power).await {
                Ok((s, denied)) => {
                    let d = Arc::new(s);
                    d.set_input(input).await;
                    d.sleep.store(power.sleep, SeqCst);
                    if power.dark { let _ = d.screen(false); }
                    if d.window_app.is_some() {
                        // the app can end on it (Back on its first page, or it stops): the window offers to start it again
                        let me = Arc::downgrade(&d);
                        d.tasks.lock().unwrap().push(tokio::spawn(async move {
                            let mut was = true;
                            loop {
                                sleep(Duration::from_secs(3)).await;
                                let Some(d) = me.upgrade() else { return };
                                let n = d.shown.load(SeqCst);
                                if n == NO_DISPLAY { continue }
                                let Some(r) = d.dump("dumpsys activity activities | grep -E '^Display #|^ *[*] Task'").await else { continue };
                                let Some(has) = has_task(&r, n) else { continue }; // not listed (yet): nothing to be learned
                                if has != was { was = has; d.hub.event("app", json!({ "open": has })) }
                            }
                        }));
                    }
                    let me = Arc::downgrade(&d);
                    d.tasks.lock().unwrap().push(tokio::spawn(async move {
                        denied.notified().await;
                        if let Some(d) = me.upgrade() { d.refused().await }
                    }));
                    let (me, turned) = (Arc::downgrade(&d), d.turned.clone());
                    let (me2, turned2) = (me.clone(), turned.clone());
                    d.tasks.lock().unwrap().push(tokio::spawn(async move {
                        loop {
                            turned2.unfit.notified().await;
                            let Some(d) = me2.upgrade() else { return };
                            d.no_screen().await;
                        }
                    }));
                    d.tasks.lock().unwrap().push(tokio::spawn(async move {
                        loop {
                            turned.news.notified().await;
                            for n in 0.. {
                                let Some(d) = me.upgrade() else { return };
                                if d.see().await { break }
                                drop(d);
                                sleep(Duration::from_millis(if n < 10 { 150 } else { 1000 })).await;
                            }
                        }
                    }));
                    return Ok(d);
                }
                Err(e) if tries.peek().is_none() || e.code.is_some() => return Err(e),
                Err(e) => hub.event("log", format!("{w:?} refused: {}", e.msg)),
            }
        }
        Err(err("เปิดภาพจาก Android ไม่ได้"))
    }

    async fn stream(hub: &Arc<Hub>, serial: &str, want: Want, about: &About, window_app: Option<String>, power: Power) -> Result<(Self, Arc<Notify>)> {
        let scid = uuid::Uuid::new_v4().as_u128() as u32 & 0x7fff_ffff;
        let cmd = server(&(want.args(scid, about.screen) + &power.args() + &if window_app.is_some() {
            let short = about.screen.0.min(about.screen.1);
            let fit = fit_display(short, about.screen.0.max(about.screen.1), want.max_side(about.screen));
            app_display(fit, fit.map_or(0, |(w, _)| (about.density as u64 * w as u64 / short.max(1) as u64) as u32))
        } else { String::new() }));
        let out = adb::open(serial, &format!("exec:{cmd} 2>&1")).await?;
        let last = Arc::new(Mutex::new(String::new()));
        let denied = Arc::new(Notify::new());
        let shown = Arc::new(AtomicU32::new(NO_DISPLAY));
        let fixed = Arc::new(AtomicBool::new(false));
        let mut g = Guard(vec![tokio::spawn(log(hub.clone(), out, last.clone(), denied.clone(), shown.clone(), fixed.clone()))]);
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
        // the server takes its sockets in this order
        let sound = if want.audio { Some(adb::open(serial, &name).await?) } else { None };
        let control = adb::open(serial, &name).await?;
        let mut head = [0; 68]; // the phone's name, then the codec
        timeout(Duration::from_secs(10), video.read_exact(&mut head)).await.map_err(|_| err("Android ไม่ส่งภาพ ปลดล็อกหน้าจอแล้วลองใหม่"))??;
        let codec = match &head[64..] { b"h264" => rtp::H264, b"h265" => rtp::HEVC, _ => return Err(err("Android ส่งภาพในรูปแบบที่ไม่รู้จัก")) };

        let (r, mut w) = control.into_split();
        let (ctl, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
        g.0.push(tokio::spawn(async move {
            while let Some(b) = rx.recv().await {
                let mut all = vec![b];
                while let Ok(b) = rx.try_recv() { all.push(b) }
                if w.write_all(&squeeze(all).concat()).await.is_err() { return }
            }
        }));
        let h = hub.clone();
        g.0.push(tokio::spawn(async move { let _ = told(BufReader::new(r), |s| h.event("clip", s)).await; }));
        if let Some(s) = sound {
            let h = hub.clone();
            g.0.push(tokio::spawn(async move {
                if let Err(why) = listen(BufReader::new(s), |ts, d| h.sound(ts, d)).await { h.event("audio", json!({ "on": false, "why": why })) }
            }));
        }
        let (size, flow, gone) = (Arc::new(Mutex::new((0, 0))), Arc::new(Mutex::new(Flow::default())), Arc::new(AtomicBool::new(false)));
        let lost = {
            let (h, gone) = (hub.clone(), gone.clone());
            move || if !gone.swap(true, SeqCst) { h.lost("การเชื่อมต่อกับ Android หลุด") }
        };
        let turned = Arc::new(Turned::default());
        let (h, z, f, l, t) = (hub.clone(), size.clone(), flow.clone(), lost.clone(), turned.clone());
        g.0.push(tokio::spawn(async move {
            let start = Instant::now();
            let _ = pump(BufReader::with_capacity(1 << 18, video), codec, |new| {
                *z.lock().unwrap() = new;
                t.n.fetch_add(1, SeqCst);
                t.news.notify_one();
            }, |p| {
                {
                    let mut f = f.lock().unwrap();
                    (f.frames, f.bytes, f.last) = (f.frames + 1, f.bytes + p.data.len(), Some(Instant::now()));
                    f.lag.add(p.ts, start.elapsed().as_micros() as i64);
                }
                h.frame(p)
            }).await;
            l();
        }));
        let pump = g.0.len() - 1;
        // on its own display: the server starts it there. Before waiting for a picture: an empty display sends none
        if let Some(a) = &window_app { let _ = ctl.send(launch(package(a)?)); }
        // an encoder can refuse what it was asked for after the greeting: see a picture before saying that it works
        if want != Want::default() {
            let start = Instant::now();
            while flow.lock().unwrap().last.is_none() {
                if g.0[pump].is_finished() || start.elapsed() > Duration::from_secs(8) {
                    gone.store(true, SeqCst);
                    return Err(err(format!("Android ไม่ส่งภาพตามค่าที่เลือก {}", last.lock().unwrap())));
                }
                sleep(Duration::from_millis(50)).await;
            }
        }
        g.0.push(tokio::spawn(watch(hub.clone(), serial.to_owned(), flow, lost)));
        Ok((Self {
            serial: serial.into(), about: about.clone(), want, size, turned, ctl, fingers: Mutex::default(), keys: Mutex::default(), asked: Mutex::default(),
            hub: hub.clone(), mode: Mutex::default(), turn: Default::default(), pads: Mutex::default(), window_app, power, shown, fixed, dark: AtomicBool::new(false), sleep: AtomicBool::new(false), tasks: Mutex::new(std::mem::take(&mut g.0)),
        }, denied))
    }

    // ---- the way in: Android's own injection, or a mouse and a keyboard made by its kernel ----

    /// What was asked for, as far as this phone goes along. The picture goes on meanwhile.
    pub async fn set_input(self: &Arc<Self>, want: InputWant) -> Value {
        let _turn = self.turn.lock().await;
        {
            let mut m = self.mode.lock().unwrap();
            if m.want != want && m.screen == Some(false) { m.screen = None } // chosen anew: ask again
            m.want = want;
        }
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
        // UHID goes to the screen that Android has in front, not to an app's own display: there, only what the server injects
        let (mouse, mut keyboard, direct, fresh) = { let m = self.mode.lock().unwrap(); let (a, b) = if self.window_app.is_some() { (false, false) } else { m.want.uhid(m.denied) }; (a, b, m.want.pointer == Pointer::Direct, !m.uhid.any()) };
        // a touch screen first; on a phone that did not take it for one, a mouse that is led
        let mut pointer = mouse.then(|| if direct && self.mode.lock().unwrap().screen != Some(false) { Kind::Touch } else { Kind::Mouse });
        let mut blocked = false;
        if (mouse || keyboard) && fresh {
            let r = timeout(Duration::from_secs(5), adb::run(&self.serial, uhid::PROBE, &[])).await;
            blocked = !matches!(r, Ok(Ok(a)) if uhid::probed(&a));
            if blocked { (pointer, keyboard) = (None, false) }
        }
        let mut m = self.mode.lock().unwrap();
        if pointer.is_some() && m.uhid.kind().is_none() { self.lift_fingers(m.denied) }
        if keyboard && !m.uhid.has_keyboard() { self.lift_keys(m.denied) }
        let was = (m.uhid.kind(), m.uhid.has_keyboard());
        let led = direct && pointer == Some(Kind::Mouse);
        if !led && m.steer.take().is_some() { let _ = self.send(uhid::moved(&[0; 4])); } // it may have been in the middle of a press
        let _ = self.send_all(m.uhid.set(pointer, keyboard));
        m.blocked = blocked;
        if led && m.steer.is_none() {
            let (tx, rx) = mpsc::unbounded_channel();
            m.steer = Some(Steer { tx, task: tokio::spawn(Pad::new(Wire(self.ctl.clone())).run(rx)) });
        }
        if pointer == Some(Kind::Touch) && was.0 != pointer {
            (m.screen, m.view) = (None, None);
            let me = Arc::downgrade(self);
            self.tasks.lock().unwrap().push(tokio::spawn(async move {
                let mut n = 0;
                loop {
                    sleep(Duration::from_millis([300, 500, 900, 1500][n.min(3)])).await;
                    let Some(d) = me.upgrade() else { return };
                    match d.taken().await {
                        Some(true) => return,
                        Some(false) => n += 1,
                        None => {} // nothing to be learned while the phone's screen is off
                    }
                    if n > 3 { return d.turned.unfit.notify_one() }
                }
            }));
        }
        if was != (pointer, keyboard) {
            (m.ready, m.ways) = (None, None);
            if m.uhid.any() {
                let me = Arc::downgrade(self);
                let t = tokio::spawn(async move {
                    for (wait, last) in [(300, false), (700, false), (1500, true)] {
                        sleep(Duration::from_millis(wait)).await;
                        let Some(d) = me.upgrade() else { return };
                        if d.look((pointer, keyboard), last).await { return }
                    }
                });
                self.tasks.lock().unwrap().push(t);
            }
        }
        m.describe()
    }

    /// Asks Android what became of the devices. True when there is nothing more to find out.
    async fn look(&self, of: (Option<Kind>, bool), last: bool) -> bool {
        let r = timeout(Duration::from_secs(5), adb::run(&self.serial, uhid::LOOK, &[])).await;
        let mut m = self.mode.lock().unwrap();
        if (m.uhid.kind(), m.uhid.has_keyboard()) != of { return true } // it changed again
        let version = self.about.version.split('.').next().and_then(|v| v.parse().ok()).unwrap_or(0);
        let Some((ready, ways)) = r.ok().and_then(|r| r.ok()).and_then(|r| uhid::ways(&r, &m.uhid, version)) else { return false };
        if !ready && !last { return false } // Android may still be adding them
        (m.ready, m.ways) = (Some(ready), Some(ways));
        self.hub.event("input", m.describe());
        ready
    }

    async fn dump(&self, what: &str) -> Option<String> {
        timeout(Duration::from_secs(5), adb::run(&self.serial, what, &[])).await.ok()?.ok()
    }

    /// Whether Android took the touch screen for one that lies on its display. True also when there is no question any more.
    async fn taken(&self) -> Option<bool> {
        let n = self.turned.n.load(SeqCst);
        let dump = self.dump(uhid::DUMP).await.unwrap_or_default();
        let mut m = self.mode.lock().unwrap();
        if !m.uhid.has_touch() { return Some(true) }
        if !uhid::taken(&dump) { return if uhid::resting(&dump) { None } else { Some(false) } }
        let Some(v) = uhid::view(&dump) else { return Some(false) };
        (m.screen, m.view) = (Some(true), Some((n, v)));
        self.turned.news.notify_one(); // it may have turned since
        self.hub.event("input", m.describe());
        Some(true)
    }

    /// This phone does not take it: a mouse instead, which has to be measured first.
    async fn no_screen(self: &Arc<Self>) {
        let _turn = self.turn.lock().await;
        {
            let mut m = self.mode.lock().unwrap();
            if !m.uhid.has_touch() || m.screen == Some(true) { return }
            m.screen = Some(false);
        }
        let v = self.apply().await;
        self.hub.event("input", v);
    }

    /// Finds out how the picture lies on the panel after it started anew. False: ask again.
    async fn see(&self) -> bool {
        let n = self.turned.n.load(SeqCst);
        if self.mode.lock().unwrap().pointer() != "touch" { return true }
        let v = self.dump(uhid::TURN).await.as_deref().and_then(uhid::view);
        let (w, h) = *self.size.lock().unwrap();
        let mut m = self.mode.lock().unwrap();
        // the picture and the answer have to be of the same time
        let Some(v) = v.filter(|v| (w == h || v.wide == (w > h)) && self.turned.n.load(SeqCst) == n) else { return m.pointer() != "touch" };
        if m.view.is_some_and(|(_, old)| old != v) { let _ = self.send_all(m.uhid.release()); }
        m.view = Some((n, v));
        true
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
        if let Some(s) = &m.steer { let _ = s.tx.send(Cmd::Release); }
    }

    fn steer(&self, c: Cmd) -> Result<()> {
        let m = self.mode.lock().unwrap();
        let s = m.steer.as_ref().ok_or_else(|| crate::hub::unsupported("ปรับเทียบจุดชี้"))?;
        s.tx.send(c).map_err(|_| err("ช่องทางควบคุม Android ปิดไปแล้ว"))
    }
    pub fn hover(&self, x: f64, y: f64) -> Result<()> {
        if x.is_finite() && y.is_finite() { self.steer(Cmd::Hover(x, y)) } else { Ok(()) }
    }
    pub fn wheel(&self, x: f64, y: f64, n: i32) -> Result<()> {
        if x.is_finite() && y.is_finite() { self.steer(Cmd::Wheel(x, y, n.clamp(-20, 20))) } else { Ok(()) }
    }
    /// The measured steps of the led mouse. It has no positions of its own to do without them.
    pub fn curve(&self, c: Option<Curve>) -> Result<()> {
        self.steer(Cmd::Mode(Some(c.filter(Curve::valid).ok_or_else(|| err("ค่าปรับเทียบใช้ไม่ได้"))?)))
    }
    pub async fn test(&self, i: usize) -> Result<()> {
        if i > crate::bt::hid::TESTS.len() { return Err(err("bad test")) }
        let (tx, rx) = oneshot::channel();
        self.steer(Cmd::Test(i, tx))?;
        rx.await.map_err(|_| err("การทดสอบจุดชี้ถูกยกเลิก"))
    }

    /// The UHID mouse: the buttons that are down, and how far it goes and scrolls.
    pub fn mouse(&self, held: u8, by: [f64; 4]) -> Result<()> {
        let mut m = self.mode.lock().unwrap();
        if m.steer.is_some() { return Ok(()) } // the pointer would not be where it is believed to be
        self.send_all(m.uhid.mouse(held, by))
    }

    pub fn is_dark(&self) -> bool { self.dark.load(SeqCst) }

    pub fn describe(&self) -> Value {
        let own = self.window_app.is_some();
        json!({ "mode": "android", "os": "android", "ios": self.about.version, "name": self.about.name, "udid": format!("{PREFIX}{}", self.serial), "way": crate::handoff::kind(&self.serial), "stream": self.want, "screen": self.about.screen,
            "input": self.mode.lock().unwrap().describe(), "app": self.window_app, "dark": self.dark.load(SeqCst), "caps": {
            // the screen and power through scrcpy's server: its options at the start, and SET_DISPLAY_POWER
            "power": true, "resize": own,
            "stream": true, "touch": true, "multi": true, "keys": true, "buttons": !own, "back": true, "clipboard": true, "launch": !own,
            "quality": true, "audio": self.about.sdk >= 30 && !own, "dup": self.about.sdk >= 33 && !own, "lock": true, "shell": true, "files": true, "pad": self.about.uhid && !own, "clip": true,
            // App Mode: Android 10 and later make a display for one app (scrcpy's new_display)
            "window": self.about.sdk >= 29 && !own } })
    }

    /// How long the phone takes to answer, in ms.
    pub async fn ping(&self) -> Result<u64> {
        let t = Instant::now();
        adb::quick(&self.serial, "echo", 4).await?;
        Ok(t.elapsed().as_millis() as u64)
    }

    fn send(&self, b: Vec<u8>) -> Result<()> {
        self.ctl.send(b).map_err(|_| err("ช่องทางควบคุม Android ปิดไปแล้ว"))
    }

    /// The phone's own screen on or off; the picture goes on. The server turns it on again when it ends, also when Kajok does not end well.
    pub fn screen(&self, on: bool) -> Result<()> {
        self.send(vec![10, on as u8])?;
        self.dark.store(!on, SeqCst);
        Ok(())
    }

    /// App Mode: the app's display takes this size, in the picture's pixels; the app lays itself out anew.
    pub fn resize(&self, w: u32, h: u32) -> Result<()> {
        if self.window_app.is_none() { return Err(crate::hub::unsupported("เปลี่ยนขนาดจอของแอป")) }
        let Some((w, h)) = fit_display(w.min(4096), h.min(4096), self.want.max_side(self.about.screen)) else { return Err(err("ขนาดไม่ถูกต้อง")) };
        let (w, h) = (w as u16, h as u16);
        self.send([vec![21], w.to_be_bytes().to_vec(), h.to_be_bytes().to_vec()].concat())
    }

    /// `wake`: the screen on (KEYCODE_WAKEUP, which never turns it off; a lock screen stays). `sleep`: whether it goes to sleep at the end.
    /// `check`: whether the phone's settings are still as this one's server made them: another one that ended may have put them back.
    pub async fn power(&self, what: &str, on: bool) -> Result<Value> {
        match what {
            "check" => {
                // another start would not get them either, and only take the picture away for a moment
                if self.fixed.load(SeqCst) { return Ok(json!({ "settled": true })) }
                let r = self.dump("settings get global stay_on_while_plugged_in; settings get system screen_off_timeout; settings get system show_touches").await.unwrap_or_default();
                return Ok(json!({ "settled": settled(&self.power, &r) }));
            }
            "screen" => self.screen(on)?,
            "wake" => { self.send(key(0, 224, 0, 0))?; self.send(key(1, 224, 0, 0))?; }
            "sleep" => self.sleep.store(on, SeqCst),
            _ => return Err(err(format!("unknown power {what}"))),
        }
        Ok(json!({ "dark": self.dark.load(SeqCst), "sleep": self.sleep.load(SeqCst) }))
    }

    pub async fn close(&self) {
        self.release();
        if self.sleep.load(SeqCst) {
            // its own screen first, which the server would turn on after the sleep; then KEYCODE_SLEEP, which never wakes it
            if self.dark.load(SeqCst) { let _ = self.send(vec![10, 1]); }
            let _ = self.send(key(0, 223, 0, 0));
            let _ = self.send(key(1, 223, 0, 0));
        }
        let pads: Vec<_> = self.pads.lock().unwrap().iter().copied().collect();
        for n in pads { let _ = self.pad(n, false, 0, &[]); }
        {
            let mut m = self.mode.lock().unwrap();
            m.steer = None;
            let _ = self.send_all(m.uhid.set(None, false));
        }
        sleep(Duration::from_millis(60)).await;
        // the server ends with its sockets, and puts the phone's settings back: a next one has to find them so
        self.tasks.lock().unwrap()[1..].iter().for_each(|t| t.abort());
        for _ in 0..30 {
            if self.tasks.lock().unwrap()[0].is_finished() { break }
            sleep(Duration::from_millis(50)).await;
        }
        self.tasks.lock().unwrap()[0].abort();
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
        let mut m = self.mode.lock().unwrap();
        match m.pointer() {
            "inject" => self.inject_touch(all),
            "touch" => {
                let n = self.turned.n.load(SeqCst);
                let v = m.view.filter(|v| v.0 == n).map(|v| v.1); // none while it is not sure how the picture lies
                self.send_all(m.uhid.touch(&all, v.as_ref()))
            }
            "steps" => {
                let s = m.steer.as_ref().map(|s| &s.tx); // one pointer is one finger
                for c in all.iter().filter(|c| c.id == 0 && c.x.is_finite() && c.y.is_finite()) {
                    if let Some(tx) = s { let _ = tx.send(Cmd::Touch(c.x, c.y, c.down, Instant::now())); }
                }
                Ok(())
            }
            _ => Err(problem("uhid", "โหมด UHID แตะตามตำแหน่งไม่ได้")), // a mouse knows no places
        }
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
        self.copy(s, !uhid)?;
        if uhid { self.press("paste").await } else { Ok(true) }
    }

    /// A game controller of this computer, as one that is plugged into the phone.
    pub fn pad(&self, n: u8, on: bool, buttons: u32, axes: &[f64]) -> Result<()> {
        if n > 7 { return Err(err("bad pad")) }
        if !self.about.uhid { return Err(crate::hub::unsupported("จอยเกม")) }
        let id = (3 + n as u16).to_be_bytes(); // 1, 2 and 11 are the UHID keyboard, mouse and buttons
        let mut pads = self.pads.lock().unwrap();
        if !on {
            return if pads.remove(&n) { self.send([&[14], &id[..]].concat()) } else { Ok(()) };
        }
        if pads.insert(n) { self.send(pad::create(id))? }
        self.send(pad::input(id, buttons, axes))
    }

    pub fn copy(&self, s: &str, paste: bool) -> Result<()> {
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
        timeout(Duration::from_secs(20), adb::push(&self.serial, LIST_PATH, SERVER)).await.map_err(|_| err("คัดลอกไฟล์ไปที่ Android ไม่ทัน"))??;
        let l = timeout(Duration::from_secs(40), adb::run(&self.serial, &format!("{}; rm -f {LIST_PATH}", server_at(LIST_PATH, "list_apps=true cleanup=false")), &[])).await.map_err(|_| err("อ่านรายการแอปไม่ทัน"))??;
        let run = adb::run(&self.serial, "ps -A -o NAME", &[]).await.unwrap_or_default();
        let run: HashSet<&str> = run.lines().map(str::trim).collect();
        let mut v = parse_apps(&l);
        if v.is_empty() { return Err(err("อ่านรายการแอปไม่ได้")) }
        v.sort_by_key(|(system, name, _)| (*system, name.to_lowercase()));
        Ok(v.into_iter().map(|(system, name, id)| json!({ "running": run.contains(id.as_str()), "system": system, "name": name, "id": id, "version": "" })).collect())
    }

    /// The icons of the apps, as the phone draws them: package to PNG in base64. An app without one is left out.
    pub async fn icons(&self) -> Result<Value> {
        timeout(Duration::from_secs(20), adb::push(&self.serial, ICONS_PATH, ICONS)).await.map_err(|_| err("คัดลอกไฟล์ไปที่ Android ไม่ทัน"))??;
        let r = adb::quick(&self.serial, &format!("CLASSPATH={ICONS_PATH} app_process / Icons; rm -f {ICONS_PATH}"), 40).await?;
        Ok(parse_icons(&r).into())
    }

    /// The app that a person looks at on the phone's own screen: its package, or nothing.
    pub async fn front(&self) -> Result<String> {
        if let Some(a) = &self.window_app { return Ok(a.clone()) }
        let r = self.dump("dumpsys activity activities | grep -E '^Display #|ResumedActivity'").await.unwrap_or_default();
        Ok(front_app(&r).unwrap_or_default().to_owned())
    }

    pub async fn app(&self, action: &str, id: &str) -> Result<()> {
        let done = |r: String| if r.contains("Success") { Ok(()) } else { Err(err(r.trim().lines().last().unwrap_or("ไม่สำเร็จ"))) };
        match action {
            "launch" => {
                self.send(launch(package(id)?))
            }
            // the phone's own page about the app: permissions, storage
            "info" => adb::run(&self.serial, &format!("am start -a android.settings.APPLICATION_DETAILS_SETTINGS -d package:{}", package(id)?), &[]).await.map(|_| ()),
            "stop" => adb::run(&self.serial, &format!("am force-stop {}", package(id)?), &[]).await.map(|_| ()),
            "uninstall" => done(adb::run(&self.serial, &format!("pm uninstall {}", package(id)?), &[]).await?),
            "install" => {
                let (f, n) = (tokio::fs::File::open(id).await?, tokio::fs::metadata(id).await?.len());
                done(adb::run_from(&self.serial, &format!("cmd package install -r -S {n}"), f, self.sending(id, n)).await?)
            }
            _ => Err(err(format!("unknown action {action}"))),
        }
    }
}

impl Droid {
    /// A file dropped on the window, into `dir` on the phone (Download unless chosen), where the phone's own apps look.
    pub async fn push(&self, file: &str, dir: &str) -> Result<String> {
        let m = tokio::fs::metadata(file).await?;
        if !m.is_file() { return Err(err("ส่งได้เฉพาะไฟล์ ไม่ใช่โฟลเดอร์")) }
        let unsafe_char = |c: char| matches!(c, '\'' | '"' | '\\' | '\n' | '\r' | '`' | '$');
        let name: String = std::path::Path::new(file).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
            .chars().map(|c| if c == '/' || unsafe_char(c) { '_' } else { c }).collect();
        if name.is_empty() || name.starts_with('.') { return Err(err("ชื่อไฟล์นี้ใช้ไม่ได้")) }
        let dir = match dir.trim().trim_end_matches('/') { "" => "/sdcard/Download", d => d };
        if !dir.starts_with('/') || dir.chars().any(unsafe_char) || dir.split('/').any(|p| p == "..") { return Err(err("โฟลเดอร์ในมือถือต้องขึ้นต้นด้วย / เช่น /sdcard/Download")) }
        let to = format!("{dir}/{name}");
        // with the time of the file, as `adb push`: the gallery puts pictures in order by it
        let time = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |t| t.as_secs() as u32);
        adb::send_file(&self.serial, &to, tokio::fs::File::open(file).await?, time, self.sending(file, m.len())).await?;
        // so that the gallery and the files app see it now
        let _ = adb::quick(&self.serial, &format!("am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d 'file://{to}'"), 5).await;
        Ok(dir.to_owned())
    }

    /// Tells the window how much of a file went, a few times a second.
    fn sending(&self, file: &str, all: u64) -> impl FnMut(u64) + use<> {
        let (hub, name, mut last) = (self.hub.clone(), std::path::Path::new(file).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), Instant::now());
        move |sent| if last.elapsed() > Duration::from_millis(300) { last = Instant::now(); hub.event("sent", json!({ "name": name, "sent": sent, "all": all })) }
    }

    /// A command that the user typed, run on the phone as `adb shell` does: what it said, its exit code, and whether it was cut off.
    pub async fn shell(&self, cmd: &str) -> Result<Value> {
        let cmd = shell_command(cmd)?;
        const END: &str = "\u{1}krajok:";
        let (out, cut) = adb::hear(&self.serial, &format!("sh -c '{}' 2>&1 </dev/null; echo \"{END}$?\"", cmd.replace('\'', r"'\''")), 256 << 10, 30).await?;
        let (out, code) = out.rsplit_once(END).map_or((out.as_str(), None), |(o, c)| (o, c.trim().parse::<i32>().ok()));
        Ok(json!({ "out": out.trim_end(), "code": code, "cut": cut }))
    }

    pub fn has_sound(&self) -> bool { self.want.audio && self.about.sdk >= 30 }

    /// What the phone shows in its notification shade, read the way `dumpsys` prints it: no app on the phone.
    pub async fn notifications(&self) -> Result<Value> {
        let r = timeout(Duration::from_secs(6), adb::run(&self.serial, "dumpsys notification --noredact", &[])).await.map_err(|_| err("Android ไม่ตอบ"))??;
        Ok(notices(&r).into())
    }
}

/// The notifications that a person would read: not ongoing ones (music, calls, a running service) and not the summary of a group.
fn notices(dump: &str) -> Vec<Value> {
    let list = dump.split_once("Notification List:").map_or(dump, |(_, l)| l);
    let list = list.split("\n  Snoozed notifications:").next().unwrap_or(list);
    let mut out: Vec<Value> = Vec::new();
    for rec in list.split("NotificationRecord(").skip(1) {
        let field = |k: &str| rec.split_whitespace().find_map(|w| w.strip_prefix(k)).map(|v| v.trim_end_matches([')', ':']).to_owned());
        let (Some(pkg), Some(key)) = (field("pkg="), field("key=")) else { continue };
        let flags = rec.lines().find_map(|l| l.trim().strip_prefix("flags=0x")).and_then(|f| u32::from_str_radix(f.trim(), 16).ok())
            .or_else(|| field("flags=0x").and_then(|f| u32::from_str_radix(&f, 16).ok())).unwrap_or(0);
        if flags & (0x2 | 0x40 | 0x200) != 0 { continue } // ONGOING_EVENT, FOREGROUND_SERVICE, GROUP_SUMMARY
        let extra = |k: &str| rec.lines().find_map(|l| l.trim().strip_prefix(k).and_then(|v| v.strip_prefix('=')))
            .and_then(|v| v.split_once(" (").map(|(_, v)| v.strip_suffix(')').unwrap_or(v).to_owned()));
        let (title, text) = (extra("android.title"), extra("android.bigText").or_else(|| extra("android.text")));
        if title.is_none() && text.is_none() { continue }
        if out.iter().any(|o| o["key"] == key.as_str()) { continue }
        let when = field("when=").or_else(|| rec.lines().find_map(|l| l.trim().strip_prefix("postTime=").map(str::to_owned))).unwrap_or_default();
        out.push(json!({ "key": key, "pkg": pkg, "title": title.unwrap_or_default(), "text": text.unwrap_or_default(), "when": when }));
    }
    out
}

#[cfg(test)]
mod notice_tests {
    #[test]
    fn what_a_person_reads() {
        let d = "Current Notification Manager state:\n  Notification List:\n    NotificationRecord(0x0f: pkg=jp.naver.line.android user=UserHandle{0} id=7 tag=null importance=4 key=0|jp.naver.line.android|7|null|10200: Notification(channel=msg flags=0x10 color=0x0))\n      uid=10200 userId=0\n      flags=0x10\n      extras={\n        android.title=String (Alice)\n        android.text=SpannableString (See you at 7 (ok?))\n      }\n    NotificationRecord(0x1f: pkg=com.spotify.music user=UserHandle{0} id=1 tag=null importance=2 key=0|com.spotify.music|1|null|10300: Notification(channel=play flags=0x62))\n      flags=0x62\n      extras={\n        android.title=String (Song)\n      }\n    NotificationRecord(0x2f: pkg=jp.naver.line.android user=UserHandle{0} id=0 tag=null importance=4 key=0|jp.naver.line.android|g|null|10200: Notification(channel=msg flags=0x210))\n      flags=0x210\n      extras={\n        android.title=String (LINE)\n      }\n  Snoozed notifications:\n    NotificationRecord(0x3f: pkg=x key=0|x|1|null|1: Notification(flags=0x0))\n        android.title=String (later)\n";
        let n = super::notices(d);
        assert_eq!(n.len(), 1, "{n:?}");
        assert_eq!(n[0]["pkg"], "jp.naver.line.android");
        assert_eq!(n[0]["key"], "0|jp.naver.line.android|7|null|10200");
        assert_eq!(n[0]["title"], "Alice");
        assert_eq!(n[0]["text"], "See you at 7 (ok?)");
    }
}

/// What the server says. The last complaint explains a connection that fails.
async fn log(hub: Arc<Hub>, s: TcpStream, last: Arc<Mutex<String>>, denied: Arc<Notify>, shown: Arc<AtomicU32>, fixed: Arc<AtomicBool>) {
    let mut l = BufReader::new(s).lines();
    let mut told = false;
    while let Ok(Some(s)) = l.next_line().await {
        hub.event("log", format!("scrcpy-server: {s}"));
        if s.contains("INJECT_EVENTS") && !told {
            told = true;
            denied.notify_one();
        }
        if let Some(n) = display_of(&s) { shown.store(n, SeqCst) }
        if keeps_settings(&s) { fixed.store(true, SeqCst) }
        if s.contains("ERROR") || s.contains("Exception") { *last.lock().unwrap() = s }
    }
}

/// The phone does not let its shell change settings (Xiaomi, without "USB debugging (Security settings)"): what was asked for never comes.
fn keeps_settings(s: &str) -> bool {
    s.contains("Could not change \"") || s.contains("Could not access settings")
}

/// `Starting app "…" [package] on display 229...`, as the server says it.
fn display_of(s: &str) -> Option<u32> {
    if !s.contains("Starting app") { return None }
    s.rsplit_once("on display ")?.1.trim_end_matches('.').trim().parse().ok()
}

/// `dumpsys activity activities`: whether an app is on this display. None if the display is not in it. What is between a display's
/// own line and its first task differs: Android has nothing there, Xiaomi's HyperOS an empty line.
fn has_task(r: &str, display: u32) -> Option<bool> {
    let mine = format!("Display #{display} ");
    let mut l = r.lines().skip_while(|l| !l.starts_with(&mine));
    l.next()?;
    Some(l.take_while(|l| !l.starts_with("Display #")).any(|l| l.trim_start().starts_with("* Task")))
}

/// `dumpsys activity activities`: the package of `…ResumedActivity: ActivityRecord{1a2b u0 com.app/.Main t5}` on the phone's own display.
/// Android 10 and later list it under each display (some write `=` for `:`); older ones, without displays, once.
fn front_app(r: &str) -> Option<&str> {
    let own = r.find("Display #0 ").map_or(r, |i| &r[i..]);
    own.lines().enumerate().take_while(|(i, l)| *i == 0 || !l.starts_with("Display #"))
        .filter(|(_, l)| l.contains("ResumedActivity"))
        .find_map(|(_, l)| l.split_once("ActivityRecord{")?.1.split_whitespace().find_map(|w| w.split_once('/')).map(|(p, _)| p))
        .filter(|p| package(p).is_ok())
}

/// Tells the window each second how the stream does. A phone that went out of Wi-Fi leaves its socket open for many
/// minutes with a picture that stands still: one that also does not answer is gone.
async fn watch(hub: Arc<Hub>, serial: String, flow: Arc<Mutex<Flow>>, lost: impl Fn()) {
    let (mut missed, mut asked) = (0, Instant::now());
    loop {
        sleep(Duration::from_secs(1)).await;
        let (quiet, news) = {
            let mut f = flow.lock().unwrap();
            let v = json!({ "fps": f.frames, "kbps": f.bytes / 125, "lag": if f.frames > 0 { f.lag.now } else { 0 } });
            (f.frames, f.bytes) = (0, 0);
            (f.last.is_none_or(|t| t.elapsed() > Duration::from_secs(3)), v)
        };
        hub.event("net", news);
        if !quiet { missed = 0; continue }
        if asked.elapsed() < Duration::from_secs(3) { continue }
        missed = if adb::quick(&serial, "echo", 4).await.is_ok() { 0 } else { missed + 1 };
        asked = Instant::now();
        if missed >= 2 { return lost() }
    }
}

/// Of a finger's moves that wait in a row only the last one matters: on a slow connection the others are delay.
fn squeeze(all: Vec<Vec<u8>>) -> Vec<Vec<u8>> {
    let is_move = |b: &[u8]| b.len() == 32 && b[0] == 2 && b[1] == 2;
    let mut later: HashSet<Vec<u8>> = HashSet::new(); // fingers with a newer move, and nothing else in between
    let mut out: Vec<Vec<u8>> = all.into_iter().rev().filter(|b| {
        if is_move(b) { return later.insert(b[2..10].to_vec()) }
        later.clear();
        true
    }).collect();
    out.reverse();
    out
}

/// Reads what the phone says on the control socket: what was copied, and answers that nothing waits for.
async fn told(mut r: impl AsyncRead + Unpin, mut clip: impl FnMut(String)) -> std::io::Result<()> {
    loop {
        let n = match r.read_u8().await? {
            0 => r.read_u32().await? as usize,
            1 => { r.read_u64().await?; continue }
            2 => { r.read_u16().await?; let n = r.read_u16().await? as usize; r.read_exact(&mut vec![0; n]).await?; continue }
            _ => return Err(std::io::ErrorKind::InvalidData.into()),
        };
        if n > 1 << 18 { return Err(std::io::ErrorKind::InvalidData.into()) }
        let mut b = vec![0; n];
        r.read_exact(&mut b).await?;
        clip(String::from_utf8_lossy(&b).into());
    }
}

/// Reads the audio socket. An error says why there is no sound; the picture goes on without it.
async fn listen(mut r: impl AsyncRead + Unpin, mut out: impl FnMut(u32, Vec<u8>)) -> std::result::Result<(), &'static str> {
    let mut id = [0; 4];
    r.read_exact(&mut id).await.map_err(|_| "เสียงหยุดไป")?;
    match &id {
        b"opus" => {}
        [0, 0, 0, 0] => return Err("Android เครื่องนี้ไม่ให้รับเสียง ต้องเป็น Android 11 ขึ้นไป และปลดล็อกจอไว้ตอนเริ่ม"),
        _ => return Err("Android เปิดเสียงไม่ได้"),
    }
    loop {
        let mut h = [0; 12];
        r.read_exact(&mut h).await.map_err(|_| "เสียงหยุดไป")?;
        let n = u32::from_be_bytes([h[8], h[9], h[10], h[11]]) as usize;
        if n > 1 << 20 { return Err("เสียงหยุดไป") }
        let mut d = vec![0; n];
        r.read_exact(&mut d).await.map_err(|_| "เสียงหยุดไป")?;
        if h[0] & 0x40 == 0 { out(u32::from_be_bytes([h[4], h[5], h[6], h[7]]), d) } // the header is always the same
    }
}



/// Reads the video socket: packets of 12 bytes and their picture.
async fn pump(mut r: impl AsyncRead + Unpin, codec: u8, mut size: impl FnMut((u16, u16)), mut out: impl FnMut(Frame)) -> std::io::Result<()> {
    let mut config = Vec::new();
    loop {
        let mut h = [0; 12];
        r.read_exact(&mut h).await?;
        let n = |a: usize| u32::from_be_bytes([h[a], h[a + 1], h[a + 2], h[a + 3]]);
        if h[0] & 0x80 != 0 { // the picture's size, first and after each turn
            size((n(4) as u16, n(8) as u16));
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
        out(Frame { codec, key, ts: n(4), data: if key { [&config[..], &d].concat() } else { d } });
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
fn parse_icons(s: &str) -> serde_json::Map<String, Value> {
    s.lines().filter_map(|l| l.trim_end().split_once(' '))
        .filter(|(id, png)| package(id).is_ok() && png.starts_with("iVBOR") && png.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)))
        .map(|(id, png)| (id.to_owned(), png.into())).collect()
}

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
    fn icons_of_apps() {
        let m = parse_icons("WARNING: linker: something\na.b.c iVBORw0KGgo=\r\na.b.d iVBOR\" onerror=\nx;y iVBORw0K\nAborted\n");
        assert_eq!(serde_json::Value::from(m), json!({ "a.b.c": "iVBORw0KGgo=" }));
    }

    #[test]
    fn messages_as_scrcpy_tests_them() {
        // values of app/tests/test_control_msg_serialize.c, with a finger
        let b = touch(0, &Contact { id: 3, x: 0.5, y: 2.0, down: true }, (1080, 1920));
        assert_eq!(b.len(), 32);
        assert_eq!(b, [vec![2, 0, 0, 0, 0, 0, 0, 0, 0, 3], vec![0, 0, 2, 28, 0, 0, 7, 127, 4, 56, 7, 128, 255, 255], vec![0; 8]].concat());
        assert_eq!(key(1, 66, 5, 0x41), [0, 1, 0, 0, 0, 66, 0, 0, 0, 5, 0, 0, 0, 0x41]);
    }

    #[test]
    fn app_display_as_the_server_tells_it() {
        assert_eq!(display_of("[server] INFO: Starting app \"Settings\" [com.android.settings] on display 229..."), Some(229));
        assert_eq!(display_of("[server] INFO: Device: [Xiaomi]"), None);
        assert!(keeps_settings("[server] ERROR: Could not change \"stay_on_while_plugged_in\""));
        assert!(!keeps_settings("[server] INFO: Device: [Xiaomi]"));
        let r = "Display #0 (activities from top to bottom):\n  * Task{fe8934c #1 type=home\nDisplay #90 (activities from top to bottom):\n\n  * Task{20537fd #161 type=standard\nDisplay #9 (activities from top to bottom):\n\n";
        assert_eq!(has_task(r, 0), Some(true));
        assert_eq!(has_task(r, 90), Some(true), "HyperOS: an empty line first");
        assert_eq!(has_task(r, 9), Some(false), "not another display's");
        assert_eq!(has_task(r, 5), None);
        let r = "Display #90 (activities from top to bottom):\n  mResumedActivity: ActivityRecord{1 u0 com.other/.A t3}\nDisplay #0 (activities from top to bottom):\n    mResumedActivity: null\n  topResumedActivity=ActivityRecord{fe89 u0 com.game.one/com.unity3d.Player t161}\nDisplay #9 (activities from top to bottom):\n  mResumedActivity: ActivityRecord{2 u0 com.third/.B t4}\n";
        assert_eq!(front_app(r), Some("com.game.one"));
        assert_eq!(front_app("  mResumedActivity: ActivityRecord{2a u0 com.old/.B t4}\n"), Some("com.old"), "Android 9");
        assert_eq!(front_app("Display #0 (activities from top to bottom):\nDisplay #9 (a):\n  mResumedActivity: ActivityRecord{2 u0 com.third/.B t4}\n"), None);
        assert_eq!(front_app(""), None);
        assert_eq!(app_display(fit_display(1200, 2608, 1920), 352), " new_display=880x1920/352 vd_system_decorations=false vd_destroy_content=true flex_display=true display_ime_policy=local");
        assert!(app_display(fit_display(0, 0, 1920), 0).starts_with(" new_display= "));
        assert!(app_display(Some((880, 1920)), 0).starts_with(" new_display=880x1920 "));
        assert_eq!(fit_display(2560, 1920, 1920), Some((1920, 1440)));
        assert_eq!(fit_display(1000, 600, 1920), Some((1000, 600)), "within it: as asked");
    }

    #[test]
    fn power_as_scrcpy_reads_it() {
        assert_eq!(Power::default().args(), "", "nothing more for what Kajok always did");
        assert_eq!(Power { awake: false, active: true, wake: false, timeout: 300, dark: true, sleep: true, touches: true }.args(),
            " stay_awake=false keep_active=true power_on=false screen_off_timeout=300000 show_touches=true");
        assert!(settled(&Power { touches: true, ..Power::default() }, "7\n60000\n1") && !settled(&Power { touches: true, ..Power::default() }, "7\n60000\n0"));
        let p: Power = serde_json::from_str("{}").unwrap();
        assert_eq!(p, Power::default());
        assert!(settled(&p, "7\n60000\n") && !settled(&p, "0\n60000\n") && settled(&Power { awake: false, ..p }, "0\n60000"));
        assert!(settled(&Power { timeout: 60, ..p }, "3\n60000") && !settled(&Power { timeout: 300, ..p }, "3\n60000"));
    }

    #[test]
    fn nothing_chosen_is_as_before() {
        assert_eq!(Want::default().args(0x12ab, (1080, 2400)), "scid=000012ab log_level=info tunnel_forward=true audio=false video_codec=h264 max_size=1920 max_fps=120 \
            video_bit_rate=16000000 stay_awake=true clipboard_autosync=false");
        assert_eq!(Want::default().tries(), [Want::default()]);
    }

    #[test]
    fn chosen_stream() {
        let w = Want { size: 720, fps: 60, mbps: 4.0, hevc: true, audio: true, clip: true, ..Want::default() };
        assert!(Want { audio: true, dup: true, lock: 3, ..Want::default() }.args(1, (0, 0)).ends_with(" audio_source=playback audio_dup=true capture_orientation=@90"));
        assert!(!Want { audio: false, dup: true, lock: 9, ..Want::default() }.args(1, (0, 0)).contains("audio_dup"), "no sound, nothing to play twice");
        let a = w.args(1, (2400, 1080));
        for s in ["max_size=1600 ", "max_fps=60 ", "video_bit_rate=4000000 ", "video_codec=h265 ", "audio=true ", "clipboard_autosync=true"] { assert!(a.contains(s), "{s} in {a}") }
        assert!(w.args(1, (0, 0)).contains("max_size=1280 "));
        assert!(Want { size: 1, fps: 9999, mbps: f64::NAN, ..w }.args(1, (0, 0)).contains("max_size=426 max_fps=240 video_bit_rate=16000000"));
        assert_eq!(w.tries().len(), 4);
        assert_eq!(w.tries()[3], Want { clip: true, ..Want::default() });
    }

    #[test]
    fn facts() {
        assert_eq!(about("14\n34\nPhysical size: 1440x3200\nOverride size: 1080x2400\nuhid\n"), About { version: "14".into(), sdk: 34, screen: (1080, 2400), uhid: true, ..About::default() });
        assert_eq!(about("17\n37\nPhysical size: 1200x2608\nPhysical density: 560\nOverride density: 480\n").density, 480);
        assert_eq!(about("16\n"), About { version: "16".into(), ..About::default() });
    }

    #[test]
    fn waiting_moves_become_one() {
        let t = |a, id| touch(a, &Contact { id, x: 0.5, y: 0.5, down: true }, (100, 100));
        let v = vec![t(0, 0), t(2, 0), t(2, 1), t(2, 0), t(1, 0), t(2, 1), key(0, 4, 0, 0), t(2, 1)];
        assert_eq!(squeeze(v), [t(0, 0), t(2, 1), t(2, 0), t(1, 0), t(2, 1), key(0, 4, 0, 0), t(2, 1)]);
    }

    #[test]
    fn lag_grows_when_pictures_queue() {
        let mut l = Lag::default();
        for (pts, here) in [(u32::MAX - 9_999, 500_000), (10_000, 520_000), (30_000, 545_000)] { l.add(pts, here) } // the clock wraps
        assert_eq!(l.now, 5);
        l.add(50_000, 1_565_000);
        assert_eq!(l.now, 1005);
    }

    #[tokio::test]
    async fn sound_and_clipboard() {
        let mut b = b"opus".to_vec();
        b.extend([&[0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 7][..], &[0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 2, 5, 6]].concat());
        let mut v = Vec::new();
        assert!(listen(&b[..], |t, d| v.push((t, d))).await.is_err()); // it ends with the stream
        assert_eq!(v, [(9, vec![5, 6])]);
        assert!(listen(&[0u8, 0, 0, 0][..], |_, _| {}).await.unwrap_err().contains("Android 11"));
        let mut c = Vec::new();
        let _ = told(&[1u8, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 1, 0, 1, 9, 0, 0, 0, 0, 2, b'h', b'i'][..], |s| c.push(s)).await;
        assert_eq!(c, ["hi"]);
    }

    #[test]
    fn keys() {
        assert_eq!([0x04, 0x1d, 0x1e, 0x27, 0xe3].map(keycode), [Some(29), Some(54), Some(8), Some(7), Some(113)]);
        assert_eq!(keycode(0x46), None);
        assert!(package("com.example.app_1").is_ok() && package("a;reboot").is_err() && package("").is_err());
    }

    #[test]
    fn typed_commands() {
        for (t, c) in [("ls", "ls"), (" adb shell wm size ", "wm size"), ("adb -s X1 shell ls -l", "ls -l")] { assert_eq!(super::shell_command(t).unwrap(), c) }
        for t in ["", "adb install a.apk", "adb -s X1", "adb shell "] { assert!(super::shell_command(t).is_err(), "{t}") }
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
        let (mut size, mut v) = (vec![], Vec::new());
        assert!(pump(&b[..], rtp::H264, |s| size.push(s), |f| v.push((f.key, f.data))).await.is_err()); // it ends with the stream
        assert_eq!(size, [(1080, 1920)]);
        assert_eq!(v, [(true, b"cfgKEY".to_vec()), (false, b"d".to_vec())]);
    }
}
