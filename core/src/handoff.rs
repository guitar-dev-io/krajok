//! One Android phone, more than one way to it: its picture goes from the cable to Wi-Fi and back while the window stays.
//! The other way is looked at, checked to be the same phone and made ready while the picture still goes on; only then the
//! old stream ends and the new one starts: never two at once. When the new one does not come, the old one is taken up again.

use crate::{adb, android::{self, Droid, Me, Power, Want}, hub::{Hub, Result, err, problem}, phone::Phone, uhid, wireless};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::{Arc, Mutex, atomic::Ordering::SeqCst}, time::{Duration, Instant}};
use tokio::time::sleep;

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct Move {
    /// "usb" or "wifi"
    pub to: String,
    /// the user looked, and says that it is the same phone: only for one that cannot tell it itself
    pub sure: bool,
    pub stream: Want,
    pub input: uhid::Want,
    pub app: String,
    pub power: Power,
}

/// The phone that is, or was just now, in the window.
#[derive(Clone)]
pub struct Last { pub serial: String, pub me: Me }
pub type Kept = Arc<Mutex<Option<Last>>>;

pub fn kind(serial: &str) -> &'static str { if serial.contains(':') || serial.contains("._tcp") { "wifi" } else { "usb" } }

#[derive(Debug, PartialEq)]
enum Same { Yes, No, Unsure }
/// Never by the model: two phones of one kind are two phones. Some makers leave the same serial in all of theirs, so
/// Android's own id has a say as well.
fn same(a: &Me, b: &Me) -> Same {
    let known = |s: &str| !s.is_empty() && !matches!(s.to_ascii_lowercase().as_str(), "unknown" | "null" | "0123456789abcdef" | "0000000000000000");
    let of = |x: &str, y: &str| (known(x) && known(y)).then(|| x == y);
    match (of(&a.serial, &b.serial), of(&a.android, &b.android)) {
        (Some(false), _) | (_, Some(false)) => Same::No,
        (None, None) => Same::Unsure,
        _ => Same::Yes,
    }
}

struct Way { serial: String, state: String }

/// What adb has of this phone now, and what the network tells of it.
async fn find(last: &Last) -> (Vec<Way>, Option<String>) {
    let (list, near) = tokio::join!(adb::ask("host:devices-l"), adb::services());
    let all = adb::devices(&list.unwrap_or_default());
    let known = futures_util::future::join_all(all.into_iter().map(|(serial, state)| async move {
        // one that does not let us in yet cannot be asked; on a cable adb has its serial
        let me = if serial == last.serial || (state != "device" && serial == last.me.serial) { true }
            else if state == "device" { !last.me.serial.is_empty() && android::serial_of(&serial).await == last.me.serial } else { false };
        me.then_some(Way { serial, state })
    })).await.into_iter().flatten().collect::<Vec<_>>();
    let begin = format!("adb-{}-", last.me.serial);
    let here = near.into_iter().find(|(n, k, _)| !last.me.serial.is_empty() && k == wireless::CONNECT && n.starts_with(&begin)).map(|(_, _, a)| a);
    (known, here)
}

/// For the window: which ways there are to the phone that is open, and which is in use.
pub async fn ways(last: &Last) -> Value {
    let (known, near) = find(last).await;
    let mut v: Vec<Value> = known.iter().map(|w| json!({ "kind": kind(&w.serial), "udid": format!("{}{}", android::PREFIX, w.serial), "state": if w.state == "device" { "ready" } else { &w.state },
        "now": w.serial == last.serial, "plain": w.serial.ends_with(":5555") })).collect();
    if let Some(a) = near && !known.iter().any(|w| kind(&w.serial) == "wifi" && w.state == "device") {
        v.push(json!({ "kind": "wifi", "udid": format!("{}{a}", android::PREFIX), "state": "near", "now": false, "plain": false }));
    }
    v.into()
}

/// The hub knows that a change is on its way, and forgets it however that ends.
struct Moving(Arc<Hub>);
impl Moving {
    fn begin(h: &Arc<Hub>) -> Self { h.fell.store(false, SeqCst); h.moving.store(1, SeqCst); Self(h.clone()) }
}
impl Drop for Moving { fn drop(&mut self) { self.0.moving.store(0, SeqCst) } }

/// Until a picture of the new stream is there: that it was opened is not yet that it works.
async fn picture(hub: &Hub, since: usize) -> Result<()> {
    let t = Instant::now();
    while hub.pictures.load(SeqCst) == since {
        if hub.fell.load(SeqCst) { return Err(err("การเชื่อมต่อใหม่หลุดก่อนมีภาพ")) }
        if t.elapsed() > Duration::from_secs(8) { return Err(err("เชื่อมต่อได้ แต่ไม่มีภาพมา")) }
        sleep(Duration::from_millis(10)).await;
    }
    Ok(())
}

async fn take_up(hub: &Arc<Hub>, kept: &Kept, serial: &str, me: &Me, about: android::About, m: &Move, power: Power) -> Result<Value> {
    hub.fell.store(false, SeqCst);
    let since = hub.pictures.load(SeqCst);
    let d = Droid::begin(hub, serial, about, m.stream, m.input, (!m.app.is_empty()).then(|| m.app.clone()), power).await?;
    let mut v = d.describe();
    if !me.serial.is_empty() { v["serial"] = me.serial.as_str().into() }
    *hub.session.lock().unwrap() = Some(Phone::Android(d));
    hub.restart_video();
    if let Err(e) = picture(hub, since).await { hub.disconnect().await; return Err(e) }
    *kept.lock().unwrap() = Some(Last { serial: serial.into(), me: me.clone() });
    Ok(v)
}

