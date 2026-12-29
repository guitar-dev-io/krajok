//! Kajok's windows on Tauri: app/ui as it is, on the system's own WebView, with a core for each window.
//! The app is shown as Kajok; the files, the folders and the settings keep the old name, Krajok.
#![cfg_attr(windows, windows_subsystem = "windows")]
mod ai;
mod args;
mod channel;
#[cfg(feature = "driver")]
mod driver;
mod host;
#[cfg(target_os = "macos")]
mod picture;
mod sys;
mod windows;

use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Manager, RunEvent};

pub fn text(e: impl std::fmt::Display) -> String { e.to_string() }

pub struct K {
    pub app: AppHandle, pub dir: PathBuf, pub home: PathBuf,
    pub settings: Mutex<Map<String, Value>>, pub launch: Mutex<Value>,
    pub views: Mutex<Vec<Arc<windows::View>>>, pub awake: Mutex<sys::Awake>,
    _alone: Option<(std::fs::File, ai::Door)>,
}
static KAJOK: OnceLock<K> = OnceLock::new();
pub fn k() -> &'static K { KAJOK.get().expect("set up first") }

impl K {
    pub fn all(&self) -> Value { Value::Object(self.settings.lock().unwrap().clone()) }
    pub fn is(&self, key: &str) -> bool { self.settings.lock().unwrap().get(key).is_some_and(|v| *v == true) }
    pub fn word(&self, key: &str) -> Option<String> { self.settings.lock().unwrap().get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from) }
    pub fn lang(&self) -> &'static str { match self.word("lang").as_deref() { Some("en") => "en", Some(_) => "th", None => if sys::thai() { "th" } else { "en" } } }
    /// Changes the settings and writes them, whole or not at all.
    pub fn change(&self, f: impl FnOnce(&mut Map<String, Value>)) {
        let mut m = self.settings.lock().unwrap();
        f(&mut m);
        let (to, new) = (self.dir.join("settings.json"), self.dir.join("settings.json.tmp"));
        if let Err(e) = std::fs::write(&new, serde_json::to_string_pretty(&*m).unwrap_or_default()).and_then(|()| std::fs::rename(&new, &to)) { eprintln!("settings: {e}") }
    }
    pub fn core_path(&self) -> PathBuf {
        if let Some(p) = std::env::var_os("KRAJOK_CORE") { return p.into() }
        let me = std::env::current_exe().unwrap_or_default();
        let dir = me.parent().unwrap_or(Path::new("."));
        if cfg!(target_os = "macos") { dir.parent().unwrap_or(dir).join("Resources/krajok-core") } else { dir.join(if cfg!(windows) { "krajok-core.exe" } else { "krajok-core" }) }
    }
    pub fn launch_with(&self, app: Value) -> Value { let mut l = self.launch.lock().unwrap().clone(); l["app"] = app; l }
    /// From the command line: --start-app=<package> -s <serial>. Without a serial, the phone it was last opened on;
    /// and where it was on none, the page looks for the one that is here.
    fn app_of(&self, l: &Value) -> Option<Value> {
        let (pkg, serial) = (l["app"]["pkg"].as_str()?, l["app"]["serial"].as_str().unwrap_or(""));
        let s = self.settings.lock().unwrap();
        let was = s.get("appRecent").and_then(Value::as_array).into_iter().flatten().find(|r| r["pkg"] == pkg && (serial.is_empty() || r["udid"] == format!("adb:{serial}") || r["key"] == serial));
        let udid = if serial.is_empty() { was.and_then(|w| w["udid"].as_str()).unwrap_or("").to_string() } else { format!("adb:{serial}") };
        Some(json!({ "udid": udid, "pkg": pkg, "name": was.and_then(|w| w["name"].as_str()).unwrap_or(pkg) }))
    }
}
#[allow(non_snake_case)]
pub fn T(th: &'static str, en: &'static str) -> &'static str { if k().lang() == "en" { en } else { th } }

