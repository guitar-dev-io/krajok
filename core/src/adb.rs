//! Android's debug bridge: this talks to the adb server on this computer, and starts one when there is none.

use crate::hub::{Result, err, problem};
use std::{path::PathBuf, process::Stdio, sync::atomic::{AtomicBool, Ordering::SeqCst}, time::Duration};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpStream, process::Command, time::timeout};

/// Whether the running server was started here; it then ends with this program.
static OURS: AtomicBool = AtomicBool::new(false);

fn port() -> u16 {
    std::env::var("ANDROID_ADB_SERVER_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(5037)
}

/// The user's own adb goes first: two versions would keep ending each other's server.
fn find() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };
    let var = |v: &str| std::env::var_os(v).map(PathBuf::from);
    let mut dirs: Vec<PathBuf> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"].iter().filter_map(|v| var(v)).map(|d| d.join("platform-tools")).collect();
    dirs.extend(var("HOME").map(|d| d.join("Library/Android/sdk/platform-tools")));
    dirs.extend(var("LOCALAPPDATA").map(|d| d.join(r"Android\Sdk\platform-tools")));
    dirs.extend(std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default());
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    dirs.extend(std::env::current_exe().ok().and_then(|p| Some(p.parent()?.to_path_buf())));
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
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
    let ok = matches!(timeout(Duration::from_secs(10), c.status()).await, Ok(Ok(s)) if s.success());
    OURS.fetch_or(ok, SeqCst);
    ok
}

pub async fn stop() {
    if OURS.swap(false, SeqCst) {
        let _ = ask("host:kill").await;
    }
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
    let mut s = connect().await?;
    send(&mut s, what).await?;
    block(&mut s).await
}

/// A service on the phone: from here on, the socket is that service's.
pub async fn open(serial: &str, service: &str) -> Result<TcpStream> {
    let mut s = connect().await?;
    send(&mut s, &format!("host:transport:{serial}")).await?;
    send(&mut s, service).await?;
    Ok(s)
}

/// Runs a command to its end, with `input` as its standard input.
pub async fn run(serial: &str, cmd: &str, input: &[u8]) -> Result<String> {
    let mut s = open(serial, &format!("exec:{cmd} 2>&1")).await?;
    s.write_all(input).await?;
    let mut b = Vec::new();
    s.read_to_end(&mut b).await?;
    Ok(String::from_utf8_lossy(&b).into())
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

#[cfg(test)]
mod tests {
    #[test]
    fn device_list() {
        let v = super::devices("abc123  device product:x model:Y\n192.168.1.5:5555 offline\nzz unauthorized usb:1\n\n");
        assert_eq!(v, [("abc123", "device"), ("192.168.1.5:5555", "offline"), ("zz", "unauthorized")].map(|(a, b)| (a.to_owned(), b.to_owned())));
    }
}
