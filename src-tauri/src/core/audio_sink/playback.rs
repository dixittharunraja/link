// Playback of a received stream (another device's audio sink or microphone) through the platform
// (core/platform `Audio`): the platform pulls from an `AudioOutput` each period (WASAPI's render event,
// Android's AudioTrack writes), and the core fills it from the network.
//
// Audio arrives from the network in 10 ms packets with jitter, so it passes through a small adaptive
// buffer: playback starts once START_BUFFER_MS is queued, the target grows a step each time the
// buffer runs dry, gives a step back after SHRINK_AFTER_MS without running dry, and a backlog more
// than BACKLOG_SLACK_MS above the target is dropped (the stream arrives as fast as it plays, so a
// backlog left by a burst would otherwise never drain).

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use super::delay::DelayLine;

const START_BUFFER_MS: u32 = 30;
const MAX_BUFFER_MS: u32 = 120;
const GROW_STEP_MS: u32 = 15;
const SHRINK_AFTER_MS: u32 = 15_000;
const BACKLOG_SLACK_MS: u32 = 60;
// The most audio ever held; anything older is stale by the time it could play.
const CAPACITY_MS: u32 = 2_000;

/// Where and how loud one service plays, changed from the UI at any time. A running player picks a
/// new volume up on its next period and reopens its endpoint when the device changes.
pub struct OutputSettings {
    volume_bits: AtomicU32,
    device: Mutex<Option<String>>,
    generation: AtomicU32,
    // Only a local output's copy is delayed (delay.rs); a received stream plays as soon as it can.
    delay_ms: AtomicU32,
}

impl Default for OutputSettings {
    fn default() -> Self {
        Self { volume_bits: AtomicU32::new(1.0f32.to_bits()), device: Mutex::new(None), generation: AtomicU32::new(0), delay_ms: AtomicU32::new(0) }
    }
}

impl OutputSettings {
    pub fn set_volume(&self, volume: f32) {
        let volume = if volume.is_finite() { volume.clamp(0.0, 4.0) } else { 1.0 };
        self.volume_bits.store(volume.to_bits(), Ordering::Relaxed);
    }

    fn volume(&self) -> f32 {
        f32::from_bits(self.volume_bits.load(Ordering::Relaxed))
    }

