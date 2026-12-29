//! Ports that adb passes on between this computer and a phone: `adb forward` and `adb reverse`, tcp on both ends.
//! The adb server (or the phone's adbd, for reverse) has them, also after Kajok ends, until the phone leaves.

use crate::{adb, hub::{Result, err}};
use serde_json::{Value, json};

/// `reverse`: the phone listens and this computer answers. `pc` and `phone` are the ports of each side.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Port { pub reverse: bool, pub pc: u16, pub phone: u16 }

/// Lines of `serial local remote`; what is not tcp on both ends belongs to a program (scrcpy, a debugger), and is left out.
fn parse(list: &str, reverse: bool) -> Vec<(String, Port)> {
    list.lines().filter_map(|l| {
        let mut w = l.split_whitespace();
        let serial = w.next()?.to_owned();
        let mut tcp = || w.next()?.strip_prefix("tcp:")?.parse::<u16>().ok();
        let (local, remote) = (tcp()?, tcp()?);
        Some((serial, if reverse { Port { reverse, pc: remote, phone: local } } else { Port { reverse, pc: local, phone: remote } }))
    }).collect()
}
async fn forwards(serial: &str) -> Result<Vec<(String, Port)>> { Ok(parse(&adb::ask(&format!("host-serial:{serial}:list-forward")).await?, false)) }
/// The phone tells them without saying by which way each came.
async fn reverses(serial: &str) -> Result<Vec<Port>> { Ok(parse(&adb::ask_phone(serial, "reverse:list-forward").await?, true).into_iter().map(|p| p.1).collect()) }

pub async fn list(serial: &str) -> Result<Value> {
    let mut all: Vec<Port> = forwards(serial).await?.into_iter().filter(|f| f.0 == serial).map(|f| f.1).collect();
    all.extend(reverses(serial).await.unwrap_or_default()); // Android before 5 has none
    Ok(all.iter().map(|p| json!({ "reverse": p.reverse, "pc": p.pc, "phone": p.phone })).collect())
}

pub fn port(reverse: bool, pc: f64, phone: f64) -> Result<Port> {
    let one = |n: f64| if n.fract() == 0.0 && (1.0..=65535.0).contains(&n) { Ok(n as u16) } else { Err(err("พอร์ตต้องเป็นตัวเลข 1 ถึง 65535")) };
    Ok(Port { reverse, pc: one(pc)?, phone: one(phone)? })
}

/// Adds one, or finds it there. One that leads elsewhere is never replaced: it may be another program's.
pub async fn add(serial: &str, p: Port) -> Result<()> {
    if p.reverse {
        if let Some(o) = reverses(serial).await?.iter().find(|o| o.phone == p.phone && o.pc != p.pc) { return Err(taken(p.phone, o.pc)) }
        // also when it is there: it may have come by the other way to this phone, and would end with that
        return adb::tell_phone(serial, &format!("reverse:forward:tcp:{};tcp:{}", p.phone, p.pc)).await;
    }
    let mut how = "norebind:";
    if let Some((who, o)) = forwards(serial).await?.into_iter().find(|(_, o)| o.pc == p.pc) {
        if who == serial && o == p { return Ok(()) }
        // the same one, made while this phone was connected the other way, may go on by this way
        if who == serial || o != p || !same(&who, serial).await { return Err(taken(p.pc, o.phone)) }
        how = "";
    }
    adb::tell(&format!("host-serial:{serial}:forward:{how}tcp:{};tcp:{}", p.pc, p.phone)).await
        .map_err(|e| if e.msg.contains("bind") { err(format!("พอร์ต {} ในคอมพิวเตอร์ถูกโปรแกรมอื่นใช้อยู่", p.pc)) } else { e })
}
fn taken(port: u16, to: u16) -> crate::hub::Error { err(format!("พอร์ต {port} ถูกส่งต่อไปที่ {to} อยู่แล้ว")) }
async fn same(a: &str, b: &str) -> bool {
    const ASK: &str = "getprop ro.serialno";
    let (a, b) = tokio::join!(adb::quick(a, ASK, 3), adb::quick(b, ASK, 3));
    matches!((a, b), (Ok(a), Ok(b)) if !a.trim().is_empty() && a.trim() == b.trim())
}

/// Takes one away; one that is not there is no error.
pub async fn drop(serial: &str, p: Port) -> Result<()> {
    if p.reverse {
        if !reverses(serial).await?.contains(&p) { return Ok(()) }
        return adb::tell_phone(serial, &format!("reverse:killforward:tcp:{}", p.phone)).await;
    }
    if !forwards(serial).await?.contains(&(serial.to_owned(), p)) { return Ok(()) }
    adb::tell(&format!("host-serial:{serial}:killforward:tcp:{}", p.pc)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lists() {
        let l = "SER1 tcp:8080 tcp:80\nSER1 tcp:27183 localabstract:scrcpy_1\n192.168.1.5:5555 tcp:9000 tcp:9001\n\nbroken\n";
        assert_eq!(parse(l, false), [("SER1".into(), Port { reverse: false, pc: 8080, phone: 80 }), ("192.168.1.5:5555".into(), Port { reverse: false, pc: 9000, phone: 9001 })]);
        assert_eq!(parse("host-3 tcp:8081 tcp:3000\n", true), [("host-3".into(), Port { reverse: true, pc: 3000, phone: 8081 })]);
    }
    #[test]
    fn numbers() {
        assert_eq!(port(true, 1.0, 65535.0).unwrap(), Port { reverse: true, pc: 1, phone: 65535 });
        for bad in [0.0, -1.0, 80.5, 65536.0, f64::NAN] { assert!(port(false, bad, 80.0).is_err() && port(false, 80.0, bad).is_err(), "{bad}") }
    }
}
