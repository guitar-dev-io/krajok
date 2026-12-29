//! What the page asks for with window.host. host.js is the other end.
use crate::windows::{self, View};
#[cfg(target_os = "macos")]
use crate::T;
use crate::{ai, k, sys, text};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};
use tauri::WebviewWindow;

type Res<T = Value> = Result<T, String>;
const NONE: Value = Value::Null;
const OWNER: &str = "guitar-dev-io";

struct Rec { view: usize, path: PathBuf, file: std::fs::File }
static RECS: Mutex<Option<HashMap<u64, Rec>>> = Mutex::new(None);
static MADE: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new()); // only files made here can be dragged, opened or thrown away by the window
/// What was taken from the phone to be dragged out waits here until Kajok ends; it is ours too.
static OUTBOX: Mutex<Option<PathBuf>> = Mutex::new(None);
fn outbox() -> Res {
    let mut o = OUTBOX.lock().unwrap();
    let d = o.get_or_insert_with(|| std::env::temp_dir().join(format!("Krajok-files-{}", std::process::id())));
    std::fs::create_dir_all(&*d).map_err(text)?;
    Ok(json!(d))
}
fn waits(f: &std::path::Path) -> bool {
    let Some(d) = OUTBOX.lock().unwrap().clone() else { return false };
    matches!((f.canonicalize(), d.canonicalize()), (Ok(f), Ok(d)) if f.starts_with(&d) && f.is_file())
}
pub fn empty_outbox() { if let Some(d) = OUTBOX.lock().unwrap().take() { let _ = std::fs::remove_dir_all(d); } }
static ID: AtomicU64 = AtomicU64::new(0);
pub fn end_recordings(view: usize) { if let Some(r) = RECS.lock().unwrap().as_mut() { r.retain(|_, r| r.view != view) } }

// Where captures go: the folder chosen in the settings, or Krajok in the system's own Pictures and Movies.
fn plain_dir(pictures: bool) -> PathBuf {
    use tauri::Manager;
    let (p, own) = (k().app.path(), std::env::var_os("KRAJOK_HOME").map(PathBuf::from)); // the tests' own home
    let d = match own { Some(h) => h.join(if pictures { "Pictures" } else { "Movies" }), None => if pictures { p.picture_dir() } else { p.video_dir() }.unwrap_or_else(|_| k().home.clone()) };
    d.join("Krajok")
}
fn out_dir(pictures: bool) -> Res<PathBuf> {
    let own = k().word(if pictures { "shotDir" } else { "recDir" }).map(PathBuf::from);
    for d in own.into_iter().chain([plain_dir(pictures)]) {
        let probe = d.join(format!(".kajok-{}", std::process::id()));
        if std::fs::create_dir_all(&d).and_then(|()| std::fs::write(&probe, "")).is_ok() { let _ = std::fs::remove_file(probe); return Ok(d) } // a drive that is gone: the usual one
    }
    Err("เขียนไฟล์ในโฟลเดอร์ที่เลือกไม่ได้".into())
}
/// A file that is not there yet, named after the phone and the time.
fn fresh(v: &View, pictures: bool, stamp: &str, ext: &str) -> Res<PathBuf> {
    let name: String = v.now().name.chars().map(|c| if c < ' ' || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let name: String = name.trim().chars().take(60).collect();
    let stamp: String = stamp.chars().filter(|c| c.is_ascii_digit() || " .-".contains(*c)).collect();
    let (dir, name) = (out_dir(pictures)?, format!("{} {stamp}", if name.is_empty() { "iPhone" } else { &name }));
    Ok((1..).map(|i| dir.join(if i == 1 { format!("{name}.{ext}") } else { format!("{name} {i}.{ext}") })).find(|f| !f.exists()).unwrap())
}

/// Asks with the system's window for files, which wants to be made on the main thread.
fn pick(title: String, ext: Vec<String>, at: Option<PathBuf>, folder: bool) -> Res {
    let (tx, rx) = mpsc::channel();
    k().app.run_on_main_thread(move || {
        let mut d = rfd::AsyncFileDialog::new().set_title(&title);
        if !ext.is_empty() { d = d.add_filter(&title, &ext) }
        if let Some(at) = at.filter(|p| p.is_dir()) { d = d.set_directory(at) }
        let _ = tx.send(if folder { Box::pin(d.pick_folder()) as std::pin::Pin<Box<dyn Future<Output = _> + Send>> } else { Box::pin(d.pick_file()) });
    }).map_err(text)?;
    let f = tauri::async_runtime::block_on(rx.recv().map_err(text)?);
    Ok(f.map_or(NONE, |f| json!(f.path())))
}

fn copy_image(f: &Path) -> Res<()> {
    let mut d = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(f).map_err(text)?));
    d.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut r = d.read_info().map_err(text)?;
    let mut b = vec![0; r.output_buffer_size().ok_or("too large")?];
    let i = r.next_frame(&mut b).map_err(text)?;
    b.truncate(i.buffer_size());
    if i.color_type == png::ColorType::GrayscaleAlpha { b = b.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect() }
    arboard::Clipboard::new().and_then(|mut c| c.set_image(arboard::ImageData { width: i.width as usize, height: i.height as usize, bytes: b.into() })).map_err(text)
}

