//! A mouse and a keyboard that Android's own kernel makes (UHID), so that input needs no permission to
//! inject events. scrcpy's server opens the devices; the reports come from here.
//!
//! The messages, ids and the maps of the mouse and the keyboard are those of scrcpy 5.1, the version of the
//! server that Krajok carries: app/src/control_msg.c, app/src/hid/hid_mouse.c and hid_keyboard.c.
//! The third device, for Back, Home and the like, is Krajok's own.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};

const KEYBOARD: u16 = 1;
const MOUSE: u16 = 2;
const BUTTONS: u16 = 11; // scrcpy's gamepads have 3 to 10
const NAMES: [(u16, &str); 3] = [(KEYBOARD, "Krajok Keyboard"), (MOUSE, "Krajok Mouse"), (BUTTONS, "Krajok Buttons")];

const MOUSE_MAP: &[u8] = &[
    // 5 buttons and padding
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00, 0x05, 0x09, 0x19, 0x01, 0x29, 0x05, 0x15, 0x00, 0x25, 0x01, 0x95, 0x05,
    0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75, 0x03, 0x81, 0x01,
    // dx, dy, wheel
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
    // the wheel to the side
    0x05, 0x0C, 0x0A, 0x38, 0x02, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06, 0xC0, 0xC0,
];
const KEYBOARD_MAP: &[u8] = &[
    // modifiers, reserved
    0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
    0x75, 0x08, 0x95, 0x01, 0x81, 0x01,
    // LEDs
    0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x75, 0x01, 0x95, 0x05, 0x91, 0x02, 0x75, 0x03, 0x95, 0x01, 0x91, 0x01,
    // 6 keys
    0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x15, 0x00, 0x25, 0x65, 0x75, 0x08, 0x95, 0x06, 0x81, 0x00, 0xC0,
];
/// One bit for each of PRESS, in its order.
const BUTTONS_MAP: &[u8] = &[
    0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x07,
    0x0A, 0x23, 0x02, 0x0A, 0x24, 0x02, 0x0A, 0xA2, 0x01, 0x09, 0xE9, 0x09, 0xEA, 0x09, 0x30, 0x0A, 0x1D, 0x02, 0x81, 0x02,
    0x95, 0x01, 0x81, 0x01, 0xC0,
];
/// (button, Linux key that the usage becomes in drivers/hid/hid-input.c, what Android's Generic.kl has to make of it)
const PRESS: [(&str, u32, &str); 7] = [
    ("home", 172, "HOME"), ("back", 158, "BACK"), ("switcher", 580, "APP_SWITCH"), ("volumeUp", 115, "VOLUME_UP"),
    ("volumeDown", 114, "VOLUME_DOWN"), ("lock", 116, "POWER"), ("paste", 135, "PASTE"),
];

fn create(id: u16, name: &str, map: &[u8]) -> Vec<u8> {
    let mut b = vec![12];
    for v in [id, 0, 0] { b.extend_from_slice(&v.to_be_bytes()) } // no vendor and no product, as scrcpy
    b.push(name.len() as u8);
    b.extend_from_slice(name.as_bytes());
    b.extend_from_slice(&(map.len() as u16).to_be_bytes());
    b.extend_from_slice(map);
    b
}
fn input(id: u16, data: &[u8]) -> Vec<u8> {
    [&[13], &id.to_be_bytes()[..], &(data.len() as u16).to_be_bytes(), data].concat()
}
fn destroy(id: u16) -> Vec<u8> {
    [&[14], &id.to_be_bytes()[..]].concat()
}

#[derive(Default)]
struct Mouse {
    held: u8,
    rest: [f64; 4], // what is too small to be sent yet
}
impl Mouse {
    /// `by`: right, down, wheel up, wheel right. A long way takes several reports.
    fn report(&mut self, held: u8, by: [f64; 4]) -> Vec<[u8; 5]> {
        const FAR: f64 = 127.0 * 16.0;
        let mut n = [0i32; 4];
        for (i, v) in by.into_iter().enumerate() {
            let all = (self.rest[i] + if v.is_finite() { v } else { 0.0 }).clamp(-FAR, FAR);
            (n[i], self.rest[i]) = (all.trunc() as i32, all.fract());
        }
        let mut out = Vec::new();
        while self.held != held || n != [0; 4] {
            self.held = held;
            let mut r = [held, 0, 0, 0, 0];
            for (n, r) in n.iter_mut().zip(&mut r[1..]) {
                let step = (*n).clamp(-127, 127);
                *n -= step;
                *r = step as i8 as u8;
            }
            out.push(r);
        }
        out
    }
}

