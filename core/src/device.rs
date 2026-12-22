//! Finding phones, pairing, and Apple's developer services, all through `idevice`.

use crate::hub::{Hub, Result, err, problem};
use idevice::{
    IdeviceError, IdeviceService,
    amfi::AmfiClient,
    core_device_proxy::CoreDeviceProxy,
    cryptexd::{Cryptex1Assets, install_ddi, installed_ddi},
    heartbeat::HeartbeatClient,
    lockdown::LockdownClient,
    mobile_image_mounter::ImageMounter,
    pairing_file::PairingFile,
    provider::{IdeviceProvider, TcpProvider},
    rsd::RsdHandshake,
    tcp::handle::AdapterHandle,
    usbmuxd::{Connection, UsbmuxdAddr, UsbmuxdDevice},
};
use serde_json::{Value, json};
use std::{collections::HashMap, net::IpAddr, path::{Path, PathBuf}, sync::Arc, time::Duration};
use tokio::{task::JoinHandle, time::{sleep, timeout}};

pub type Provider = Arc<dyn IdeviceProvider>;
const LABEL: &str = "Krajok";
const MIN_IOS: u32 = 16;

fn mux() -> UsbmuxdAddr {
    UsbmuxdAddr::from_env_var().unwrap_or_default()
}

/// One entry per phone, the cable before Wi-Fi.
async fn devices() -> Result<Vec<UsbmuxdDevice>> {
    let no = |_| problem("nomux", "ติดต่อบริการ USB ของ Apple ไม่ได้");
    let all = mux().connect(1).await.map_err(no)?.get_devices().await.map_err(no)?;
    let mut one: Vec<UsbmuxdDevice> = Vec::new();
    for d in all {
        match one.iter_mut().find(|o| o.udid == d.udid) {
            None => one.push(d),
            Some(o) if d.connection_type == Connection::Usb => *o = d,
            Some(_) => {}
        }
    }
    Ok(one)
}

pub async fn lockdown(p: &Provider) -> std::result::Result<LockdownClient, IdeviceError> {
    let mut l = LockdownClient::connect(&**p).await?;
    l.start_session(&p.get_pairing_file().await?).await?;
    Ok(l)
}

async fn text(l: &mut LockdownClient, key: &str) -> String {
    l.get_value(Some(key), None).await.ok().and_then(|v| v.into_string()).unwrap_or_default()
}

/// (major, minor)
pub fn version(s: &str) -> (u32, u32) {
    let mut n = s.split('.').map(|x| x.parse().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0))
}

pub async fn list() -> Result<Value> {
    // side by side: one that does not answer holds up only itself
    let all = devices().await?.into_iter().map(|d| async move {
        let p: Provider = Arc::new(d.to_provider(mux(), LABEL));
        let conn = if matches!(d.connection_type, Connection::Network(_)) { "Network" } else { "USB" };
        let mut v = json!({ "udid": d.udid, "conn": conn, "name": "iPhone", "paired": false });
        if let Ok(Ok(mut l)) = timeout(Duration::from_secs(4), lockdown(&p)).await {
            let ver = text(&mut l, "ProductVersion").await;
            v["mode"] = match version(&ver).0 { 27.. => "native", MIN_IOS.. => "view", _ => "old" }.into();
            v["name"] = text(&mut l, "DeviceName").await.into();
            v["model"] = text(&mut l, "ProductType").await.into();
            v["version"] = ver.into();
            v["paired"] = true.into();
        }
        v
    });
    Ok(futures_util::future::join_all(all).await.into())
}

pub async fn by_udid(udid: &str) -> Result<(Provider, bool)> {
    let d = devices().await?.into_iter().find(|d| d.udid == udid).ok_or_else(|| problem("gone", "ไม่พบ iPhone เครื่องนี้แล้ว"))?;
    let usb = d.connection_type == Connection::Usb;
    Ok((Arc::new(d.to_provider(mux(), LABEL)), usb))
}

pub async fn on_cable() -> usize {
    devices().await.map_or(0, |d| d.iter().filter(|d| d.connection_type == Connection::Usb).count())
}

/// The phone again, after it left the cable for a moment.
pub async fn back(udid: &str) -> Result<Provider> {
    let mut last = err("iPhone ไม่กลับมาหลังเปิดภาพสด ถอดสายแล้วเสียบใหม่");
    for _ in 0..30 {
        match by_udid(udid).await {
            Ok((p, _)) => match timeout(Duration::from_secs(4), lockdown(&p)).await {
                Ok(Ok(_)) => return Ok(p),
                Ok(Err(e)) => last = e.into(),
                Err(_) => {}
            },
            Err(e) => last = e,
        }
        sleep(Duration::from_millis(400)).await;
    }
    Err(last)
}

