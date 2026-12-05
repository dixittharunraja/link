// Grabs a monitor for streaming (remote control, extended screens and the guest remote control).
//
// The picture comes from DXGI Desktop Duplication: the GPU tells us the moment the screen changes and
// hands over the new image, so a frame is on its way within a millisecond or two of the change
// instead of waiting for the next tick of a timer, and an unchanged screen costs nothing. Every
// supported Windows (10 and later) has it.
//
// A monitor is captured once however many sessions show it (a guest and a paired phone, or two
// phones on the main screen): the first session to ask for it starts a capture thread (a hub), every
// session subscribes to it, and the thread ends when the last one leaves. Windows lets one process
// duplicate an output only so many times, and capturing twice would cost twice anyway.
//
// The picture is kept in one BGRA buffer, the GPU's own byte order, from one frame to the next. DXGI
// says which parts of the desktop changed, so only those are copied out of the GPU's texture, and the
// mouse pointer is drawn into the buffer with the pixels under it saved, so moving it only touches
// the pointer's own small square. Each frame also says which rows changed since the subscriber took
// its previous one, so its encoder's colour conversion can skip the rest.

use std::collections::VecDeque;
use std::ops::Range;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock, Weak};
use std::time::{Duration, Instant};

use crate::core::cursor;
use crate::core::rtc_share::{pick_monitor, Display};

/// The most pictures a second a monitor is captured at.
const HUB_FRAME_RATE: f32 = 60.0;
/// How long the capture thread waits for the screen to change before it checks whether anyone is
/// still watching.
const HUB_WAIT: Duration = Duration::from_millis(50);
/// How many pictures' changed rows the hub remembers. A subscriber further behind than this gets the
/// whole picture as changed.
const HUB_HISTORY: usize = 64;
/// How long the monitor that was looked up is trusted while it is not being duplicated. Looking a
/// monitor up enumerates every display, which is too slow to do for every frame; while DXGI
/// duplicates it, a monitor that goes away shows up as an error instead, so it is not looked up at all.
const MONITOR_RECHECK: Duration = Duration::from_secs(1);
/// After DXGI could not open a monitor, how long before it is tried again.
const REOPEN_AFTER_FAILURE: Duration = Duration::from_secs(2);
/// After a duplication was interrupted (usually a display mode change), how long before reopening.
const REOPEN_AFTER_INTERRUPTION: Duration = Duration::from_millis(200);

/// The current picture of the monitor, mouse pointer included.
pub struct Frame<'a> {
    /// `width * height * 4` bytes, blue, green, red and an unused byte per pixel, rows top-down.
    pub bgra: &'a [u8],
    pub width: u32,
    pub height: u32,
    /// The rows that changed since the previous frame was taken. Every row after the size changed.
    pub changed: Range<u32>,
}

/// What waiting for the screen gave.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// The picture changed; the frame has it.
    Fresh,
    /// Nothing changed in the time waited.
    Idle,
    /// There is no such monitor right now.
    Missing,
}

