//! Files of the phone, taken to this computer: an Android's over adb's own file service, an iPhone's photos over AFC (the service
//! that a computer reads them with). Only read here; what goes to the phone is in android.rs.
use crate::hub::{Hub, Result, err};
use idevice::{IdeviceService, afc::{AfcClient, opcode::AfcFopenMode}, provider::IdeviceProvider};
use serde_json::{Value, json};
use std::{path::{Path, PathBuf}, sync::{Arc, atomic::{AtomicU32, Ordering::SeqCst}}, time::{Duration, Instant, SystemTime}};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpStream, time::timeout};

/// One thing in a folder of the phone. `time`: when it was changed last, in seconds.
#[derive(Debug, PartialEq)]
pub struct Entry { name: String, dir: bool, size: u64, time: u64 }

/// Folders first, by name; then files, the newest first: what was just taken is what is looked for.
fn listed(mut l: Vec<Entry>) -> Value {
    l.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| if a.dir { a.name.to_lowercase().cmp(&b.name.to_lowercase()) } else { b.time.cmp(&a.time).then_with(|| a.name.cmp(&b.name)) }));
    l.into_iter().map(|e| json!({ "name": e.name, "dir": e.dir, "size": e.size, "time": e.time })).collect()
}

/// Every pull that goes on looks at it: another number, and it stops.
static STOP: AtomicU32 = AtomicU32::new(0);
pub fn stop() { STOP.fetch_add(1, SeqCst); }

/// A name that Windows and macOS both take.
fn local_name(name: &str) -> String {
    let n: String = name.chars().map(|c| if c < ' ' || "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let n = n.trim_end_matches(['.', ' ']);
    let stem = n.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let taken = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()));
    if n.is_empty() || taken { format!("_{n}") } else { n.to_owned() }
}

/// A file on its way here: under another name until all of it is there, and gone if it does not come to that.
struct Coming { file: tokio::fs::File, part: PathBuf, dir: PathBuf, name: String, hub: Arc<Hub>, got: u64, all: u64, mark: u32, last: Instant }
impl Drop for Coming { fn drop(&mut self) { let _ = std::fs::remove_file(&self.part); } }
impl Coming {
    async fn new(hub: &Arc<Hub>, path: &str, dir: &str, all: u64) -> Result<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let (dir, name) = (PathBuf::from(dir), path.rsplit('/').next().unwrap_or_default());
        if !dir.is_absolute() || name.is_empty() || name == ".." { return Err(err("ชื่อไฟล์นี้ใช้ไม่ได้")) }
        tokio::fs::create_dir_all(&dir).await?;
        let part = dir.join(format!(".krajok-{}-{}.part", std::process::id(), NEXT.fetch_add(1, SeqCst)));
        let file = tokio::fs::OpenOptions::new().write(true).create_new(true).open(&part).await?;
        Ok(Self { file, part, dir, name: name.into(), hub: hub.clone(), got: 0, all, mark: STOP.load(SeqCst), last: Instant::now() })
    }
    async fn add(&mut self, b: &[u8]) -> Result<()> {
        if STOP.load(SeqCst) != self.mark { return Err(crate::hub::Error { code: Some("canceled"), msg: "ยกเลิกแล้ว".into() }) }
        self.file.write_all(b).await?;
        self.got += b.len() as u64;
        if self.last.elapsed() > Duration::from_millis(200) { self.last = Instant::now(); self.hub.event("got", json!({ "name": self.name, "got": self.got, "all": self.all })) }
        Ok(())
    }
    /// All of it is there: its own name and time. A file that has the name already stays.
    async fn done(mut self, time: u64) -> Result<String> {
        self.file.flush().await?;
        if time > 0 { let f = self.file.try_clone().await?.into_std().await; let _ = f.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(time)); }
        let name = local_name(&self.name);
        let (stem, ext) = match name.rfind('.') { Some(i) if i > 0 => name.split_at(i), _ => (name.as_str(), "") };
        let to = (1..).map(|i| self.dir.join(if i == 1 { name.clone() } else { format!("{stem} {i}{ext}") })).find(|p| !Path::exists(p)).unwrap();
        tokio::fs::rename(&self.part, &to).await?;
        Ok(to.to_string_lossy().into_owned())
    }
}

