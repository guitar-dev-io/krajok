//! The Bluetooth mouse and keyboard that iOS sees: report maps, reports and pointer arithmetic.
//!
//! The report maps, their split over two HID services and the finding that some phones ignore
//! absolute positions and need a measured curve come from iPhone Use by YueChen (MIT License,
//! https://github.com/YueChen-C/iPhone-use). See THIRD_PARTY.txt.

use crate::hub::{Result, err};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const KEYBOARD: u8 = 1;
pub const ABSOLUTE: u8 = 2;
pub const RELATIVE: u8 = 3;
pub const CONSUMER: u8 = 4;

/// A phone caches these once it is paired: after a change it has to forget the device and pair again.
#[allow(dead_code)] // used where there is a Bluetooth backend
pub const MAIN_MAP: &[u8] = &[
    // keyboard: modifiers, reserved, 6 keys; LEDs as output
    0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x85, KEYBOARD, 0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08,
    0x81, 0x02, 0x95, 0x01, 0x75, 0x08, 0x81, 0x01, 0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65,
    0x81, 0x00, 0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91, 0x02, 0x95, 0x01, 0x75, 0x03, 0x91, 0x01, 0xC0,
    // mouse: buttons, dx, dy, wheel
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, RELATIVE, 0x09, 0x01, 0xA1, 0x00, 0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01,
    0x95, 0x03, 0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75, 0x05, 0x81, 0x01, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, 0x15, 0x81,
    0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06, 0xC0, 0xC0,
    // one consumer usage
    0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x85, CONSUMER, 0x15, 0x00, 0x26, 0xFF, 0x03, 0x19, 0x00, 0x2A, 0xFF, 0x03, 0x75, 0x10, 0x95, 0x01,
    0x81, 0x00, 0xC0,
];
/// In a service of its own: next to the mouse, iOS takes its held button for relative input.
#[allow(dead_code)]
pub const ABSOLUTE_MAP: &[u8] = &[
    0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, ABSOLUTE, 0x09, 0x01, 0xA1, 0x00, 0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01,
    0x95, 0x03, 0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75, 0x05, 0x81, 0x01, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x16, 0x00, 0x00, 0x26,
    0xFF, 0x7F, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02, 0xC0, 0xC0,
];

#[allow(dead_code)]
pub fn length(report: u8) -> usize {
    match report { KEYBOARD => 8, ABSOLUTE => 5, RELATIVE => 4, CONSUMER => 2, _ => 0 }
}

pub fn absolute(button: bool, x: f64, y: f64) -> Vec<u8> {
    let u = |v: f64| ((v.clamp(0.0, 1.0) * 32767.0).round() as u16).to_le_bytes();
    let (x, y) = (u(x), u(y));
    vec![button as u8, x[0], x[1], y[0], y[1]]
}
pub fn relative(button: bool, dx: i32, dy: i32, wheel: i32) -> Vec<u8> {
    let b = |v: i32| v.clamp(-127, 127) as i8 as u8;
    vec![button as u8, b(dx), b(dy), b(wheel)]
}

/// The keys that are held, as the phone is told about them: always all of them at once.
#[derive(Default)]
pub struct Keys(BTreeSet<u8>);
impl Keys {
    /// None when nothing changes.
    pub fn set(&mut self, usage: u8, down: bool) -> Option<Vec<u8>> {
        (if down { self.0.insert(usage) } else { self.0.remove(&usage) }).then(|| self.report())
    }
    pub fn clear(&mut self) -> bool {
        !std::mem::take(&mut self.0).is_empty()
    }
    pub fn report(&self) -> Vec<u8> {
        let mut r = vec![0; 8];
        let mut n = 2;
        for &u in &self.0 {
            if (0xe0..=0xe7).contains(&u) {
                r[0] |= 1 << (u - 0xe0);
            } else if n < 8 {
                r[n] = u;
                n += 1;
            }
        }
        r
    }
}

/// Modifiers and key on a US keyboard.
pub fn stroke(c: char) -> Option<(u8, u8)> {
    const PLAIN: &str = "1234567890\n\x1b\x08\t -=[]\\\0;'`,./";
    const SHIFT: &str = "!@#$%^&*()\0\0\0\0\0_+{}|\0:\"~<>?";
    let at = |s: &str| s.chars().position(|x| x == c && c != '\0').map(|i| 0x1e + i as u8);
    match c {
        'a'..='z' => Some((0, c as u8 - b'a' + 4)),
        'A'..='Z' => Some((2, c as u8 - b'A' + 4)),
        _ => at(PLAIN).map(|u| (0, u)).or_else(|| at(SHIFT).map(|u| (2, u))),
    }
}

