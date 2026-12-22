//! What goes over the two bulk endpoints between this computer and Kajok Companion (android-companion/).
//! The stream has no packet boundaries of its own, so each message has a header:
//!
//! | bytes | what                                   |
//! |-------|----------------------------------------|
//! | 2     | "KJ"                                   |
//! | 1     | version, 1                             |
//! | 1     | kind                                   |
//! | 1     | flags                                  |
//! | 1     | 0                                      |
//! | 4     | length of the payload, big endian      |
//! | 8     | the phone's time in µs, big endian     |
//!
//! Protocol.kt on the phone writes and reads the same. docs/AOA.md lists what each kind carries.

pub const VERSION: u8 = 1;
const MAGIC: [u8; 2] = *b"KJ";
pub const HEADER: usize = 18;
/// No picture is larger. A header that says more is not one of ours.
pub const MAX: usize = 8 << 20;

pub const HOST_HELLO: u8 = 1;
pub const HELLO: u8 = 2;
pub const STATE: u8 = 3;
pub const SIZE: u8 = 4;
pub const CONFIG: u8 = 5;
pub const VIDEO: u8 = 6;
pub const AUDIO: u8 = 7;
pub const ERROR: u8 = 8;
pub const PING: u8 = 9;
pub const PONG: u8 = 10;
pub const KEYFRAME: u8 = 11;
pub const STOP: u8 = 12;
pub const CLIPBOARD: u8 = 13;

/// Flags of CONFIG and VIDEO.
pub const KEY: u8 = 1;
pub const HEVC: u8 = 2;

#[derive(Debug, Clone, PartialEq)]
pub struct Message {
    pub kind: u8,
    pub flags: u8,
    pub pts: u64,
    pub data: Vec<u8>,
}

impl Message {
    pub fn new(kind: u8, data: impl Into<Vec<u8>>) -> Self {
        Self { kind, flags: 0, pts: 0, data: data.into() }
    }
    pub fn bytes(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(HEADER + self.data.len());
        b.extend_from_slice(&MAGIC);
        b.extend_from_slice(&[VERSION, self.kind, self.flags, 0]);
        b.extend_from_slice(&(self.data.len() as u32).to_be_bytes());
        b.extend_from_slice(&self.pts.to_be_bytes());
        b.extend_from_slice(&self.data);
        b
    }
}

#[derive(Debug, PartialEq)]
pub enum Bad {
    /// The other side speaks another version of this protocol.
    Version(u8),
    /// Not a header, or one that asks for too much.
    Header,
}

/// Puts messages together from the pieces that USB brings.
#[derive(Default)]
pub struct Reader {
    buf: Vec<u8>,
    at: usize,
    /// The first message was found: from here on every byte has its place.
    synced: bool,
}

impl Reader {
    pub fn add(&mut self, b: &[u8]) {
        if self.at > 0 {
            self.buf.drain(..self.at);
            self.at = 0;
        }
        self.buf.extend_from_slice(b);
    }

    /// None until a whole message is there. A connection that was open before can have left the end of an old
    /// stream in the pipe, so everything before the first HELLO is passed over. After that a bad header is an error:
    /// nothing that follows it can be trusted.
    pub fn next(&mut self) -> Result<Option<Message>, Bad> {
        loop {
            let b = &self.buf[self.at..];
            if !self.synced {
                let hello = |w: &[u8]| w[..2] == MAGIC && w[3] == HELLO;
                match b.windows(4).position(hello) {
                    Some(i) => self.at += i,
                    None => {
                        self.at += b.len().saturating_sub(3);
                        return Ok(None);
                    }
                }
            }
            let b = &self.buf[self.at..];
            if b.len() < HEADER { return Ok(None) }
            let n = u32::from_be_bytes([b[6], b[7], b[8], b[9]]) as usize;
            let bad = if b[..2] != MAGIC || n > MAX { Some(Bad::Header) } else if b[2] != VERSION { Some(Bad::Version(b[2])) } else { None };
            if let Some(e) = bad {
                // while looking for the start, "KJ" can turn up in the middle of an old picture
                if !self.synced && e == Bad::Header { self.at += 1; continue }
                return Err(e);
            }
            if b.len() < HEADER + n { return Ok(None) }
            let m = Message { kind: b[3], flags: b[4], pts: u64::from_be_bytes(b[10..18].try_into().unwrap()), data: b[HEADER..HEADER + n].to_vec() };
            self.at += HEADER + n;
            self.synced = true;
            return Ok(Some(m));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hello() -> Message { Message::new(HELLO, br#"{"name":"x"}"#.to_vec()) }

    #[test]
    fn pieces_of_any_size() {
        let v = Message { kind: VIDEO, flags: KEY, pts: 0x0102030405060708, data: vec![7; 40_000] };
        let all = [hello().bytes(), v.bytes(), Message::new(PONG, []).bytes()].concat();
        for step in [1, 17, 18, 512, 16384, all.len()] {
            let mut r = Reader::default();
            let mut got = Vec::new();
            for c in all.chunks(step) {
                r.add(c);
                while let Some(m) = r.next().unwrap() { got.push(m) }
            }
            assert_eq!(got, [hello(), v.clone(), Message::new(PONG, [])], "step {step}");
        }
    }

    #[test]
    fn old_bytes_in_the_pipe_are_passed_over() {
        let mut r = Reader::default();
        r.add(&[b"KJ\x01\x02 half of an old pict".to_vec(), vec![0xff; 30], hello().bytes()].concat());
        assert_eq!(r.next(), Ok(Some(hello())));
    }

    #[test]
    fn a_header_is_checked() {
        let mut long = hello().bytes();
        long.extend_from_slice(b"KJ\x01\x06\x00\x00\xff\xff\xff\xff\0\0\0\0\0\0\0\0");
        let mut r = Reader::default();
        r.add(&long);
        assert!(r.next().unwrap().is_some());
        assert_eq!(r.next(), Err(Bad::Header));
        let mut newer = hello().bytes();
        newer[2] = 2;
        let mut r = Reader::default();
        r.add(&newer);
        assert_eq!(r.next(), Err(Bad::Version(2)));
    }
}
