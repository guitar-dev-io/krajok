//! Android's debug bridge: this talks to the adb server on this computer, and starts one when there is none.
//! It stays when this program ends, as other programs and windows may use it by then.

use crate::hub::{Result, err, problem};
use std::{net::SocketAddr, path::PathBuf, process::Stdio, sync::Mutex, time::{Duration, Instant}};
use tokio::{io::{AsyncRead, AsyncReadExt, AsyncWriteExt}, net::TcpStream, process::Command, time::{sleep, timeout}};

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

/// The adb that may be started here, if any.
fn startable() -> Option<PathBuf> {
    // the tests have a server of their own: a real one in its place would stay for good, and hold the USB of the phones that are here
    if std::env::var("KRAJOK_ADB_START").as_deref() == Ok("no") { None } else { find() }
}

fn quiet(bin: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(bin);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    c
}

async fn held() -> bool { TcpStream::connect(("127.0.0.1", port())).await.is_ok() }

async fn answers() -> bool { ask_for("host:version", 3).await.is_ok() }

/// Starts the server if there is none. One that is there and says nothing is left alone, and that is the error `adbhung`:
/// other programs use it too, so only the user ends it (`restart`).
pub async fn start() -> Result<()> {
    if held().await { return if answers().await { Ok(()) } else { Err(problem("adbhung", "adb ไม่ตอบ ลองรีสตาร์ต adb")) } }
    let Some(bin) = startable() else { return Err(problem("noadb", "ไม่พบ adb")) };
    let done = timeout(Duration::from_secs(10), quiet(bin).args(["-P", &port().to_string(), "start-server"]).status()).await;
    if matches!(done, Ok(Ok(s)) if s.success()) { Ok(()) } else { Err(problem("noadb", "เปิด adb ไม่ได้")) }
}

/// The addresses that were connected when the server last said so: one that hangs cannot be asked.
static CALLED: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn addresses(all: &[(String, String)]) -> Vec<String> {
    all.iter().map(|d| d.0.clone()).filter(|s| s.parse::<SocketAddr>().is_ok()).collect()
}

/// Every phone the server knows. Remembers which were called by their address.
pub async fn phones(secs: u64) -> Result<Vec<(String, String)>> {
    let all = devices(&ask_for("host:devices-l", secs).await?);
    *CALLED.lock().unwrap() = addresses(&all);
    Ok(all)
}

/// Ends the server, by force if it hangs, starts it again and calls the phones on Wi-Fi back. Only when the user asks:
/// it cuts off every program that uses adb. Returns how many phones are ready.
pub async fn restart() -> Result<usize> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    if startable().is_none() { return Err(problem("noadb", "ไม่พบ adb")) } // what cannot be started again is not ended
    let before = phones(3).await.ok();
    let called = CALLED.lock().unwrap().clone();
    if held().await { end().await?; }
    start().await?;
    futures_util::future::join_all(called.iter().map(|a| { let q = format!("host:connect:{a}"); async move { let _ = ask_for(&q, 8).await; } })).await;
    // the phones on a cable come one after the other
    let ready = |l: &[(String, String)]| l.iter().filter(|d| d.1 == "device").count();
    let (want, until) = (before.map(|l| ready(&l)), Instant::now() + Duration::from_secs(5));
    loop {
        let n = phones(3).await.map(|l| ready(&l)).unwrap_or(0);
        if want.is_some_and(|w| n >= w) || Instant::now() > until { return Ok(n) }
        sleep(Duration::from_millis(250)).await;
    }
}

/// Ends the server that is there: it is asked to, and if it does not go, its process is ended.
async fn end() -> Result<()> {
    let asked = async { let mut s = connect().await?; send(&mut s, "host:kill").await };
    if matches!(timeout(Duration::from_secs(3), asked).await, Ok(Ok(()))) {
        for _ in 0..20 {
            sleep(Duration::from_millis(100)).await;
            if !held().await { return Ok(()) }
        }
        if answers().await { return Ok(()) } // another program has started a new one by now
    }
    let Some((pid, name)) = holder(port()).await else {
        return if held().await { Err(err("ปิด adb ที่ค้างไม่ได้ ลองรีสตาร์ตคอมพิวเตอร์")) } else { Ok(()) };
    };
    if !name.eq_ignore_ascii_case("adb") && !name.eq_ignore_ascii_case("adb.exe") {
        return Err(err(format!("พอร์ตของ adb ถูกโปรแกรมอื่นใช้อยู่: {name}")));
    }
    kill(pid).await;
    for _ in 0..30 {
        if !held().await { return Ok(()) }
        sleep(Duration::from_millis(100)).await;
    }
    Err(err("ปิด adb ที่ค้างไม่ได้ ลองรีสตาร์ตคอมพิวเตอร์"))
}

async fn said(bin: &str, args: &[&str]) -> Option<String> {
    let mut c = quiet(bin);
    c.args(args).stdout(Stdio::piped()).kill_on_drop(true);
    Some(String::from_utf8_lossy(&timeout(Duration::from_secs(8), c.output()).await.ok()?.ok()?.stdout).into())
}

