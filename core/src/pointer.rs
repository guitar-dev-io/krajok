//! A relative mouse that goes to places. It knows only how far it is moved, so the way to a place is made of steps
//! of a measured length, from a corner where the pointer is sure to be. The iPhone's Bluetooth mouse and Android's
//! UHID mouse are both led by this. Neither is a touch by itself: until its steps are measured, nothing is pressed.

use crate::bt::hid::{self, ABSOLUTE, CONSUMER, Curve, KEYBOARD, Keys, RELATIVE};
use std::{collections::VecDeque, time::{Duration, Instant}};
use tokio::{sync::{mpsc, oneshot}, time::sleep};

pub enum Cmd {
    /// place, down, and when the user did it
    Touch(f64, f64, bool, Instant),
    Hover(f64, f64),
    Wheel(f64, f64, i32),
    Key(u8, bool),
    Consumer(&'static [u16], u64),
    Type(Vec<(u8, u8)>, oneshot::Sender<()>),
    Mode(Option<Curve>),
    Test(usize, oneshot::Sender<()>),
    /// Lifts everything, and forgets what the pointer was still to do.
    Release,
}

/// Takes the reports of `bt::hid` to the phone.
pub trait Out: Send + 'static {
    fn send(&self, report: u8, data: Vec<u8>);
    /// Reports that wait to be sent.
    fn backlog(&self) -> usize { 0 }
    /// How the pointer is pushed into its corner: reports of the largest size for each axis, their beat, and the rest after them.
    const SLAM: (u32, Duration, Duration);
}

/// Paces the reports. iOS reads a mouse's speed from them, so a measured curve holds only at this beat.
pub const BEAT: Duration = Duration::from_millis(30);
const ABS_BEAT: Duration = Duration::from_millis(12);

/// After so many steps their small errors have added up: the next press starts from the corner again.
const DRIFT: u32 = 200;
/// A finger that moves less than this is held in its place.
const STILL: f64 = 0.02;

pub struct Pad<O: Out> {
    out: O,
    curve: Option<Curve>,
    at: Option<(f64, f64)>, // where the pointer is believed to be; None until it was sent to a corner
    turn: bool,
    show: bool, // keep the pointer awake: iOS hides it when it rests
    down: Option<Instant>,
    held: Option<(Instant, (f64, f64))>, // when and where the user pressed; None once it is a drag
    steps: u32, // since the last corner
    keys: Keys,
    moved: Instant,
    q: VecDeque<Cmd>,
}

impl<O: Out> Pad<O> {
    pub fn new(out: O) -> Self {
        Self { out, curve: None, at: None, turn: false, show: false, down: None, held: None, steps: 0, keys: Keys::default(), moved: Instant::now(), q: VecDeque::new() }
    }