fn whole(path: &str) -> Result<&str> {
    if path.starts_with('/') && !path.split('/').any(|p| p == "..") && !path.contains('\0') { Ok(path) } else { Err(err("โฟลเดอร์ในมือถือต้องขึ้นต้นด้วย / เช่น /sdcard/Download")) }
}

// ---- Android: `adb`'s sync service ----

async fn sync(serial: &str, id: &[u8; 4], path: &str) -> Result<TcpStream> {
    let mut s = crate::adb::open(serial, "sync:").await?;
    s.write_all(&[&id[..], &(path.len() as u32).to_le_bytes(), path.as_bytes()].concat()).await?;
    Ok(s)
}
const QUIET: Duration = Duration::from_secs(20); // a phone that left says nothing more
async fn next<const N: usize>(s: &mut TcpStream) -> Result<[u8; N]> {
    let mut b = [0; N];
    timeout(QUIET, s.read_exact(&mut b)).await.map_err(|_| err("Android ไม่ตอบ"))??;
    Ok(b)
}
fn u32_at(b: &[u8], i: usize) -> u32 { u32::from_le_bytes(b[i..i + 4].try_into().unwrap()) }
fn u64_at(b: &[u8], i: usize) -> u64 { u64::from_le_bytes(b[i..i + 8].try_into().unwrap()) }

pub async fn droid_list(serial: &str, dir: &str) -> Result<Value> {
    // the older answer has 32 bits for the size: a film of more than 4 GB would look small
    let wide = crate::adb::ask(&format!("host-serial:{serial}:features")).await.is_ok_and(|f| f.split(',').any(|f| f.trim() == "ls_v2"));
    let mut s = sync(serial, if wide { b"LIS2" } else { b"LIST" }, &format!("{}/", whole(dir)?.trim_end_matches('/'))).await?; // with the end: /sdcard is a link
    let mut l = vec![];
    loop {
        let (id, mode, size, time, n) = if wide {
            let b: [u8; 76] = next(&mut s).await?;
            (u32_at(&b, 0), if u32_at(&b, 4) == 0 { u32_at(&b, 24) } else { 0 }, u64_at(&b, 40), u64_at(&b, 56), u32_at(&b, 72))
        } else {
            let b: [u8; 20] = next(&mut s).await?;
            (u32_at(&b, 0), u32_at(&b, 4), u32_at(&b, 8) as u64, u32_at(&b, 12) as u64, u32_at(&b, 16))
        };
        if &id.to_le_bytes() == b"DONE" { break }
        if ![*b"DENT", *b"DNT2"].contains(&id.to_le_bytes()) || n > 4096 { return Err(err("อ่านโฟลเดอร์ใน Android ไม่ได้")) }
        let mut name = vec![0; n as usize];
        timeout(QUIET, s.read_exact(&mut name)).await.map_err(|_| err("Android ไม่ตอบ"))??;
        let name = String::from_utf8_lossy(&name).into_owned();
        let kind = mode & 0o170000;
        if name == "." || name == ".." || ![0o040000, 0o100000, 0o120000].contains(&kind) { continue }
        l.push(Entry { name, dir: kind != 0o100000, size, time }); // a link is mostly one to a folder
    }
    Ok(listed(l))
}

pub async fn droid_pull(hub: &Arc<Hub>, serial: &str, path: &str, dir: &str, all: u64, time: u64) -> Result<String> {
    let mut to = Coming::new(hub, whole(path)?, dir, all).await?;
    let mut s = sync(serial, b"RECV", path).await?;
    let mut b = vec![0; 64 << 10];
    loop {
        let h: [u8; 8] = next(&mut s).await?;
        let n = u32_at(&h, 4) as usize;
        match &h[..4] {
            b"DATA" if n <= b.len() => { timeout(QUIET, s.read_exact(&mut b[..n])).await.map_err(|_| err("Android ไม่ตอบ"))??; to.add(&b[..n]).await? }
            b"DONE" => return to.done(time).await,
            _ => {
                let mut why = vec![0; n.min(500)];
                let _ = timeout(QUIET, s.read_exact(&mut why)).await;
                return Err(err(format!("คัดลอกไฟล์จากมือถือไม่ได้ {}", String::from_utf8_lossy(&why).trim()).trim_end().to_owned()))
            }
        }
    }
}

