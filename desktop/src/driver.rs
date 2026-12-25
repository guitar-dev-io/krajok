//! For the tests only (feature `driver`): a program at KAJOK_DRIVER sends a line of JSON for each thing to do, see dev/driver.js.
use crate::windows::{self, Rect};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::sync::Mutex;
use tauri::{LogicalSize, Manager};

static TO: Mutex<Option<TcpStream>> = Mutex::new(None);
pub fn say(v: Value) { if let Some(s) = TO.lock().unwrap().as_mut() { let _ = writeln!(s, "{v}"); } }

static DRAGS: Mutex<Vec<Value>> = Mutex::new(Vec::new());
/// What would have been dragged out, and how high its icon is (from the PNG's head).
pub fn drag(f: &[std::path::PathBuf], icon: &[u8]) { DRAGS.lock().unwrap().push(json!([if let [one] = f { json!(one) } else { json!(f) }, icon.get(20..24).map(|b| u32::from_be_bytes(b.try_into().unwrap()))])) }

pub fn start() {
    let Ok(at) = std::env::var("KAJOK_DRIVER") else { return };
    let s = TcpStream::connect(at).expect("the test at KAJOK_DRIVER");
    *TO.lock().unwrap() = s.try_clone().ok();
    std::thread::spawn(move || {
        for l in BufReader::new(s).lines().map_while(Result::ok) {
            let Ok(q) = serde_json::from_str::<Value>(&l) else { continue };
            std::thread::spawn(move || run(q));
        }
        crate::k().app.exit(0); // the test is gone
    });
}
fn run(q: Value) {
    let app = &crate::k().app;
    let v = q["win"].as_str().and_then(windows::by_label);
    if let Some(js) = q["eval"].as_str() { // its answer comes from the page, by host('driver')
        match v { Some(v) => { let _ = v.win().eval(js); } None => say(json!({ "id": q["id"], "error": "the window is closed" })) }
        return
    }
    let r = match (q["do"].as_str().unwrap_or(""), v) {
        ("quit", _) => { app.exit(0); json!(true) }
        ("copy", _) => json!(arboard::Clipboard::new().and_then(|mut c| c.set_text(q["text"].as_str().unwrap_or(""))).is_ok()),
        ("drags", _) => json!(*DRAGS.lock().unwrap()),
        ("copied", _) => arboard::Clipboard::new().and_then(|mut c| c.get_image()).map_or(Value::Null, |i| json!({ "width": i.width, "height": i.height })),
        ("windows", _) => windows::all().iter().map(|v| {
            let (w, b, (dw, dh)) = (v.win(), v.bounds(), v.chrome());
            json!({ "id": w.label(), "title": w.title().unwrap_or_default(), "bounds": b.json(), "content": Rect { x: b.x, y: b.y + dh, w: b.w - dw, h: b.h - dh }.json(), "minimized": w.is_minimized().unwrap_or(false), "visible": w.is_visible().unwrap_or(false), "fullscreen": w.is_fullscreen().unwrap_or(false), "top": w.is_always_on_top().unwrap_or(false) })
        }).collect(),
        ("bounds", Some(v)) => { // as a person would, so it is no placing of ours
            let (w, (dw, dh), b) = (v.win(), v.chrome(), Rect::of(&q["to"]).unwrap_or_default());
            let _ = w.set_size(LogicalSize::new(b.w - dw, b.h - dh));
            let _ = w.set_position(tauri::LogicalPosition::new(b.x, b.y));
            json!(true)
        }
        ("emit", Some(v)) => { if q["what"] == "blur" { windows::free(&v) } json!(true) }
        ("send", Some(v)) => { v.send(q["what"].as_str().unwrap_or(""), &[]); json!(true) }
        ("focused", Some(v)) => json!(v.win().is_focused().unwrap_or(false)),
        (what, Some(v)) => { let w = v.win(); json!(match what { "minimize" => w.minimize(), "restore" => w.unminimize(), "hide" => w.hide(), "show" => w.show(), "focus" => w.set_focus(), "close" => w.close(), _ => Ok(()) }.is_ok()) }
        _ => json!(app.webview_windows().len()),
    };
    say(json!({ "id": q["id"], "value": r }));
}
