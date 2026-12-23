//! The phone's own Screen Mirroring as an extra picture source. The receiver is UxPlay, a
//! separate GPL program that the user installs; it hands the video over as RTP on localhost.

use crate::{hub::{Hub, Result, err, problem}, rtp};
use serde_json::json;
use std::{path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}};
use tokio::{io::{AsyncBufReadExt, BufReader}, net::UdpSocket, process::Command, sync::mpsc, task::JoinHandle};

pub struct AirPlay {
    pub tasks: Vec<JoinHandle<()>>,
    /// starts the receiver again (receiver.rs)
    pub kick: Option<Arc<tokio::sync::Notify>>,
}

impl Drop for AirPlay {
    fn drop(&mut self) {
        self.tasks.iter().for_each(|t| t.abort()); // the child dies with its task
    }
}

pub fn find(set: &str) -> Result<PathBuf> {
    if !set.is_empty() {
        return Some(PathBuf::from(set)).filter(|p| p.is_file()).ok_or_else(|| problem("nouxplay", format!("ไม่พบ UxPlay ที่ {set}")));
    }
    let exe = if cfg!(windows) { "uxplay.exe" } else { "uxplay" };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if cfg!(windows) {
        dirs.extend([r"C:\msys64\ucrt64\bin", r"C:\msys64\mingw64\bin"].map(Into::into));
        dirs.extend(std::env::var_os("LOCALAPPDATA").map(|d| Path::new(&d).join("Programs").join("uxplay-windows")));
    } else {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"].map(Into::into));
    }
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
        .ok_or_else(|| problem("nouxplay", "หา UxPlay ไม่เจอ ถ้าติดตั้งแล้วให้เลือกไฟล์ uxplay ถ้ายัง ดูวิธีในคู่มือ"))
}

pub fn args(name: &str, port: u16, mute: bool) -> Vec<String> {
    let mut a: Vec<String> = ["-n", name, "-nh", "-nohold", "-fps", "60", "-s", "1920x1080@60", "-vrtp"].map(Into::into).into();
    a.push(format!("config-interval=1 ! udpsink host=127.0.0.1 port={port}"));
    if mute { a.extend(["-as".into(), "0".into()]) } // UxPlay plays the sound itself: it can only be told at its start
    a
}

pub async fn start(hub: Arc<Hub>, set: &str, name: &str, second: bool, mute: bool) -> Result<AirPlay> {
    let bin = find(set)?;
    let udp = UdpSocket::bind("127.0.0.1:0").await?;
    let port = udp.local_addr()?.port();
    let mut cmd = Command::new(&bin);
    cmd.args(args(name, port, mute))
        .args(second.then_some("-m")) // an address of its own, or phones take it for the first one
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // no console window
    let mut child = cmd.spawn().map_err(|e| err(format!("เปิด UxPlay ไม่ได้: {e}")))?;
    let (out, errs) = (child.stdout.take(), child.stderr.take());
    let why = Arc::new(Mutex::new(String::new()));
    if let Some(e) = errs {
        let (h, why) = (hub.clone(), why.clone());
        tokio::spawn(async move { // ends with the child
            let mut l = BufReader::new(e).lines();
            while let Ok(Some(s)) = l.next_line().await {
                h.event("log", format!("uxplay: {s}"));
                if !s.trim().is_empty() { *why.lock().unwrap() = s }
            }
        });
    }
    let h = hub.clone();
    let run = tokio::spawn(async move {
        if let Some(o) = out {
            let mut l = BufReader::new(o).lines();
            while let Ok(Some(s)) = l.next_line().await {
                h.event("log", format!("uxplay: {s}"));
            }
        }
        let e = child.wait().await;
        h.prefer_air(false);
        h.event("airplay", json!({ "on": false, "error": format!("UxPlay หยุดทำงาน ({}) {}", e.map(|s| s.to_string()).unwrap_or_default(), why.lock().unwrap()) }));
    });
    hub.event("airplay", json!({ "on": true, "live": false, "name": name }));
    // taken off the socket at once, so that a busy window loses nothing
    let (tx, mut rx) = mpsc::unbounded_channel();
    let take = tokio::spawn(async move {
        let mut b = vec![0; 65536];
        while let Ok(n) = udp.recv(&mut b).await {
            if let Some(p) = rtp::parse(&b[..n]) && tx.send(p).is_err() { return }
        }
    });
    let pump = tokio::spawn(async move {
        let mut d = rtp::Depacketizer::default();
        d.keep_going = true;
        let mut live = false;
        while let Some(p) = rx.recv().await {
            for f in d.push(p) {
                if !live {
                    live = true;
                    hub.prefer_air(true);
                    hub.event("airplay", json!({ "on": true, "live": true }));
                }
                hub.push_all(f).await;
            }
        }
    });
    Ok(AirPlay { tasks: vec![run, take, pump], kick: None })
}
