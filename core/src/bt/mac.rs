//! The Mac as a Bluetooth LE keyboard and mouse (HID over GATT), through CoreBluetooth.
//!
//! What it takes for iOS to accept it was worked out by iPhone Use (YueChen) and Clak (sryo):
//! service UUIDs in their long form, encrypted characteristics, a Report Reference on every report.
//! All CoreBluetooth objects are made and used on one serial queue.

use super::{News, hid::{self, ABSOLUTE, ABSOLUTE_MAP, CONSUMER, KEYBOARD, MAIN_MAP, RELATIVE}};
use crate::hub::Result;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::{AnyThread, DefinedClass, Message, define_class, msg_send, rc::Retained, runtime::{AnyObject, ProtocolObject}};
use objc2_core_bluetooth::*;
use objc2_foundation::{NSArray, NSData, NSDictionary, NSError, NSObject, NSObjectProtocol, NSString, NSUUID};
use std::{cell::RefCell, collections::{BTreeSet, HashMap, VecDeque}, sync::{Arc, atomic::{AtomicUsize, Ordering::SeqCst}}};
use tokio::sync::mpsc::UnboundedSender;

const NAME: &str = "Krajok";
const CHANGED: u8 = 0xff; // Service Changed, among the report numbers

#[derive(Default)]
struct State {
    manager: Option<Retained<CBPeripheralManager>>,
    central: Option<Retained<CBCentralManager>>,
    calling: Option<Retained<CBPeripheral>>,
    todo: VecDeque<Retained<CBMutableService>>,
    published: bool,
    /// characteristics by the report they carry
    reports: HashMap<u8, Retained<CBMutableCharacteristic>>,
    main_map: Option<Retained<CBMutableCharacteristic>>,
    abs_map: Option<Retained<CBMutableCharacteristic>>,
    phones: HashMap<String, (Retained<CBCentral>, BTreeSet<u8>)>,
    target: Option<String>,
    nudged: BTreeSet<String>,
    pending: VecDeque<(u8, Vec<u8>)>,
}

