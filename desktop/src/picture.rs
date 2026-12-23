//! The phone's picture, decoded and shown by macOS itself (AVSampleBufferDisplayLayer) under the page, which leaves a hole there.
//! The core sends the frames here instead of to the page while this is connected to it (hub.rs, `viewer`); the page gets only
//! their heads. The page says where the picture lies, and takes the frames back whenever it needs them itself (native.js).
#![allow(deprecated)] // what replaces these methods of the layer needs macOS 14; Kajok runs on 13.3
use crate::{text, windows::{self, View}};
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSView, NSWindowOrderingMode};
use objc2_av_foundation::{AVLayerVideoGravityResize, AVQueuedSampleBufferRenderingStatus, AVSampleBufferDisplayLayer};
use objc2_core_foundation::{CFMutableDictionary, CFRetained, CFString, CGAffineTransform, CGPoint, CGRect, CGSize, kCFBooleanTrue};
use objc2_core_media::{CMBlockBuffer, CMFormatDescription, CMSampleBuffer, CMVideoFormatDescriptionCreate, kCMFormatDescriptionExtension_TransferFunction,
    kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG, kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ, kCMFormatDescriptionTransferFunction_sRGB, CMVideoFormatDescriptionCreateFromH264ParameterSets,
    CMVideoFormatDescriptionCreateFromHEVCParameterSets, CMVideoFormatDescriptionGetDimensions, kCMBlockBufferAssureMemoryNowFlag, kCMSampleAttachmentKey_DisplayImmediately};
