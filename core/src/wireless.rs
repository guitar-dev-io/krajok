//! Android's wireless debugging: pairing by code or by QR, and phones that announce themselves on the network.
//! The finding (mDNS) and the pairing are done by the adb server; this only asks it.

use crate::{adb, android, hub::{Hub, Result, err, problem}};
use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::Arc, time::{Duration, Instant}};
use tokio::{task::JoinHandle, time::sleep};

const PAIRING: &str = "_adb-tls-pairing._tcp";
pub(crate) const CONNECT: &str = "_adb-tls-connect._tcp";

/// A pairing that waits for the phone to scan the code. It ends when dropped.
pub struct Waiting(JoinHandle<()>);
impl Drop for Waiting {
    fn drop(&mut self) { self.0.abort() }
}

async fn ready() -> Result<()> {
    if adb::start().await { Ok(()) } else { Err(problem("noadb", "ไม่พบ adb")) }
}

fn address(a: &str) -> Result<SocketAddr> {
    a.trim().parse().map_err(|_| err("ที่อยู่ไม่ถูกต้อง เช่น 192.168.1.23:37123"))
}

/// Pairs with the six digits that the phone shows. Returns the address to connect to, if the network tells it.
pub async fn pair(addr: &str, code: &str) -> Result<Value> {
    ready().await?;
    let addr = address(addr)?;
    let code = code.trim();
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) { return Err(err("รหัสจับคู่ต้องเป็นตัวเลข 6 หลัก")) }
    pair_with(addr, code).await?;
    Ok(json!({ "udid": connect(addr).await }))
}

async fn pair_with(addr: SocketAddr, secret: &str) -> Result<()> {
    let r = adb::ask_for(&format!("host:pair:{secret}:{addr}"), 20).await?;
    if r.starts_with("Successfully paired") { Ok(()) } else { Err(err(format!("จับคู่ไม่สำเร็จ ตรวจรหัสและที่อยู่บนมือถืออีกครั้ง ({})", r.trim()))) }
}

/// The phone's port for connecting differs from the one for pairing, and comes over mDNS.
async fn connect(paired: SocketAddr) -> Option<String> {
    for _ in 0..12 {
        let near = adb::services().await.into_iter().find(|(_, k, a)| k == CONNECT && a.parse::<SocketAddr>().is_ok_and(|a| a.ip() == paired.ip()));
        if let Some((name, _, addr)) = near {
            // the server connects to a phone it knows by itself: a second connection would list it twice
            let known = adb::devices(&adb::ask("host:devices-l").await.unwrap_or_default());
            if let Some((s, _)) = known.iter().find(|(s, st)| st == "device" && is(s, &name)) { return Some(format!("{}{s}", android::PREFIX)) }
            if android::by_address(&addr).await.is_ok() { return Some(format!("{}{addr}", android::PREFIX)) }
        }
        sleep(Duration::from_millis(700)).await;
    }
    None
}

/// Returns the squares of a QR code, and waits for a phone that has scanned it. The rest is told by `pair` events.
pub async fn qr(hub: &Arc<Hub>) -> Result<(Value, Waiting)> {
    ready().await?;
    if adb::ask("host:mdns:check").await.is_ok_and(|r| r.contains("ERROR")) {
        return Err(problem("nomdns", "adb ในเครื่องนี้ค้นหาอุปกรณ์ในเครือข่ายไม่ได้ ใช้รหัสจับคู่แทน"));
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let (name, secret) = (format!("krajok-{}", &id[..8]), id[8..20].to_owned());
    let hub = hub.clone();
    let code = squares(&payload(&name, &secret))?;
    let wait = tokio::spawn(async move {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(180) {
            let found = adb::services().await.into_iter().find(|(n, k, _)| k == PAIRING && *n == name).and_then(|(_, _, a)| a.parse().ok());
            if let Some(addr) = found {
                hub.event("pair", json!({ "state": "pairing" }));
                return match pair_with(addr, &secret).await {
                    Ok(()) => hub.event("pair", json!({ "state": "paired", "udid": connect(addr).await })),
                    Err(e) => hub.event("pair", json!({ "state": "error", "why": e.msg })),
                };
            }
            sleep(Duration::from_secs(1)).await;
        }
        hub.event("pair", json!({ "state": "error", "why": "หมดเวลารอสแกน ลองสร้างรหัสใหม่" }));
    });
    Ok((code, Waiting(wait)))
}

/// What Android's scanner expects.
fn payload(name: &str, secret: &str) -> String {
    format!("WIFI:T:ADB;S:{name};P:{secret};;")
}

/// Rows of 0 and 1.
pub fn squares(s: &str) -> Result<Value> {
    let q = QrCode::encode_text(s, QrCodeEcc::Medium).map_err(|_| err("สร้าง QR ไม่ได้"))?;
    let rows: Vec<String> = (0..q.size()).map(|y| (0..q.size()).map(|x| if q.get_module(x, y) { '1' } else { '0' }).collect()).collect();
    Ok(json!({ "rows": rows }))
}

/// Phones with wireless debugging on that the adb server is not connected to.
pub async fn nearby() -> Vec<Value> {
    let (near, known) = tokio::join!(adb::services(), adb::ask("host:devices-l"));
    let known = adb::devices(&known.unwrap_or_default());
    not_yet(near, &known).into_iter().map(|(name, addr)| json!({ "name": name, "addr": addr })).collect()
}

/// A serial that adb made of the announced name: `name._adb-tls-connect._tcp`.
pub(crate) fn is(serial: &str, name: &str) -> bool {
    serial.strip_prefix(name).is_some_and(|r| r.is_empty() || r.starts_with('.'))
}

fn not_yet(near: Vec<(String, String, String)>, known: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for (name, kind, addr) in near {
        if (kind == CONNECT || kind == "_adb._tcp") && !known.iter().any(|(s, st)| st != "offline" && (*s == addr || is(s, &name))) && !out.iter().any(|o| o.0 == name) {
            out.push((name, addr));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_for_the_scanner() {
        assert_eq!(payload("krajok-1", "abc"), "WIFI:T:ADB;S:krajok-1;P:abc;;");
        let v = squares(&payload("krajok-12345678", "0123456789ab")).unwrap();
        let rows = v["rows"].as_array().unwrap();
        assert!(rows.len() >= 21 && rows.iter().all(|r| r.as_str().unwrap().len() == rows.len()));
        assert!(rows[0].as_str().unwrap().starts_with("1111111")); // a corner
    }

    #[test]
    fn only_phones_that_are_not_connected() {
        let s = |a: &str, b: &str, c: &str| (a.to_owned(), b.to_owned(), c.to_owned());
        let near = vec![s("adb-A", CONNECT, "10.0.0.1:4000"), s("adb-B", CONNECT, "10.0.0.2:4000"), s("adb-C", CONNECT, "10.0.0.3:4000"), s("x", PAIRING, "10.0.0.4:4000")];
        let known = [("adb-A._adb-tls-connect._tcp".to_owned(), "device".to_owned()), ("10.0.0.2:4000".to_owned(), "device".to_owned())];
        assert_eq!(not_yet(near, &known), [("adb-C".to_owned(), "10.0.0.3:4000".to_owned())]);
    }
}
