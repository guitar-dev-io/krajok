//! A recording of an Android phone without a window: `krajok-core record <file.mp4>`. The core's own stream goes into the
//! file as it comes (mp4.rs), so nothing is decoded and nothing encoded again.

use crate::{adb, android::{Droid, Power, Want}, hub::{Client, Hub, Result, err}, mp4::{self, Mp4}, rtp, uhid};
use std::{fs::{File, OpenOptions}, io::BufWriter, path::{Path, PathBuf}, sync::{Arc, atomic::AtomicBool}, time::{Duration, Instant}};
use tokio::sync::mpsc;

const HELP: &str = "krajok-core record <file.mp4> [-s SERIAL] [--time-limit SECONDS] [-m SHORT_SIDE] [--max-fps N] [-b MBPS] [--no-audio] [--turn-screen-off]
Records an Android phone over adb until Ctrl+C, the time limit, or the phone is gone. When the phone turns, a second file goes on (name-2.mp4).";

#[derive(Debug, Default, PartialEq)]
struct Ask { file: PathBuf, serial: String, secs: u64, want: Want, dark: bool }

fn parse(args: &[String]) -> std::result::Result<Ask, String> {
    let mut a = Ask { want: Want { audio: true, ..Want::default() }, ..Ask::default() };
    let mut i = args.iter().flat_map(|a| match a.split_once('=') { Some((n, v)) if n.starts_with("--") => vec![n.to_string(), v.to_string()], _ => vec![a.clone()] });
    fn num<T: std::str::FromStr>(n: &str, v: Option<String>) -> std::result::Result<T, String> { v.and_then(|v| v.parse().ok()).ok_or_else(|| format!("{n}: a number is missing")) }
    while let Some(n) = i.next() {
        match n.as_str() {
            "-s" | "--serial" => a.serial = i.next().ok_or("-s: a serial is missing")?,
            "--time-limit" => a.secs = num(&n, i.next())?,
            "-m" | "--max-size" => a.want.size = num(&n, i.next())?,
            "--max-fps" => a.want.fps = num(&n, i.next())?,
            "-b" | "--video-bit-rate" => a.want.mbps = num::<f64>(&n, i.next().map(|v| v.trim_end_matches(['M', 'm']).to_string()))?,
            "--no-audio" => a.want.audio = false,
            "--turn-screen-off" => a.dark = true,
            f if !f.starts_with('-') && a.file.as_os_str().is_empty() => a.file = f.into(),
            _ => return Err(format!("{n} is not known")),
        }
    }
    if !a.file.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4")) { return Err("the file has to end in .mp4".into()) }
    Ok(a)
}

pub async fn main(args: &[String]) -> i32 {
    let ask = match parse(args) { Ok(a) => a, Err(e) => { eprintln!("{e}\n\n{HELP}"); return 2 } };
    match go(ask).await { Ok(()) => 0, Err(e) => { eprintln!("{}", e.msg); 1 } }
}

/// The file of each part: as given, then name-2.mp4. One that is there is not written over.
fn part(file: &Path, n: u32) -> Result<(PathBuf, BufWriter<File>)> {
    let f = if n == 1 { file.to_owned() } else { file.with_file_name(format!("{}-{n}.mp4", file.file_stem().unwrap_or_default().to_string_lossy())) };
    let w = OpenOptions::new().write(true).create_new(true).open(&f).map_err(|e| err(format!("{}: {e}", f.display())))?;
    Ok((f, BufWriter::with_capacity(1 << 18, w)))
}

/// One file being written.
struct Open { name: PathBuf, to: Mp4<BufWriter<File>>, sps: Vec<u8>, from: u32, last: u32, turns: u64, came: Instant, pictures: u32 }
impl Open {
    /// µs from its start; the phone's count begins again after 71 minutes.
    fn at(&mut self, ts: u32) -> u64 {
        if ts < self.last && self.last - ts > 1 << 31 { self.turns += 1 }
        self.last = ts;
        ((self.turns << 32) + ts as u64).saturating_sub(self.from as u64)
    }
    /// The same for a packet of sound, which comes a little before or after the picture; None before the start.
    fn sound_at(&self, ts: u32) -> Option<u64> {
        u64::try_from((self.turns << 32) as i64 + self.last as i64 + ts.wrapping_sub(self.last) as i32 as i64 - self.from as i64).ok()
    }
    fn close(self) -> Result<()> {
        let end = ((self.turns << 32) + self.last as u64).saturating_sub(self.from as u64) + self.came.elapsed().as_micros() as u64;
        self.to.close(end)?;
        eprintln!("{}: {} pictures, {:.1} s", self.name.display(), self.pictures, end as f64 / 1e6);
        Ok(())
    }
}

