//! A recording without decoding: H.264 and Opus as the phone sent them, in an MP4 made of fragments. What was written stays
//! good when the program ends in the middle.

use std::io::{Result, Write};

const MOVIE: u32 = 1_000_000; // µs, as scrcpy counts
const SOUND: u32 = 48_000;

fn bx(name: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
    let n = 8 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut b = Vec::with_capacity(n);
    b.extend_from_slice(&(n as u32).to_be_bytes());
    b.extend_from_slice(name);
    for p in parts { b.extend_from_slice(p) }
    b
}
fn words(w: &[u32]) -> Vec<u8> { w.iter().flat_map(|w| w.to_be_bytes()).collect() }

/// The parts of an Annex B picture.
pub fn nals(b: &[u8]) -> Vec<&[u8]> {
    let (mut out, mut from, mut i) = (Vec::new(), None, 0);
    while i + 3 <= b.len() {
        if b[i..i + 3] == [0, 0, 1] {
            if let Some(f) = from { out.push(trim(&b[f..i])) }
            from = Some(i + 3);
            i += 3;
        } else { i += 1 }
    }
    if let Some(f) = from { out.push(trim(&b[f..])) }
    out.retain(|n| !n.is_empty());
    out
}
/// Zeros before the next start code are not part of it.
fn trim(mut b: &[u8]) -> &[u8] { while let [r @ .., 0] = b { b = r } b }

struct Bits<'a>(&'a [u8], usize);
impl Bits<'_> {
    fn bit(&mut self) -> Option<u32> { let b = self.0.get(self.1 / 8)? >> (7 - self.1 % 8) & 1; self.1 += 1; Some(b as u32) }
    fn bits(&mut self, n: u32) -> Option<u32> { (0..n).try_fold(0, |a, _| Some(a << 1 | self.bit()?)) }
    fn ue(&mut self) -> Option<u32> { let mut n = 0; while self.bit()? == 0 { n += 1; if n > 31 { return None } } Some((1 << n) - 1 + self.bits(n)?) }
    fn se(&mut self) -> Option<i32> { let v = self.ue()? as i32; Some(if v & 1 == 1 { (v + 1) / 2 } else { -(v / 2) }) }
}
/// The size of the picture that a sequence parameter set speaks of (H.264, 7.3.2.1.1).
pub fn size(sps: &[u8]) -> Option<(u32, u32)> {
    let mut raw = Vec::with_capacity(sps.len());
    for (i, &b) in sps.iter().enumerate() { if !(i > 2 && b == 3 && sps[i - 1] == 0 && sps[i - 2] == 0) { raw.push(b) } }
    let profile = *raw.get(1)?;
    let mut r = Bits(&raw, 32);
    r.ue()?;
    let mut chroma = 1;
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128) {
        chroma = r.ue()?;
        if chroma == 3 { r.bit()?; }
        r.ue()?; r.ue()?; r.bit()?;
        if r.bit()? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.bit()? == 0 { continue }
                let (mut last, mut next) = (8, 8);
                for _ in 0..if i < 6 { 16 } else { 64 } {
                    if next != 0 { next = (last + r.se()? + 256) % 256 }
                    if next != 0 { last = next }
                }
            }
        }
    }
    r.ue()?;
    match r.ue()? {
        0 => { r.ue()?; }
        1 => { r.bit()?; r.se()?; r.se()?; for _ in 0..r.ue()?.min(255) { r.se()?; } }
        _ => {}
    }
    r.ue()?; r.bit()?;
    let w = (r.ue()? + 1).checked_mul(16)?;
    let map = r.ue()? + 1;
    let frames = r.bit()?;
    let h = (2 - frames).checked_mul(map)?.checked_mul(16)?;
    if frames == 0 { r.bit()?; }
    r.bit()?;
    let c = if r.bit()? == 1 { [r.ue()?, r.ue()?, r.ue()?, r.ue()?] } else { [0; 4] };
    let (x, y) = (if matches!(chroma, 1 | 2) { 2 } else { 1 }, if chroma == 1 { 2 } else { 1 } * (2 - frames));
    Some((w.checked_sub(x * (c[0].checked_add(c[1])?))?, h.checked_sub(y * (c[2].checked_add(c[3])?))?))
}

struct Sample { at: u64, len: u32, key: bool, data: Vec<u8> }

pub struct Mp4<W: Write> {
    w: W,
    seq: u32,
    sound: bool,
    video: Vec<Sample>,
    /// the last one waits here: how long it is seen is known when the next comes
    last: Option<Sample>,
    heard: Vec<Vec<u8>>,
    /// where in the sound the first of `heard` lies, and where the next goes if nothing is missing
    from: u64,
    next: u64,
}

