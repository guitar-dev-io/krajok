//! Android's debug bridge: this talks to the adb server on this computer, and starts one when there is none.
//! It stays when this program ends, as other programs and windows may use it by then.

use crate::hub::{Result, err, problem};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::{AsyncRead, AsyncReadExt, AsyncWriteExt}, net::TcpStream, process::Command, time::timeout};

fn port() -> u16 {
    std::env::var("ANDROID_ADB_SERVER_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(5037)
}

/// The user's own adb goes first: two versions would keep ending each other's server.
pub fn find() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };
    let var = |v: &str| std::env::var_os(v).map(PathBuf::from);
    if let Some(p) = var("KRAJOK_ADB").filter(|p| p.is_file()) { return Some(p) } // chosen in the settings
    let mut dirs: Vec<PathBuf> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"].iter().filter_map(|v| var(v)).map(|d| d.join("platform-tools")).collect();
    dirs.extend(var("HOME").map(|d| d.join("Library/Android/sdk/platform-tools")));
    dirs.extend(var("LOCALAPPDATA").map(|d| d.join(r"Android\Sdk\platform-tools")));
    dirs.extend(std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default());
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    if let Some(p) = dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file()) { return Some(p) }
    let own = std::env::current_exe().ok()?.with_file_name(exe);
    if !own.is_file() { return None }
    #[cfg(windows)]
    if let Some(p) = var("LOCALAPPDATA").and_then(|d| kept(own.parent()?, &d.join(r"Kajok\adb"))) { return Some(p) }
    Some(own)
}

/// Windows lets nobody replace or remove a program that runs, and the server runs on after Kajok: Kajok's own adb runs from a
/// copy in `to`, so that Kajok can be updated and removed. A copy in use stays as it is.
#[cfg(any(windows, test))]
fn kept(from: &std::path::Path, to: &std::path::Path) -> Option<PathBuf> {
    std::fs::create_dir_all(to).ok()?;
    for f in ["AdbWinApi.dll", "AdbWinUsbApi.dll", "adb.exe"] {
        let (a, b) = (from.join(f), to.join(f));
        let size = |p: &std::path::Path| std::fs::metadata(p).ok().map(|m| m.len());
        if (!b.is_file() || size(&a) != size(&b)) && std::fs::copy(&a, &b).is_err() && !b.is_file() { return None }
    }
    Some(to.join("adb.exe"))
}

/// Where adb is, and whether its server answers. The server may be another program's.
pub async fn about() -> (Option<String>, bool) {
    (find().map(|p| p.display().to_string()), TcpStream::connect(("127.0.0.1", port())).await.is_ok())
}