/// The process that listens on a port of this computer, and its program's name.
#[cfg(unix)]
async fn holder(port: u16) -> Option<(u32, String)> {
    let bin = if cfg!(target_os = "macos") { "/usr/sbin/lsof" } else { "lsof" };
    parse_lsof(&said(bin, &["-nP", "-a", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fpc"]).await?)
}

#[cfg(any(unix, test))]
fn parse_lsof(l: &str) -> Option<(u32, String)> {
    let of = |c: char| l.lines().find_map(|l| l.strip_prefix(c));
    Some((of('p')?.parse().ok()?, of('c')?.to_owned()))
}

#[cfg(windows)]
async fn holder(port: u16) -> Option<(u32, String)> {
    let pid = parse_netstat(&said("netstat", &["-ano", "-p", "TCP"]).await?, port)?;
    let l = said("tasklist", &["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"]).await?;
    Some((pid, l.trim().strip_prefix('"')?.split('"').next()?.to_owned()))
}

/// The word for a port that listens is in the language of Windows; that nobody is at the other end is not.
#[cfg(any(windows, test))]
fn parse_netstat(l: &str, port: u16) -> Option<u32> {
    l.lines().find_map(|l| {
        let w: Vec<_> = l.split_whitespace().collect();
        (w.len() >= 5 && w[1].ends_with(&format!(":{port}")) && w[2].ends_with(":0")).then(|| w[w.len() - 1].parse().ok())?
    })
}

async fn kill(pid: u32) {
    #[cfg(unix)]
    unsafe { libc::kill(pid as i32, libc::SIGKILL); }
    #[cfg(windows)]
    let _ = said("taskkill", &["/F", "/PID", &pid.to_string()]).await;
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

/// Asks for a change: the first OKAY is for the question, the second one for what was done.
async fn done(s: &mut TcpStream) -> Result<()> {
    let mut st = [0; 4];
    s.read_exact(&mut st).await?;
    if &st == b"OKAY" { return Ok(()) }
    Err(err(format!("adb: {}", block(s).await.unwrap_or_default())))
}
pub async fn tell(what: &str) -> Result<()> {
    let all = async { let mut s = connect().await?; send(&mut s, what).await?; done(&mut s).await };
    timeout(Duration::from_secs(6), all).await.map_err(|_| silent())?
}
/// The same two for the adb on the phone.
pub async fn tell_phone(serial: &str, what: &str) -> Result<()> {
    let mut s = open(serial, what).await?;
    timeout(Duration::from_secs(6), done(&mut s)).await.map_err(|_| silent())?
}
pub async fn ask_phone(serial: &str, what: &str) -> Result<String> {
    let mut s = open(serial, what).await?;
    timeout(Duration::from_secs(6), block(&mut s)).await.map_err(|_| silent())?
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
    fn who_listens() {
        assert_eq!(super::parse_lsof("p1119\ncadb\nf4\n"), Some((1119, "adb".into())));
        assert_eq!(super::parse_lsof(""), None);
        let l = "\r\n  Proto  Local Address  Foreign Address  State  PID\r\n  TCP    127.0.0.1:15037  0.0.0.0:0  LISTENING  7\r\n  TCP    127.0.0.1:50122  127.0.0.1:5037  ESTABLISHED  8\r\n  TCP    127.0.0.1:5037  127.0.0.1:50122  ESTABLISHED  9\r\n  TCP    127.0.0.1:5037  0.0.0.0:0  ABHÖREN  42\r\n";
        assert_eq!(super::parse_netstat(l, 5037), Some(42));
        assert_eq!(super::parse_netstat(l, 5038), None);
    }

    /// Not a test of its own: `ends_one_that_hangs` runs it from a copy of this program that is called adb.
    #[test]
    #[ignore]
    fn hangs() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        std::fs::write(std::env::var_os("KRAJOK_HANGS").unwrap(), l.local_addr().unwrap().port().to_string()).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(60));
    }

    #[tokio::test]
    async fn ends_one_that_hangs() {
        let d = std::env::temp_dir().join(format!("kajok-hangs-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (exe, told) = (d.join(if cfg!(windows) { "adb.exe" } else { "adb" }), d.join("port"));
        std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        let mut p = std::process::Command::new(&exe).args(["--exact", "adb::tests::hangs", "--ignored"]).env("KRAJOK_HANGS", &told).stdout(std::process::Stdio::null()).spawn().unwrap();
        let mut port = 0;
        for _ in 0..200 {
            if let Some(n) = std::fs::read_to_string(&told).ok().and_then(|t| t.parse().ok()) { port = n; break }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let found = super::holder(port).await;
        if let Some((pid, _)) = found { if pid == p.id() { super::kill(pid).await } }
        let ended = (0..60).any(|_| { std::thread::sleep(std::time::Duration::from_millis(50)); p.try_wait().unwrap().is_some() });
        let _ = p.kill(); let _ = p.wait();
        let _ = std::fs::remove_dir_all(d);
        assert_eq!(found.map(|(pid, n)| (pid, n.trim_end_matches(".exe").to_owned())), Some((p.id(), "adb".into())));
        assert!(ended);
    }

    #[test]
    fn device_list() {
        let v = super::devices("abc123  device product:x model:Y\n192.168.1.5:5555 offline\nzz unauthorized usb:1\n\n");
        assert_eq!(v, [("abc123", "device"), ("192.168.1.5:5555", "offline"), ("zz", "unauthorized")].map(|(a, b)| (a.to_owned(), b.to_owned())));
    }
}
