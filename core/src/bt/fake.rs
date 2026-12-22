//! For the tests only (feature `fake-bt`): a phone that pairs after a moment and writes down its reports.
use super::News;
use crate::hub::Result;
use std::{io::Write, sync::{Mutex, atomic::AtomicUsize}};
use tokio::sync::mpsc::UnboundedSender;

pub struct Radio(AtomicUsize, Mutex<std::fs::File>, std::time::Instant);
impl Radio {
    pub fn start(known: &str, news: UnboundedSender<News>) -> Result<Self> {
        let f = std::fs::File::options().create(true).append(true).open(std::env::var("KRAJOK_BT_LOG").unwrap_or("/dev/null".into()))?;
        let _ = writeln!(&f, "start {known}");
        tokio::spawn(async move {
            let _ = news.send(News::State("waiting", String::new()));
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            let _ = news.send(News::Phone(Some("FAKE-PHONE".into())));
        });
        Ok(Self(AtomicUsize::new(0), Mutex::new(f), std::time::Instant::now()))
    }
    pub fn stop(&self) { let _ = writeln!(self.1.lock().unwrap(), "stop"); }
    pub fn backlog(&self) -> &AtomicUsize { &self.0 }
    pub fn send(&self, report: u8, data: Vec<u8>) {
        let _ = writeln!(self.1.lock().unwrap(), "{} {report} {data:?}", self.2.elapsed().as_millis());
    }
}
