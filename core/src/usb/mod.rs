//! An iPhone's live picture over the cable, as QuickTime Player takes it: macOS shows the phone as a
//! capture device. Only the picture comes this way; services stay with `idevice`.
//!
//! How to get macOS to show the device follows iMirror (kwamerex101) and iPhone Use (YueChen), both MIT.

#[cfg(all(target_os = "macos", not(feature = "fake-bt")))]
#[path = "mac.rs"]
mod capture;
#[cfg(feature = "fake-bt")]
#[path = "fake.rs"]
mod capture;
#[cfg(not(any(target_os = "macos", feature = "fake-bt")))]
#[path = "none.rs"]
mod capture;

use crate::{hub::{Hub, Result, problem}, rtp::Frame};
use std::{sync::Arc, time::Duration};
use tokio::{sync::mpsc, task::JoinHandle, time::timeout};

pub struct Usb {
    capture: Arc<capture::Capture>,
    task: JoinHandle<()>,
}
impl Drop for Usb {
    fn drop(&mut self) {
        self.task.abort();
        self.capture.stop();
    }
}

impl Usb {
    /// Whether this computer can do it at all.
    pub const HERE: bool = cfg!(any(target_os = "macos", feature = "fake-bt"));

    /// Returns once the first picture is there. `alone` says that no other iPhone is on a cable.
    pub async fn start(hub: &Arc<Hub>, udid: &str, alone: bool, mbps: f64) -> Result<Self> {
        let (tx, mut rx) = mpsc::unbounded_channel::<Frame>();
        let capture = Arc::new(capture::Capture::start(hub, udid, alone, rate(mbps), tx).await?);
        let first = timeout(Duration::from_secs(12), rx.recv()).await.ok().flatten();
        let Some(first) = first else {
            capture.stop();
            return Err(problem("nousb", "iPhone ไม่ส่งภาพสดผ่านสาย"));
        };
        let (h, c) = (hub.clone(), capture.clone());
        let task = tokio::spawn(async move {
            h.frame(first);
            loop {
                match timeout(Duration::from_secs(1), rx.recv()).await {
                    Ok(Some(f)) => h.frame(f),
                    Err(_) if c.connected() => {} // a picture that stands still
                    _ => return h.lost("ภาพผ่านสายหลุด เสียบสายแล้วเชื่อมต่อใหม่"),
                }
            }
        });
        Ok(Self { capture, task })
    }

    pub fn keyframe(&self) {
        self.capture.keyframe();
    }

    /// The phone's sound to the window too, for a recording; it is played here all the same.
    pub async fn tap(&self, hub: &Arc<Hub>, on: bool) -> Result<()> { self.capture.tap(hub, on).await }

    pub fn volume(&self, v: f64) {
        if v.is_finite() { self.capture.volume(v.clamp(0.0, 1.0) as f32) }
    }
}

/// Bits per second between this computer's encoder and the window. 0 is Krajok's own value.
fn rate(mbps: f64) -> i32 {
    if mbps.is_finite() && mbps > 0.0 { (mbps.clamp(1.0, 100.0) * 1e6) as i32 } else { 20_000_000 }
}

/// VideoToolbox puts a length before each unit, the window's decoder wants start codes. Also says whether it is a key frame.
#[allow(dead_code)]
fn annexb(b: &[u8], params: &[Vec<u8>]) -> (Vec<u8>, bool) {
    let (mut out, mut key, mut i) = (Vec::with_capacity(b.len() + 128), false, 0);
    let mut units = Vec::new();
    while let Some(n) = b.get(i..i + 4) {
        let n = u32::from_be_bytes([n[0], n[1], n[2], n[3]]) as usize;
        let Some(u) = b.get(i + 4..i + 4 + n) else { break };
        key |= u.first().is_some_and(|h| h & 0x1f == 5);
        units.push(u);
        i += 4 + n;
    }
    for u in params.iter().filter(|_| key).map(Vec::as_slice).chain(units) {
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(u);
    }
    (out, key)
}

#[allow(dead_code)]
fn same_id(a: &str, b: &str) -> bool {
    let n = |s: &str| s.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect::<String>();
    !a.is_empty() && n(a) == n(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn units_get_start_codes() {
        let params = [vec![0x67, 1], vec![0x68]];
        assert_eq!(annexb(&[0, 0, 0, 2, 0x65, 9, 0, 0, 0, 1, 0x06], &params), (vec![0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 0, 0, 0, 1, 0x65, 9, 0, 0, 0, 1, 0x06], true));
        assert_eq!(annexb(&[0, 0, 0, 1, 0x41, 0, 0, 0, 9, 1], &params), (vec![0, 0, 0, 1, 0x41], false)); // cut short
    }

    #[test]
    fn rates() {
        assert_eq!([0.0, f64::NAN, 4.0, 0.1, 1e9].map(rate), [20_000_000, 20_000_000, 4_000_000, 1_000_000, 100_000_000]);
    }

    #[test]
    fn ids() {
        assert!(same_id("00008110-000A1C2E", "00008110000a1c2e") && !same_id("", "") && !same_id("a", "b"));
    }
}