    /// An empty or missing id follows the system default output.
    pub fn set_device(&self, id: Option<String>) {
        if let Ok(mut device) = self.device.lock() {
            *device = id.filter(|i| !i.is_empty());
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    fn device(&self) -> Option<String> {
        self.device.lock().ok().and_then(|d| d.clone())
    }

    pub fn set_delay_ms(&self, delay_ms: u32) {
        self.delay_ms.store(delay_ms.min(super::delay::MAX_DELAY_MS), Ordering::Relaxed);
    }

    fn delay_ms(&self) -> u32 {
        self.delay_ms.load(Ordering::Relaxed)
    }
}

enum Buffer {
    Network(Jitter),
    Local(DelayLine),
}

/// The adaptive buffer between the network and the platform's playback, in interleaved f32 samples.
pub(crate) struct Jitter {
    channels: usize,
    queue: VecDeque<f32>,
    capacity: usize,
    min_target: usize,
    max_target: usize,
    step: usize,
    slack: usize,
    shrink_after: usize,
    // In frames.
    target: usize,
    calm: usize,
    playing: bool,
}

impl Jitter {
    pub(crate) fn new(sample_rate: u32, channels: usize) -> Self {
        let frames = |ms: u32| (sample_rate as u64 * ms as u64 / 1000) as usize;
        let channels = channels.max(1);
        Self {
            channels,
            queue: VecDeque::with_capacity(frames(MAX_BUFFER_MS + BACKLOG_SLACK_MS) * channels),
            capacity: frames(CAPACITY_MS) * channels,
            min_target: frames(START_BUFFER_MS),
            max_target: frames(MAX_BUFFER_MS),
            step: frames(GROW_STEP_MS),
            slack: frames(BACKLOG_SLACK_MS),
            shrink_after: frames(SHRINK_AFTER_MS),
            target: frames(START_BUFFER_MS),
            calm: 0,
            playing: false,
        }
    }

    fn queued_frames(&self) -> usize {
        self.queue.len() / self.channels
    }

    pub(crate) fn push(&mut self, samples: &[i16]) {
        let whole = samples.len() - samples.len() % self.channels;
        self.queue.extend(samples[..whole].iter().map(|&s| s as f32 / 32768.0));
        if self.queue.len() > self.capacity {
            let excess = self.queue.len() - self.capacity;
            self.queue.drain(..excess);
        }
        let queued = self.queued_frames();
        if queued > self.target + self.slack {
            self.queue.drain(..(queued - self.target) * self.channels);
        }
    }

    /// Fills `out` (interleaved, a whole number of frames) with the next audio at `gain`, or with
    /// silence while the buffer is refilling.
    pub(crate) fn pull(&mut self, out: &mut [f32], gain: f32) {
        let channels = self.channels;
        if !self.playing && self.queued_frames() >= self.target {
            self.playing = true;
        }
        let mut written = 0;
        if self.playing {
            let wanted = out.len() / channels;
            let available = self.queued_frames();
            let frames = wanted.min(available);
            for (slot, sample) in out[..frames * channels].iter_mut().zip(self.queue.drain(..frames * channels)) {
                *slot = (sample * gain).clamp(-1.0, 1.0);
            }
            written = frames * channels;
            if frames < wanted {
                // Ran dry: wait for a fuller buffer than before, so the next stall is covered.
                self.playing = false;
                self.calm = 0;
                self.target = (self.target + self.step).min(self.max_target);
            } else {
                self.calm += frames;
                if self.calm >= self.shrink_after && self.target > self.min_target {
                    self.calm = 0;
                    self.target = self.target.saturating_sub(self.step).max(self.min_target);
                }
            }
        }
        out[written..].fill(0.0);
    }
}

/// One stream's audio as the platform plays it: the jitter buffer, with the listener's volume and output device.
#[derive(uniffi::Object)]
pub struct AudioOutput {
    settings: Arc<OutputSettings>,
    buffer: Mutex<Buffer>,
    sample_rate: u32,
    channels: u16,
    // A local output plays only on its own device: falling back to the default would copy the captured
    // sound back into the capture.
    #[cfg_attr(not(desktop), allow(dead_code))]
    exact_device: bool,
}

impl AudioOutput {
    pub fn new(settings: Arc<OutputSettings>, sample_rate: u32, channels: u16) -> Self {
        let channels = channels.clamp(1, 8);
        Self {
            settings,
            buffer: Mutex::new(Buffer::Network(Jitter::new(sample_rate, channels as usize))),
            sample_rate,
            channels,
            exact_device: false,
        }
    }

    /// A copy of this device's own sound for one extra output (local.rs), on that output only.
    pub(crate) fn local(settings: Arc<OutputSettings>, sample_rate: u32, channels: u16) -> Self {
        let channels = channels.clamp(1, 8);
        Self {
            settings,
            buffer: Mutex::new(Buffer::Local(DelayLine::new(sample_rate, channels as usize))),
            sample_rate,
            channels,
            exact_device: true,
        }
    }

    /// Queues decoded interleaved 16-bit samples.
    pub fn push(&self, samples: &[i16]) {
        if let Ok(mut buffer) = self.buffer.lock() {
            match &mut *buffer {
                Buffer::Network(jitter) => jitter.push(samples),
                Buffer::Local(line) => line.push(&samples.iter().map(|&s| s as f32 / 32768.0).collect::<Vec<_>>()),
            }
        }
    }

    /// Queues captured interleaved float samples (a local output's copy).
    pub(crate) fn push_float(&self, samples: &[f32]) {
        if let Ok(mut buffer) = self.buffer.lock()
            && let Buffer::Local(line) = &mut *buffer
        {
            line.push(samples);
        }
    }

    /// Fills `out` (interleaved, whole frames) with the next audio at the listener's volume, or silence.
    pub(crate) fn pull_into(&self, out: &mut [f32]) {
        let gain = self.settings.volume();
        match self.buffer.lock() {
            Ok(mut buffer) => match &mut *buffer {
                Buffer::Network(jitter) => jitter.pull(out, gain),
                Buffer::Local(line) => line.pull(out, gain, self.settings.delay_ms()),
            },
            Err(_) => out.fill(0.0),
        }
    }

    /// Whether the player must stay on the chosen device, never falling back to the default.
    #[cfg(desktop)]
    pub(crate) fn exact_device(&self) -> bool {
        self.exact_device
    }

    /// How much audio waits to be played.
    pub fn queued_ms(&self) -> u32 {
        let frames = self.buffer.lock().map(|b| match &*b {
            Buffer::Network(jitter) => jitter.queued_frames(),
            Buffer::Local(line) => line.queued_frames(),
        });
        frames.map(|f| (f as u64 * 1000 / self.sample_rate.max(1) as u64) as u32).unwrap_or(0)
    }

    /// Changes whenever the output device is chosen again; a running player reopens its endpoint.
    #[cfg(desktop)]
    pub(crate) fn generation(&self) -> u32 {
        self.settings.generation.load(Ordering::Relaxed)
    }

    #[cfg(desktop)]
    pub(crate) fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    #[cfg(desktop)]
    pub(crate) fn channels(&self) -> u16 {
        self.channels
    }

    /// The next `frames` frames (interleaved float), silence where nothing has arrived.
    pub(crate) fn read_samples(&self, frames: u32) -> Vec<f32> {
        let mut out = vec![0.0; frames.min(48_000) as usize * self.channels as usize];
        self.pull_into(&mut out);
        out
    }
}

#[uniffi::export]
impl AudioOutput {
    /// The next `frames` frames as little-endian 32-bit float bytes (interleaved), silence where nothing has
    /// arrived.
    pub fn read(&self, frames: u32) -> Vec<u8> {
        self.read_samples(frames).iter().flat_map(|s| s.to_le_bytes()).collect()
    }

    /// The output device the listener chose; None follows the system default.
    pub fn device_id(&self) -> Option<String> {
        self.settings.device()
    }
}

/// Plays a stream through the platform until dropped.
pub struct Player {
    audio: Arc<dyn crate::core::platform::Audio>,
    id: u32,
    output: Arc<AudioOutput>,
}

impl Player {
    pub fn start(audio: Arc<dyn crate::core::platform::Audio>, settings: Arc<OutputSettings>, sample_rate: u32, channels: u16) -> Result<Self, String> {
        Self::start_output(audio, Arc::new(AudioOutput::new(settings, sample_rate, channels)))
    }

    /// Plays `output`, which the caller keeps filling.
    pub(crate) fn start_output(audio: Arc<dyn crate::core::platform::Audio>, output: Arc<AudioOutput>) -> Result<Self, String> {
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (sample_rate, channels) = (output.sample_rate, output.channels);
        let (adapter, handed) = (audio.clone(), output.clone());
        match crate::core::platform::guarded(move || adapter.playback_start(id, sample_rate, channels, handed)) {
            Some(None) => Ok(Self { audio, id, output }),
            Some(Some(reason)) => Err(reason),
            None => Err("the platform's audio adapter failed".into()),
        }
    }

    /// Queues decoded interleaved 16-bit samples.
    pub fn push(&self, samples: &[i16]) {
        self.output.push(samples);
    }

    /// How far behind the sound is on this device: what waits in the buffer.
    pub fn latency_ms(&self) -> u32 {
        self.output.queued_ms()
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        let (audio, id) = (self.audio.clone(), self.id);
        let _ = crate::core::platform::guarded(move || audio.playback_stop(id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;
    const FRAMES_10MS: usize = 480;

    fn ten_ms(value: i16) -> Vec<i16> {
        vec![value; FRAMES_10MS * 2]
    }

    #[test]
    fn playback_waits_for_the_start_buffer_then_plays() {
        let mut jitter = Jitter::new(RATE, 2);
        let mut out = vec![1.0f32; FRAMES_10MS * 2];
        jitter.push(&ten_ms(1000));
        jitter.push(&ten_ms(1000));
        jitter.pull(&mut out, 1.0);
        assert!(out.iter().all(|&s| s == 0.0), "20 ms queued is under the 30 ms start buffer");
        jitter.push(&ten_ms(1000));
        jitter.pull(&mut out, 1.0);
        assert!(out.iter().all(|&s| (s - 1000.0 / 32768.0).abs() < 1e-6));
    }

    #[test]
    fn an_underrun_grows_the_target_and_a_calm_stretch_shrinks_it() {
        let mut jitter = Jitter::new(RATE, 2);
        let start = jitter.target;
        for _ in 0..3 {
            jitter.push(&ten_ms(1));
        }
        let mut out = vec![0f32; FRAMES_10MS * 2];
        for _ in 0..4 {
            jitter.pull(&mut out, 1.0);
        }
        assert_eq!(jitter.target, start + jitter.step, "running dry adds one step");
        // Fifteen calm seconds give the step back.
        let mut fed = 0;
        while fed < SHRINK_AFTER_MS / 10 + 10 {
            jitter.push(&ten_ms(1));
            if jitter.playing || jitter.queued_frames() >= jitter.target {
                jitter.pull(&mut out, 1.0);
            }
            fed += 1;
        }
        assert_eq!(jitter.target, start);
    }

    #[test]
    fn a_backlog_beyond_the_slack_is_dropped_to_the_target() {
        let mut jitter = Jitter::new(RATE, 2);
        for _ in 0..20 {
            jitter.push(&ten_ms(1));
        }
        assert!(jitter.queued_frames() <= jitter.target + jitter.slack);
    }

    #[test]
    fn volume_scales_and_clips() {
        let mut jitter = Jitter::new(RATE, 1);
        jitter.push(&vec![16384i16; FRAMES_10MS * 4]);
        let mut out = vec![0f32; 4];
        jitter.pull(&mut out, 3.0);
        assert!(out.iter().all(|&s| s == 1.0));
    }

}
