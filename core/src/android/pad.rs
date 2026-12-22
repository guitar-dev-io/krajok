//! A game controller for the phone's own HID driver. The descriptor and the report are scrcpy's
//! (app/src/hid/hid_gamepad.c, Apache-2.0), so that phones see the controller that its users know.

const MAP: [u8; 80] = [
    0x05, 0x01, 0x09, 0x05, 0xa1, 0x01, 0xa1, 0x00, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x33, 0x09, 0x34, 0x15, 0x00,
    0x27, 0xff, 0xff, 0x00, 0x00, 0x75, 0x10, 0x95, 0x04, 0x81, 0x02, 0x05, 0x01, 0x09, 0x32, 0x09, 0x35, 0x15, 0x00, 0x26,
    0xff, 0x7f, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02, 0x05, 0x09, 0x19, 0x01, 0x29, 0x10, 0x15, 0x00, 0x25, 0x01, 0x95, 0x10,
    0x75, 0x01, 0x81, 0x02, 0x05, 0x01, 0x09, 0x39, 0x15, 0x01, 0x25, 0x08, 0x75, 0x04, 0x95, 0x01, 0x81, 0x42, 0xc0, 0xc0,
];

pub fn create(id: [u8; 2]) -> Vec<u8> {
    let name = b"Microsoft X-Box 360 Pad";
    [&[12], &id[..], &[0x04, 0x5e, 0x02, 0x8e, name.len() as u8], name, &(MAP.len() as u16).to_be_bytes(), &MAP].concat()
}

/// `buttons` has a bit for each button in the order of the web's standard gamepad; `axes` are the two sticks (-1..1) and the triggers (0..1).
pub fn input(id: [u8; 2], buttons: u32, axes: &[f64]) -> Vec<u8> {
    let ax = |i: usize| axes.get(i).copied().filter(|v| v.is_finite()).unwrap_or(0.0);
    let mut b = [&[13], &id[..], &[0, 15]].concat();
    for i in 0..4 { b.extend_from_slice(&(((ax(i).clamp(-1.0, 1.0) * 32767.0).round() as i32 + 0x8000) as u16).to_le_bytes()) }
    for i in 4..6 { b.extend_from_slice(&((ax(i).clamp(0.0, 1.0) * 32767.0).round() as u16).to_le_bytes()) }
    // A B X Y, L1 R1, (L2 R2 are axes), back start, sticks, (the four of the cross), guide
    const BITS: [u16; 17] = [0x0001, 0x0002, 0x0008, 0x0010, 0x0040, 0x0080, 0, 0, 0x0400, 0x0800, 0x2000, 0x4000, 0, 0, 0, 0, 0x1000];
    let has = |i: usize| buttons >> i & 1 != 0;
    b.extend_from_slice(&BITS.iter().enumerate().fold(0u16, |m, (i, v)| if has(i) { m | v } else { m }).to_le_bytes());
    b.push(match (has(12), has(13), has(14), has(15)) { // up, down, left, right: clockwise from the top
        (true, _, true, _) => 8, (true, _, _, true) => 2, (true, ..) => 1,
        (_, true, true, _) => 6, (_, true, _, true) => 4, (_, true, ..) => 5,
        (_, _, true, _) => 7, (_, _, _, true) => 3, _ => 0,
    });
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports() {
        assert_eq!(input([0, 3], 0, &[]), [13, 0, 3, 0, 15, 0, 128, 0, 128, 0, 128, 0, 128, 0, 0, 0, 0, 0, 0, 0]);
        let b = input([0, 3], 1 | 1 << 16 | 1 << 12 | 1 << 15, &[-1.0, 1.0, 0.0, f64::NAN, 1.0, 0.0]);
        assert_eq!(b[5..], [1, 0, 255, 255, 0, 128, 0, 128, 255, 127, 0, 0, 0x01, 0x10, 2]);
    }

    #[test]
    fn descriptor_matches_the_report() {
        assert_eq!((MAP[0], MAP[MAP.len() - 1]), (0x05, 0xc0));
        // 4 sticks and 2 triggers of 16 bits, 16 buttons, and the cross: 15 bytes with its padding
        let c = create([0, 3]);
        assert_eq!(c[..8], [12, 0, 3, 4, 0x5e, 2, 0x8e, 23]);
        assert_eq!(c.len(), 8 + 23 + 2 + MAP.len());
    }
}
