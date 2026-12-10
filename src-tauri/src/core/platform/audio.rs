// Audio capture and playback: the platform moves PCM, the core does the rest.

/// What the core captures: this device's system audio (the audio sink) or its microphone (Remote Mic).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum CaptureSource {
    System,
    Microphone,
}

/// An audio endpoint the user can pick.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// Where a capture's audio goes: 48 kHz interleaved 32-bit float, in chunks of any size.
#[derive(uniffi::Object)]
pub struct AudioInput {
    chunks: tokio::sync::mpsc::UnboundedSender<Vec<u8>>,
}

impl AudioInput {
    pub(crate) fn new(chunks: tokio::sync::mpsc::UnboundedSender<Vec<u8>>) -> Self {
        Self { chunks }
    }

    /// Hands over little-endian float bytes; false once the capture has ended on the core's side.
    pub(crate) fn push_bytes(&self, bytes: Vec<u8>) -> bool {
        self.chunks.send(bytes).is_ok()
    }

    #[cfg(test)]
    pub(crate) fn push_samples(&self, samples: &[f32]) {
        let _ = self.push_bytes(samples.iter().flat_map(|s| s.to_le_bytes()).collect());
    }
}

#[uniffi::export]
impl AudioInput {
    /// The next captured samples as little-endian 32-bit floats (bytes, so they cross the boundary in one
    /// copy); ignored after the capture ended.
    pub fn push(&self, samples: Vec<u8>) {
        let _ = self.push_bytes(samples);
    }
}

pub use crate::core::audio_sink::AudioOutput;

/// Audio capture and playback. The core encodes, encrypts, sends, receives, decodes and buffers; the platform only
/// moves PCM (48 kHz float) between the core and the device. Every call is made off the async runtime.
#[uniffi::export(with_foreign)]
pub trait Audio: Send + Sync {
    /// Starts capture `id` of `source` with `channels`, handing chunks to `into` until `capture_stop(id)`. May block
    /// while the user is asked. None when it started, else why not (`permission_denied`, `consent_denied`,
    /// `unsupported`, ...).
    fn capture_start(&self, id: u32, source: CaptureSource, channels: u16, device_id: Option<String>, into: std::sync::Arc<AudioInput>) -> Option<String>;
    fn capture_stop(&self, id: u32);
    /// Starts playback `id`, pulling from `from` each period until `playback_stop(id)`. None when it started.
    fn playback_start(&self, id: u32, sample_rate: u32, channels: u16, from: std::sync::Arc<AudioOutput>) -> Option<String>;
    fn playback_stop(&self, id: u32);
    /// The system-audio sources the user can pick; empty where there is no choice.
    fn capture_devices(&self) -> Vec<AudioDevice>;
    /// The outputs a received stream can play on; empty where there is no choice.
    fn output_devices(&self) -> Vec<AudioDevice>;
}

/// A platform without audio.
pub struct NoAudio;

impl Audio for NoAudio {
    fn capture_start(&self, _id: u32, _source: CaptureSource, _channels: u16, _device_id: Option<String>, _into: std::sync::Arc<AudioInput>) -> Option<String> {
        Some("unsupported".into())
    }
    fn capture_stop(&self, _id: u32) {}
    fn playback_start(&self, _id: u32, _sample_rate: u32, _channels: u16, _from: std::sync::Arc<AudioOutput>) -> Option<String> {
        Some("unsupported".into())
    }
    fn playback_stop(&self, _id: u32) {}
    fn capture_devices(&self) -> Vec<AudioDevice> {
        Vec::new()
    }
    fn output_devices(&self) -> Vec<AudioDevice> {
        Vec::new()
    }
}