/// The keys that are held; each report has all of them.
#[derive(Default)]
struct Keys(BTreeSet<u8>);
impl Keys {
    /// None when nothing changes: Android repeats a held key by itself.
    fn set(&mut self, usage: u64, down: bool) -> Option<[u8; 8]> {
        let u = match usage {
            0xe3 => 0xe0, 0xe7 => 0xe4, // Command does what Ctrl does there
            0x04..=0x65 | 0xe0..=0xe7 => usage as u8,
            _ => return None,
        };
        (if down { self.0.insert(u) } else { self.0.remove(&u) }).then(|| self.report())
    }
    fn report(&self) -> [u8; 8] {
        let mut r = [0; 8];
        self.0.range(0xe0..).for_each(|u| r[0] |= 1 << (u - 0xe0));
        let keys: Vec<u8> = self.0.range(..0xe0).copied().collect();
        if keys.len() > 6 { r[2..].fill(1) } else { r[2..2 + keys.len()].copy_from_slice(&keys) } // 1: too many keys
        r
    }
}

/// The devices that are open now. Everything returns the messages for the server.
#[derive(Default)]
pub struct Uhid {
    mouse: Option<Mouse>,
    keys: Option<Keys>,
    pressed: Option<u8>, // the third device is there while any other is
}
type Messages = Vec<Vec<u8>>;

impl Uhid {
    pub fn has_mouse(&self) -> bool { self.mouse.is_some() }
    pub fn has_keyboard(&self) -> bool { self.keys.is_some() }
    pub fn any(&self) -> bool { self.pressed.is_some() }

    /// Opens and closes devices until just these are there.
    pub fn set(&mut self, mouse: bool, keyboard: bool) -> Messages {
        let now = [(KEYBOARD, self.has_keyboard(), keyboard, KEYBOARD_MAP), (MOUSE, self.has_mouse(), mouse, MOUSE_MAP), (BUTTONS, self.any(), mouse || keyboard, BUTTONS_MAP)];
        let mut out = if now.iter().any(|(_, was, is, _)| *was && !is) { self.release() } else { vec![] };
        for ((id, was, is, map), (_, name)) in now.into_iter().zip(NAMES) {
            if !was && is { out.push(create(id, name, map)) }
            if was && !is { out.push(destroy(id)) }
        }
        if self.has_mouse() != mouse { self.mouse = mouse.then(Mouse::default) }
        if self.has_keyboard() != keyboard { self.keys = keyboard.then(Keys::default) }
        if self.any() != (mouse || keyboard) { self.pressed = (mouse || keyboard).then_some(0) }
        out
    }

    /// Lifts all that is held.
    pub fn release(&mut self) -> Messages {
        let mut out = Vec::new();
        if let Some(m) = &mut self.mouse {
            m.rest = [0.0; 4];
            out.extend(m.report(0, [0.0; 4]).iter().map(|r| input(MOUSE, r)));
        }
        if let Some(k) = &mut self.keys && !k.0.is_empty() {
            k.0.clear();
            out.push(input(KEYBOARD, &[0; 8]));
        }
        if let Some(p) = &mut self.pressed && *p != 0 {
            *p = 0;
            out.push(input(BUTTONS, &[0]));
        }
        out
    }

    pub fn mouse(&mut self, held: u8, by: [f64; 4]) -> Messages {
        self.mouse.as_mut().map(|m| m.report(held & 31, by)).unwrap_or_default().iter().map(|r| input(MOUSE, r)).collect()
    }
    pub fn key(&mut self, usage: u64, down: bool) -> Messages {
        self.keys.as_mut().and_then(|k| k.set(usage, down)).iter().map(|r| input(KEYBOARD, r)).collect()
    }
    pub fn press(&mut self, name: &str, down: bool) -> Messages {
        let (Some(p), Some(i)) = (&mut self.pressed, PRESS.iter().position(|b| b.0 == name)) else { return vec![] };
        *p = if down { *p | 1 << i } else { *p & !(1 << i) };
        vec![input(BUTTONS, &[*p])]
    }

