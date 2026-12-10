// Windows audio for the core (core/platform `Audio`): system audio captured through WASAPI loopback, and received
// streams played through a WASAPI shared-mode render client. COM objects stay on one dedicated thread per stream
// (registered with MMCSS as "Pro Audio" and woken by the engine's event).
//
// Capture is always opened as 48 kHz stereo 32-bit float, whatever the mixer runs at: the engine's converter
// (AUTOCONVERTPCM) resamples and down-mixes, which every Windows 10+ engine does for shared-mode streams,
// including loopback. A PC has no microphone service (only a phone hosts Remote Mic).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::core::platform::{Audio, AudioDevice, AudioInput, AudioOutput, CaptureSource};

// The ringer (ring.rs) plays its alarm through the same converted shared-mode stream.
pub(super) use capture::{activate, STREAMFLAGS_CONVERTED};

/// Windows wakes sleeping threads only every ~15.6 ms by default, which turns the few-millisecond pacing of
/// audio packets into bursts and gaps. Asking for 1 ms keeps the stream even while system audio is captured
/// (that is, while this PC hosts); undone on drop.
struct TimerResolution;

impl TimerResolution {
    fn request() -> Self {
        // SAFETY: plain Win32 call, balanced by timeEndPeriod in Drop.
        unsafe {
            windows_sys::Win32::Media::timeBeginPeriod(1);
        }
        Self
    }
}

impl Drop for TimerResolution {
    fn drop(&mut self) {
        // SAFETY: matches the request above.
        unsafe {
            windows_sys::Win32::Media::timeEndPeriod(1);
        }
    }
}

struct Running {
    stop: Arc<AtomicBool>,
    _timer: TimerResolution,
}

#[derive(Default)]
pub struct WindowsAudio {
    captures: Mutex<HashMap<u32, Running>>,
    players: Mutex<HashMap<u32, Arc<AtomicBool>>>,
}

impl WindowsAudio {
    fn devices() -> Vec<AudioDevice> {
        let default_id = capture::default_render_id();
        super::volume::render_endpoints()
            .into_iter()
            .map(|(id, name)| AudioDevice { is_default: default_id.as_deref() == Some(id.as_str()), id, name })
            .collect()
    }
}