struct Ivars {
    s: RefCell<State>,
    news: UnboundedSender<News>,
    known: String,
    backlog: Arc<AtomicUsize>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and this has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "KrajokHID"]
    #[ivars = Ivars]
    struct Hid;

    unsafe impl NSObjectProtocol for Hid {}

    unsafe impl CBPeripheralManagerDelegate for Hid {
        #[unsafe(method(peripheralManagerDidUpdateState:))]
        fn state(&self, m: &CBPeripheralManager) {
            self.forget();
            let auth = unsafe { CBManager::authorization_class() };
            match unsafe { m.state() } {
                CBManagerState::PoweredOn => {
                    unsafe { m.removeAllServices() };
                    let v = self.services();
                    self.ivars().s.borrow_mut().todo = v;
                    self.add_next(m);
                }
                CBManagerState::Unauthorized => self.tell("denied", ""),
                CBManagerState::PoweredOff => self.tell("off", ""),
                CBManagerState::Unsupported => self.tell("error", "Mac เครื่องนี้ไม่มี Bluetooth LE"),
                _ if auth == CBManagerAuthorization::NotDetermined => self.tell("asking", ""),
                _ => self.tell("starting", ""),
            }
        }

        #[unsafe(method(peripheralManager:didAddService:error:))]
        fn added(&self, m: &CBPeripheralManager, s: &CBService, e: Option<&NSError>) {
            if let Some(e) = e {
                return self.tell("error", &format!("ประกาศบริการ {} ไม่ได้: {}", unsafe { s.UUID().UUIDString() }, e.localizedDescription()));
            }
            self.add_next(m);
        }

        #[unsafe(method(peripheralManagerDidStartAdvertising:error:))]
        fn advertising(&self, _m: &CBPeripheralManager, e: Option<&NSError>) {
            match e {
                Some(e) if e.code() != 9 /* already advertising */ => self.tell("error", &format!("ประกาศชื่อผ่าน Bluetooth ไม่ได้: {}", e.localizedDescription())),
                _ if self.ivars().s.borrow().target.is_none() => self.tell("waiting", ""),
                _ => {}
            }
        }

        #[unsafe(method(peripheralManager:didReceiveReadRequest:))]
        fn read(&self, m: &CBPeripheralManager, r: &CBATTRequest) {
            let c = unsafe { r.characteristic() };
            let value: Option<Vec<u8>> = {
                let s = self.ivars().s.borrow();
                let is = |x: &Option<Retained<CBMutableCharacteristic>>| x.as_ref().is_some_and(|x| same(x, &c));
                match short(&c).as_str() {
                    "2A4B" if is(&s.main_map) => Some(MAIN_MAP.to_vec()),
                    "2A4B" if is(&s.abs_map) => Some(ABSOLUTE_MAP.to_vec()),
                    "2A4E" => Some(vec![1]),
                    "2A19" => Some(vec![100]),
                    // the one report that is not in the list is the keyboard's LEDs
                    "2A4D" => Some(vec![0; s.reports.iter().find(|(_, x)| same(x, &c)).map_or(1, |(id, _)| hid::length(*id))]),
                    _ => None,
                }
            };
            let at = unsafe { r.offset() };
            let result = match value {
                Some(v) if at <= v.len() => {
                    unsafe { r.setValue(Some(&NSData::with_bytes(&v[at..]))) };
                    CBATTError::Success
                }
                Some(_) => CBATTError::InvalidOffset,
                None => CBATTError::AttributeNotFound,
            };
            unsafe { m.respondToRequest_withResult(r, result) };
        }

        #[unsafe(method(peripheralManager:didReceiveWriteRequests:))]
        fn write(&self, m: &CBPeripheralManager, v: &NSArray<CBATTRequest>) {
            for r in v.iter() {
                let (c, p) = unsafe { (r.characteristic(), r.central()) };
                if short(&c) == "2A4C" {
                    self.stale(&id_of(&p));
                }
            }
            if let Some(r) = v.firstObject() {
                unsafe { m.respondToRequest_withResult(&r, CBATTError::Success) };
            }
        }

        #[unsafe(method(peripheralManager:central:didSubscribeToCharacteristic:))]
        fn subscribed(&self, _m: &CBPeripheralManager, p: &CBCentral, c: &CBCharacteristic) {
            let Some(report) = self.report_of(c) else { return };
            self.ivars().s.borrow_mut().phones.entry(id_of(p)).or_insert_with(|| (p.retain(), BTreeSet::new())).1.insert(report);
            self.choose();
        }

        #[unsafe(method(peripheralManager:central:didUnsubscribeFromCharacteristic:))]
        fn unsubscribed(&self, _m: &CBPeripheralManager, p: &CBCentral, c: &CBCharacteristic) {
            let Some(report) = self.report_of(c) else { return };
            {
                let mut s = self.ivars().s.borrow_mut();
                let id = id_of(p);
                if let Some(x) = s.phones.get_mut(&id) {
                    x.1.remove(&report);
                    if x.1.is_empty() { s.phones.remove(&id); }
                }
            }
            self.choose();
        }

        #[unsafe(method(peripheralManagerIsReadyToUpdateSubscribers:))]
        fn room(&self, _m: &CBPeripheralManager) {
            self.drain();
        }
    }

    unsafe impl CBCentralManagerDelegate for Hid {
        #[unsafe(method(centralManagerDidUpdateState:))]
        fn central_state(&self, _m: &CBCentralManager) {
            self.call();
        }

        #[unsafe(method(centralManager:didDisconnectPeripheral:error:))]
        fn gone(&self, _m: &CBCentralManager, _p: &CBPeripheral, _e: Option<&NSError>) {
            self.call(); // waits until the phone is near again
        }
    }
);

