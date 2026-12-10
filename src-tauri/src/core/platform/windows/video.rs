// The PC's screen for the core's video streams: Desktop Duplication (screen_capture), shrunk to what the viewer
// can show, converted to I420 and encoded as H.264 by the GPU or OpenH264 (h264_encoder). The core decides when a
// keyframe is due and what bitrate the viewer's link allows; this only carries those out. One thread per stream.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use image::imageops::FilterType;

use super::h264_encoder::H264Encoder;
use crate::core::platform::{Video, VideoInput, VideoSource};
use crate::core::rtc_share::{fit_scale_within, Display};
use super::screen_capture::{Frame, Next, Subscription, I420};
use crate::error::LinkError;

/// How long the capture waits for the screen to change before it checks on the stream.
const CAPTURE_WAIT: Duration = Duration::from_millis(50);
/// A still screen is sent again this often, so the viewer can tell the stream is alive. A viewer that lost
/// something asks for a keyframe, which the core passes on.
const IDLE_REFRESH: Duration = Duration::from_secs(1);
/// Consecutive misses of an extended screen before the core is told it is gone (it was probably renumbered).
const MISSING_REPORT_EVERY: u32 = 15;

/// What the core asks of a running stream.
#[derive(Default)]
struct Steer {
    stop: AtomicBool,
    keyframe: AtomicBool,
    bitrate: AtomicU32,
}

/// A running stream: how to steer it and the thread that encodes it.
type Running = (Arc<Steer>, std::thread::JoinHandle<()>);

/// The screen as video, per stream id.
pub struct WindowsVideo {
    config_dir: PathBuf,
    streams: Mutex<HashMap<u32, Running>>,
}

impl WindowsVideo {
    /// `config_dir` is where the downloaded H.264 library lives.
    pub fn new(config_dir: PathBuf) -> Self {
        Self { config_dir, streams: Mutex::default() }
    }

    fn steer(&self, id: u32) -> Option<Arc<Steer>> {
        self.streams.lock().unwrap_or_else(|e| e.into_inner()).get(&id).map(|(steer, _)| steer.clone())
    }
}

impl Video for WindowsVideo {
    fn video_start(&self, id: u32, source: VideoSource, max_long: u32, max_short: u32, fps: u32, bitrate_bps: u32, into: Arc<VideoInput>) -> Option<String> {
        let VideoSource::Screen { extended } = source else { return Some("unsupported".into()) };
        let encoder = match H264Encoder::new(&self.config_dir, bitrate_bps, fps as f32) {
            Ok(encoder) => encoder,
            Err(e) => return Some(e.message),
        };
        let steer = Arc::new(Steer { bitrate: AtomicU32::new(bitrate_bps), ..Steer::default() });
        let display = if extended { Display::Extended } else { Display::Primary };
        let stream = Stream { encoder, display, limit: (max_long, max_short), into, steer: steer.clone() };
        match std::thread::Builder::new().name("screen-capture".into()).spawn(move || stream.run()) {
            Ok(thread) => {
                self.streams.lock().unwrap_or_else(|e| e.into_inner()).insert(id, (steer, thread));
                None
            }
            Err(e) => Some(e.to_string()),
        }
    }

    fn video_keyframe(&self, id: u32) {
        if let Some(steer) = self.steer(id) {
            steer.keyframe.store(true, Ordering::Relaxed);
        }
    }

    fn video_bitrate(&self, id: u32, bitrate_bps: u32) {
        if let Some(steer) = self.steer(id) {
            steer.bitrate.store(bitrate_bps, Ordering::Relaxed);
        }
    }

    fn video_stop(&self, id: u32) {
        let Some((steer, thread)) = self.streams.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) else { return };
        steer.stop.store(true, Ordering::Relaxed);
        // It notices within one capture wait (plus the picture being encoded).
        let _ = thread.join();
    }

    fn video_ready(&self) -> bool {
        super::h264_encoder::hardware_available() || crate::core::openh264_lib::is_installed(&self.config_dir)
    }

    fn asks_before_sharing(&self) -> bool {
        false
    }
}

/// Everything one stream's thread owns.
struct Stream {
    encoder: H264Encoder,
    display: Display,
    limit: (u32, u32),
    into: Arc<VideoInput>,
    steer: Arc<Steer>,
}

