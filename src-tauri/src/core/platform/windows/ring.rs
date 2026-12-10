// Loops a system alarm sound until stopped. Used for "find my device" and for incoming-call
// ringing. The sound is Windows' own Alarm01.wav, played on the built-in speakers even when
// headphones are the default output, so the PC can be heard from across the room.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

// A start bumps this so an older ring can tell it no longer owns the ringer.
static GENERATION: AtomicU64 = AtomicU64::new(0);
const AUTO_STOP: Duration = Duration::from_secs(60);
const ALARM: &str = "C:\\Windows\\Media\\Alarm01.wav";

pub fn start() {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let owns = || GENERATION.load(Ordering::SeqCst) == generation;
        let deadline = Instant::now() + AUTO_STOP;
        if let Err(e) = speaker::play(&owns, deadline) {
            // No usable endpoint: the default output it is, the way the system plays sounds.
            log::warn!("Ringing on the speakers failed ({}); using the default output", e);
            system::play_loop();
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
            if owns() {
                system::stop_loop();
            }
        }
    });
}

pub fn stop() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    system::stop_loop();
}

/// The fallback: the system's own sound player, on the default output.
mod system {
    use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_LOOP, SND_PURGE};

    pub(super) fn play_loop() {
        let path: Vec<u16> = super::ALARM.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a NUL-terminated path that outlives the call; PlaySound copies what it needs.
        unsafe {
            let _ = PlaySoundW(windows::core::PCWSTR(path.as_ptr()), None, SND_FILENAME | SND_ASYNC | SND_LOOP);
        }
    }

    pub(super) fn stop_loop() {
        // SAFETY: a null sound name with SND_PURGE stops playback.
        unsafe {
            let _ = PlaySoundW(windows::core::PCWSTR::null(), None, SND_PURGE);
        }
    }
}

/// A 16-bit PCM wave file: its format and its samples.
struct Wave {
    channels: u16,
    rate: u32,
    bits: u16,
    block: u16,
    data: Vec<u8>,
}

/// Reads a RIFF/WAVE file's `fmt ` and `data` chunks; only plain PCM is accepted.
fn parse_wave(bytes: &[u8]) -> Option<Wave> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let u16_at = |b: &[u8], i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
    let u32_at = |b: &[u8], i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    let (mut fmt, mut data) = (None, None);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = u32_at(bytes, at + 4) as usize;
        let body = bytes.get(at + 8..(at + 8).checked_add(size)?.min(bytes.len()))?;
        match &bytes[at..at + 4] {
            b"fmt " if body.len() >= 16 => fmt = Some(body),
            b"data" => data = Some(body),
            _ => {}
        }
        // Chunks are padded to an even length.
        at += 8 + size + (size & 1);
    }
    let fmt = fmt?;
    let wave = Wave { channels: u16_at(fmt, 2), rate: u32_at(fmt, 4), block: u16_at(fmt, 12), bits: u16_at(fmt, 14), data: data?.to_vec() };
    let usable = u16_at(fmt, 0) == 1 && wave.channels > 0 && wave.rate > 0 && wave.block > 0 && wave.data.len() >= wave.block as usize;
    usable.then_some(wave)
}

mod speaker {
    use std::time::{Duration, Instant};

