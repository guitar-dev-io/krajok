//! AVFoundation takes the phone's picture, VideoToolbox packs it as H.264 for the window.

use super::{annexb, same_id};
use crate::{hub::{Hub, Result, err, problem}, rtp::{self, Frame}};
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::{AnyThread, DefinedClass, define_class, msg_send, rc::Retained, runtime::{AnyObject, Bool, ProtocolObject}};
use objc2_av_foundation::*;
use objc2_core_foundation::{CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_media::{CMSampleBuffer, CMTime, CMVideoFormatDescriptionGetH264ParameterSetAtIndex, kCMTimeInvalid};
use objc2_core_media_io::{CMIOObjectPropertyAddress, CMIOObjectSetPropertyData};
use objc2_core_video::{CVPixelBufferGetHeight, CVPixelBufferGetWidth};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSObject, NSObjectProtocol, NSOperatingSystemVersion, NSProcessInfo, NSString};
use objc2_video_toolbox::*;
use std::{cell::RefCell, ffi::c_void, ptr::{NonNull, null, null_mut}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering::SeqCst}}, time::{Duration, Instant}};
use tokio::{sync::{mpsc::UnboundedSender, oneshot}, time::{sleep, timeout}};

const fn four(s: &[u8; 4]) -> u32 { u32::from_be_bytes(*s) }

struct Encoder {
    session: CFRetained<VTCompressionSession>,
    size: (usize, usize),
    out: *mut UnboundedSender<Frame>, // belongs to this; the session's callback uses it
}
impl Drop for Encoder {
    fn drop(&mut self) {
        // SAFETY: after `invalidate` no callback comes any more
        unsafe {
            self.session.invalidate();
            drop(Box::from_raw(self.out));
        }
    }
}

impl Encoder {
    fn new(size: (usize, usize), rate: i32, out: &UnboundedSender<Frame>) -> Option<Self> {
        let (mut s, out) = (null_mut(), Box::into_raw(Box::new(out.clone())));
        let r = unsafe {
            VTCompressionSession::create(None, size.0 as i32, size.1 as i32, four(b"avc1"), None, None, None, Some(encoded), out.cast(), NonNull::from(&mut s))
        };
        let Some(s) = NonNull::new(s).filter(|_| r == 0) else {
            drop(unsafe { Box::from_raw(out) });
            return None;
        };
        let session = unsafe { CFRetained::from_raw(s) };
        let set = |k: &CFString, v: &CFType| unsafe { VTSessionSetProperty(session.as_ref(), k, Some(v)) };
        unsafe {
            set(kVTCompressionPropertyKey_RealTime, CFBoolean::new(true));
            set(kVTCompressionPropertyKey_AllowFrameReordering, CFBoolean::new(false));
            set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel);
            set(kVTCompressionPropertyKey_AverageBitRate, &CFNumber::new_i32(rate));
            set(kVTCompressionPropertyKey_ExpectedFrameRate, &CFNumber::new_i32(60));
            set(kVTCompressionPropertyKey_MaxKeyFrameInterval, &CFNumber::new_i32(600));
        }
        Some(Self { session, size, out })
    }
}

unsafe extern "C-unwind" fn encoded(out: *mut c_void, _: *mut c_void, status: i32, _: VTEncodeInfoFlags, b: *mut CMSampleBuffer) {
    // SAFETY: `out` lives as long as the session, and VideoToolbox gives a sample or null
    let (out, Some(b)) = (unsafe { &*out.cast::<UnboundedSender<Frame>>() }, unsafe { b.as_ref() }) else { return };
    if status != 0 { return }
    unsafe {
        let (Some(data), Some(format)) = (b.data_buffer(), b.format_description()) else { return };
        let mut v = vec![0u8; data.data_length()];
        let Some(p) = NonNull::new(v.as_mut_ptr()) else { return };
        if data.copy_data_bytes(0, v.len(), p.cast()) != 0 { return }
        let mut params = Vec::new();
        for i in 0..2 {
            let (mut p, mut n) = (null(), 0);
            if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(&format, i, &mut p, &mut n, null_mut(), null_mut()) == 0 && !p.is_null() {
                params.push(std::slice::from_raw_parts(p, n).to_vec());
            }
        }
        let (data, key) = annexb(&v, &params);
        let _ = out.send(Frame { codec: rtp::H264, key, ts: micros(b.presentation_time_stamp()), data });
    }
}