impl Audio for WindowsAudio {
    fn capture_start(&self, id: u32, source: CaptureSource, _channels: u16, device_id: Option<String>, into: Arc<AudioInput>) -> Option<String> {
        if source == CaptureSource::Microphone {
            return Some("unsupported".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let thread_stop = stop.clone();
        std::thread::spawn(move || capture::run(device_id, ready_tx, into, thread_stop));
        match ready_rx.recv() {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => return Some(e.message),
            Err(_) => return Some("the capture thread ended".into()),
        }
        if let Ok(mut captures) = self.captures.lock() {
            captures.insert(id, Running { stop, _timer: TimerResolution::request() });
        }
        None
    }

    fn capture_stop(&self, id: u32) {
        if let Some(running) = self.captures.lock().ok().and_then(|mut c| c.remove(&id)) {
            running.stop.store(true, Ordering::Relaxed);
        }
    }

    fn playback_start(&self, id: u32, _sample_rate: u32, _channels: u16, from: Arc<AudioOutput>) -> Option<String> {
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = stop.clone();
        let spawned = std::thread::Builder::new().name("link-audio-out".into()).spawn(move || render::run(&from, &thread_stop));
        if let Err(e) = spawned {
            return Some(format!("the playback thread could not start: {e}"));
        }
        if let Ok(mut players) = self.players.lock() {
            players.insert(id, stop);
        }
        None
    }

    fn playback_stop(&self, id: u32) {
        if let Some(stop) = self.players.lock().ok().and_then(|mut p| p.remove(&id)) {
            stop.store(true, Ordering::Relaxed);
        }
    }

    fn capture_devices(&self) -> Vec<AudioDevice> {
        Self::devices()
    }

    fn output_devices(&self) -> Vec<AudioDevice> {
        Self::devices()
    }
}

mod capture {
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc as std_mpsc, Arc};
    use std::time::Duration;

    use windows::core::{Result, PCWSTR};
    use windows::Win32::Media::Audio::{eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, AUDCLNT_SHAREMODE_SHARED, WAVEFORMATEX};
    use windows::Win32::System::Com::{CoTaskMemFree, CLSCTX_ALL};

    use crate::core::platform::AudioInput;
    use crate::core::plugins::loopback::{Format, CAPTURE_FORMAT};
    use crate::core::platform::windows::volume::enumerator;

    const STREAMFLAGS_LOOPBACK: u32 = 0x0002_0000;
    const STREAMFLAGS_EVENTCALLBACK: u32 = 0x0004_0000;
    const STREAMFLAGS_SRC_DEFAULT_QUALITY: u32 = 0x0800_0000;
    const STREAMFLAGS_AUTOCONVERTPCM: u32 = 0x8000_0000;
    /// A stream in our own format, converted by the engine to and from its mix format.
    pub(crate) const STREAMFLAGS_CONVERTED: u32 = STREAMFLAGS_AUTOCONVERTPCM | STREAMFLAGS_SRC_DEFAULT_QUALITY;
    pub(crate) const STREAMFLAGS_EVENT_CONVERTED: u32 = STREAMFLAGS_CONVERTED | STREAMFLAGS_EVENTCALLBACK;
    // Longest wait for the engine's event before `stop` is looked at again. The engine signals every
    // period (10 ms) while it runs, so this only bounds how long a stop takes.
    const EVENT_WAIT_MS: u32 = 20;
    const BUFFERFLAGS_SILENT: u32 = 0x2;
    // 20 ms: enough for the engine to hand over a period at a time without adding latency.
    const BUFFER_100NS: i64 = 200_000;
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 0x0003;

    /// Interleaved 32-bit float at `rate` and `channels`.
    pub(crate) fn float_format(rate: u32, channels: u16) -> WAVEFORMATEX {
        let block = channels * 4;
        WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT,
            nChannels: channels,
            nSamplesPerSec: rate,
            nAvgBytesPerSec: rate * block as u32,
            nBlockAlign: block,
            wBitsPerSample: 32,
            cbSize: 0,
        }
    }

    pub fn default_render_id() -> Option<String> {
        // SAFETY: plain COM calls on a live device; the returned id string is freed exactly once.
        unsafe {
            let id = enumerator().ok()?.GetDefaultAudioEndpoint(eRender, eConsole).ok()?.GetId().ok()?;
            let text = id.to_string().ok();
            CoTaskMemFree(Some(id.0 as _));
            text
        }
    }

    /// The render endpoint `id`, or the system default when it is empty or no longer exists.
    pub(crate) fn open_device(id: Option<&str>) -> Result<IMMDevice> {
        let enumerator = enumerator()?;
        // SAFETY: `wide` is NUL-terminated and outlives the call.
        unsafe {
            if let Some(id) = id.filter(|i| !i.is_empty()) {
                let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                match enumerator.GetDevice(PCWSTR(wide.as_ptr())) {
                    Ok(device) => return Ok(device),
                    Err(e) => log::warn!("Selected playback device is unavailable ({}); using the system default", e),
                }
            }
            enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
        }
    }

    /// The render endpoint `id` and no other: a missing one is an error, never the default.
    pub(crate) fn open_exact(id: &str) -> Result<IMMDevice> {
        let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: `wide` is NUL-terminated and outlives the call.
        unsafe { enumerator()?.GetDevice(PCWSTR(wide.as_ptr())) }
    }

    /// A Win32 auto-reset event, closed on drop.
    pub(crate) struct Event(pub(crate) windows_sys::Win32::Foundation::HANDLE);

