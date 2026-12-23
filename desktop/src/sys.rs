//! What each system does its own way.
use std::path::Path;
use std::process::Command;

/// A command without a console window of its own on Windows.
pub fn quiet(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000); // CREATE_NO_WINDOW
    c
}

/// Opens a file, a folder or a link with the system's own program for it. Links are only those written in this program, or GitHub's.
pub fn open(what: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let r = Command::new("open").arg(what).status();
    #[cfg(windows)]
    let r = quiet("rundll32.exe").args(["url.dll,FileProtocolHandler", what]).status();
    #[cfg(not(any(target_os = "macos", windows)))]
    let r = Command::new("xdg-open").arg(what).status();
    r.map(drop).map_err(|e| e.to_string())
}

/// Shows a file in Finder or Explorer.
pub fn reveal(f: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let r = Command::new("open").arg("-R").arg(f).status();
    #[cfg(windows)]
    let r = {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", f.display())).status() // it takes the quotes only there
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let r = Command::new("xdg-open").arg(f.parent().unwrap_or(f)).status();
    r.map(drop).map_err(|e| e.to_string())
}

pub fn thai() -> bool {
    sys_locale::get_locales().any(|l| { let l = l.to_ascii_lowercase(); l == "th" || l.starts_with("th-") || l.starts_with("th_") })
}

/// Keeps the display on while a phone is shown.
#[derive(Default)]
pub struct Awake {
    #[cfg(target_os = "macos")]
    held: Option<std::process::Child>,
    #[cfg(windows)]
    held: Option<std::sync::mpsc::Sender<()>>,
}
impl Awake {
    #[cfg(target_os = "macos")]
    pub fn set(&mut self, on: bool) {
        if on && self.held.is_none() {
            self.held = Command::new("caffeinate").args(["-d", "-w", &std::process::id().to_string()]).spawn().ok(); // it ends with this program too
        } else if !on && let Some(mut c) = self.held.take() { let _ = c.kill(); let _ = c.wait(); }
    }
    #[cfg(windows)]
    pub fn set(&mut self, on: bool) {
        use windows_sys::Win32::System::Power::*;
        if !on { self.held = None; return }
        if self.held.is_some() { return }
        // it holds for as long as the thread that asked is there
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED); let _ = rx.recv(); SetThreadExecutionState(ES_CONTINUOUS); });
        self.held = Some(tx);
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    pub fn set(&mut self, _on: bool) {}
}

/// Whether macOS lets this program see the camera, which an iPhone on a cable is; in the words of Electron.
#[cfg(target_os = "macos")]
pub fn camera() -> Option<&'static str> {
    use objc2::{class, msg_send};
    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {}
    let kind = objc2_foundation::NSString::from_str("vide"); // AVMediaTypeVideo
    let s: isize = unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: &*kind] };
    Some(["not-determined", "restricted", "denied", "granted"].get(s as usize).copied().unwrap_or("unknown"))
}
#[cfg(not(target_os = "macos"))]
pub fn camera() -> Option<&'static str> { None }
