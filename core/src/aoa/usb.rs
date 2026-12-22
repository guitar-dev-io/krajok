//! The cable: finding phones, asking one to become an accessory, and the two bulk endpoints.
//! Nothing about a phone is assumed: interface and endpoints are read from its own USB descriptors.

use super::hid::Control;
use crate::hub::{Result, err, problem};
use std::time::Duration;
use tokio::sync::mpsc;

/// Google's ids of a phone in accessory mode: accessory, accessory with adb, and the same two with audio.
const GOOGLE: u16 = 0x18d1;
const ACCESSORY: [u16; 4] = [0x2d00, 0x2d01, 0x2d04, 0x2d05];
/// One transfer: more than this the accessory driver of the phone does not hand over in one read.
const CHUNK: usize = 16384;

/// What this computer says it is. res/xml/accessory_filter.xml of the companion has to name the same.
pub const STRINGS: [&str; 5] = ["Kajok", "Kajok Companion", "Mirror and control this Android from Kajok", "1", "https://github.com/guitar-dev-io/krajok/releases"];

pub const GET_PROTOCOL: u8 = 51;
pub const SEND_STRING: u8 = 52;
pub const START: u8 = 53;

/// A phone on the cable, before anything was asked of it.
#[derive(Debug, Clone)]
pub struct Found {
    /// its serial number, or where it is plugged in
    pub id: String,
    pub serial: String,
    pub name: String,
    pub maker: String,
    pub accessory: bool,
}

/// An open connection to a phone in accessory mode. It ends when this is dropped.
pub struct Link {
    /// What the phone sends, in pieces. Few of them wait here: a slow window slows the cable down.
    pub read: mpsc::Receiver<Vec<u8>>,
    pub write: mpsc::Sender<Vec<u8>>,
    pub control: mpsc::UnboundedSender<Control>,
    /// AOA 2.0 and later have HID.
    pub protocol: u16,
    pub tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for Link {
    fn drop(&mut self) { self.tasks.iter().for_each(|t| t.abort()) }
}

pub fn is_accessory(vendor: u16, product: u16) -> bool { vendor == GOOGLE && ACCESSORY.contains(&product) }

/// Makers of Android phones, for one whose interfaces do not say what it is (charging only).
const MAKERS: [u16; 17] = [0x18d1, 0x04e8, 0x2717, 0x22b8, 0x0bb4, 0x12d1, 0x22d9, 0x2a70, 0x2d95, 0x1004, 0x0fce, 0x19d2, 0x0b05, 0x17ef, 0x1ebf, 0x2a45, 0x339b];

/// Whether a device with these ids and interfaces (class, subclass, protocol) can be an Android phone.
pub fn android(vendor: u16, product: u16, interfaces: &[(u8, u8, u8)]) -> bool {
    if vendor == 0x05ac { return false } // Apple
    let adb = interfaces.contains(&(0xff, 0x42, 1));
    let hub_or_input = interfaces.iter().any(|i| matches!(i.0, 3 | 9));
    is_accessory(vendor, product) || adb || (MAKERS.contains(&vendor) && !hub_or_input)
}

/// The accessory interface: vendor specific, and not adb's (subclass 0x42) or another of a vendor.
pub fn accessory_interface(class: u8, subclass: u8, protocol: u8) -> bool { (class, subclass, protocol) == (0xff, 0xff, 0) }

#[cfg(not(feature = "fake-aoa"))]
mod real {
    use super::*;
    use nusb::{Device, DeviceInfo, Interface, descriptors::TransferType, transfer::{Buffer, Bulk, ControlIn, ControlOut, ControlType, Direction, In, Out, Recipient}};

    fn found(d: &DeviceInfo) -> Option<Found> {
        let i: Vec<_> = d.interfaces().map(|i| (i.class(), i.subclass(), i.protocol())).collect();
        if !android(d.vendor_id(), d.product_id(), &i) { return None }
        let serial = d.serial_number().unwrap_or_default().to_owned();
        let place = format!("{}-{}", d.bus_id(), d.port_chain().iter().map(u8::to_string).collect::<Vec<_>>().join("."));
        Some(Found {
            id: if serial.is_empty() { place } else { serial.clone() },
            serial,
            name: d.product_string().unwrap_or("Android").to_owned(),
            maker: d.manufacturer_string().unwrap_or_default().to_owned(),
            accessory: is_accessory(d.vendor_id(), d.product_id()),
        })
    }

