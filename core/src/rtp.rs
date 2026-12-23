//! RTP to whole pictures, for the phone's own stream (HEVC) and for AirPlay (H.264).

use std::collections::{BTreeMap, HashMap};

pub const H264: u8 = 1;
pub const HEVC: u8 = 2;
pub const JPEG: u8 = 3;
pub const PNG: u8 = 4;
/// Sound: 48 kHz, two channels.
pub const OPUS: u8 = 5;
/// The same without packing, 16 bits: for a recording of what the core plays itself.
pub const PCM: u8 = 6;

/// One encoded picture; Annex-B for H.264 and HEVC.
#[derive(Debug, Clone)]
pub struct Frame {
    pub codec: u8,
    pub key: bool,
    pub ts: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct Packet {
    pub seq: u16,
    pub ts: u32,
    pub ssrc: u32,
    pub marker: bool,
    pub payload: Vec<u8>,
}

pub fn is_rtcp(b: &[u8]) -> bool {
    b.len() >= 2 && (200..=206).contains(&b[1])
}

pub fn parse(b: &[u8]) -> Option<Packet> {
    if b.len() < 12 || b[0] >> 6 != 2 || is_rtcp(b) {
        return None;
    }
    let mut off = 12 + 4 * (b[0] & 0x0f) as usize;
    if b[0] & 0x10 != 0 {
        let h = b.get(off..off + 4)?;
        off += 4 + 4 * u16::from_be_bytes([h[2], h[3]]) as usize;
    }
    let mut end = b.len();
    if b[0] & 0x20 != 0 {
        end = end.checked_sub(*b.last()? as usize)?;
    }
    let payload = b.get(off..end).filter(|p| !p.is_empty())?.to_vec();
    Some(Packet {
        seq: u16::from_be_bytes([b[2], b[3]]),
        ts: u32::from_be_bytes([b[4], b[5], b[6], b[7]]),
        ssrc: u32::from_be_bytes([b[8], b[9], b[10], b[11]]),
        marker: b[1] & 0x80 != 0,
        payload,
    })
}

pub fn seq_less(a: u16, b: u16) -> bool {
    let d = b.wrapping_sub(a);
    d != 0 && d < 0x8000
}

const MAX_REORDER: usize = 128;

/// Puts packets back in order and never lets out a picture with a hole in it: after a
/// loss it waits for the next key frame and asks for one ([`Self::take_need_key`]).
#[derive(Default)]
pub struct Depacketizer {
    codec: u8, // 0 until the stream shows which one it is
    pending: BTreeMap<u16, Packet>,
    next: Option<u16>,
    cur: Vec<u8>,
    key: bool,
    vcl: bool,
    ts: Option<u32>,
    broken: bool,
    synced: bool, // a key frame has gone out since the last loss
    fu: Option<Vec<u8>>,
    params: HashMap<u8, Vec<u8>>,
    need_key: bool,
    /// for a sender that gives no further key frames: a flaw is better than a still picture
    pub keep_going: bool,
}

impl Depacketizer {
    pub fn take_need_key(&mut self) -> bool {
        std::mem::take(&mut self.need_key)
    }

    pub fn push(&mut self, p: Packet) -> Vec<Frame> {
        let mut out = Vec::new();
        let next = *self.next.get_or_insert(p.seq);
        if seq_less(p.seq, next) {
            return out; // late or repeated
        }
        if p.seq == next {
            self.next = Some(next.wrapping_add(1));
            self.take(p, &mut out);
        } else {
            self.pending.insert(p.seq, p);
            if self.pending.len() > MAX_REORDER {
                // the gap will not be filled: go on from the oldest packet held
                let first = self.pending.keys().copied().min_by_key(|k| k.wrapping_sub(next));
                self.lost();
                self.next = first;
            }
        }
        while let Some(n) = self.next
            && let Some(p) = self.pending.remove(&n)
        {
            self.next = Some(n.wrapping_add(1));
            self.take(p, &mut out);
        }
        out
    }

    fn lost(&mut self) {
        self.broken = true;
        self.synced &= self.keep_going;
        self.need_key = true;
        self.fu = None;
    }