/// The smallest range covering both.
fn union(a: Option<Range<u32>>, b: Option<Range<u32>>) -> Option<Range<u32>> {
    match (a, b) {
        (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => Some(a.start.min(b.start)..a.end.max(b.end)),
        (Some(a), Some(b)) => Some(if a.is_empty() { b } else { a }),
        (a, b) => a.or(b),
    }
}

// ---- the shared capture of one monitor ----

/// Which monitor a hub captures: the main one, or the extra monitor with this id.
type Key = (Display, u32);

fn key(display: Display, screen: u32) -> Key {
    match display {
        Display::Primary => (Display::Primary, 0),
        Display::Extended => (Display::Extended, screen),
    }
}

/// The newest picture of a monitor, as every subscriber sees it.
#[derive(Default)]
struct Picture {
    bgra: Vec<u8>,
    width: u32,
    height: u32,
    /// Counts the pictures published; 0 before the first.
    seq: u64,
    /// The rows each of the latest pictures changed, oldest first.
    history: VecDeque<(u64, Range<u32>)>,
}

impl Picture {
    /// The rows changed since picture `seen` (which the subscriber already has).
    fn changed_since(&self, seen: u64) -> Range<u32> {
        if seen >= self.seq {
            return 0..0;
        }
        match self.history.front() {
            Some((oldest, _)) if *oldest <= seen + 1 => {
                self.history.iter().filter(|(seq, _)| *seq > seen).fold(0..0, |all, (_, rows)| union(Some(all), Some(rows.clone())).unwrap_or(0..0))
            }
            _ => 0..self.height,
        }
    }

    /// Takes in a new picture from the capturer; false when nothing in it changed.
    fn publish(&mut self, frame: Frame<'_>) -> bool {
        let resized = (self.width, self.height) != (frame.width, frame.height) || self.bgra.len() != frame.bgra.len();
        let rows = if resized {
            self.bgra.clear();
            self.bgra.extend_from_slice(frame.bgra);
            (self.width, self.height) = (frame.width, frame.height);
            self.history.clear();
            0..frame.height
        } else {
            let row_bytes = frame.width as usize * 4;
            let rows = frame.changed.start.min(frame.height)..frame.changed.end.min(frame.height);
            let bytes = rows.start as usize * row_bytes..rows.end as usize * row_bytes;
            self.bgra[bytes.clone()].copy_from_slice(&frame.bgra[bytes]);
            rows
        };
        if rows.is_empty() {
            return false;
        }
        self.seq += 1;
        self.history.push_back((self.seq, rows));
        if self.history.len() > HUB_HISTORY {
            self.history.pop_front();
        }
        true
    }
}

struct Hub {
    picture: RwLock<Picture>,
    /// The newest picture's `seq`, signalled through `news` whenever it changes.
    latest: Mutex<u64>,
    news: Condvar,
    /// The monitor could not be found the last time the capture thread looked.
    missing: AtomicBool,
}

/// Every running hub. Weak, so a hub goes away with its last subscriber.
static HUBS: Mutex<Vec<(Key, Weak<Hub>)>> = Mutex::new(Vec::new());

/// The hub capturing this monitor, started if nobody is watching it yet.
fn join_hub(key: Key) -> Option<Arc<Hub>> {
    let mut hubs = HUBS.lock().ok()?;
    if let Some(hub) = hubs.iter().find(|(k, _)| *k == key).and_then(|(_, hub)| hub.upgrade()) {
        return Some(hub);
    }
    hubs.retain(|(_, hub)| hub.strong_count() > 0);
    let hub = Arc::new(Hub { picture: RwLock::default(), latest: Mutex::new(0), news: Condvar::new(), missing: AtomicBool::new(false) });
    let worker = hub.clone();
    let name = match key.0 {
        Display::Primary => "capture-hub".to_string(),
        Display::Extended => format!("capture-hub-{}", key.1),
    };
    if let Err(e) = std::thread::Builder::new().name(name).spawn(move || run_hub(worker, key)) {
        log::warn!("[RemoteControl] could not start capturing the screen: {e}");
        return None;
    }
    hubs.push((key, Arc::downgrade(&hub)));
    Some(hub)
}

/// True, and the hub is unregistered, once nobody but its own thread holds it. Checked under the
/// registry's lock, so a newcomer either finds the hub still running or starts a new one.
fn hub_abandoned(hub: &Arc<Hub>) -> bool {
    let Ok(mut hubs) = HUBS.lock() else { return true };
    if Arc::strong_count(hub) > 1 {
        return false;
    }
    hubs.retain(|(_, h)| !std::ptr::eq(h.as_ptr(), Arc::as_ptr(hub)));
    true
}

/// The capture thread of one hub: captures until the last subscriber is gone.
fn run_hub(hub: Arc<Hub>, (display, screen): Key) {
    let mut capturer = Capturer::new(HUB_FRAME_RATE);
    while !hub_abandoned(&hub) {
        let changed = match capturer.next(display, screen, HUB_WAIT) {
            Next::Fresh => true,
            // DXGI reports pointer moves itself; this catches a pointer that changed shape in place.
            Next::Idle => capturer.refresh(),
            Next::Missing => {
                hub.missing.store(true, Ordering::Relaxed);
                false
            }
        };
        if !changed {
            continue;
        }
        let Some(frame) = capturer.frame() else { continue };
        hub.missing.store(false, Ordering::Relaxed);
        let Ok(mut picture) = hub.picture.write() else { continue };
        if !picture.publish(frame) {
            continue;
        }
        let seq = picture.seq;
        drop(picture);
        if let Ok(mut latest) = hub.latest.lock() {
            *latest = seq;
        }
        hub.news.notify_all();
    }
}

/// One session's view of a monitor's shared capture.
#[derive(Default)]
pub struct Subscription {
    hub: Option<(Key, Arc<Hub>)>,
    /// The `seq` of the picture this subscriber last took, and that picture's size.
    seen: u64,
    seen_size: (u32, u32),
}

impl Subscription {
    /// Waits up to `wait` for the screen to change since the last frame was taken. `screen` is the
    /// id of the extra monitor an extended session shows; it may change while the session runs.
    pub fn next(&mut self, display: Display, screen: u32, wait: Duration) -> Next {
        let key = key(display, screen);
        if self.hub.as_ref().is_none_or(|(k, _)| *k != key) {
            // Another monitor: start over from its current picture.
            self.hub = join_hub(key).map(|hub| (key, hub));
            (self.seen, self.seen_size) = (0, (0, 0));
        }
        let Some((_, hub)) = self.hub.as_ref() else {
            std::thread::sleep(wait.min(Duration::from_millis(33)));
            return Next::Missing;
        };
        let Ok(latest) = hub.latest.lock() else { return Next::Missing };
        let seen = self.seen;
        let (latest, _) = match hub.news.wait_timeout_while(latest, wait, |latest| *latest <= seen) {
            Ok(waited) => waited,
            Err(_) => return Next::Missing,
        };
        if *latest > seen {
            Next::Fresh
        } else if hub.missing.load(Ordering::Relaxed) {
            Next::Missing
        } else {
            Next::Idle
        }
    }

    /// Hands the current picture to `use_frame`, or None before the first one. Taking it starts a
    /// new count of changed rows. The picture is only read while `use_frame` runs, alongside other
    /// subscribers reading it; the next picture waits until they are done.
    pub fn with_frame<R>(&mut self, use_frame: impl FnOnce(Frame<'_>) -> R) -> Option<R> {
        let (_, hub) = self.hub.as_ref()?;
        let picture = hub.picture.read().ok()?;
        if picture.seq == 0 {
            return None;
        }
        let size = (picture.width, picture.height);
        let changed = if size != self.seen_size { 0..picture.height } else { picture.changed_since(self.seen) };
        (self.seen, self.seen_size) = (picture.seq, size);
        Some(use_frame(Frame { bgra: &picture.bgra, width: picture.width, height: picture.height, changed }))
    }
}

// ---- capturing one monitor ----

/// The monitor a display and screen id were last looked up as.
struct Chosen {
    display: Display,
    screen: u32,
    monitor: Option<xcap::Monitor>,
    at: Instant,
}

/// Captures one monitor with DXGI, for a hub's thread.
struct Capturer {
    chosen: Option<Chosen>,
    /// The monitor's id the current duplication was opened for.
    opened_for: Option<u32>,
    #[cfg(windows)]
    dxgi: Option<dxgi::Duplication>,
    /// Do not open a duplication again before this, after one failed or was interrupted.
    retry_at: Instant,
    /// The picture, pointer included, in BGRA.
    image: Vec<u8>,
    width: u32,
    height: u32,
    has_picture: bool,
    /// The buffer holds what the open duplication last copied, so its next picture can be copied in
    /// by the changed parts only. False after (re)opening, when the next one is copied whole.
    current: bool,
    /// Rows changed since the last [`Self::frame`].
    changed: Option<Range<u32>>,
    pointer: cursor::Drawn,
    origin: (i32, i32),
    last_output: Instant,
    min_interval: Duration,
}

impl Capturer {
    fn new(max_frame_rate: f32) -> Self {
        Self {
            chosen: None,
            opened_for: None,
            #[cfg(windows)]
            dxgi: None,
            retry_at: Instant::now(),
            image: Vec::new(),
            width: 0,
            height: 0,
            has_picture: false,
            current: false,
            changed: None,
            pointer: cursor::Drawn::default(),
            origin: (0, 0),
            last_output: Instant::now() - Duration::from_secs(1),
            min_interval: Duration::from_secs_f32(1.0 / max_frame_rate),
        }
    }

    /// Redraws the pointer where it is now, if it moved; true when that changed the picture.
    fn refresh(&mut self) -> bool {
        if !self.has_picture {
            return false;
        }
        let now = cursor::current();
        if self.pointer.shows(now) {
            return false;
        }
        let erased = self.pointer.erase(&mut self.image, self.width);
        let drawn = self.pointer.draw(&mut self.image, self.width, self.height, self.origin, now);
        self.changed = union(self.changed.take(), union(erased, drawn));
        self.last_output = Instant::now();
        true
    }

    /// The current picture, or None before the first one. Taking it starts a new count of changed rows.
    fn frame(&mut self) -> Option<Frame<'_>> {
        if !self.has_picture {
            return None;
        }
        let changed = self.changed.take().unwrap_or(0..0);
        Some(Frame { bgra: &self.image, width: self.width, height: self.height, changed })
    }

    /// The monitor to capture, looked up again only when the request changed, or now and then while
    /// it is not being duplicated (see [`MONITOR_RECHECK`]).
    fn monitor(&mut self, display: Display, screen: u32) -> Option<xcap::Monitor> {
        #[cfg(windows)]
        let duplicating = self.dxgi.is_some();
        #[cfg(not(windows))]
        let duplicating = false;
        let reusable = self
            .chosen
            .as_ref()
            .is_some_and(|c| c.display == display && c.screen == screen && (duplicating || c.at.elapsed() < MONITOR_RECHECK));
        if !reusable {
            self.chosen = Some(Chosen { display, screen, monitor: pick_monitor(display, screen), at: Instant::now() });
        }
        self.chosen.as_ref().and_then(|c| c.monitor.clone())
    }

    fn pace(&mut self) {
        let since = self.last_output.elapsed();
        if since < self.min_interval {
            std::thread::sleep(self.min_interval - since);
        }
    }

    /// The buffer was rewritten (`rows` of it, or all after a resize): put the pointer back on top.
    fn after_new_picture(&mut self, rows: Option<Range<u32>>) {
        let drawn = self.pointer.draw(&mut self.image, self.width, self.height, self.origin, cursor::current());
        self.changed = union(self.changed.take(), union(rows, drawn));
        self.has_picture = true;
        self.last_output = Instant::now();
    }

    /// Waits up to `wait` for the screen to change.
    #[cfg(not(windows))]
    fn next(&mut self, _display: Display, _screen: u32, wait: Duration) -> Next {
        std::thread::sleep(wait);
        Next::Missing
    }

    /// Waits up to `wait` for the screen to change.
    #[cfg(windows)]
    fn next(&mut self, display: Display, screen: u32, wait: Duration) -> Next {
        let id = self.monitor(display, screen).and_then(|m| m.id().ok());
        if self.opened_for != id {
            // Another monitor (or none): the old duplication is of no use.
            self.dxgi = None;
            self.opened_for = id;
        }
        let Some(id) = id else {
            std::thread::sleep(wait.min(Duration::from_millis(33)));
            return Next::Missing;
        };
        if self.dxgi.is_none() {
            let now = Instant::now();
            if now < self.retry_at {
                std::thread::sleep(wait.min(self.retry_at - now));
                return Next::Idle;
            }
            match dxgi::Duplication::open(id) {
                Ok(d) => {
                    log::info!("[RemoteControl] capturing monitor {id} with DXGI ({}x{})", d.width, d.height);
                    self.origin = d.origin;
                    self.dxgi = Some(d);
                    // The first picture of a new duplication is the whole desktop, still or not.
                    self.current = false;
                    self.pointer.forget();
                }
                Err(reason) => {
                    // Possible for a moment while the desktop switches (a UAC prompt, the lock
                    // screen, a display mode change); nothing else can capture those either.
                    log::info!("[RemoteControl] cannot capture monitor {id} yet ({reason}); retrying");
                    self.retry_at = now + REOPEN_AFTER_FAILURE;
                    std::thread::sleep(wait.min(REOPEN_AFTER_FAILURE));
                    return Next::Idle;
                }
            }
        }
        self.pace();
        let Some(duplication) = self.dxgi.as_mut() else { return Next::Idle };
        let outcome = match duplication.wait(wait) {
            Ok(dxgi::Waited::Idle) => return Next::Idle,
            Ok(dxgi::Waited::PointerOnly) => return if self.refresh() { Next::Fresh } else { Next::Idle },
            Ok(dxgi::Waited::Picture) => {
                // The pointer comes out first, so the parts that did not change are left clean.
                let erased = self.pointer.erase(&mut self.image, self.width);
                let whole = !self.current;
                duplication.copy_picture(&mut self.image, whole).map(|(width, height, rows)| (erased, width, height, rows))
            }
            Err(reason) => Err(reason),
        };
        match outcome {
            Ok((erased, width, height, rows)) => {
                if (width, height) != (self.width, self.height) {
                    (self.width, self.height) = (width, height);
                    self.changed = Some(0..height);
                }
                self.current = true;
                self.after_new_picture(union(erased, Some(rows)));
                Next::Fresh
            }
            Err(reason) => {
                // Usually the display mode changed (another phone's monitor came or went): open it
                // again shortly. Viewers keep the last picture meanwhile.
                log::info!("[RemoteControl] DXGI capture of monitor {id} was interrupted ({reason}); reopening");
                self.dxgi = None;
                self.chosen = None;
                self.current = false;
                // The buffer may hold the pointer's pixels erased above but not redrawn.
                self.pointer.forget();
                self.retry_at = Instant::now() + REOPEN_AFTER_INTERRUPTION;
                Next::Idle
            }
        }
    }
}

#[cfg(windows)]
mod dxgi;

/// Copies a `width` x `height` BGRA picture of `pitch` bytes a row into `dst`, turned clockwise by
/// `turns` quarter turns, as the desktop of a monitor rotated that way shows it. Returns the turned
/// picture's size.
#[cfg_attr(not(windows), allow(dead_code))]
fn rotate_into(src: &[u8], pitch: usize, width: usize, height: usize, turns: u8, dst: &mut Vec<u8>) -> (u32, u32) {
    let (out_w, out_h) = if turns % 2 == 1 { (height, width) } else { (width, height) };
    dst.resize(out_w * out_h * 4, 0);
    for (y, row) in dst.chunks_exact_mut(out_w * 4).enumerate() {
        for (x, out) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            // Where this desktop pixel is in the GPU's unrotated picture.
            let (sx, sy) = match turns % 4 {
                1 => (y, out_w - 1 - x),
                2 => (out_w - 1 - x, out_h - 1 - y),
                3 => (out_h - 1 - y, x),
                _ => (x, y),
            };
            let at = sy * pitch + sx * 4;
            out.copy_from_slice(&src[at..at + 4]);
        }
    }
    (out_w as u32, out_h as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_rows_are_merged() {
        assert_eq!(union(Some(5..9), Some(2..6)), Some(2..9));
        assert_eq!(union(None, Some(2..6)), Some(2..6));
        assert_eq!(union(Some(0..0), Some(2..6)), Some(2..6));
        assert_eq!(union(None, None), None);
    }

    fn frame(bgra: &[u8], width: u32, height: u32, changed: Range<u32>) -> Frame<'_> {
        Frame { bgra, width, height, changed }
    }

    #[test]
    fn each_subscriber_gets_the_rows_changed_since_its_own_last_picture() {
        let (w, h) = (4u32, 10u32);
        let mut screen = vec![0u8; (w * h * 4) as usize];
        let mut picture = Picture::default();
        assert!(picture.publish(frame(&screen, w, h, 0..h)), "the first picture is published whole");
        assert_eq!(picture.changed_since(0), 0..h);
        screen[(w * 4 * 2) as usize] = 9;
        assert!(picture.publish(frame(&screen, w, h, 2..3)));
        screen[(w * 4 * 7) as usize] = 9;
        assert!(picture.publish(frame(&screen, w, h, 7..8)));
        assert_eq!(picture.bgra, screen, "only the changed rows were copied, and that was enough");
        assert_eq!(picture.changed_since(2), 7..8, "a subscriber that is up to date with picture 2");
        assert_eq!(picture.changed_since(1), 2..8, "one that is a picture further behind");
        assert_eq!(picture.changed_since(3), 0..0);
        assert!(!picture.publish(frame(&screen, w, h, 0..0)), "nothing changed, nothing published");
    }

    #[test]
    fn a_subscriber_too_far_behind_gets_the_whole_picture() {
        let (w, h) = (2u32, 4u32);
        let screen = vec![0u8; (w * h * 4) as usize];
        let mut picture = Picture::default();
        for _ in 0..HUB_HISTORY + 5 {
            picture.publish(frame(&screen, w, h, 1..2));
        }
        assert_eq!(picture.changed_since(1), 0..h);
        assert_eq!(picture.changed_since(picture.seq - 1), 1..2);
    }

    #[test]
    fn a_rotated_monitor_is_turned_upright() {
        // A 3x2 picture with each pixel's first byte numbering it row by row.
        let (w, h) = (3usize, 2usize);
        let src: Vec<u8> = (0..(w * h) as u8).flat_map(|i| [i, 0, 0, 255]).collect();
        let firsts = |turns: u8| {
            let mut dst = Vec::new();
            let size = rotate_into(&src, w * 4, w, h, turns, &mut dst);
            (size, dst.as_chunks::<4>().0.iter().map(|p| p[0]).collect::<Vec<_>>())
        };
        // 0 1 2
        // 3 4 5
        assert_eq!(firsts(0), ((3, 2), vec![0, 1, 2, 3, 4, 5]));
        // Turned clockwise, the left column becomes the top row.
        assert_eq!(firsts(1), ((2, 3), vec![3, 0, 4, 1, 5, 2]));
        assert_eq!(firsts(2), ((3, 2), vec![5, 4, 3, 2, 1, 0]));
        assert_eq!(firsts(3), ((2, 3), vec![2, 5, 1, 4, 0, 3]));
    }

    /// Needs a desktop session with a GPU, so it only runs when asked for. Two subscribers of the
    /// main screen share one capture.
    #[test]
    #[ignore]
    fn the_primary_monitor_is_captured_once_for_two_subscribers() {
        let (mut a, mut b) = (Subscription::default(), Subscription::default());
        let started = Instant::now();
        let mut got = false;
        while !got && started.elapsed() < Duration::from_secs(5) {
            got = a.next(Display::Primary, 0, Duration::from_millis(100)) == Next::Fresh;
        }
        assert!(got, "no picture within 5 seconds");
        assert_eq!(b.next(Display::Primary, 0, Duration::from_millis(100)), Next::Fresh, "the second sees the same picture at once");
        let (width, height) = a.with_frame(|f| (f.width, f.height)).expect("a picture");
        assert!(width > 0 && height > 0);
        assert!(Arc::ptr_eq(&a.hub.as_ref().unwrap().1, &b.hub.as_ref().unwrap().1), "one capture");
        println!("captured {width}x{height}");
    }
}

mod i420;
pub use i420::I420;