/// A phone at an address on the network. It must have been paired with this computer:
/// the pairing record that opens it is the one of `known` that it accepts.
pub async fn by_address(addr: &str, known: &[String]) -> Result<(Provider, String)> {
    let ip: IpAddr = addr.trim().parse().map_err(|_| err("ที่อยู่ IP ไม่ถูกต้อง เช่น 192.168.1.23"))?;
    let mut ids: Vec<String> = devices().await?.into_iter().map(|d| d.udid).collect();
    ids.extend(known.iter().filter(|k| !ids.contains(k)).cloned().collect::<Vec<_>>());
    let mut last = err("ยังไม่เคยจับคู่ iPhone กับคอมพิวเตอร์นี้ เสียบสายครั้งแรกก่อน");
    for id in ids {
        let Ok(pairing_file) = pairing(&id).await else { continue };
        let p: Provider = Arc::new(TcpProvider { addr: ip, scope_id: None, pairing_file, label: LABEL.into() });
        match timeout(Duration::from_secs(5), lockdown(&p)).await {
            Ok(Ok(_)) => return Ok((p, id)),
            Ok(Err(e)) => last = e.into(),
            Err(_) => return Err(err("iPhone ไม่ตอบที่ที่อยู่นี้ ตรวจว่าเปิด “ให้ต่อผ่าน WiFi ได้” แล้วและอยู่ WiFi เดียวกัน")),
        }
    }
    Err(last)
}

async fn pairing(udid: &str) -> std::result::Result<PairingFile, IdeviceError> {
    mux().connect(1).await?.get_pair_record(udid).await
}

/// Without an answer to these the phone closes its network services. usbmuxd does it for
/// the phones that it lists, not for one reached by address.
pub fn keep_alive(p: Provider) -> JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            if let Ok(mut h) = HeartbeatClient::connect(&*p).await {
                let mut wait = 15;
                while let Ok(next) = h.get_marco(wait).await {
                    wait = next + 5;
                    if h.send_polo().await.is_err() {
                        break;
                    }
                }
            }
            sleep(Duration::from_secs(1)).await;
        }
    })
}

/// A paired phone's version, pairing first when needed.
pub async fn ready(hub: &Hub, p: &Provider, udid: Option<&str>) -> Result<(u32, u32)> {
    let mut l = match lockdown(p).await {
        Ok(l) => l,
        Err(e) => {
            let Some(udid) = udid else { return Err(e.into()) };
            hub.stage("ปลดล็อก iPhone แล้วแตะ “เชื่อถือ”");
            let trust = |_| problem("trust", "ยังไม่ได้รับการอนุญาตจาก iPhone");
            let mut m = mux().connect(1).await?;
            let buid = m.get_buid().await?;
            let mut l = LockdownClient::connect(&**p).await?;
            let id = uuid::Uuid::new_v4().to_string().to_uppercase();
            let mut f = timeout(Duration::from_secs(60), l.pair(id, buid, Some(LABEL)))
                .await.map_err(|_| problem("trust", "ยังไม่ได้รับการอนุญาตจาก iPhone"))?.map_err(trust)?;
            f.udid = Some(udid.into());
            m.save_pair_record(udid, f.serialize()?).await?;
            lockdown(p).await?
        }
    };
    let v = text(&mut l, "ProductVersion").await;
    let ver = version(&v);
    if ver.0 < MIN_IOS {
        return Err(err(format!("iOS {v} เก่าเกินไป รองรับตั้งแต่ iOS {MIN_IOS}")));
    }
    if !ImageMounter::connect(&**p).await?.query_developer_mode_status().await.unwrap_or(true) {
        if let Ok(mut a) = AmfiClient::connect(&**p).await {
            let _ = a.reveal_developer_mode_option_in_ui().await; // the switch shows up in Settings
        }
        return Err(problem("devmode", "ยังไม่ได้เปิดโหมดนักพัฒนาบน iPhone"));
    }
    Ok(ver)
}

pub struct Tunnel {
    pub adapter: AdapterHandle,
    pub rsd: RsdHandshake,
}

