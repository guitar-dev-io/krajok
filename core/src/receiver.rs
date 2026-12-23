//! AirPlay without a phone on the cable: a receiver that stays up, on the network or over Apple's own peer-to-peer link
//! (AWDL). UxPlay does the AirPlay part and macOS the AWDL part; this starts it, reads what it says, and keeps to what the
//! system confirms. The picture (and the sound, that UxPlay plays) comes this way; it is no way in for touches.

use crate::{airplay::{self, AirPlay}, hub::{Hub, Result, problem}, phone::Phone, rtp};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, net::IpAddr, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::{io::{AsyncBufReadExt, BufReader}, net::UdpSocket, process::{Child, Command}, sync::{Notify, mpsc}, time::{sleep, timeout}};

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct Want {
    /// "lan": as AirPlay always was. "p2p": also over AWDL. "auto": the second where this computer can, else the first
    pub mode: String,
    pub name: String,
    /// where UxPlay is, when it was chosen by hand
    pub path: String,
    /// ask a phone that is not known for a PIN. Over AWDL there always is one
    pub pin: bool,
    pub mute: bool,
    /// the folder that keeps the receiver's key and the phones it knows
    pub dir: PathBuf,
    /// the window's number: each has a receiver of its own
    pub n: u8,
}

/// The iPhone or iPad that shares its screen.
pub struct Air {
    pub id: String,
    pub name: String,
    pub model: String,
}
impl Air {
    pub fn describe(&self) -> Value {
        json!({ "udid": format!("air:{}", self.id), "name": self.name, "model": self.model, "os": "ios", "ios": "", "mode": "air", "caps": {} })
    }
}

// ---- what this computer can do ----

async fn output(cmd: &mut Command, ms: u64) -> Option<String> {
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let o = timeout(Duration::from_millis(ms), cmd.stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).output()).await.ok()?.ok()?;
    Some(String::from_utf8_lossy(&o.stdout).into_owned())
}

/// The addresses of Apple's peer-to-peer interfaces, and whether AWDL is up.
async fn awdl() -> (bool, Vec<IpAddr>) {
    let (mut up, mut all) = (false, vec![]);
    if !cfg!(target_os = "macos") { return (up, all) }
    for i in ["awdl0", "llw0"] {
        let t = output(Command::new("/sbin/ifconfig").arg(i), 2000).await.unwrap_or_default();
        up |= i == "awdl0" && t.lines().next().is_some_and(|l| l.contains("<UP,"));
        all.extend(addresses(&t));
    }
    (up, all)
}
fn addresses(ifconfig: &str) -> Vec<IpAddr> {
    ifconfig.lines().filter_map(|l| l.trim().strip_prefix("inet6 ")?.split(['%', ' ']).next()?.parse().ok()).collect()
}

/// macOS lets AirPlay in from other networks only with its own AirPlay Receiver on. None: it does not say.
async fn receiver_on() -> Option<bool> {
    // the tests say what macOS would
    let t = match std::env::var("KRAJOK_AIRPLAY_RECEIVER") { Ok(v) => v, _ => output(Command::new("/usr/bin/defaults").args(["-currentHost", "read", "com.apple.controlcenter", "AirplayReceiverEnabled"]), 3000).await? };
    match t.trim() { "1" | "true" => Some(true), "0" | "false" => Some(false), _ => None }
}

