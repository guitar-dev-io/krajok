//! Input over Bluetooth, for phones that take none over the cable: this computer appears as an
//! ordinary mouse and keyboard, and AssistiveTouch turns the pointer into a finger. Nothing is
//! installed on the phone.

pub mod hid;
#[cfg(all(target_os = "macos", not(feature = "fake-bt")))]
#[path = "mac.rs"]
mod radio;
#[cfg(feature = "fake-bt")]
#[path = "fake.rs"]
mod radio;
#[cfg(not(any(target_os = "macos", feature = "fake-bt")))]
#[path = "none.rs"]
mod radio;

use crate::{hub::{Hub, Result, err, problem}, session::Contact};
use hid::{ABSOLUTE, CONSUMER, Curve, KEYBOARD, Keys, RELATIVE};
use serde_json::json;
use std::{collections::VecDeque, sync::{Arc, atomic::{AtomicBool, Ordering::SeqCst}}, time::{Duration, Instant}};
use tokio::{sync::{mpsc, oneshot}, task::JoinHandle, time::sleep};

/// What the radio tells: a state for the window, and the phone that listens, if any.
#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code)]
pub enum News {
    State(&'static str, String),
    Phone(Option<String>),
}

enum Cmd {
    Touch(f64, f64, bool),
    Hover(f64, f64),
    Wheel(f64, f64, i32),
    Key(u8, bool),
    Consumer(&'static [u16], u64),
    Type(Vec<(u8, u8)>, oneshot::Sender<()>),
    Mode(Option<Curve>),
    Test(usize, oneshot::Sender<()>),
    Release,
}

pub struct Bt {
    tx: mpsc::UnboundedSender<Cmd>,
    ready: Arc<AtomicBool>,
    tasks: Vec<JoinHandle<()>>,
    radio: Arc<radio::Radio>,
}
impl Drop for Bt {
    fn drop(&mut self) {
        self.tasks.iter().for_each(|t| t.abort());
        self.radio.stop();
    }
}

impl Bt {
    /// `known` is the phone to call back, as an earlier `phone` event named it.
    pub fn start(hub: &Arc<Hub>, known: &str) -> Result<Self> {
        let (news, mut news_rx) = mpsc::unbounded_channel();
        let radio = Arc::new(radio::Radio::start(known, news)?);
        let ready = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::unbounded_channel();
        let (h, r, t) = (hub.clone(), ready.clone(), tx.clone());
        let watch = tokio::spawn(async move {
            while let Some(n) = news_rx.recv().await {
                match n {
                    News::State(s, why) => {
                        if s != "waiting" { r.store(false, SeqCst); }
                        h.event("bt", json!({ "state": s, "why": why }));
                    }
                    News::Phone(p) => {
                        r.store(p.is_some(), SeqCst);
                        let _ = t.send(Cmd::Release);
                        h.event("bt", match p { Some(p) => json!({ "state": "ready", "phone": p }), None => json!({ "state": "waiting" }) });
                    }
                }
            }
        });
        let run = tokio::spawn(Pad::new(radio.clone()).run(rx));
        Ok(Self { tx, ready, tasks: vec![watch, run], radio })
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(SeqCst)
    }

    fn send(&self, c: Cmd) -> Result<()> {
        if !self.ready.load(SeqCst) {
            return Err(problem("btwait", "iPhone ยังไม่ได้ต่อ Bluetooth กับ Krajok"));
        }
        self.tx.send(c).map_err(|_| err("ช่องทาง Bluetooth ปิดไปแล้ว"))
    }

