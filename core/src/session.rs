//! One connected phone. What it can do is found out from the services it offers, and every
//! call checks that first: there is no other backend to fall back to.

use crate::{
    device::{self, Provider, Tunnel},
    hub::{Hub, Result, err, unsupported},
    rtp::{self, Frame},
    usb::Usb,
};
use idevice::{
    IdeviceError, IdeviceService, ReadWrite, RsdService,
    core_device::{
        CallInfoBlob, CoreDeviceServiceClient, DisplayServiceClient, PasteboardServiceClient, build_frame_ack, build_keyframe_request,
        build_liveness, build_rctl, build_screen_audio_offer, build_screen_video_offer, build_start_audio_parameters,
        build_start_video_parameters,
        hid::{ButtonState, DigitizerEdge, DigitizerEventType, DigitizerTarget, IndigoHidClient, TouchscreenContact, UniversalHidServiceClient},
    },
    dvt::{device_info::DeviceInfoClient, process_control::ProcessControlClient, remote_server::RemoteServerClient, screenshot::ScreenshotClient},
    installation_proxy::InstallationProxyClient,
    screenshotr::ScreenshotService,
    springboardservices::{InterfaceOrientation, SpringBoardServicesClient},
    tcp::handle::UdpSocketHandle,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::{HashMap, HashSet}, sync::{Arc, Mutex as Lock, atomic::{AtomicU32, Ordering::Relaxed}}, time::{Duration, Instant}};
use tokio::{sync::{Mutex, mpsc, oneshot}, task::JoinHandle, time::{interval, sleep, timeout}};

type Stream = Box<dyn ReadWrite>;
type Dvt = RemoteServerClient<Stream>;

const DISPLAY: &str = "com.apple.coredevice.displayservice";
const TOUCH: &str = "com.apple.coredevice.hid.universalhidservice";
const INDIGO: &str = "com.apple.coredevice.hid.indigo";
const PASTEBOARD: &str = "com.apple.coredevice.pasteboardservice";
const DTSERVICE: &str = "com.apple.instruments.dtservicehub";
const DEVICEINFO: &str = "com.apple.coredevice.deviceinfo";

/// What this phone can do. The window greys out the rest.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct Caps {
    /// the phone's 60 fps stream; otherwise the picture is made of screenshots
    pub stream: bool,
    pub touch: bool,
    pub keys: bool,
    pub buttons: bool,
    pub clipboard: bool,
    pub launch: bool,
    /// the picture comes live over the cable
    pub live: bool,
}

impl Caps {
    fn of(has: impl Fn(&str) -> bool, major: u32) -> Self {
        let hid = has(DISPLAY) && has(TOUCH) && has(INDIGO); // touches count only while the screen is streamed
        Self { stream: has(DISPLAY) && hid, touch: hid, keys: hid, buttons: hid, clipboard: has(PASTEBOARD), launch: major < 17 || has(DTSERVICE), live: false }
    }
}

/// One finger; x and y run 0..1 across the picture as it is streamed.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Contact {
    pub id: u8,
    pub x: f64,
    pub y: f64,
    pub down: bool,
}

enum Indigo {
    Key(u64, bool),
    Button(&'static [(u64, u64)], u64, oneshot::Sender<std::result::Result<(), IdeviceError>>),
    Paste,
    Release,
    Edge(DigitizerEventType, f64, f64, DigitizerEdge),
}

pub struct Session {
    provider: Provider,
    tunnel: Option<Mutex<Tunnel>>,
    major: u32,
    udid: String,
    pub caps: Caps,
    touch: Option<mpsc::UnboundedSender<Vec<Contact>>>,
    indigo: Option<mpsc::UnboundedSender<Indigo>>,
    key: Option<mpsc::UnboundedSender<()>>,
    /// how the interface is turned, while touches go over a live picture that turns with it
    turn: Option<Arc<AtomicU32>>,
    usb: Option<Usb>,
    media: Mutex<Option<DisplayServiceClient<Stream>>>,
    tasks: Lock<Vec<JoinHandle<()>>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.tasks.lock().unwrap().iter().for_each(|t| t.abort());
    }
}

