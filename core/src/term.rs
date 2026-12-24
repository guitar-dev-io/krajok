//! The terminal window: a shell of this computer, as the user has it in any other terminal, with Kajok's adb at the end of
//! its PATH and `adb` pointed at the phone that the window was opened for. It has a websocket of its own; what the shell
//! says goes over it as it comes, and only the person at the window types into it: no tool of an AI reaches this (mcp.rs).

use futures_util::{SinkExt, StreamExt};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Deserialize;
use serde_json::json;
use std::io::{Read, Write};
use std::sync::Arc;
use tokio::{net::TcpStream, sync::{Semaphore, mpsc, oneshot}};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};

/// What may be on its way to the window before the window says that it has drawn it: `yes` waits, as in any terminal.
const AHEAD: usize = 1 << 20;

/// From the window: the first one starts the shell, and later ones say its size, or how much was drawn.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Say {
    cols: u16,
    rows: u16,
    serial: String,
    got: usize,
}
impl Say {
    fn size(&self) -> Option<PtySize> { (self.cols > 0 && self.rows > 0).then(|| PtySize { cols: self.cols.min(1000), rows: self.rows.min(1000), pixel_width: 0, pixel_height: 0 }) }
}

/// The user's own shell, as a login shell: a program started from the Dock has not read their profile.
fn command(serial: &str) -> CommandBuilder {
    #[cfg(windows)]
    let mut c = { let mut c = CommandBuilder::new("powershell.exe"); c.arg("-NoLogo"); c };
    #[cfg(not(windows))]
    let mut c = CommandBuilder::new_default_prog();
    for (k, _) in std::env::vars_os() { if k.to_string_lossy().starts_with("KRAJOK_") { c.env_remove(k) } }
    c.env("TERM", "xterm-256color");
    c.env("COLORTERM", "truecolor");
    c.env("TERM_PROGRAM", "Kajok");
    // without one, the shell shows Thai as numbers
    if cfg!(unix) && !["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|v| std::env::var_os(v).is_some_and(|v| !v.is_empty())) { c.env("LANG", if cfg!(target_os = "macos") { "en_US.UTF-8" } else { "C.UTF-8" }) }
    if !serial.is_empty() { c.env("ANDROID_SERIAL", serial) }
    // at the end: an adb of the user's own goes first
    if let Some(dir) = crate::adb::find().and_then(|p| Some(p.parent()?.to_path_buf())) {
        let mut l: Vec<_> = c.get_env("PATH").map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
        if !l.contains(&dir) { l.push(dir) }
        if let Ok(p) = std::env::join_paths(l) { c.env("PATH", p) }
    }
    if let Some(h) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) { c.cwd(h) }
    c
}

/// Ends the shell and what runs in it when the window is gone.
struct Shell { master: Box<dyn MasterPty + Send>, kill: Box<dyn ChildKiller + Send + Sync> }
impl Drop for Shell {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(p) = self.master.process_group_leader().filter(|p| *p > 1) { unsafe { libc::kill(-p, libc::SIGHUP); } }
        let _ = self.kill.kill();
    }
}

type Parts = (Shell, mpsc::UnboundedSender<Vec<u8>>, mpsc::Receiver<Vec<u8>>, oneshot::Receiver<u32>);
fn start(size: PtySize, serial: &str) -> Result<Parts, Box<dyn std::error::Error + Send + Sync>> {
    let pair = native_pty_system().openpty(size)?;
    let mut child = pair.slave.spawn_command(command(serial))?;
    drop(pair.slave);
    let (mut out, mut inp) = (pair.master.try_clone_reader()?, pair.master.take_writer()?);
    let shell = Shell { master: pair.master, kill: child.clone_killer() };
    let (said, says) = mpsc::channel(4);
    std::thread::spawn(move || {
        let mut b = vec![0; 32 << 10];
        while let Ok(n) = out.read(&mut b) { if n == 0 || said.blocking_send(b[..n].to_vec()).is_err() { break } }
    });
    let (typed, mut types) = mpsc::unbounded_channel::<Vec<u8>>();
    std::thread::spawn(move || while let Some(b) = types.blocking_recv() { if inp.write_all(&b).and_then(|()| inp.flush()).is_err() { break } });
    let (end, ended) = oneshot::channel();
    std::thread::spawn(move || { let _ = end.send(child.wait().map_or(1, |s| s.exit_code())); });
    Ok((shell, typed, says, ended))
}

pub async fn serve(ws: WebSocketStream<TcpStream>) {
    let (mut out, mut inp) = ws.split();
    let Some(Ok(Message::Text(t))) = inp.next().await else { return };
    let first: Say = serde_json::from_str(&t).unwrap_or_default();
    let size = first.size().unwrap_or(PtySize { cols: 80, rows: 24, pixel_width: 0, pixel_height: 0 });
    let (shell, typed, mut says, mut ended) = match start(size, &first.serial) {
        Ok(p) => p,
        Err(e) => { let _ = out.send(Message::text(json!({ "error": e.to_string() }).to_string())).await; return }
    };
    let room = Arc::new(Semaphore::new(AHEAD));
    let free = room.clone();
    let writer = tokio::spawn(async move {
        let mut code = None;
        loop {
            let b = tokio::select! {
                biased;
                b = says.recv() => b,
                c = &mut ended, if code.is_none() => { code = Some(c.unwrap_or(1)); continue }
                // the shell has ended: something it left behind may still hold its terminal
                _ = tokio::time::sleep(std::time::Duration::from_millis(200)), if code.is_some() => None,
            };
            let Some(b) = b else { break };
            let Ok(p) = room.acquire_many(b.len() as u32).await else { return };
            p.forget();
            if out.send(Message::binary(b)).await.is_err() { return }
        }
        let code = match code { Some(c) => c, None => ended.await.unwrap_or(1) };
        let _ = out.send(Message::text(json!({ "code": code }).to_string())).await;
        let _ = out.close().await;
    });
    while let Some(Ok(m)) = inp.next().await {
        match m {
            Message::Binary(b) => { let _ = typed.send(b.to_vec()); }
            Message::Text(t) => {
                let s: Say = serde_json::from_str(&t).unwrap_or_default();
                if let Some(z) = s.size() { let _ = shell.master.resize(z); }
                if s.got > 0 { free.add_permits(s.got.min(AHEAD - free.available_permits().min(AHEAD))) }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    writer.abort();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shell_is_the_users_and_knows_the_phone() {
        let c = command("SER1");
        assert_eq!(c.get_env("ANDROID_SERIAL").unwrap(), "SER1");
        assert_eq!(c.get_env("TERM").unwrap(), "xterm-256color");
        assert!(c.get_env("PATH").is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn what_is_typed_runs_and_the_end_is_told() {
        let (_shell, typed, mut says, ended) = start(PtySize { cols: 91, rows: 33, pixel_width: 0, pixel_height: 0 }, "SER1").unwrap();
        typed.send(b"echo \"<$ANDROID_SERIAL|$(stty size)>\"; exit 7\n".to_vec()).unwrap();
        let all = tokio::time::timeout(std::time::Duration::from_secs(20), async { let mut all = Vec::new(); while let Some(b) = says.recv().await { all.extend(b); if String::from_utf8_lossy(&all).contains("<SER1|33 91>") { break } } all }).await.unwrap();
        assert!(String::from_utf8_lossy(&all).contains("<SER1|33 91>"));
        assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(10), ended).await.unwrap().unwrap(), 7);
    }
}