    fn take(&mut self, p: Packet, out: &mut Vec<Frame>) {
        if self.ts.is_some_and(|t| t != p.ts) {
            self.flush(out); // the last picture came without a marker
        }
        self.ts = Some(p.ts);
        if self.codec == 0 {
            self.codec = sniff(&p.payload);
        }
        if !self.broken {
            if self.codec == HEVC { self.hevc(&p.payload) } else { self.h264(&p.payload) }
        }
        if p.marker {
            self.flush(out);
        }
    }

    fn flush(&mut self, out: &mut Vec<Frame>) {
        if self.fu.is_some() {
            self.lost();
        }
        let ts = self.ts.take().unwrap_or(0);
        if self.vcl && !self.broken {
            if self.key {
                match self.with_params() {
                    Some(data) => {
                        self.synced = true;
                        out.push(Frame { codec: self.codec, key: true, ts, data });
                    }
                    None => (self.synced, self.need_key) = (false, true),
                }
            } else if self.synced {
                out.push(Frame { codec: self.codec, key: false, ts, data: std::mem::take(&mut self.cur) });
            } else {
                self.need_key = true;
            }
        }
        if self.vcl || self.broken {
            self.cur.clear();
        }
        (self.vcl, self.key, self.broken, self.fu) = (false, false, false, None);
    }

    /// A key frame always carries its parameter sets, so that decoding can start at it.
    fn with_params(&self) -> Option<Vec<u8>> {
        let want: &[u8] = if self.codec == HEVC { &[32, 33, 34] } else { &[7, 8] };
        let mut v = Vec::with_capacity(self.cur.len() + 256);
        for t in want {
            v.extend_from_slice(&[0, 0, 0, 1]);
            v.extend_from_slice(self.params.get(t)?);
        }
        v.extend_from_slice(&self.cur);
        Some(v)
    }

    fn nal(&mut self, n: &[u8]) {
        if n.len() < 2 {
            return;
        }
        let (t, params, vcl, key) = if self.codec == HEVC {
            let t = (n[0] >> 1) & 0x3f;
            (t, (32..=34).contains(&t), t < 32, (16..=23).contains(&t))
        } else {
            let t = n[0] & 0x1f;
            (t, t == 7 || t == 8, (1..=5).contains(&t), t == 5)
        };
        if params {
            self.params.insert(t, n.to_vec());
            return;
        }
        self.vcl |= vcl;
        self.key |= key;
        self.cur.extend_from_slice(&[0, 0, 0, 1]);
        self.cur.extend_from_slice(n);
    }

    fn aggregate(&mut self, mut b: &[u8]) {
        while b.len() > 2 {
            let n = u16::from_be_bytes([b[0], b[1]]) as usize;
            let Some(nal) = b.get(2..2 + n).filter(|n| !n.is_empty()) else { return self.lost() };
            self.nal(nal);
            b = &b[2 + n..];
        }
    }

    fn fragment(&mut self, head: &[u8], fu: u8, body: &[u8]) {
        if fu & 0x80 != 0 {
            self.fu = Some(head.to_vec());
        }
        let Some(buf) = &mut self.fu else { return self.lost() };
        buf.extend_from_slice(body);
        if fu & 0x40 != 0
            && let Some(n) = self.fu.take()
        {
            self.nal(&n);
        }
    }

    fn h264(&mut self, b: &[u8]) {
        match b[0] & 0x1f {
            24 => self.aggregate(&b[1..]),
            28 if b.len() > 2 => self.fragment(&[b[0] & 0xe0 | b[1] & 0x1f], b[1], &b[2..]),
            _ => self.nal(b),
        }
    }

