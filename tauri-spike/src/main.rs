//! A trial of Kajok on Tauri: the window of app/ui and the core as they are, on the system's own WebView.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, LogicalSize, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

struct Host {
    dir: PathBuf,
    home: PathBuf,
    settings: Mutex<Value>,
    endpoint: Mutex<Value>,
    core: Mutex<Option<Child>>, // its stdin is held here: the core ends when that closes
    recs: Mutex<HashMap<u64, (PathBuf, std::fs::File)>>,
    made: Mutex<Vec<PathBuf>>, // only files made here can be opened by the window
    quitting: AtomicBool,
}

type Res<T> = Result<T, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

/// Starts the core and reads the line in which it says its port and token.
fn start_core(host: &Host) -> Res<()> {
    let path = match std::env::var_os("KRAJOK_CORE") {
        Some(p) => p.into(),
        None => std::env::current_exe().map_err(text)?.parent().and_then(Path::parent).ok_or("no bundle")?.join("Resources/krajok-core"),
    };
    let mut c = Command::new(path);
    if let Some(adb) = host.settings.lock().unwrap()["adb"].as_str().filter(|s| !s.is_empty()) { c.env("KRAJOK_ADB", adb); }
    let mut child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().map_err(text)?;
    let mut line = String::new();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    out.read_line(&mut line).map_err(text)?;
    std::thread::spawn(move || std::io::copy(&mut out, &mut std::io::sink())); // a full pipe would stop the core
    *host.endpoint.lock().unwrap() = serde_json::from_str(&line).map_err(text)?;
    *host.core.lock().unwrap() = Some(child);
    Ok(())
}

/// Starts the core again when it ends by itself, and tells the window.
fn watch_core(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let host = app.state::<Host>();
        if host.quitting.load(Ordering::Relaxed) { return }
        let ended = host.core.lock().unwrap().as_mut().is_none_or(|c| !matches!(c.try_wait(), Ok(None)));
        if !ended { continue }
        std::thread::sleep(Duration::from_secs(1));
        match start_core(&host) {
            Ok(()) => { if let Some(w) = app.get_webview_window("main") { let _ = w.eval("__hostEmit('core-restarted')"); } }
            Err(e) => eprintln!("core: {e}"),
        }
    });
}

fn lang(s: &Value) -> &'static str {
    if let Some(l) = s["lang"].as_str().filter(|l| !l.is_empty()) { return if l == "en" { "en" } else { "th" } }
    let l = Command::new("defaults").args(["read", "-g", "AppleLanguages"]).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    if l.contains("th") { "th" } else { "en" }
}

fn out_dir(host: &Host, kind: &str) -> PathBuf {
    let (key, sub) = if kind == "png" { ("shotDir", "Pictures") } else { ("recDir", "Movies") };
    host.settings.lock().unwrap()[key].as_str().filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(|| host.home.join(sub).join("Krajok"))
}

fn fresh(host: &Host, ext: &str) -> Res<PathBuf> {
    let dir = out_dir(host, ext);
    std::fs::create_dir_all(&dir).map_err(text)?;
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(text)?.as_millis();
    Ok(dir.join(format!("Kajok Tauri {at}.{ext}")))
}

