//! Which Kajok on GitHub counts as an update: the releases, also the trial ones, or what was built last from main.
//! `dev` is one release that build.yml fills again after each push to main, "Kajok dev <number of the build> (…)".
use serde_json::{Value, json};
use std::cmp::Ordering;

const PAGE: &str = "https://github.com/guitar-dev-io/krajok/releases";

/// What the settings say; anything else is the releases.
pub fn known(s: Option<&str>) -> &'static str { match s { Some("beta") => "beta", Some("dev") => "dev", _ => "stable" } }
/// Where GitHub tells of it. The latest is never a trial one, nor `dev`.
pub fn path(channel: &str) -> &'static str { match channel { "beta" => "releases?per_page=30", "dev" => "releases/tags/dev", _ => "releases/latest" } }

/// 1.6.3 < 1.6.4-rc.2 < 1.6.4-rc.10 < 1.6.4
fn order(a: &str, b: &str) -> Ordering {
    let cut = |s: &str| -> ([u64; 3], Option<String>) {
        let (n, pre) = s.split_once('-').map_or((s, None), |(n, p)| (n, Some(p.to_string())));
        let mut p = n.split('.').map(|x| x.parse().unwrap_or(0));
        ([(); 3].map(|()| p.next().unwrap_or(0)), pre)
    };
    let ((a, pa), (b, pb)) = (cut(a), cut(b));
    // a number comes before a word, as in Semantic Versioning
    let parts = |p: &str| p.split('.').map(|x| x.parse::<u64>().map_or((1, 0, x.to_string()), |n| (0, n, String::new()))).collect::<Vec<_>>();
    a.cmp(&b).then_with(|| match (pa, pb) { (None, None) => Ordering::Equal, (None, _) => Ordering::Greater, (_, None) => Ordering::Less, (Some(a), Some(b)) => parts(&a).cmp(&parts(&b)) })
}

/// The computer that asks. `build`: the number that GitHub Actions gave this program, 0 for one that was built elsewhere.
pub struct Me<'a> { pub version: &'a str, pub build: u64, pub mac: bool, pub arm: bool, pub installed: bool }

/// The file of this program in a release: the installer where that put it, or the zip. A trial has no installer, and then it is the zip too.
/// The name says Tauri because the Kajok that is out there looks for that.
fn file(rel: &Value, me: &Me) -> Option<Value> {
    let find = |end: &str| rel["assets"].as_array()?.iter().find(|a| a["name"].as_str().is_some_and(|n| n.starts_with("Kajok-Tauri-") && n.ends_with(end))).map(|a| a["browser_download_url"].clone());
    if me.mac { return find(if me.arm { "-mac-arm64.zip" } else { "-mac-x64.zip" }) }
    me.installed.then(|| find("-windows-x64.msi")).flatten().or_else(|| find("-windows-x64-portable.zip"))
}
fn version(rel: &Value) -> Option<&str> { rel["tag_name"].as_str()?.strip_prefix('v') }

/// `said`: GitHub's answer to `path`, null where there is none.
pub fn update(channel: &str, said: &Value, me: &Me) -> Value {
    let rel = match said.as_array() {
        Some(l) => l.iter().filter(|r| r["draft"] != true && version(r).is_some() && file(r, me).is_some()).max_by(|a, b| order(version(a).unwrap_or(""), version(b).unwrap_or(""))).unwrap_or(&Value::Null),
        None => said,
    };
    let (name, order, current) = if channel == "dev" {
        let n = rel["name"].as_str().and_then(|n| n.strip_prefix("Kajok dev ")?.split(' ').next()?.parse::<u64>().ok());
        (n.map(|n| format!("dev {n}")), n.map(|n| n.cmp(&me.build)), if me.build > 0 { format!("{} (build {})", me.version, me.build) } else { me.version.into() })
    } else { (version(rel).map(String::from), version(rel).map(|v| order(v, me.version)), me.version.into()) };
    let file = file(rel, me);
    json!({ "channel": channel, "current": current, "version": name, "newer": file.is_some() && order == Some(Ordering::Greater), "ahead": order == Some(Ordering::Less),
        "notes": rel["body"].as_str().unwrap_or(""), "page": rel["html_url"].as_str().unwrap_or(PAGE), "file": file })
}

#[cfg(test)]
mod tests {
    use super::*;
    const WIN: Me = Me { version: "1.7.0-rc.1", build: 50, mac: false, arm: false, installed: true };
    fn rel(tag: &str, ends: &[&str]) -> Value {
        json!({ "tag_name": tag, "name": format!("Kajok {}", tag.trim_start_matches('v')), "html_url": format!("p/{tag}"), "body": tag, "assets": ends.iter().map(|e| json!({ "name": format!("Kajok-Tauri-x-{e}"), "browser_download_url": format!("{tag}/{e}") })).collect::<Vec<_>>() })
    }
    const ZIPS: [&str; 3] = ["mac-arm64.zip", "mac-x64.zip", "windows-x64-portable.zip"];
    const ALL: [&str; 4] = ["mac-arm64.zip", "mac-x64.zip", "windows-x64-portable.zip", "windows-x64.msi"];

