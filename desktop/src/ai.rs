//! AI control: a door for `krajok-core mcp` while the user allows it, and its entry in the AI programs' own settings.
use serde_json::{Map, Value, json};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

fn text(e: impl std::fmt::Display) -> String { e.to_string() }

/// Answers one line of JSON per connection. Its port and token are in a file that only this user can read.
pub struct Door { file: PathBuf, port: u16, shut: Arc<AtomicBool> }
impl Door {
    pub fn open(file: PathBuf, run: impl Fn(Value) -> Value + Send + Sync + 'static) -> Result<Door, String> {
        let l = TcpListener::bind("127.0.0.1:0").map_err(text)?;
        let port = l.local_addr().map_err(text)?.port();
        let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        if let Some(d) = file.parent() { fs::create_dir_all(d).map_err(text)? }
        let _ = fs::remove_file(&file);
        private(&file, json!({ "port": port, "token": token }).to_string().as_bytes(), 0o600).map_err(text)?;
        let shut = Arc::new(AtomicBool::new(false));
        let (s, run) = (shut.clone(), Arc::new(run));
        std::thread::spawn(move || for c in l.incoming() {
            if s.load(Ordering::SeqCst) { return }
            let Ok(c) = c else { continue };
            let (s, run, token) = (s.clone(), run.clone(), token.clone());
            std::thread::spawn(move || answer(c, &token, &s, &*run));
        });
        Ok(Door { file, port, shut })
    }
}
impl Drop for Door {
    fn drop(&mut self) {
        self.shut.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port)); // wakes the listener, which then ends
        let _ = fs::remove_file(&self.file);
    }
}
fn answer(mut c: TcpStream, token: &str, shut: &AtomicBool, run: &dyn Fn(Value) -> Value) -> Option<()> {
    c.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    let mut line = String::new();
    BufReader::new(c.try_clone().ok()?.take(100_000)).read_line(&mut line).ok()?;
    let q: Value = serde_json::from_str(line.strip_suffix('\n')?).ok()?;
    if q["token"] != token || shut.load(Ordering::SeqCst) { return None }
    writeln!(c, "{}", run(q)).ok()
}
/// Asks the door behind `file`.
pub fn ask(file: &Path, mut q: Value) -> Result<String, String> {
    let at: Value = serde_json::from_slice(&fs::read(file).map_err(text)?).map_err(text)?;
    q["token"] = at["token"].clone();
    let mut c = TcpStream::connect(("127.0.0.1", at["port"].as_u64().unwrap_or(0) as u16)).map_err(text)?;
    writeln!(c, "{q}").map_err(text)?;
    let mut r = String::new();
    c.read_to_string(&mut r).map_err(text)?;
    Ok(r)
}

fn private(f: &Path, data: &[u8], _mode: u32) -> std::io::Result<()> {
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, _mode);
    o.open(f)?.write_all(data)
}

// ---- the programs that can use it ----

fn read(f: &Path) -> Result<String, String> {
    match fs::read_to_string(f) { Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()), r => r.map_err(text) }
}
fn beside(f: &Path, end: &str) -> PathBuf { let mut s = f.as_os_str().to_owned(); s.push(end); s.into() }
/// Whole or not at all, with the old file kept beside it the first time.
fn write(f: &Path, t: &str) -> Result<(), String> {
    #[allow(unused_mut)]
    let (mut f, mut mode) = (f.to_path_buf(), 0o600);
    if let Some(d) = f.parent() { fs::create_dir_all(d).map_err(text)? }
    match fs::canonicalize(&f) {
        Ok(real) => {
            f = real;
            #[cfg(unix)]
            { mode = std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&f).map_err(text)?.permissions()) & 0o777; }
            let old = beside(&f, ".krajok-backup");
            if !old.exists() { fs::copy(&f, old).map_err(text)?; }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(text(e)),
    }
    let new = beside(&f, ".krajok-new");
    private(&new, t.as_bytes(), mode).and_then(|()| fs::rename(&new, &f)).map_err(text)
}

#[derive(Clone, Copy)]
enum As { Json, Jsonc, Toml }
fn object(t: &str) -> Result<Map<String, Value>, String> {
    let t = t.trim();
    match serde_json::from_str(if t.is_empty() { "{}" } else { t }).map_err(text)? { Value::Object(o) => Ok(o), _ => Err("not an object".into()) }
}
fn pretty(o: Map<String, Value>) -> String { serde_json::to_string_pretty(&o).unwrap_or_default() + "\n" }