    /// A shortcut on the keyboard, one message for each step. Not mixed with what the user holds.
    pub fn chord(&mut self, how: Chord) -> Messages {
        if self.keys.is_none() { return vec![] }
        let mut out = self.release();
        for r in [[how.0, 0, 0, 0, 0, 0, 0, 0], [how.0, 0, how.1, 0, 0, 0, 0, 0], [how.0, 0, 0, 0, 0, 0, 0, 0], [0; 8]] { out.push(input(KEYBOARD, &r)) }
        out
    }
}

// ---- which buttons the phone knows ----

/// Modifiers, key.
pub type Chord = (u8, u8);
/// What stands in for a button on Android 14 and later (PhoneWindowManager.java: Meta with Enter, Backspace or Tab).
fn chord(name: &str) -> Option<Chord> {
    match name { "home" => Some((8, 0x28)), "back" => Some((8, 0x2a)), "switcher" => Some((8, 0x2b)), "paste" => Some((1, 0x19)), _ => None }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Way {
    /// Android has the key, and a meaning for it. Whether the maker's system acts on it only the screen can tell.
    Hid,
    Keys(Chord),
    No,
}
impl Serialize for Way {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(match self { Way::Hid => "hid", Way::Keys(_) => "shortcut", Way::No => "no" })
    }
}
pub type Ways = BTreeMap<&'static str, Way>;

/// Prints what `ways` reads: the phone's input devices, and the key layout for keyboards without one of their own.
pub const LOOK: &str = "getevent -p; echo; echo ==layout; for d in /product /system_ext /odm /vendor /system; do \
    if [ -r $d/usr/keylayout/Generic.kl ]; then cat $d/usr/keylayout/Generic.kl; break; fi; done";
/// Opens the device and closes it again, which changes nothing. If the server could not open it, it would end, and the picture with it.
pub const PROBE: &str = "[ -c /dev/uhid ] && (: <>/dev/uhid) 2>/dev/null && echo krajok-uhid-ok";
pub fn probed(answer: &str) -> bool { answer.lines().any(|l| l.trim() == "krajok-uhid-ok") }

/// Whether the devices are there, and a way for each button. None: this phone does not tell.
pub fn ways(look: &str, u: &Uhid, android: u32) -> Option<(bool, Ways)> {
    let (devices, layout) = look.split_once("==layout")?;
    if !devices.contains("add device") { return None }
    let (mut names, mut here, mut codes, mut listing) = (HashSet::new(), None, HashSet::new(), false);
    for l in devices.lines().map(str::trim) {
        if l.starts_with("add device") { (here, listing) = (None, false) }
        if let Some(n) = l.strip_prefix("name:") {
            here = NAMES.iter().find(|(_, name)| n.trim().trim_matches('"').starts_with(name)).map(|n| n.0);
            names.extend(here);
        }
        if l.contains(':') { listing = l.starts_with("KEY (0001)") }
        if listing && here == Some(BUTTONS) {
            codes.extend(l.rsplit(':').next().unwrap_or_default().split_whitespace().filter_map(|c| u32::from_str_radix(c.trim_end_matches('*'), 16).ok()));
        }
    }
    let ready = [(KEYBOARD, u.has_keyboard()), (MOUSE, u.has_mouse()), (BUTTONS, u.any())].iter().all(|(id, on)| !on || names.contains(id));
    if !ready && devices.contains("could not") { return None } // some devices may not be read
    let means: BTreeMap<u32, &str> = layout.lines().filter_map(|l| {
        let mut w = l.split_whitespace();
        (w.next()? == "key").then_some(())?;
        Some((w.next()?.parse().ok()?, w.next()?))
    }).collect();
    if ready && means.is_empty() { return None }
    Some((ready, PRESS.iter().map(|(name, code, what)| (*name, match chord(name) {
        _ if codes.contains(code) && means.get(code) == Some(what) => Way::Hid,
        Some(c) if names.contains(&KEYBOARD) && (android >= 14 || *name == "paste") => Way::Keys(c),
        _ => Way::No,
    })).collect()))
}