async fn go(ask: Ask) -> Result<()> {
    if !adb::start().await { return Err(err("ไม่พบ adb")) }
    let serial = if ask.serial.is_empty() {
        let all: Vec<_> = adb::devices(&adb::ask("host:devices-l").await?).into_iter().filter(|d| d.1 == "device").collect();
        match &all[..] { [d] => d.0.clone(), [] => return Err(err("ไม่พบ Android ที่พร้อม")), _ => return Err(err(format!("มีหลายเครื่อง เลือกด้วย -s: {}", all.iter().map(|d| d.0.as_str()).collect::<Vec<_>>().join(", ")))) }
    } else { ask.serial };
    // the core's own way to a window, with this in the window's place. There is room for some seconds: a disk can be busy
    let hub = Arc::new(Hub::default());
    let ((ctl, mut said), (video, mut seen), (sound, mut heard)) = (mpsc::unbounded_channel(), mpsc::channel(240), mpsc::channel(500));
    *hub.client.lock().unwrap() = Some(Arc::new(Client { ctl, video, sound, wait_key: AtomicBool::new(true) }));
    let (d, _) = Droid::open(&hub, &serial, ask.want, uhid::Want::default(), None, Power { dark: ask.dark, ..Power::default() }).await?;
    hub.ask_key();
    d.keyframe();
    let (mut now, mut parts, mut audio): (Option<Open>, u32, bool) = (None, 0, ask.want.audio && d.has_sound());
    let mut end = None;
    let stop = tokio::signal::ctrl_c();
    tokio::pin!(stop);
    let r = loop {
        tokio::select! {
            _ = &mut stop => break Ok(()),
            _ = tokio::time::sleep_until(end.unwrap_or_else(tokio::time::Instant::now)), if end.is_some() => break Ok(()),
            Some(m) = said.recv() => {
                let m: serde_json::Value = serde_json::from_str(&m).unwrap_or_default();
                match m["ev"].as_str() {
                    Some("lost") => break Err(err(m["data"].as_str().unwrap_or("หลุด"))),
                    Some("audio") if m["data"]["on"] == false => { audio = false; eprintln!("{}", m["data"]["why"].as_str().unwrap_or("ไม่มีเสียง")) }
                    _ => {}
                }
            }
            Some(b) = seen.recv() => if let Err(e) = picture(&b, &mut now, &mut parts, audio, &ask.file) { break Err(e) } else if end.is_none() && now.is_some() && ask.secs > 0 {
                end = Some(tokio::time::Instant::now() + Duration::from_secs(ask.secs));
            },
            Some(b) = heard.recv() => if let Some(o) = &mut now && let Some(at) = o.sound_at(u32::from_be_bytes([b[2], b[3], b[4], b[5]])) {
                if let Err(e) = o.to.sound(at, b[6..].to_vec()) { break Err(e.into()) }
            },
        }
    };
    let closed = now.take().map_or_else(|| Err(err("ยังไม่ได้ภาพจากมือถือ")), Open::close);
    d.close().await;
    r.and(closed)
}

fn picture(b: &[u8], now: &mut Option<Open>, parts: &mut u32, audio: bool, file: &Path) -> Result<()> {
    let (key, ts, data) = (b[1] == 1, u32::from_be_bytes([b[2], b[3], b[4], b[5]]), &b[6..]);
    if b[0] != rtp::H264 { return Err(err("อัดได้เฉพาะ H.264")) }
    if key {
        let n = mp4::nals(data);
        let find = |t: u8| n.iter().find(|n| n[0] & 31 == t).map(|n| n.to_vec());
        if let (Some(sps), Some(pps)) = (find(7), find(8)) && now.as_ref().is_none_or(|o| o.sps != sps) {
            if let Some(o) = now.take() { o.close()? } // it turned: one file cannot change shape
            *parts += 1;
            let (name, w) = part(file, *parts)?;
            *now = Some(Open { name, to: Mp4::new(w, &sps, &pps, audio)?, sps, from: ts, last: ts, turns: 0, came: Instant::now(), pictures: 0 });
        }
    }
    let Some(o) = now else { return Ok(()) };
    let at = o.at(ts);
    o.came = Instant::now(); o.pictures += 1;
    Ok(o.to.picture(at, key, data)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn p(s: &str) -> std::result::Result<Ask, String> { parse(&s.split_whitespace().map(String::from).collect::<Vec<_>>()) }
    #[test]
    fn asked_as_scrcpy_spells_it() {
        let a = p("a.mp4 -s X --time-limit=9 -b 12M --no-audio").unwrap();
        assert_eq!((a.file, a.serial.as_str(), a.secs, a.want.mbps, a.want.audio), ("a.mp4".into(), "X", 9, 12.0, false));
        assert!(p("a.mkv").is_err() && p("").is_err() && p("a.mp4 --what").is_err() && p("a.mp4 --time-limit x").is_err());
    }
}
