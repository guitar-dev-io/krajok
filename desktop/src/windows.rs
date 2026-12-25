//! One window per phone, each with a core of its own: what goes wrong with one phone leaves the others alone.
//! Places and sizes are logical pixels of the whole window, as Electron kept them in settings.json.
//! Never ask a window anything while a lock is held: the answer comes from the main thread, which may want that lock.
use crate::{K, k, sys, text};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::utils::config::{BackgroundThrottlingPolicy, WindowEffectsConfig};
use tauri::window::{Color, Effect, EffectState};
use tauri::{LogicalPosition, LogicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

const TOP: f64 = 28.; // the strip under the window's buttons, where the page reaches the top
const SOLID: Color = Color(0x15, 0x1a, 0x1b, 255);

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Rect { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }
impl Rect {
    fn near(self, o: Rect) -> bool { [(self.x, o.x), (self.y, o.y), (self.w, o.w), (self.h, o.h)].iter().all(|(a, b)| (a - b).abs() <= 2.) }
    pub fn json(self) -> Value { json!({ "x": self.x.round() as i64, "y": self.y.round() as i64, "width": self.w.round() as i64, "height": self.h.round() as i64 }) }
    pub fn of(v: &Value) -> Option<Rect> { Some(Rect { x: v["x"].as_f64()?, y: v["y"].as_f64()?, w: v["width"].as_f64()?, h: v["height"].as_f64()? }) }
}

pub struct Mini { back: Rect, set: bool }
/// `place` is the phone itself, by whichever way it is connected; `phone` the way it is open now.
#[derive(Default)]
pub struct Now {
    pub phone: Option<String>, pub place: Option<String>, pub name: String, pub live: bool, pub launch: Value, pub bt: bool, pub mouse: bool,
    shape: &'static str, side: (f64, f64), low: f64, ours: Option<(Instant, Rect)>, moved: Option<Instant>, mini: Option<Mini>, pub seen: bool,
    pub ready: bool, endpoint: Option<Result<Value, String>>, core: Option<Child>,
}
pub struct View { pub n: usize, pub bare: bool, pub inset: bool, win: OnceLock<WebviewWindow>, pub s: Mutex<Now>, #[cfg(target_os = "macos")] pub picture: crate::picture::Slot }

impl View {
    pub fn win(&self) -> &WebviewWindow { self.win.get().expect("a view has its window") }
    pub fn now(&self) -> std::sync::MutexGuard<'_, Now> { self.s.lock().unwrap() }
    /// Tells the page, as webContents.send did.
    pub fn send(&self, name: &str, args: &[Value]) {
        let a: String = args.iter().map(|a| format!(",{a}")).collect();
        if let Some(w) = self.win.get() { let _ = w.eval(format!("window.__hostEmit?.({}{a})", json!(name))); }
    }
    pub fn bounds(&self) -> Rect {
        let w = self.win();
        let (k, p, s) = (w.scale_factor().unwrap_or(1.), w.outer_position().unwrap_or_default(), w.outer_size().unwrap_or_default());
        Rect { x: p.x as f64 / k, y: p.y as f64 / k, w: s.width as f64 / k, h: s.height as f64 / k }
    }
    /// What the window's own frame adds to the page.
    pub fn chrome(&self) -> (f64, f64) {
        let w = self.win();
        let (k, o, i) = (w.scale_factor().unwrap_or(1.), w.outer_size().unwrap_or_default(), w.inner_size().unwrap_or_default());
        (o.width.saturating_sub(i.width) as f64 / k, o.height.saturating_sub(i.height) as f64 / k)
    }
    pub fn place(&self, b: Rect) {
        let (dw, dh) = self.chrome();
        self.now().ours = Some((Instant::now(), b));
        let _ = self.win().set_size(LogicalSize::new((b.w - dw).max(1.), (b.h - dh).max(1.)));
        let _ = self.win().set_position(LogicalPosition::new(b.x, b.y));
    }
    /// What the display that has most of `b` leaves to windows.
    fn area(&self, b: Rect) -> Rect {
        let of = |m: &tauri::Monitor| { let (k, r) = (m.scale_factor(), m.work_area()); Rect { x: r.position.x as f64 / k, y: r.position.y as f64 / k, w: r.size.width as f64 / k, h: r.size.height as f64 / k } };
        let on = |a: &Rect| ((b.x + b.w).min(a.x + a.w) - b.x.max(a.x)).max(0.) * ((b.y + b.h).min(a.y + a.h) - b.y.max(a.y)).max(0.);
        let all: Vec<Rect> = self.win().available_monitors().unwrap_or_default().iter().map(of).collect();
        all.iter().copied().max_by(|a, b| on(a).total_cmp(&on(b))).filter(|a| on(a) > 0.)
            .or_else(|| self.win().primary_monitor().ok().flatten().as_ref().map(of)).unwrap_or(Rect { x: 0., y: 0., w: 1280., h: 800. })
    }
    fn whole(&self) -> bool { self.win().is_fullscreen().unwrap_or(false) || self.win().is_maximized().unwrap_or(false) }
}

pub fn all() -> Vec<Arc<View>> { k().views.lock().unwrap().clone() }
/// Without the terminals.
pub fn mirrors() -> Vec<Arc<View>> { let mut l = all(); l.retain(|v| v.now().launch["term"].is_null()); l }
pub fn by_label(l: &str) -> Option<Arc<View>> { all().into_iter().find(|v| v.win.get().is_some_and(|w| w.label() == l)) }
pub fn tell(name: &str, args: &[Value], but: Option<&View>) { for v in all() { if !but.is_some_and(|b| std::ptr::eq(b, &*v)) { v.send(name, args) } } }

// ---- the core of a window ----

fn start_core(v: &Arc<View>) {
    let mut c = sys::quiet(k().core_path());
    if let Some(adb) = k().word("adb") { c.env("KRAJOK_ADB", adb); }
    let mut child = match c.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) => { eprintln!("krajok-core: {e}"); v.now().endpoint = Some(Err(text(e))); return }
    };
    let mut out = BufReader::new(child.stdout.take().unwrap());
    { let mut s = v.now(); s.endpoint = None; s.core = Some(child); } // its stdin is held there: the core ends when that closes
    let v = Arc::downgrade(v);
    std::thread::spawn(move || {
        let mut line = String::new();
        let said = out.read_line(&mut line).map_err(text).and_then(|_| serde_json::from_str::<Value>(&line).map_err(text));
        let Some(w) = v.upgrade() else { return };
        w.now().endpoint = Some(said);
        drop(w);
        let _ = std::io::copy(&mut out, &mut std::io::sink()); // until it ends
        let Some(v) = v.upgrade() else { return };
        let Some(mut c) = v.now().core.take() else { return }; // the window closed
        let code = c.wait().ok().and_then(|s| s.code());
        v.now().endpoint = Some(Err(format!("krajok-core หยุดทำงาน ({})", code.map_or("signal".into(), |c| c.to_string()))));
        std::thread::sleep(Duration::from_secs(1));
        if !all().iter().any(|o| Arc::ptr_eq(o, &v)) { return }
        start_core(&v);
        v.send("core-restarted", &[]);
    });
}
pub fn endpoint(v: &View) -> Result<Value, String> {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(r) = v.now().endpoint.clone() { return r }
        if Instant::now() > end { return Err("krajok-core ไม่ตอบ".into()) }
        std::thread::sleep(Duration::from_millis(10));
    }
}

