// Local outputs: this PC's sound copied to more of its own outputs, so several Bluetooth headphones (or
// speakers) play the same thing at once. Windows plays to one output; Link captures that output once
// and plays a copy on each other output the user turns on, each with its own delay (outputs differ by
// up to a few hundred milliseconds, Bluetooth most of all) and volume. Nothing runs while every output
// is off. The output being captured never gets a copy: it would capture its own copy again, forever.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use super::delay::MAX_DELAY_MS;
use super::playback::{AudioOutput, OutputSettings, Player};
use crate::core::platform::{AudioDevice, CaptureSource};
use crate::core::plugins::loopback::{self, Capture, CAPTURE_FORMAT};
use crate::core::transport::DeviceManager;
use crate::error::LinkError;

// Each output's delay and volume, by device id, kept for the next time it is turned on.
const SETTING: &str = "local_outputs";
const MAX_VOLUME: f32 = 2.0;

struct Copy {
    settings: Arc<OutputSettings>,
    output: Arc<AudioOutput>,
    _player: Player,
}

struct Session {
    source: String,
    copies: Arc<Mutex<HashMap<String, Copy>>>,
    // Dropping these stops the capture and the task that hands its audio to every copy.
    _capture: Capture,
    feeder: tokio::task::JoinHandle<()>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.feeder.abort();
    }
}

#[derive(Default)]
pub(crate) struct LocalOutputs {
    session: tokio::sync::Mutex<Option<Session>>,
}

/// One output's saved delay and volume.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Prefs {
    pub delay_ms: u32,
    pub volume: f32,
}

impl Default for Prefs {
    fn default() -> Self {
        Self { delay_ms: 0, volume: 1.0 }
    }
}

impl Prefs {
    pub(crate) fn clamped(delay_ms: u32, volume: f32) -> Self {
        let volume = if volume.is_finite() { volume.clamp(0.0, MAX_VOLUME) } else { 1.0 };
        Self { delay_ms: delay_ms.min(MAX_DELAY_MS), volume }
    }

    fn from_json(value: Option<&Value>) -> Self {
        let Some(value) = value else { return Self::default() };
        let delay = value.get("delayMs").and_then(Value::as_u64).unwrap_or(0).min(MAX_DELAY_MS as u64) as u32;
        let volume = value.get("volume").and_then(Value::as_f64).unwrap_or(1.0) as f32;
        Self::clamped(delay, volume)
    }
}

/// The outputs a copy can go to: every one but the source being captured.
pub(crate) fn copy_targets<'a>(devices: &'a [AudioDevice], source: Option<&str>) -> impl Iterator<Item = &'a AudioDevice> {
    devices.iter().filter(move |d| Some(d.id.as_str()) != source)
}

fn to_floats(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect()
}

impl DeviceManager {
    fn local_output_prefs(&self) -> Map<String, Value> {
        self.stores.settings.lock().ok().and_then(|s| s.get_value(SETTING)).and_then(|v| v.as_object().cloned()).unwrap_or_default()
    }

    fn save_local_output_prefs(&self, id: &str, prefs: Prefs) {
        let mut all = self.local_output_prefs();
        all.insert(id.to_string(), json!({ "delayMs": prefs.delay_ms, "volume": prefs.volume }));
        if let Ok(mut settings) = self.stores.settings.lock() {
            settings.set_value(SETTING, Value::Object(all));
        }
    }

    async fn output_device_list(&self) -> Vec<AudioDevice> {
        let audio = self.platform().audio.clone();
        crate::core::platform::blocking(move || audio.output_devices()).await.unwrap_or_default()
    }

    /// Every output but the one being copied, whether it plays a copy, and its delay and volume.
    pub async fn local_outputs(&self) -> Value {
        let devices = self.output_device_list().await;
        let guard = self.features.audio.local.session.lock().await;
        let source = guard.as_ref().map(|s| s.source.clone()).or_else(|| devices.iter().find(|d| d.is_default).map(|d| d.id.clone()));
        let playing: Vec<String> = guard.as_ref().and_then(|s| s.copies.lock().ok().map(|c| c.keys().cloned().collect())).unwrap_or_default();
        drop(guard);
        let prefs = self.local_output_prefs();
        let source_name = devices.iter().find(|d| Some(&d.id) == source.as_ref()).map(|d| d.name.clone());
        let outputs: Vec<Value> = copy_targets(&devices, source.as_deref())
            .map(|d| {
                let p = Prefs::from_json(prefs.get(&d.id));
                json!({ "id": d.id, "name": d.name, "on": playing.contains(&d.id), "delayMs": p.delay_ms, "volume": p.volume })
            })
            .collect();
        json!({ "source": source_name, "outputs": outputs })
    }

