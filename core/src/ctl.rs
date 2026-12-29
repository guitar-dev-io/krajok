//! `krajok-core ctl <command>`: uses the phones that are open in Kajok from a script. The same door as an AI's (mcp.rs),
//! with the same tools and under the same switch in the settings: no ADB command and no port gets through it.

use crate::mcp;
use serde_json::{Value, json};
use std::{ffi::OsString, io::{IsTerminal, Write}, path::PathBuf};

const HELP: &str = "\
Usage: krajok-core ctl [--phone ID] [--json] COMMAND

  devices                      the phones on this computer
  connect ID                   open a phone in Kajok
  screenshot [FILE]            save the screen as a JPEG (screenshot.jpg); - writes it to the output
  screen                       the texts and buttons on the screen, with their places (Android)
  tap X Y [MS]                 tap a point, in pixels of the screenshot; MS makes it a long press
  swipe X1 Y1 X2 Y2 [MS]       drag a finger
  type TEXT                    type into the field that has the focus
  press BUTTON                 home, back, switcher, lock, volumeUp, volumeDown, enter or backspace
  apps [WORD]                  the installed apps
  open ID                      start an app

Kajok has to be open, with control by AI and scripts allowed in its settings.
--phone is needed only while several phones are open. --json prints the answer as JSON.
Exit code: 0 done, 1 it could not be done, 2 wrong usage.";