// ---- windows ----

pub fn glass_on(k: &K) -> bool { cfg!(target_os = "macos") && k.settings.lock().unwrap().get("glass") != Some(&json!(false)) }
fn effects() -> WindowEffectsConfig { WindowEffectsConfig { effects: vec![Effect::UnderWindowBackground], state: Some(EffectState::Active), radius: None, color: None, ..Default::default() } }
pub fn glass(v: &View, on: bool) {
    let _ = v.win().set_effects(on.then(effects));
    let _ = v.win().set_background_color(Some(if on { Color(0, 0, 0, 0) } else { SOLID }));
}

/// Not on the main thread, unless the program is starting: on Windows it waits for that thread.
pub fn create(launch: Value) -> Result<Arc<View>, String> {
    static LAST: Mutex<usize> = Mutex::new(0); // held to the end: one window at a time, for their numbers
    let mut id = LAST.lock().unwrap();
    *id += 1;
    let (kk, others) = (k(), all());
    let term = !launch["term"].is_null();
    let n = (if term { 1000 } else { 1 }..).find(|n| !others.iter().any(|v| v.n == *n)).unwrap();
    let beside = others.iter().find(|v| v.win().is_focused().unwrap_or(false)).map(|v| v.bounds());
    let (bare, glassy) = (kk.is("borderless") && !term, glass_on(kk));
    let inset = cfg!(target_os = "macos") && !bare && glassy; // glass reaches the top of the window, under the window's buttons
    let v = Arc::new(View { n, bare, inset, win: OnceLock::new(), s: Mutex::new(Now { launch, seen: true, ..Default::default() }), #[cfg(target_os = "macos")] picture: Default::default() });
    start_core(&v);
    let mut b = WebviewWindowBuilder::new(&kk.app, format!("w{id}"), WebviewUrl::App(if term { "term.html" } else { "index.html" }.into()))
        .title("Kajok - Mirror").inner_size(820., 640.).min_inner_size(300., 320.).decorations(!bare).always_on_top(kk.is("pinned"))
        .transparent(cfg!(target_os = "macos")).background_color(if glassy { Color(0, 0, 0, 0) } else { SOLID })
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .on_navigation(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost"))
        .initialization_script(include_str!("host.js"));
    if glassy { b = b.effects(effects()) }
    #[cfg(target_os = "macos")]
    if inset { b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true) }
    #[cfg(windows)]
    { b = b.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --enable-features=PlatformHEVCDecoderSupport --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows") }
    #[cfg(feature = "driver")]
    { b = b.initialization_script(include_str!("driver.js")) }
    if let Some(r) = beside { b = b.position(r.x + 40., r.y + 40.) }
    // in the list before its page asks who it is
    kk.views.lock().unwrap().push(v.clone());
    let w = match b.build() { Ok(w) => w, Err(e) => { kk.views.lock().unwrap().retain(|o| !Arc::ptr_eq(o, &v)); return Err(text(e)) } };
    let _ = v.win.set(w.clone());
    let u = v.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => u.now().moved = Some(Instant::now()),
        WindowEvent::Focused(false) => free(&u),
        WindowEvent::Destroyed => closed(&u),
        WindowEvent::DragDrop(d) => dropped(&u, d),
        _ => {}
    });
    #[cfg(feature = "driver")]
    crate::driver::say(json!({ "window": w.label() }));
    Ok(v)
}
fn closed(v: &Arc<View>) {
    k().views.lock().unwrap().retain(|o| !Arc::ptr_eq(o, v));
    free(v);
    #[cfg(target_os = "macos")]
    crate::picture::end(v);
    let core = v.now().core.take();
    if let Some(mut c) = core { drop(c.stdin.take()); std::thread::spawn(move || c.wait()); }
    crate::host::end_recordings(v.n); // what was recorded so far is kept
    awake();
    phones();
    #[cfg(feature = "driver")]
    crate::driver::say(json!({ "closed": v.win().label() }));
}
/// The files that are dragged over the window, told to the page as the browser would.
fn dropped(v: &View, d: &tauri::DragDropEvent) {
    use tauri::DragDropEvent::*;
    let at = |p: &tauri::PhysicalPosition<f64>| { let k = v.win().scale_factor().unwrap_or(1.); (json!(p.x / k), json!(p.y / k)) };
    match d {
        Enter { paths, position } => { let (x, y) = at(position); v.send("file-drag", &[json!("dragenter"), x, y, json!(paths)]) }
        Over { position } => { let (x, y) = at(position); v.send("file-drag", &[json!("dragover"), x, y, json!([])]) }
        Drop { paths, position } => { let (x, y) = at(position); v.send("file-drag", &[json!("drop"), x, y, json!(paths)]) }
        _ => v.send("file-drag", &[json!("dragleave"), json!(0), json!(0), json!([])]),
    }
}

/// A window that lent the computer's mouse to its phone takes it back.
pub fn free(v: &View) {
    if !std::mem::take(&mut v.now().mouse) { return }
    let _ = v.win().set_cursor_grab(false); // also when its page does not answer any more
    let _ = v.win().set_cursor_visible(true);
    v.send("capture-lost", &[]);
}
/// Every window greys out the phones that another one has.
pub fn phones() {
    let l: Vec<_> = all().into_iter().map(|v| { let s = v.now(); let p = (s.phone.clone(), s.place.clone()); drop(s); (v, p) }).collect();
    for (v, _) in &l {
        let o: Vec<_> = l.iter().filter(|(o, p)| !Arc::ptr_eq(o, v) && p.0.is_some()).map(|(_, p)| p).collect();
        v.send("phones", &[o.iter().map(|p| json!(p.0)).collect(), o.iter().map(|p| json!(p.1)).collect()]);
    }
}
pub fn awake() { let on = all().iter().any(|v| v.now().live); k().awake.lock().unwrap().set(on) }
pub fn front(v: &View) { if v.win().is_minimized().unwrap_or(false) { let _ = v.win().unminimize(); } let _ = v.win().show(); let _ = v.win().set_focus(); }
pub fn show_phone(id: &str) -> bool { all().iter().find(|v| v.now().phone.as_deref() == Some(id)).map(|v| front(v)).is_some() }

/// A few times a second: is each window in sight, and did the person put it somewhere?
/// macOS tells of a hide also when a window only changes its level, and tells nothing of a minimize.
pub fn watch() {
    loop {
        std::thread::sleep(Duration::from_millis(200));
        for v in all() {
            let Some(w) = v.win.get() else { continue };
            let seen = w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false);
            if std::mem::replace(&mut v.now().seen, seen) != seen { v.send("seen", &[json!(seen)]); if !seen { free(&v) } }
            let due = { let mut s = v.now(); let due = s.moved.is_some_and(|t| t.elapsed() > Duration::from_millis(400)); if due { s.moved = None } due };
            if due { remember(&v) }
        }
    }
}