    impl Event {
        pub(crate) fn new() -> Option<Self> {
            // SAFETY: plain Win32 call; a null handle (failure) is never wrapped.
            let handle = unsafe { windows_sys::Win32::System::Threading::CreateEventW(ptr::null(), 0, 0, ptr::null()) };
            (!handle.is_null()).then_some(Self(handle))
        }

        /// Waits up to `ms` for the event.
        pub(crate) fn wait(&self, ms: u32) {
            // SAFETY: waiting on an event this value owns.
            unsafe { windows_sys::Win32::System::Threading::WaitForSingleObject(self.0, ms) };
        }

        pub(crate) fn handle(&self) -> windows::Win32::Foundation::HANDLE {
            windows::Win32::Foundation::HANDLE(self.0)
        }
    }

    impl Drop for Event {
        fn drop(&mut self) {
            // SAFETY: the handle came from CreateEventW and is closed exactly once, here.
            unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
        }
    }

    pub(crate) fn activate(device: &IMMDevice) -> Result<IAudioClient> {
        // SAFETY: activating a standard interface on a live device.
        unsafe { device.Activate::<IAudioClient>(CLSCTX_ALL, None) }
    }

    struct Session {
        client: IAudioClient,
        capture: IAudioCaptureClient,
        // A silent stream on the same endpoint: loopback delivers nothing while nothing renders.
        keep_alive: Option<IAudioClient>,
        // Signalled by the engine each time a period of audio is ready. Declared after the clients,
        // so it is closed only once they are released.
        ready: Event,
    }

    fn open_session(device_id: Option<&str>) -> Result<Session> {
        let device = open_device(device_id)?;
        let format = float_format(CAPTURE_FORMAT.sample_rate, CAPTURE_FORMAT.channels);
        let client = activate(&device)?;
        let ready = Event::new().ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        // SAFETY: `format` is complete and outlives the call; the event outlives the stream (both
        // are owned by the Session, and the stream is stopped before the Session is dropped).
        unsafe {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, STREAMFLAGS_LOOPBACK | STREAMFLAGS_EVENT_CONVERTED, BUFFER_100NS, 0, &format, None)?;
            client.SetEventHandle(ready.handle())?;
        }
        let keep_alive = activate(&device).ok().and_then(|silent| {
            // SAFETY: as above; a render stream that is never written plays silence.
            unsafe {
                silent.Initialize(AUDCLNT_SHAREMODE_SHARED, STREAMFLAGS_CONVERTED, BUFFER_100NS, 0, &format, None).ok()?;
                silent.Start().ok()?;
            }
            Some(silent)
        });
        // SAFETY: the client is initialised for loopback capture.
        let capture = unsafe { client.GetService::<IAudioCaptureClient>()? };
        Ok(Session { client, capture, keep_alive, ready })
    }

    /// Registers the calling thread with the Multimedia Class Scheduler ("Pro Audio"), so Windows
    /// keeps scheduling it on time while the rest of the machine is busy; undone on drop.
    pub(crate) struct ProAudioThread(windows_sys::Win32::Foundation::HANDLE);

    impl ProAudioThread {
        pub(crate) fn register() -> Option<Self> {
            let task: Vec<u16> = "Pro Audio".encode_utf16().chain(std::iter::once(0)).collect();
            let mut index = 0u32;
            // SAFETY: `task` is NUL-terminated and outlives the call.
            let handle = unsafe { windows_sys::Win32::System::Threading::AvSetMmThreadCharacteristicsW(task.as_ptr(), &mut index) };
            (!handle.is_null()).then_some(Self(handle))
        }
    }

    impl Drop for ProAudioThread {
        fn drop(&mut self) {
            // SAFETY: reverts the registration made in `register`, on the same thread.
            unsafe { windows_sys::Win32::System::Threading::AvRevertMmThreadCharacteristics(self.0) };
        }
    }

    pub fn run(device_id: Option<String>, ready: std_mpsc::Sender<std::result::Result<Format, crate::error::LinkError>>, into: Arc<AudioInput>, stop: Arc<AtomicBool>) {
        // Not having it is only a scheduling hint lost, never a reason to fail capture.
        let _pro_audio = ProAudioThread::register();
        let session = match open_session(device_id.as_deref()) {
            Ok(session) => session,
            Err(e) => {
                let _ = ready.send(Err(format!("Audio capture could not start: {}", e).into()));
                return;
            }
        };
        // SAFETY: starts the initialised capture stream.
        if let Err(e) = unsafe { session.client.Start() } {
            let _ = ready.send(Err(format!("Audio capture could not start: {}", e).into()));
            return;
        }
        let _ = ready.send(Ok(CAPTURE_FORMAT));

        let frame_bytes = CAPTURE_FORMAT.channels as usize * (CAPTURE_FORMAT.bits_per_sample as usize / 8);
        'capture: while !stop.load(Ordering::Relaxed) {
            session.ready.wait(EVENT_WAIT_MS);
            // Everything the engine has ready, possibly several packets after a late wake-up.
            // SAFETY: GetBuffer/ReleaseBuffer are paired, and the slice is copied before release.
            unsafe {
                while session.capture.GetNextPacketSize().unwrap_or(0) > 0 {
                    let mut data = ptr::null_mut();
                    let mut frames = 0u32;
                    let mut flags = 0u32;
                    if session.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                        std::thread::sleep(Duration::from_millis(10));
                        continue 'capture;
                    }
                    let length = frames as usize * frame_bytes;
                    let chunk = if flags & BUFFERFLAGS_SILENT != 0 || data.is_null() { vec![0u8; length] } else { std::slice::from_raw_parts(data, length).to_vec() };
                    let _ = session.capture.ReleaseBuffer(frames);
                    if length > 0 && !into.push_bytes(chunk) {
                        break 'capture;
                    }
                }
            }
        }
        // SAFETY: stopping the streams started above.
        unsafe {
            let _ = session.client.Stop();
            if let Some(silent) = &session.keep_alive {
                let _ = silent.Stop();
            }
        }
    }
}