    use windows::core::{Error, Result};
    use windows::Win32::Foundation::E_FAIL;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioRenderClient, IMMDevice, PKEY_AudioEndpoint_FormFactor, Speakers, AUDCLNT_SHAREMODE_SHARED,
        DEVICE_STATE_ACTIVE, WAVEFORMATEX,
    };
    use windows::Win32::System::Com::STGM_READ;

    use super::super::audio::{activate, STREAMFLAGS_CONVERTED};
    use super::super::volume::enumerator;

    // A quarter second of buffer, topped up every 50 ms.
    const BUFFER_100NS: i64 = 2_500_000;
    const TOP_UP: Duration = Duration::from_millis(50);

    fn is_speaker(device: &IMMDevice) -> bool {
        // SAFETY: reading one property of a live device.
        unsafe { device.OpenPropertyStore(STGM_READ).and_then(|store| store.GetValue(&PKEY_AudioEndpoint_FormFactor)) }
            .ok()
            .and_then(|value| u32::try_from(&value).ok())
            == Some(Speakers.0 as u32)
    }

    /// The default output when it is a speaker, else the first speaker, else the default anyway.
    fn speaker_device() -> Result<IMMDevice> {
        let enumerator = enumerator()?;
        // SAFETY: plain COM calls; indices bounded by GetCount.
        unsafe {
            let default = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
            if is_speaker(&default) {
                return Ok(default);
            }
            let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for i in 0..devices.GetCount()? {
                let device = devices.Item(i)?;
                if is_speaker(&device) {
                    return Ok(device);
                }
            }
            Ok(default)
        }
    }

    /// Loops the alarm on the speakers until `owns` turns false or `deadline` passes.
    pub(super) fn play(owns: &dyn Fn() -> bool, deadline: Instant) -> Result<()> {
        let wave = std::fs::read(super::ALARM).ok().and_then(|bytes| super::parse_wave(&bytes)).ok_or_else(|| Error::from(E_FAIL))?;
        let format = WAVEFORMATEX {
            wFormatTag: 1,
            nChannels: wave.channels,
            nSamplesPerSec: wave.rate,
            nAvgBytesPerSec: wave.rate * wave.block as u32,
            nBlockAlign: wave.block,
            wBitsPerSample: wave.bits,
            cbSize: 0,
        };
        let client = activate(&speaker_device()?)?;
        // SAFETY: `format` is complete and outlives the call; the engine converts it to its mix format.
        let (buffer_frames, render) = unsafe {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, STREAMFLAGS_CONVERTED, BUFFER_100NS, 0, &format, None)?;
            (client.GetBufferSize()?, client.GetService::<IAudioRenderClient>()?)
        };
        let block = wave.block as usize;
        let mut at = 0usize;
        let mut fill = || -> Result<()> {
            // SAFETY: GetBuffer/ReleaseBuffer are paired; the buffer holds `available` frames of `block` bytes.
            unsafe {
                let available = buffer_frames.saturating_sub(client.GetCurrentPadding()?);
                if available == 0 {
                    return Ok(());
                }
                let out = std::slice::from_raw_parts_mut(render.GetBuffer(available)?, available as usize * block);
                for chunk in out.chunks_exact_mut(block) {
                    chunk.copy_from_slice(&wave.data[at..at + block]);
                    at = if at + 2 * block > wave.data.len() { 0 } else { at + block };
                }
                render.ReleaseBuffer(available, 0)
            }
        };
        fill()?;
        // SAFETY: starts the initialised stream.
        unsafe { client.Start()? };
        let result = loop {
            if !owns() || Instant::now() >= deadline {
                break Ok(());
            }
            std::thread::sleep(TOP_UP);
            if let Err(e) = fill() {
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
    use super::parse_wave;

    fn wave(fmt_tag: u16, extra_chunk: bool) -> Vec<u8> {
        let mut fmt = Vec::new();
        for v in [fmt_tag, 2] {
            fmt.extend(v.to_le_bytes());
        }
        fmt.extend(22050u32.to_le_bytes());
        fmt.extend((22050u32 * 4).to_le_bytes());
        fmt.extend(4u16.to_le_bytes());
        fmt.extend(16u16.to_le_bytes());
        let mut body = b"WAVE".to_vec();
        body.extend(b"fmt ");
        body.extend(16u32.to_le_bytes());
        body.extend(fmt);
        if extra_chunk {
            // An odd-sized chunk, padded to even, that must be skipped.
            body.extend(b"LIST");
            body.extend(3u32.to_le_bytes());
            body.extend([1, 2, 3, 0]);
        }
        body.extend(b"data");
        body.extend(8u32.to_le_bytes());
        body.extend([1, 2, 3, 4, 5, 6, 7, 8]);
        let mut file = b"RIFF".to_vec();
        file.extend((body.len() as u32).to_le_bytes());
        file.extend(body);
        file
    }

    #[test]
    fn reads_the_format_and_samples_of_a_pcm_wave() {
        let w = parse_wave(&wave(1, true)).unwrap();
        assert_eq!((w.channels, w.rate, w.bits, w.block), (2, 22050, 16, 4));
        assert_eq!(w.data, [1, 2, 3, 4, 5, 6, 7, 8]);
    }

    #[test]
    fn refuses_what_is_not_plain_pcm_wave() {
        assert!(parse_wave(&wave(3, false)).is_none());
        assert!(parse_wave(b"RIFF\0\0\0\0AVI ").is_none());
        let mut truncated = wave(1, false);
        truncated.truncate(30);
        assert!(parse_wave(&truncated).is_none());
    }

    #[test]
    #[ignore = "plays the alarm out loud for two seconds"]
    fn rings_on_the_speakers() {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        super::speaker::play(&|| true, deadline).unwrap();
    }
}