/// The session's time for a picture or a piece of sound: both are of one clock. It wraps, as the window expects.
fn micros(t: CMTime) -> u32 {
    if t.timescale <= 0 { 0 } else { (i128::from(t.value) * 1_000_000 / i128::from(t.timescale)) as u32 }
}

struct Ivars {
    encoder: RefCell<Option<Encoder>>, // used on the capture queue only
    out: UnboundedSender<Frame>,
    key: Arc<AtomicBool>,
    rate: i32,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and this has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "KrajokCapture"]
    #[ivars = Ivars]
    struct Taker;

    unsafe impl NSObjectProtocol for Taker {}

    unsafe impl AVCaptureVideoDataOutputSampleBufferDelegate for Taker {
        #[unsafe(method(captureOutput:didOutputSampleBuffer:fromConnection:))]
        fn took(&self, _: &AVCaptureOutput, b: &CMSampleBuffer, _: &AVCaptureConnection) {
            let Some(image) = (unsafe { b.image_buffer() }) else { return };
            let size = (CVPixelBufferGetWidth(&image), CVPixelBufferGetHeight(&image));
            let mut e = self.ivars().encoder.borrow_mut();
            if e.as_ref().is_none_or(|e| e.size != size) { // first, and when the phone turns
                *e = None;
                *e = Encoder::new(size, self.ivars().rate, &self.ivars().out);
            }
            let Some(e) = e.as_ref() else { return };
            let force = self.ivars().key.swap(false, SeqCst);
            unsafe {
                let props = CFDictionary::<CFString, CFBoolean>::from_slices(&[kVTEncodeFrameOptionKey_ForceKeyFrame], &[CFBoolean::new(true)]);
                e.session.encode_frame(&image, b.presentation_time_stamp(), kCMTimeInvalid, force.then_some(props.as_opaque()), null_mut(), null_mut());
            }
        }
    }
);

struct Ears { hub: Arc<Hub>, on: Arc<AtomicBool> }

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and this has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "KrajokSound"]
    #[ivars = Ears]
    struct Listener;

    unsafe impl NSObjectProtocol for Listener {}

    unsafe impl AVCaptureAudioDataOutputSampleBufferDelegate for Listener {
        #[unsafe(method(captureOutput:didOutputSampleBuffer:fromConnection:))]
        fn heard(&self, _: &AVCaptureOutput, b: &CMSampleBuffer, _: &AVCaptureConnection) {
            if !self.ivars().on.load(SeqCst) { return }
            let Some(data) = (unsafe { b.data_buffer() }) else { return };
            let mut v = vec![0u8; unsafe { data.data_length() }];
            let Some(p) = NonNull::new(v.as_mut_ptr()).filter(|_| !v.is_empty()) else { return };
            if unsafe { data.copy_data_bytes(0, v.len(), p.cast()) } == 0 { self.ivars().hub.pcm(micros(unsafe { b.presentation_time_stamp() }), v) }
        }
    }
);

/// What the session is made of. It is used from one queue, except for questions that AVFoundation allows anywhere.
struct Parts {
    session: Retained<AVCaptureSession>,
    output: Retained<AVCaptureVideoDataOutput>,
    device: Retained<AVCaptureDevice>,
    sound: Retained<AVCaptureAudioPreviewOutput>,
    copy: Retained<AVCaptureAudioDataOutput>, // for recordings
    _taker: Retained<Taker>,
    _listener: Retained<Listener>,
}
unsafe impl Send for Parts {}
unsafe impl Sync for Parts {}

pub struct Capture {
    parts: Arc<Parts>,
    queue: DispatchRetained<DispatchQueue>, // sessions start and stop here: both wait
    stopped: Mutex<bool>,
    key: Arc<AtomicBool>,
    tap: Arc<AtomicBool>,
}

async fn ask(media: &AVMediaType) -> bool {
    let (tx, rx) = oneshot::channel();
    {
        let tx = Mutex::new(Some(tx));
        let done = RcBlock::new(move |ok: Bool| { if let Some(t) = tx.lock().unwrap().take() { let _ = t.send(ok.as_bool()); } });
        unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(media, &done) };
    }
    matches!(timeout(Duration::from_secs(60), rx).await, Ok(Ok(true)))
}