    async fn all() -> Result<Vec<(DeviceInfo, Found)>> {
        let l = nusb::list_devices().await.map_err(|e| err(format!("อ่านรายการ USB ไม่ได้: {e}")))?;
        Ok(l.filter_map(|d| found(&d).map(|f| (d, f))).collect())
    }

    pub async fn list() -> Vec<Found> { all().await.unwrap_or_default().into_iter().map(|d| d.1).collect() }

    async fn one(id: &str) -> Result<(DeviceInfo, Found)> {
        all().await?.into_iter().find(|d| d.1.id == id).ok_or_else(|| problem("aoagone", "ไม่พบมือถือบนสาย USB"))
    }

    async fn open(d: &DeviceInfo) -> Result<Device> {
        d.open().await.map_err(|e| problem("aoabusy", format!("เปิดอุปกรณ์ USB ไม่ได้: {e}")))
    }

    /// Whoever can send control requests to the whole device. Windows can only through an interface that has WinUSB.
    #[derive(Clone)]
    struct Ep0 {
        #[cfg(not(windows))]
        device: Device,
        #[cfg(windows)]
        device: Interface,
    }
    impl Ep0 {
        async fn new(d: &Device) -> Result<Self> {
            #[cfg(not(windows))]
            return Ok(Self { device: d.clone() });
            #[cfg(windows)]
            {
                let n = d.active_configuration().ok().and_then(|c| c.interfaces().next().map(|i| i.interface_number())).unwrap_or(0);
                d.claim_interface(n).await.map(|device| Self { device })
                    .map_err(|_| problem("aoadriver", "Windows ยังไม่มีไดรเวอร์ WinUSB สำหรับมือถือเครื่องนี้ (USB Companion บน Windows ยังไม่รองรับ)"))
            }
        }
        async fn output(&self, c: &Control) -> std::result::Result<(), nusb::transfer::TransferError> {
            self.device.control_out(ControlOut { control_type: ControlType::Vendor, recipient: Recipient::Device, request: c.request, value: c.value, index: c.index, data: &c.data }, Duration::from_millis(1000)).await
        }
        async fn protocol(&self) -> Option<u16> {
            let r = self.device.control_in(ControlIn { control_type: ControlType::Vendor, recipient: Recipient::Device, request: GET_PROTOCOL, value: 0, index: 0, length: 2 }, Duration::from_millis(1000)).await.ok()?;
            let n = u16::from_le_bytes([*r.first()?, *r.get(1)?]);
            (n > 0).then_some(n)
        }
    }