    #[test]
    fn versions() {
        let l = ["1.6.3", "1.6.4-rc.1", "1.6.4-rc.2", "1.6.4-rc.10", "1.6.4", "1.10.0-beta", "1.10.0", "2"];
        for (i, a) in l.iter().enumerate() { for (j, b) in l.iter().enumerate() { assert_eq!(order(a, b), i.cmp(&j), "{a} {b}") } }
    }
    #[test]
    fn its_own_file() {
        let rel = |l: &[&str]| json!({ "assets": l.iter().map(|n| json!({ "name": n, "browser_download_url": n })).collect::<Vec<_>>() });
        let old = ["Krajok-1.6.0-mac-arm64.zip", "Krajok-1.6.0-mac-x64.zip", "Krajok-1.6.0-windows-x64.zip"];
        let both = [&old[..], &["Kajok-Tauri-1.6.0-mac-arm64.zip", "Kajok-Tauri-1.6.0-windows-x64-portable.zip", "Kajok-Tauri-1.6.0-windows-x64.msi"]].concat();
        for (mac, arm, msi, want) in [(true, true, false, Some("Kajok-Tauri-1.6.0-mac-arm64.zip")), (false, false, false, Some("Kajok-Tauri-1.6.0-windows-x64-portable.zip")), (false, false, true, Some("Kajok-Tauri-1.6.0-windows-x64.msi")), (true, false, false, None)] {
            assert_eq!(file(&rel(&old), &Me { mac, arm, installed: msi, ..WIN }), None);
            assert_eq!(file(&rel(&both), &Me { mac, arm, installed: msi, ..WIN }), want.map(|w| json!(w)));
        }
        assert_eq!(file(&Value::Null, &WIN), None);
    }
    #[test]
    fn names() { assert_eq!([None, Some("beta"), Some("dev"), Some("x")].map(known), ["stable", "beta", "dev", "stable"]) }
    #[test]
    fn stable() {
        let u = update("stable", &rel("v1.7.0", &ALL), &WIN);
        assert_eq!((&u["newer"], &u["version"], &u["file"]), (&json!(true), &json!("1.7.0"), &json!("v1.7.0/windows-x64.msi")));
        let u = update("stable", &rel("v1.6.4", &ALL), &WIN);
        assert_eq!((&u["newer"], &u["ahead"]), (&json!(false), &json!(true)));
        let u = update("stable", &Value::Null, &WIN);
        assert_eq!((&u["newer"], &u["ahead"], &u["version"], &u["page"]), (&json!(false), &json!(false), &Value::Null, &json!(PAGE)));
        assert_eq!(update("stable", &rel("v1.7.0", &["windows-x64.msi"]), &Me { mac: true, ..WIN })["newer"], false);
    }
    #[test]
    fn beta() {
        // not in the order of the list, and neither `dev` nor one without a file for here
        let l = json!([rel("dev", &ZIPS), rel("v1.7.0-rc.2", &ZIPS), rel("v1.7.0-rc.10", &ZIPS), rel("v1.6.5", &ALL), rel("v1.8.0-rc.1", &[])]);
        let u = update("beta", &l, &WIN);
        assert_eq!((&u["version"], &u["newer"], &u["file"]), (&json!("1.7.0-rc.10"), &json!(true), &json!("v1.7.0-rc.10/windows-x64-portable.zip")));
        assert_eq!(update("beta", &json!([rel("v1.7.0-rc.1", &ZIPS), rel("v1.7.0", &ALL)]), &WIN)["version"], "1.7.0");
        assert_eq!(update("beta", &json!([]), &WIN)["version"], Value::Null);
    }
    #[test]
    fn dev() {
        let at = |n: u64| { let mut r = rel("dev", &ZIPS); r["name"] = json!(format!("Kajok dev {n} (1.7.0-rc.1, 89d24de)")); update("dev", &r, &WIN) };
        assert_eq!([49, 50, 51].map(|n| (at(n)["newer"] == true, at(n)["ahead"] == true)), [(false, true), (false, false), (true, false)]);
        assert_eq!((&at(51)["version"], &at(51)["current"]), (&json!("dev 51"), &json!("1.7.0-rc.1 (build 50)")));
        assert_eq!(update("dev", &Value::Null, &WIN)["version"], Value::Null);
    }
}