#[derive(Debug, PartialEq)]
struct Job { tool: &'static str, args: Value, json: bool, file: Option<String> }

fn parse(argv: &[String]) -> Result<Job, String> {
    let (mut phone, mut json, mut w) = (None, false, Vec::<&str>::new());
    let mut i = argv.iter();
    let mut plain = false; // after `--`, and for the text of `type`, a dash is only a dash
    while let Some(a) = i.next() {
        match a.as_str() {
            "--" if !plain => plain = true,
            "--phone" if !plain => phone = Some(i.next().ok_or("--phone needs an id")?.clone()),
            "--json" if !plain => json = true,
            a if !plain && w.is_empty() && a.starts_with('-') => return Err(format!("unknown option {a}")),
            a => { w.push(a); if w == ["type"] { plain = i.as_slice().first().is_some_and(|n| n != "--" && n != "--phone" && n != "--json") } }
        }
    }
    let Some((&cmd, w)) = w.split_first() else { return Err("no command".into()) };
    let n = |k: &str, min: usize, max: usize| if w.len() < min || w.len() > max { Err(format!("{cmd} needs {k}")) } else { Ok(()) };
    let num = |i: usize| w[i].parse::<f64>().ok().filter(|v| v.is_finite()).ok_or_else(|| format!("{} is not a number", w[i]));
    let mut file = None;
    let (tool, mut args) = match cmd {
        "devices" => { n("nothing else", 0, 0)?; ("list_phones", json!({})) }
        "connect" => { n("the ID of a phone", 1, 1)?; phone = Some(w[0].into()); ("connect_phone", json!({})) }
        "screenshot" => { n("one FILE at most", 0, 1)?; file = Some(w.first().unwrap_or(&"screenshot.jpg").to_string()); ("screenshot", json!({})) }
        "screen" => { n("nothing else", 0, 0)?; ("read_screen", json!({})) }
        "tap" => { n("X Y [MS]", 2, 3)?; let mut a = json!({ "x": num(0)?, "y": num(1)? }); if w.len() > 2 { a["hold_ms"] = num(2)?.into() } ("tap", a) }
        "swipe" => { n("X1 Y1 X2 Y2 [MS]", 4, 5)?; let mut a = json!({ "x1": num(0)?, "y1": num(1)?, "x2": num(2)?, "y2": num(3)? }); if w.len() > 4 { a["ms"] = num(4)?.into() } ("swipe", a) }
        "type" => { n("one TEXT, in quotes if it has spaces", 1, 1)?; ("type_text", json!({ "text": w[0] })) }
        "press" => {
            n("one BUTTON", 1, 1)?;
            if !mcp::BUTTONS.contains(&w[0]) { return Err(format!("no button {}: {}", w[0], mcp::BUTTONS.join(", "))) }
            ("press_button", json!({ "button": w[0] }))
        }
        "apps" => { n("one WORD at most", 0, 1)?; ("list_apps", json!({ "find": w.first().unwrap_or(&"") })) }
        "open" => { n("the ID of an app", 1, 1)?; ("open_app", json!({ "id": w[0] })) }
        c => return Err(format!("unknown command {c}")),
    };
    if let Some(p) = phone.filter(|_| tool != "list_phones") { args["phone"] = p.into() }
    Ok(Job { tool, args, json, file })
}

/// Where the window writes its door: the folder of its data, which the desktop program takes from Tauri.
fn door() -> Option<PathBuf> {
    let var = |v: &str| std::env::var_os(v).filter(|v| !v.is_empty()).map(PathBuf::from);
    let dir = var("KRAJOK_USERDATA").or_else(|| Some(if cfg!(windows) { var("APPDATA")? } else if cfg!(target_os = "macos") { var("HOME")?.join("Library/Application Support") } else { var("XDG_DATA_HOME").or_else(|| Some(var("HOME")?.join(".local/share")))? }.join("Krajok Tauri")))?;
    Some(dir.join("mcp.json"))
}

/// The picture comes as base64 with its padding.
fn unbase64(s: &str) -> Option<Vec<u8>> {
    let (mut out, mut bits, mut n) = (Vec::with_capacity(s.len() / 4 * 3), 0u32, 0);
    for c in s.trim_end_matches('=').bytes() {
        let v = match c { b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52, b'+' => 62, b'/' => 63, _ => return None };
        (bits, n) = (bits << 6 | v as u32, n + 6);
        if n >= 8 { n -= 8; out.push((bits >> n) as u8); bits &= (1 << n) - 1 }
    }
    Some(out)
}

/// A phone in each line: id, name, system, and what is with it.
fn phones(text: &str) -> String {
    let Ok(Value::Array(l)) = serde_json::from_str(text) else { return text.into() };
    l.iter().map(|p| { let s = |k: &str| p[k].as_str().unwrap_or_default().replace(['\t', '\n'], " ");
        format!("{}\t{}\t{}\t{}", s("id"), s("name"), s("system"), if p["open"] == true { "open" } else if p["allowed"] == false { "not allowed yet" } else { "-" }) }).collect::<Vec<_>>().join("\n")
}

fn act(j: &Job) -> Result<(), String> {
    let r = mcp::ask(&door().ok_or("The folder of Kajok was not found")?, j.tool, &j.args).map_err(|e| e.replace("AI control is off. Ask the user to open Kajok and to turn on AI control in its settings", "control by scripts is off. Open Kajok, and allow it in Settings → AI"))?;
    if let Some(e) = r["error"].as_str() { return Err(e.into()) }
    let (mut out, text) = (std::io::stdout().lock(), r["text"].as_str().unwrap_or("Done"));
    let io = |e: std::io::Error| e.to_string();
    let mut said = if j.tool == "list_phones" && !j.json { phones(text) } else { text.into() };
    if let Some(f) = &j.file {
        let jpeg = r["image"].as_str().and_then(unbase64).ok_or("There is no picture in the answer")?;
        if f == "-" {
            if out.is_terminal() { return Err("The picture is not text: send it to a file or a program".into()) }
            return out.write_all(&jpeg).and_then(|()| out.flush()).map_err(io)
        }
        std::fs::write(f, jpeg).map_err(|e| format!("{f}: {e}"))?;
        said = if j.json { json!({ "file": f, "size": text }).to_string() } else { format!("{f} {text}") };
    } else if j.json && j.tool != "list_phones" { said = json!({ "text": text }).to_string() }
    if said.is_empty() { return Ok(()) }
    writeln!(out, "{said}").map_err(io)
}

pub fn run(argv: impl Iterator<Item = OsString>) -> i32 {
    let argv: Vec<String> = argv.map(|a| a.to_string_lossy().into_owned()).collect();
    if argv.is_empty() || matches!(argv[0].as_str(), "help" | "--help" | "-h") { println!("{HELP}"); return if argv.is_empty() { 2 } else { 0 } }
    let j = match parse(&argv) { Ok(j) => j, Err(e) => { eprintln!("{e}\n\n{HELP}"); return 2 } };
    match act(&j) { Ok(()) => 0, Err(e) => { eprintln!("{e}"); 1 } }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn p(a: &[&str]) -> Result<(&'static str, Value), String> { parse(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>()).map(|j| (j.tool, j.args)) }
    #[test]
    fn commands() {
        assert_eq!(p(&["devices"]).unwrap(), ("list_phones", json!({})));
        assert_eq!(p(&["--phone", "adb:X", "tap", "10", "20.5"]).unwrap(), ("tap", json!({ "x": 10.0, "y": 20.5, "phone": "adb:X" })));
        assert_eq!(p(&["tap", "1", "2", "900", "--phone", "A"]).unwrap().1, json!({ "x": 1.0, "y": 2.0, "hold_ms": 900.0, "phone": "A" }));
        assert_eq!(p(&["connect", "adb:X"]).unwrap(), ("connect_phone", json!({ "phone": "adb:X" })));
        assert_eq!(p(&["type", "--json is text"]).unwrap().1, json!({ "text": "--json is text" }));
        assert_eq!(p(&["type", "--", "--json"]).unwrap().1, json!({ "text": "--json" }));
        for bad in [&["tap", "1"][..], &["tap", "a", "2"], &["tap", "NaN", "2"], &["press", "power"], &["shell", "ls"], &["type", "a", "b"], &["--x", "devices"], &["--phone"], &["devices", "x"], &["swipe", "1", "2", "3"]] { assert!(p(bad).is_err(), "{bad:?}") }
    }
    #[test]
    fn every_command_is_a_tool() {
        let all = mcp::tools();
        for c in [&["devices"][..], &["connect", "1"], &["screenshot"], &["screen"], &["tap", "1", "1", "1"], &["swipe", "1", "1", "1", "1", "1"], &["type", "a"], &["press", "home"], &["apps", "a"], &["open", "a"]] {
            let (tool, args) = p(c).unwrap();
            let t = all.as_array().unwrap().iter().find(|t| t["name"] == tool).unwrap();
            for k in args.as_object().unwrap().keys() { assert!(!t["inputSchema"]["properties"][k].is_null(), "{tool} {k}") }
            for k in t["inputSchema"]["required"].as_array().unwrap() { assert!(!args[k.as_str().unwrap()].is_null(), "{tool} {k}") }
        }
    }
    #[test]
    fn pictures_and_phones() {
        for (a, b) in [("", &b""[..]), ("TQ==", b"M"), ("TWE=", b"Ma"), ("TWFu", b"Man"), ("/9j/", &[0xff, 0xd8, 0xff])] { assert_eq!(unbase64(a).unwrap(), b) }
        assert!(unbase64("a b").is_none());
        assert_eq!(phones(r#"[{"id":"a","name":"X\tY","system":"Android 14","open":true},{"id":"b","allowed":false}]"#), "a\tX Y\tAndroid 14\topen\nb\t\t\tnot allowed yet");
    }
}