/// Starts the server if none answers. False without any adb.
pub async fn start() -> bool {
    if TcpStream::connect(("127.0.0.1", port())).await.is_ok() {
        return true;
    }
    // the tests have a server of their own: a real one in its place would stay for good, and hold the USB of the phones that are here
    if std::env::var("KRAJOK_ADB_START").as_deref() == Ok("no") { return false }
    let Some(bin) = find() else { return false };
    let mut c = Command::new(bin);
    c.args(["-P", &port().to_string(), "start-server"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    matches!(timeout(Duration::from_secs(10), c.status()).await, Ok(Ok(s)) if s.success())
}

async fn send(s: &mut TcpStream, what: &str) -> Result<()> {
    s.write_all(format!("{:04x}{what}", what.len()).as_bytes()).await?;
    let mut st = [0; 4];
    s.read_exact(&mut st).await?;
    if &st == b"OKAY" {
        return Ok(());
    }
    let why = block(s).await.unwrap_or_default();
    Err(if why.contains("unauthorized") { unauthorized() } else { err(format!("adb: {why}")) })
}

pub fn unauthorized() -> crate::hub::Error {
    problem("adbauth", "Android ยังไม่อนุญาตคอมพิวเตอร์เครื่องนี้")
}

async fn block(s: &mut TcpStream) -> Result<String> {
    let mut n = [0; 4];
    s.read_exact(&mut n).await?;
    let n = std::str::from_utf8(&n).ok().and_then(|n| usize::from_str_radix(n, 16).ok()).ok_or_else(|| err("adb: bad answer"))?;
    let mut b = vec![0; n];
    s.read_exact(&mut b).await?;
    Ok(String::from_utf8_lossy(&b).into())
}

async fn connect() -> Result<TcpStream> {
    let s = TcpStream::connect(("127.0.0.1", port())).await.map_err(|_| problem("noadb", "ติดต่อ adb ไม่ได้"))?;
    s.set_nodelay(true)?;
    Ok(s)
}

/// A question to the server itself.
pub async fn ask(what: &str) -> Result<String> {
    ask_for(what, 6).await
}

/// The same for answers that take longer. Without a limit, a phone that left the network would hold everything up.
pub async fn ask_for(what: &str, secs: u64) -> Result<String> {
    let all = async {
        let mut s = connect().await?;
        send(&mut s, what).await?;
        block(&mut s).await
    };
    timeout(Duration::from_secs(secs), all).await.map_err(|_| silent())?
}

fn silent() -> crate::hub::Error {
    err("adb ไม่ตอบ ตรวจสายหรือ WiFi ของมือถือ")
}

/// A service on the phone: from here on, the socket is that service's.
pub async fn open(serial: &str, service: &str) -> Result<TcpStream> {
    let all = async {
        let mut s = connect().await?;
        send(&mut s, &format!("host:transport:{serial}")).await?;
        send(&mut s, service).await?;
        Ok(s)
    };
    timeout(Duration::from_secs(8), all).await.map_err(|_| silent())?
}

/// Runs a command to its end, with `input` as its standard input.
pub async fn run(serial: &str, cmd: &str, input: &[u8]) -> Result<String> { run_from(serial, cmd, input, |_| {}).await }

/// The same with an input that is read as it goes, a piece at a time.
pub async fn run_from(serial: &str, cmd: &str, mut from: impl AsyncRead + Unpin, mut told: impl FnMut(u64)) -> Result<String> {
    let mut s = open(serial, &format!("exec:{cmd} 2>&1")).await?;
    let (mut b, mut sent) = (vec![0; 64 * 1024], 0);
    let went: std::io::Result<()> = async {
        loop {
            let n = from.read(&mut b).await?;
            if n == 0 { return Ok(()) }
            s.write_all(&b[..n]).await?;
            sent += n as u64;
            told(sent);
        }
    }.await;
    // a command that ended before it read all has said why
    let mut out = Vec::new();
    let read = s.read_to_end(&mut out).await;
    if out.is_empty() { went?; read?; }
    Ok(String::from_utf8_lossy(&out).into())
}

/// What a command says until it ends, up to `max` bytes and `secs`; the word tells why it was cut off.
pub async fn hear(serial: &str, cmd: &str, max: u64, secs: u64) -> Result<(String, Option<&'static str>)> {
    let s = open(serial, &format!("exec:{cmd}")).await?;
    let (mut s, mut out) = (s.take(max), Vec::new());
    let cut = match timeout(Duration::from_secs(secs), s.read_to_end(&mut out)).await { Err(_) => Some("time"), Ok(r) => { r?; (s.limit() == 0).then_some("size") } };
    Ok((String::from_utf8_lossy(&out).into(), cut))
}

/// Runs a short command that has to answer in time.
pub async fn quick(serial: &str, cmd: &str, secs: u64) -> Result<String> {
    timeout(Duration::from_secs(secs), run(serial, cmd, &[])).await.map_err(|_| silent())?
}

/// Writes a small file on the phone.
pub async fn push(serial: &str, path: &str, data: &[u8]) -> Result<()> { send_file(serial, path, data, 1_700_000_000, |_| {}).await }

/// Writes a file on the phone as it is read, a piece at a time. `time`: when it was changed last, in seconds; `told` hears how much went.
pub async fn send_file(serial: &str, path: &str, mut from: impl AsyncRead + Unpin, time: u32, mut told: impl FnMut(u64)) -> Result<()> {
    let mut s = open(serial, "sync:").await?;
    let head = |id: &[u8; 4], n: u32| [&id[..], &n.to_le_bytes()].concat();
    let to = format!("{path},33188"); // -rw-r--r--
    s.write_all(&[head(b"SEND", to.len() as u32), to.into_bytes()].concat()).await?;
    let (mut b, mut sent) = (vec![0; 8 + 64 * 1024], 0);
    b[..4].copy_from_slice(b"DATA");
    let went: std::io::Result<()> = async {
        loop {
            let n = from.read(&mut b[8..]).await?;
            if n == 0 { break }
            b[4..8].copy_from_slice(&(n as u32).to_le_bytes());
            s.write_all(&b[..8 + n]).await?;
            sent += n as u64;
            told(sent);
        }
        s.write_all(&head(b"DONE", time)).await
    }.await;
    // a phone that refuses says why and closes, maybe in the middle of the file
    let mut r = [0; 8];
    if let Err(e) = s.read_exact(&mut r).await { return Err(went.err().unwrap_or(e).into()) }
    if &r[..4] == b"OKAY" { return Ok(went?) }
    let mut why = vec![0; u32::from_le_bytes([r[4], r[5], r[6], r[7]]).min(500) as usize];
    let _ = s.read_exact(&mut why).await;
    Err(err(format!("คัดลอกไฟล์ไปที่ Android ไม่ได้ {}", String::from_utf8_lossy(&why).trim_matches('\0').trim()).trim_end().to_owned()))
}

/// (serial, state) of every phone that the server knows.
pub fn devices(list: &str) -> Vec<(String, String)> {
    list.lines().filter_map(|l| {
        let mut w = l.split_whitespace();
        Some((w.next()?.to_owned(), w.next()?.to_owned()))
    }).collect()
}

/// What the server's mDNS finds on the network: (instance, kind, address). Empty from a server without mDNS.
pub async fn services() -> Vec<(String, String, String)> {
    ask("host:mdns:services").await.map(|l| parse_services(&l)).unwrap_or_default()
}

fn parse_services(l: &str) -> Vec<(String, String, String)> {
    l.lines().filter_map(|l| {
        let mut w = l.split('\t').map(str::trim);
        let (name, kind, addr) = (w.next()?, w.next()?, w.next()?);
        addr.parse::<std::net::SocketAddr>().ok()?;
        Some((name.to_owned(), kind.trim_end_matches('.').to_owned(), addr.to_owned()))
    }).collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn own_adb_runs_from_a_copy() {
        let d = std::env::temp_dir().join(format!("kajok-adb-{}", std::process::id()));
        let (from, to) = (d.join("app"), d.join("kept"));
        std::fs::create_dir_all(&from).unwrap();
        assert!(super::kept(&from, &to).is_none(), "nothing to copy");
        for f in ["AdbWinApi.dll", "AdbWinUsbApi.dll", "adb.exe"] { std::fs::write(from.join(f), "one").unwrap() }
        assert_eq!(super::kept(&from, &to), Some(to.join("adb.exe")));
        std::fs::write(from.join("adb.exe"), "newer").unwrap();
        super::kept(&from, &to).unwrap();
        assert_eq!(std::fs::read(to.join("adb.exe")).unwrap(), b"newer");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn mdns_list() {
        let v = super::parse_services("adb-R5-x1\t_adb-tls-connect._tcp.\t192.168.1.9:37001\nstudio-a\t_adb-tls-pairing._tcp\t192.168.1.9:40001\nbroken\t_adb._tcp\t\n\n");
        assert_eq!(v, [("adb-R5-x1", "_adb-tls-connect._tcp", "192.168.1.9:37001"), ("studio-a", "_adb-tls-pairing._tcp", "192.168.1.9:40001")]
            .map(|(a, b, c)| (a.to_owned(), b.to_owned(), c.to_owned())));
    }

    #[test]
    fn device_list() {
        let v = super::devices("abc123  device product:x model:Y\n192.168.1.5:5555 offline\nzz unauthorized usb:1\n\n");
        assert_eq!(v, [("abc123", "device"), ("192.168.1.5:5555", "offline"), ("zz", "unauthorized")].map(|(a, b)| (a.to_owned(), b.to_owned())));
    }
}