fn id_of(p: &CBCentral) -> String {
    unsafe { p.identifier() }.UUIDString().to_string()
}
fn short(c: &CBCharacteristic) -> String {
    unsafe { c.UUID().UUIDString() }.to_string()
}
fn same(a: &CBMutableCharacteristic, b: &CBCharacteristic) -> bool {
    std::ptr::eq(a as *const _ as *const u8, b as *const _ as *const u8)
}
fn uuid(s: &str) -> Retained<CBUUID> {
    unsafe { CBUUID::UUIDWithString(&NSString::from_str(s)) }
}
/// CoreBluetooth refuses the system's own services in their short form.
fn long(s: &str) -> Retained<CBUUID> {
    uuid(&format!("0000{s}-0000-1000-8000-00805F9B34FB"))
}

type P = CBCharacteristicProperties;
type A = CBAttributePermissions;

fn characteristic(id: &str, p: P, value: Option<&[u8]>, a: A) -> Retained<CBMutableCharacteristic> {
    let v = value.map(NSData::with_bytes);
    unsafe { CBMutableCharacteristic::initWithType_properties_value_permissions(CBMutableCharacteristic::alloc(), &uuid(id), p, v.as_deref(), a) }
}
fn service(id: &str, c: &[Retained<CBMutableCharacteristic>]) -> Retained<CBMutableService> {
    let s = unsafe { CBMutableService::initWithType_primary(CBMutableService::alloc(), &long(id), true) };
    let c: Vec<Retained<CBCharacteristic>> = c.iter().map(|c| c.clone().into_super()).collect();
    unsafe { s.setCharacteristics(Some(&NSArray::from_retained_slice(&c))) };
    s
}
/// Which report a characteristic carries, and whether as input (1) or output (2).
fn reference(c: &CBMutableCharacteristic, id: u8, kind: u8) {
    let v = NSData::with_bytes(&[id, kind]);
    let d = unsafe { CBMutableDescriptor::initWithType_value(CBMutableDescriptor::alloc(), &uuid("2908"), Some(&v)) };
    unsafe { c.setDescriptors(Some(&NSArray::from_retained_slice(&[d.into_super()]))) };
}

impl Hid {
    fn tell(&self, s: &'static str, why: &str) {
        let _ = self.ivars().news.send(News::State(s, why.into()));
    }

    /// A restarted Bluetooth has dropped every connection and service.
    fn forget(&self) {
        let mut s = self.ivars().s.borrow_mut();
        s.todo.clear(); s.reports.clear(); s.phones.clear(); s.pending.clear(); s.nudged.clear();
        (s.published, s.main_map, s.abs_map) = (false, None, None);
        self.ivars().backlog.store(0, SeqCst);
        if s.target.take().is_some() {
            let _ = self.ivars().news.send(News::Phone(None));
        }
    }

    /// Phones cache this: the order is part of it.
    fn services(&self) -> VecDeque<Retained<CBMutableService>> {
        let mut s = self.ivars().s.borrow_mut();
        let changed = characteristic("2A05", P::Indicate, None, A::Readable);
        s.reports.insert(CHANGED, changed.clone());
        let mut hid = |main: bool, ids: &[u8]| {
            let map = characteristic("2A4B", P::Read, None, A::ReadEncryptionRequired);
            let mut v = vec![
                characteristic("2A4A", P::Read, Some(&[0x11, 0x01, 0x00, 0x02]), A::Readable),
                map.clone(),
                characteristic("2A4C", P::WriteWithoutResponse, None, A::WriteEncryptionRequired),
                characteristic("2A4E", P::Read | P::WriteWithoutResponse, None, A::Readable | A::Writeable), // written before pairing
            ];
            for &id in ids {
                let c = characteristic("2A4D", P::Read | P::Notify, None, A::ReadEncryptionRequired);
                reference(&c, id, 1);
                s.reports.insert(id, c.clone());
                v.push(c);
            }
            if main {
                let leds = characteristic("2A4D", P::Read | P::Write | P::WriteWithoutResponse, None, A::ReadEncryptionRequired | A::WriteEncryptionRequired);
                reference(&leds, KEYBOARD, 2);
                v.push(leds);
                s.main_map = Some(map);
            } else {
                s.abs_map = Some(map);
            }
            service("1812", &v)
        };
        let (main, abs) = (hid(true, &[KEYBOARD, RELATIVE, CONSUMER]), hid(false, &[ABSOLUTE]));
        [
            service("1801", &[changed]),
            main,
            service("180A", &[
                characteristic("2A29", P::Read, Some(NAME.as_bytes()), A::Readable),
                characteristic("2A50", P::Read, Some(&[0x02, 0xFF, 0xFF, 0x00, 0x01, 0x00, 0x01]), A::Readable),
            ]),
            service("180F", &[characteristic("2A19", P::Read | P::Notify, None, A::Readable)]),
            abs,
        ].into()
    }

