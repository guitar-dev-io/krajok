//! Windows: not built yet, and said so.
use super::News;
use crate::hub::{Result, unsupported};
use std::sync::atomic::AtomicUsize;
use tokio::sync::mpsc::UnboundedSender;

pub struct Radio(AtomicUsize);
impl Radio {
    pub fn start(_known: &str, _news: UnboundedSender<News>) -> Result<Self> {
        Err(unsupported("ควบคุมผ่าน Bluetooth มีเฉพาะบน Mac ในรุ่นนี้"))
    }
    pub fn stop(&self) {}
    pub fn backlog(&self) -> &AtomicUsize { &self.0 }
    pub fn send(&self, _report: u8, _data: Vec<u8>) {}
}