impl Tunnel {
    pub async fn open(p: &Provider) -> std::result::Result<Self, IdeviceError> {
        let proxy = CoreDeviceProxy::connect(&**p).await?;
        let port = proxy.tunnel_info().server_rsd_port;
        let mut adapter = proxy.create_software_tunnel()?.to_async_handle();
        let rsd = RsdHandshake::new(adapter.connect(port).await?).await?;
        Ok(Self { adapter, rsd })
    }
    /// A new tunnel, to see the services that came with the developer image. Not a second handshake
    /// through this one: iOS 27.2 resets the tunnel for that, and every connection after it fails.
    pub async fn refresh(&mut self, p: &Provider) -> std::result::Result<(), IdeviceError> {
        *self = Self::open(p).await?;
        Ok(())
    }
    pub fn has(&self, service: &str) -> bool {
        self.rsd.services.contains_key(service)
    }
}

const IMAGES: &str = "https://raw.githubusercontent.com/doronz88/DeveloperDiskImage/main/";

/// Puts Apple's developer services on the phone unless they are there. They go away when it restarts.
pub async fn services(hub: &Hub, p: &Provider, ver: (u32, u32), tun: Option<&mut Tunnel>) -> Result<()> {
    let first = "กำลังเตรียมบริการนักพัฒนา ครั้งแรกจะดาวน์โหลดไฟล์จากอินเทอร์เน็ต";
    match (ver.0, tun) {
        (27.., Some(t)) => {
            if installed_ddi(&mut t.adapter, &mut t.rsd).await?.is_none() {
                hub.stage(first);
                let dir = fetch("Cryptex", "PersonalizedImages/Xcode_iOS_DDI_Cryptex/",
                    &["Image.dmg", "Image.dmg.trustcache", "Image.dmg.cryptex_info", "Image.dmg.root_hash", "BuildManifest.plist"]).await?;
                let a = Cryptex1Assets::load(&dir).await?;
                when_unlocked!(hub, install_ddi(&mut t.adapter, &mut t.rsd, &a).await)?;
                t.refresh(p).await?;
            }
        }
        (17.., Some(t)) => {
            if !mounted(p, "Personalized").await? {
                hub.stage(first);
                let dir = fetch("Personalized", "PersonalizedImages/Xcode_iOS_DDI_Personalized/",
                    &["Image.dmg", "Image.dmg.trustcache", "BuildManifest.plist"]).await?;
                let (image, trust, manifest) = (read(&dir, "Image.dmg")?, read(&dir, "Image.dmg.trustcache")?, read(&dir, "BuildManifest.plist")?);
                let chip = lockdown(p).await?.get_value(Some("UniqueChipID"), None).await?
                    .as_unsigned_integer().ok_or_else(|| err("iPhone ไม่บอกหมายเลขชิป"))?;
                when_unlocked!(hub, async {
                    ImageMounter::connect(&**p).await?.mount_personalized(&**p, image.clone(), trust.clone(), &manifest, None, chip).await
                }.await)?;
                t.refresh(p).await?;
            }
        }
        _ => {
            if !mounted(p, "Developer").await? {
                hub.stage(first);
                // the newest image made for iOS 16 serves its later versions too
                let v = format!("16.{}", ver.1.min(7));
                let dir = fetch(&v, &format!("DeveloperDiskImages/{v}/"), &["DeveloperDiskImage.dmg", "DeveloperDiskImage.dmg.signature"]).await?;
                let (image, sig) = (read(&dir, "DeveloperDiskImage.dmg")?, read(&dir, "DeveloperDiskImage.dmg.signature")?);
                when_unlocked!(hub, async { ImageMounter::connect(&**p).await?.mount_developer(&image, sig.clone()).await }.await)?;
            }
        }
    }
    Ok(())
}

/// Waits up to two minutes for the phone to be unlocked, trying again meanwhile.
macro_rules! when_unlocked {
    ($hub:expr, $try:expr) => {{
        let mut n = 0;
        loop {
            match $try {
                Err(IdeviceError::DeviceLocked | IdeviceError::PasswordProtected) if n < 60 => {
                    n += 1;
                    $hub.stage("iPhone ล็อกอยู่ ปลดล็อกแล้วเปิดจอค้างไว้ โปรแกรมจะทำต่อเอง");
                    sleep(Duration::from_secs(2)).await;
                }
                r => break r,
            }
        }
    }};
}
use when_unlocked;

async fn mounted(p: &Provider, kind: &str) -> Result<bool> {
    match ImageMounter::connect(&**p).await?.lookup_image(kind).await {
        Ok(_) => Ok(true),
        Err(IdeviceError::NotFound) => Ok(false),
        Err(e) => Err(e.into()),
    }
}

fn read(dir: &Path, name: &str) -> Result<Vec<u8>> {
    Ok(std::fs::read(dir.join(name))?)
}