impl Stream {
    /// Captures, encodes and hands over pictures until stopped, or until the core stops taking them.
    fn run(mut self) {
        log::info!("[RemoteControl] encoding the screen with {}", self.encoder.name());
        let mut capture = Subscription::default();
        let mut yuv = I420::default();
        let (mut last_sent, mut missing) = (Instant::now(), 0u32);
        // The bitrate the encoder was given, and for which size: it starts over with its configured one whenever
        // the size changes.
        let mut applied: Option<(u32, (u32, u32))> = None;
        let mut size = None;
        while !self.steer.stop.load(Ordering::Relaxed) {
            let keyframe = self.steer.keyframe.load(Ordering::Relaxed);
            match capture.next(self.display, self.into.screen(), CAPTURE_WAIT) {
                Next::Fresh => {}
                Next::Missing => {
                    missing += 1;
                    if self.display == Display::Extended && missing % MISSING_REPORT_EVERY == 0 {
                        self.into.missing();
                    }
                    continue;
                }
                Next::Idle if last_sent.elapsed() < IDLE_REFRESH && !keyframe => continue,
                Next::Idle => {}
            }
            missing = 0;
            if self.steer.keyframe.swap(false, Ordering::Relaxed) {
                self.encoder.force_keyframe();
            }
            let wanted = self.steer.bitrate.load(Ordering::Relaxed);
            if let Some(size) = size
                && applied != Some((wanted, size)) {
                    self.encoder.set_bitrate(wanted);
                    applied = Some((wanted, size));
                }
            let (data, dims) = match capture.with_frame(|frame| encode(&mut self.encoder, frame, &mut yuv, self.limit)) {
                Some(Ok(Some(picture))) => picture,
                // No encoder left (the hardware one failed and OpenH264 is not installed): the stream ends, and the
                // viewer's next request asks for the download.
                Some(Err(e)) => {
                    self.into.failed(e.message);
                    return;
                }
                _ => continue,
            };
            if size != Some(dims) {
                size = Some(dims);
                self.into.size(dims.0, dims.1);
            }
            last_sent = Instant::now();
            if !self.into.push(data) {
                return;
            }
        }
    }
}

/// An encoded picture and its size.
type Encoded = (Vec<u8>, (u32, u32));

/// Shrinks the picture to `limit` and encodes it as H.264 (Annex B), with its size. None when it produced nothing to
/// send; an error when there is no encoder left.
fn encode(encoder: &mut H264Encoder, frame: Frame<'_>, yuv: &mut I420, limit: (u32, u32)) -> Result<Option<Encoded>, LinkError> {
    let scale = fit_scale_within(frame.width, frame.height, limit);
    // H.264 4:2:0 needs even dimensions.
    let width = ((frame.width as f64 * scale).round() as u32).max(2) & !1;
    let height = ((frame.height as f64 * scale).round() as u32).max(2) & !1;
    if scale >= 1.0 {
        // Already small enough: converted straight from the captured picture, dropping a last odd row or column,
        // and only the rows that changed.
        let rows = frame.changed.start as usize..frame.changed.end as usize;
        yuv.fill(frame.bgra, frame.width as usize * 4, width as usize, height as usize, Some(rows));
    } else {
        // Resizing treats the four channels alike, so BGRA comes out as BGRA.
        let Some(source) = image::ImageBuffer::<image::Rgba<u8>, &[u8]>::from_raw(frame.width, frame.height, frame.bgra) else { return Ok(None) };
        let resized = image::imageops::resize(&source, width, height, FilterType::Triangle);
        yuv.fill(resized.as_raw(), width as usize * 4, width as usize, height as usize, None);
    }
    let bytes = encoder.encode(&*yuv)?;
    Ok((!bytes.is_empty()).then_some((bytes, (width, height))))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs a desktop, and a GPU encoder or the downloaded H.264 library: captures, converts and encodes the real
    /// screen and prints how long that takes.
    #[test]
    #[ignore]
    fn the_real_screen_is_captured_and_encoded() {
        let config_dir = PathBuf::from(std::env::var("APPDATA").unwrap()).join("Link");
        let mut encoder = H264Encoder::new(&config_dir, 12_000_000, 60.0).expect("no H.264 encoder");
        let mut capture = Subscription::default();
        let mut yuv = I420::default();
        let (mut grab, mut work, mut bytes, mut frames) = (Duration::ZERO, Duration::ZERO, 0usize, 0u32);
        while frames < 30 {
            let t = Instant::now();
            capture.next(Display::Primary, 0, Duration::from_millis(100));
            grab += t.elapsed();
            let t = Instant::now();
            if let Some((data, _)) = capture.with_frame(|frame| encode(&mut encoder, frame, &mut yuv, (2340, 1080))).expect("no picture").expect("no encoder") {
                bytes += data.len();
            }
            work += t.elapsed();
            frames += 1;
        }
        println!("{}: per frame: capture {:?}, convert+encode {:?}, {} bytes", encoder.name(), grab / frames, work / frames, bytes / frames as usize);
    }
}