// JSON with comments, which people keep in Kiro's file: only our own entry is written, every other character stays.
/// The end of the string that begins at `i`.
fn quoted(s: &[u8], mut i: usize) -> usize { i += 1; while i < s.len() && s[i] != b'"' { i += if s[i] == b'\\' { 2 } else { 1 } } (i + 1).min(s.len()) }
fn past(s: &[u8], mut i: usize) -> usize { while s.get(i).is_some_and(u8::is_ascii_whitespace) { i += 1 } i }
/// The same length without comments.
fn bare(t: &str) -> String {
    let (mut s, mut i) = (t.as_bytes().to_vec(), 0);
    while i < s.len() {
        let end = if s[i] == b'"' { i = quoted(&s, i); continue }
            else if s[i..].starts_with(b"//") { s[i..].iter().position(|c| *c == b'\n').map_or(s.len(), |n| i + n) }
            else if s[i..].starts_with(b"/*") { match s[i + 2..].windows(2).position(|w| w == b"*/") { Some(n) => i + n + 4, None => return t.into() } }
            else { i += 1; continue };
        for c in &mut s[i..end] { if *c != b'\n' { *c = b' ' } }
        i = end;
    }
    String::from_utf8(s).unwrap_or_else(|_| t.into())
}
/// And without the commas that JSON does not allow.
fn commented(t: &str) -> Result<Map<String, Value>, String> {
    let (mut s, mut i) = (bare(t).into_bytes(), 0);
    while i < s.len() {
        if s[i] == b'"' { i = quoted(&s, i); continue }
        if s[i] == b',' && matches!(s.get(past(&s, i + 1)), Some(b'}' | b']')) { s[i] = b' ' }
        i += 1;
    }
    object(&String::from_utf8(s).map_err(text)?)
}
/// Where an entry of an object is, and the commas on both sides of it.
struct Entry { key: usize, at: usize, end: usize, before: Option<usize>, comma: Option<usize> }
/// The entry `name` of the object that begins at `i`, in a text that `commented` could read.
fn entry(s: &str, i: usize, name: &str) -> Option<Entry> {
    let b = s.as_bytes();
    let (mut i, mut before, mut hit) = (past(b, i + 1), None, None);
    while i < b.len() && b[i] != b'}' {
        let (key, e) = (i, quoted(b, i));
        let at = past(b, past(b, e) + 1);
        let (mut j, mut deep) = (at, 0);
        loop {
            match b.get(j)? { b'"' => j = quoted(b, j), c => { match c { b'{' | b'[' => deep += 1, b'}' | b']' => deep -= 1, _ => {} } j += 1 } }
            if deep == 0 && b.get(j).is_none_or(|c| c.is_ascii_whitespace() || matches!(c, b',' | b'}')) { break }
        }
        let c = past(b, j);
        let comma = (b.get(c) == Some(&b',')).then_some(c);
        if serde_json::from_str::<String>(&s[key..e]).is_ok_and(|k| k == name) { hit = Some(Entry { key, at, end: j, before, comma }) }
        if comma.is_none() { break }
        before = comma;
        i = past(b, c + 1);
    }
    hit
}
/// The list of programs, and our entry in it.
fn servers(s: &str) -> Result<(Option<Entry>, Option<Entry>), String> {
    let Some(m) = entry(s, s.find('{').unwrap_or(0), "mcpServers") else { return Ok((None, None)) };
    if s.as_bytes().get(m.at) != Some(&b'{') { return Err("mcpServers is not an object".into()) }
    let ours = entry(s, m.at, "krajok");
    Ok((Some(m), ours))
}
fn put_commented(t: &str, cmd: &str, args: &[&str]) -> Result<String, String> {
    let o = commented(t)?;
    if t.trim().is_empty() { return As::Json.put(t, cmd, args) }
    let s = bare(t);
    let body = |v: &Value| serde_json::to_string_pretty(v).unwrap_or_default().replace('\n', "\n    ");
    let into = |i: usize, new: String, end: &str| format!("{}{new}{}{}", &t[..=i], if s.as_bytes().get(past(s.as_bytes(), i + 1)) == Some(&b'}') { end } else { "," }, &t[i + 1..]);
    let (m, ours) = servers(&s)?;
    if let Some(e) = ours {
        // what the user allowed in Kiro (autoApprove, disabled) stays with it
        let mut v = o["mcpServers"]["krajok"].clone();
        if !v.is_object() { v = json!({}) }
        v["command"] = json!(cmd); v["args"] = json!(args);
        return Ok(format!("{}{}{}", &t[..e.at], body(&v), &t[e.end..]));
    }
    let e = format!("\n    \"krajok\": {}", body(&json!({ "command": cmd, "args": args })));
    Ok(match m { Some(m) => into(m.at, e, "\n  "), None => into(s.find('{').unwrap_or(0), format!("\n  \"mcpServers\": {{{e}\n  }}"), "\n") })
}
fn drop_commented(t: &str) -> Result<String, String> {
    commented(t)?;
    let Some(e) = servers(&bare(t))?.1 else { return Ok(t.into()) };
    let (mut a, b) = (e.key, e.comma.map_or(e.end, |c| c + 1));
    let blank = |s: &str| s.bytes().all(|c| matches!(c, b' ' | b'\t' | b'\r'));
    if let Some(n) = t[..a].rfind('\n') { if blank(&t[n + 1..a]) && blank(t[b..].split('\n').next().unwrap_or("")) { a = n } } // its lines whole
    let mut out = t[..a].to_string();
    if let (None, Some(c)) = (e.comma, e.before) { out.remove(c); }
    Ok(out + &t[b..])
}
fn body(cmd: &str, args: &[&str]) -> String { format!("[mcp_servers.krajok]\ncommand = {}\nargs = {}\n", json!(cmd), json!(args)) }
/// Without our own table and those under it, each up to the next table; and whether there was one.
fn without(t: &str) -> (String, bool) {
    let (mut out, mut ours, mut had) = (Vec::new(), false, false);
    for l in t.split('\n') {
        let s = l.trim_start_matches([' ', '\t']);
        if s.starts_with('[') { ours = s.starts_with("[mcp_servers.krajok]") || s.starts_with("[mcp_servers.krajok."); had |= ours; }
        if !ours { out.push(l) }
    }
    if !had { return (t.to_string(), false) }
    let s = out.join("\n");
    let s = s.trim_end();
    (if s.is_empty() { String::new() } else { format!("{s}\n") }, true)
}
impl As {
    fn object(self, t: &str) -> Result<Map<String, Value>, String> { if matches!(self, As::Jsonc) { commented(t) } else { object(t) } }
    fn state(self, t: &str, cmd: &str, args: &[&str]) -> Result<&'static str, String> {
        Ok(match self {
            As::Json | As::Jsonc => { let o = self.object(t)?; match o.get("mcpServers").and_then(|m| m.get("krajok")).filter(|e| !e.is_null()) { None => "off", Some(e) if e["command"] == cmd && e["args"] == json!(args) => "on", _ => "old" } }
            As::Toml => if !without(t).1 { "off" } else if t.contains(&body(cmd, args)) { "on" } else { "old" },
        })
    }
    /// The program that our entry starts.
    fn command(self, t: &str) -> Option<String> {
        match self {
            As::Json | As::Jsonc => self.object(t).ok()?.get("mcpServers")?.get("krajok")?.get("command")?.as_str().map(String::from),
            As::Toml => t.split('\n').skip_while(|l| l.trim() != "[mcp_servers.krajok]").skip(1).take_while(|l| !l.trim_start().starts_with('['))
                .find_map(|l| serde_json::from_str(l.trim().strip_prefix("command")?.trim_start().strip_prefix('=')?.trim()).ok()),
        }
    }
    fn put(self, t: &str, cmd: &str, args: &[&str]) -> Result<String, String> {
        match self {
            As::Json => {
                let mut o = object(t)?;
                let m = o.entry("mcpServers").or_insert_with(|| json!({}));
                if !m.is_object() { *m = json!({}) }
                m["krajok"] = json!({ "command": cmd, "args": args });
                Ok(pretty(o))
            }
            As::Jsonc => put_commented(t, cmd, args),
            As::Toml => {
                if t.lines().any(|l| l.trim_start_matches([' ', '\t']).strip_prefix("mcp_servers").is_some_and(|r| r.trim_start_matches([' ', '\t']).starts_with('='))) { return Err("config.toml เขียน mcp_servers แบบบรรทัดเดียว เพิ่มเองไม่ได้".into()) }
                let t = without(t).0;
                let t = t.trim_end();
                Ok(if t.is_empty() { body(cmd, args) } else { format!("{t}\n\n{}", body(cmd, args)) })
            }
        }
    }
    fn drop(self, t: &str) -> Result<String, String> {
        match self {
            As::Json => { let mut o = object(t)?; if let Some(m) = o.get_mut("mcpServers").and_then(Value::as_object_mut) { m.shift_remove("krajok"); } Ok(pretty(o)) }
            As::Jsonc => drop_commented(t),
            As::Toml => Ok(without(t).0),
        }
    }
}