const BROKEN: (&str, &str) = ("badux", "เปิดโปรแกรม UxPlay ที่เลือกไว้ไม่ได้");
struct Can {
    runs: bool,
    version: String,
    pin: bool,
    /// what stands in the way of AWDL
    not: Option<(&'static str, &'static str)>,
}
async fn can(bin: &Path) -> Can {
    let help = output(Command::new(bin).arg("-h"), 5000).await.unwrap_or_default();
    let has = |o: &str| help.lines().any(|l| l.trim_start().split([' ', '\t', '[']).next() == Some(o));
    let version = help.lines().find_map(|l| l.trim().strip_prefix("UxPlay ")?.split([':', ' ']).next().map(String::from)).unwrap_or_default();
    let pin = has("-pin") && has("-reg") && has("-key");
    let not = if !cfg!(target_os = "macos") { Some(("nop2p", "Peer-to-Peer (AWDL) มีเฉพาะบน Mac")) }
        else if help.is_empty() { Some(BROKEN) }
        else if !pin || !has("-p2p") { Some(("oldux", "UxPlay ที่ติดตั้งไว้ไม่มี Peer-to-Peer ต้องใช้รุ่น 1.74 ขึ้นไป")) }
        else { match receiver_on().await {
            Some(false) => Some(("receiveroff", "AirPlay Receiver ของ macOS ปิดอยู่ เปิดก่อนจึงรับ Peer-to-Peer ได้")),
            None => Some(("receiverunknown", "macOS ยังไม่บอกสถานะ AirPlay Receiver ให้ปิดแล้วเปิดใหม่หนึ่งครั้ง")),
            _ if !awdl().await.0 => Some(("noawdl", "ไม่พบ AWDL ที่ทำงานอยู่ ตรวจว่าเปิด WiFi ของ Mac ไว้")),
            _ => None,
        } };
    Can { version, pin, not, runs: !help.is_empty() }
}

/// For the dialog and the diagnostics: what works, what does not, and why.
pub async fn status(path: &str) -> Value {
    let line = |name: &str, ok: bool, text: String| json!({ "name": name, "ok": ok, "text": text });
    let bin = match airplay::find(path) {
        Ok(b) => b,
        Err(e) => return json!({ "here": false, "pin": false, "p2p": false, "code": e.code, "why": e.msg, "rows": [line("UxPlay", false, e.msg.clone())] }),
    };
    let c = can(&bin).await;
    let mut rows = vec![if c.runs { line("UxPlay", true, format!("รุ่น {} ที่ {}", if c.version.is_empty() { "?" } else { &c.version }, bin.display())) } else { line("UxPlay", false, BROKEN.1.into()) }];
    if cfg!(target_os = "macos") {
        let (r, (up, _), b) = tokio::join!(receiver_on(), awdl(), seen(None));
        rows.push(line("Bonjour", b, if b { "ใช้ได้".into() } else { "ค้นหาไม่ได้ อาจถูกไฟร์วอลล์หรือโปรไฟล์ของบริษัทบล็อก".into() }));
        rows.push(line("AirPlay Receiver ของ macOS", r == Some(true), match r { Some(true) => "เปิดอยู่", Some(false) => "ปิดอยู่ ใช้ AirPlay ผ่านเครือข่ายได้ แต่ Peer-to-Peer ไม่ได้", None => "macOS ไม่บอกสถานะ ให้ปิดแล้วเปิดใหม่หนึ่งครั้ง" }.into()));
        rows.push(line("AWDL", up, if up { "awdl0 ทำงานอยู่".into() } else { "ไม่ทำงาน ตรวจว่าเปิด WiFi ของ Mac ไว้".into() }));
    }
    json!({ "here": c.runs, "version": c.version, "pin": c.pin, "p2p": c.not.is_none(), "code": if c.runs { c.not.map(|n| n.0) } else { Some(BROKEN.0) }, "why": if c.runs { c.not.map(|n| n.1) } else { Some(BROKEN.1) }, "rows": rows })
}

