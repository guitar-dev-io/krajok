//! A mouse and a keyboard that Android's own kernel makes (UHID), so that input needs no permission to
//! inject events. scrcpy's server opens the devices; the reports come from here.
//!
//! The messages, ids and the maps of the mouse and the keyboard are those of scrcpy 5.1, the version of the
//! server that Krajok carries: app/src/control_msg.c, app/src/hid/hid_mouse.c and hid_keyboard.c.
//! The third device, for Back, Home and the like, is Krajok's own, and so is the touch screen that can stand in
//! for the mouse. That one is experimental: it is used only on a phone that says it took it for a touch screen.

use crate::session::Contact;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};

const KEYBOARD: u16 = 1;
const MOUSE: u16 = 2;
const BUTTONS: u16 = 11; // scrcpy's gamepads have 3 to 10
const TOUCH: u16 = 12;
const NAMES: [(u16, &str); 4] = [(KEYBOARD, "Krajok Keyboard"), (MOUSE, "Krajok Mouse"), (TOUCH, "Krajok Touch"), (BUTTONS, "Krajok Buttons")];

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
const FINGERS: usize = 5;
/// The largest coordinate. The whole panel lies between 0 and this, as it is when the phone is not turned.
const FAR_EDGE: f64 = 32767.0;
/// One finger: tip and padding, id, x, y.
const FINGER: &[u8] = &[
    0x05, 0x0D, 0x09, 0x22, 0xA1, 0x02, 0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02, 0x95, 0x07, 0x81, 0x03,
    0x09, 0x51, 0x25, 0x04, 0x75, 0x08, 0x95, 0x01, 0x81, 0x02,
    0x05, 0x01, 0x26, 0xFF, 0x7F, 0x75, 0x10, 0x09, 0x30, 0x81, 0x02, 0x09, 0x31, 0x81, 0x02,
    0xC0,
];
/// Digitizer, touch screen: the fingers, and how many of them a report tells about. The contact id gives it to the
/// kernel's hid-multitouch.c, which marks a touch screen as INPUT_PROP_DIRECT. There is no feature report: the kernel
/// would ask for it, and scrcpy's server does not answer.
fn touch_map() -> Vec<u8> {
    let mut m = vec![0x05, 0x0D, 0x09, 0x04, 0xA1, 0x01];
    for _ in 0..FINGERS { m.extend_from_slice(FINGER) }
    m.extend_from_slice(&[0x05, 0x0D, 0x09, 0x54, 0x15, 0x00, 0x25, FINGERS as u8, 0x75, 0x08, 0x95, 0x01, 0x81, 0x02, 0xC0]);
    m
}
/// (button, Linux key that the usage becomes in drivers/hid/hid-input.c, what Android's Generic.kl has to make of it)
const PRESS: [(&str, u32, &str); 7] = [
    ("home", 172, "HOME"), ("back", 158, "BACK"), ("switcher", 580, "APP_SWITCH"), ("volumeUp", 115, "VOLUME_UP"),
    ("volumeDown", 114, "VOLUME_DOWN"), ("lock", 116, "POWER"), ("paste", 135, "PASTE"),
];