    fn add_next(&self, m: &CBPeripheralManager) {
        let next = self.ivars().s.borrow_mut().todo.pop_front();
        if let Some(s) = next {
            return unsafe { m.addService(&s) };
        }
        self.ivars().s.borrow_mut().published = true;
        // here the short form is right: the long one does not fit next to the name
        let name: Retained<AnyObject> = NSString::from_str(NAME).into_super().into_super();
        let ids: Retained<AnyObject> = Retained::into_super(NSArray::from_retained_slice(&[uuid("1812")]).into_super());
        unsafe {
            let d = NSDictionary::from_retained_objects(&[CBAdvertisementDataLocalNameKey, CBAdvertisementDataServiceUUIDsKey], &[name, ids]);
            m.startAdvertising(Some(&d));
        }
        self.call();
    }

    fn report_of(&self, c: &CBCharacteristic) -> Option<u8> {
        self.ivars().s.borrow().reports.iter().find(|(_, x)| same(x, c)).map(|(id, _)| *id)
    }

    /// Input goes to one phone: the known one when it is here, and otherwise the one that already has it.
    fn choose(&self) {
        let mut s = self.ivars().s.borrow_mut();
        let listens = |s: &State, id: &str| s.phones.get(id).is_some_and(|p| p.1.contains(&RELATIVE) || p.1.contains(&ABSOLUTE));
        let known = &self.ivars().known;
        let next = if listens(&s, known) { Some(known.clone()) } else {
            s.target.clone().filter(|t| listens(&s, t)).or_else(|| s.phones.keys().find(|k| listens(&s, k)).cloned())
        };
        if next != s.target {
            s.target = next.clone();
            s.pending.clear();
            self.ivars().backlog.store(0, SeqCst);
            let _ = self.ivars().news.send(News::Phone(next));
        }
    }

    /// A phone that trusts an old copy of the services writes, but never listens: tell it to look again, once.
    fn stale(&self, id: &str) {
        let (m, c, p) = {
            let mut s = self.ivars().s.borrow_mut();
            let Some((p, r)) = s.phones.get(id) else { return };
            if !r.contains(&CHANGED) || r.len() > 1 || s.nudged.contains(id) { return }
            let p = p.clone();
            s.nudged.insert(id.into());
            let (Some(m), Some(c)) = (s.manager.clone(), s.reports.get(&CHANGED).cloned()) else { return };
            (m, c, p)
        };
        unsafe { m.updateValue_forCharacteristic_onSubscribedCentrals(&NSData::with_bytes(&[0x10, 0x00, 0xff, 0xff]), &c, Some(&NSArray::from_retained_slice(&[p]))) };
    }

    fn push(&self, report: u8, data: Vec<u8>) {
        {
            let mut s = self.ivars().s.borrow_mut();
            if !s.published || s.target.is_none() {
                self.ivars().backlog.store(0, SeqCst);
                return;
            }
            s.pending.push_back((report, data));
        }
        self.drain();
    }

    fn drain(&self) {
        loop {
            let (m, c, p, d) = {
                let mut s = self.ivars().s.borrow_mut();
                let Some((report, data)) = s.pending.front().cloned() else { break };
                let phone = s.target.as_ref().and_then(|t| s.phones.get(t)).filter(|p| p.1.contains(&report)).map(|p| p.0.clone());
                let (Some(m), Some(c), Some(p)) = (s.manager.clone(), s.reports.get(&report).cloned(), phone) else {
                    s.pending.pop_front(); // the phone does not take this kind
                    continue;
                };
                (m, c, p, NSData::with_bytes(&data))
            };
            if !unsafe { m.updateValue_forCharacteristic_onSubscribedCentrals(&d, &c, Some(&NSArray::from_retained_slice(&[p]))) } {
                break; // full: peripheralManagerIsReadyToUpdateSubscribers comes
            }
            self.ivars().s.borrow_mut().pending.pop_front();
        }
        self.ivars().backlog.store(self.ivars().s.borrow().pending.len(), SeqCst);
    }

