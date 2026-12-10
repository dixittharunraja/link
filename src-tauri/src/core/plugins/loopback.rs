// Audio capture through the platform (core/platform `Audio`): this device's system audio (the audio sink, a
// shared screen's sound) or its microphone (Remote Mic). The platform delivers 48 kHz interleaved 32-bit float,
// which Opus takes directly; the chunks reach async code through a channel.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use tokio::sync::mpsc;

#[derive(Clone, Copy, Debug)]
pub struct Format {
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
    pub is_float: bool,
}

/// What every capture delivers (see the top of this file).
pub const CAPTURE_FORMAT: Format = Format { sample_rate: 48_000, channels: 2, bits_per_sample: 32, is_float: true };

use crate::core::platform::{Audio, AudioDevice, AudioInput, CaptureSource};

/// Capture runs until this is dropped.
pub struct Capture {
    audio: Arc<dyn Audio>,
    id: u32,
}

impl Drop for Capture {
    fn drop(&mut self) {
        let (audio, id) = (self.audio.clone(), self.id);
        let _ = crate::core::platform::guarded(move || audio.capture_stop(id));
    }
}

pub type Chunks = mpsc::UnboundedReceiver<Vec<u8>>;

/// Starts capturing `source` with `channels` (`device_id` picks one where the platform offers a choice).
pub async fn start(audio: Arc<dyn Audio>, source: CaptureSource, channels: u16, device_id: Option<String>) -> Result<(Capture, Format, Chunks), crate::error::LinkError> {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (chunks_tx, chunks_rx) = mpsc::unbounded_channel();
    let input = Arc::new(AudioInput::new(chunks_tx));
    let adapter = audio.clone();
    match crate::core::platform::blocking(move || adapter.capture_start(id, source, channels, device_id, input)).await {
        Some(None) => Ok((Capture { audio, id }, Format { channels, ..CAPTURE_FORMAT }, chunks_rx)),
        Some(Some(reason)) => Err(format!("Audio capture could not start: {reason}").into()),
        None => Err("Audio capture could not start: the platform's audio adapter failed".into()),
    }
}

/// The devices whose audio can be captured; empty where there is no choice.
pub async fn list_devices(audio: Arc<dyn Audio>) -> Vec<AudioDevice> {
    crate::core::platform::blocking(move || audio.capture_devices()).await.unwrap_or_default()
}