    /// Another program that works with the phone holds one of its interfaces.
    pub async fn in_use(id: &str) -> Result<bool> {
        let (info, f) = one(id).await?;
        if f.accessory { return Ok(false) }
        let d = open(&info).await?;
        for i in info.interfaces() {
            if let Err(e) = d.claim_interface(i.interface_number()).await && e.kind() == nusb::ErrorKind::Busy {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Asks the phone to come back as an accessory, and waits until it has.
    pub async fn switch(id: &str) -> Result<()> {
        let (info, f) = one(id).await?;
        if f.accessory { return Ok(()) }
        let ep0 = Ep0::new(&open(&info).await?).await?;
        if ep0.protocol().await.is_none() { return Err(problem("noaoa", "อุปกรณ์นี้ไม่รองรับ Android Open Accessory")) }
        let send = |request, index, data: Vec<u8>| Control { request, value: 0, index, data };
        for (i, s) in STRINGS.iter().enumerate() {
            let mut b = s.as_bytes().to_vec();
            b.push(0);
            ep0.output(&send(SEND_STRING, i as u16, b)).await.map_err(|e| err(format!("ส่งข้อมูลให้มือถือไม่ได้: {e}")))?;
        }
        ep0.output(&send(START, 0, vec![])).await.map_err(|e| err(format!("มือถือไม่เข้าโหมด Accessory: {e}")))?;
        drop(ep0);
        // it leaves the bus and comes back with Google's ids and the same serial number
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if all().await?.iter().any(|(_, g)| g.accessory && (g.id == f.id || g.serial == f.serial)) { return Ok(()) }
        }
        Err(err("มือถือไม่กลับมาในโหมด Accessory ถอดสายแล้วเสียบใหม่"))
    }

    pub async fn open_link(id: &str) -> Result<Link> {
        let (info, _) = match one(id).await {
            Ok(d) if d.1.accessory => d,
            _ => return Err(problem("aoagone", "ไม่พบมือถือในโหมด Accessory")),
        };
        let device = open(&info).await?;
        // AOA asks for configuration 1. The system usually has set it; where it has not, set it here
        #[cfg(not(windows))]
        if device.active_configuration().is_err() {
            let _ = device.set_configuration(1).await;
        }
        let config = device.active_configuration().map_err(|e| err(format!("อ่าน USB descriptor ไม่ได้: {e}")))?;
        let (number, input, output) = config.interface_alt_settings()
            .filter(|i| accessory_interface(i.class(), i.subclass(), i.protocol()))
            .find_map(|i| {
                let bulk = |dir| i.endpoints().find(|e| e.transfer_type() == TransferType::Bulk && e.direction() == dir).map(|e| e.address());
                Some((i.interface_number(), bulk(Direction::In)?, bulk(Direction::Out)?))
            })
            .ok_or_else(|| err("ไม่พบ interface ของ Android Accessory"))?;
        let interface: Interface = device.claim_interface(number).await.map_err(|e| problem("aoabusy", format!("โปรแกรมอื่นใช้มือถืออยู่: {e}")))?;
        #[cfg(not(windows))]
        let ep0 = Ep0 { device: device.clone() };
        #[cfg(windows)]
        let ep0 = Ep0 { device: interface.clone() };
        let protocol = ep0.protocol().await.unwrap_or(0);
        let bad = |e| err(format!("เปิด USB endpoint ไม่ได้: {e}"));
        let mut ins = interface.endpoint::<Bulk, In>(input).map_err(bad)?;
        let mut outs = interface.endpoint::<Bulk, Out>(output).map_err(bad)?;

        let (read_tx, read) = mpsc::channel::<Vec<u8>>(32);
        let reader = tokio::spawn(async move {
            let len = CHUNK.next_multiple_of(ins.max_packet_size());
            for _ in 0..4 { ins.submit(Buffer::new(len)) }
            loop {
                let done = ins.next_complete().await;
                if done.status.is_err() { return } // unplugged: the channel closes
                let data = done.buffer[..done.actual_len].to_vec();
                ins.submit(done.buffer);
                if !data.is_empty() && read_tx.send(data).await.is_err() { return }
            }
        });
        let (write, mut write_rx) = mpsc::channel::<Vec<u8>>(64);
        let writer = tokio::spawn(async move {
            let packet = outs.max_packet_size();
            while let Some(data) = write_rx.recv().await {
                for c in pieces(&data, packet) {
                    outs.submit(c.to_vec().into());
                    // a phone whose app is not reading takes nothing: give the transfer up, not the connection
                    let done = match tokio::time::timeout(Duration::from_secs(1), outs.next_complete()).await {
                        Ok(d) => d,
                        Err(_) => { outs.cancel_all(); outs.next_complete().await }
                    };
                    match done.status {
                        Ok(()) => {}
                        Err(nusb::transfer::TransferError::Cancelled) => break,
                        Err(_) => return,
                    }
                }
            }
        });
        let (control, mut control_rx) = mpsc::unbounded_channel::<Control>();
        // not ended with the link: what is still waiting lets go of keys and takes the HID devices away
        tokio::spawn(async move {
            while let Some(c) = control_rx.recv().await { let _ = ep0.output(&c).await; }
        });
        Ok(Link { read, write, control, protocol, tasks: vec![reader, writer] })
    }
}

#[cfg(feature = "fake-aoa")]
mod real {
    //! A program in place of the phone (dev/fake_aoa.py), for the tests. To it: kind (0 bulk, 1 control), length,
    //! payload. From it: the bulk stream.
    use super::*;
    use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpStream};

    fn address() -> Option<String> { std::env::var("KRAJOK_AOA_FAKE").ok() }

    pub async fn list() -> Vec<Found> {
        let Some(a) = address() else { return vec![] };
        if TcpStream::connect(a).await.is_err() { return vec![] }
        vec![Found { id: "FAKE01".into(), serial: "FAKE01".into(), name: "Pixel Fake".into(), maker: "Google".into(), accessory: true }]
    }
    pub async fn in_use(_id: &str) -> Result<bool> { Ok(false) }
    pub async fn switch(_id: &str) -> Result<()> { Ok(()) }

    pub async fn open_link(_id: &str) -> Result<Link> {
        let s = TcpStream::connect(address().ok_or_else(|| err("no fake"))?).await?;
        let (mut r, mut w) = s.into_split();
        let (read_tx, read) = mpsc::channel::<Vec<u8>>(32);
        let reader = tokio::spawn(async move {
            let mut b = vec![0; CHUNK];
            while let Ok(n) = r.read(&mut b).await {
                if n == 0 || read_tx.send(b[..n].to_vec()).await.is_err() { return }
            }
        });
        let (write, mut write_rx) = mpsc::channel::<Vec<u8>>(64);
        let (control, mut control_rx) = mpsc::unbounded_channel::<Control>();
        tokio::spawn(async move {
            let (mut bulk, mut ctl) = (true, true);
            while bulk || ctl {
                let (kind, data) = tokio::select! {
                    biased;
                    c = control_rx.recv(), if ctl => match c {
                        Some(c) => (1u8, [&[c.request][..], &c.value.to_be_bytes(), &c.index.to_be_bytes(), &c.data].concat()),
                        None => { ctl = false; continue }
                    },
                    d = write_rx.recv(), if bulk => match d { Some(d) => (0, d), None => { bulk = false; continue } },
                };
                let all = [&[kind][..], &(data.len() as u32).to_be_bytes(), &data].concat();
                if w.write_all(&all).await.is_err() { return }
            }
        });
        Ok(Link { read, write, control, protocol: 2, tasks: vec![reader] })
    }
}

pub use real::{in_use, list, open_link, switch};

/// A transfer that fills its last packet does not end by itself: the last byte then goes on its own.
pub fn pieces(data: &[u8], packet: usize) -> Vec<&[u8]> {
    let mut out: Vec<&[u8]> = data.chunks(CHUNK).collect();
    if let Some(&last) = out.last() && last.len() < CHUNK && packet > 0 && last.len() % packet == 0 {
        out.pop();
        let (a, b) = last.split_at(last.len() - 1);
        out.extend([a, b]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn which_devices_are_phones() {
        let (mtp, adb) = ((6, 1, 1), (0xff, 0x42, 1));
        assert!(android(0x2717, 0xff08, &[mtp]));
        assert!(android(0x1234, 1, &[mtp, adb])); // a maker that is not listed, with USB debugging
        assert!(android(0x18d1, 0x2d00, &[(0xff, 0xff, 0)]));
        assert!(!android(0x05ac, 0x12a8, &[mtp])); // iPhone
        assert!(!android(0x04a9, 0x3000, &[mtp])); // a camera
        assert!(!android(0x04e8, 0x6000, &[(9, 0, 0)])); // a hub of a maker of phones
        assert!(accessory_interface(0xff, 0xff, 0) && !accessory_interface(0xff, 0x42, 1));
    }

    #[test]
    fn transfers_end() {
        let len = |n: usize| pieces(&vec![0; n], 512).iter().map(|c| c.len()).collect::<Vec<_>>();
        assert_eq!(len(100), [100]);
        assert_eq!(len(1024), [1023, 1]);
        assert_eq!(len(16384), [16384]);
        assert_eq!(len(16384 + 512), [16384, 511, 1]);
    }
}