impl<W: Write> Mp4<W> {
    pub fn new(mut w: W, sps: &[u8], pps: &[u8], sound: bool) -> Result<Self> {
        let bad = || std::io::Error::new(std::io::ErrorKind::InvalidData, "SPS");
        let (wide, high) = size(sps).filter(|s| s.0 > 0 && s.1 > 0 && s.0 <= 0xffff && s.1 <= 0xffff).ok_or_else(bad)?;
        w.write_all(&bx(b"ftyp", &[b"isom", &words(&[0x200]), b"isomiso6avc1mp41"]))?;
        let matrix = words(&[0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x4000_0000]);
        let avcc = bx(b"avcC", &[&[1, sps[1], sps[2], sps[3], 0xff, 0xe1], &(sps.len() as u16).to_be_bytes(), sps, &[1], &(pps.len() as u16).to_be_bytes(), pps]);
        let avc1 = bx(b"avc1", &[&[0, 0, 0, 0, 0, 0, 0, 1], &[0; 16], &words(&[wide << 16 | high, 0x48_0000, 0x48_0000, 0]), &[0, 1], &[0; 32], &[0, 24, 0xff, 0xff], &avcc]);
        let dops = bx(b"dOps", &[&[0, 2, 1, 56], &words(&[SOUND]), &[0, 0, 0]]); // 312 samples of start, as Android's encoder has
        let opus = bx(b"Opus", &[&[0, 0, 0, 0, 0, 0, 0, 1], &[0; 8], &[0, 2, 0, 16, 0, 0, 0, 0], &words(&[SOUND << 16]), &dops]);
        let track = |id: u32, scale: u32, kind: &[u8; 4], head: Vec<u8>, entry: Vec<u8>, (wide, high): (u32, u32)| {
            let volume = if id == 2 { 0x100_0000 } else { 0 };
            let tkhd = bx(b"tkhd", &[&words(&[3, 0, 0, id, 0, 0, 0, 0, 0, volume]), &matrix, &words(&[wide << 16, high << 16])]);
            let empty = [bx(b"stts", &[&words(&[0, 0])]), bx(b"stsc", &[&words(&[0, 0])]), bx(b"stsz", &[&words(&[0, 0, 0])]), bx(b"stco", &[&words(&[0, 0])])].concat();
            let stbl = bx(b"stbl", &[&bx(b"stsd", &[&words(&[0, 1]), &entry]), &empty]);
            let dinf = bx(b"dinf", &[&bx(b"dref", &[&words(&[0, 1]), &bx(b"url ", &[&words(&[1])])])]);
            let mdia = bx(b"mdia", &[&bx(b"mdhd", &[&words(&[0, 0, 0, scale, 0, 0x55c4_0000])]), &bx(b"hdlr", &[&words(&[0, 0]), kind, &[0; 12], b"Kajok\0"]), &bx(b"minf", &[&head, &dinf, &stbl])]);
            bx(b"trak", &[&tkhd, &mdia])
        };
        let mut tracks = track(1, MOVIE, b"vide", bx(b"vmhd", &[&words(&[1, 0, 0])]), avc1, (wide, high));
        let mut trex = bx(b"trex", &[&words(&[0, 1, 1, 0, 0, 0])]);
        if sound {
            tracks.extend(track(2, SOUND, b"soun", bx(b"smhd", &[&words(&[0, 0])]), opus, (0, 0)));
            trex.extend(bx(b"trex", &[&words(&[0, 2, 1, 0, 0, 0])]));
        }
        let mvhd = bx(b"mvhd", &[&words(&[0, 0, 0, MOVIE, 0, 0x10000, 0x100_0000, 0, 0]), &matrix, &[0; 24], &words(&[3])]);
        w.write_all(&bx(b"moov", &[&mvhd, &tracks, &bx(b"mvex", &[&trex])]))?;
        Ok(Self { w, seq: 0, sound, video: Vec::new(), last: None, heard: Vec::new(), from: 0, next: 0 })
    }

    /// A picture at `at` µs from the start of the file.
    pub fn picture(&mut self, at: u64, key: bool, data: &[u8]) -> Result<()> {
        let mut s = Sample { at, len: 0, key, data: Vec::with_capacity(data.len() + 16) };
        for n in nals(data) {
            if matches!(n[0] & 31, 7..=9) { continue } // the parameter sets are in the head of the file
            s.data.extend_from_slice(&(n.len() as u32).to_be_bytes());
            s.data.extend_from_slice(n);
        }
        if s.data.is_empty() { return Ok(()) }
        if let Some(mut l) = self.last.take() {
            s.at = s.at.max(l.at + 1);
            l.len = (s.at - l.at).min(u32::MAX as u64) as u32;
            self.video.push(l);
        }
        self.last = Some(s);
        if self.video.first().is_some_and(|f| at.saturating_sub(f.at) >= 1_000_000) { self.flush()? }
        Ok(())
    }

