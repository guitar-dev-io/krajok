//! What is connected: an iPhone, or an Android phone over adb or over the cable alone (Android Open Accessory), or a picture over AirPlay.

use crate::{android::Droid, aoa::Companion, bt::hid::Curve, hub::{Hub, Result, unsupported}, receiver::Air, session::{Contact, Session}, uhid::Want};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone)]
pub enum Phone {
    Ios(Arc<Session>),
    Android(Arc<Droid>),
    Aoa(Arc<Companion>),
    /// AirPlay alone: a picture. Bluetooth is the way in
    Air(Arc<Air>),
}
use Phone::{Android, Aoa, Ios};

impl Phone {
    pub fn keyframe(&self) { match self { Ios(s) => s.keyframe(), Android(d) => d.keyframe(), Aoa(c) => c.keyframe(), Phone::Air(_) => {} } }
    pub async fn close(&self) { match self { Ios(s) => s.close().await, Android(d) => d.close().await, Aoa(c) => c.close().await, Phone::Air(_) => {} } }
    pub fn describe(&self) -> Value { match self { Ios(s) => s.describe(), Android(d) => d.describe(), Aoa(c) => c.describe(), Phone::Air(a) => a.describe() } }
    pub async fn apps(&self) -> Result<Value> { match self { Ios(s) => s.apps().await, Android(d) => d.apps().await, Aoa(_) | Phone::Air(_) => Err(unsupported("รายการแอป")) } }
    pub async fn icons(&self) -> Result<Value> { match self { Android(d) => d.icons().await, Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("ไอคอนแอป")) } }
    pub async fn push(&self, file: &str, dir: &str) -> Result<String> { match self { Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("ส่งไฟล์")), Android(d) => d.push(file, dir).await } }
    pub async fn files(&self, dir: &str) -> Result<Value> { match self { Aoa(_) | Phone::Air(_) => Err(unsupported("ดูไฟล์ในมือถือ")), Ios(s) => s.files(dir).await, Android(d) => crate::files::droid_list(&d.serial, dir).await } }
    pub async fn pull(&self, hub: &Arc<Hub>, path: &str, dir: &str, all: u64, time: u64) -> Result<String> { match self { Aoa(_) | Phone::Air(_) => Err(unsupported("ดูไฟล์ในมือถือ")), Ios(s) => s.pull(hub, path, dir, all, time).await, Android(d) => crate::files::droid_pull(hub, &d.serial, path, dir, all, time).await } }
    /// By what name adb knows it.
    pub fn serial(&self) -> Result<&str> { match self { Android(d) => Ok(&d.serial), _ => Err(unsupported("การส่งต่อพอร์ต")) } }
    pub async fn shell(&self, cmd: &str) -> Result<Value> { match self { Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("คำสั่ง ADB")), Android(d) => d.shell(cmd).await } }
    pub async fn notifications(&self) -> Result<Value> { match self { Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("การแจ้งเตือน")), Android(d) => d.notifications().await } }
    pub async fn ui(&self) -> Result<Value> { match self { Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("อ่านรายการบนหน้าจอ")), Android(d) => d.ui().await } }
    pub async fn front(&self) -> Result<String> { match self { Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("จัดการแอป")), Android(d) => d.front().await } }
    pub async fn app(&self, action: &str, id: &str) -> Result<()> { match self { Ios(s) => s.app(action, id).await, Android(d) => d.app(action, id).await, Aoa(_) | Phone::Air(_) => Err(unsupported("จัดการแอป")) } }
    pub fn touch(&self, c: Vec<Contact>) -> Result<()> { match self { Ios(s) => s.touch(c), Android(d) => d.touch(c), Aoa(a) => a.touch(c), Phone::Air(_) => Err(unsupported("แตะหน้าจอ")) } }
    pub fn key(&self, u: u64, down: bool) -> Result<()> { match self { Ios(s) => s.key(u, down), Android(d) => d.key(u, down), Aoa(c) => c.key(u, down), Phone::Air(_) => Err(unsupported("คีย์บอร์ด")) } }
    pub async fn button(&self, name: &str) -> Result<()> { match self { Ios(s) => s.button(name).await, Android(d) => d.button(name).await, Aoa(c) => c.button(name).await, Phone::Air(_) => Err(unsupported("ปุ่มของเครื่อง")) } }
    /// Only Android has a choice of ways for its input.
    pub async fn set_input(&self, want: Want) -> Result<Value> { match self { Ios(_) | Phone::Air(_) => Err(unsupported("โหมดควบคุม")), Android(d) => Ok(d.set_input(want).await), Aoa(c) => Ok(c.set_input(want)) } }
    pub fn mouse(&self, held: u8, by: [f64; 4]) -> Result<()> { match self { Ios(_) | Phone::Air(_) => Ok(()), Android(d) => d.mouse(held, by), Aoa(c) => c.mouse(held, by) } }
    pub fn release(&self) { match self { Ios(_) | Phone::Air(_) => {} Android(d) => d.release(), Aoa(c) => c.release() } }
    // a pointer that is led by measured steps, as over Bluetooth: Android's, with either way in
    pub fn led(&self) -> bool { !matches!(self, Ios(_) | Phone::Air(_)) }
    pub fn hover(&self, x: f64, y: f64) -> Result<()> { match self { Ios(_) | Phone::Air(_) => Err(unsupported("จุดชี้")), Android(d) => d.hover(x, y), Aoa(c) => c.hover(x, y) } }
    pub fn wheel(&self, x: f64, y: f64, n: i32) -> Result<()> { match self { Ios(_) | Phone::Air(_) => Err(unsupported("เลื่อนหน้าจอ")), Android(d) => d.wheel(x, y, n), Aoa(c) => c.wheel(x, y, n) } }
    pub fn curve(&self, curve: Option<Curve>) -> Result<()> { match self { Ios(_) | Phone::Air(_) => Err(unsupported("จุดชี้")), Android(d) => d.curve(curve), Aoa(c) => c.curve(curve) } }
    pub async fn test(&self, i: usize) -> Result<()> { match self { Ios(_) | Phone::Air(_) => Err(unsupported("จุดชี้")), Android(d) => d.test(i).await, Aoa(c) => c.test(i).await } }
    /// Returns whether it was also pasted.
    pub async fn text(&self, t: &str) -> Result<bool> { match self { Ios(s) => s.text(t).await, Android(d) => d.text(t).await, Aoa(c) => c.text(t).await, Phone::Air(_) => Err(unsupported("พิมพ์ข้อความ")) } }
    pub fn pad(&self, n: u8, on: bool, buttons: u32, axes: &[f64]) -> Result<()> { match self { Ios(_) | Phone::Air(_) => Err(unsupported("จอยเกม")), Android(d) => d.pad(n, on, buttons, axes), Aoa(c) => c.pad(n, on, buttons, axes) } }
    /// The screen and power of an Android over adb: USB Companion and iPhone cannot.
    pub async fn power(&self, what: &str, on: bool) -> Result<Value> { match self { Android(d) => d.power(what, on).await, Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("การจัดการหน้าจอและพลังงาน")) } }
    /// App Mode: the size of the app's own display.
    pub fn resize(&self, w: u32, h: u32) -> Result<()> { match self { Android(d) => d.resize(w, h), Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("เปลี่ยนขนาดจอของแอป")) } }
    /// Into the phone's clipboard only.
    pub fn copy(&self, t: &str) -> Result<()> { match self { Ios(_) | Aoa(_) | Phone::Air(_) => Err(unsupported("ซิงก์คลิปบอร์ด")), Android(d) => d.copy(t, false) } }
    /// For sound that the core plays itself; the window plays the rest.
    pub fn volume(&self, v: f64) { if let Ios(s) = self { s.volume(v) } }
    /// That sound to the window as well, while it records.
    pub async fn tap(&self, hub: &Arc<crate::hub::Hub>, on: bool) -> Result<()> { match self { Ios(s) => s.tap(hub, on).await, _ => Ok(()) } }
    /// Input goes in without Bluetooth.
    pub fn direct(&self) -> bool { match self { Ios(s) => s.caps.touch, Phone::Air(_) => false, Android(_) | Aoa(_) => true } }
    /// The picture is a stream, not a row of screenshots.
    pub fn live(&self) -> bool { match self { Ios(s) => s.caps.stream || s.caps.live, Android(_) | Aoa(_) | Phone::Air(_) => true } }
    pub fn clipboard(&self) -> bool { match self { Ios(s) => s.caps.clipboard, Phone::Air(_) => false, Android(_) | Aoa(_) => true } }
}