impl Session {
    pub async fn open(hub: &Arc<Hub>, mut provider: Provider, id: &str, by_address: bool, cable: bool, mbps: f64) -> Result<Arc<Self>> {
        let udid = Some(id).filter(|_| !by_address); // what usbmuxd can be asked about
        hub.stage("กำลังตรวจการจับคู่");
        let mut tasks = Tasks::default();
        if by_address {
            tasks.0.push(device::keep_alive(provider.clone()));
        }
        let ver = device::ready(hub, &provider, udid).await?;
        // first of all: the phone comes up anew on the cable for this, which ends its other connections
        let mut usb = None;
        if let Some(id) = udid.filter(|_| cable && Usb::HERE && ver.0 < 27) {
            match Usb::start(hub, id, device::on_cable().await == 1, mbps).await {
                Ok(u) => usb = Some(u),
                Err(e) => {
                    hub.event("log", format!("live picture over the cable: {}", e.msg));
                    if e.code == Some("camera") { hub.event("warn", e.msg) }
                }
            }
            provider = device::back(id).await?;
        }
        let mut tun = None;
        if ver.0 >= 17 {
            hub.stage("กำลังเปิดช่องทางเข้ารหัสไปยัง iPhone");
            tun = match Tunnel::open(&provider).await {
                Ok(t) => Some(t),
                Err(_) if usb.is_some() => None,
                Err(_) if ver < (17, 4) => return Err(unsupported("iOS 17.0–17.3 ไม่มี CoreDeviceProxy อัปเดตเป็น 17.4 ขึ้นไป")),
                Err(e) => return Err(e.into()),
            };
        }
        // with a live picture, the developer services are only for starting apps
        let wait = Duration::from_secs(if usb.is_some() { 40 } else { 3600 });
        let services = timeout(wait, device::services(hub, &provider, ver, tun.as_mut())).await.unwrap_or_else(|_| Err(err("timeout")));
        if usb.is_none() { services.clone()? }

        let mut caps = Caps::of(|s| tun.as_ref().is_some_and(|t| t.has(s)), ver.0);
        if let Err(e) = services {
            hub.event("log", format!("developer services: {}", e.msg));
            caps.launch = false;
        }
        caps.live = usb.is_some();
        let mut s = Self { provider, tunnel: None, major: ver.0, udid: id.into(), caps, touch: None, indigo: None, key: None, turn: None, usb, media: Mutex::default(), tasks: Lock::default() };
        if caps.stream
            && let Some(t) = &mut tun
        {
            hub.stage("กำลังเปิดภาพหน้าจอ");
            match timeout(Duration::from_secs(30), s.start_native(hub, t, &mut tasks)).await {
                Ok(Ok(())) => {}
                // the services are listed, but this iOS refuses them
                r => {
                    let why = r.map_or("timeout".into(), |r| r.err().map(|e| e.msg).unwrap_or_default());
                    hub.event("log", format!("native screen refused: {why}"));
                    if let Some(mut m) = s.media.lock().await.take() {
                        let _ = timeout(Duration::from_secs(3), m.stop_media_stream()).await;
                    }
                    (s.touch, s.indigo, s.key) = (None, None, None);
                    caps = Caps { stream: false, touch: false, keys: false, buttons: false, ..caps };
                }
            }
        }
        // Wired Control: under the live picture over the cable, touches and keys through CoreDevice, if the phone offers them
        if caps.live && !caps.touch
            && let Some(t) = &mut tun
            && t.has(TOUCH) && t.has(INDIGO)
        {
            hub.stage("กำลังเปิดการควบคุมผ่านสาย");
            let turn = Arc::new(AtomicU32::new(0));
            let mut more = Tasks::default();
            match timeout(Duration::from_secs(15), s.start_hid(hub, t, &mut more, Some(turn.clone()))).await {
                Ok(Ok(())) => {
                    tasks.0.append(&mut more.0);
                    s.turn = Some(turn);
                    caps = Caps { touch: true, keys: true, buttons: true, ..caps };
                }
                r => {
                    hub.event("log", format!("wired control refused: {}", r.map_or("timeout".into(), |r| r.err().map(|e| e.msg).unwrap_or_default())));
                    (s.touch, s.indigo) = (None, None);
                }
            }
        }
        s.caps = caps;
        s.tunnel = tun.map(Mutex::new);
        let s = Arc::new(s);
        if !caps.stream && !caps.live {
            hub.stage("กำลังเปิดภาพหน้าจอ");
            tasks.0.push(s.start_shots(hub).await?);
        }
        *s.tasks.lock().unwrap() = std::mem::take(&mut tasks.0);
        Ok(s)
    }

    pub fn keyframe(&self) {
        if let Some(k) = &self.key {
            let _ = k.send(());
        }
        if let Some(u) = &self.usb { u.keyframe() }
    }