// ---- where a phone's window was, for each phone and each way that it is held ----

/// Only what the person did counts, not the fitting of the program itself.
fn remember(v: &View) {
    { let s = v.now(); if !s.live || s.phone.is_none() || s.shape.is_empty() || s.mini.is_some() { return } }
    if v.whole() || v.win().is_minimized().unwrap_or(false) { return }
    let b = v.bounds();
    let s = v.now();
    if s.ours.is_some_and(|(_, o)| b.near(o)) { return }
    let Some(key) = s.place.as_ref().map(|p| format!("{p}|{}", s.shape)) else { return };
    let (mut kept, low) = (Rect { w: b.w - s.side.0, h: b.h - s.side.1, ..b }, s.low); // the toolbar's size and side can change
    drop(s);
    if low > 0. { // the terminal's room is not the phone's
        let Some(was) = k().settings.lock().unwrap().get("places").and_then(|p| Rect::of(p.get(&key)?)) else { return };
        (kept.w, kept.h) = (was.w, was.h);
    }
    let kept = kept.json();
    k().change(|m| { let p = m.entry("places").or_insert_with(|| json!({})); if !p.is_object() { *p = json!({}) } p[key] = kept; });
}
/// The remembered place, unless its display is gone.
fn placed(v: &View) -> Option<Rect> {
    let (keys, side) = { let s = v.now(); ([s.place.clone(), s.phone.clone()].map(|p| p.map(|p| format!("{p}|{}", s.shape))), s.side) };
    let b = { let s = k().settings.lock().unwrap(); keys.iter().flatten().find_map(|key| Rect::of(s.get("places")?.get(key)?)) }?; // the second: as it was kept before
    let a = v.area(b);
    if !((b.x + b.w).min(a.x + a.w) - b.x.max(a.x) > 80. && b.y >= a.y - 20. && b.y < a.y + a.h - 60.) { return None }
    let (mut n, low) = (Rect { w: (b.w + side.0).max(v.now().low), h: b.h + side.1, ..b }, a.y + a.h);
    // a terminal under the phone: what was in sight stays in sight
    if side.1 > 0. && b.y + b.h <= low && n.y + n.h > low { n.h = n.h.min(a.h); n.y = low - n.h }
    Some(n)
}

