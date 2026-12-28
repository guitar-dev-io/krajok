//! The ways of input on the command line, spelled as scrcpy spells them. They count for this run and are not saved.
//! App Mode: --start-app=<package> with -s/--serial=<serial> opens that app in a window of its own.
use serde_json::{Map, Value, json};

pub fn parse(argv: &[String]) -> Value {
    let (mut r, mut bad) = (Map::new(), Vec::<String>::new());
    let (mut pkg, mut serial) = (None::<String>, String::new());
    // the value after `=`, or else the next word, unless that is an option too
    let next = |i: &mut usize, given: Option<&str>| given.map(str::to_string).or_else(|| argv.get(*i + 1).filter(|n| !n.starts_with('-')).map(|n| { *i += 1; n.clone() }));
    let mut i = 0;
    while i < argv.len() {
        let a = argv[i].as_str();
        let (name, given) = a.split_once('=').map_or((a, None), |(n, v)| (n, Some(v)));
        match name {
            "--start-app" => {
                let v = next(&mut i, given);
                let p = v.as_deref().unwrap_or("");
                let p = p.strip_prefix('+').unwrap_or(p);
                if !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') { pkg = Some(p.into()) } else { bad.push(format!("--start-app={}", v.unwrap_or_default())) }
            }
            "--serial" | "-s" => if let Some(v) = next(&mut i, given).filter(|v| !v.is_empty()) { serial = v },
            "--mouse" | "--keyboard" | "--pointer-mode" => {
                let v = next(&mut i, given).unwrap_or_default();
                let (key, may): (_, &[&str]) = match name { "--mouse" => ("mouse", &["sdk", "uhid"]), "--keyboard" => ("keyboard", &["sdk", "uhid"]), _ => ("pointer", &["direct", "relative"]) };
                if may.contains(&v.as_str()) { r.insert(key.into(), json!(v)); } else { bad.push(format!("{name}={v}")) }
            }
            _ if a.len() > 1 && a.starts_with('-') && a[1..].chars().all(|c| c == 'M' || c == 'K') => {
                if a.contains('M') { r.insert("mouse".into(), json!("uhid")); }
                if a.contains('K') { r.insert("keyboard".into(), json!("uhid")); }
            }
            _ => {}
        }
        i += 1;
    }
    if let Some(pkg) = pkg { r.insert("app".into(), json!({ "pkg": pkg, "serial": serial })); }
    r.insert("bad".into(), json!(bad));
    Value::Object(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn p(s: &str) -> Value { parse(&s.split_whitespace().map(String::from).collect::<Vec<_>>()) }
    #[test]
    fn as_scrcpy_spells_them() {
        assert_eq!(p(""), json!({ "bad": [] }));
        assert_eq!(p("-MK"), json!({ "mouse": "uhid", "keyboard": "uhid", "bad": [] }));
        assert_eq!(p("--mouse=uhid --keyboard sdk --pointer-mode=relative"), json!({ "mouse": "uhid", "keyboard": "sdk", "pointer": "relative", "bad": [] }));
        assert_eq!(p("--mouse=aoa --keyboard"), json!({ "bad": ["--mouse=aoa", "--keyboard="] }));
        assert_eq!(p("--start-app=+jp.naver.line.android -s SER1"), json!({ "app": { "pkg": "jp.naver.line.android", "serial": "SER1" }, "bad": [] }));
        assert_eq!(p("-M -K"), json!({ "mouse": "uhid", "keyboard": "uhid", "bad": [] }));
        assert_eq!(p("/app --mousetrap=uhid -Mx -psn_0_1 --mouse --keyboard=uhid"), json!({ "keyboard": "uhid", "bad": ["--mouse="] }));
        assert_eq!(p("--pointer-mode relative --pointer-mode=uhid --mouse=direct"), json!({ "pointer": "relative", "bad": ["--pointer-mode=uhid", "--mouse=direct"] }));
        assert_eq!(p("--start-app=?line"), json!({ "bad": ["--start-app=?line"] }));
        assert_eq!(p("--start-app -s X"), json!({ "bad": ["--start-app="] }));
    }
}