fn cache() -> PathBuf {
    let env = |k| std::env::var_os(k).map(PathBuf::from);
    let base = if cfg!(target_os = "macos") {
        env("HOME").map(|h| h.join("Library/Caches"))
    } else if cfg!(windows) {
        env("LOCALAPPDATA")
    } else {
        env("XDG_CACHE_HOME").or_else(|| env("HOME").map(|h| h.join(".cache")))
    };
    base.unwrap_or_else(std::env::temp_dir).join("Krajok").join("ddi")
}

pub async fn fetch(name: &str, path: &str, files: &[&str]) -> Result<PathBuf> {
    let dir = cache().join(name);
    let (d, base, files) = (dir.clone(), format!("{IMAGES}{path}"), files.iter().map(|f| f.to_string()).collect::<Vec<_>>());
    let _ = rustls::crypto::ring::default_provider().install_default(); // as idevice does, unless it has
    tokio::task::spawn_blocking(move || -> Result<()> {
        std::fs::create_dir_all(&d)?;
        for f in files {
            let to = d.join(&f);
            if to.is_file() {
                continue;
            }
            let bad = |e: ureq::Error| err(format!("ดาวน์โหลดบริการนักพัฒนาไม่สำเร็จ ({f}): {e}"));
            let mut r = ureq::get(format!("{base}{f}")).call().map_err(bad)?;
            let part = d.join(format!("{f}.part"));
            let mut o = std::fs::File::create(&part)?;
            let want: Option<u64> = r.headers().get("content-length").and_then(|v| v.to_str().ok()?.parse().ok());
            let n = std::io::copy(&mut r.body_mut().as_reader(), &mut o)?;
            if n == 0 || want.is_some_and(|w| w != n) {
                return Err(err(format!("ดาวน์โหลด {f} ได้ไม่ครบ ลองใหม่")));
            }
            drop(o);
            std::fs::rename(part, to)?;
        }
        Ok(())
    }).await.map_err(|e| err(e.to_string()))??;
    Ok(dir)
}

pub async fn set_wifi(udid: &str, on: bool) -> Result<()> {
    let (p, _) = by_udid(udid).await?;
    Ok(lockdown(&p).await?.set_value("EnableWifiConnections", on.into(), Some("com.apple.mobile.wireless_lockdown")).await?)
}

pub fn bundle(id: &str, v: &plist::Value) -> Option<Value> {
    let d = v.as_dictionary()?;
    let s = |k: &str| d.get(k).and_then(|v| v.as_string()).unwrap_or_default();
    let hidden = d.get("SBAppTags").and_then(|v| v.as_array()).is_some_and(|a| a.iter().any(|t| t.as_string() == Some("hidden")));
    let name = [s("CFBundleDisplayName"), s("CFBundleName"), id].into_iter().find(|n| !n.is_empty())?.to_owned();
    (!hidden).then(|| json!({ "id": id, "name": name, "version": s("CFBundleShortVersionString"),
        "system": s("ApplicationType") != "User", "exe": s("CFBundleExecutable") }))
}

pub type Apps = HashMap<String, plist::Value>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert_eq!(version("16.7.16"), (16, 7));
        assert_eq!(version("27"), (27, 0));
        assert_eq!(version(""), (0, 0));
    }

    #[test]
    fn apps() {
        let d = |tags: Vec<plist::Value>| {
            let mut d = plist::Dictionary::new();
            d.insert("CFBundleName".into(), "Notes".into());
            d.insert("ApplicationType".into(), "User".into());
            d.insert("SBAppTags".into(), tags.into());
            plist::Value::Dictionary(d)
        };
        assert_eq!(bundle("a.b", &d(vec![])).unwrap()["name"], "Notes");
        assert!(bundle("a.b", &d(vec!["hidden".into()])).is_none());
    }

    /// The images the app relies on exist where it looks for them and load as `idevice` expects.
    #[tokio::test]
    #[ignore = "downloads"]
    async fn images() {
        let d = fetch("Cryptex", "PersonalizedImages/Xcode_iOS_DDI_Cryptex/",
            &["Image.dmg", "Image.dmg.trustcache", "Image.dmg.cryptex_info", "Image.dmg.root_hash", "BuildManifest.plist"]).await.unwrap();
        Cryptex1Assets::load(&d).await.unwrap();
        fetch("16.7", "DeveloperDiskImages/16.7/", &["DeveloperDiskImage.dmg", "DeveloperDiskImage.dmg.signature"]).await.unwrap();
        fetch("Personalized", "PersonalizedImages/Xcode_iOS_DDI_Personalized/", &["Image.dmg", "Image.dmg.trustcache", "BuildManifest.plist"]).await.unwrap();
    }
}