    pub async fn tap(&self, hub: &Arc<Hub>, on: bool) -> Result<()> {
        match &self.usb { Some(u) => u.tap(hub, on).await, None => Ok(()) }
    }

    pub fn volume(&self, v: f64) {
        if let Some(u) = &self.usb { u.volume(v) }
    }

    pub async fn close(&self) {
        if let Some(t) = &self.touch {
            let _ = t.send(vec![]); // lift everything
            if let Some(i) = &self.indigo {
                let _ = i.send(Indigo::Release);
            }
            sleep(Duration::from_millis(80)).await;
        }
        if let Some(mut m) = self.media.lock().await.take() {
            let _ = timeout(Duration::from_secs(3), m.stop_media_stream()).await;
        }
        self.tasks.lock().unwrap().iter().for_each(|t| t.abort());
    }

    // ---- iOS 27: the phone's own stream and HID ----

    async fn start_native(&mut self, hub: &Arc<Hub>, t: &mut Tunnel, tasks: &mut Tasks) -> Result<()> {
        if let Ok((w, h)) = display_size(t).await {
            hub.event("display", json!({ "w": w, "h": h }));
        }
        let mut client = DisplayServiceClient::connect_rsd(&mut t.adapter, &mut t.rsd).await?;
        let audio = t.adapter.bind_udp(0).await?;
        let video = t.adapter.bind_udp(0).await?;
        let (us, them) = (t.adapter.host_ip().to_string(), t.adapter.peer_ip().to_string());
        // this end, as Xcode's Device Hub describes itself; the phone checks it
        let info = CallInfoBlob {
            call_id: 0, client_version: 1, device_type: "Mac17,7".into(), framework_version: "2205.3.1".into(),
            os_version: "25F71".into(), device_name: None, audio_device_uid: None,
        };
        const FEATURES: u64 = 140;
        let id = || uuid::Uuid::new_v4().to_string().to_uppercase();
        let (session, ssrc) = (uuid::Uuid::new_v4(), uuid::Uuid::new_v4().as_u128() as u32);
        // the audio stream opens the sharing session that the video joins
        let a = build_start_audio_parameters(&us, audio.local_port(), &them, 50000, build_screen_audio_offer(&id(), &info)?, FEATURES, session);
        let v = build_start_video_parameters(&us, video.local_port(), &them, 50001, build_screen_video_offer(&id(), &info, ssrc)?, FEATURES, 1, session);
        let r = match client.start_media_stream(a).await {
            Ok(_) => client.start_media_stream(v).await.map(|_| ()),
            Err(e) => Err(e),
        };
        *self.media.lock().await = Some(client);
        r?;
        let (key, key_rx) = mpsc::unbounded_channel();
        self.key = Some(key);
        tasks.0.push(tokio::spawn(receive(hub.clone(), audio, video, ssrc, key_rx)));

        sleep(Duration::from_millis(300)).await; // the phone ties input to the new stream
        self.start_hid(hub, t, tasks, None).await
    }

    /// Touches, keys and buttons. With `turn`, the picture turns with the interface, and touches are turned back.
    async fn start_hid(&mut self, hub: &Arc<Hub>, t: &mut Tunnel, tasks: &mut Tasks, turn: Option<Arc<AtomicU32>>) -> Result<()> {
        let touch = UniversalHidServiceClient::connect_rsd(&mut t.adapter, &mut t.rsd).await?;
        let indigo = IndigoHidClient::connect_rsd(&mut t.adapter, &mut t.rsd).await?;
        let (itx, irx) = mpsc::unbounded_channel();
        let (ttx, trx) = mpsc::unbounded_channel();
        tasks.0.push(tokio::spawn(run_indigo(hub.clone(), indigo, irx)));
        tasks.0.push(tokio::spawn(run_touch(hub.clone(), touch, trx, itx.clone())));
        (self.touch, self.indigo) = (Some(ttx), Some(itx));
        if let Ok(sb) = SpringBoardServicesClient::connect(&*self.provider).await {
            tasks.0.push(tokio::spawn(watch_rotation(hub.clone(), sb, turn)));
        }
        Ok(())
    }

    pub fn touch(&self, c: Vec<Contact>) -> Result<()> {
        let t = self.touch.as_ref().filter(|_| self.caps.touch).ok_or_else(|| unsupported("แตะหน้าจอ"))?;
        if c.is_empty() || c.iter().any(|c| c.id > 4 || !c.x.is_finite() || !c.y.is_finite()) {
            return Err(err("bad touch"));
        }
        let c = match &self.turn {
            Some(r) => c.into_iter().map(|c| { let (x, y) = turned(r.load(Relaxed), c.x, c.y); Contact { x, y, ..c } }).collect(),
            None => c,
        };
        t.send(c).map_err(|_| err("ช่องทางแตะหน้าจอปิดไปแล้ว"))
    }