async fn permission(hub: &Hub) -> Result<()> {
    let media = unsafe { AVMediaTypeVideo }.ok_or_else(|| err("AVFoundation"))?;
    let no = || problem("camera", "macOS ยังไม่อนุญาตกล้องให้ Kajok ภาพสดผ่านสายจึงใช้ไม่ได้ เปิดได้ที่ การตั้งค่าระบบ → ความเป็นส่วนตัวและความปลอดภัย → กล้อง");
    match unsafe { AVCaptureDevice::authorizationStatusForMediaType(media) } {
        AVAuthorizationStatus::Authorized => Ok(()),
        AVAuthorizationStatus::NotDetermined => {
            hub.stage("กดอนุญาตกล้องบน Mac เพื่อรับภาพสดจาก iPhone");
            if ask(media).await { Ok(()) } else { Err(no()) }
        }
        _ => Err(no()),
    }
}

/// macOS counts the phone's sound as a microphone's, and gives silence without the permission.
async fn microphone() -> Result<()> {
    let media = unsafe { AVMediaTypeAudio }.ok_or_else(|| err("AVFoundation"))?;
    let no = || problem("mic", "macOS ยังไม่อนุญาตไมโครโฟนให้ Kajok วิดีโอนี้จึงไม่มีเสียง เปิดได้ที่ การตั้งค่าระบบ → ความเป็นส่วนตัวและความปลอดภัย → ไมโครโฟน");
    match unsafe { AVCaptureDevice::authorizationStatusForMediaType(media) } {
        AVAuthorizationStatus::Authorized => Ok(()),
        AVAuthorizationStatus::NotDetermined => if ask(media).await { Ok(()) } else { Err(no()) },
        _ => Err(no()),
    }
}

fn devices() -> Vec<Retained<AVCaptureDevice>> {
    // the constant of macOS 14 would keep the program from starting on an older one
    let new = NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion { majorVersion: 14, minorVersion: 0, patchVersion: 0 });
    let kind = NSString::from_str(if new { "AVCaptureDeviceTypeExternal" } else { "AVCaptureDeviceTypeExternalUnknown" });
    unsafe {
        AVCaptureDeviceDiscoverySession::discoverySessionWithDeviceTypes_mediaType_position(&NSArray::from_retained_slice(&[kind]), AVMediaTypeMuxed, AVCaptureDevicePosition::Unspecified)
            .devices().to_vec()
    }
}

async fn find(hub: &Hub, udid: &str, alone: bool) -> Result<Parts2> {
    let allow = 1u32;
    let a = CMIOObjectPropertyAddress { mSelector: four(b"yes "), mScope: four(b"glob"), mElement: 0 }; // AllowScreenCaptureDevices
    let r = unsafe { CMIOObjectSetPropertyData(1, &a, 0, null(), 4, (&raw const allow).cast()) };
    if r != 0 { return Err(err(format!("CoreMediaIO {r}"))) }
    let start = Instant::now();
    loop {
        let all = devices();
        if let Some(d) = all.iter().find(|d| same_id(&unsafe { d.uniqueID() }.to_string(), udid)) { return Ok(Parts2(d.clone())) }
        // some have an id of their own: right only when there is a single phone
        if alone && all.len() == 1 && start.elapsed() > Duration::from_secs(3) { return Ok(Parts2(all[0].clone())) }
        if start.elapsed() > Duration::from_secs(10) {
            let ids: Vec<String> = all.iter().map(|d| unsafe { d.uniqueID() }.to_string()).collect();
            hub.event("log", format!("capture devices: {ids:?}"));
            return Err(problem("nousb", "macOS ไม่พบภาพสดของ iPhone เครื่องนี้"));
        }
        sleep(Duration::from_millis(300)).await;
    }
}
struct Parts2(Retained<AVCaptureDevice>);
unsafe impl Send for Parts2 {}

impl Capture {
    pub async fn start(hub: &Arc<Hub>, udid: &str, alone: bool, rate: i32, out: UnboundedSender<Frame>) -> Result<Self> {
        permission(hub).await?;
        hub.stage("กำลังเปิดภาพสดผ่านสาย");
        let device = find(hub, udid, alone).await?.0;
        let key = Arc::new(AtomicBool::new(false));
        let queue = DispatchQueue::new("com.krajok.session", None);
        let tap = Arc::new(AtomicBool::new(false));
        let parts = Arc::new(build(device, rate, out, key.clone(), Ears { hub: hub.clone(), on: tap.clone() })?);
        let p = parts.clone();
        queue.exec_async(move || unsafe { p.session.startRunning() });
        Ok(Self { parts, queue, stopped: Mutex::new(false), key, tap })
    }