use objc2_quartz_core::{CALayer, CATransaction};
use serde_json::{Value, json};
use std::io::{self, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::ffi::c_void;
use std::ptr::{NonNull, null, null_mut};
use std::sync::{Arc, Mutex, Weak, atomic::{AtomicU64, Ordering::SeqCst}};

define_class!(
    // SAFETY: NSView may be subclassed, and this one has nothing of its own
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    struct FromTop;
    /// Counts from the top, as the page does, also while the window changes its size. AppKit gives its layer the same direction.
    impl FromTop { #[unsafe(method(isFlipped))] fn is_flipped(&self) -> bool { true } }
);

/// The view and `clip` belong to the main thread; `video` takes frames from any one, as its documentation allows.
struct Layers { view: Retained<FromTop>, clip: Retained<CALayer>, frame: Retained<CALayer>, video: Video }
#[derive(Clone)]
struct Video(Retained<AVSampleBufferDisplayLayer>);
// SAFETY: see above; what belongs to the main thread is only touched in `main`
unsafe impl Send for Layers {}
unsafe impl Send for Video {}

#[derive(Default)]
pub struct Slot { layers: Mutex<Option<Layers>>, feed: Mutex<Option<TcpStream>>, shown: AtomicU64 }

pub fn call(v: &Arc<View>, what: &str, a: &Value) -> Result<Value, String> {
    match what {
        "on" => on(v)?,
        "off" => off(v),
        "place" => { let (w, a) = (Arc::downgrade(v), a.clone()); main(move || if let Some(v) = w.upgrade() { place(&v, &a) })? }
        "shown" => return Ok(json!(v.picture.shown.load(SeqCst))),
        _ => return Err(format!("{what}: unknown")),
    }
    Ok(Value::Null)
}
fn main(f: impl FnOnce() + Send + 'static) -> Result<(), String> { crate::k().app.run_on_main_thread(f).map_err(text) }

fn off(v: &View) { if let Some(s) = v.picture.feed.lock().unwrap().take() { let _ = s.shutdown(Shutdown::Both); } }
/// The window closed. On the main thread.
pub fn end(v: &View) { off(v); if let Some(l) = v.picture.layers.lock().unwrap().take() { l.view.removeFromSuperview(); } }

/// Puts the layers under the WebView, once, and takes the frames from the core.
fn on(v: &Arc<View>) -> Result<(), String> {
    if v.picture.layers.lock().unwrap().is_none() {
        let (tx, rx) = std::sync::mpsc::channel();
        let w = Arc::downgrade(v);
        v.win().with_webview(move |web| {
            // SAFETY: on the main thread, and the WebView lives as long as this runs
            let web: &NSView = unsafe { &*web.inner().cast() };
            if let Some(v) = w.upgrade() { *v.picture.layers.lock().unwrap() = under(web); }
            let _ = tx.send(());
        }).map_err(text)?;
        let _ = rx.recv_timeout(std::time::Duration::from_secs(5));
    }
    let video = v.picture.layers.lock().unwrap().as_ref().map(|l| l.video.clone()).ok_or("no layer")?;
    off(v);
    let at = windows::endpoint(v)?;
    let (s, r) = join(&at).map_err(text)?;
    *v.picture.feed.lock().unwrap() = Some(s);
    let w = Arc::downgrade(v);
    std::thread::spawn(move || { let _ = show(r, video, &w); });
    Ok(())
}
fn under(web: &NSView) -> Option<Layers> {
    let mtm = MainThreadMarker::new()?;
    // SAFETY: plain views and layers, on the main thread
    unsafe {
        let around = web.superview()?;
        let view: Retained<FromTop> = msg_send![FromTop::alloc(mtm), initWithFrame: web.frame()];
        view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
        let (root, clip, frame, video) = (CALayer::layer(), CALayer::layer(), CALayer::layer(), AVSampleBufferDisplayLayer::layer());
        clip.setMasksToBounds(true); frame.setMasksToBounds(true);
        if let Some(g) = AVLayerVideoGravityResize { video.setVideoGravity(g); }
        video.setPreventsDisplaySleepDuringVideoPlayback(false); // Kajok has its own say in that
        frame.addSublayer(&video); clip.addSublayer(&frame); root.addSublayer(&clip);
        clip.setHidden(true);
        view.setLayer(Some(&root)); view.setWantsLayer(true);
        around.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, Some(web));
        Some(Layers { view, clip, frame, video: Video(video) })
    }
}

/// `at` null hides it. Otherwise, in the page's own pixels: `box` is what the picture may cover, `at` the picture as it is shown
/// (turned by `rot` degrees), `r` its corners, `crop` the part of the stream's `full` size that is the picture.
fn place(v: &View, a: &Value) {
    let l = v.picture.layers.lock().unwrap();
    let Some(l) = &*l else { return };
    let n = |k: &str| -> Vec<f64> { a[k].as_array().into_iter().flatten().filter_map(Value::as_f64).collect() };
    let four = |k: &str| <[f64; 4]>::try_from(n(k)).ok();
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    if let (Some([bx, by, bw, bh]), Some([x, y, w, h]), [cw, ch], [fw, fh]) = (four("box"), four("at"), &n("crop")[..], &n("full")[..]) {
        let rot = a["rot"].as_f64().unwrap_or(0.);
        let g = spot(w, h, rot, (*cw, *ch), (*fw, *fh));
        if ![g.0, g.1, g.2, g.3, rot, bx, by, bw, bh, x, y].iter().all(|n| n.is_finite()) { return CATransaction::commit() } // a layer throws at those
        let rect = |x, y, w, h| CGRect { origin: CGPoint { x, y }, size: CGSize { width: w, height: h } };
        // With a title bar of its own, the window has the WebView reach under it, and the page begin below it
        let tall = l.view.bounds().size.height;
        let bar = l.view.window().map_or(0., |w| w.frame().size.height - w.contentLayoutRect().size.height);
        let off = tall - a["tall"].as_f64().unwrap_or(tall);
        let top = if (off - bar).abs() < off.abs() { bar } else { 0. }; // near enough: the page is a little behind while the size changes
        l.clip.setFrame(rect(bx, by + top, bw, bh));
        l.frame.setFrame(rect(x - bx, y - by, w, h));
        l.frame.setCornerRadius(a["r"].as_f64().unwrap_or(0.));
        let (s, c) = rot.to_radians().sin_cos();
        l.video.0.setAffineTransform(CGAffineTransform { a: c, b: s, c: -s, d: c, tx: 0., ty: 0. });
        l.video.0.setBounds(rect(0., 0., g.2, g.3));
        l.video.0.setPosition(CGPoint { x: g.0, y: g.1 });
        l.clip.setHidden(false);
    } else {
        l.clip.setHidden(true);
        // SAFETY: any thread may
        unsafe { l.video.0.flushAndRemoveImage() }; // the next phone does not begin with this one's picture
    }
    CATransaction::commit();
}
/// The middle and the size, before it is turned, of the whole stream in a w×h box that shows its `crop` (at the top left).
fn spot(w: f64, h: f64, rot: f64, (cw, ch): (f64, f64), (fw, fh): (f64, f64)) -> (f64, f64, f64, f64) {
    let side = (rot / 90.).round() as i64 % 2 != 0;
    let (kx, ky) = if side { (h / cw, w / ch) } else { (w / cw, h / ch) };
    let (dx, dy) = ((fw - cw) / 2. * kx, (fh - ch) / 2. * ky);
    let (s, c) = rot.to_radians().sin_cos();
    (w / 2. + dx * c - dy * s, h / 2. + dx * s + dy * c, fw * kx, fh * ky)
}

// ---- the frames ----

/// A websocket to the core: only what that one needs, which is on this computer and sends whole messages.
fn join(at: &Value) -> io::Result<(TcpStream, BufReader<TcpStream>)> {
    let mut s = TcpStream::connect(("127.0.0.1", at["port"].as_u64().unwrap_or(0) as u16))?;
    s.set_nodelay(true)?;
    write!(s, "GET /ws?token={}&view=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: a2Fqb2sta2Fqb2sta2Fqbw==\r\n\r\n", at["token"].as_str().unwrap_or(""))?;
    let mut r = BufReader::with_capacity(1 << 16, s.try_clone()?);
    let (mut head, mut b) = (Vec::new(), [0]);
    while !head.ends_with(b"\r\n\r\n") { r.read_exact(&mut b)?; head.push(b[0]); if head.len() > 4096 { return Err(io::ErrorKind::InvalidData.into()) } }
    if head.starts_with(b"HTTP/1.1 101") { Ok((s, r)) } else { Err(io::ErrorKind::PermissionDenied.into()) }
}
fn message(r: &mut impl Read, b: &mut Vec<u8>) -> io::Result<u8> {
    let mut h = [0; 2]; r.read_exact(&mut h)?;
    let len = match h[1] {
        126 => { let mut n = [0; 2]; r.read_exact(&mut n)?; u16::from_be_bytes(n) as u64 }
        127 => { let mut n = [0; 8]; r.read_exact(&mut n)?; u64::from_be_bytes(n) }
        n if n < 126 => n as u64,
        _ => return Err(io::ErrorKind::InvalidData.into()), // the core does not mask
    };
    if len > 64 << 20 { return Err(io::ErrorKind::InvalidData.into()) }
    b.resize(len as usize, 0); r.read_exact(b)?;
    Ok(h[0])
}
/// The NAL units of an Annex B picture.
fn nals(b: &[u8]) -> Vec<&[u8]> {
    let (mut l, mut from, mut i) = (Vec::new(), None, 0);
    while i + 2 < b.len() {
        if b[i + 2] > 1 { i += 3; continue }
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            if let Some(s) = from { l.push(&b[s..i]) }
            from = Some(i + 3); i += 3;
        } else { i += 1 }
    }
    if let Some(s) = from { l.push(&b[s..]) }
    for n in &mut l { while let [rest @ .., 0] = n { *n = rest } } // zeros before the next start code
    l.retain(|n| !n.is_empty());
    l
}
const HEVC: u8 = 2;
/// 0 for what is part of the picture, 1.. for a parameter set, in the order that they are given to the system.
fn kind(codec: u8, n: &[u8]) -> u8 {
    if codec == HEVC { match n[0] >> 1 & 63 { 32 => 1, 33 => 2, 34 => 3, _ => 0 } } else { match n[0] & 31 { 7 => 1, 8 => 2, _ => 0 } }
}

struct Format { sets: Vec<Vec<u8>>, is: CFRetained<CMFormatDescription>, size: (i32, i32) }
fn format(codec: u8, sets: Vec<Vec<u8>>) -> Result<Format, String> {
    let at: Vec<NonNull<u8>> = sets.iter().map(|s| NonNull::from(&s[0])).collect();
    let len: Vec<usize> = sets.iter().map(Vec::len).collect();
    if len.len() < if codec == HEVC { 3 } else { 2 } { return Err("no parameter sets".into()) }
    let mut out: *const CMFormatDescription = null();
    let (p, n, o) = (NonNull::from(&at[0]), NonNull::from(&len[0]), NonNull::from(&mut out));
    // SAFETY: the pointers are to as many sets as is said, and the system copies them
    let e = unsafe { if codec == HEVC { CMVideoFormatDescriptionCreateFromHEVCParameterSets(None, at.len(), p, n, 4, None, o) } else { CMVideoFormatDescriptionCreateFromH264ParameterSets(None, at.len(), p, n, 4, o) } };
    let is = NonNull::new(out.cast_mut()).filter(|_| e == 0).map(|p| unsafe { CFRetained::from_raw(p) }).ok_or(format!("format {e}"))?;
    let d = unsafe { CMVideoFormatDescriptionGetDimensions(&is) };
    let is = as_screen(&is, d.width, d.height).unwrap_or(is);
    Ok(Format { sets, is, size: (d.width, d.height) })
}
/// The same format with the brightness curve of a screen, sRGB. The phones say it is that of a film, or nothing, and macOS then shows
/// the middle tones lighter than the phone does. A stream in HDR keeps what it says.
fn as_screen(f: &CMFormatDescription, w: i32, h: i32) -> Option<CFRetained<CMFormatDescription>> {
    let raw = |s: &'static CFString| (s as *const CFString).cast::<c_void>();
    // SAFETY: keys and values are the system's own constant strings, and the dictionary is a copy that is owned here
    unsafe {
        let old = f.extensions();
        let key = raw(kCMFormatDescriptionExtension_TransferFunction);
        if let Some(o) = &old {
            let was = o.value(key).cast::<CFString>();
            if !was.is_null() && [kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ, kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG].iter().any(|k| **k == *was) { return None }
        }
        let new = CFMutableDictionary::new_copy(None, 0, old.as_deref())?;
        CFMutableDictionary::set_value(Some(&new), key, raw(kCMFormatDescriptionTransferFunction_sRGB));
        let mut out: *const CMFormatDescription = null();
        let e = CMVideoFormatDescriptionCreate(None, f.media_sub_type(), w, h, Some(&new), NonNull::from(&mut out));
        NonNull::new(out.cast_mut()).filter(|_| e == 0).map(|p| CFRetained::from_raw(p))
    }
}
/// One picture, as the system takes it: each NAL unit after its length, shown as soon as it is decoded.
fn sample(units: &[&[u8]], f: &CMFormatDescription, b: &mut Vec<u8>) -> Result<CFRetained<CMSampleBuffer>, String> {
    b.clear();
    for n in units { b.extend_from_slice(&(n.len() as u32).to_be_bytes()); b.extend_from_slice(n); }
    let (mut block, mut out, size) = (null_mut::<CMBlockBuffer>(), null_mut::<CMSampleBuffer>(), b.len());
    // SAFETY: the system allocates `size` bytes and copies `b` into them; what it makes is owned here
    unsafe {
        let e = CMBlockBuffer::create_with_memory_block(None, null_mut(), size, None, null(), 0, size, kCMBlockBufferAssureMemoryNowFlag, NonNull::from(&mut block));
        let block = NonNull::new(block).filter(|_| e == 0).map(|p| CFRetained::from_raw(p)).ok_or(format!("block {e}"))?;
        let e = CMBlockBuffer::replace_data_bytes(NonNull::from(&b[0]).cast(), &block, 0, size);
        if e != 0 { return Err(format!("copy {e}")) }
        let e = CMSampleBuffer::create_ready(None, Some(&block), Some(f), 1, 0, null(), 1, &size, NonNull::from(&mut out));
        let s = NonNull::new(out).filter(|_| e == 0).map(|p| CFRetained::from_raw(p)).ok_or(format!("sample {e}"))?;
        if let Some(a) = s.sample_attachments_array(true) && a.count() > 0 {
            let d = a.value_at_index(0).cast::<CFMutableDictionary>();
            CFMutableDictionary::set_value(Some(&*d), (kCMSampleAttachmentKey_DisplayImmediately as *const objc2_core_foundation::CFString).cast(), (kCFBooleanTrue.unwrap() as *const objc2_core_foundation::CFBoolean).cast());
        }
        Ok(s)
    }
}

/// Until the connection ends. After anything that went wrong it goes on from a key frame, which the page asks for.
fn show(mut r: impl Read, video: Video, v: &Weak<View>) -> io::Result<()> {
    let (video, mut b, mut packed, mut f, mut need, mut late) = (video.0, Vec::new(), Vec::new(), None::<Format>, true, 0);
    let say = |m: Value| if let Some(v) = v.upgrade() { v.send("picture", &[m]) };
    loop {
        match message(&mut r, &mut b)? { 0x82 => {} 0x88 => return Ok(()), _ => continue }
        if b.len() < 7 { continue }
        let Some(win) = v.upgrade() else { return Ok(()) };
        if !win.now().seen { need = true; continue } // minimized or hidden: nothing is decoded; seen again, the page asks for a key frame
        let (codec, key) = (b[0], b[1] == 1);
        if need && !key { continue }
        let done = objc2::rc::autoreleasepool(|_| -> Result<(), String> {
            let units = nals(&b[6..]);
            if key {
                let mut sets: Vec<_> = units.iter().filter(|n| kind(codec, n) > 0).map(|n| n.to_vec()).collect();
                sets.sort_by_key(|n| kind(codec, n));
                if !sets.is_empty() && f.as_ref().is_none_or(|f| f.sets != sets) { f = Some(format(codec, sets)?) }
            }
            let f = f.as_ref().ok_or("no format")?;
            let units: Vec<_> = units.into_iter().filter(|n| kind(codec, n) == 0).collect();
            if units.is_empty() { return Ok(()) }
            // SAFETY: the layer takes frames from any one thread
            unsafe {
                if video.requiresFlushToResumeDecoding() || video.status() == AVQueuedSampleBufferRenderingStatus::Failed {
                    let why = video.error().map_or("flush".into(), |e| e.localizedDescription().to_string());
                    video.flush();
                    if !key { return Err(why) }
                }
                late = if video.isReadyForMoreMediaData() { 0 } else { late + 1 };
                if late > 30 { late = 0; video.flush(); if !key { return Err("late".into()) } } // half a second behind: skip ahead
                video.enqueueSampleBuffer(&*sample(&units, &f.is, &mut packed)?);
            }
            win.picture.shown.fetch_add(1, SeqCst);
            if key { say(json!({ "w": f.size.0, "h": f.size.1 })) }
            Ok(())
        });
        need = done.is_err();
        if let Err(e) = done { say(json!({ "fail": e })) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn units() {
        assert_eq!(nals(&[0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 0, 0, 3, 1]), [&[0x67, 1][..], &[0x68, 2], &[0x65, 0, 0, 3, 1]]);
        assert!(nals(&[1, 2, 3]).is_empty());
    }
    #[test]
    fn messages() {
        let mut m = vec![0x82, 126, 1, 0]; m.extend([7; 256]); m.extend([0x82, 1, 9]);
        let (mut r, mut b) = (&m[..], Vec::new());
        assert_eq!((message(&mut r, &mut b).unwrap(), b.len()), (0x82, 256));
        assert_eq!((message(&mut r, &mut b).unwrap(), &b[..]), (0x82, &[9][..]));
        assert!(message(&mut r, &mut b).is_err());
    }
    /// With ffmpeg: cargo test streams -- --ignored
    #[test] #[ignore]
    fn streams() {
        for (codec, lib, f) in [(1, "libx264", "h264"), (HEVC, "libx265", "hevc")] {
            let o = std::process::Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=864x1920:r=60:d=0.02", "-c:v", lib, "-pix_fmt", "yuv420p", "-f", f, "-"]).output().unwrap().stdout;
            let units = nals(&o);
            let mut sets: Vec<_> = units.iter().filter(|n| kind(codec, n) > 0).map(|n| n.to_vec()).collect();
            sets.sort_by_key(|n| kind(codec, n));
            let is = format(codec, sets).unwrap();
            assert_eq!(is.size, (864, 1920), "{f}");
            let rest: Vec<_> = units.into_iter().filter(|n| kind(codec, n) == 0).collect();
            let s = sample(&rest, &is.is, &mut Vec::new()).unwrap();
            assert!(unsafe { s.total_sample_size() } > 1000);
        }
    }
    #[test]
    fn spots() {
        assert_eq!(spot(100., 200., 0., (100., 200.), (100., 200.)), (50., 100., 100., 200.));
        // padded by 10 on the right: the whole is wider, and its middle further right
        assert_eq!(spot(100., 200., 0., (100., 200.), (110., 200.)), (55., 100., 110., 200.));
        // turned clockwise, the stream's right is at the bottom
        let g = spot(200., 100., 90., (100., 200.), (110., 200.));
        assert!(!spot(100., 200., 0., (0., 0.), (110., 200.)).0.is_finite());
        assert!((g.0 - 100.).abs() < 1e-9 && (g.1 - 55.).abs() < 1e-9 && (g.2, g.3) == (110., 200.));
    }
}