/// How far one mouse report moves the pointer, for the three sizes that are ever sent. iOS speeds
/// a mouse up by the size of its reports, so sizes in between would need measuring too.
/// Lengths are in widths of the screen.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Curve {
    pub aspect: f64, // width / height
    pub far: f64,
    pub mid: f64,
    pub near: f64,
}
pub const FAR: i32 = 32;
pub const MID: i32 = 12;
pub const NEAR: i32 = 3;

/// The test moves, from the top left corner: (size, reports to the right, reports down).
pub const TESTS: [&[(i32, u32, u32)]; 3] = [&[(FAR, 5, 8)], &[(FAR, 2, 2), (MID, 20, 20)], &[(FAR, 2, 2), (NEAR, 60, 60)]];

impl Curve {
    /// From where the pointer was seen after each of `TESTS`, as fractions of the screen.
    pub fn measure(seen: &[[f64; 2]; 3], aspect: f64) -> Result<Self> {
        let bad = || err("ตำแหน่งที่คลิกไม่ตรงกับการขยับของจุดชี้ ลองปรับเทียบใหม่ โดยคลิกตรงกลางวงกลมทุกครั้ง");
        if !(aspect.is_finite() && aspect > 0.1 && aspect < 10.0) || seen.iter().flatten().any(|v| !(0.0..=1.0).contains(v)) {
            return Err(bad());
        }
        let step = |i: usize, start: f64, n: (u32, u32)| {
            let (x, y) = ((seen[i][0] - start) / n.0 as f64, (seen[i][1] / aspect - start) / n.1 as f64);
            // the same step measured twice; a click in the wrong place shows here
            (x > 0.0 && y > 0.0 && (x - y).abs() <= 0.3 * x.max(y) + 0.0004).then_some((x + y) / 2.0).ok_or_else(bad)
        };
        let far = step(0, 0.0, (5, 8))?;
        let mid = step(1, 2.0 * far, (20, 20))?;
        let near = step(2, 2.0 * far, (60, 60))?;
        let c = Self { aspect, far, mid, near };
        if c.valid() { Ok(c) } else { Err(bad()) }
    }

    pub fn valid(&self) -> bool {
        [self.aspect, self.far, self.mid, self.near].iter().all(|v| v.is_finite()) && self.aspect > 0.1 && self.near > 0.0001
            && self.mid > self.near && self.far > self.mid && self.far < 0.5
    }

    /// The same steps on a screen that is held the other way: they stay as long, but its width is another one.
    pub fn turned(&self, aspect: f64) -> Self {
        if !(aspect.is_finite() && aspect > 0.0) || (aspect > 1.0) == (self.aspect > 1.0) { return *self }
        let k = self.aspect;
        Self { aspect: 1.0 / k, far: self.far * k, mid: self.mid * k, near: self.near * k }
    }