// ---- iPhone: its media folder, with the photos in /DCIM ----

pub async fn ios_list(from: &dyn IdeviceProvider, dir: &str) -> Result<Value> {
    let dir = whole(dir)?.trim_end_matches('/');
    let all = async {
        let mut c = AfcClient::connect(from).await?;
        let mut l = vec![];
        for name in c.list_dir(if dir.is_empty() { "/" } else { dir }).await? {
            if name.is_empty() || name == "." || name == ".." { continue }
            let Ok(i) = c.get_file_info(format!("{dir}/{name}")).await else { continue };
            l.push(Entry { name, dir: i.st_ifmt == "S_IFDIR", size: i.size as u64, time: i.modified.and_utc().timestamp().max(0) as u64 });
        }
        Ok::<_, crate::hub::Error>(l)
    };
    Ok(listed(timeout(Duration::from_secs(60), all).await.map_err(|_| err("iPhone ไม่ตอบ"))??))
}

pub async fn ios_pull(hub: &Arc<Hub>, from: &dyn IdeviceProvider, path: &str, dir: &str, all: u64, time: u64) -> Result<String> {
    let mut to = Coming::new(hub, whole(path)?, dir, all).await?;
    let mut f = AfcClient::connect(from).await?.open_owned(path, AfcFopenMode::RdOnly).await?;
    loop {
        let b = timeout(QUIET, f.read_n(1 << 20)).await.map_err(|_| err("iPhone ไม่ตอบ"))??;
        if b.is_empty() { break }
        to.add(&b).await?;
    }
    let _ = f.close().await;
    if to.got < all { return Err(err("ไฟล์มาไม่ครบ ลองอีกครั้ง")) }
    to.done(time).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_for_this_computer() {
        for (a, b) in [("naïve 1.jpg", "naïve 1.jpg"), ("a:b?.txt", "a_b_.txt"), ("end. ", "end"), ("CON", "_CON"), ("com1.txt", "_com1.txt"), ("company.txt", "company.txt"), ("..", "_"), (".nomedia", ".nomedia"), ("x\\..\\y", "x_.._y")] { assert_eq!(local_name(a), b, "{a}") }
    }
    #[test]
    fn folders_first_then_the_newest() {
        let e = |name: &str, dir, time| Entry { name: name.into(), dir, size: 1, time };
        let v = listed(vec![e("old", false, 1), e("b", true, 9), e("new", false, 5), e("A", true, 1)]);
        assert_eq!(v.as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect::<Vec<_>>(), ["A", "b", "new", "old"]);
    }
    #[test]
    fn only_whole_paths() { assert!(whole("/sdcard/a b").is_ok()); for p in ["sdcard", "/sdcard/../data", ""] { assert!(whole(p).is_err()) } }

    #[tokio::test]
    async fn a_file_arrives_whole_or_not_at_all() {
        let d = std::env::temp_dir().join(format!("krajok-files-{}", std::process::id()));
        let (hub, to) = (Arc::new(Hub::default()), d.to_string_lossy().into_owned());
        for want in ["a.txt", "a 2.txt"] {
            let mut c = Coming::new(&hub, "/sdcard/a.txt", &to, 2).await.unwrap();
            c.add(b"hi").await.unwrap();
            let f = c.done(1_600_000_000).await.unwrap();
            assert_eq!(Path::new(&f).file_name().unwrap(), want);
            assert_eq!(std::fs::metadata(&f).unwrap().modified().unwrap(), SystemTime::UNIX_EPOCH + Duration::from_secs(1_600_000_000));
        }
        let mut c = Coming::new(&hub, "/sdcard/b.txt", &to, 2).await.unwrap();
        c.add(b"h").await.unwrap(); stop();
        assert_eq!(c.add(b"i").await.unwrap_err().code, Some("canceled")); drop(c);
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 2, "nothing left of the one that was stopped");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