#[tauri::command]
pub async fn host(name: String, args: Vec<Value>, win: WebviewWindow) -> Res {
    let label = win.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        // the page can be quicker than the window that it is in
        let end = Instant::now() + Duration::from_secs(5);
        let v = loop { match windows::by_label(&label) { Some(v) => break v, None if Instant::now() > end => return Err("no window".into()), None => std::thread::sleep(Duration::from_millis(5)) } };
        answer(&name, &args, &v)
    }).await.map_err(text)?
}

fn answer(name: &str, args: &[Value], v: &Arc<View>) -> Res {
    let arg = |i: usize| args.get(i).unwrap_or(&NONE);
    let word = |i: usize| arg(i).as_str().ok_or_else(|| format!("{name}: bad argument"));
    let maybe = |i: usize| arg(i).as_str().filter(|s| !s.is_empty()).map(str::to_string);
    let num = |i: usize| arg(i).as_f64().unwrap_or(0.);
    let yes = |i: usize| arg(i).as_bool().unwrap_or(false);
    let ours = |p: &str| { let p = PathBuf::from(p); if MADE.lock().unwrap().contains(&p) && p.exists() || waits(&p) { Ok(p) } else { Err("not a file of Kajok".to_string()) } };
    let own = |i: usize| ours(word(i)?);
    let done = |r: tauri::Result<()>| r.map(|()| NONE).map_err(text);
    let (k, win) = (k(), v.win());
    match name {
        "endpoint" => windows::endpoint(v),
        "number" => Ok(json!(v.n)),
        "ready" => { v.now().ready = true; Ok(NONE) }
        "bare" => Ok(json!(v.bare)),
        "inset" => Ok(json!(v.inset)),
        "glassy" => Ok(json!(cfg!(target_os = "macos"))),
        "launch" => Ok(v.now().launch.clone()),
        "lang" => Ok(json!(k.lang())),

        // ---- windows and phones ----
        "newWindow" => { windows::create(k.launch.lock().unwrap().clone())?; Ok(NONE) }
        // a terminal of the computer, whose adb goes to this phone
        "openTerm" => { windows::create(json!({ "term": { "serial": maybe(0).unwrap_or_default(), "name": maybe(1).unwrap_or_default() } }))?; Ok(NONE) }
        "phone" => {
            let (id, called, key) = (maybe(0), maybe(1), maybe(2));
            let title = called.as_ref().map_or("Kajok - Mirror".to_string(), |n| format!("{n} · Kajok"));
            { let mut s = v.now(); s.phone = id.clone(); s.place = key.or(id); s.name = called.unwrap_or_default(); }
            let _ = win.set_title(&title);
            windows::phones();
            Ok(NONE)
        }
        "phones" => Ok(windows::all().iter().filter(|o| !Arc::ptr_eq(o, v)).filter_map(|o| o.now().phone.clone()).map(Value::from).collect()),
        "showPhone" => Ok(json!(windows::show_phone(word(0)?))),
        // App Mode: one app of an Android phone in a window of its own; the same app again comes to the front
        "openApp" => {
            let (udid, pkg) = (word(0)?, word(1)?);
            let (called, key) = (maybe(2), maybe(3).unwrap_or_else(|| udid.into()));
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            let new = json!({ "key": key, "udid": udid, "pkg": pkg, "name": called.clone().unwrap_or_else(|| pkg.into()), "at": at });
            // the latest first, one for each app of each phone: the launcher shows them
            k.change(|m| { let old = m.get("appRecent").and_then(Value::as_array).cloned().unwrap_or_default(); let l: Vec<_> = [new].into_iter().chain(old.into_iter().filter(|r| !(r["pkg"] == pkg && r["key"] == key.as_str()))).take(12).collect(); m.insert("appRecent".into(), json!(l)); });
            windows::tell("settings", &[k.all()], None);
            if windows::show_phone(&format!("{udid}#{pkg}")) { return Ok(json!("shown")) }
            windows::create(k.launch_with(json!({ "udid": udid, "pkg": pkg, "name": called })))?;
            Ok(json!("opened"))
        }
        // The computer is one mouse: one window at a time has it. A polite one does not take it from another.
        "bluetooth" => {
            if !yes(0) { v.now().bt = false; return Ok(json!(true)) }
            let others: Vec<_> = windows::all().into_iter().filter(|o| !Arc::ptr_eq(o, v) && o.now().bt).collect();
            if !others.is_empty() && yes(1) { return Ok(json!(false)) }
            for o in &others { o.now().bt = false; o.send("bluetooth-taken", &[]) }
            v.now().bt = true;
            if !others.is_empty() { std::thread::sleep(Duration::from_millis(600)) } // until the other one is off the air
            Ok(json!(true))
        }
        "capture" => {
            if !yes(0) { v.now().mouse = false; return Ok(json!(true)) }
            if win.is_minimized().unwrap_or(false) || !win.is_visible().unwrap_or(true) { return Ok(json!(false)) }
            for o in windows::all() { if !Arc::ptr_eq(&o, v) { windows::free(&o) } }
            v.now().mouse = true;
            Ok(json!(true))
        }
        // the pointer lock of host.js on a Mac: the cursor stands still, unseen, at a place on the page
        "hold" => {
            let on = yes(0);
            if on { let _ = win.set_cursor_position(tauri::LogicalPosition::new(num(1), num(2))); }
            let _ = win.set_cursor_visible(!on);
            done(win.set_cursor_grab(on))
        }
        #[cfg(target_os = "macos")]
        "picture" => crate::picture::call(v, word(0)?, arg(1)),
        "live" => { v.now().live = yes(0); windows::awake(); Ok(NONE) }
        "fit" => {
            let side = arg(2).as_array().map_or((num(2), 0.), |a| (a.first().and_then(Value::as_f64).unwrap_or(0.), a.get(1).and_then(Value::as_f64).unwrap_or(0.)));
            windows::fit(v, num(0), num(1), side, yes(3), arg(4));
            Ok(NONE)
        }
        "mini" => Ok(json!(windows::mini(v, yes(0), num(1), num(2)))),
        "tile" => Ok(json!(windows::tile())),
        "fullscreen" => done(win.set_fullscreen(arg(0).as_bool().unwrap_or(!win.is_fullscreen().map_err(text)?))),
        "minimize" => done(win.minimize()),
        "close" => done(win.close()),
        "dragWindow" => done(win.start_dragging()),
        "zoomWindow" => done(if win.is_maximized().unwrap_or(false) { win.unmaximize() } else { win.maximize() }),

        // ---- settings ----
        "settings" => Ok(k.all()),
        "set" => { set(v, word(0)?, arg(1).clone()); Ok(NONE) }
        "airDir" => Ok(json!(k.dir.join("airplay"))),
        "dirs" => { let (s, r) = (k.word("shotDir"), k.word("recDir")); Ok(json!({ "shotOwn": s.is_some(), "recOwn": r.is_some(), "shot": s.map_or_else(|| plain_dir(true), PathBuf::from), "rec": r.map_or_else(|| plain_dir(false), PathBuf::from) })) }
        "pickDir" => pick(word(0).unwrap_or("").into(), vec![], maybe(1).map(PathBuf::from), true),
        "pick" => pick(word(0).unwrap_or("").into(), arg(1).as_array().into_iter().flatten().filter_map(|e| e.as_str().map(String::from)).collect(), None, false),
        "about" => Ok(json!({ "version": env!("CARGO_PKG_VERSION"), "camera": sys::camera(), "dev": OWNER, "devName": k.word("devName").unwrap_or_else(|| OWNER.into()) })),
        "link" => { if let Some(u) = link(word(0)?) { sys::open(u)? } Ok(NONE) }
        "developer" => { sys::open(&format!("https://github.com/{OWNER}"))?; Ok(NONE) }
        "licence" => Ok(json!(include_str!("../../LICENSE"))),
        "notices" => notices().map(Value::from),
        "source" => { let u = word(0)?; if CREDITS.contains(&u) || named(&notices()?, u) { sys::open(u)? } Ok(NONE) }
        "update" => update(yes(0)),
        "getUpdate" => { let l = LATEST.lock().unwrap().clone(); if let Some((_, l)) = l { let u = l["file"].as_str().or(l["page"].as_str()).unwrap_or(""); if u.starts_with("https://github.com/") { sys::open(u)? } } Ok(NONE) }

        // ---- clipboard and files ----
        "copy" => { if let Some(t) = arg(0).as_str() { arboard::Clipboard::new().and_then(|mut c| c.set_text(t)).map_err(text)? } Ok(NONE) }
        "paste" => Ok(json!(arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default())),
        "png" => { let f = fresh(v, true, word(0)?, "png")?; std::fs::write(&f, STANDARD.decode(word(1)?).map_err(text)?).map_err(text)?; MADE.lock().unwrap().push(f.clone()); Ok(json!(f)) }
        "copyImage" => { copy_image(&own(0)?)?; Ok(NONE) }
        "openFile" => { sys::open(&own(0)?.to_string_lossy())?; Ok(NONE) }
        "reveal" => { let f = PathBuf::from(word(0)?); if f.exists() { sys::reveal(&f)? } Ok(NONE) }
        "outbox" => outbox(),
        "trash" => { let f = own(0)?; trash::delete(&f).map_err(text)?; MADE.lock().unwrap().retain(|m| *m != f); Ok(NONE) }
        // A real file drag: it can be dropped in any program.
        "drag" => {
            let f = match arg(0) { Value::Array(l) => l.iter().map(|f| ours(f.as_str().unwrap_or(""))).collect::<Result<Vec<_>, _>>()?, _ => vec![own(0)?] };
            if f.is_empty() { return Err("no file".into()) }
            let w = win.clone();
            let icon = STANDARD.decode(word(1)?.split_once(',').ok_or("no picture")?.1).map_err(text)?;
            #[cfg(feature = "driver")] // a test has no hand to let go with: it is only told
            if std::env::var_os("KAJOK_DRIVER").is_some() { crate::driver::drag(&f, &icon); return Ok(NONE) }
            k.app.run_on_main_thread(move || { let _ = drag::start_drag(&w, drag::DragItem::Files(f), drag::Image::Raw(icon), |_, _| {}, Default::default()); }).map_err(text)?;
            Ok(NONE)
        }
        "recOpen" => {
            let ext = if word(1)? == "mp4" { "mp4" } else { "webm" };
            let path = fresh(v, false, word(0)?, ext)?;
            let file = std::fs::File::create(&path).map_err(text)?;
            let id = ID.fetch_add(1, Ordering::Relaxed) + 1;
            RECS.lock().unwrap().get_or_insert_default().insert(id, Rec { view: v.n, path, file });
            Ok(json!(id))
        }
        "recData" => {
            let data = STANDARD.decode(word(1)?).map_err(text)?;
            RECS.lock().unwrap().as_mut().and_then(|r| r.get_mut(&arg(0).as_u64()?)).ok_or("no recording")?.file.write_all(&data).map_err(text)?;
            Ok(NONE)
        }
        "recClose" => {
            let Some(r) = arg(0).as_u64().and_then(|id| RECS.lock().unwrap().as_mut()?.remove(&id)) else { return Ok(NONE) };
            MADE.lock().unwrap().push(r.path.clone());
            Ok(json!(r.path))
        }

        // ---- AI control ----
        "aiReply" => { if let Some(t) = arg(0).as_u64().and_then(|id| WAITING.lock().unwrap().as_mut()?.remove(&id)) { let _ = t.send(arg(1).clone()); } Ok(NONE) }
        "aiStatus" => { let (c, f) = ai_entry(); Ok(ai::status(&ai::clients(&k.home), &c, &["mcp", &f])) }
        // as a shell of this system takes it: PowerShell wants the & before a quoted program
        "ctl" => { let p = k.core_path(); let p = p.to_string_lossy(); Ok(json!(if cfg!(windows) { format!("& '{}' ctl help", p.replace('\'', "''")) } else { format!("'{}' ctl help", p.replace('\'', r"'\''")) })) }
        "aiInstall" => {
            let (c, f) = ai_entry();
            // macOS runs a program that was not moved out of Downloads from a place that changes each time
            if c.contains("/AppTranslocation/") { return Ok(json!(["ย้าย Kajok ไปไว้ในโฟลเดอร์ Applications แล้วเปิดใหม่ก่อน"])) }
            let mut l = ai::clients(&k.home);
            if yes(0) { l.retain(ai::gone) } // only mend those that lost their Kajok
            Ok(ai::install(&l, &c, &["mcp", &f]))
        }
        "aiRemove" => Ok(ai::remove(&ai::clients(&k.home))),
        #[cfg(feature = "driver")]
        "driver" => { crate::driver::say(arg(0).clone()); Ok(NONE) }
        _ => Err(format!("{name}: unknown")),
    }
}