/// Fits the window around a w×h picture plus the toolbar; without a picture, the home size.
/// The place that this phone's window had before goes first, unless `anew` asks for the picture's own size.
pub fn fit(v: &View, w: f64, h: f64, side: (f64, f64), anew: bool, room: &Value) {
    let shape = if w > 0. && h > 0. { if w > h { "wide" } else { "tall" } } else { "" };
    let mini = { let mut s = v.now(); s.side = side; s.shape = shape; s.low = room["low"].as_f64().unwrap_or(0.); /* a terminal under the phone: not narrower than this */ s.mini.is_some() };
    if mini { if !shape.is_empty() { small(v, w, h) } return }
    if v.whole() { return }
    if !shape.is_empty() {
        if anew {
            let keys = { let s = v.now(); [s.place.clone(), s.phone.clone()] };
            k().change(|m| if let Some(p) = m.get_mut("places").and_then(Value::as_object_mut) { for key in keys.iter().flatten() { p.shift_remove(&format!("{key}|{shape}")); } });
        }
        if let Some(b) = placed(v) { return v.place(b) }
    }
    let low = v.now().low;
    let b = v.bounds();
    let a = v.area(b);
    let (mut cw, mut ch) = (820., 640.);
    if !shape.is_empty() {
        let (dw, dh) = v.chrome();
        let dh = dh + if v.inset { TOP } else { 0. };
        let r = |n: &str| room[n].as_f64().unwrap_or(0.); // what a frame around the picture takes, see frame.js
        let (max_w, max_h) = (a.w * 0.92 - dw - side.0, a.h * if low > 0. { 0.98 } else { 0.9 } - dh - side.1);
        let f = ((max_w - 2. * r("m")) / (w * (1. + r("ax")))).min((max_h - 2. * r("m")) / (h + r("ay") * w)).min(1.);
        cw = ((w * f * (1. + r("ax")) + 2. * r("m")).round() + side.0).max(low) + dw;
        ch = ((h + r("ay") * w) * f + 2. * r("m")).round() + side.1 + dh;
    }
    let (x, y) = ((b.x + (b.w - cw) / 2.).round(), (b.y + (b.h - ch) / 2.).round());
    v.place(Rect { x: x.min(a.x + a.w - cw).max(a.x), y: y.min(a.y + a.h - ch).max(a.y), w: cw, h: ch });
}