    fn hevc(&mut self, b: &[u8]) {
        if b.len() < 3 {
            return;
        }
        match (b[0] >> 1) & 0x3f {
            48 => self.aggregate(&b[2..]),
            49 => self.fragment(&[b[0] & 0x81 | (b[2] & 0x3f) << 1, b[1]], b[2], &b[3..]),
            _ => self.nal(b),
        }
    }
}

/// The first packets always carry parameter sets, which tell HEVC from H.264.
fn sniff(b: &[u8]) -> u8 {
    let hevc = b.len() > 1 && b[1] == 1 && b[0] & 0x81 == 0 && matches!(b[0] >> 1, 32..=35 | 48 | 49);
    if hevc { HEVC } else { H264 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn airplay_goes_on_after_a_loss() {
        let p = |seq, nal: &[u8]| Packet { seq, ts: seq as u32, ssrc: 1, marker: true, payload: nal.to_vec() };
        for keep in [false, true] {
            let mut d = Depacketizer { keep_going: keep, ..Default::default() };
            let mut n = d.push(p(0, &[0x67, 1, 2])).len() + d.push(p(1, &[0x68, 1])).len() + d.push(p(2, &[0x65, 1])).len();
            assert_eq!(n, 1);
            for s in 4..200 { n += d.push(p(s, &[0x41, 1])).len() } // 3 is lost
            assert_eq!(n > 100, keep, "{n}");
        }
    }
    use std::{io::Write, net::UdpSocket, process::*, time::Duration};

    fn capture(codec: &str) -> Vec<Packet> {
        let s = UdpSocket::bind("127.0.0.1:0").unwrap();
        s.set_read_timeout(Some(Duration::from_millis(1500))).unwrap();
        let mut a: Vec<String> = "-v error -re -f lavfi -i testsrc2=s=590x1278:r=60 -frames:v 120 -pix_fmt yuv420p -preset ultrafast"
            .split(' ').map(Into::into).collect();
        let more = if codec == "hevc" {
            "-c:v libx265 -x265-params log-level=error:keyint=30:bframes=0:repeat-headers=1"
        } else {
            "-c:v libx264 -tune zerolatency -g 30 -bsf:v dump_extra"
        };
        a.extend(more.split(' ').map(Into::into));
        a.extend(["-f".into(), "rtp".into(), format!("rtp://{}?pkt_size=1200", s.local_addr().unwrap())]);
        let mut c = Command::new("ffmpeg").args(a).stdout(Stdio::null()).spawn().unwrap();
        let (mut b, mut out) = (vec![0; 65536], vec![]);
        while let Ok(n) = s.recv(&mut b) {
            out.extend(parse(&b[..n]));
        }
        c.wait().unwrap();
        out
    }

    fn run(p: &[Packet]) -> (Vec<Frame>, bool) {
        let (mut d, mut need) = (Depacketizer::default(), false);
        let f = p.iter().flat_map(|p| { let f = d.push(p.clone()); need |= d.take_need_key(); f }).collect();
        (f, need)
    }

    fn decoded(codec: &str, f: &[Frame]) -> usize {
        let mut c = Command::new("ffmpeg").args(["-v", "error", "-xerror", "-f", codec, "-i", "-", "-f", "framemd5", "-"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let mut i = c.stdin.take().unwrap();
        let all: Vec<u8> = f.iter().flat_map(|f| f.data.clone()).collect();
        let w = std::thread::spawn(move || i.write_all(&all));
        let o = c.wait_with_output().unwrap();
        w.join().unwrap().unwrap();
        assert!(o.status.success() && o.stderr.is_empty(), "{}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8(o.stdout).unwrap().lines().filter(|l| !l.starts_with('#')).count()
    }

    fn check(codec: &str, id: u8) {
        let p = capture(codec);
        let (f, need) = run(&p);
        assert!(f.len() == 120 && !need && f[0].key && f[0].codec == id, "{} {need}", f.len());
        assert_eq!(decoded(codec, &f), 120);
        let mut mix = p.clone();
        for i in (1..mix.len() - 1).step_by(3) { mix.swap(i, i + 1) }
        let (f, need) = run(&mix);
        assert!(f.len() == 120 && !need);
        let lossy: Vec<_> = p.into_iter().enumerate().filter(|(i, _)| i % 97 != 60).map(|(_, p)| p).collect();
        let (f, need) = run(&lossy);
        assert!(need && !f.is_empty() && f.len() < 120);
        assert_eq!(decoded(codec, &f), f.len());
    }

    #[test] fn h264() { check("h264", H264) }
    #[test] fn hevc() { check("hevc", HEVC) }
    #[test]
    fn sequence_wrap() {
        let mk = |seq, ts, a: u8| Packet { seq, ts, ssrc: 0, marker: a & 0x1f < 6, payload: vec![a, 1] };
        let (f, _) = run(&[mk(65534, 1, 0x67), mk(65535, 1, 0x68), mk(1, 2, 0x41), mk(0, 1, 0x65), mk(2, 3, 0x41)]);
        assert_eq!(f.len(), 3);
    }
}
