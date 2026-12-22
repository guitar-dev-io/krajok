//! An Android phone over the USB cable alone, with no adb and no USB debugging: Android Open Accessory.
//! Kajok Companion (android-companion/) sends the picture and the sound over the bulk endpoints (proto.rs), and input
//! goes in as the HID devices of AOA 2.0 (hid.rs). The reports of those, the led pointer and the game controllers are
//! the ones the adb connection uses; only the way to the phone is another.
//!
//! EXPERIMENTAL: tested against a program that plays the phone, not yet against a real one.

mod hid;
mod proto;
#[cfg_attr(feature = "fake-aoa", allow(dead_code, unused_imports))] // the parts for the real cable
mod usb;

use crate::{adb, android::{Flow, Steer, Want, Wire, pad}, bt::hid::{Curve, TESTS}, hub::{Hub, Result, err, problem, unsupported},
    pointer::{Cmd, Pad}, rtp::{self, Frame}, session::Contact, uhid::{self, Kind, Pointer, Uhid, View, Want as InputWant}};
use proto::{Message, Reader};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::{Arc, Mutex, Weak}, time::{Duration, Instant}};
use tokio::{sync::{mpsc, oneshot, watch}, task::JoinHandle, time::{sleep, timeout}};

/// Marks a phone on this way among the ids that the window uses.
pub const PREFIX: &str = "aoa:";

/// The phones on the cable. Nothing is asked of them: listing does not change what a phone does.
pub async fn list() -> Vec<Value> {
    usb::list().await.into_iter().map(|f| json!({ "udid": format!("{PREFIX}{}", f.id), "os": "android", "conn": "AOA", "name": f.name, "maker": f.maker,
        "serial": f.serial, "version": "", "paired": true, "mode": "aoa", "accessory": f.accessory })).collect()
}

/// What the companion says of itself.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct About {
    name: String,
    maker: String,
    model: String,
    android: String,
    sdk: u32,
    screen: (u32, u32),
    /// it can send the sound of the phone
    audio: bool,
}

/// What can change while it runs.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
struct State {
    /// "waiting" for the user to allow the screen, "running", or "stopped"
    capture: String,
    /// the user allowed control from the computer, on the phone
    control: bool,
    audio: bool,
    hevc: bool,
    /// Android lists a touch screen that is not built in: the one that was made over the cable
    touch: bool,
    message: String,
}

#[derive(Default)]
struct Input {
    want: InputWant,
    uhid: Uhid,
    steer: Option<Steer>,
    /// whether Android took the touch screen for one; None until the phone says
    screen: Option<bool>,
    view: Option<View>,
    control: bool,
    /// counts the touch screens that were made, so that an old deadline does not judge a new one
    made: u32,
}

impl Input {
    /// What a click in the window becomes now.
    fn pointer(&self) -> &'static str {
        match self.uhid.kind() {
            None => "none",
            Some(Kind::Touch) if self.screen == Some(true) => "touch",
            Some(Kind::Touch) => "check",
            Some(Kind::Mouse) if self.steer.is_some() => "steps",
            Some(Kind::Mouse) => "capture",
        }
    }
}