    /// A pointer is a single finger; the others are dropped.
    pub fn touch(&self, c: &[Contact]) -> Result<()> {
        match c.iter().find(|c| c.id == 0) {
            Some(c) if c.x.is_finite() && c.y.is_finite() => self.send(Cmd::Touch(c.x, c.y, c.down)),
            _ => Ok(()),
        }
    }
    pub fn hover(&self, x: f64, y: f64) -> Result<()> {
        if x.is_finite() && y.is_finite() { self.send(Cmd::Hover(x, y)) } else { Ok(()) }
    }
    pub fn wheel(&self, x: f64, y: f64, n: i32) -> Result<()> {
        if x.is_finite() && y.is_finite() { self.send(Cmd::Wheel(x, y, n.clamp(-20, 20))) } else { Ok(()) }
    }
    pub fn key(&self, usage: u64, down: bool) -> Result<()> {
        self.send(Cmd::Key(u8::try_from(usage).map_err(|_| err("bad key"))?, down))
    }
    pub fn button(&self, name: &str) -> Result<()> {
        let (u, hold): (&[u16], u64) = match name {
            "home" => (&[0x223], 80),
            "switcher" => (&[0x223, 0x223], 70),
            "lock" => (&[0x30], 80),
            "volumeUp" => (&[0xe9], 80),
            "volumeDown" => (&[0xea], 80),
            _ => return Err(err(format!("unknown button {name}"))),
        };
        self.send(Cmd::Consumer(u, hold))
    }
    /// Types on a US keyboard, which has no other letters.
    pub async fn text(&self, s: &str) -> Result<()> {
        let s = s.replace("\r\n", "\n");
        let keys = s.chars().map(hid::stroke).collect::<Option<Vec<_>>>()
            .ok_or_else(|| err("ผ่าน Bluetooth ส่งข้อความได้เฉพาะตัวอักษรอังกฤษ ภาษาไทยให้สลับแป้นพิมพ์บน iPhone เป็นไทย แล้วพิมพ์สดจากคีย์บอร์ด"))?;
        self.wait(|done| Cmd::Type(keys, done)).await
    }
    pub fn paste(&self) -> Result<()> {
        [(0xe3, true), (0x19, true), (0x19, false), (0xe3, false)].into_iter().try_for_each(|(u, d)| self.send(Cmd::Key(u, d)))
    }
    pub fn mode(&self, c: Option<Curve>) -> Result<()> {
        if c.is_some_and(|c| !c.valid()) { return Err(err("ค่าปรับเทียบใช้ไม่ได้")) }
        self.tx.send(Cmd::Mode(c)).map_err(|_| err("ช่องทาง Bluetooth ปิดไปแล้ว"))
    }
    /// The moves of `hid::TESTS`, and as the last one the middle of the screen in the mode that is set.
    pub async fn test(&self, i: usize) -> Result<()> {
        if i > hid::TESTS.len() { return Err(err("bad test")) }
        self.wait(|done| Cmd::Test(i, done)).await
    }

    async fn wait(&self, c: impl FnOnce(oneshot::Sender<()>) -> Cmd) -> Result<()> {
        let (tx, rx) = oneshot::channel();
        self.send(c(tx))?;
        rx.await.map_err(|_| err("Bluetooth หลุดระหว่างส่ง"))
    }
}

/// Paces the reports. iOS reads a mouse's speed from them, so a measured curve holds only at this beat.
const BEAT: Duration = Duration::from_millis(30);
const ABS_BEAT: Duration = Duration::from_millis(12);

struct Pad {
    radio: Arc<radio::Radio>,
    curve: Option<Curve>,
    at: Option<(f64, f64)>, // where the pointer is believed to be; None until it was sent to a corner
    turn: bool,
    show: bool, // keep the pointer awake: iOS hides it when it rests
    down: Option<Instant>,
    keys: Keys,
    moved: Instant,
    q: VecDeque<Cmd>,
}

impl Pad {
    fn new(radio: Arc<radio::Radio>) -> Self {
        Self { radio, curve: None, at: None, turn: false, show: false, down: None, keys: Keys::default(), moved: Instant::now(), q: VecDeque::new() }
    }

    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Cmd>) {
        loop {
            if self.q.is_empty() {
                tokio::select! {
                    c = rx.recv() => match c { Some(c) => self.q.push_back(c), None => return },
                    _ = sleep(Duration::from_millis(800)), if self.show => { self.wiggle().await; continue }
                }
            }
            while let Ok(c) = rx.try_recv() { self.q.push_back(c) }
            // of moves in a row only the last one matters
            while matches!((self.q.front(), self.q.get(1)), (Some(Cmd::Hover(..)), Some(Cmd::Hover(..) | Cmd::Touch(..) | Cmd::Wheel(..))))
                || self.down.is_some() && matches!((self.q.front(), self.q.get(1)), (Some(Cmd::Touch(_, _, true)), Some(Cmd::Touch(..)))) {
                self.q.pop_front();
            }
            let Some(c) = self.q.pop_front() else { continue };
            self.show = matches!(c, Cmd::Test(..));
            self.one(c, &mut rx).await;
        }
    }