    pub fn key(&self, usage: u64, down: bool) -> Result<()> {
        let i = self.indigo.as_ref().filter(|_| self.caps.keys).ok_or_else(|| unsupported("คีย์บอร์ด"))?;
        i.send(Indigo::Key(usage, down)).map_err(|_| err("ช่องทางคีย์บอร์ดปิดไปแล้ว"))
    }

    pub async fn button(&self, name: &str) -> Result<()> {
        let i = self.indigo.as_ref().filter(|_| self.caps.buttons).ok_or_else(|| unsupported("ปุ่มของเครื่อง"))?;
        let (codes, hold): (&'static [(u64, u64)], u64) = match name {
            "home" => (&[(0x0c, 0x40)], 80),
            "switcher" => (&[(0x0c, 0x40), (0x0c, 0x40)], 80),
            "lock" => (&[(0x0c, 0x30)], 200),
            "volumeUp" => (&[(0x0c, 0xe9)], 80),
            "volumeDown" => (&[(0x0c, 0xea)], 80),
            _ => return Err(err(format!("unknown button {name}"))),
        };
        let (tx, rx) = oneshot::channel();
        i.send(Indigo::Button(codes, hold, tx)).map_err(|_| err("ช่องทางปุ่มปิดไปแล้ว"))?;
        Ok(rx.await.map_err(|_| err("ช่องทางปุ่มปิดไปแล้ว"))??)
    }

    /// Text in any language goes through the clipboard. Returns whether it was also pasted.
    pub async fn text(&self, s: &str) -> Result<bool> {
        let t = self.tunnel.as_ref().filter(|_| self.caps.clipboard).ok_or_else(|| unsupported("ส่งข้อความ"))?;
        let mut t = t.lock().await;
        let t = &mut *t;
        PasteboardServiceClient::connect_rsd(&mut t.adapter, &mut t.rsd).await?
            .set_text(s, "com.apple.UIKit.pboard.general").await?;
        Ok(self.indigo.as_ref().filter(|_| self.caps.keys).is_some_and(|i| i.send(Indigo::Paste).is_ok()))
    }

    // ---- before iOS 27: the picture is a row of screenshots ----

    async fn dvt(&self) -> std::result::Result<Dvt, IdeviceError> {
        match &self.tunnel {
            None => Dvt::connect(&*self.provider).await,
            Some(t) => {
                let mut t = t.lock().await;
                let t = &mut *t;
                let mut c = Dvt::connect_rsd(&mut t.adapter, &mut t.rsd).await?;
                c.read_message(0).await?; // its greeting
                Ok(c)
            }
        }
    }

    /// Takes the first picture before returning, so that a phone that gives none is an error here.
    async fn start_shots(self: &Arc<Self>, hub: &Arc<Hub>) -> Result<JoinHandle<()>> {
        let limit = Duration::from_secs(15);
        if self.tunnel.is_none() {
            let first = async {
                let mut c = ScreenshotService::connect(&*self.provider).await?;
                let p = c.take_screenshot().await?;
                Ok::<_, IdeviceError>((c, p))
            };
            match timeout(limit, first).await {
                Ok(Ok((mut c, p))) if image_kind(&p).is_some() => {
                    let (hub, provider) = (hub.clone(), self.provider.clone());
                    return Ok(tokio::spawn(async move {
                        let (mut last, mut failed) = (show(&hub, p, 0), 0);
                        loop {
                            rest(&hub).await;
                            if let Ok(Ok(p)) = timeout(limit, c.take_screenshot()).await {
                                (last, failed) = (show(&hub, p, last), 0);
                                continue;
                            }
                            // the service of iOS 16 gives up at times, as when the phone locks: a new one goes on
                            failed += 1;
                            if failed > 3 { return hub.lost("iPhone หยุดส่งภาพ ปลดล็อกแล้วเชื่อมต่อใหม่") }
                            hub.event("log", format!("screenshotr: opening again, {failed}"));
                            sleep(Duration::from_millis(500 * failed)).await;
                            if let Ok(Ok(n)) = timeout(Duration::from_secs(5), ScreenshotService::connect(&*provider)).await { c = n }
                        }
                    }));
                }
                Ok(Ok(_)) => hub.event("log", "screenshotr: unknown picture format"),
                Ok(Err(e)) => hub.event("log", format!("screenshotr: {e}")),
                Err(_) => hub.event("log", "screenshotr: timeout"),
            }
        }
        let mut dvt = timeout(limit, self.dvt()).await.map_err(|_| err("บริการภาพของ iPhone ไม่ตอบ"))??;
        let (tx, rx) = oneshot::channel();
        let hub = hub.clone();
        let task = tokio::spawn(async move {
            let (mut tx, mut last) = (Some(tx), 0);
            let mut c = match ScreenshotClient::new(&mut dvt).await {
                Ok(c) => c,
                Err(e) => return drop(tx.take().map(|t| t.send(Err(e)))),
            };
            loop {
                rest(&hub).await;
                match (timeout(limit, c.take_screenshot()).await, tx.take()) {
                    (Ok(Ok(p)), t) => {
                        last = show(&hub, p, last);
                        t.map(|t| t.send(Ok(())));
                    }
                    (Ok(Err(e)), Some(t)) => return drop(t.send(Err(e))),
                    (_, Some(_)) => return,
                    (_, None) => return hub.lost("iPhone หยุดส่งภาพ ปลดล็อกแล้วเชื่อมต่อใหม่"),
                }
            }
        });
        rx.await.map_err(|_| err("iPhone ไม่ส่งภาพหน้าจอ"))??;
        Ok(task)
    }

