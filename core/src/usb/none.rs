use crate::{hub::{Hub, Result, unsupported}, rtp::Frame};
use std::sync::Arc;
use tokio::sync::mpsc::UnboundedSender;

pub struct Capture;
impl Capture {
    pub async fn start(_: &Arc<Hub>, _: &str, _: bool, _: i32, _: UnboundedSender<Frame>) -> Result<Self> { Err(unsupported("ภาพสดผ่านสายมีเฉพาะบน Mac")) }
    pub fn stop(&self) {}
    pub fn keyframe(&self) {}
    pub async fn tap(&self, _: &Arc<Hub>, _: bool) -> Result<()> { Ok(()) }
    pub fn volume(&self, _: f32) {}
    pub fn connected(&self) -> bool { false }
}