    /// A packet of sound, 20 ms.
    pub fn sound(&mut self, at: u64, data: Vec<u8>) -> Result<()> {
        if !self.sound { return Ok(()) }
        let at = at * SOUND as u64 / MOVIE as u64;
        if at > self.next + SOUND as u64 / 20 { // some is missing: a new row, where it belongs
            self.flush()?;
            self.next = at;
        }
        if self.heard.is_empty() { self.from = self.next }
        self.heard.push(data);
        self.next += 960;
        if self.heard.len() >= 250 { self.flush()? } // a still picture: the sound does not wait for it
        Ok(())
    }

    fn flush(&mut self) -> Result<()> {
        let (video, heard) = (std::mem::take(&mut self.video), std::mem::take(&mut self.heard));
        if video.is_empty() && heard.is_empty() { return Ok(()) }
        self.seq += 1;
        let row = |id: u32, at: u64, flags: u32, n: usize, offset: u32, each: &[u8]| {
            bx(b"traf", &[&bx(b"tfhd", &[&words(&[0x2_0000, id])]), &bx(b"tfdt", &[&words(&[0x100_0000]), &at.to_be_bytes()]), &bx(b"trun", &[&words(&[flags, n as u32, offset]), each])])
        };
        let v: Vec<u8> = video.iter().flat_map(|s| words(&[s.len, s.data.len() as u32, if s.key { 0x200_0000 } else { 0x101_0000 }])).collect();
        let a: Vec<u8> = heard.iter().flat_map(|d| words(&[960, d.len() as u32])).collect();
        let pictures: usize = video.iter().map(|s| s.data.len()).sum();
        let make = |head: u32| {
            let mut t = Vec::new();
            if !video.is_empty() { t.extend(row(1, video[0].at, 0x701, video.len(), head, &v)) }
            if !heard.is_empty() { t.extend(row(2, self.from, 0x301, heard.len(), head + pictures as u32, &a)) }
            bx(b"moof", &[&bx(b"mfhd", &[&words(&[0, self.seq])]), &t])
        };
        let head = make(0).len() as u32 + 8; // its length does not depend on what is in it
        self.w.write_all(&make(head))?;
        let all = pictures + heard.iter().map(|d| d.len()).sum::<usize>();
        self.w.write_all(&words(&[all as u32 + 8]))?;
        self.w.write_all(b"mdat")?;
        for s in &video { self.w.write_all(&s.data)? }
        for d in &heard { self.w.write_all(d)? }
        self.w.flush()
    }

    /// `end`: until when the last picture was seen, µs.
    pub fn close(mut self, end: u64) -> Result<W> {
        if let Some(mut l) = self.last.take() {
            l.len = end.saturating_sub(l.at).clamp(1, u32::MAX as u64) as u32;
            self.video.push(l);
        }
        self.flush()?;
        Ok(self.w)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parts_of_a_picture() {
        assert_eq!(nals(&[0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3, 0, 0, 1, 0x65, 9]), [&[0x67, 1, 2][..], &[0x68, 3], &[0x65, 9]]);
        assert!(nals(&[1, 2, 3]).is_empty());
    }
    #[test]
    fn sizes() {
        // x264, High, 864x1920 without and 1080x2400-like 16-aligned heights with cropping are checked in dev/e2e_record.js; here Baseline
        let sps = [0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x47, 0xfe, 0x88]; // 640x272
        assert_eq!(size(&sps).map(|s| s.0), Some(640));
        assert_eq!(size(&[0x67, 0x42]), None);
    }
    #[test]
    fn boxes_add_up() {
        let sps = [0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x47, 0xfe, 0x88];
        let mut m = Mp4::new(Vec::new(), &sps, &[0x68, 1], true).unwrap();
        for i in 0..130u64 { m.picture(i * 16_667, i % 60 == 0, &[0, 0, 0, 1, if i % 60 == 0 { 0x65 } else { 0x41 }, 7, 7]).unwrap(); m.sound(i * 20_000, vec![1, 2, 3]).unwrap() }
        let b = m.close(130 * 16_667).unwrap();
        let (mut at, mut names) = (0, Vec::new());
        while at < b.len() { names.push(String::from_utf8_lossy(&b[at + 4..at + 8]).into_owned()); at += u32::from_be_bytes(b[at..at + 4].try_into().unwrap()) as usize }
        assert_eq!(at, b.len());
        assert_eq!(names[..2], ["ftyp", "moov"]);
        assert!(names.len() >= 8 && names[2..].chunks(2).all(|c| c == ["moof", "mdat"]), "{names:?}");
    }
}