    /// The next report from `at` towards `to` (fractions of the screen) and where it lands.
    pub fn step(&self, at: (f64, f64), to: (f64, f64), turn: &mut bool) -> Option<(i32, i32, (f64, f64))> {
        let left = (to.0.clamp(0.0, 1.0) - at.0, (to.1.clamp(0.0, 1.0) - at.1) / self.aspect);
        let pick = |d: f64| {
            [(FAR, self.far), (MID, self.mid), (NEAR, self.near)].into_iter().find(|(_, s)| d.abs() >= s * if *s == self.near { 0.5 } else { 1.0 })
                .map(|(n, s)| if d < 0.0 { (-n, -s) } else { (n, s) })
        };
        // one axis per report, in turns: a diagonal would be another size
        *turn = !*turn;
        let (x, y) = (pick(left.0), pick(left.1));
        match (x, y) {
            (Some((n, s)), None) => Some((n, 0, ((at.0 + s).clamp(0.0, 1.0), at.1))),
            (Some((n, s)), Some(_)) if *turn => Some((n, 0, ((at.0 + s).clamp(0.0, 1.0), at.1))),
            (_, Some((n, s))) => Some((0, n, (at.0, (at.1 + s * self.aspect).clamp(0.0, 1.0)))),
            (None, None) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_are_balanced_and_match_the_reports() {
        for (map, ids) in [(MAIN_MAP, vec![KEYBOARD, RELATIVE, CONSUMER]), (ABSOLUTE_MAP, vec![ABSOLUTE])] {
            let (mut i, mut open, mut id, mut size, mut count) = (0, 0, 0u8, 0usize, 0usize);
            let mut bits = std::collections::BTreeMap::new();
            while i < map.len() {
                let (tag, n) = (map[i] & 0xfc, [0, 1, 2, 4][(map[i] & 3) as usize]);
                let v = map[i + 1..i + 1 + n].iter().rev().fold(0usize, |a, b| a << 8 | *b as usize);
                match tag {
                    0xa0 => open += 1, 0xc0 => open -= 1, 0x84 => id = v as u8, 0x74 => size = v, 0x94 => count = v,
                    0x80 => *bits.entry(id).or_insert(0) += size * count,
                    _ => {}
                }
                i += 1 + n;
            }
            assert_eq!((i, open), (map.len(), 0));
            assert_eq!(bits.keys().copied().collect::<Vec<_>>(), ids);
            for (id, b) in bits { assert_eq!(b, length(id) * 8, "report {id}"); }
        }
    }

    #[test]
    fn reports() {
        assert_eq!(absolute(true, 1.0, 0.5), [1, 0xff, 0x7f, 0x00, 0x40]);
        assert_eq!(absolute(false, -3.0, 0.0), [0; 5]);
        assert_eq!(relative(false, -3, 200, 1), [0, 0xfd, 127, 1]);
        let mut k = Keys::default();
        assert_eq!(k.set(0xe3, true).unwrap(), [8, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(k.set(4, true).unwrap(), [8, 0, 4, 0, 0, 0, 0, 0]);
        assert!(k.set(4, true).is_none() && k.clear() && !k.clear());
    }

    #[test]
    fn us_layout() {
        for (c, k) in [('a', (0, 4)), ('Z', (2, 0x1d)), ('0', (0, 0x27)), ('\n', (0, 0x28)), (' ', (0, 0x2c)), ('-', (0, 0x2d)), ('\\', (0, 0x31)),
            (';', (0, 0x33)), ('/', (0, 0x38)), ('!', (2, 0x1e)), (')', (2, 0x27)), ('_', (2, 0x2d)), ('|', (2, 0x31)), (':', (2, 0x33)), ('?', (2, 0x38)), ('~', (2, 0x35))] {
            assert_eq!(stroke(c), Some(k), "{c:?}");
        }
        assert!(stroke('ก').is_none() && stroke('\0').is_none());
    }

    /// Curves that iPhone Use measured on an iPhone 7 and an iPhone SE 2, both 750x1334.
    #[test]
    fn measured_curve_lands_on_target() {
        for (far, mid, near) in [(110.0, 18.67, 2.67), (78.0, 19.68, 1.67)] {
            let (w, h) = (750.0, 1334.0);
            let d = |n: i32| match n.abs() { FAR => far, MID => mid, NEAR => near, _ => panic!() };
            // where the pointer really ends up, clicked with an error of up to 3 px
            let seen = |i: usize| {
                let mut p = [0.0, 0.0];
                for &(n, r, dn) in TESTS[i] { p[0] += d(n) * r as f64; p[1] += d(n) * dn as f64; }
                assert!(p[0] < w && p[1] < h, "a test runs off the screen");
                [(p[0] + 3.0) / w, (p[1] - 3.0) / h]
            };
            let c = Curve::measure(&[seen(0), seen(1), seen(2)], w / h).unwrap();
            let (mut at, mut real, mut turn) = ((0.0, 0.0), (0.0f64, 0.0f64), false);
            for to in [(0.5, 0.5), (0.9, 0.1), (0.08, 0.95), (0.5, 0.02), (1.0, 1.0)] {
                let mut n = 0;
                while let Some((dx, dy, p)) = c.step(at, to, &mut turn) {
                    let m = |v: i32| if v == 0 { 0.0 } else { d(v) * v.signum() as f64 };
                    real = ((real.0 + m(dx)).clamp(0.0, w), (real.1 + m(dy)).clamp(0.0, h));
                    at = p; n += 1;
                    assert!(n < 60, "{to:?} takes too long");
                }
                assert!((real.0 - to.0 * w).hypot(real.1 - to.1 * h) < 22.0, "{to:?} landed at {real:?} of {w}x{h}");
            }
        }
    }

    #[test]
    fn a_turned_screen_keeps_the_steps() {
        let c = Curve { aspect: 0.5, far: 0.1, mid: 0.02, near: 0.004 };
        assert_eq!((c.turned(0.6), c.turned(0.0), c.turned(f64::NAN)), (c, c, c));
        let t = c.turned(1.8); // 100x200 becomes 200x100: a step of 10 px is 0.05 of the new width
        assert_eq!((t.aspect, t.far, t.mid), (2.0, 0.05, 0.01));
        assert_eq!(t.turned(0.5), c);
    }

    #[test]
    fn wrong_clicks_are_refused() {
        assert!(Curve::measure(&[[0.7, 0.2], [0.5, 0.3], [0.4, 0.2]], 0.56).is_err());
        assert!(Curve::measure(&[[0.0, 0.0]; 3], 0.56).is_err());
        assert!(Curve::measure(&[[f64::NAN, 0.0]; 3], 0.56).is_err());
    }
}