    /// Turns the copy on output `id` on or off, or changes its delay and volume while it plays. The capture
    /// starts with the first copy and stops with the last.
    pub async fn set_local_output(&self, id: &str, on: bool, prefs: Prefs) -> Result<(), LinkError> {
        self.save_local_output_prefs(id, prefs);
        let mut guard = self.features.audio.local.session.lock().await;
        if !on {
            let empty = guard.as_ref().is_some_and(|s| {
                let mut copies = s.copies.lock().unwrap_or_else(|e| e.into_inner());
                copies.remove(id);
                copies.is_empty()
            });
            if empty {
                *guard = None;
                log::info!("[LocalOutputs] Stopped");
            }
            return Ok(());
        }
        if let Some(copy) = guard.as_ref().and_then(|s| s.copies.lock().ok().and_then(|c| c.get(id).map(|c| c.settings.clone()))) {
            copy.set_delay_ms(prefs.delay_ms);
            copy.set_volume(prefs.volume);
            return Ok(());
        }
        if guard.is_none() {
            *guard = Some(self.start_local_session().await?);
        }
        let Some(session) = guard.as_ref() else { return Err(LinkError::other("local outputs did not start")) };
        if session.source == id {
            return Err(LinkError::refused("This is the output being copied"));
        }
        let settings = Arc::new(OutputSettings::default());
        settings.set_device(Some(id.to_string()));
        settings.set_delay_ms(prefs.delay_ms);
        settings.set_volume(prefs.volume);
        let output = Arc::new(AudioOutput::local(settings.clone(), CAPTURE_FORMAT.sample_rate, CAPTURE_FORMAT.channels));
        let player = Player::start_output(self.platform().audio.clone(), output.clone()).map_err(|e| LinkError::other(format!("The output could not start: {e}")))?;
        if let Ok(mut copies) = session.copies.lock() {
            copies.insert(id.to_string(), Copy { settings, output, _player: player });
        }
        log::info!("[LocalOutputs] Copying to one more output");
        Ok(())
    }

    async fn start_local_session(&self) -> Result<Session, LinkError> {
        let devices = self.output_device_list().await;
        let Some(source) = devices.iter().find(|d| d.is_default).map(|d| d.id.clone()) else {
            return Err(LinkError::unsupported("This device has no output to copy"));
        };
        let (capture, _format, mut chunks) = loopback::start(self.platform().audio.clone(), CaptureSource::System, CAPTURE_FORMAT.channels, Some(source.clone())).await?;
        let copies: Arc<Mutex<HashMap<String, Copy>>> = Arc::default();
        let fed = copies.clone();
        let feeder = tokio::spawn(async move {
            while let Some(chunk) = chunks.recv().await {
                let samples = to_floats(&chunk);
                let outputs: Vec<Arc<AudioOutput>> = fed.lock().map(|c| c.values().map(|c| c.output.clone()).collect()).unwrap_or_default();
                for output in outputs {
                    output.push_float(&samples);
                }
            }
        });
        log::info!("[LocalOutputs] Copying this PC's sound");
        Ok(Session { source, copies, _capture: capture, feeder })
    }

    /// Stops every copy (the user turned them all off at once).
    pub async fn stop_local_outputs(&self) {
        *self.features.audio.local.session.lock().await = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str, is_default: bool) -> AudioDevice {
        AudioDevice { id: id.into(), name: id.into(), is_default }
    }

    #[test]
    fn the_captured_output_is_never_a_target() {
        let devices = [device("speakers", true), device("headphones-a", false), device("headphones-b", false)];
        let ids: Vec<&str> = copy_targets(&devices, Some("speakers")).map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["headphones-a", "headphones-b"]);
    }

    #[test]
    fn saved_prefs_are_clamped() {
        assert_eq!(Prefs::from_json(Some(&json!({ "delayMs": 9_000, "volume": 7.0 }))), Prefs { delay_ms: MAX_DELAY_MS, volume: MAX_VOLUME });
        assert_eq!(Prefs::from_json(None), Prefs::default());
        assert_eq!(Prefs::clamped(120, f32::NAN), Prefs { delay_ms: 120, volume: 1.0 });
    }

    #[test]
    fn captured_bytes_become_samples() {
        let bytes: Vec<u8> = [0.5f32, -0.25].iter().flat_map(|s| s.to_le_bytes()).collect();
        assert_eq!(to_floats(&bytes), [0.5, -0.25]);
    }
}
