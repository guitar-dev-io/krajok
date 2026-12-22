//! The HID devices of Android Open Accessory 2.0, fed by the same reports as UHID (`uhid.rs`, `android/pad.rs`).
//! Those write scrcpy's messages; here each becomes the control requests that do the same over the cable.
//! <https://source.android.com/docs/core/interaction/accessories/aoa2#hid-support>

pub const REGISTER: u8 = 54;
pub const UNREGISTER: u8 = 55;
pub const SET_REPORT_DESC: u8 = 56;
pub const SEND_EVENT: u8 = 57;

/// A vendor request to the device, host to device.
#[derive(Debug, Clone, PartialEq)]
pub struct Control {
    pub request: u8,
    pub value: u16,
    pub index: u16,
    pub data: Vec<u8>,
}

pub fn unregister(id: u16) -> Control {
    Control { request: UNREGISTER, value: id, index: 0, data: vec![] }
}

/// The ids that Kajok uses: the four of `uhid.rs` and the game controllers of `android/pad.rs`.
pub const IDS: std::ops::RangeInclusive<u16> = 1..=12;

/// From a UHID_CREATE, UHID_INPUT or UHID_DESTROY message of scrcpy. Anything else gives nothing.
pub fn translate(m: &[u8]) -> Vec<Control> {
    let u16_at = |i: usize| m.get(i..i + 2).map(|b| u16::from_be_bytes([b[0], b[1]]));
    let Some(id) = u16_at(1) else { return vec![] };
    match m[0] {
        // create: id, vendor, product, name, report map
        12 => {
            let Some(name) = m.get(7).map(|n| *n as usize) else { return vec![] };
            let Some(map) = u16_at(8 + name).and_then(|n| m.get(10 + name..10 + name + n as usize)) else { return vec![] };
            vec![
                Control { request: REGISTER, value: id, index: map.len() as u16, data: vec![] },
                Control { request: SET_REPORT_DESC, value: id, index: 0, data: map.to_vec() },
            ]
        }
        13 => u16_at(3).and_then(|n| m.get(5..5 + n as usize)).map(|d| Control { request: SEND_EVENT, value: id, index: 0, data: d.to_vec() }).into_iter().collect(),
        14 => vec![unregister(id)],
        _ => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::uhid::{Kind, Uhid};

    #[test]
    fn what_uhid_writes_becomes_aoa() {
        let mut u = Uhid::default();
        let all: Vec<Control> = u.set(Some(Kind::Mouse), true).iter().flat_map(|m| translate(m)).collect();
        // keyboard, mouse and the buttons: register, then the map
        assert_eq!(all.iter().map(|c| (c.request, c.value)).collect::<Vec<_>>(), [(54, 1), (56, 1), (54, 2), (56, 2), (54, 11), (56, 11)]);
        assert!(all.chunks(2).all(|c| c[0].index as usize == c[1].data.len() && c[1].data.ends_with(&[0xc0])));
        let down = u.key(0x04, true).iter().flat_map(|m| translate(m)).collect::<Vec<_>>();
        assert_eq!(down, [Control { request: 57, value: 1, index: 0, data: vec![0, 0, 4, 0, 0, 0, 0, 0] }]);
        let gone: Vec<Control> = u.set(None, false).iter().flat_map(|m| translate(m)).collect();
        // what was held is let go before the devices are taken away
        assert_eq!(gone[0].data, [0; 8]);
        assert_eq!(gone[1..].iter().map(|c| (c.request, c.value)).collect::<Vec<_>>(), [(55, 1), (55, 2), (55, 11)]);
    }

    #[test]
    fn broken_messages_give_nothing() {
        for m in [&[][..], &[13, 0], &[13, 0, 1, 0, 9, 1], &[12, 0, 1, 0, 0, 0, 0, 200], &[99, 0, 1]] {
            assert!(translate(m).is_empty(), "{m:?}");
        }
    }
}