/// Whether Bonjour works at all, or shows a receiver of this name: asked of the system, as a phone would.
async fn seen(name: Option<&str>) -> bool {
    let Ok(mut c) = Command::new("/usr/bin/dns-sd").args(["-B", "_airplay._tcp", "local"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn() else { return false };
    let Some(o) = c.stdout.take() else { return false };
    timeout(Duration::from_secs(4), async {
        let mut l = BufReader::new(o).lines();
        while let Ok(Some(s)) = l.next_line().await {
            if name.map_or(s.contains("STARTING"), |n| s.contains(" Add ") && s.trim_end().ends_with(&format!(" {n}"))) { return true }
        }
        false
    }).await.unwrap_or(false)
}

// ---- the phones that were let in with a PIN ----

fn files(dir: &Path) -> (PathBuf, PathBuf) { (dir.join("airplay.key"), dir.join("airplay-phones.txt")) }

/// UxPlay's list has a line for each: its public key (44 letters), when, its id, and its name. The key stays in the file.
fn known(list: &str) -> Vec<(&str, &str, &str)> {
    list.lines().filter_map(|l| { let mut p = l.splitn(4, ','); p.next()?; Some((p.next()?, p.next()?, p.next()?)) }).collect()
}
pub fn trusted(dir: &Path) -> Value {
    let t = std::fs::read_to_string(files(dir).1).unwrap_or_default();
    let mut v: Vec<Value> = vec![];
    for (at, id, name) in known(&t).into_iter().rev() {
        if !v.iter().any(|x| x["id"] == id) { v.push(json!({ "id": id, "name": name, "at": at })) }
    }
    v.into()
}
/// Without an id: all of them. The receiver reads the list at its start only, so it has to start again.
pub fn forget(dir: &Path, id: &str) -> Result<()> {
    let f = files(dir).1;
    let t = std::fs::read_to_string(&f).unwrap_or_default();
    let keep: String = t.lines().filter(|l| !id.is_empty() && l.splitn(4, ',').nth(2) != Some(id)).map(|l| format!("{l}\n")).collect();
    if f.exists() { std::fs::write(f, keep)? } // the same file, with the rights it has
    Ok(())
}

// ---- what UxPlay says ----

#[derive(Debug, PartialEq)]
enum Say<'a> {
    Up,
    Pin(&'a str),
    /// a phone asks to come in: its name, model and id
    Who(&'a str, &'a str, &'a str),
    In(&'a str),
    Out(&'a str),
    Registered,
    Refused,
    Cut,
    Bonjour(&'a str),
}
fn read(l: &str) -> Option<Say<'_>> {
    let l = l.trim();
    if l.contains("Initialized server socket") { return Some(Say::Up) }
    if let Some((_, r)) = l.split_once("CLIENT MUST NOW ENTER PIN = \"") { return r.split('"').next().filter(|p| !p.is_empty()).map(Say::Pin) }
    if let Some((_, r)) = l.split_once("connection request from ") {
        let (who, id) = r.rsplit_once(" with deviceID = ")?;
        let (name, model) = who.strip_suffix(')')?.rsplit_once(" (")?;
        return Some(Say::Who(name, model, id));
    }
    if let Some((_, r)) = l.split_once("client on socket ") && l.contains("Accepted ") { return r.split(',').next().map(Say::In) }
    if let Some((_, r)) = l.split_once("onnection closed on socket ") { return Some(Say::Out(r.trim())) }
    if l.contains("registered new client:") { return Some(Say::Registered) }
    if l.contains("client authentication failed") || l.contains("pairing registration not found") { return Some(Say::Refused) }
    if l.contains("lost connection with client") { return Some(Say::Cut) }
    if l.contains("dnssd_register") && l.contains("error code") { return l.split_whitespace().rev().find(|w| w.trim_start_matches('-').parse::<i32>().is_ok()).map(Say::Bonjour) }
    None
}
/// What may go into the log: nothing that has the PIN (UxPlay also draws it in big letters), a key, or what a phone sent.
fn loggable(l: &str) -> bool {
    !matches!(read(l), None | Some(Say::Pin(_) | Say::Registered | Say::Refused | Say::Who(..)))
}

/// Which way the phone's connections really come, from the system's own list of them: by the address they came in at.
/// `lsof` puts the number of the interface into a link-local address (fe80:e::1).
fn way(lsof: &str, p2p: &[IpAddr]) -> Option<&'static str> {
    let mut way = None;
    for l in lsof.lines() {
        let Some(at) = l.split_whitespace().find(|w| w.contains("->")).and_then(|w| w.split("->").next()).and_then(|a| a.rsplit_once(':')) else { continue };
        let a = at.0.trim_matches(['[', ']']);
        let a = match a.strip_prefix("fe80:").and_then(|r| r.split_once("::")) { Some((n, rest)) if !n.is_empty() => format!("fe80::{rest}"), _ => a.to_string() };
        let Ok(ip) = a.parse::<IpAddr>() else { continue };
        if p2p.contains(&ip) { return Some("p2p") }
        if !ip.is_loopback() { way = Some("lan") }
    }
    way
}
async fn transport(pid: u32) -> Option<&'static str> {
    if let Ok(v) = std::env::var("KRAJOK_AIRPLAY_LSOF") { return way(&std::fs::read_to_string(v).ok()?, &awdl().await.1) } // the tests have no phone
    if cfg!(windows) { return None }
    let t = output(Command::new("lsof").args(["-nP", "-a", "-iTCP", "-sTCP:ESTABLISHED", "-p", &pid.to_string()]), 4000).await?;
    way(&t, &awdl().await.1)
}

// ---- the receiver ----

#[derive(Default)]
struct Now {
    state: &'static str,
    who: Option<Arc<Air>>,
    open: HashSet<String>,
    live: bool,
    up: bool,
    why: String,
    /// since when nobody uses it
    idle: Option<Instant>,
}
struct Post { hub: Arc<Hub>, now: Mutex<Now>, over: Notify }

impl Post {
    fn say(&self, state: &'static str, more: Value) {
        self.now.lock().unwrap().state = state;
        let mut d = json!({ "state": state });
        if let (Some(d), Value::Object(m)) = (d.as_object_mut(), more) { d.extend(m) }
        self.hub.event("receiver", d);
    }
    /// The phone stopped, or is gone: the receiver waits for the next.
    fn ended(&self, why: &str) {
        let was = { let mut n = self.now.lock().unwrap(); n.idle = Some(Instant::now()); n.open.clear(); n.who = None; std::mem::take(&mut n.live) };
        if was {
            self.hub.prefer_air(false);
            let mut s = self.hub.session.lock().unwrap();
            if matches!(*s, Some(Phone::Air(_))) { *s = None }
        }
        self.say("disconnected", json!({ "why": why, "was": was }));
    }
    fn heard(&self, l: &str) {
        if loggable(l) { self.hub.event("log", format!("uxplay: {}", l.trim())) }
        let Some(say) = read(l) else {
            if l.contains("rror") || l.contains("invalid") || l.contains("cannot") { self.now.lock().unwrap().why = l.trim().chars().take(200).collect() }
            return;
        };
        match say {
            Say::Up => { let mut n = self.now.lock().unwrap(); n.up = true; n.idle = Some(Instant::now()); drop(n); self.say("ready", json!({})) }
            Say::Pin(p) => self.say("pin", json!({ "pin": p })),
            Say::Who(name, model, id) => {
                self.now.lock().unwrap().who = Some(Arc::new(Air { id: id.into(), name: name.into(), model: model.into() }));
                if !self.now.lock().unwrap().live { self.say("connecting", json!({ "name": name, "model": model })) }
            }
            Say::In(s) => { let mut n = self.now.lock().unwrap(); n.open.insert(s.into()); n.idle = None }
            Say::Out(s) => {
                let mut n = self.now.lock().unwrap();
                if !n.open.remove(s) || !n.open.is_empty() { return }
                let mid = n.live || matches!(n.state, "pin" | "connecting"); n.idle = Some(Instant::now()); drop(n);
                if mid { self.ended("") }
            }
            Say::Registered => self.say("trusted", json!({})),
            Say::Refused => self.say("refused", json!({})),
            Say::Cut => self.ended("ขาดการติดต่อกับ iPhone"),
            Say::Bonjour(c) => { let why = if c == "-65570" { "macOS ไม่ให้ Kajok ใช้เครือข่ายภายใน เปิดได้ที่ การตั้งค่าระบบ → ความเป็นส่วนตัวและความปลอดภัย → เครือข่ายภายใน".into() } else { format!("Bonjour ประกาศชื่อไม่ได้ (รหัส {c})") }; self.now.lock().unwrap().why = why }
        }
    }
}

/// Starts it, and keeps it up: when it ends by itself it is tried again, each time after a longer wait.
pub async fn start(hub: Arc<Hub>, w: Want) -> Result<(AirPlay, Value)> {
    let bin = airplay::find(&w.path)?;
    let c = can(&bin).await;
    if !c.runs { return Err(problem(BROKEN.0, BROKEN.1)) }
    let p2p = match w.mode.as_str() {
        "p2p" => match c.not { Some((code, why)) => return Err(problem(code, why)), None => true },
        "auto" => c.not.is_none(),
        _ => false,
    };
    let pin = p2p || w.pin;
    // without a terminal (Windows) UxPlay cannot tell the PIN that it makes: it gets one, new at each start
    let code = (pin && !cfg!(unix)).then(|| format!("{:04}", uuid::Uuid::new_v4().as_u128() % 10000));
    if pin && !c.pin { return Err(problem("oldux", "UxPlay ที่ติดตั้งไว้ไม่มีรหัส PIN ต้องใช้รุ่น 1.74 ขึ้นไป")) }
    let udp = UdpSocket::bind("127.0.0.1:0").await?;
    let port = udp.local_addr()?.port();
    let mut args: Vec<std::ffi::OsString> = airplay::args(&w.name, port, w.mute).into_iter().map(Into::into).collect();
    if pin {
        // -reg always: without its list UxPlay lets in a phone that only says it was here before
        std::fs::create_dir_all(&w.dir)?;
        #[cfg(unix)]
        std::fs::set_permissions(&w.dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?; // the key is for this user alone
        let (key, list) = files(&w.dir);
        // each window is a receiver of its own; its id has to stay the same, or phones would not know it again
        args.extend(["-m".into(), own_id(&w.dir, w.n)?.into()]);
        args.extend([if p2p { "-p2p".into() } else { format!("-pin{}", code.as_deref().unwrap_or_default()) }.into(), "-key".into(), key.into(), "-reg".into(), list.into()]);
    } else if w.n > 1 { args.push("-m".into()) }

    let post = Arc::new(Post { hub: hub.clone(), now: Mutex::default(), over: Notify::new() });
    let kick = Arc::new(Notify::new());
    let (p, k, name) = (post.clone(), kick.clone(), w.name.clone());
    post.say("starting", json!({}));
    let run = tokio::spawn(async move {
        let mut tries = 0u32;
        loop {
            { let mut n = p.now.lock().unwrap(); n.up = false; n.why.clear(); n.open.clear(); }
            let t0 = Instant::now();
            let mut cmd = Command::new(&bin);
            cmd.args(&args).stdin(Stdio::null()).stdout(terminal(&p).unwrap_or_else(|_| Stdio::null())).stderr(Stdio::piped()).kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(0x0800_0000);
            let e = match cmd.spawn() { Ok(mut c) => { drop(cmd); watch(&p, &mut c, &k, &name, code.as_deref()).await } Err(e) => End::Died(e.to_string()) };
            if p.now.lock().unwrap().live { p.ended("ตัวรับ AirPlay หยุดทำงาน") }
            let end = match e {
                End::Again => { tries = 0; continue }
                End::Idle => { p.say("stopped", json!({ "why": "หยุดรอแล้ว ไม่มีใครต่อมา 10 นาที" })); return }
                End::Died(e) => { let n = p.now.lock().unwrap(); if n.why.is_empty() { e } else { n.why.clone() } }
            };
            if t0.elapsed() > Duration::from_secs(60) { tries = 0 }
            tries += 1;
            if tries > 5 || (!p.now.lock().unwrap().up && tries > 2) { p.say("stopped", json!({ "error": true, "why": format!("UxPlay หยุดทำงาน {end}") })); return }
            let wait = 1 << (tries - 1);
            p.say("retry", json!({ "in": wait, "why": end }));
            sleep(Duration::from_secs(wait)).await;
        }
    });
    let (tx, mut rx) = mpsc::unbounded_channel();
    let take = tokio::spawn(async move {
        let mut b = vec![0; 65536];
        while let Ok(n) = udp.recv(&mut b).await {
            if let Some(p) = rtp::parse(&b[..n]) && tx.send(p).is_err() { return }
        }
    });
    let p = post.clone();
    let pump = tokio::spawn(async move {
        let mut d = rtp::Depacketizer::default();
        d.keep_going = true;
        let mut from = None;
        while let Some(x) = rx.recv().await {
            if from != Some(x.ssrc) { from = Some(x.ssrc); d = rtp::Depacketizer::default(); d.keep_going = true } // another phone, or the same again, however soon
            for f in d.push(x) {
                if !p.now.lock().unwrap().live {
                    if !f.key { continue } // the rest of a picture that has ended
                    let who = { let mut n = p.now.lock().unwrap(); n.live = true; n.idle = None; n.who.clone() }.unwrap_or_else(|| Arc::new(Air { id: "".into(), name: "iPhone".into(), model: "".into() }));
                    let phone = Phone::Air(who);
                    let d = phone.describe();
                    *hub.session.lock().unwrap() = Some(phone);
                    hub.prefer_air(true);
                    p.say("mirroring", json!({ "phone": d }));
                    p.over.notify_one();
                }
                hub.push_all(f).await;
            }
        }
    });
    let v = json!({ "p2p": p2p, "pin": pin, "name": w.name, "why": if w.mode == "auto" { c.not.map(|n| n.1) } else { None } });
    Ok((AirPlay { tasks: vec![run, take, pump], kick: Some(kick) }, v))
}

enum End { Died(String), Idle, Again }

/// UxPlay keeps what it says to itself for long when it writes into a pipe: it speaks line by line to a terminal only.
/// What it says comes in on a thread, that ends with the child.
#[cfg(unix)]
fn terminal(p: &Arc<Post>) -> std::io::Result<Stdio> {
    use std::{io::BufRead, os::fd::FromRawFd};
    let (mut a, mut b) = (0, 0);
    // SAFETY: plain out-pointers, and each descriptor is owned by one File from here on
    let (mine, its) = unsafe {
        if libc::openpty(&mut a, &mut b, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) != 0 { return Err(std::io::Error::last_os_error()) }
        libc::fcntl(a, libc::F_SETFD, libc::FD_CLOEXEC);
        libc::fcntl(b, libc::F_SETFD, libc::FD_CLOEXEC);
        (std::fs::File::from_raw_fd(a), std::fs::File::from_raw_fd(b))
    };
    let p = p.clone();
    std::thread::spawn(move || {
        for l in std::io::BufReader::new(mine).split(b'\n') { let Ok(l) = l else { return }; p.heard(&String::from_utf8_lossy(&l)) }
    });
    Ok(its.into())
}
#[cfg(not(unix))]
fn terminal(_: &Arc<Post>) -> std::io::Result<Stdio> { Ok(Stdio::null()) }

/// This receiver's own id, made once: macOS tells programs the same made-up address on every Mac.
fn own_id(dir: &Path, n: u8) -> Result<String> {
    let f = dir.join("airplay.id");
    let mut t = std::fs::read_to_string(&f).unwrap_or_default();
    if t.len() != 8 || !t.bytes().all(|b| b.is_ascii_hexdigit()) { t = uuid::Uuid::new_v4().simple().to_string()[..8].into(); std::fs::write(f, &t)? }
    Ok(format!("02:{}:{}:{}:{}:{n:02x}", &t[..2], &t[2..4], &t[4..6], &t[6..]))
}

/// One run of UxPlay: from its start until it ends, is not used for long, or has to start again.
async fn watch(p: &Arc<Post>, c: &mut Child, kick: &Notify, name: &str, code: Option<&str>) -> End {
    if let Some(e) = c.stderr.take() {
        let p = p.clone();
        tokio::spawn(async move { let mut l = BufReader::new(e).lines(); while let Ok(Some(s)) = l.next_line().await { p.heard(&s) } });
    }
    let pid = c.id().unwrap_or(0);
    let idle: u64 = std::env::var("KRAJOK_AIRPLAY_IDLE").ok().and_then(|v| v.parse().ok()).unwrap_or(600);
    let (mut told, mut looked, mut n) = (None, false, 0u32);
    loop {
        tokio::select! {
            e = c.wait() => { sleep(Duration::from_millis(100)).await; return End::Died(e.map(|s| format!("({s})")).unwrap_or_default()) } // its last words come first
            _ = kick.notified() => { let _ = c.kill().await; return End::Again }
            _ = p.over.notified() => { told = None; n = 0 }
            _ = sleep(Duration::from_secs(1)) => n += 1,
        }
        let (live, up, since, state) = { let n = p.now.lock().unwrap(); (n.live, n.up, n.idle, n.state) };
        if live && (told.is_none() || n.is_multiple_of(10)) { // it may move from one to the other
            let w = transport(pid).await;
            if w.is_some() && w != told { told = w; p.hub.event("receiver", json!({ "transport": w })) }
        }
        if !cfg!(unix) && n == 2 && !up && !live { p.now.lock().unwrap().up = true; p.say("waiting", json!({ "bonjour": true, "pin": code })) }
        if up && !looked && state == "ready" {
            looked = true;
            let ok = !cfg!(target_os = "macos") || seen(Some(name)).await;
            if p.now.lock().unwrap().state == "ready" { p.say("waiting", json!({ "bonjour": ok })) }
        }
        if since.is_some_and(|t| t.elapsed() > Duration::from_secs(idle)) { let _ = c.kill().await; return End::Idle }
    }
}

/// So that a phone that was forgotten is asked again: the list is read at the start.
pub fn again(a: Option<&AirPlay>) {
    if let Some(k) = a.and_then(|a| a.kick.as_ref()) { k.notify_one() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_uxplay_says() {
        assert_eq!(read("*** CLIENT MUST NOW ENTER PIN = \"0427\" AS AIRPLAY PASSWORD"), Some(Say::Pin("0427")));
        assert_eq!(read("connection request from Ann's iPhone (2) (iPhone15,2) with deviceID = AA:BB:CC:DD:EE:FF"), Some(Say::Who("Ann's iPhone (2)", "iPhone15,2", "AA:BB:CC:DD:EE:FF")));
        assert_eq!(read("Accepted IPv6 client on socket 12, port 5000"), Some(Say::In("12")));
        assert_eq!(read("Connection closed on socket 12"), Some(Say::Out("12")));
        assert_eq!(read("dnssd_register_raop failed with error code -65570"), Some(Say::Bonjour("-65570")));
        assert_eq!(read("Initialized server socket(s)"), Some(Say::Up));
        assert_eq!(read("anything else"), None);
    }

    #[test]
    fn no_secret_is_logged() {
        for l in ["*** CLIENT MUST NOW ENTER PIN = \"0427\" AS AIRPLAY PASSWORD", " ██  0427", "registered new client: x DeviceID = y PK = ", "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA=",
            "returning client's pairing registration not found: PK=q83v", "connection request from Ann (iPhone15,2) with deviceID = AA"] { assert!(!loggable(l), "{l}") }
        assert!(loggable("Initialized server socket(s)"));
    }

    #[test]
    fn the_way_is_what_the_system_shows() {
        let p2p = addresses("awdl0: flags=8863<UP,BROADCAST> mtu 1500\n\tether 1e:a0:b1:86:a0:38\n\tinet6 fe80::1ca0:b1ff:fe86:a038%awdl0 prefixlen 64 scopeid 0x10\n");
        assert_eq!(p2p.len(), 1);
        let l = |a: &str| format!("COMMAND PID\nuxplay 1 me 17u IPv6 0xb 0t0 TCP {a}:7000->[fe80:10::86:d721:bfe5:3182]:51582 (ESTABLISHED)\n");
        assert_eq!(way(&l("[fe80:10::1ca0:b1ff:fe86:a038]"), &p2p), Some("p2p"));
        assert_eq!(way(&l("[fe80::1ca0:b1ff:fe86:a038]"), &p2p), Some("p2p"));
        assert_eq!(way(&l("[fe80:e::c1a:99b7:f93:a093]"), &p2p), Some("lan")); // link-local, on Wi-Fi
        assert_eq!(way(&l("192.168.1.5"), &p2p), Some("lan"));
        assert_eq!(way(&l("127.0.0.1"), &p2p), None);
        assert_eq!(way("", &p2p), None); // not known is not shown
    }

    #[test]
    fn phones_that_are_known() {
        let d = std::env::temp_dir().join(format!("kajok-air-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(trusted(&d), json!([]));
        let k = "A".repeat(44);
        std::fs::write(files(&d).1, format!("{k},2026-12-01 10:00:00,AA:1,Ann, at home\n{k},2026-12-02 10:00:00,BB:2,iPad\n{k},2026-12-03 10:00:00,AA:1,Ann, at home\n")).unwrap();
        let t = trusted(&d);
        assert_eq!(t[0], json!({ "id": "AA:1", "name": "Ann, at home", "at": "2026-12-03 10:00:00" }));
        assert_eq!(t.as_array().unwrap().len(), 2);
        assert!(!t.to_string().contains("AAAA"));
        forget(&d, "AA:1").unwrap();
        assert_eq!(trusted(&d).as_array().unwrap().len(), 1);
        forget(&d, "").unwrap();
        assert_eq!(trusted(&d), json!([]));
        std::fs::remove_dir_all(d).unwrap();
    }
}