    /// Asks a phone that was paired before to connect; there is no time limit on it.
    fn call(&self) {
        let (m, calling) = {
            let s = self.ivars().s.borrow();
            let Some(m) = s.central.clone() else { return };
            if !s.published || unsafe { m.state() } != CBManagerState::PoweredOn { return }
            (m, s.calling.clone())
        };
        let p = calling.or_else(|| {
            let id = NSUUID::from_string(&NSString::from_str(&self.ivars().known))?;
            unsafe { m.retrievePeripheralsWithIdentifiers(&NSArray::from_retained_slice(&[id])) }.firstObject()
        });
        if let Some(p) = p {
            unsafe { m.connectPeripheral_options(&p, None) };
            self.ivars().s.borrow_mut().calling = Some(p);
        }
    }

    fn shut(&self) {
        let (m, c, p) = {
            let mut s = self.ivars().s.borrow_mut();
            (s.manager.take(), s.central.take(), s.calling.take())
        };
        unsafe {
            if let Some(c) = c {
                if let Some(p) = p { c.cancelPeripheralConnection(&p) }
                c.setDelegate(None);
            }
            if let Some(m) = m {
                m.setDelegate(None);
                m.stopAdvertising();
                m.removeAllServices();
            }
        }
        *self.ivars().s.borrow_mut() = State::default();
    }
}

/// Moves to the queue, and is used there only.
struct OnQueue(Retained<Hid>);
unsafe impl Send for OnQueue {}
unsafe impl Sync for OnQueue {}
impl OnQueue {
    fn get(&self) -> &Hid { &self.0 }
}

pub struct Radio {
    queue: DispatchRetained<DispatchQueue>,
    hid: Arc<OnQueue>,
    backlog: Arc<AtomicUsize>,
}

impl Radio {
    pub fn start(known: &str, news: UnboundedSender<News>) -> Result<Self> {
        let backlog = Arc::new(AtomicUsize::new(0));
        let queue = DispatchQueue::new("com.krajok.bluetooth", None);
        let this = Hid::alloc().set_ivars(Ivars { s: RefCell::default(), news, known: known.into(), backlog: backlog.clone() });
        let hid: Retained<Hid> = unsafe { msg_send![super(this), init] };
        let hid = Arc::new(OnQueue(hid));
        let (h, q) = (hid.clone(), OnQueueRef(queue.clone()));
        queue.exec_async(move || {
            let (h, q) = (h.get(), q.get());
            let m = unsafe { CBPeripheralManager::initWithDelegate_queue(CBPeripheralManager::alloc(), Some(ProtocolObject::from_ref(h)), Some(q)) };
            h.ivars().s.borrow_mut().manager = Some(m);
            let c = unsafe { CBCentralManager::initWithDelegate_queue(CBCentralManager::alloc(), Some(ProtocolObject::from_ref(h)), Some(q)) };
            h.ivars().s.borrow_mut().central = Some(c);
        });
        Ok(Self { queue, hid, backlog })
    }

    pub fn stop(&self) {
        let h = self.hid.clone();
        self.queue.exec_sync(move || h.get().shut());
    }

    pub fn backlog(&self) -> &AtomicUsize {
        &self.backlog
    }

    pub fn send(&self, report: u8, data: Vec<u8>) {
        self.backlog.fetch_add(1, SeqCst);
        let h = self.hid.clone();
        self.queue.exec_async(move || h.get().push(report, data));
    }
}

struct OnQueueRef(DispatchRetained<DispatchQueue>);
unsafe impl Send for OnQueueRef {}
impl OnQueueRef {
    fn get(&self) -> &DispatchQueue { &self.0 }
}