pub struct Client { name: &'static str, file: PathBuf, as_: As }
/// Only programs that are here.
pub fn clients(home: &Path) -> Vec<Client> {
    let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let desk = if cfg!(target_os = "macos") { vec![home.join("Library/Application Support/Claude")] }
        else if cfg!(windows) { vec![env("LOCALAPPDATA").unwrap_or_default().join("Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude"), env("APPDATA").unwrap_or_default().join("Claude")] }
        else { vec![home.join(".config/Claude")] };
    let dir = desk.iter().find(|d| d.exists()).unwrap_or(&desk[0]).clone();
    let (codex, code, kiro) = (env("CODEX_HOME").unwrap_or_else(|| home.join(".codex")), home.join(".claude.json"), env("KIRO_HOME").unwrap_or_else(|| home.join(".kiro")));
    [("Claude Desktop", dir.join("claude_desktop_config.json"), dir, As::Json), ("Claude Code", code.clone(), code, As::Json), ("Codex", codex.join("config.toml"), codex, As::Toml),
        ("Kiro", kiro.join("settings/mcp.json"), kiro, As::Jsonc)] // the IDE and the CLI
        .into_iter().filter(|c| c.2.exists()).map(|(name, file, _, as_)| Client { name, file, as_ }).collect()
}
/// It starts a Kajok that was moved or deleted.
pub fn gone(c: &Client) -> bool { read(&c.file).ok().and_then(|t| c.as_.command(&t)).is_some_and(|p| Path::new(&p).is_absolute() && !Path::new(&p).exists()) }
pub fn status(list: &[Client], cmd: &str, args: &[&str]) -> Value {
    list.iter().map(|c| match read(&c.file).and_then(|t| c.as_.state(&t, cmd, args)) { Ok(s) => json!({ "name": c.name, "state": s, "gone": s == "old" && gone(c) }), Err(e) => json!({ "name": c.name, "state": "bad", "why": e }) }).collect()
}
fn change(list: &[Client], f: impl Fn(As, &str) -> Result<String, String>) -> Value {
    list.iter().filter_map(|c| { let old = match read(&c.file) { Ok(t) => t, Err(e) => return Some(json!(format!("{}: {e}", c.name))) }; f(c.as_, &old).and_then(|t| if t == old { Ok(()) } else { write(&c.file, &t) }).err().map(|e| json!(format!("{}: {e}", c.name))) }).collect()
}
pub fn install(list: &[Client], cmd: &str, args: &[&str]) -> Value { change(list, |a, t| if a.state(t, cmd, args)? == "on" { Ok(t.into()) } else { a.put(t, cmd, args) }) }
pub fn remove(list: &[Client]) -> Value { change(list, |a, t| if a.state(t, "", &[])? == "off" { Ok(t.into()) } else { a.drop(t) }) }

#[cfg(test)]
mod tests {
    use super::*;
    /// Nothing else in those files may change.
    #[test]
    fn settings_of_other_programs() {
        let h = std::env::temp_dir().join(format!("kajokai-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&h).unwrap();
        let claude = json!({ "z": 1, "big": [1, { "a": "ก" }], "mcpServers": { "other": { "command": "x" } } });
        let code = "model = \"x\"\n\n[mcp_servers.other]\ncommand = \"y\"\n\n[mcp_servers.krajok]\ncommand = \"/old\"\n[mcp_servers.krajok.env]\nA = \"[1]\"\n\n[tui]\na = 1 # keep\n";
        fs::write(h.join("c.json"), claude.to_string()).unwrap();
        fs::write(h.join("c.toml"), code).unwrap();
        let l = [Client { name: "J", file: h.join("c.json"), as_: As::Json }, Client { name: "T", file: h.join("c.toml"), as_: As::Toml }];
        let (cmd, args) = ("/Applications/Kra\"jok.app/core", ["mcp", "/a b/mcp.json"]);
        let st = || status(&l, cmd, &args).as_array().unwrap().iter().map(|s| s["state"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(st(), ["off", "old"]);
        assert_eq!((gone(&l[0]), gone(&l[1])), (false, cfg!(unix))); // "/old" is no whole path on Windows
        let here = std::env::current_exe().unwrap();
        for c in &l { let t = c.as_.put("", here.to_str().unwrap(), &args).unwrap(); assert_eq!(c.as_.command(&t).as_deref(), here.to_str()); }
        assert_eq!(install(&l, cmd, &args), json!([]));
        assert_eq!(st(), ["on", "on"]);
        assert_eq!(fs::read_to_string(h.join("c.toml")).unwrap(), format!("model = \"x\"\n\n[mcp_servers.other]\ncommand = \"y\"\n\n[tui]\na = 1 # keep\n\n{}", body(cmd, &args)));
        assert_eq!(remove(&l), json!([]));
        assert_eq!(st(), ["off", "off"]);
        let back = fs::read_to_string(h.join("c.json")).unwrap();
        assert_eq!(back, serde_json::to_string_pretty(&claude).unwrap() + "\n"); // the order too
        // a link stays one, and nobody else gets to read the file; a folder that is not there is made
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(h.join("c.json"), fs::Permissions::from_mode(0o600)).unwrap();
            std::os::unix::fs::symlink(h.join("c.json"), h.join("link.json")).unwrap();
            assert_eq!(install(&[Client { name: "L", file: h.join("link.json"), as_: As::Json }], cmd, &args), json!([]));
            assert!(fs::symlink_metadata(h.join("link.json")).unwrap().is_symlink());
            assert_eq!(fs::metadata(h.join("c.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let new = [Client { name: "K", file: h.join("settings/mcp.json"), as_: As::Jsonc }];
        assert_eq!((install(&new, cmd, &args), status(&new, cmd, &args)[0]["state"].clone()), (json!([]), json!("on")));
        fs::write(h.join("c.json"), "{ broken").unwrap();
        assert_eq!(install(&l, cmd, &args).as_array().unwrap().len(), 1);
        assert_eq!(fs::read_to_string(h.join("c.json")).unwrap(), "{ broken");
        fs::remove_dir_all(h).unwrap();
    }
    #[test]
    fn a_file_with_comments() {
        let (cmd, args, a) = ("/K\"/core", ["mcp", "/a b/mcp.json"], As::Jsonc);
        let cases: Vec<String> = serde_json::from_str(include_str!("jsonc.json")).unwrap();
        for t in &cases {
            let on = a.put(t, cmd, &args).unwrap();
            assert_eq!(a.state(&on, cmd, &args).unwrap(), "on", "{on}");
            assert_eq!(a.command(&on).as_deref(), Some(cmd));
            let (mut was, mut is) = (commented(t).unwrap(), commented(&on).unwrap());
            for o in [&mut was, &mut is] { if let Some(m) = o.get_mut("mcpServers").and_then(Value::as_object_mut) { m.shift_remove("krajok"); if m.is_empty() { o.shift_remove("mcpServers"); } } }
            assert_eq!(was, is, "{on}");
            let off = a.drop(&on).unwrap();
            assert_eq!(a.state(&off, cmd, &args).unwrap(), "off", "{off}");
            for s in [&on, &off] { assert_eq!(s.matches("keep").count(), t.matches("keep").count(), "{s}") }
        }
        let t = &cases[0];
        assert_eq!(&a.drop(&a.put(t, cmd, &args).unwrap()).unwrap(), t); // back to the very same text
        let old = commented(&a.put(&cases[1], cmd, &args).unwrap()).unwrap();
        assert_eq!(old["mcpServers"]["krajok"]["autoApprove"], json!(["screenshot"]));
        for bad in ["{ broken", "{\"mcpServers\": []}", "[]", "{} /* open"] { assert!(a.put(bad, cmd, &args).is_err(), "{bad}") }
    }
    #[test]
    fn the_door() {
        let h = std::env::temp_dir().join(format!("kajokdoor-{}", uuid::Uuid::new_v4()));
        let f = h.join("mcp.json");
        let d = Door::open(f.clone(), |q| json!({ "text": q["tool"] })).unwrap();
        assert_eq!(ask(&f, json!({ "tool": "a" })).unwrap(), "{\"text\":\"a\"}\n");
        let mut c = TcpStream::connect(("127.0.0.1", d.port)).unwrap();
        writeln!(c, "{{\"token\":\"no\",\"tool\":\"a\"}}").unwrap();
        let mut r = String::new();
        c.read_to_string(&mut r).unwrap();
        assert_eq!(r, "");
        drop(d);
        assert!(!f.exists());
        fs::remove_dir_all(h).unwrap();
    }
}
