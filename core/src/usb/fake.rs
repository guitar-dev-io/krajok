//! For the tests only: a phone's picture from ffmpeg. KRAJOK_USB=no is a phone that gives none.
use crate::{hub::{Hub, Result, problem}, rtp::{self, Frame}};
use std::{process::Stdio, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering::SeqCst}}};
use tokio::{io::AsyncReadExt, process::Command, sync::mpsc::UnboundedSender, task::JoinHandle};

pub struct Capture(Mutex<Option<JoinHandle<()>>>, Arc<AtomicBool>);
impl Capture {
    pub async fn start(_: &Arc<Hub>, _: &str, _: bool, _: i32, tx: UnboundedSender<Frame>) -> Result<Self> {
        if std::env::var("KRAJOK_USB").as_deref() == Ok("no") { return Err(problem("camera", "กล้องไม่ได้รับอนุญาต")) }
        let c = Command::new("ffmpeg").args("-v error -re -f lavfi -i testsrc2=s=750x1334:r=60 -c:v libx264 -preset ultrafast -tune zerolatency -g 60 -pix_fmt yuv420p -bsf:v dump_extra,h264_metadata=aud=insert -f h264 -".split(' '))
            .stdout(Stdio::piped()).kill_on_drop(true).spawn()?;
        let on = Arc::new(AtomicBool::new(true));
        let up = on.clone();
        let t = tokio::spawn(async move {
            let mut c = c; // all of it: it ends when dropped
            let (mut o, mut buf, mut b) = (c.stdout.take().unwrap(), Vec::new(), vec![0; 1 << 16]);
            while let Ok(n @ 1..) = o.read(&mut b).await {
                buf.extend_from_slice(&b[..n]);
                // a picture ends where the next delimiter starts
                while let Some(i) = buf.windows(5).skip(1).position(|w| w == [0, 0, 0, 1, 9]).map(|i| i + 1) {
                    let data: Vec<u8> = buf.drain(..i).collect();
                    let key = data.windows(4).any(|w| w[..3] == [0, 0, 1] && w[3] & 0x1f == 5);
                    if tx.send(Frame { codec: rtp::H264, key, ts: 0, data }).is_err() { return }
                }
            }
            up.store(false, SeqCst);
        });
        Ok(Self(Mutex::new(Some(t)), on))
    }
    pub fn stop(&self) { if let Some(t) = self.0.lock().unwrap().take() { t.abort() } }
    pub fn keyframe(&self) {}
    pub fn volume(&self, v: f32) {
        use std::io::Write;
        if let Some(mut f) = std::env::var("KRAJOK_BT_LOG").ok().and_then(|p| std::fs::File::options().append(true).open(p).ok()) { let _ = writeln!(f, "volume {v}"); }
    }
    pub fn connected(&self) -> bool { self.1.load(SeqCst) }
}