    // ---- apps ----

    pub async fn apps(&self) -> Result<Value> {
        let all: device::Apps = InstallationProxyClient::connect(&*self.provider).await?.get_apps(Some("Any"), None).await?;
        let running = if self.caps.launch { self.processes().await.unwrap_or_default() } else { HashMap::new() };
        let mut v: Vec<Value> = all.iter().filter_map(|(id, a)| device::bundle(id, a)).map(|mut a| {
            a["running"] = a["exe"].as_str().is_some_and(|e| running.contains_key(e)).into();
            a
        }).collect();
        v.sort_by_key(|a| (a["system"].as_bool(), a["name"].as_str().unwrap_or_default().to_lowercase()));
        Ok(v.into())
    }

    /// Executable name to process id, for apps only.
    async fn processes(&self) -> Result<HashMap<String, u32>> {
        let mut d = self.dvt().await?;
        let l = DeviceInfoClient::new(&mut d).await?.running_processes().await?;
        Ok(l.into_iter().filter(|p| p.is_application).map(|p| (p.name, p.pid)).collect())
    }

    pub async fn app(&self, action: &str, id: &str) -> Result<()> {
        match action {
            "launch" | "stop" if !self.caps.launch => Err(unsupported("เปิดและปิดแอป")),
            "launch" => {
                let mut d = self.dvt().await?;
                ProcessControlClient::new(&mut d).await?.launch_app(id, None, None, false, false).await?;
                Ok(())
            }
            "stop" => {
                let all = InstallationProxyClient::connect(&*self.provider).await?.get_apps(Some("Any"), Some(vec![id.into()])).await?;
                let exe = all.get(id).and_then(|a| device::bundle(id, a)).and_then(|a| a["exe"].as_str().map(str::to_owned)).unwrap_or_default();
                let pid = *self.processes().await?.get(&exe).ok_or_else(|| err("แอปนี้ไม่ได้เปิดอยู่"))?;
                let mut d = self.dvt().await?;
                Ok(ProcessControlClient::new(&mut d).await?.kill_app(pid as u64).await?)
            }
            "uninstall" => Ok(InstallationProxyClient::connect(&*self.provider).await?.uninstall(id, None).await?),
            "install" => Ok(idevice::utils::installation::install_package(&*self.provider, id, None).await?),
            _ => Err(err(format!("unknown action {action}"))),
        }
    }

    pub async fn files(&self, dir: &str) -> Result<Value> { crate::files::ios_list(&*self.provider, dir).await }
    pub async fn pull(&self, hub: &Arc<Hub>, path: &str, dir: &str, all: u64, time: u64) -> Result<String> { crate::files::ios_pull(hub, &*self.provider, path, dir, all, time).await }

    pub fn describe(&self) -> Value {
        let mut v = json!({ "mode": if self.caps.stream { "native" } else if self.caps.live { "live" } else { "view" }, "ios": self.major, "udid": self.udid, "sound": self.usb.is_some(), "caps": self.caps });
        v["caps"]["files"] = true.into(); // over AFC, which every iPhone has
        v
    }
}