#[tauri::command(async)]
fn host(name: String, args: Vec<Value>, win: WebviewWindow, host: State<'_, Host>) -> Res<Value> {
    let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
    let word = |i: usize| arg(i).as_str().ok_or_else(|| format!("{name}: bad argument"));
    let own = |i: usize| { let p = PathBuf::from(word(i)?); if host.made.lock().unwrap().contains(&p) { Ok(p) } else { Err("not a file of Kajok".to_string()) } };
    let done = |r: tauri::Result<()>| r.map(|()| Value::Null).map_err(text);
    match name.as_str() {
        "endpoint" => Ok(host.endpoint.lock().unwrap().clone()),
        "settings" => Ok(host.settings.lock().unwrap().clone()),
        "set" => {
            let mut s = host.settings.lock().unwrap();
            s[word(0)?] = arg(1).clone();
            let f = host.dir.join("settings.json");
            std::fs::write(f.with_extension("tmp"), s.to_string()).and_then(|()| std::fs::rename(f.with_extension("tmp"), &f)).map_err(text)?;
            Ok(Value::Null)
        }
        "lang" => Ok(json!(lang(&host.settings.lock().unwrap()))),
        "about" => Ok(json!({ "version": concat!(env!("CARGO_PKG_VERSION"), " (Tauri)"), "camera": null, "dev": "guitar-dev-io", "devName": "guitar-dev-io" })),
        "dirs" => { let s = host.settings.lock().unwrap().clone(); Ok(json!({ "shot": out_dir(&host, "png"), "rec": out_dir(&host, "mp4"), "shotOwn": s["shotDir"].is_string(), "recOwn": s["recDir"].is_string() })) }
        "airDir" => Ok(json!(host.dir.join("airplay"))),
        "copy" => { arboard::Clipboard::new().and_then(|mut c| c.set_text(word(0).unwrap_or_default())).map_err(text)?; Ok(Value::Null) }
        "paste" => Ok(json!(arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default())),
        "png" => {
            let f = fresh(&host, "png")?;
            std::fs::write(&f, STANDARD.decode(word(0)?).map_err(text)?).map_err(text)?;
            host.made.lock().unwrap().push(f.clone());
            Ok(json!(f))
        }
        "recOpen" => {
            let f = fresh(&host, if word(0)? == "mp4" { "mp4" } else { "webm" })?;
            let file = std::fs::File::create(&f).map_err(text)?;
            let mut recs = host.recs.lock().unwrap();
            let id = recs.keys().max().unwrap_or(&0) + 1;
            recs.insert(id, (f, file));
            Ok(json!(id))
        }
        "recData" => {
            let data = STANDARD.decode(word(1)?).map_err(text)?;
            host.recs.lock().unwrap().get_mut(&arg(0).as_u64().unwrap_or(0)).ok_or("no recording")?.1.write_all(&data).map_err(text)?;
            Ok(Value::Null)
        }
        "recClose" => {
            let Some((f, _)) = host.recs.lock().unwrap().remove(&arg(0).as_u64().unwrap_or(0)) else { return Ok(Value::Null) };
            host.made.lock().unwrap().push(f.clone());
            Ok(json!(f))
        }
        "reveal" => { Command::new("open").arg("-R").arg(own(0)?).status().map_err(text)?; Ok(Value::Null) }
        "openFile" => { Command::new("open").arg(own(0)?).status().map_err(text)?; Ok(Value::Null) }
        "title" => done(win.set_title(word(0)?)),
        "size" => {
            if win.is_fullscreen().unwrap_or(false) || win.is_maximized().unwrap_or(false) { return Ok(Value::Null) }
            done(win.set_size(LogicalSize::new(arg(0).as_f64().unwrap_or(820.), arg(1).as_f64().unwrap_or(640.))).and_then(|()| if std::env::var_os("KAJOK_SPIKE_AT").is_some() { Ok(()) } else { win.center() }))
        }
        "fullscreen" => { let on = arg(0).as_bool().unwrap_or(!win.is_fullscreen().map_err(text)?); done(win.set_fullscreen(on)) }
        "minimize" => done(win.minimize()),
        "close" => done(win.close()),
        "report" => { println!("REPORT {}", arg(0)); Ok(Value::Null) } // for measure.mjs
        _ => Err(format!("{name}: not in the spike")),
    }
}

fn main() {
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![host])
        .setup(|app| {
            // KRAJOK_USERDATA and KRAJOK_HOME: the tests' own folders, as in app/main.js
            let dir = std::env::var_os("KRAJOK_USERDATA").map(PathBuf::from).map_or_else(|| app.path().app_data_dir(), Ok)?;
            let home = std::env::var_os("KRAJOK_HOME").map(PathBuf::from).map_or_else(|| app.path().home_dir(), Ok)?;
            std::fs::create_dir_all(&dir)?;
            let settings = std::fs::read(dir.join("settings.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}));
            let host = Host { dir, home, settings: Mutex::new(settings), endpoint: Mutex::default(), core: Mutex::default(), recs: Mutex::default(), made: Mutex::default(), quitting: AtomicBool::new(false) };
            start_core(&host)?;
            app.manage(host);
            watch_core(app.handle().clone());
            let mut w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Kajok (Tauri)").inner_size(820., 640.).min_inner_size(300., 320.)
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .disable_drag_drop_handler()
                .initialization_script(include_str!("host.js"));
            // a script for measure.mjs, run in the page
            if let Some(f) = std::env::var_os("KAJOK_SPIKE_SCRIPT") {
                w = w.initialization_script(format!("addEventListener('load', () => {{ {} }});", std::fs::read_to_string(f)?));
            }
            if std::env::var_os("KAJOK_SPIKE_TOP").is_some() { w = w.always_on_top(true).visible_on_all_workspaces(true) } // measured in sight
            // "x,y": on another display, where a full-screen app does not hide it
            if let Some((x, y)) = std::env::var("KAJOK_SPIKE_AT").ok().and_then(|s| s.split_once(',').and_then(|(x, y)| Some((x.parse().ok()?, y.parse().ok()?)))) { w = w.position(x, y) }
            w.build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Kajok could not start");
    app.run(|app, e| if let tauri::RunEvent::Exit = e {
        let host = app.state::<Host>();
        host.quitting.store(true, Ordering::Relaxed);
        let core = host.core.lock().unwrap().take();
        if let Some(mut c) = core { drop(c.stdin.take()); let _ = c.wait(); } // it lets go of the phone first
    });
}
