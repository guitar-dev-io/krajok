//! For the tests only: a phone's picture from ffmpeg. KRAJOK_USB=no is a phone that gives none.
use crate::{hub::{Hub, Result, problem}, rtp::{self, Frame}};
use std::{process::Stdio, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering::SeqCst}}};
use tokio::{io::AsyncReadExt, process::Command, sync::mpsc::UnboundedSender, task::JoinHandle};

/// KRAJOK_USB=beep: white and a tone together, for the first tenth of each second.
pub struct Capture(Mutex<Option<JoinHandle<()>>>, Arc<AtomicBool>, Arc<AtomicBool>);
impl Capture {
    pub async fn start(hub: &Arc<Hub>, _: &str, _: bool, _: i32, tx: UnboundedSender<Frame>) -> Result<Self> {
        if std::env::var("KRAJOK_USB").as_deref() == Ok("no") { return Err(problem("camera", "กล้องไม่ได้รับอนุญาต")) }
        let beep = std::env::var("KRAJOK_USB").as_deref() == Ok("beep");
        let flash = if beep { ",drawbox=t=fill:c=white:enable='lt(mod(n,60),6)'" } else { "" };
        let c = Command::new("ffmpeg").args(format!("-v error -re -f lavfi -i testsrc2=s=750x1334:r=60{flash} -c:v libx264 -preset ultrafast -tune zerolatency -g 60 -pix_fmt yuv420p -bsf:v dump_extra,h264_metadata=aud=insert -f h264 -").split(' '))
            .stdout(Stdio::piped()).kill_on_drop(true).spawn()?;
        let on = Arc::new(AtomicBool::new(true));
        let (up, hub, tap) = (on.clone(), hub.clone(), Arc::new(AtomicBool::new(false)));
        let tapped = tap.clone();
        let t = tokio::spawn(async move {
            let mut c = c; // all of it: it ends when dropped
            let mut pic = 0u32;
            let (mut o, mut buf, mut b) = (c.stdout.take().unwrap(), Vec::new(), vec![0; 1 << 16]);
            while let Ok(n @ 1..) = o.read(&mut b).await {
                buf.extend_from_slice(&b[..n]);
                // a picture ends where the next delimiter starts
                while let Some(i) = buf.windows(5).skip(1).position(|w| w == [0, 0, 0, 1, 9]).map(|i| i + 1) {
                    let data: Vec<u8> = buf.drain(..i).collect();
                    let key = data.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] & 0x1f == 5);
                    if tx.send(Frame { codec: rtp::H264, key, ts: pic * 16667, data }).is_err() { return }
                    if beep && tapped.load(SeqCst) {
                        let on = if pic % 60 < 6 { 12000.0 } else { 0.0 };
                        hub.pcm(pic * 16667, (0..800).flat_map(|i| { let s = ((f64::from(i) * 0.1309).sin() * on) as i16; [s, s] }).flat_map(i16::to_le_bytes).collect());
                    }
                    pic += 1;
                }
            }
            up.store(false, SeqCst);
        });
        Ok(Self(Mutex::new(Some(t)), on, tap))
    }
    pub fn stop(&self) { if let Some(t) = self.0.lock().unwrap().take() { t.abort() } }
    pub async fn tap(&self, _: &Arc<Hub>, on: bool) -> Result<()> {
        if on && std::env::var("KRAJOK_USB").as_deref() == Ok("nomic") { return Err(problem("mic", "ไมโครโฟนไม่ได้รับอนุญาต")) }
        self.2.store(on, SeqCst);
        Ok(())
    }
    pub fn keyframe(&self) {}
    pub fn volume(&self, v: f32) {
        use std::io::Write;
        if let Some(mut f) = std::env::var("KRAJOK_BT_LOG").ok().and_then(|p| std::fs::File::options().append(true).open(p).ok()) { let _ = writeln!(f, "volume {v}"); }
    }
    pub fn connected(&self) -> bool { self.1.load(SeqCst) }
}