/// Tasks of a connection that is still being made: they end with it if it fails.
#[derive(Default)]
struct Tasks(Vec<JoinHandle<()>>);
impl Drop for Tasks {
    fn drop(&mut self) {
        self.0.iter().for_each(|t| t.abort());
    }
}

fn image_kind(b: &[u8]) -> Option<u8> {
    if b.starts_with(b"\x89PNG") { Some(rtp::PNG) } else if b.starts_with(&[0xff, 0xd8]) { Some(rtp::JPEG) } else { None }
}

/// Screenshots are work for the phone: none while AirPlay shows the picture.
async fn rest(hub: &Hub) {
    while hub.on_air() { sleep(Duration::from_millis(100)).await }
}

/// Sends a screenshot unless it is the one shown already. Returns its mark.
fn show(hub: &Hub, data: Vec<u8>, last: u64) -> u64 {
    hub.pictures.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut h = DefaultHasher::new();
    data.hash(&mut h);
    let mark = h.finish();
    if let Some(codec) = image_kind(&data)
        && mark != last
    {
        hub.frame(Frame { codec, key: true, ts: 0, data });
    }
    mark
}

/// The main display in pixels. The encoder pads the picture, and the window crops to this.
async fn display_size(t: &mut Tunnel) -> Result<(u64, u64)> {
    let port = t.rsd.services.get(DEVICEINFO).ok_or_else(|| err("no deviceinfo"))?.port;
    let s: Stream = Box::new(t.adapter.connect(port).await?);
    let v = CoreDeviceServiceClient::new(s).await?.invoke_with_plist_action("com.apple.coredevice.feature.getdisplayinfo",
        plist::Dictionary::new(), "com.apple.coredevice.action.displayinfo").await?;
    size_of(&v).ok_or_else(|| err("no display size"))
}

/// `bounds` is in pixels: `[[x, y], [width, height]]`.
fn size_of(v: &plist::Value) -> Option<(u64, u64)> {
    let n = |v: &plist::Value| v.as_real().or_else(|| v.as_unsigned_integer().map(|n| n as f64)).or_else(|| v.as_signed_integer().map(|n| n as f64));
    v.as_dictionary()?.get("displays")?.as_array()?.iter().filter_map(|d| d.as_dictionary())
        .filter(|d| d.get("primary").and_then(|p| p.as_boolean()) != Some(false))
        .find_map(|d| {
            let s = d.get("bounds")?.as_array()?.get(1)?.as_array()?;
            let (w, h) = (n(s.first()?)? as u64, n(s.get(1)?)? as u64);
            (w > 0 && h > 0).then_some((w.min(h), w.max(h)))
        })
}

async fn receive(hub: Arc<Hub>, audio: UdpSocketHandle, video: UdpSocketHandle, us: u32, mut key: mpsc::UnboundedReceiver<()>) {
    let mut d = rtp::Depacketizer::default();
    let (mut port, mut media, mut first, mut last) = (0u16, 0u32, None::<u16>, 0u16);
    let (mut frames, mut fir, mut want, mut asked) = (0u16, 0u8, false, None::<Instant>);
    let start = Instant::now();
    let (mut rctl, mut alive) = (interval(Duration::from_millis(50)), interval(Duration::from_secs(1)));
    let mut warned = false;
    loop {
        tokio::select! {
            r = audio.recv() => if r.is_err() { return hub.lost("การเชื่อมต่อกับ iPhone หลุด") }, // read, so that it does not pile up
            r = video.recv() => {
                let Ok(g) = r else { return hub.lost("การเชื่อมต่อกับ iPhone หลุด") };
                let Some(p) = rtp::parse(&g.data) else { continue };
                (port, media) = (g.source_port, p.ssrc);
                if first.is_none() { (first, last) = (Some(p.seq), p.seq) } else if rtp::seq_less(last, p.seq) { last = p.seq }
                for f in d.push(p) {
                    frames = frames.wrapping_add(1);
                    let _ = video.send_to(port, build_frame_ack(us, f.ts)).await;
                    hub.frame(f);
                }
                want |= d.take_need_key();
            }
            k = key.recv() => { if k.is_none() { return } want = true; }
            _ = rctl.tick() => if port != 0 {
                let clock = start.elapsed().as_millis() as u16;
                let _ = video.send_to(port, build_rctl(us, clock, frames, last.wrapping_sub(first.unwrap_or(last)))).await;
            },
            _ = alive.tick() => if port != 0 {
                let _ = video.send_to(port, build_liveness(us, "krajok", &[])).await;
            } else if !warned && start.elapsed() > Duration::from_secs(8) {
                warned = true;
                hub.event("warn", "ยังไม่ได้รับภาพจาก iPhone ลองปลดล็อกหน้าจอ");
            },
        }
        if want && port != 0 && asked.is_none_or(|t| t.elapsed() > Duration::from_millis(300)) {
            (want, asked, fir) = (false, Some(Instant::now()), fir.wrapping_add(1));
            let _ = video.send_to(port, build_keyframe_request(us, "krajok", media, &[], fir)).await;
        }
    }
}

