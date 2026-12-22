//! Android's debug bridge: this talks to the adb server on this computer, and starts one when there is none.
//! It stays when this program ends, as other programs and windows may use it by then.

use crate::hub::{Result, err, problem};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpStream, process::Command, time::timeout};

fn port() -> u16 {
    std::env::var("ANDROID_ADB_SERVER_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(5037)
}

/// The user's own adb goes first: two versions would keep ending each other's server.
fn find() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };
    let var = |v: &str| std::env::var_os(v).map(PathBuf::from);
    if let Some(p) = var("KRAJOK_ADB").filter(|p| p.is_file()) { return Some(p) } // chosen in the settings
    let mut dirs: Vec<PathBuf> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"].iter().filter_map(|v| var(v)).map(|d| d.join("platform-tools")).collect();
    dirs.extend(var("HOME").map(|d| d.join("Library/Android/sdk/platform-tools")));
    dirs.extend(var("LOCALAPPDATA").map(|d| d.join(r"Android\Sdk\platform-tools")));
    dirs.extend(std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default());
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    dirs.extend(std::env::current_exe().ok().and_then(|p| Some(p.parent()?.to_path_buf())));
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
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
pub async fn run(serial: &str, cmd: &str, input: &[u8]) -> Result<String> {
    let mut s = open(serial, &format!("exec:{cmd} 2>&1")).await?;
    s.write_all(input).await?;
    let mut b = Vec::new();
    s.read_to_end(&mut b).await?;
    Ok(String::from_utf8_lossy(&b).into())
}

/// Runs a short command that has to answer in time.
pub async fn quick(serial: &str, cmd: &str, secs: u64) -> Result<String> {
    timeout(Duration::from_secs(secs), run(serial, cmd, &[])).await.map_err(|_| silent())?
}

/// Writes a file on the phone.
pub async fn push(serial: &str, path: &str, data: &[u8]) -> Result<()> {
    let mut s = open(serial, "sync:").await?;
    let head = |id: &[u8; 4], n: usize| [&id[..], &(n as u32).to_le_bytes()].concat();
    let to = format!("{path},33188"); // -rw-r--r--
    s.write_all(&[head(b"SEND", to.len()), to.into_bytes()].concat()).await?;
    for c in data.chunks(64 * 1024) {
        s.write_all(&head(b"DATA", c.len())).await?;
        s.write_all(c).await?;
    }
    s.write_all(&head(b"DONE", 1_700_000_000)).await?;
    let mut r = [0; 8];
    s.read_exact(&mut r).await?;
    if &r[..4] == b"OKAY" { Ok(()) } else { Err(err("คัดลอกไฟล์ไปที่ Android ไม่ได้")) }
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