mod render {
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    use windows::core::Result;
    use windows::Win32::Media::Audio::{IAudioRenderClient, AUDCLNT_SHAREMODE_SHARED};

    use crate::core::platform::AudioOutput;
    use std::sync::atomic::AtomicBool;
    use super::capture::{activate, default_render_id, float_format, open_device, open_exact, Event, ProAudioThread, STREAMFLAGS_EVENT_CONVERTED};

    // Bounds how long a stop or a device change takes to be noticed; the engine's event normally
    // wakes the thread every period (10 ms).
    const EVENT_WAIT_MS: u32 = 50;
    // How often a player that follows the system default checks whether the default changed.
    const DEFAULT_CHECK: Duration = Duration::from_secs(1);
    const REOPEN_DELAY: Duration = Duration::from_millis(500);

    enum Exit {
        Stopped,
        Reopen,
    }

    pub(super) fn run(output: &AudioOutput, stop: &AtomicBool) {
        // Not having it is only a scheduling hint lost, never a reason to fail playback.
        let _pro_audio = ProAudioThread::register();
        while !stop.load(Ordering::Relaxed) {
            match play(output, stop) {
                Ok(Exit::Stopped) => break,
                Ok(Exit::Reopen) => {}
                // A device unplugged or disabled mid-stream lands here: the selected device (or the
                // new default) is opened again shortly.
                Err(e) => {
                    log::warn!("Audio playback: {}; reopening the output", e);
                    std::thread::sleep(REOPEN_DELAY);
                }
            }
        }
    }