/// iOS starts its own gestures (Home, Control Center, back) only for a finger marked as coming over an edge.
fn edge_of(x: f64, y: f64) -> DigitizerEdge {
    if y >= 0.985 { DigitizerEdge::Bottom } else if y <= 0.012 { DigitizerEdge::Top }
    else if x <= 0.015 { DigitizerEdge::Left } else if x >= 0.985 { DigitizerEdge::Right } else { DigitizerEdge::None }
}

/// Every report has to list all fingers that are down, a lifted one once more.
fn contacts(held: &mut HashMap<u8, Contact>, changed: &[Contact]) -> Vec<TouchscreenContact> {
    for c in changed {
        if c.down || held.contains_key(&c.id) {
            held.insert(c.id, *c);
        }
    }
    let unit = |v: f64| (v.clamp(0.0, 1.0) * 65535.0).round() as u16;
    let mut all: Vec<_> = held.values().map(|c| TouchscreenContact { identity: c.id, touching: c.down, x: unit(c.x), y: unit(c.y) }).collect();
    all.sort_by_key(|c| c.identity);
    held.retain(|_, c| c.down);
    all
}

async fn run_touch(hub: Arc<Hub>, mut t: UniversalHidServiceClient<Stream>, mut rx: mpsc::UnboundedReceiver<Vec<Contact>>, indigo: mpsc::UnboundedSender<Indigo>) {
    let mut held = HashMap::new();
    let mut edge = None::<DigitizerEdge>;
    while let Some(mut c) = rx.recv().await {
        if c.is_empty() {
            c = held.values().map(|c: &Contact| Contact { down: false, ..*c }).collect();
            if let Some(e) = edge.take() {
                let _ = indigo.send(Indigo::Edge(DigitizerEventType::End, 0.5, 0.5, e));
            }
        }
        if let [f @ Contact { id: 0, .. }] = c[..] {
            let (x, y) = (f.x.clamp(0.0, 1.0), f.y.clamp(0.0, 1.0));
            if let Some(e) = edge {
                let kind = if f.down { DigitizerEventType::Position } else { edge = None; DigitizerEventType::End };
                let _ = indigo.send(Indigo::Edge(kind, x, y, e));
                continue;
            }
            let e = edge_of(x, y);
            if f.down && held.is_empty() && e != DigitizerEdge::None {
                edge = Some(e);
                let _ = indigo.send(Indigo::Edge(DigitizerEventType::Start, x, y, e));
                continue;
            }
        }
        let all = contacts(&mut held, &c);
        if !all.is_empty()
            && let Err(e) = t.send_multitouch(&all, None).await
        {
            return hub.lost(&format!("ช่องทางแตะหน้าจอหลุด: {e}"));
        }
    }
}

async fn run_indigo(hub: Arc<Hub>, mut c: IndigoHidClient<Stream>, mut rx: mpsc::UnboundedReceiver<Indigo>) {
    let state = |d| if d { ButtonState::Down } else { ButtonState::Up };
    sleep(Duration::from_millis(200)).await; // events sent right after the handshake are lost
    let mut down = HashSet::new();
    while let Some(i) = rx.recv().await {
        let r = match i {
            Indigo::Key(u, d) => {
                if d { down.insert(u); } else { down.remove(&u); }
                c.send_keyboard(u, state(d)).await
            }
            Indigo::Release => async {
                for u in down.drain() {
                    c.send_keyboard(u, ButtonState::Up).await?;
                }
                Ok(())
            }.await,
            Indigo::Paste => async {
                for (u, d) in [(0xe3, true), (0x19, true), (0x19, false), (0xe3, false)] {
                    c.send_keyboard(u, state(d)).await?;
                    sleep(Duration::from_millis(15)).await;
                }
                Ok(())
            }.await,
            Indigo::Button(codes, hold, done) => {
                let r = async {
                    for (page, code) in codes {
                        c.send_button(*page, *code, ButtonState::Down).await?;
                        sleep(Duration::from_millis(hold)).await;
                        c.send_button(*page, *code, ButtonState::Up).await?;
                        sleep(Duration::from_millis(if codes.len() > 1 { 90 } else { 0 })).await;
                    }
                    Ok(())
                }.await;
                let _ = done.send(r);
                Ok(())
            }
            Indigo::Edge(kind, x, y, e) => c.send_digitizer((x, y), None, kind, e, DigitizerTarget::MainScreen).await,
        };
        if let Err(e) = r {
            return hub.lost(&format!("ช่องทางคีย์บอร์ดหลุด: {e}"));
        }
    }
}

