//! Joins the window (one websocket) to whatever is connected.

use crate::{airplay::AirPlay, phone::Phone, rtp::{self, Frame}};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering::SeqCst}};
use tokio::sync::mpsc;

/// An error for the window. `code` picks the help that it shows.
#[derive(Debug, Clone)]
pub struct Error {
    pub code: Option<&'static str>,
    pub msg: String,
}
pub type Result<T> = std::result::Result<T, Error>;

pub fn err(msg: impl Into<String>) -> Error {
    Error { code: None, msg: msg.into() }
}
pub fn problem(code: &'static str, msg: impl Into<String>) -> Error {
    Error { code: Some(code), msg: msg.into() }
}
pub fn unsupported(what: &str) -> Error {
    problem("unsupported", format!("Unsupported Feature: {what}"))
}
impl From<idevice::IdeviceError> for Error {
    fn from(e: idevice::IdeviceError) -> Self {
        match e {
            idevice::IdeviceError::DeviceLocked | idevice::IdeviceError::PasswordProtected => problem("locked", "iPhone ล็อกอยู่ ปลดล็อกแล้วลองใหม่"),
            // Apple's signing server answers over plain HTTP, so a network filter can put its own page there
            idevice::IdeviceError::UnexpectedResponse(m) if m.starts_with("TSS server") => {
                let page = m.contains("<html") || m.contains("<!DOCTYPE");
                problem("tss", if page { "เครือข่ายนี้บล็อกเซิร์ฟเวอร์ลงชื่อของ Apple (gs.apple.com)".to_string() }
                    else { m.chars().take(300).collect() })
            }
            e => err(e.to_string()),
        }
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        err(e.to_string())
    }
}

pub struct Client {
    pub ctl: mpsc::UnboundedSender<String>,
    pub video: mpsc::Sender<Vec<u8>>,
    /// apart from the pictures, so that a large one does not hold up the sound
    pub sound: mpsc::Sender<Vec<u8>>,
    pub wait_key: AtomicBool,
}

#[derive(Default)]
pub struct Hub {
    pub client: Mutex<Option<Arc<Client>>>,
    /// The program around the window shows the video itself: it gets the frames, and the window only their heads.
    pub viewer: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    pub session: Mutex<Option<Phone>>,
    pub air: Mutex<Option<AirPlay>>,
    use_air: AtomicBool,
    /// pictures that arrived, also those that show nothing new
    pub pictures: AtomicUsize,
    /// the stream goes from one way to another (handoff.rs): 1 while that is prepared, 2 while no input goes in
    pub moving: AtomicU8,
    /// a stream ended by itself meanwhile
    pub fell: AtomicBool,
    /// one that ended by itself, and is being put away
    ending: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl Hub {
    fn client(&self) -> Option<Arc<Client>> {
        self.client.lock().unwrap().clone()
    }

    pub fn session(&self) -> Result<Phone> {
        self.session.lock().unwrap().clone().ok_or_else(|| problem("closed", "ยังไม่ได้เชื่อมต่อ"))
    }

    pub fn event(&self, name: &str, data: impl Into<Value>) {
        if let Some(c) = self.client() {
            let _ = c.ctl.send(json!({ "ev": name, "data": data.into() }).to_string());
        }
    }
    pub fn stage(&self, s: &str) {
        self.event("stage", s);
    }

    /// The connection ended by itself.
    pub fn lost(self: &Arc<Self>, why: &str) {
        if self.moving.load(SeqCst) > 0 { return self.fell.store(true, SeqCst) } // that says how it ends
        self.event("lost", why);
        let s = self.session.lock().unwrap().take(); // this one, not the next
        if let Some(s) = s { *self.ending.lock().unwrap() = Some(tokio::spawn(async move { s.close().await })) }
    }
    pub async fn ended(&self) {
        let t = self.ending.lock().unwrap().take();
        if let Some(t) = t { let _ = t.await; }
    }

    pub async fn disconnect(&self) {
        let s = self.session.lock().unwrap().take();
        if let Some(s) = s {
            s.close().await;
        }
    }

    pub fn prefer_air(&self, on: bool) {
        self.use_air.store(on, SeqCst);
        self.restart_video();
        if on && let Some(c) = self.client() {
            c.wait_key.store(false, SeqCst); // it begins with its only key frame
        }
    }

    /// The window decodes from the next key frame on.
    /// AirPlay has a single key frame, so there is nothing to wait for.
    pub fn restart_video(&self) {
        if self.use_air.load(SeqCst) { return }
        if let Some(c) = self.client() {
            c.wait_key.store(true, SeqCst);
        }
        self.ask_key();
    }

    pub fn ask_key(&self) {
        if !self.use_air.load(SeqCst)
            && let Ok(s) = self.session()
        {
            s.keyframe();
        }
    }

    /// Waits until the picture shows what the phone shows now. A row of screenshots can be over a second
    /// behind: the one being taken may be from before, and only the one after it is surely not.
    pub async fn settle(&self) {
        let start = self.pictures.load(SeqCst);
        for _ in 0..if self.use_air.load(SeqCst) || self.session().is_ok_and(|s| s.live()) { 2 } else { 80 } {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            if self.pictures.load(SeqCst) >= start + 2 { break }
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }

    pub fn frame(&self, f: Frame) {
        if !self.use_air.load(SeqCst) {
            self.push(f);
        }
    }

    /// A packet of sound. One that finds no room is dropped: late sound is worse than a gap.
    pub fn sound(&self, ts: u32, data: Vec<u8>) { self.heard(rtp::OPUS, ts, data) }
    pub fn pcm(&self, ts: u32, data: Vec<u8>) { self.heard(rtp::PCM, ts, data) }
    fn heard(&self, codec: u8, ts: u32, data: Vec<u8>) {
        if let Some(c) = self.client() {
            let _ = c.sound.try_send(pack(&Frame { codec, key: true, ts, data }));
        }
    }

    pub fn on_air(&self) -> bool {
        self.use_air.load(SeqCst)
    }

    /// AirPlay cannot be asked for a key frame: every picture counts, so this waits for the window.
    pub async fn push_all(&self, f: Frame) {
        if let Some(c) = self.client() {
            let _ = c.video.send(pack(&f)).await;
        }
    }

    fn push(&self, f: Frame) {
        if f.codec != rtp::JPEG && f.codec != rtp::PNG { self.pictures.fetch_add(1, SeqCst); }
        let Some(c) = self.client() else { return };
        if c.wait_key.load(SeqCst) {
            if !f.key {
                return self.ask_key();
            }
            c.wait_key.store(false, SeqCst);
        }
        let still = f.codec == rtp::JPEG || f.codec == rtp::PNG;
        let viewer = if still { None } else { self.viewer.lock().unwrap().clone() };
        let sent = match viewer {
            Some(v) => {
                let head = pack(&Frame { data: Vec::new(), ..f });
                let sent = v.try_send(pack(&f)).is_ok();
                if sent { let _ = c.video.try_send(head); }
                sent
            }
            None => c.video.try_send(pack(&f)).is_ok(),
        };
        if !sent && !still {
            // the window is not keeping up: skip ahead rather than build up delay
            c.wait_key.store(true, SeqCst);
            self.ask_key();
        }
    }
}

fn pack(f: &Frame) -> Vec<u8> {
    let mut b = Vec::with_capacity(6 + f.data.len());
    b.extend_from_slice(&[f.codec, f.key as u8]);
    b.extend_from_slice(&f.ts.to_be_bytes());
    b.extend_from_slice(&f.data);
    b
}