// ---- the choice ----

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode { Auto, #[default] Sdk, Uhid }
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Want { pub mouse: Mode, pub keyboard: Mode }
impl Want {
    /// Whether the mouse and the keyboard go through UHID.
    pub fn uhid(self, denied: bool) -> (bool, bool) {
        let on = |m| m == Mode::Uhid || (m == Mode::Auto && denied);
        (on(self.mouse), on(self.keyboard))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_as_scrcpy_tests_them() {
        // app/tests/test_control_msg_serialize.c, but for vendor and product
        assert_eq!(create(42, "ABC", &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), [12, 0, 42, 0, 0, 0, 0, 3, 65, 66, 67, 0, 11, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        assert_eq!(input(42, &[1, 2, 3, 4, 5]), [13, 0, 42, 0, 5, 1, 2, 3, 4, 5]);
        assert_eq!(destroy(42), [14, 0, 42]);
    }

    /// Bits of input that a map describes, with its collections closed.
    fn bits(map: &[u8]) -> u32 {
        let (mut i, mut size, mut count, mut all, mut open) = (0, 0, 0, 0, 0);
        while i < map.len() {
            let n = [0, 1, 2, 4][(map[i] & 3) as usize];
            let v = map[i + 1..i + 1 + n].iter().rev().fold(0u32, |a, b| a << 8 | *b as u32);
            match map[i] & 0xfc { 0x74 => size = v, 0x94 => count = v, 0x80 => all += size * count, 0xa0 => open += 1, 0xc0 => open -= 1, _ => {} }
            i += 1 + n;
        }
        assert_eq!(open, 0);
        all
    }
    #[test]
    fn maps_match_the_reports() {
        assert_eq!([MOUSE_MAP, KEYBOARD_MAP, BUTTONS_MAP].map(bits), [40, 64, 8]);
        assert_eq!([MOUSE_MAP, KEYBOARD_MAP].map(<[u8]>::len), [67, 63]);
        assert_eq!(BUTTONS_MAP[13] as usize, PRESS.len());
    }

    #[test]
    fn mouse() {
        let mut m = Mouse::default();
        assert_eq!(m.report(1, [5.0, -4.0, 0.0, 0.0]), [[1, 5, 0xfc, 0, 0]]); // the example in hid_mouse.c
        assert!(m.report(1, [0.0; 4]).is_empty());
        assert_eq!(m.report(1, [300.0, -128.0, 0.0, 0.0]), [[1, 127, 0x81, 0, 0], [1, 127, 0xff, 0, 0], [1, 46, 0, 0, 0]]); // no way is lost
        assert!(m.report(1, [0.0, 0.0, 0.6, 0.0]).is_empty());
        assert_eq!(m.report(1, [f64::NAN, 0.0, 0.6, -1.0]), [[1, 0, 0, 1, 0xff]]); // the button stays down while the wheel turns
        assert_eq!(m.report(6, [0.0; 4]), [[6, 0, 0, 0, 0]]);
        assert!(m.report(0, [1e300, 0.0, 0.0, 0.0]).len() <= 16);
    }

    #[test]
    fn keyboard() {
        let mut k = Keys::default();
        assert_eq!(k.set(0xe1, true), Some([2, 0, 0, 0, 0, 0, 0, 0]));
        assert_eq!(k.set(0x04, true), Some([2, 0, 4, 0, 0, 0, 0, 0]));
        assert_eq!(k.set(0x04, true), None);
        assert_eq!((k.set(0x66, true), k.set(0xe8, true), k.set(0x00, true)), (None, None, None));
        for u in 0x05..0x09 { k.set(u, true); }
        assert_eq!(k.set(0x09, true), Some([2, 0, 4, 5, 6, 7, 8, 9]));
        assert_eq!(k.set(0x0a, true), Some([2, 0, 1, 1, 1, 1, 1, 1]));
        assert_eq!(k.set(0x0a, false), Some([2, 0, 4, 5, 6, 7, 8, 9]));
        assert_eq!(Keys::default().set(0xe3, true), Some([1, 0, 0, 0, 0, 0, 0, 0]));
        assert_eq!(Keys::default().set(0xe0, false), None);
    }

    #[test]
    fn life_of_the_devices() {
        let kinds = |m: &Messages| m.iter().map(|m| (m[0], m[2])).collect::<Vec<_>>();
        let mut u = Uhid::default();
        assert!(u.mouse(1, [1.0; 4]).is_empty() && u.key(4, true).is_empty() && u.press("home", true).is_empty() && u.release().is_empty() && u.set(false, false).is_empty());
        assert_eq!(kinds(&u.set(true, true)), [(12, 1), (12, 2), (12, 11)]);
        assert!(u.set(true, true).is_empty()); // a second UHID_CREATE would replace the device
        u.mouse(1, [0.0; 4]); u.key(0xe1, true);
        assert_eq!(u.press("back", true), [input(BUTTONS, &[2])]);
        // nothing stays pressed on a device that goes on, nor on one that goes away
        assert_eq!(u.set(false, true), [input(MOUSE, &[0; 5]), input(KEYBOARD, &[0; 8]), input(BUTTONS, &[0]), destroy(MOUSE)]);
        assert!(u.release().is_empty());
        assert!(!u.has_mouse() && u.has_keyboard() && u.any());
        assert_eq!(kinds(&u.set(false, false)), [(14, 1), (14, 11)]);
        assert_eq!(kinds(&u.set(true, false)), [(12, 2), (12, 11)]);
        assert!(u.chord((8, 0x28)).is_empty());
    }

    #[test]
    fn choice() {
        let w = |mouse, keyboard| Want { mouse, keyboard };
        assert_eq!(Want::default().uhid(true), (false, false));
        assert_eq!(w(Mode::Auto, Mode::Auto).uhid(false), (false, false));
        assert_eq!(w(Mode::Auto, Mode::Sdk).uhid(true), (true, false));
        assert_eq!(serde_json::from_str::<Want>(r#"{"mouse":"uhid"}"#).unwrap(), w(Mode::Uhid, Mode::Sdk));
    }

    #[test]
    fn buttons_that_the_phone_knows() {
        let mut u = Uhid::default();
        u.set(true, true);
        let dev = "add device 1: /dev/input/event3\n  name:     \"gpio-keys\"\n  events:\n    KEY (0001): 0244\n\
            add device 2: /dev/input/event7\n  name:     \"Krajok Keyboard\"\n  events:\n    KEY (0001): 0001  009e\n    LED (0011): 0000\n\
            add device 3: /dev/input/event8\n  name:     \"Krajok Mouse\"\n  events:\n    KEY (0001): 0110\n    REL (0002): 0000\n\
            add device 4: /dev/input/event9\n  name:     \"Krajok Buttons Consumer Control\"\n  events:\n    KEY (0001): 0072  0073* 0074\n                0087  00ac\n    MSC (0004): 0004\n  input props:\n    <none>\n";
        let kl = "\n==layout\n# key 580 \"X\"\nkey 1     ESCAPE\nkey 114   VOLUME_DOWN\nkey 115   VOLUME_UP\nkey 116   POWER\nkey 135   PASTE\nkey 158   BACK\nkey 172   HOME\nkey 580   APP_SWITCH\n";
        let (ready, w) = ways(&[dev, kl].concat(), &u, 14).unwrap();
        assert!(ready);
        assert_eq!((w["home"], w["volumeUp"], w["paste"]), (Way::Hid, Way::Hid, Way::Hid));
        assert_eq!((w["back"], w["switcher"]), (Way::Keys((8, 0x2a)), Way::Keys((8, 0x2b)))); // this kernel did not give the keys to that device
        assert_eq!(ways(&[dev, kl].concat(), &u, 13).unwrap().1["back"], Way::No);
        // a maker who gives Home another meaning
        assert_eq!(ways(&[dev, &kl.replace("172   HOME", "172   ASSIST")].concat(), &u, 13).unwrap().1["home"], Way::No);
        assert_eq!(serde_json::to_string(&w).unwrap(), r#"{"back":"shortcut","home":"hid","lock":"hid","paste":"hid","switcher":"shortcut","volumeDown":"hid","volumeUp":"hid"}"#);
        let other = "add device 1: /dev/input/event3\n  name:     \"gpio-keys\"\n";
        let (ready, w) = ways(&[other, kl].concat(), &u, 14).unwrap();
        assert!(!ready && w.values().all(|w| *w == Way::No));
        assert!(ways(&[other, "could not open /dev/input/event9, Permission denied\n", kl].concat(), &u, 14).is_none());
        assert!(ways("", &u, 14).is_none() && ways(&[dev, "\n==layout\n"].concat(), &u, 14).is_none());
        assert!(probed("krajok-uhid-ok\r\n") && !probed("sh: can't open /dev/uhid: Permission denied"));
    }
}