    pub async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Cmd>) {
        loop {
            if self.q.is_empty() {
                tokio::select! {
                    c = rx.recv() => match c { Some(c) => self.q.push_back(c), None => return },
                    _ = sleep(Duration::from_millis(800)), if self.show => { self.wiggle().await; continue }
                }
            }
            while let Ok(c) = rx.try_recv() { self.q.push_back(c) }
            self.forget();
            // of moves in a row only the last one matters
            while matches!((self.q.front(), self.q.get(1)), (Some(Cmd::Hover(..)), Some(Cmd::Hover(..) | Cmd::Touch(..) | Cmd::Wheel(..))))
                || self.down.is_some() && matches!((self.q.front(), self.q.get(1)), (Some(Cmd::Touch(_, _, true, _)), Some(Cmd::Touch(..)))) {
                self.q.pop_front();
            }
            let Some(c) = self.q.pop_front() else { continue };
            self.show = matches!(c, Cmd::Test(..));
            self.one(c, &mut rx).await;
        }
    }

    async fn one(&mut self, c: Cmd, rx: &mut mpsc::UnboundedReceiver<Cmd>) {
        match c {
            Cmd::Hover(x, y) => if self.down.is_none() { self.go(x, y, rx, true).await; },
            Cmd::Touch(x, y, true, _) if self.down.is_some() => {
                if self.held.is_some_and(|(_, p)| (x - p.0).hypot(y - p.1) > STILL) { self.held = None }
                self.go(x, y, rx, true).await;
            }
            Cmd::Touch(x, y, true, t) => {
                if self.curve.is_some() && self.steps > DRIFT { self.at = None }
                if !self.go(x, y, rx, false).await { return }
                sleep(BEAT * 2).await; // the pointer has to be there before it is pressed
                if self.released(rx) { return }
                self.down = Some(Instant::now());
                self.held = Some((t, (x, y)));
                self.press().await;
            }
            Cmd::Touch(x, y, false, t) => if let Some(since) = self.down {
                // the way there took time: a long press stays as long as the user made it
                let long = self.held.take().filter(|(_, p)| (x - p.0).hypot(y - p.1) <= STILL).map(|(from, _)| t.duration_since(from));
                self.go(x, y, rx, false).await;
                let long = long.unwrap_or_default().clamp(Duration::from_millis(80), Duration::from_secs(5));
                sleep(long.saturating_sub(since.elapsed()).max(BEAT)).await;
                self.down = None;
                self.press().await;
                sleep(BEAT).await;
            },
            Cmd::Wheel(x, y, n) => if self.down.is_none() && self.go(x, y, rx, false).await {
                for _ in 0..n.abs() {
                    self.send(RELATIVE, hid::relative(false, 0, 0, n.signum())).await;
                    sleep(ABS_BEAT).await;
                }
            },
            Cmd::Key(u, d) => if let Some(r) = self.keys.set(u, d) {
                self.send(KEYBOARD, r).await;
                sleep(ABS_BEAT).await;
            },
            Cmd::Consumer(codes, hold) => for (i, c) in codes.iter().enumerate() {
                if i > 0 { sleep(Duration::from_millis(90)).await }
                self.send(CONSUMER, c.to_le_bytes().to_vec()).await;
                sleep(Duration::from_millis(hold)).await;
                self.send(CONSUMER, vec![0, 0]).await;
            },
            Cmd::Type(keys, done) => {
                for (m, k) in keys {
                    for r in [[m, 0, k, 0, 0, 0, 0, 0], [0; 8]] {
                        self.send(KEYBOARD, r.to_vec()).await;
                        sleep(ABS_BEAT).await;
                    }
                }
                let _ = done.send(());
            }
            Cmd::Mode(c) => { self.lift().await; (self.curve, self.at) = (c, None); }
            Cmd::Test(i, done) if i == hid::TESTS.len() => {
                self.lift().await;
                self.at = None;
                self.go(0.2, 0.3, rx, false).await; // a phone may ignore a report that changes nothing
                sleep(BEAT * 3).await;
                self.go(0.5, 0.5, rx, false).await;
                let _ = done.send(());
            }
            Cmd::Test(i, done) => {
                self.lift().await;
                self.corner().await;
                for &(n, right, down) in hid::TESTS[i] {
                    for (dx, dy, times) in [(n, 0, right), (0, n, down)] {
                        for _ in 0..times {
                            self.send(RELATIVE, hid::relative(false, dx, dy, 0)).await;
                            sleep(BEAT).await;
                        }
                    }
                }
                self.at = None;
                let _ = done.send(());
            }
            Cmd::Release => {
                self.lift().await;
                if self.keys.clear() { self.send(KEYBOARD, vec![0; 8]).await }
                self.at = None;
            }
        }
    }

    async fn wiggle(&mut self) {
        match (self.curve, self.at) {
            (None, Some((x, y))) => for d in [0.004, 0.0] {
                self.send(ABSOLUTE, hid::absolute(false, x + d, y)).await;
                sleep(BEAT).await;
            },
            _ => for d in [1, -1] {
                self.send(RELATIVE, hid::relative(false, d, 0, 0)).await;
                sleep(BEAT).await;
            },
        }
    }

    async fn lift(&mut self) {
        if self.down.take().is_some() { self.press().await }
    }

    /// Tells the button without moving.
    async fn press(&mut self) {
        let b = self.down.is_some();
        match (self.curve, self.at) {
            (None, Some((x, y))) => self.send(ABSOLUTE, hid::absolute(b, x, y)).await,
            (None, None) => {}
            (Some(_), _) => self.send(RELATIVE, hid::relative(b, 0, 0, 0)).await,
        }
    }

    /// Pushes the pointer into the top left corner, along the left edge: the top edge has gestures of its own.
    async fn corner(&mut self) {
        let (times, beat, rest) = O::SLAM;
        for (dx, dy) in [(-127, 0), (0, -127)] {
            for _ in 0..times {
                self.send(RELATIVE, hid::relative(false, dx, dy, 0)).await;
                sleep(beat).await;
            }
        }
        sleep(rest).await;
        (self.at, self.steps) = (Some((0.0, 0.0)), 0);
    }

    /// What the pointer was still to do when everything was released is not done any more.
    fn forget(&mut self) {
        if let Some(i) = self.q.iter().rposition(|c| matches!(c, Cmd::Release)) {
            let mut n = 0..;
            self.q.retain(|c| n.next().unwrap() >= i || !matches!(c, Cmd::Touch(..) | Cmd::Hover(..) | Cmd::Wheel(..)));
        }
    }

    fn released(&mut self, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> bool {
        while let Ok(c) = rx.try_recv() { self.q.push_back(c) }
        self.q.iter().any(|c| matches!(c, Cmd::Release))
    }

    /// Moves to a place. `early`: any newer command ends the way there. False when everything was released meanwhile.
    async fn go(&mut self, x: f64, y: f64, rx: &mut mpsc::UnboundedReceiver<Cmd>, early: bool) -> bool {
        let (x, y) = (x.clamp(0.0, 1.0), y.clamp(0.0, 1.0));
        let b = self.down.is_some();
        let Some(curve) = self.curve else {
            if self.at != Some((x, y)) {
                self.at = Some((x, y));
                self.send(ABSOLUTE, hid::absolute(b, x, y)).await;
                sleep(ABS_BEAT).await;
            }
            return !self.released(rx);
        };
        // small errors add up, so a rest is used to start from a known place again
        if self.at.is_none() || (!b && self.moved.elapsed() > Duration::from_secs(8)) { self.corner().await }
        while let Some((dx, dy, p)) = self.at.and_then(|at| curve.step(at, (x, y), &mut self.turn)) {
            self.send(RELATIVE, hid::relative(b, dx, dy, 0)).await;
            (self.at, self.steps) = (Some(p), self.steps + 1);
            sleep(BEAT).await;
            if self.released(rx) { return false }
            if early && !self.q.is_empty() { break }
        }
        self.moved = Instant::now();
        true
    }

    async fn send(&self, report: u8, data: Vec<u8>) {
        // the way there is behind: wait rather than let the pointer lag
        for _ in 0..200 {
            if self.out.backlog() < 3 { break }
            sleep(Duration::from_millis(5)).await;
        }
        self.out.send(report, data);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// A phone with a screen in pixels, whose pointer moves by its own measure.
    #[derive(Clone)]
    struct Phone(Arc<Mutex<(f64, f64, bool, Vec<(bool, f64, f64, Instant)>)>>, (f64, f64));
    impl Out for Phone {
        const SLAM: (u32, Duration, Duration) = (8, Duration::from_millis(1), Duration::from_millis(1));
        fn send(&self, report: u8, d: Vec<u8>) {
            if report != RELATIVE { return }
            let by = |v: u8| { let v = v as i8 as i32; v.signum() as f64 * match v.abs() { 0 => 0.0, 3 => 3.0, 12 => 12.0, 32 => 46.0, 127 => 380.0, _ => 1.0 } };
            let mut p = self.0.lock().unwrap();
            (p.0, p.1) = ((p.0 + by(d[1])).clamp(0.0, self.1.0), (p.1 + by(d[2])).clamp(0.0, self.1.1));
            if (d[0] == 1) != p.2 { let e = (d[0] == 1, p.0, p.1, Instant::now()); p.2 = e.0; p.3.push(e) }
        }
    }
    fn start(w: f64, h: f64) -> (Phone, mpsc::UnboundedSender<Cmd>) {
        let (p, (tx, rx)) = (Phone(Arc::new(Mutex::new((w / 3.0, h / 3.0, false, vec![]))), (w, h)), mpsc::unbounded_channel());
        tokio::spawn(Pad::new(p.clone()).run(rx));
        (p, tx)
    }
    const CURVE: Curve = Curve { aspect: 0.45, far: 46.0 / 1080.0, mid: 12.0 / 1080.0, near: 3.0 / 1080.0 };
    fn touch(x: f64, y: f64, down: bool) -> Cmd { Cmd::Touch(x, y, down, Instant::now()) }
    async fn ms(n: u64) { sleep(Duration::from_millis(n)).await }

    #[tokio::test]
    async fn nothing_is_pressed_before_the_steps_are_measured() {
        let (p, tx) = start(1080.0, 2400.0);
        let _ = (tx.send(touch(0.5, 0.5, true)), tx.send(touch(0.5, 0.5, false)));
        ms(300).await;
        assert!(p.0.lock().unwrap().3.is_empty());
    }

    #[tokio::test]
    async fn lands_on_its_place_upright_and_turned() {
        for (w, h) in [(1080.0, 2400.0), (2400.0, 1080.0)] {
            let (p, tx) = start(w, h);
            let _ = (tx.send(Cmd::Mode(Some(CURVE.turned(w / h)))), tx.send(touch(0.25, 0.3, true)), tx.send(touch(0.25, 0.3, false)));
            ms(2500).await;
            let e = p.0.lock().unwrap().3.clone();
            assert_eq!(e.iter().map(|e| e.0).collect::<Vec<_>>(), [true, false]);
            assert!((e[0].1 - 0.25 * w).hypot(e[0].2 - 0.3 * h) < 5.0, "{e:?}");
        }
    }

    #[tokio::test]
    async fn a_long_press_is_not_shortened_by_the_way() {
        let (p, tx) = start(1080.0, 2400.0);
        let _ = (tx.send(Cmd::Mode(Some(CURVE))), tx.send(touch(0.5, 0.4, true)));
        ms(600).await; // shorter than the way there
        let _ = tx.send(touch(0.5, 0.4, false));
        ms(2500).await;
        let e = p.0.lock().unwrap().3.clone();
        assert_eq!(e.len(), 2);
        assert!(e[1].3 - e[0].3 >= Duration::from_millis(580), "{:?}", e[1].3 - e[0].3);
    }

    #[tokio::test]
    async fn a_release_forgets_what_waits() {
        let (p, tx) = start(1080.0, 2400.0);
        let _ = (tx.send(Cmd::Mode(Some(CURVE))), tx.send(touch(0.9, 0.9, true)), tx.send(touch(0.9, 0.9, false)));
        ms(200).await; // on its way
        let _ = tx.send(Cmd::Release);
        ms(2500).await;
        assert!(p.0.lock().unwrap().3.is_empty());
        let _ = tx.send(touch(0.1, 0.1, true));
        ms(1200).await;
        assert!(p.0.lock().unwrap().2);
        let _ = tx.send(Cmd::Release);
        ms(100).await;
        assert!(!p.0.lock().unwrap().2);
    }
}