fn create(id: u16, name: &str, map: &[u8]) -> Vec<u8> {
    let mut b = vec![12];
    // No vendor and no product, as scrcpy. Android 14 and later make one device of all that have the same (isSubDevice in
    // InputReader.cpp), and the touch screen has to be one of its own.
    for v in [id, 0, if id == TOUCH { TOUCH } else { 0 }] { b.extend_from_slice(&v.to_be_bytes()) }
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

/// The fingers on the touch screen. A report has all that are down, and one that is lifted once more.
#[derive(Default)]
struct Touch {
    down: BTreeMap<u8, (u16, u16)>,
    refused: HashSet<u8>, // put down while its place was not certain: ignored until it is lifted
}
impl Touch {
    /// None as `view`: where things are on the panel is not known now. Fingers that are down stay where they are.
    fn report(&mut self, all: &[Contact], view: Option<&View>) -> Option<Vec<u8>> {
        let mut up = Vec::new();
        let mut news = false;
        for c in all.iter().filter(|c| (c.id as usize) < FINGERS) {
            if !c.down {
                self.refused.remove(&c.id);
                if let Some(p) = self.down.remove(&c.id) { up.push((c.id, view.map_or(p, |v| v.panel(c.x, c.y)))) }
            } else if self.refused.contains(&c.id) {
            } else if let Some(v) = view {
                news |= self.down.insert(c.id, v.panel(c.x, c.y)) != Some(v.panel(c.x, c.y));
            } else if !self.down.contains_key(&c.id) {
                self.refused.insert(c.id);
            }
        }
        if !news && up.is_empty() { return None }
        let mut b = Vec::new();
        for (tip, id, (x, y)) in self.down.iter().map(|(id, p)| (1, *id, *p)).chain(up.into_iter().map(|(id, p)| (0, id, p))).take(FINGERS) {
            b.extend_from_slice(&[tip, id]);
            b.extend_from_slice(&x.to_le_bytes());
            b.extend_from_slice(&y.to_le_bytes());
        }
        let n = b.len() / 6;
        b.resize(FINGERS * 6, 0);
        b.push(n as u8);
        Some(b)
    }
    fn lift(&mut self) -> Option<Vec<u8>> {
        self.refused.clear();
        let all: Vec<_> = self.down.keys().map(|id| Contact { id: *id, x: 0.0, y: 0.0, down: false }).collect();
        self.report(&all, None)
    }
}

/// How the picture lies on the panel, as Android's input reader has it. A touch screen speaks of the panel as it is when
/// the phone is not turned, whatever way it is held.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct View {
    /// quarters: Surface.ROTATION_0 to ROTATION_270
    turn: u8,
    /// what the picture covers of the panel, turned as the picture is: left, top, width, height in 0..1
    part: [f64; 4],
    pub wide: bool,
}
impl View {
    /// A picture that covers the whole panel, as Kajok Companion sends it: `turn` in quarters, as the phone is held.
    pub fn whole(turn: u8, wide: bool) -> Self {
        Self { turn: turn & 3, part: [0.0, 0.0, 1.0, 1.0], wide }
    }

    /// From the line of `dumpsys input` about the phone's own screen (DisplayViewport.h). A phone that folds has two.
    fn of(dump: &str) -> Option<Self> {
        let all: Vec<&str> = dump.lines().filter(|l| l.contains("Viewport INTERNAL:")).collect();
        let l = all.iter().find(|l| l.contains("isActive=[1]")).or(all.first())?;
        let after = |k: &str| l.split_once(k).map(|(_, r)| r);
        let list = |k: &str| -> Option<Vec<f64>> { after(k)?.split_once(']')?.0.split(',').map(|n| n.trim().parse().ok()).collect() };
        let turn = after("orientation=")?.split(|c: char| !c.is_ascii_digit()).next()?.parse::<u8>().ok().filter(|t| *t < 4)?;
        let (Some(&[l, t, r, b]), Some(&[left, top, right, bottom]), Some(&[w, h])) =
            (list("logicalFrame=[")?.first_chunk::<4>(), list("physicalFrame=[")?.first_chunk::<4>(), list("deviceSize=[")?.first_chunk::<2>()) else { return None };
        if w < 1.0 || h < 1.0 || right <= left || bottom <= top || r <= l || b <= t { return None }
        Some(Self { turn, part: [left / w, top / h, (right - left) / w, (bottom - top) / h], wide: r - l > b - t })
    }

