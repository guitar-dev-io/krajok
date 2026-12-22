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

use crate::{hub::{Hub, Result, err, problem}, pointer::{BEAT, Cmd, Out, Pad}, session::Contact};
use hid::Curve;
use serde_json::json;
use std::{sync::{Arc, atomic::{AtomicBool, Ordering::SeqCst}}, time::{Duration, Instant}};
use tokio::{sync::{mpsc, oneshot}, task::JoinHandle};

/// What the radio tells: a state for the window, and the phone that listens, if any.
#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code)]
pub enum News {
    State(&'static str, String),
    Phone(Option<String>),
}

struct Air(Arc<radio::Radio>);
impl Out for Air {
    const SLAM: (u32, Duration, Duration) = (8, Duration::from_millis(BEAT.as_millis() as u64 / 2), Duration::from_millis(BEAT.as_millis() as u64 * 2));
    fn send(&self, report: u8, data: Vec<u8>) { self.0.send(report, data) }
    fn backlog(&self) -> usize { self.0.backlog().load(SeqCst) }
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
        let run = tokio::spawn(Pad::new(Air(radio.clone())).run(rx));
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
            Some(c) if c.x.is_finite() && c.y.is_finite() => self.send(Cmd::Touch(c.x, c.y, c.down, Instant::now())),
            _ => Ok(()),
        }
    }
    /// The window stopped listening: nothing stays pressed, and what waits is not done.
    pub fn release(&self) { let _ = self.tx.send(Cmd::Release); }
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
