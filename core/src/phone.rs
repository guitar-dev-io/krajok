//! What is connected: an iPhone or an Android phone.

use crate::{android::Droid, hub::{Result, unsupported}, session::{Contact, Session}, uhid::Want};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone)]
pub enum Phone {
    Ios(Arc<Session>),
    Android(Arc<Droid>),
}
use Phone::{Android, Ios};

impl Phone {
    pub fn keyframe(&self) { match self { Ios(s) => s.keyframe(), Android(d) => d.keyframe() } }
    pub async fn close(&self) { match self { Ios(s) => s.close().await, Android(d) => d.close().await } }
    pub fn describe(&self) -> Value { match self { Ios(s) => s.describe(), Android(d) => d.describe() } }
    pub async fn apps(&self) -> Result<Value> { match self { Ios(s) => s.apps().await, Android(d) => d.apps().await } }
    pub async fn push(&self, file: &str, dir: &str) -> Result<String> { match self { Ios(_) => Err(unsupported("ส่งไฟล์")), Android(d) => d.push(file, dir).await } }
    pub async fn notifications(&self) -> Result<Value> { match self { Ios(_) => Err(unsupported("การแจ้งเตือน")), Android(d) => d.notifications().await } }
    pub async fn ui(&self) -> Result<Value> { match self { Ios(_) => Err(unsupported("อ่านรายการบนหน้าจอ")), Android(d) => d.ui().await } }
    pub async fn app(&self, action: &str, id: &str) -> Result<()> { match self { Ios(s) => s.app(action, id).await, Android(d) => d.app(action, id).await } }
    pub fn touch(&self, c: Vec<Contact>) -> Result<()> { match self { Ios(s) => s.touch(c), Android(d) => d.touch(c) } }
    pub fn key(&self, u: u64, down: bool) -> Result<()> { match self { Ios(s) => s.key(u, down), Android(d) => d.key(u, down) } }
    pub async fn button(&self, name: &str) -> Result<()> { match self { Ios(s) => s.button(name).await, Android(d) => d.button(name).await } }
    /// Only Android has a choice of ways for its input.
    pub async fn set_input(&self, want: Want) -> Result<Value> { match self { Ios(_) => Err(unsupported("โหมดควบคุม")), Android(d) => Ok(d.set_input(want).await) } }
    pub fn mouse(&self, held: u8, by: [f64; 4]) -> Result<()> { match self { Ios(_) => Ok(()), Android(d) => d.mouse(held, by) } }
    pub fn release(&self) { if let Android(d) = self { d.release() } }
    /// A pointer that is led by measured steps, as over Bluetooth.
    pub fn led(&self) -> Option<&Arc<Droid>> { match self { Ios(_) => None, Android(d) => Some(d) } }
    /// Returns whether it was also pasted.
    pub async fn text(&self, t: &str) -> Result<bool> { match self { Ios(s) => s.text(t).await, Android(d) => d.text(t).await } }
    pub fn pad(&self, n: u8, on: bool, buttons: u32, axes: &[f64]) -> Result<()> { match self { Ios(_) => Err(unsupported("จอยเกม")), Android(d) => d.pad(n, on, buttons, axes) } }
    /// Into the phone's clipboard only.
    pub fn copy(&self, t: &str) -> Result<()> { match self { Ios(_) => Err(unsupported("ซิงก์คลิปบอร์ด")), Android(d) => d.copy(t, false) } }
    /// For sound that the core plays itself; the window plays the rest.
    pub fn volume(&self, v: f64) { if let Ios(s) = self { s.volume(v) } }
    /// Input goes in without Bluetooth.
    pub fn direct(&self) -> bool { match self { Ios(s) => s.caps.touch, Android(_) => true } }
    /// The picture is a stream, not a row of screenshots.
    pub fn live(&self) -> bool { match self { Ios(s) => s.caps.stream || s.caps.live, Android(_) => true } }
    pub fn clipboard(&self) -> bool { match self { Ios(s) => s.caps.clipboard, Android(_) => true } }
}