    /// From a place on the picture to the same place on the panel (TouchInputMapper.cpp, computeInputTransforms, backwards).
    fn panel(&self, x: f64, y: f64) -> (u16, u16) {
        let [l, t, w, h] = self.part;
        let (x, y) = (l + x.clamp(0.0, 1.0) * w, t + y.clamp(0.0, 1.0) * h);
        let (x, y) = match self.turn { 0 => (x, y), 1 => (1.0 - y, x), 2 => (1.0 - x, 1.0 - y), _ => (y, 1.0 - x) };
        let u = |v: f64| (v.clamp(0.0, 1.0) * FAR_EDGE).round() as u16;
        (u(x), u(y))
    }
}

/// Prints what `taken` and `View` read.
pub const DUMP: &str = "dumpsys input";
/// The same for `View` alone: the whole is long.
pub const TURN: &str = "dumpsys input | grep 'Viewport INTERNAL:'";
pub fn view(dump: &str) -> Option<View> { View::of(dump) }
/// The phone's own display is off, and with it every touch screen that lies on it.
pub fn resting(dump: &str) -> bool { dump.contains("Viewport INTERNAL:") && dump.contains("isActive=[0]") && !dump.contains("isActive=[1]") }
/// Whether Android takes Krajok's touch screen for one that lies on its display, and not for a touch pad or for nothing.
pub fn taken(dump: &str) -> bool {
    fn numbered(l: &str) -> Option<(i32, &str)> { let (n, name) = l.split_once(':')?; Some((n.trim().parse().ok()?, name.trim())) }
    // Android 14 and later may join several devices under the name of one: the hub's list says which number is the touch screen
    let (mut ids, mut here) = (HashSet::new(), false);
    dump.lines().map(str::trim).any(|l| {
        if let Some((n, name)) = numbered(l) && name.starts_with("Krajok Touch") { ids.insert(n); }
        if let Some((_, name)) = l.strip_prefix("Device ").and_then(numbered) { here = name.starts_with("Krajok Touch"); }
        if let Some(of) = l.strip_prefix("EventHub Devices:") { here |= of.split_whitespace().filter_map(|n| n.parse().ok()).any(|n: i32| ids.contains(&n)); }
        here && l.to_ascii_lowercase().contains("touch input mapper (mode - direct)")
    })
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

/// One report of the mouse as `bt::hid` writes it: a button, right, down, wheel. This one has a wheel to the side too.
pub fn moved(r: &[u8]) -> Vec<u8> { input(MOUSE, &[r, &[0]].concat()) }

/// The devices that are open now. Everything returns the messages for the server.
#[derive(Default)]
pub struct Uhid {
    mouse: Option<Mouse>,
    touch: Option<Touch>, // instead of the mouse
    keys: Option<Keys>,
    pressed: Option<u8>, // the third device is there while any other is
}
type Messages = Vec<Vec<u8>>;
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind { Mouse, Touch }

impl Uhid {
    pub fn has_mouse(&self) -> bool { self.mouse.is_some() }
    pub fn has_touch(&self) -> bool { self.touch.is_some() }
    pub fn kind(&self) -> Option<Kind> { if self.has_mouse() { Some(Kind::Mouse) } else { self.has_touch().then_some(Kind::Touch) } }
    pub fn has_keyboard(&self) -> bool { self.keys.is_some() }
    pub fn any(&self) -> bool { self.pressed.is_some() }

    /// Opens and closes devices until just these are there.
    pub fn set(&mut self, pointer: Option<Kind>, keyboard: bool) -> Messages {
        let (mouse, touch, any, map) = (pointer == Some(Kind::Mouse), pointer == Some(Kind::Touch), pointer.is_some() || keyboard, touch_map());
        let now = [(KEYBOARD, self.has_keyboard(), keyboard, KEYBOARD_MAP), (MOUSE, self.has_mouse(), mouse, MOUSE_MAP), (TOUCH, self.has_touch(), touch, &map[..]), (BUTTONS, self.any(), any, BUTTONS_MAP)];
        let mut out = if now.iter().any(|(_, was, is, _)| *was && !is) { self.release() } else { vec![] };
        for ((id, was, is, map), (_, name)) in now.into_iter().zip(NAMES) {
            if !was && is { out.push(create(id, name, map)) }
            if was && !is { out.push(destroy(id)) }
        }
        if self.has_mouse() != mouse { self.mouse = mouse.then(Mouse::default) }
        if self.has_keyboard() != keyboard { self.keys = keyboard.then(Keys::default) }
        if self.has_touch() != touch { self.touch = touch.then(Touch::default) }
        if self.any() != any { self.pressed = any.then_some(0) }
        out
    }

    /// Lifts all that is held.
    pub fn release(&mut self) -> Messages {
        let mut out = Vec::new();
        if let Some(m) = &mut self.mouse {
            m.rest = [0.0; 4];
            out.extend(m.report(0, [0.0; 4]).iter().map(|r| input(MOUSE, r)));
        }
        if let Some(r) = self.touch.as_mut().and_then(Touch::lift) { out.push(input(TOUCH, &r)) }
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
    pub fn touch(&mut self, all: &[Contact], view: Option<&View>) -> Messages {
        self.touch.as_mut().and_then(|t| t.report(all, view)).iter().map(|r| input(TOUCH, r)).collect()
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
pub(crate) fn chord(name: &str) -> Option<Chord> {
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
    let ready = [(KEYBOARD, u.has_keyboard()), (MOUSE, u.has_mouse()), (TOUCH, u.has_touch()), (BUTTONS, u.any())].iter().all(|(id, on)| !on || names.contains(id));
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
pub struct Want { pub mouse: Mode, pub keyboard: Mode, pub pointer: Pointer }
/// What a UHID mouse does. Relative: it takes the computer's mouse, as it always did. Direct: a click goes to its place.
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pointer { Direct, #[default] Relative }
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
        assert_eq!(create(TOUCH, "", &[])[..7], [12, 0, 12, 0, 0, 0, 12]); // never joined with the others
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
        assert_eq!(bits(&touch_map()), (FINGERS as u32 * 6 + 1) * 8);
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
        assert!(u.mouse(1, [1.0; 4]).is_empty() && u.key(4, true).is_empty() && u.press("home", true).is_empty() && u.release().is_empty() && u.set(None, false).is_empty());
        assert_eq!(kinds(&u.set(Some(Kind::Mouse), true)), [(12, 1), (12, 2), (12, 11)]);
        assert!(u.set(Some(Kind::Mouse), true).is_empty()); // a second UHID_CREATE would replace the device
        u.mouse(1, [0.0; 4]); u.key(0xe1, true);
        assert_eq!(u.press("back", true), [input(BUTTONS, &[2])]);
        // nothing stays pressed on a device that goes on, nor on one that goes away
        assert_eq!(u.set(None, true), [input(MOUSE, &[0; 5]), input(KEYBOARD, &[0; 8]), input(BUTTONS, &[0]), destroy(MOUSE)]);
        assert!(u.release().is_empty());
        assert!(!u.has_mouse() && u.has_keyboard() && u.any());
        assert_eq!(kinds(&u.set(None, false)), [(14, 1), (14, 11)]);
        assert_eq!(kinds(&u.set(Some(Kind::Mouse), false)), [(12, 2), (12, 11)]);
        assert!(u.chord((8, 0x28)).is_empty());
    }

    fn viewport(turn: u8, frames: &str) -> Option<View> {
        view(&format!("  Viewport INTERNAL: displayId=0, uniqueId=local:4630946, port=130, orientation={turn}, {frames}, isActive=[1]\n"))
    }
    const UPRIGHT: &str = "logicalFrame=[0, 0, 1080, 2400], physicalFrame=[0, 0, 1080, 2400], deviceSize=[1080, 2400]";
    const WIDE: &str = "logicalFrame=[0, 0, 2400, 1080], physicalFrame=[0, 0, 2400, 1080], deviceSize=[2400, 1080]";

    #[test]
    fn picture_to_panel() {
        let f = |v: View, x, y| { let (x, y) = v.panel(x, y); ((x as f64 / FAR_EDGE * 100.0).round(), (y as f64 / FAR_EDGE * 100.0).round()) };
        let v = viewport(0, UPRIGHT).unwrap();
        assert!(!v.wide);
        assert_eq!([(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0), (0.5, 0.5), (0.25, 0.1)].map(|(x, y)| f(v, x, y)), [(0.0, 0.0), (100.0, 0.0), (0.0, 100.0), (100.0, 100.0), (50.0, 50.0), (25.0, 10.0)]);
        // turned to the left: the top left of the picture is the top right of the panel
        let v = viewport(1, WIDE).unwrap();
        assert!(v.wide);
        assert_eq!([(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (0.25, 0.1)].map(|(x, y)| f(v, x, y)), [(100.0, 0.0), (100.0, 100.0), (0.0, 0.0), (90.0, 25.0)]);
        assert_eq!(f(viewport(2, UPRIGHT).unwrap(), 0.25, 0.1), (75.0, 90.0));
        assert_eq!(f(viewport(3, WIDE).unwrap(), 0.25, 0.1), (10.0, 75.0));
        // a resolution of another shape is shown between bars on the panel
        let v = viewport(0, "logicalFrame=[0, 0, 1080, 1920], physicalFrame=[0, 240, 1080, 2160], deviceSize=[1080, 2400]").unwrap();
        assert_eq!([(0.0, 0.0), (1.0, 1.0)].map(|(x, y)| f(v, x, y)), [(0.0, 10.0), (100.0, 90.0)]);
        assert!(viewport(7, UPRIGHT).is_none() && viewport(0, "logicalFrame=[0, 0, 0, 0], physicalFrame=[0, 0, 0, 0], deviceSize=[0, 0]").is_none() && view("").is_none());
        // the one that is in use, on a phone that folds
        let two = "Viewport INTERNAL: displayId=0, orientation=1, X, isActive=[0]\nViewport INTERNAL: displayId=3, orientation=0, X, isActive=[1]".replace('X', UPRIGHT);
        assert_eq!(view(&two).unwrap().turn, 0);
    }

    #[test]
    fn fingers_on_the_touch_screen() {
        let c = |id, x, y, down| Contact { id, x, y, down };
        let (v, mut t) = (viewport(0, UPRIGHT).unwrap(), Touch::default());
        let r = t.report(&[c(0, 0.0, 1.0, true)], Some(&v)).unwrap();
        assert_eq!((r.len(), &r[..6], r[30]), (31, &[1, 0, 0, 0, 0xff, 0x7f][..], 1));
        assert!(t.report(&[c(0, 0.0, 1.0, true)], Some(&v)).is_none());
        let r = t.report(&[c(1, 1.0, 0.0, true)], Some(&v)).unwrap();
        assert_eq!((&r[..12], r[30]), (&[1, 0, 0, 0, 0xff, 0x7f, 1, 1, 0xff, 0x7f, 0, 0][..], 2));
        // the lifted one is told once, with those that stay
        let r = t.report(&[c(0, 0.0, 1.0, false)], Some(&v)).unwrap();
        assert_eq!((&r[..12], r[30]), (&[1, 1, 0xff, 0x7f, 0, 0, 0, 0, 0, 0, 0xff, 0x7f][..], 2));
        let r = t.lift().unwrap();
        assert_eq!((&r[..6], r[30]), (&[0, 1, 0xff, 0x7f, 0, 0][..], 1)); // where it was
        assert!(t.lift().is_none() && t.report(&[c(0, 0.0, 0.0, false), c(9, 0.0, 0.0, true)], Some(&v)).is_none());
        // a press while the place is unknown is no press, also not when the place is known again
        assert!(t.report(&[c(0, 0.5, 0.5, true)], None).is_none() && t.report(&[c(0, 0.5, 0.6, true)], Some(&v)).is_none() && t.report(&[c(0, 0.5, 0.6, false)], Some(&v)).is_none());
        assert!(t.report(&[c(0, 0.5, 0.5, true)], Some(&v)).is_some());
    }

    #[test]
    fn touch_screen_instead_of_the_mouse() {
        let kinds = |m: &Messages| m.iter().map(|m| (m[0], m[2])).collect::<Vec<_>>();
        let mut u = Uhid::default();
        assert_eq!(kinds(&u.set(Some(Kind::Touch), true)), [(12, 1), (12, 12), (12, 11)]);
        assert!(u.mouse(1, [1.0; 4]).is_empty() && !u.has_mouse());
        u.touch(&[Contact { id: 0, x: 0.5, y: 0.5, down: true }], viewport(0, UPRIGHT).as_ref());
        assert_eq!(kinds(&u.set(Some(Kind::Mouse), true)), [(13, 12), (12, 2), (14, 12)]); // lifted before it goes
    }

    #[test]
    fn what_android_made_of_it() {
        let d = |name: &str, mode: &str| format!("Input Reader State:\n  Device 3: fts\n    Touch Input Mapper (mode - DIRECT):\n  Device 12: {name}\n    Sources: KEYBOARD | TOUCHSCREEN\n    Touch Input Mapper (mode - {mode}):\n  Device 13: other\n    Touch Input Mapper (mode - DIRECT):\n");
        assert!(taken(&d("Krajok Touch", "DIRECT")) && taken(&d("Krajok Touch", "direct")));
        // Android 14 and later, from a Xiaomi: one device for all of Krajok's, under the name of the first
        let joined = |hub: &str, mode: &str| format!("Event Hub State:\n  Devices:\n    20: {hub}\n      Classes: TOUCH\n    18: Krajok Keyboard\n    17: Krajok Buttons\n    3: fts\n\nInput Reader State (Nums of device: 9):\n  Device 12: Krajok Buttons\n  EventHub Devices: [ 17 18 20 ] \n    Generation: 60\n    Touch Input Mapper (mode - {mode}):\n  Device 3: fts\n  EventHub Devices: [ 3 ] \n    Touch Input Mapper (mode - DIRECT):\n");
        assert!(taken(&joined("Krajok Touch", "DIRECT")) && !taken(&joined("Krajok Touch", "DISABLED")) && !taken(&joined("Krajok Mouse", "DISABLED")));
        assert!(!taken(&d("Krajok Touch", "POINTER")) && !taken(&d("Krajok Touch", "DISABLED")) && !taken(&d("Krajok Mouse", "DIRECT")) && !taken(""));
        assert!(resting("Viewport INTERNAL: displayId=0, isActive=[0]") && !resting("Viewport INTERNAL: displayId=0, isActive=[1]") && !resting(""));
    }

    #[test]
    fn choice() {
        let w = |mouse, keyboard| Want { mouse, keyboard, ..Want::default() };
        assert_eq!(Want::default().uhid(true), (false, false));
        assert_eq!(w(Mode::Auto, Mode::Auto).uhid(false), (false, false));
        assert_eq!(w(Mode::Auto, Mode::Sdk).uhid(true), (true, false));
        assert_eq!(serde_json::from_str::<Want>(r#"{"mouse":"uhid"}"#).unwrap(), w(Mode::Uhid, Mode::Sdk)); // a window that knows no pointer modes gets the mouse it had
        assert_eq!(serde_json::from_str::<Want>(r#"{"pointer":"direct"}"#).unwrap().pointer, Pointer::Direct);
    }

    #[test]
    fn buttons_that_the_phone_knows() {
        let mut u = Uhid::default();
        u.set(Some(Kind::Mouse), true);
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