    async fn one(&mut self, c: Cmd, rx: &mut mpsc::UnboundedReceiver<Cmd>) {
        match c {
            Cmd::Hover(x, y) => if self.down.is_none() { self.go(x, y, Some(rx)).await },
            Cmd::Touch(x, y, true) if self.down.is_some() => self.go(x, y, Some(rx)).await,
            Cmd::Touch(x, y, true) => {
                self.go(x, y, None).await;
                sleep(BEAT * 2).await; // the pointer has to be there before it is pressed
                self.down = Some(Instant::now());
                self.press().await;
            }
            Cmd::Touch(x, y, false) => if let Some(t) = self.down {
                self.go(x, y, None).await;
                sleep(Duration::from_millis(80).saturating_sub(t.elapsed()).max(BEAT)).await;
                self.down = None;
                self.press().await;
                sleep(BEAT).await;
            },
            Cmd::Wheel(x, y, n) => if self.down.is_none() {
                self.go(x, y, None).await;
                for _ in 0..n.abs() {
                    self.send(RELATIVE, hid::relative(false, 0, 0, n.signum())).await;
                    sleep(ABS_BEAT).await;
                }
            },
            Cmd::Key(u, d) => if let Some(r) = self.keys.set(u, d) {
                self.send(KEYBOARD, r).await;
                sleep(ABS_BEAT).await;
            },
            Cmd::Consumer(codes, hold) => for (i, c) in codes.iter().enumerate() {
                if i > 0 { sleep(Duration::from_millis(90)).await }
                self.send(CONSUMER, c.to_le_bytes().to_vec()).await;
                sleep(Duration::from_millis(hold)).await;
                self.send(CONSUMER, vec![0, 0]).await;
            },
            Cmd::Type(keys, done) => {
                for (m, k) in keys {
                    for r in [[m, 0, k, 0, 0, 0, 0, 0], [0; 8]] {
                        self.send(KEYBOARD, r.to_vec()).await;
                        sleep(ABS_BEAT).await;
                    }
                }
                let _ = done.send(());
            }
            Cmd::Mode(c) => { self.lift().await; (self.curve, self.at) = (c, None); }
            Cmd::Test(i, done) if i == hid::TESTS.len() => {
                self.lift().await;
                self.at = None;
                self.go(0.2, 0.3, None).await; // a phone may ignore a report that changes nothing
                sleep(BEAT * 3).await;
                self.go(0.5, 0.5, None).await;
                let _ = done.send(());
            }
            Cmd::Test(i, done) => {
                self.lift().await;
                self.corner().await;
                for &(n, right, down) in hid::TESTS[i] {
                    for (dx, dy, times) in [(n, 0, right), (0, n, down)] {
                        for _ in 0..times {
                            self.send(RELATIVE, hid::relative(false, dx, dy, 0)).await;
                            sleep(BEAT).await;
                        }
                    }
                }
                self.at = None;
                let _ = done.send(());
            }
            Cmd::Release => {
                self.lift().await;
                if self.keys.clear() { self.send(KEYBOARD, vec![0; 8]).await }
                self.at = None;
            }
        }
    }

    async fn wiggle(&mut self) {
        match (self.curve, self.at) {
            (None, Some((x, y))) => for d in [0.004, 0.0] {
                self.send(ABSOLUTE, hid::absolute(false, x + d, y)).await;
                sleep(BEAT).await;
            },
            _ => for d in [1, -1] {
                self.send(RELATIVE, hid::relative(false, d, 0, 0)).await;
                sleep(BEAT).await;
            },
        }
    }

    async fn lift(&mut self) {
        if self.down.take().is_some() { self.press().await }
    }

    /// Tells the button without moving.
    async fn press(&mut self) {
        let b = self.down.is_some();
        match (self.curve, self.at) {
            (None, Some((x, y))) => self.send(ABSOLUTE, hid::absolute(b, x, y)).await,
            (None, None) => {}
            (Some(_), _) => self.send(RELATIVE, hid::relative(b, 0, 0, 0)).await,
        }
    }

    /// Pushes the pointer into the top left corner, along the left edge: the top edge has gestures of its own.
    async fn corner(&mut self) {
        for (dx, dy) in [(-127, 0), (0, -127)] {
            for _ in 0..8 {
                self.send(RELATIVE, hid::relative(false, dx, dy, 0)).await;
                sleep(BEAT / 2).await;
            }
        }
        sleep(BEAT * 2).await;
        self.at = Some((0.0, 0.0));
    }

    /// Moves to a place. With `rx`, a newer command ends the way there early.
    async fn go(&mut self, x: f64, y: f64, mut rx: Option<&mut mpsc::UnboundedReceiver<Cmd>>) {
        let (x, y) = (x.clamp(0.0, 1.0), y.clamp(0.0, 1.0));
        let b = self.down.is_some();
        let Some(curve) = self.curve else {
            if self.at != Some((x, y)) {
                self.at = Some((x, y));
                self.send(ABSOLUTE, hid::absolute(b, x, y)).await;
                sleep(ABS_BEAT).await;
            }
            return;
        };
        // small errors add up, so a rest is used to start from a known place again
        if self.at.is_none() || (!b && self.moved.elapsed() > Duration::from_secs(8)) { self.corner().await }
        while let Some((dx, dy, p)) = self.at.and_then(|at| curve.step(at, (x, y), &mut self.turn)) {
            self.send(RELATIVE, hid::relative(b, dx, dy, 0)).await;
            self.at = Some(p);
            sleep(BEAT).await;
            if let Some(rx) = &mut rx {
                while let Ok(c) = rx.try_recv() { self.q.push_back(c) }
                if !self.q.is_empty() { break }
            }
        }
        self.moved = Instant::now();
    }

    async fn send(&self, report: u8, data: Vec<u8>) {
        // the radio is behind: wait rather than let the pointer lag
        for _ in 0..200 {
            if self.radio.backlog().load(SeqCst) < 3 { break }
            sleep(Duration::from_millis(5)).await;
        }
        self.radio.send(report, data);
    }
}