fn set(v: &Arc<View>, key: &str, val: Value) {
    let k = k();
    if key == "places" { return }
    k.change(|m| { m.insert(key.into(), val.clone()); });
    windows::tell("settings", &[k.all()], Some(v));
    match key {
        "lang" => { let _ = k.app.run_on_main_thread(crate::menu); }
        // what was chosen in the settings goes before what the command line said about the same thing
        "input" | "pointer" => {
            let keep = |l: &Value| { let mut n = json!({ "bad": [] }); for f in if key == "input" { &["pointer"][..] } else { &["mouse", "keyboard"] } { if let Some(x) = l.get(*f) { n[*f] = x.clone() } } n };
            let mut s = v.now();
            s.launch = keep(&s.launch);
            *k.launch.lock().unwrap() = s.launch.clone();
        }
        "ai" => set_ai(val == true),
        "pinned" => for o in windows::all() { if !windows::is_mini(&o) { let _ = o.win().set_always_on_top(val == true); } },
        "glass" => for o in windows::all() { windows::glass(&o, windows::glass_on(k)) },
        _ => {}
    }
}

fn link(key: &str) -> Option<&'static str> {
    Some(match key {
        "airplay" => "x-apple.systempreferences:com.apple.AirDrop-Handoff-Settings.extension",
        "apk" => "https://github.com/guitar-dev-io/krajok/releases/latest/download/Kajok-Companion.apk",
        "itunes" => "https://apps.microsoft.com/detail/9np83lwlpz9k",
        "uxplay" => "https://github.com/FDH2/UxPlay#building-uxplay-on-macos",
        "releases" => "https://github.com/guitar-dev-io/krajok/releases",
        "camera" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
        "uxplaywin" => "https://github.com/leapbtw/uxplay-windows",
        _ => return None,
    })
}