// ---- a small window over everything else, and all windows side by side ----

fn small(v: &View, w: f64, h: f64) {
    let (f, (dw, dh)) = (v.bounds(), v.chrome());
    let (a, z) = (v.area(f), 420. / w.max(h));
    let (nw, nh) = ((w * z).round() + dw, (h * z).round() + dh);
    let was = v.now().mini.as_mut().is_some_and(|m| std::mem::replace(&mut m.set, true));
    let (right, low) = (a.x + a.w - nw, a.y + a.h - nh);
    v.place(if was { Rect { x: f.x.min(right), y: f.y.min(low), w: nw, h: nh } } else { Rect { x: right - 24., y: low - 24., w: nw, h: nh } });
}
pub fn mini(v: &View, on: bool, w: f64, h: f64) -> bool {
    if on == v.now().mini.is_some() { return on }
    let win = v.win();
    if on {
        if win.is_fullscreen().unwrap_or(false) { let _ = win.set_fullscreen(false); }
        if win.is_maximized().unwrap_or(false) { let _ = win.unmaximize(); }
        let back = v.bounds();
        v.now().mini = Some(Mini { back, set: false });
        let _ = win.set_min_size(Some(LogicalSize::new(120., 120.)));
        let _ = win.set_always_on_top(true);
        let _ = win.set_visible_on_all_workspaces(true);
        if w > 0. && h > 0. { small(v, w, h) }
    } else {
        let Some(m) = v.now().mini.take() else { return on };
        let _ = win.set_min_size(Some(LogicalSize::new(300., 320.)));
        let _ = win.set_always_on_top(k().is("pinned"));
        let _ = win.set_visible_on_all_workspaces(false);
        v.place(m.back);
    }
    on
}
pub fn is_mini(v: &View) -> bool { v.now().mini.is_some() }

/// Rows and columns with the most room for pictures of the shape w×h.
fn grid(n: usize, a: Rect, w: f64, h: f64) -> (usize, usize) {
    let k = |c: usize| (a.w / c as f64 / w).min(a.h / n.div_ceil(c) as f64 / h);
    let cols = (1..=n).rev().max_by(|x, y| k(*x).total_cmp(&k(*y))).unwrap_or(1); // the fewest columns among equals
    (cols, n.div_ceil(cols))
}
pub fn tile() -> usize {
    let mut l: Vec<_> = all().into_iter().filter(|v| { let s = v.now(); s.live && s.mini.is_none() }).collect();
    l.retain(|v| !v.win().is_fullscreen().unwrap_or(false));
    l.sort_by_key(|v| v.n);
    if l.len() < 2 { return l.len() }
    let a = l[0].area(l[0].bounds());
    let wide = l.iter().filter(|v| v.now().shape == "wide").count() * 2 > l.len();
    let (cols, rows) = if wide { grid(l.len(), a, 2., 1.) } else { grid(l.len(), a, 1., 2.) };
    let (w, h) = ((a.w / cols as f64).floor(), (a.h / rows as f64).floor());
    for (i, v) in l.iter().enumerate() {
        if v.win().is_minimized().unwrap_or(false) { let _ = v.win().unminimize(); }
        if v.win().is_maximized().unwrap_or(false) { let _ = v.win().unmaximize(); }
        v.place(Rect { x: a.x + (i % cols) as f64 * w, y: a.y + (i / cols) as f64 * h, w, h });
        let _ = v.win().set_focus();
    }
    l.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grids() {
        let a = Rect { x: 0., y: 0., w: 1600., h: 900. };
        assert_eq!(grid(2, a, 1., 2.), (2, 1));
        assert_eq!(grid(4, a, 1., 2.), (4, 1));
        assert_eq!(grid(4, a, 2., 1.), (2, 2));
        assert_eq!(grid(1, a, 1., 2.), (1, 1));
    }
}