    /// Plays on one endpoint until stopped, until the device selection or the default changes, or
    /// until the endpoint fails.
    fn play(output: &AudioOutput, stop: &AtomicBool) -> Result<Exit> {
        let generation = output.generation();
        let selected = output.device_id();
        let exact = output.exact_device();
        let device = match selected.as_deref() {
            Some(id) if exact => open_exact(id)?,
            _ if exact => return Err(windows::core::Error::from(windows::Win32::Foundation::E_INVALIDARG)),
            id => open_device(id)?,
        };
        // SAFETY: GetId on a live device; the string is freed exactly once.
        let opened_id = unsafe {
            let id = device.GetId()?;
            let text = id.to_string().ok();
            windows::Win32::System::Com::CoTaskMemFree(Some(id.0 as _));
            text
        };
        let follows_default = !exact && (selected.is_none() || selected != opened_id);

        let client = activate(&device)?;
        let format = float_format(output.sample_rate(), output.channels());
        let ready = Event::new().ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        // SAFETY: `format` is complete and outlives the call. A zero buffer duration asks for the
        // smallest buffer the engine allows in event mode. The event outlives the stream: it is
        // dropped after `client`, which is stopped first.
        let (buffer_frames, render) = unsafe {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, STREAMFLAGS_EVENT_CONVERTED, 0, 0, &format, None)?;
            client.SetEventHandle(ready.handle())?;
            (client.GetBufferSize()?, client.GetService::<IAudioRenderClient>()?)
        };
        let channels = output.channels() as usize;
        // SAFETY: starts the initialised stream; the buffer starts out as silence.
        unsafe { client.Start()? };

        let mut last_default_check = Instant::now();
        let result = loop {
            ready.wait(EVENT_WAIT_MS);
            if stop.load(Ordering::Relaxed) {
                break Ok(Exit::Stopped);
            }
            if output.generation() != generation {
                break Ok(Exit::Reopen);
            }
            if follows_default && last_default_check.elapsed() >= DEFAULT_CHECK {
                last_default_check = Instant::now();
                if default_render_id() != opened_id {
                    break Ok(Exit::Reopen);
                }
            }
            // SAFETY: GetBuffer/ReleaseBuffer are paired; the engine's buffer holds exactly
            // `available` frames of `channels` f32 samples while it is held.
            let filled = unsafe {
                (|| -> Result<()> {
                    let padding = client.GetCurrentPadding()?;
                    let available = buffer_frames.saturating_sub(padding);
                    if available == 0 {
                        return Ok(());
                    }
                    let data = render.GetBuffer(available)?;
                    let out = std::slice::from_raw_parts_mut(data as *mut f32, available as usize * channels);
                    output.pull_into(out);
                    render.ReleaseBuffer(available, 0)
                })()
            };
            if let Err(e) = filled {
                break Err(e);
            }
        };
        // SAFETY: stops the stream started above.
        unsafe {
            let _ = client.Stop();
        }
        result
    }
}

#[cfg(test)]
mod tests {
    /// The converted (48 kHz stereo float), event-driven loopback stream opens on this machine's
    /// default output and delivers audio, silent or not, while it runs.
    #[test]
    #[ignore = "needs a real audio output device"]
    fn loopback_capture_delivers_48_khz_stereo_float() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let audio: std::sync::Arc<dyn crate::core::platform::Audio> = std::sync::Arc::new(super::WindowsAudio::default());
            let (capture, format, mut chunks) = crate::core::plugins::loopback::start(audio, crate::core::platform::CaptureSource::System, 2, None).await.expect("loopback capture starts");
            assert_eq!((format.sample_rate, format.channels, format.bits_per_sample, format.is_float), (48_000, 2, 32, true));
            let mut bytes = 0;
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(300);
            while let Ok(Some(chunk)) = tokio::time::timeout_at(deadline, chunks.recv()).await {
                bytes += chunk.len();
            }
            drop(capture);
            // About 300 ms at 384 kB/s; at least a third of it allows for a slow start.
            assert!(bytes > 38_000, "only {bytes} bytes captured");
        });
    }
}