// ---- licences ----

/// Projects that the page thanks and that have no entry with their address in THIRD_PARTY.txt: nothing of them is in the program.
const CREDITS: [&str; 3] = ["https://github.com/kwamerex101/phone_screen_mirror", "https://github.com/balaji-premkumar/screenmirror", "https://github.com/FDH2/UxPlay"];
/// THIRD_PARTY.txt, which lies beside the core (build.sh, kajok.wxs); in the sources while this is worked on.
fn notices() -> Res<String> {
    let f = k().core_path().with_file_name("THIRD_PARTY.txt");
    #[cfg(any(debug_assertions, feature = "driver"))]
    let f = if f.exists() { f } else { PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../THIRD_PARTY.txt")) };
    std::fs::read_to_string(f).map_err(text)
}
/// The page can only have an address opened that is in a heading of that file.
fn named(all: &str, url: &str) -> bool { url.starts_with("https://") && all.lines().any(|l| l.starts_with("==== ") && l.split(' ').any(|w| w == url)) }

// ---- AI control ----

static WAITING: Mutex<Option<HashMap<u64, mpsc::Sender<Value>>>> = Mutex::new(None);
static DOOR: Mutex<Option<ai::Door>> = Mutex::new(None);
fn ai_entry() -> (String, String) { (k().core_path().to_string_lossy().into_owned(), k().dir.join("mcp.json").to_string_lossy().into_owned()) }
pub fn set_ai(on: bool) {
    let mut d = DOOR.lock().unwrap();
    if !on { *d = None } else if d.is_none() {
        match ai::Door::open(k().dir.join("mcp.json"), |q| ai_run(q["tool"].as_str().unwrap_or(""), if q["args"].is_object() { q["args"].clone() } else { json!({}) }).unwrap_or_else(|e| json!({ "error": e }))) { Ok(n) => *d = Some(n), Err(e) => eprintln!("ai: {e}") }
    }
}
fn in_window(v: &View, tool: &str, args: Value) -> Res {
    let end = Instant::now() + Duration::from_secs(20);
    while !v.now().ready { if Instant::now() > end { return Err("The window did not open in time".into()) } std::thread::sleep(Duration::from_millis(20)) }
    let (id, (tx, rx)) = (ID.fetch_add(1, Ordering::Relaxed) + 1, mpsc::channel());
    WAITING.lock().unwrap().get_or_insert_default().insert(id, tx);
    v.send("ai", &[json!(id), json!(tool), args]);
    rx.recv_timeout(Duration::from_secs(140)).map_err(|_| { if let Some(w) = WAITING.lock().unwrap().as_mut() { w.remove(&id); } "The phone did not answer in time".into() })
}
fn ai_run(tool: &str, a: Value) -> Res {
    let (all, id) = (windows::mirrors(), a["phone"].as_str().unwrap_or("").to_string());
    let Some(first) = all.first() else { return Err("Kajok has no open window".into()) };
    if tool == "list_phones" { return in_window(first, tool, json!({ "open": all.iter().filter_map(|v| v.now().phone.clone()).collect::<Vec<_>>() })) }
    let v = all.iter().find(|v| !id.is_empty() && v.now().phone.as_deref() == Some(&id)).cloned();
    if tool == "connect_phone" {
        if id.is_empty() { return Err("Say which phone: take its id from list_phones".into()) }
        let v = match v.or_else(|| all.iter().find(|v| v.now().phone.is_none()).cloned()) { Some(v) => v, None => { let l = k().launch.lock().unwrap().clone(); windows::create(l)? } };
        return in_window(&v, tool, json!({ "phone": id }))
    }
    if !id.is_empty() && v.is_none() { return Err(format!("The phone {id} is not open. Use connect_phone first")) }
    let open: Vec<_> = all.iter().filter(|v| v.now().live).cloned().collect();
    match v {
        Some(v) => in_window(&v, tool, a),
        None if open.len() == 1 => in_window(&open[0], tool, a),
        None if open.is_empty() => Err("No phone is open. Use list_phones, then connect_phone".into()),
        None => Err(format!("Several phones are open. Say which one with `phone`: {}", open.iter().filter_map(|v| v.now().phone.clone()).collect::<Vec<_>>().join(", "))),
    }
}

// ---- a newer Kajok on GitHub: told about, never put in by itself ----

static LATEST: Mutex<Option<(Instant, Value)>> = Mutex::new(None);
static TOLD: Mutex<bool> = Mutex::new(false);
/// 1.6.4 is later than 1.6.4-rc.1, and that later than 1.6.3. Only what GitHub calls the latest is asked about, which no rc is.
fn later(a: &str, b: &str) -> bool { let n = |s: &str| { let mut p = s.split('-').next().unwrap_or(s).split('.').map(|x| x.parse::<u64>().unwrap_or(0)); ([(); 3].map(|()| p.next().unwrap_or(0)), !s.contains('-')) }; n(a) > n(b) }
/// The file of this program in a release: the installer where that put it, or the zip. The name says Tauri because the Kajok that is out there looks for that.
fn own_file(rel: &Value, mac: bool, arm: bool, installed: bool) -> Option<Value> {
    let end = if !mac && installed { "-windows-x64.msi" } else if !mac { "-windows-x64-portable.zip" } else if arm { "-mac-arm64.zip" } else { "-mac-x64.zip" };
    rel["assets"].as_array()?.iter().find(|a| a["name"].as_str().is_some_and(|n| n.starts_with("Kajok-Tauri-") && n.ends_with(end))).map(|a| a["browser_download_url"].clone())
}
/// Where kajok.wxs puts it.
fn installed() -> bool {
    let own = std::env::var_os("LOCALAPPDATA").map(|d| std::path::Path::new(&d).join(r"Programs\Kajok"));
    cfg!(windows) && own.is_some() && std::env::current_exe().ok().and_then(|p| Some(p.parent()?.to_path_buf())) == own
}
/// With the curl of the system (macOS, and Windows since 10): nothing for HTTPS has to come along.
fn github(p: &str) -> Res<Option<Value>> {
    let o = sys::quiet("curl").args(["-sSL", "--max-time", "15", "-A", "Krajok", "-H", "Accept: application/vnd.github+json", "-w", "\n%{http_code}", &format!("https://api.github.com/{p}")]).output().map_err(text)?;
    if !o.status.success() { return Err(String::from_utf8_lossy(&o.stderr).trim().to_string()) }
    let s = String::from_utf8_lossy(&o.stdout);
    match s.rsplit_once('\n').ok_or("no answer")? {
        (b, "200") => serde_json::from_str(b).map(Some).map_err(text),
        (_, "404") => Ok(None), // no release yet
        (_, "403") => Err("GitHub ให้ถามได้จำกัดต่อชั่วโมง ลองใหม่ภายหลัง".into()),
        (_, c) => Err(format!("GitHub ตอบ {c}")),
    }
}
fn update(force: bool) -> Res {
    let k = k();
    if !force && (cfg!(feature = "driver") || k.settings.lock().unwrap().get("updates") == Some(&json!(false))) { return Ok(NONE) }
    let had = LATEST.lock().unwrap().clone().filter(|(t, _)| !force && t.elapsed() < Duration::from_secs(6 * 3600));
    let l = match had {
        Some((_, l)) => l,
        None => {
            let rel = github(&format!("repos/{OWNER}/krajok/releases/latest"))?;
            if let Some(n) = github(&format!("users/{OWNER}")).ok().flatten().and_then(|w| w["name"].as_str().map(String::from)).filter(|n| !n.is_empty()) && k.word("devName").as_ref() != Some(&n) { k.change(|m| { m.insert("devName".into(), json!(n)); }) }
            let (rel, me) = (rel.unwrap_or(NONE), env!("CARGO_PKG_VERSION"));
            let file = own_file(&rel, cfg!(target_os = "macos"), cfg!(target_arch = "aarch64"), installed());
            let version = rel["tag_name"].as_str().map(|t| t.strip_prefix('v').unwrap_or(t).to_string());
            let l = json!({ "current": me, "newer": file.is_some() && version.as_deref().is_some_and(|v| later(v, me)), "version": version, "notes": rel["body"].as_str().unwrap_or(""), "page": rel["html_url"].as_str().unwrap_or("https://github.com/guitar-dev-io/krajok/releases"), "file": file });
            *LATEST.lock().unwrap() = Some((Instant::now(), l.clone()));
            l
        }
    };
    let (mut l, newer) = (l.clone(), l["newer"] == true);
    let mut told = TOLD.lock().unwrap();
    l["tell"] = json!(newer && !*told);
    if !force { *told |= newer } // one window says it, once
    l["devName"] = json!(k.word("devName").unwrap_or_else(|| OWNER.into()));
    Ok(l)
}

#[cfg(target_os = "macos")]
pub fn menu_words() -> [&'static str; 8] {
    [T("เกี่ยวกับ Kajok", "About Kajok"), T("ตั้งค่า…", "Settings…"), T("ซ่อน Kajok", "Hide Kajok"), T("ออกจาก Kajok", "Quit Kajok"), T("หน้าต่าง", "Window"), T("เปิดอีกเครื่อง", "Open another phone"), T("จัดเรียงทุกเครื่อง", "Arrange all phones"), T("ย่อ", "Minimize")]
}

#[cfg(test)]
mod tests {
    #[test]
    fn versions() { use super::later; assert!(later("1.10.0", "1.9.9")); assert!(!later("1.5.0", "1.5.0")); assert!(later("2", "1.9")); assert!(later("1.6.4", "1.6.4-rc.1")); assert!(!later("1.6.3", "1.6.4-rc.1")); assert!(!later("1.6.4-rc.1", "1.6.4")); assert!(later("1.6.5", "1.6.4-rc.1")); }
    #[test]
    fn only_addresses_of_the_notices() {
        let all = include_str!("../../THIRD_PARTY.txt");
        for u in ["https://github.com/jkcoxson/idevice", "https://github.com/tauri-apps/tauri", "https://github.com/Genymobile/scrcpy"] { assert!(super::named(all, u), "{u}") }
        for u in ["https://example.com/", "", "tauri", "https://github.com/tauri-apps", "http://www.apache.org/licenses/"] { assert!(!super::named(all, u), "{u}") }
    }
    #[test]
    fn its_own_file() {
        let rel = |l: &[&str]| serde_json::json!({ "assets": l.iter().map(|n| serde_json::json!({ "name": n, "browser_download_url": n })).collect::<Vec<_>>() });
        let old = ["Krajok-1.6.0-mac-arm64.zip", "Krajok-1.6.0-mac-x64.zip", "Krajok-1.6.0-windows-x64.zip"];
        let both = [&old[..], &["Kajok-Tauri-1.6.0-mac-arm64.zip", "Kajok-Tauri-1.6.0-windows-x64-portable.zip", "Kajok-Tauri-1.6.0-windows-x64.msi"]].concat();
        for (mac, arm, msi, want) in [(true, true, false, Some("Kajok-Tauri-1.6.0-mac-arm64.zip")), (false, false, false, Some("Kajok-Tauri-1.6.0-windows-x64-portable.zip")), (false, false, true, Some("Kajok-Tauri-1.6.0-windows-x64.msi")), (true, false, false, None)] {
            assert_eq!(super::own_file(&rel(&old), mac, arm, msi), None);
            assert_eq!(super::own_file(&rel(&both), mac, arm, msi), want.map(|w| serde_json::json!(w)));
        }
        assert_eq!(super::own_file(&serde_json::Value::Null, true, true, false), None);
    }
}