pub struct Companion {
    id: String,
    hub: Arc<Hub>,
    want: Want,
    /// AOA 2.0 or later
    hid_here: bool,
    about: Mutex<About>,
    state: Mutex<State>,
    mode: Mutex<Input>,
    write: mpsc::Sender<Vec<u8>>,
    /// scrcpy's UHID messages, which become control requests
    hid: mpsc::UnboundedSender<Vec<u8>>,
    pads: Mutex<HashSet<u8>>,
    asked: Mutex<Option<Instant>>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

impl Drop for Companion {
    fn drop(&mut self) { self.tasks.lock().unwrap().iter().for_each(|t| t.abort()) }
}

/// Where a connection stands while it is being made.
#[derive(Clone, PartialEq)]
enum Step { Hello, Waiting, Running, Failed(String) }

/// Switching takes the phone away from other programs: not while one of them works with it, unless the user says so.
async fn free(id: &str, serial: &str) -> Result<()> {
    if let Ok(l) = adb::ask("host:devices-l").await && !serial.is_empty() && adb::devices(&l).iter().any(|(s, _)| s == serial) {
        return Err(problem("aoaadb", "adb กำลังใช้มือถือเครื่องนี้อยู่ (USB Debugging)"));
    }
    if usb::in_use(id).await? { return Err(problem("aoabusy", "โปรแกรมอื่นกำลังใช้มือถือผ่าน USB อยู่")) }
    Ok(())
}

impl Companion {
    pub async fn open(hub: &Arc<Hub>, id: &str, want: Want, input: InputWant, force: bool) -> Result<Arc<Self>> {
        hub.stage("กำลังตรวจอุปกรณ์ USB");
        let found = usb::list().await.into_iter().find(|f| f.id == id).ok_or_else(|| problem("aoagone", "ไม่พบมือถือบนสาย USB"))?;
        if !found.accessory {
            if !force { free(id, &found.serial).await? }
            hub.stage("กำลังให้มือถือเข้าโหมด Accessory");
            usb::switch(id).await?;
        }
        let mut link = usb::open_link(id).await?;
        // a run that ended badly may have left its devices on the phone, with a key held
        for n in hid::IDS { let _ = link.control.send(hid::unregister(n)); }

        let (hid_tx, mut hid_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let control = link.control.clone();
        // not among the tasks that are ended: it has to deliver what lets go of everything
        tokio::spawn(async move {
            while let Some(m) = hid_rx.recv().await {
                for c in hid::translate(&m) { let _ = control.send(c); }
            }
        });
        let (step, mut at) = watch::channel(Step::Hello);
        let me = Arc::new(Self {
            id: id.into(), hub: hub.clone(), want, hid_here: link.protocol >= 2, about: Mutex::default(), state: Mutex::default(),
            mode: Mutex::new(Input { want: input, ..Input::default() }), write: link.write.clone(), hid: hid_tx, pads: Mutex::default(), asked: Mutex::default(), tasks: Mutex::default(),
        });
        let read = std::mem::replace(&mut link.read, mpsc::channel(1).1);
        let weak = Arc::downgrade(&me);
        let receive = tokio::spawn(receive(weak, hub.clone(), read, step, want.audio, link));
        me.tasks.lock().unwrap().push(receive);

        hub.stage("เปิด Kajok Companion บนมือถือ แล้วแตะอนุญาต");
        let hello = Message::new(proto::HOST_HELLO, json!({ "version": proto::VERSION, "stream": want }).to_string()).bytes();
        let waited = timeout(Duration::from_secs(90), async {
            while *at.borrow() == Step::Hello {
                let _ = me.write.try_send(hello.clone());
                let _ = timeout(Duration::from_secs(1), at.changed()).await;
                if at.has_changed().is_err() { break }
            }
        }).await;
        if waited.is_err() { return Err(problem("aoacompanion", "Kajok Companion ไม่ตอบ")) }
        if *at.borrow() == Step::Waiting {
            hub.stage("แตะ “เริ่มแชร์หน้าจอ” บนมือถือ");
            let waited = timeout(Duration::from_secs(120), at.wait_for(|s| *s != Step::Waiting)).await;
            if waited.is_err() { return Err(problem("aoacompanion", "ยังไม่ได้อนุญาตให้จับภาพหน้าจอบนมือถือ")) }
        }
        let now = at.borrow().clone();
        match now {
            Step::Running => {}
            Step::Failed(why) => return Err(problem("aoacompanion", why)),
            _ => return Err(problem("aoagone", "สาย USB หลุด")),
        }
        Ok(me)
    }

    fn send(&self, m: Message) -> Result<()> {
        use mpsc::error::TrySendError::{Closed, Full};
        match self.write.try_send(m.bytes()) {
            Ok(()) => Ok(()),
            Err(Full(_)) => Err(err("มือถือรับข้อมูลไม่ทัน")),
            Err(Closed(_)) => Err(err("ช่องทาง USB ปิดไปแล้ว")),
        }
    }
    fn send_hid(&self, all: Vec<Vec<u8>>) -> Result<()> {
        all.into_iter().try_for_each(|b| self.hid.send(b).map_err(|_| err("ช่องทาง USB ปิดไปแล้ว")))
    }

    // ---- input ----

    /// Makes the HID devices that fit what was asked, what the user allowed on the phone and what the phone took.
    fn apply(self: &Arc<Self>) {
        let mut m = self.mode.lock().unwrap();
        let allowed = self.hid_here && m.control;
        let direct = m.want.pointer == Pointer::Direct;
        let pointer = allowed.then(|| if direct && m.screen != Some(false) { Kind::Touch } else { Kind::Mouse });
        let led = direct && pointer == Some(Kind::Mouse);
        if !led && m.steer.take().is_some() { let _ = self.hid.send(uhid::moved(&[0; 4])); }
        let was = m.uhid.kind();
        let _ = self.send_hid(m.uhid.set(pointer, allowed));
        if led && m.steer.is_none() {
            let (tx, rx) = mpsc::unbounded_channel();
            m.steer = Some(Steer { tx, task: tokio::spawn(Pad::new(Wire(self.hid.clone())).run(rx)) });
        }
        if pointer == Some(Kind::Touch) && was != pointer {
            m.screen = None;
            m.made += 1;
            let (me, made) = (Arc::downgrade(self), m.made);
            tokio::spawn(async move {
                sleep(Duration::from_secs(5)).await;
                let Some(me) = me.upgrade() else { return };
                {
                    let mut m = me.mode.lock().unwrap();
                    if m.made != made || !m.uhid.has_touch() || m.screen == Some(true) { return }
                    m.screen = Some(false);
                }
                me.apply();
                me.tell();
            });
        }
    }

    fn describe_input(&self) -> Value {
        let m = self.mode.lock().unwrap();
        let name = |on| if on { "uhid" } else { "none" };
        json!({ "mouse": name(m.uhid.kind().is_some()), "keyboard": name(m.uhid.has_keyboard()), "pointer": m.pointer(), "screen": m.screen,
            "denied": false, "blocked": false, "ready": null, "buttons": null, "allowed": m.control, "hid": self.hid_here })
    }

    fn caps(&self) -> Value {
        let control = self.hid_here && self.mode.lock().unwrap().control;
        json!({ "stream": true, "quality": true, "audio": self.about.lock().unwrap().audio, "touch": false, "multi": false,
            "keys": control, "buttons": control, "back": control, "clipboard": control, "pad": control, "launch": false, "clip": false })
    }

    /// Tells the window how input stands now.
    fn tell(&self) {
        let mut v = self.describe_input();
        v["caps"] = self.caps();
        self.hub.event("input", v);
    }

    /// The phone said how things are.
    fn told(self: &Arc<Self>, s: State) {
        // no input before the picture runs, also where the user allowed it already
        let control = s.control && s.capture == "running";
        let changed = {
            let mut old = self.state.lock().unwrap();
            let changed = (old.control && old.capture == "running") != control || old.touch != s.touch;
            *old = s.clone();
            changed
        };
        if !changed { return }
        {
            let mut m = self.mode.lock().unwrap();
            if m.control != control { m.screen = None }
            m.control = control;
            // a phone that was slow to list its touch screen still gets it
            if s.touch && m.uhid.has_touch() { m.screen = Some(true) }
        }
        self.apply();
        self.tell();
    }

    pub fn set_input(self: &Arc<Self>, want: InputWant) -> Value {
        {
            let mut m = self.mode.lock().unwrap();
            if m.want != want && m.screen == Some(false) { m.screen = None } // chosen anew: ask again
            m.want = want;
        }
        self.apply();
        let mut v = self.describe_input();
        v["caps"] = self.caps();
        v
    }

    fn turned(&self, rotation: u8, (w, h): (u16, u16)) {
        let mut m = self.mode.lock().unwrap();
        let v = View::whole(rotation, w > h);
        if m.view.is_some_and(|old| old != v) { let _ = self.send_hid(m.uhid.release()); }
        m.view = Some(v);
    }

    pub fn touch(&self, all: Vec<Contact>) -> Result<()> {
        let mut m = self.mode.lock().unwrap();
        match m.pointer() {
            "touch" => {
                let view = m.view;
                self.send_hid(m.uhid.touch(&all, view.as_ref()))
            }
            "steps" => {
                if let Some(s) = &m.steer {
                    for c in all.iter().filter(|c| c.id == 0 && c.x.is_finite() && c.y.is_finite()) { let _ = s.tx.send(Cmd::Touch(c.x, c.y, c.down, Instant::now())); }
                }
                Ok(())
            }
            "none" => Err(problem("aoaview", "ยังไม่ได้อนุญาตการควบคุมบนมือถือ")),
            _ => Err(problem("uhid", "ตอนนี้แตะตามตำแหน่งไม่ได้")),
        }
    }

    pub fn mouse(&self, held: u8, by: [f64; 4]) -> Result<()> {
        let mut m = self.mode.lock().unwrap();
        if m.steer.is_some() { return Ok(()) }
        self.send_hid(m.uhid.mouse(held, by))
    }

    pub fn key(&self, usage: u64, down: bool) -> Result<()> {
        self.send_hid(self.mode.lock().unwrap().uhid.key(usage, down))
    }

    pub async fn button(&self, name: &str) -> Result<()> {
        if !["home", "back", "switcher", "lock", "volumeUp", "volumeDown"].contains(&name) { return Err(err(format!("unknown button {name}"))) }
        if !self.mode.lock().unwrap().uhid.any() { return Err(unsupported("ปุ่มของเครื่อง")) }
        // Android 14 and later open the recent apps with Meta+Tab; older ones need the key itself
        let modern = self.about.lock().unwrap().sdk >= 34;
        if name == "switcher" && modern && let Some(c) = uhid::chord(name) {
            let all = self.mode.lock().unwrap().uhid.chord(c);
            return self.send_hid(all);
        }
        self.press(name).await
    }
    async fn press(&self, name: &str) -> Result<()> {
        let all = self.mode.lock().unwrap().uhid.press(name, true);
        self.send_hid(all)?;
        sleep(Duration::from_millis(40)).await;
        let all = self.mode.lock().unwrap().uhid.press(name, false);
        self.send_hid(all)
    }

    /// Any language: the companion puts it into the clipboard, and the keyboard pastes it. Returns whether it was pasted.
    pub async fn text(&self, t: &str) -> Result<bool> {
        let mut end = t.len().min(200_000);
        while !t.is_char_boundary(end) { end -= 1 }
        self.send(Message::new(proto::CLIPBOARD, &t.as_bytes()[..end]))?;
        if !self.mode.lock().unwrap().uhid.has_keyboard() { return Ok(false) }
        sleep(Duration::from_millis(150)).await; // the clipboard is set before the keys arrive
        let all = self.mode.lock().unwrap().uhid.chord(uhid::chord("paste").unwrap());
        self.send_hid(all)?;
        Ok(true)
    }

    pub fn pad(&self, n: u8, on: bool, buttons: u32, axes: &[f64]) -> Result<()> {
        if n > 7 { return Err(err("bad pad")) }
        if !(self.hid_here && self.mode.lock().unwrap().control) { return Err(unsupported("จอยเกม")) }
        let id = 3 + n as u16;
        let mut pads = self.pads.lock().unwrap();
        if !on {
            return if pads.remove(&n) { self.send_hid(vec![[&[14], &id.to_be_bytes()[..]].concat()]) } else { Ok(()) };
        }
        if pads.insert(n) { self.send_hid(vec![pad::create(id.to_be_bytes())])? }
        self.send_hid(vec![pad::input(id.to_be_bytes(), buttons, axes)])
    }

    pub fn release(&self) {
        let mut m = self.mode.lock().unwrap();
        let _ = self.send_hid(m.uhid.release());
        if let Some(s) = &m.steer { let _ = s.tx.send(Cmd::Release); }
    }

    fn steer(&self, c: Cmd) -> Result<()> {
        let m = self.mode.lock().unwrap();
        let s = m.steer.as_ref().ok_or_else(|| unsupported("ปรับเทียบจุดชี้"))?;
        s.tx.send(c).map_err(|_| err("ช่องทาง USB ปิดไปแล้ว"))
    }
    pub fn hover(&self, x: f64, y: f64) -> Result<()> {
        if x.is_finite() && y.is_finite() { self.steer(Cmd::Hover(x, y)) } else { Ok(()) }
    }
    pub fn wheel(&self, x: f64, y: f64, n: i32) -> Result<()> {
        if x.is_finite() && y.is_finite() { self.steer(Cmd::Wheel(x, y, n.clamp(-20, 20))) } else { Ok(()) }
    }
    pub fn curve(&self, c: Option<Curve>) -> Result<()> {
        self.steer(Cmd::Mode(Some(c.filter(Curve::valid).ok_or_else(|| err("ค่าปรับเทียบใช้ไม่ได้"))?)))
    }
    pub async fn test(&self, i: usize) -> Result<()> {
        if i > TESTS.len() { return Err(err("bad test")) }
        let (tx, rx) = oneshot::channel();
        self.steer(Cmd::Test(i, tx))?;
        rx.await.map_err(|_| err("การทดสอบจุดชี้ถูกยกเลิก"))
    }

    // ---- the rest ----

    pub fn keyframe(&self) {
        let mut a = self.asked.lock().unwrap();
        if a.is_none_or(|t| t.elapsed() > Duration::from_millis(700)) {
            *a = Some(Instant::now());
            let _ = self.send(Message::new(proto::KEYFRAME, []));
        }
    }

    pub fn describe(&self) -> Value {
        let (a, s) = (self.about.lock().unwrap().clone(), self.state.lock().unwrap().clone());
        let stream = Want { hevc: s.hevc, audio: self.want.audio && s.audio, clip: self.want.clip, ..self.want };
        let name = if a.name.is_empty() { &a.model } else { &a.name };
        json!({ "mode": "aoa", "os": "android", "ios": a.android, "name": name, "maker": a.maker, "model": a.model, "udid": format!("{PREFIX}{}", self.id),
            "stream": stream, "screen": a.screen, "input": self.describe_input(), "caps": self.caps() })
    }

    pub async fn close(&self) {
        self.release();
        let pads: Vec<_> = self.pads.lock().unwrap().iter().copied().collect();
        for n in pads { let _ = self.pad(n, false, 0, &[]); }
        {
            let mut m = self.mode.lock().unwrap();
            m.steer = None;
            let all = m.uhid.set(None, false);
            let _ = self.send_hid(all);
        }
        let _ = self.send(Message::new(proto::STOP, []));
        sleep(Duration::from_millis(150)).await; // what is waiting goes out before the cable is let go
        self.tasks.lock().unwrap().iter().for_each(|t| t.abort());
    }
}

/// Reads what the phone sends, and notices when it sends nothing any more. Holds the link: ending this ends it.
async fn receive(me: Weak<Companion>, hub: Arc<Hub>, mut read: mpsc::Receiver<Vec<u8>>, step: watch::Sender<Step>, sound: bool, link: usb::Link) {
    let ping = Message::new(proto::PING, []).bytes();
    let (start, mut heard, mut said) = (Instant::now(), Instant::now(), Instant::now());
    let mut reader = Reader::default();
    let mut flow = Flow::default();
    let (mut config, mut codec) = (Vec::new(), rtp::H264);
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let why = loop {
        tokio::select! {
            piece = read.recv() => match piece {
                Some(b) => reader.add(&b),
                None => break "สาย USB หลุด".to_string(),
            },
            _ = tick.tick() => {
                // before the phone answered, silence is the user who has not opened the app yet
                if *step.borrow() != Step::Hello {
                    let _ = link.write.try_send(ping.clone());
                    if heard.elapsed() > Duration::from_secs(6) { break "Kajok Companion หยุดตอบ".to_string() }
                }
                if *step.borrow() == Step::Running && said.elapsed() >= Duration::from_secs(1) {
                    said = Instant::now();
                    hub.event("net", json!({ "fps": flow.frames, "kbps": flow.bytes / 125, "lag": if flow.frames > 0 { flow.lag.now } else { 0 } }));
                    (flow.frames, flow.bytes) = (0, 0);
                }
                continue;
            }
        }
        let bad = loop {
            let m = match reader.next() {
                Ok(Some(m)) => m,
                Ok(None) => break None,
                Err(proto::Bad::Version(v)) => break Some(format!("Kajok Companion คนละรุ่นกับโปรแกรมนี้ (โปรโตคอล {v}) อัปเดตทั้งคู่")),
                Err(proto::Bad::Header) => break Some("ข้อมูลจาก USB เสียหาย".to_string()),
            };
            heard = Instant::now();
            let Some(me) = me.upgrade() else { return };
            match m.kind {
                proto::HELLO => {
                    *me.about.lock().unwrap() = serde_json::from_slice(&m.data).unwrap_or_default();
                    step.send_if_modified(|s| if *s == Step::Hello { *s = Step::Waiting; true } else { false });
                }
                proto::STATE => {
                    let Ok(s) = serde_json::from_slice::<State>(&m.data) else { continue };
                    let (capture, message) = (s.capture.clone(), s.message.clone());
                    me.told(s);
                    match capture.as_str() {
                        "running" => { step.send_replace(Step::Running); }
                        "stopped" if *step.borrow() == Step::Running => { drop(me); break Some(message) }
                        "stopped" => { step.send_replace(Step::Failed(message)); }
                        _ => {}
                    }
                }
                proto::SIZE if m.data.len() >= 5 => {
                    let u = |i: usize| u16::from_be_bytes([m.data[i], m.data[i + 1]]);
                    me.turned(m.data[4], (u(0), u(2)));
                }
                proto::CONFIG => {
                    codec = if m.flags & proto::HEVC != 0 { rtp::HEVC } else { rtp::H264 };
                    config = m.data;
                }
                proto::VIDEO => {
                    let key = m.flags & proto::KEY != 0;
                    let ts = m.pts as u32;
                    (flow.frames, flow.bytes, flow.last) = (flow.frames + 1, flow.bytes + m.data.len(), Some(Instant::now()));
                    flow.lag.add(ts, start.elapsed().as_micros() as i64);
                    // decoding can start at any key frame, so each has its parameter sets
                    hub.frame(Frame { codec, key, ts, data: if key { [&config[..], &m.data].concat() } else { m.data } });
                }
                proto::AUDIO if sound => hub.sound(m.pts as u32, m.data),
                proto::ERROR => {
                    let v: Value = serde_json::from_slice(&m.data).unwrap_or_default();
                    if let Some(t) = v["message"].as_str() { hub.event("warn", t) }
                }
                proto::PONG | _ => {}
            }
        };
        if let Some(why) = bad { break why }
    };
    // only a connection that was up is one that can be lost; before that, the one who connects is told
    if *step.borrow() == Step::Running {
        hub.lost(if why.is_empty() { "หยุดแชร์หน้าจอบนมือถือแล้ว" } else { &why });
    } else {
        step.send_replace(Step::Failed(why));
    }
}