    pub fn stop(&self) {
        if std::mem::replace(&mut *self.stopped.lock().unwrap(), true) { return }
        let p = self.parts.clone();
        self.queue.exec_async(move || unsafe {
            p.session.stopRunning();
            p.output.setSampleBufferDelegate_queue(None, None);
            p.copy.setSampleBufferDelegate_queue(None, None);
        });
    }

    pub fn keyframe(&self) {
        self.key.store(true, SeqCst);
    }

    pub async fn tap(&self, _: &Arc<Hub>, on: bool) -> Result<()> {
        if on { microphone().await? }
        self.tap.store(on, SeqCst);
        Ok(())
    }

    pub fn volume(&self, v: f32) {
        let p = self.parts.clone();
        self.queue.exec_async(move || unsafe { p.sound.setVolume(v) });
    }

    pub fn connected(&self) -> bool {
        unsafe { self.parts.device.isConnected() }
    }
}

fn build(device: Retained<AVCaptureDevice>, rate: i32, out: UnboundedSender<Frame>, key: Arc<AtomicBool>, ears: Ears) -> Result<Parts> {
    unsafe {
        let input = AVCaptureDeviceInput::deviceInputWithDevice_error(&device).map_err(|e| err(format!("เปิดภาพสดไม่ได้: {}", e.localizedDescription())))?;
        let output = AVCaptureVideoDataOutput::new();
        output.setAlwaysDiscardsLateVideoFrames(true);
        let nv12: Retained<AnyObject> = NSNumber::new_u32(four(b"420v")).into_super().into_super().into_super();
        output.setVideoSettings(Some(&NSDictionary::from_retained_objects(&[&*NSString::from_str("PixelFormatType")], &[nv12])));
        let this = Taker::alloc().set_ivars(Ivars { encoder: RefCell::default(), out, key, rate });
        let taker: Retained<Taker> = msg_send![super(this), init];
        let frames = DispatchQueue::new("com.krajok.frames", None);
        output.setSampleBufferDelegate_queue(Some(ProtocolObject::from_ref(&*taker)), Some(&frames));
        let session = AVCaptureSession::new();
        session.beginConfiguration();
        let ok = session.canAddInput(&input);
        if ok { session.addInput(&input) }
        let ok = ok && session.canAddOutput(&output);
        if ok { session.addOutput(&output) }
        // the phone's sound comes with the picture, and would be lost otherwise
        let sound = AVCaptureAudioPreviewOutput::new();
        sound.setVolume(1.0);
        if ok && session.canAddOutput(&sound) { session.addOutput(&sound) }
        let copy = AVCaptureAudioDataOutput::new();
        let set = |k: &str, v: u32| -> (Retained<NSString>, Retained<AnyObject>) { (NSString::from_str(k), NSNumber::new_u32(v).into_super().into_super().into_super()) };
        let (names, values): (Vec<_>, Vec<_>) = [set("AVFormatIDKey", four(b"lpcm")), set("AVSampleRateKey", 48000), set("AVNumberOfChannelsKey", 2), set("AVLinearPCMBitDepthKey", 16),
            set("AVLinearPCMIsFloatKey", 0), set("AVLinearPCMIsBigEndianKey", 0), set("AVLinearPCMIsNonInterleaved", 0)].into_iter().unzip();
        copy.setAudioSettings(Some(&NSDictionary::from_retained_objects(&names.iter().map(|n| &**n).collect::<Vec<_>>(), &values)));
        let this = Listener::alloc().set_ivars(ears);
        let listener: Retained<Listener> = msg_send![super(this), init];
        copy.setSampleBufferDelegate_queue(Some(ProtocolObject::from_ref(&*listener)), Some(&DispatchQueue::new("com.krajok.sound", None)));
        if ok && session.canAddOutput(&copy) { session.addOutput(&copy) }
        session.commitConfiguration();
        if ok { Ok(Parts { session, output, device, sound, copy, _taker: taker, _listener: listener }) } else { Err(err("เปิดภาพสดผ่านสายไม่ได้")) }
    }
}