/// From a place on a picture turned `rot` degrees clockwise from the upright screen to the same place upright.
fn turned(rot: u32, x: f64, y: f64) -> (f64, f64) {
    match rot {
        90 => (y, 1.0 - x),
        180 => (1.0 - x, 1.0 - y),
        270 => (1.0 - y, x),
        _ => (x, y),
    }
}

/// The stream stays upright, so the window has to know how the interface is turned.
/// A live picture over the cable turns by itself: then only the touches need to know, through `turn`.
async fn watch_rotation(hub: Arc<Hub>, mut c: SpringBoardServicesClient, turn: Option<Arc<AtomicU32>>) {
    let mut last = None;
    while let Ok(o) = c.get_interface_orientation().await {
        let deg = match o {
            InterfaceOrientation::Portrait => 0,
            InterfaceOrientation::PortraitUpsideDown => 180,
            InterfaceOrientation::LandscapeRight => 270,
            InterfaceOrientation::LandscapeLeft => 90,
            InterfaceOrientation::Unknown => last.unwrap_or(0),
        };
        if last != Some(deg) {
            last = Some(deg);
            match &turn {
                Some(t) => t.store(deg, Relaxed),
                None => hub.event("rotation", deg),
            }
        }
        sleep(Duration::from_millis(700)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capabilities_come_from_services() {
        let none = Caps { launch: true, ..Caps::default() };
        assert_eq!(Caps::of(|_| false, 16), none);
        assert_eq!(Caps::of(|s| s == DTSERVICE || s == PASTEBOARD, 18), Caps { clipboard: true, ..none });
        // input without the screen stream is dropped by the phone, so it does not count
        assert!(!Caps::of(|s| s != DISPLAY, 27).touch);
        let all = Caps::of(|_| true, 27);
        assert!(all.stream && all.touch && all.keys && all.buttons);
    }

    #[test]
    fn fingers() {
        let c = |id, down| Contact { id, x: 0.5, y: 2.0, down };
        let mut held = HashMap::new();
        assert!(contacts(&mut held, &[c(1, false)]).is_empty());
        assert_eq!(contacts(&mut held, &[c(0, true)]).len(), 1);
        let two = contacts(&mut held, &[c(3, true)]);
        assert_eq!((two.len(), two[1].identity, two[1].x, two[1].y), (2, 3, 32768, 65535));
        let up = contacts(&mut held, &[c(0, false)]);
        assert!(up.len() == 2 && !up[0].touching && up[1].touching);
        assert_eq!(contacts(&mut held, &[c(3, true)]).len(), 1);
    }

    #[test]
    fn touches_turn_back_upright() {
        assert_eq!(turned(0, 0.25, 0.75), (0.25, 0.75));
        assert_eq!(turned(90, 0.25, 0.75), (0.75, 0.75));
        assert_eq!(turned(180, 0.25, 0.75), (0.75, 0.25));
        assert_eq!(turned(270, 0.25, 0.75), (0.25, 0.25));
    }

    #[test]
    fn display_bounds_are_pixels() {
        let v: plist::Value = plist::from_bytes(br#"<?xml version="1.0"?><plist version="1.0"><dict><key>displays</key><array><dict>
            <key>primary</key><true/><key>pointScale</key><integer>3</integer><key>bounds</key><array><array><integer>0</integer><integer>0</integer></array>
            <array><integer>1320</integer><integer>2868</integer></array></array></dict></array></dict></plist>"#).unwrap();
        assert_eq!(size_of(&v), Some((1320, 2868)));
    }

    #[test]
    fn pictures() {
        assert_eq!(image_kind(b"\x89PNG\r\n"), Some(rtp::PNG));
        assert_eq!(image_kind(b"MM\0*"), None);
    }
}