/// Returns what `connect` does. With `rolled` it is the old way that goes on, and that says why.
pub async fn go(hub: Arc<Hub>, kept: Kept, m: Move) -> Result<Value> {
    if matches!(hub.session(), Ok(Phone::Aoa(_))) { return Err(problem("companion", "USB Companion ไม่ใช้ adb จึงย้ายไป WiFi เองไม่ได้ ให้เชื่อมต่อใหม่แบบ USB Debugging หรือ WiFi")) }
    let last = kept.lock().unwrap().clone().ok_or_else(|| problem("closed", "ยังไม่ได้เชื่อมต่อ"))?;
    let from = kind(&last.serial);
    if !matches!(m.to.as_str(), "usb" | "wifi") { return Err(err("ไม่รู้จักทางเชื่อมต่อนี้")) }
    let step = |s: &str| hub.event("handoff", json!({ "state": s, "from": from, "to": m.to }));
    let alive = hub.session().is_ok(); // else the old one is gone, and any way will do
    let moving = Moving::begin(&hub);
    let ready = async {
        step("preparing");
        let (known, near) = find(&last).await;
        let mut on: Vec<&Way> = known.iter().filter(|w| kind(&w.serial) == m.to && (w.serial != last.serial || !alive)).collect();
        on.sort_by_key(|w| (w.state != "device", w.serial.ends_with(":5555"))); // the encrypted one first
        let serial = match (on.first(), near) {
            (Some(w), _) if w.state == "device" => w.serial.clone(),
            (_, Some(a)) if m.to == "wifi" => android::by_address(&a).await.map_err(|e| problem("wireless", e.msg))?,
            (Some(w), _) if w.state == "unauthorized" => return Err(problem("adbauth", "มือถือยังไม่อนุญาตคอมพิวเตอร์นี้")),
            _ if m.to == "usb" => return Err(problem("nousb", "ไม่พบมือถือเครื่องนี้บนสาย USB")),
            _ => return Err(problem("nowifi", "ไม่พบมือถือเครื่องนี้ใน WiFi เปิด “การแก้ไขข้อบกพร่องผ่าน WiFi” บนมือถือ และจับคู่ไว้ก่อน")),
        };
        step("verifying");
        // asked anew: an address can have become another phone's
        let (about, me) = Droid::ready(&hub, &serial).await?;
        match same(&last.me, &me) {
            Same::No => return Err(problem("otherphone", "ปลายทางเป็นมือถืออีกเครื่อง จึงไม่สลับ")),
            Same::Unsure if !m.sure => return Err(problem("unsure", "มือถือไม่บอกหมายเลขเครื่อง จึงยืนยันไม่ได้ว่าเป็นเครื่องเดียวกัน")),
            _ => {}
        }
        Ok((serial, about, me))
    }.await;
    let (serial, about, me) = match ready {
        Ok(r) => r,
        Err(e) => {
            drop(moving);
            // the old one went on meanwhile, or ended and nobody was told
            if hub.fell.swap(false, SeqCst) { hub.lost("การเชื่อมต่อกับ Android หลุด") }
            step(if hub.session().is_ok() { "connected" } else { "disconnected" });
            return Err(e);
        }
    };

    // nothing stays pressed on the phone, and nothing more goes in until the new way works
    let mut power = m.power;
    if let Ok(Phone::Android(d)) = hub.session() {
        d.release();
        power.dark |= d.is_dark();
        let _ = d.power("sleep", false).await; // it goes on: not to sleep in between
    }
    let alive = alive && !hub.fell.load(SeqCst);
    hub.moving.store(2, SeqCst);
    step("reconnecting");
    hub.ended().await;
    hub.disconnect().await;
    let why = match take_up(&hub, &kept, &serial, &me, about, &m, power).await {
        Ok(v) => { step("restoring"); return Ok(v) }
        Err(e) => e,
    };
    hub.event("log", format!("handoff to {}: {}", m.to, why.msg));
    if !alive { step("disconnected"); return Err(problem("handoff", why.msg)) } // there is nothing to go back to
    step("rollback");
    let back = async {
        let (about, me) = Droid::ready(&hub, &last.serial).await?;
        if same(&last.me, &me) == Same::No { return Err(err("")) }
        take_up(&hub, &kept, &last.serial, &me, about, &m, power).await
    }.await;
    match back {
        Ok(mut v) => { v["rolled"] = why.msg.into(); step("restoring"); Ok(v) }
        Err(_) => { step("disconnected"); Err(problem("handoff", why.msg)) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn me(s: &str, a: &str) -> Me { Me { serial: s.into(), android: a.into() } }

    #[test]
    fn the_same_phone_or_not() {
        assert_eq!(same(&me("A1", "x"), &me("A1", "x")), Same::Yes);
        assert_eq!(same(&me("A1", ""), &me("A1", "x")), Same::Yes);
        assert_eq!(same(&me("A1", "x"), &me("B2", "x")), Same::No);
        assert_eq!(same(&me("A1", "x"), &me("A1", "y")), Same::No); // a serial that a maker put into many
        assert_eq!(same(&me("0123456789ABCDEF", "x"), &me("0123456789ABCDEF", "x")), Same::Yes);
        assert_eq!(same(&me("0123456789ABCDEF", ""), &me("0123456789ABCDEF", "")), Same::Unsure);
        assert_eq!(same(&me("unknown", "null"), &me("", "")), Same::Unsure);
    }
    #[test]
    fn which_way() {
        assert_eq!([kind("R5C"), kind("1.2.3.4:5555"), kind("adb-R5C-x._adb-tls-connect._tcp"), kind("[fe80::1]:4000")], ["usb", "wifi", "wifi", "wifi"]);
    }
}