// The phone gets the keyboard, so the menu keeps only what an app cannot do without.
pub fn menu() {
    #[cfg(target_os = "macos")]
    if let Err(e) = (|| {
        use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, PredefinedMenuItem as P, SubmenuBuilder};
        let (a, [about, settings, hide, quit, window, another, arrange, minimize]) = (&k().app, host::menu_words());
        let one = SubmenuBuilder::new(a, "Kajok")
            .item(&P::about(a, Some(about), Some(AboutMetadata { name: Some("Kajok - Mirror".into()), version: Some(env!("CARGO_PKG_VERSION").into()), credits: Some("Mirror. Control. Connect.".into()), ..Default::default() }))?).separator()
            .item(&MenuItemBuilder::with_id("settings", settings).accelerator("Cmd+,").build(a)?).separator()
            .item(&P::hide(a, Some(hide))?).item(&P::quit(a, Some(quit))?).build()?;
        let two = SubmenuBuilder::new(a, window)
            .item(&MenuItemBuilder::with_id("new", another).accelerator("CmdOrCtrl+Shift+N").build(a)?).item(&MenuItemBuilder::with_id("tile", arrange).build(a)?).separator()
            .item(&P::minimize(a, Some(minimize))?).item(&P::fullscreen(a, Some(T("เต็มจอ", "Full screen")))?).build()?;
        a.set_menu(MenuBuilder::new(a).items(&[&one, &two]).build()?)?;
        tauri::Result::Ok(())
    })() { eprintln!("menu: {e}") }
}
fn chosen(id: String) {
    std::thread::spawn(move || match id.as_str() {
        "settings" => { let l = windows::mirrors(); if let Some(v) = l.iter().find(|v| v.win().is_focused().unwrap_or(false)).or(l.first()) { v.send("open-settings", &[]) } else { let l = k().launch.lock().unwrap().clone(); let _ = windows::create(l); } }
        "new" => { let l = k().launch.lock().unwrap().clone(); let _ = windows::create(l); }
        "tile" => { windows::tile(); }
        _ => {}
    });
}
/// The program was started again: its window opens here.
fn again(l: Value) {
    if let Some(a) = k().app_of(&l) {
        let id = format!("{}#{}", a["udid"].as_str().unwrap_or(""), a["pkg"].as_str().unwrap_or(""));
        if !windows::show_phone(&id) { let _ = windows::create(k().launch_with(a)); }
        return
    }
    let own = ["mouse", "keyboard", "pointer"].iter().any(|f| l.get(*f).is_some()) || l["bad"].as_array().is_some_and(|b| !b.is_empty());
    let l = if own { l } else { k().launch.lock().unwrap().clone() };
    let _ = windows::create(l);
}

fn main() {
    let launch = args::parse(&std::env::args().skip(1).collect::<Vec<_>>());
    if let Some(b) = launch["bad"].as_array().filter(|b| !b.is_empty()) { eprintln!("krajok: {} is not supported, use sdk or uhid, and direct or relative for --pointer-mode; --start-app takes a package name", b.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")) }
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![host::host])
        .on_menu_event(|_, e| chosen(e.id().0.clone()))
        .setup(move |app| {
            // KRAJOK_USERDATA and KRAJOK_HOME: the tests' own folders
            let env = |n: &str| std::env::var_os(n).map(PathBuf::from);
            let (data, home) = (app.path().data_dir()?, env("KRAJOK_HOME").map_or_else(|| app.path().home_dir(), Ok)?);
            // up to 1.6.3 there was a Kajok on Electron, with its settings in Krajok: what that one knows is taken over, once
            let dir = env("KRAJOK_USERDATA").unwrap_or_else(|| data.join("Krajok Tauri"));
            std::fs::create_dir_all(&dir)?;
            let (own, old) = (dir.join("settings.json"), data.join("Krajok/settings.json"));
            if env("KRAJOK_USERDATA").is_none() && !own.exists() && old.exists() { let _ = std::fs::copy(old, &own); }
            // one program for each folder of settings: a second one hands over its command line, and ends
            let lock = std::fs::File::create(dir.join("instance.lock"))?;
            let door = dir.join("instance.json");
            if lock.try_lock().is_err() { let _ = ai::ask(&door, json!({ "launch": launch })); std::process::exit(0) }
            let alone = ai::Door::open(door, |q| { let l = q["launch"].clone(); std::thread::spawn(move || again(l)); json!(true) }).map_err(|e| eprintln!("instance: {e}")).ok().map(|d| (lock, d));
            let settings = std::fs::read(own).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
            let _ = KAJOK.set(K { app: app.handle().clone(), dir, home, settings: Mutex::new(settings), launch: Mutex::new(launch.clone()), views: Mutex::default(), awake: Mutex::default(), _alone: alone });
            #[cfg(feature = "driver")]
            driver::start();
            menu();
            if k().is("ai") { host::set_ai(true) }
            let first = k().app_of(&launch).map_or_else(|| launch.clone(), |a| k().launch_with(a));
            windows::create(first)?;
            std::thread::spawn(windows::watch);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Kajok could not start");
    app.run(|_, e| match e {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows: false, .. } => { std::thread::spawn(|| { let l = windows::all(); if let Some(v) = l.first() { windows::front(v) } else { let l = k().launch.lock().unwrap().clone(); let _ = windows::create(l); } }); }
        RunEvent::Exit => {
            host::empty_outbox();
            host::set_ai(false);
            let _ = std::fs::remove_file(k().dir.join("instance.json"));
            k().awake.lock().unwrap().set(false); // the cores end with this program: their stdin closes
        }
        _ => {}
    });
}
