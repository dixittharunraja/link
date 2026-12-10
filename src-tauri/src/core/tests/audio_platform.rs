// Audio through the platform's `Audio` adapter (core/platform): a host captures into the core, the core encodes,
// encrypts and sends it, a listener's core decodes it into a jitter buffer the platform pulls from. Two cores
// over loopback, on ports of their own.

use std::sync::Arc;
use std::time::Duration;

use super::helpers::{RecordingAudio, TempDir};
use crate::core::audio_sink::Service;
use crate::core::platform::{AudioOutput, CaptureSource, Platform};
use crate::core::transport::DeviceManager;

async fn core(label: &str) -> (Arc<DeviceManager>, Arc<RecordingAudio>, TempDir) {
    let dir = TempDir::new(label);
    let mgr = super::helpers::manager_in(dir.path());
    let audio = Arc::new(RecordingAudio::default());
    mgr.set_platform(Platform { audio: audio.clone(), ..Platform::default() });
    (mgr, audio, dir)
}

/// Two free ports in a row (a WebSocket port and its UDP port, which is the next one).
fn free_ports() -> u16 {
    loop {
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = tcp.local_addr().unwrap().port();
        if port < u16::MAX && std::net::UdpSocket::bind(("0.0.0.0", port + 1)).is_ok() {
            return port;
        }
    }
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

/// 10 ms of a 1 kHz tone at 48 kHz, `channels` interleaved, starting at sample `at`.
fn tone(at: usize, channels: usize) -> Vec<f32> {
    (at..at + 480).flat_map(|i| std::iter::repeat_n((i as f32 * 2.0 * std::f32::consts::PI * 1000.0 / 48_000.0).sin() * 0.5, channels)).collect()
}

/// How much of the signal's energy is the 1 kHz tone (1.0 = all of it); `samples` is one channel at 48 kHz.
fn tone_purity(samples: &[f32]) -> f32 {
    let (mut re, mut im) = (0.0f64, 0.0f64);
    for (i, s) in samples.iter().enumerate() {
        let phase = i as f64 * 2.0 * std::f64::consts::PI * 1000.0 / 48_000.0;
        re += *s as f64 * phase.cos();
        im += *s as f64 * phase.sin();
    }
    let tone_energy = 2.0 * (re * re + im * im) / samples.len() as f64;
    let total: f64 = samples.iter().map(|s| (*s as f64) * (*s as f64)).sum();
    if total == 0.0 { 0.0 } else { (tone_energy / total) as f32 }
}

/// Captures a second of tone on `host` while reading `output` as a platform would; returns the first channel heard.
async fn play_through(host_audio: &RecordingAudio, source: CaptureSource, channels: usize, output: &AudioOutput) -> Vec<f32> {
    let input = host_audio.input(source).expect("the host is capturing");
    let mut heard = Vec::new();
    for step in 0..100 {
        input.push_samples(&tone(step * 480, channels));
        tokio::time::sleep(Duration::from_millis(10)).await;
        heard.extend(output.read_samples(480).chunks(channels).map(|frame| frame[0]));
    }
    heard
}

#[tokio::test]
async fn a_sink_session_carries_audio_end_to_end() {
    let (host, host_audio, _a) = core("audio-e2e-host").await;
    let (listener, listener_audio, _b) = core("audio-e2e-listener").await;
    let port = free_ports();
    host.start_audio_sink_on(None, port).await.expect("the host starts");
    let mut events = crate::core::events::subscribe();
    let token = host.issue_audio_token(Service::Sink, "listener-device", "Listener");
    listener.join_audio_session_at(Service::Sink, "127.0.0.1", port, Some(token), "Host".into()).await.unwrap();
    until("playback", || !listener_audio.outputs.lock().unwrap().is_empty()).await;
    let output = listener_audio.outputs.lock().unwrap()[0].1.clone();
    let heard = play_through(&host_audio, CaptureSource::System, 2, &output).await;
    // While it plays, the listener's screen hears how far behind the sound is.
    let latency = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            // Other tests emit too; a backlog is skipped, the timeout still bounds the wait.
            let Ok((event, payload)) = events.recv().await else { continue };
            if event == "audio-sink-latency" {
                return payload["latencyMs"].as_u64();
            }
        }
    })
    .await
    .expect("latency is reported while listening");
    assert!(latency.is_some_and(|ms| ms < 1000), "a delay in milliseconds: {latency:?}");
    let loud: Vec<f32> = heard.into_iter().skip_while(|s| s.abs() < 0.05).collect();
    assert!(loud.len() > 24_000, "most of the second is heard ({} samples)", loud.len());
    assert!(tone_purity(&loud[..24_000]) > 0.9, "the tone comes through clean");
    host.stop_audio_sink().await;
    assert!(host_audio.calls().contains(&"capture_stop System".to_string()));
}

#[tokio::test]
async fn a_refused_capture_starts_nothing() {
    let (host, host_audio, _a) = core("audio-refused").await;
    *host_audio.refuse.lock().unwrap() = Some("consent_denied".into());
    let port = free_ports();
    let error = host.start_audio_sink_on(None, port).await.expect_err("refused");
    assert!(error.message.contains("consent_denied"), "{}", error.message);
    assert_eq!(host.audio_sink_status()["hosting"], false);
    assert!(std::net::TcpListener::bind(("0.0.0.0", port)).is_ok(), "no server left on the port");
    assert!(std::net::UdpSocket::bind(("0.0.0.0", port + 1)).is_ok(), "no UDP socket left");
}

#[tokio::test]
async fn a_throwing_adapter_is_not_a_panic() {
    let (host, host_audio, _a) = core("audio-throws").await;
    host_audio.panic_first.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(host.start_audio_sink_on(None, free_ports()).await.is_err());
    assert_eq!(host.audio_sink_status()["hosting"], false);
}

#[tokio::test]
async fn playback_stops_once_per_start() {
    let (host, _host_audio, _a) = core("audio-stops-host").await;
    let (listener, listener_audio, _b) = core("audio-stops-listener").await;
    let port = free_ports();
    host.start_audio_sink_on(None, port).await.unwrap();
    let join = |n: usize| {
        let (host, listener, audio) = (host.clone(), listener.clone(), listener_audio.clone());
        async move {
            let token = host.issue_audio_token(Service::Sink, &format!("listener-{n}"), "Listener");
            listener.join_audio_session_at(Service::Sink, "127.0.0.1", port, Some(token), "Host".into()).await.unwrap();
            until("playback", || audio.outputs.lock().unwrap().len() == n).await;
        }
    };
    join(1).await;
    listener.leave_audio_session(Service::Sink).await;
    join(2).await;
    join(3).await; // supersedes the second
    host.stop_audio_sink().await;
    until("every playback stopped", || listener_audio.calls().iter().filter(|c| c.starts_with("playback_stop")).count() == 3).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let calls = listener_audio.calls();
    for (id, _) in listener_audio.outputs.lock().unwrap().iter() {
        assert_eq!(calls.iter().filter(|c| **c == format!("playback_stop {id}")).count(), 1, "{id} in {calls:?}");
    }
}

#[test]
fn a_long_session_keeps_latency_bounded() {
    let output = AudioOutput::new(Arc::default(), 48_000, 2);
    let chunk: Vec<i16> = (0..960).map(|i| (i % 100) as i16 * 100).collect();
    let mut most = 0;
    // 60 s of 10 ms packets arriving 5 % faster than they are played.
    for step in 0..6_000 {
        output.push(&chunk);
        if step % 21 != 20 {
            output.read_samples(480);
        }
        most = most.max(output.queued_ms());
    }
    assert!(most <= 30 + 60 + 120, "the backlog stays bounded ({most} ms)");
    let empty = AudioOutput::new(Arc::default(), 48_000, 2);
    assert_eq!(empty.read(480), vec![0u8; 960 * 4], "an empty buffer plays silence");
}

#[tokio::test]
async fn a_mic_session_carries_audio_end_to_end() {
    let (phone, phone_audio, _a) = core("mic-e2e-phone").await;
    let (pc, pc_audio, _b) = core("mic-e2e-pc").await;
    let port = free_ports();
    phone.start_remote_mic_on(port).await.expect("the phone hosts its mic");
    assert_eq!(phone.remote_mic_status()["hosting"], true);
    assert!(phone_audio.calls().contains(&"capture_start Microphone 1".to_string()));
    let token = phone.issue_audio_token(Service::Mic, "pc-device", "PC");
    pc.join_audio_session_at(Service::Mic, "127.0.0.1", port, Some(token), "Phone".into()).await.unwrap();
    until("playback", || !pc_audio.outputs.lock().unwrap().is_empty()).await;
    until("the listener", || phone.remote_mic_listeners().len() == 1).await;
    let output = pc_audio.outputs.lock().unwrap()[0].1.clone();
    let heard = play_through(&phone_audio, CaptureSource::Microphone, 1, &output).await;
    let loud: Vec<f32> = heard.into_iter().skip_while(|s| s.abs() < 0.05).collect();
    assert!(loud.len() > 24_000, "most of the second is heard ({} samples)", loud.len());
    assert!(tone_purity(&loud[..24_000]) > 0.9, "the voice codec keeps a tone clean");
    phone.stop_remote_mic().await;
    assert_eq!(phone.remote_mic_status()["hosting"], false);
    assert!(phone_audio.calls().contains(&"capture_stop Microphone".to_string()));
}

#[tokio::test]
async fn the_pc_cannot_host_a_mic() {
    let dir = TempDir::new("mic-unsupported");
    let mgr = super::helpers::manager_in(dir.path());
    let port = free_ports();
    let error = mgr.start_remote_mic_on(port).await.expect_err("no microphone service on this platform");
    assert!(error.message.contains("unsupported"), "{}", error.message);
    assert!(std::net::TcpListener::bind(("0.0.0.0", port)).is_ok(), "nothing bound");
}

#[tokio::test]
async fn sink_and_mic_run_at_once() {
    let (pc, pc_audio, _a) = core("both-pc").await;
    let (phone, phone_audio, _b) = core("both-phone").await;
    let (sink_port, mic_port) = (free_ports(), free_ports());
    pc.start_audio_sink_on(None, sink_port).await.unwrap();
    phone.start_remote_mic_on(mic_port).await.unwrap();
    let token = phone.issue_audio_token(Service::Mic, "pc-device", "PC");
    pc.join_audio_session_at(Service::Mic, "127.0.0.1", mic_port, Some(token), "Phone".into()).await.unwrap();
    let token = pc.issue_audio_token(Service::Sink, "phone-device", "Phone");
    phone.join_audio_session_at(Service::Sink, "127.0.0.1", sink_port, Some(token), "PC".into()).await.unwrap();
    until("both playbacks", || !pc_audio.outputs.lock().unwrap().is_empty() && !phone_audio.outputs.lock().unwrap().is_empty()).await;
    let pc_hears = pc_audio.outputs.lock().unwrap()[0].1.clone();
    let phone_hears = phone_audio.outputs.lock().unwrap()[0].1.clone();
    let mic = play_through(&phone_audio, CaptureSource::Microphone, 1, &pc_hears).await;
    let sink = play_through(&pc_audio, CaptureSource::System, 2, &phone_hears).await;
    assert!(mic.iter().any(|s| s.abs() > 0.2), "the PC hears the phone's mic");
    assert!(sink.iter().any(|s| s.abs() > 0.2), "the phone hears the PC's audio");
    assert_eq!(pc.audio_sink_status()["hosting"], true);
    assert_eq!(phone.remote_mic_status()["hosting"], true);
}

#[tokio::test]
async fn a_sink_session_plays_through_the_tunnel() {
    // The listener reaches a paired host over the internet: the WebSocket and the UDP audio both go
    // through the tunnel, joined by the host's device id.
    let (listener, host) = super::tunnel::linked("audio-tunnel").await;
    let (host_audio, listener_audio) = (Arc::new(RecordingAudio::default()), Arc::new(RecordingAudio::default()));
    host.mgr.set_platform(Platform { audio: host_audio.clone(), ..Platform::default() });
    listener.mgr.set_platform(Platform { audio: listener_audio.clone(), ..Platform::default() });
    let port = free_ports();
    host.mgr.start_audio_sink_on(None, port).await.expect("the host starts");
    host.mgr.net.internet.set_local_port_for_test(Some(crate::core::internet::Service::AudioSink), port);
    host.mgr.net.internet.set_local_port_for_test(Some(crate::core::internet::Service::AudioSinkUdp), port + 1);
    let token = host.mgr.issue_audio_token(Service::Sink, &listener.identity.device_id, "Listener");
    listener.mgr.join_audio_session_paired(Service::Sink, &host.identity.device_id, token, "Host".into()).await.unwrap();
    until("playback", || !listener_audio.outputs.lock().unwrap().is_empty()).await;
    let output = listener_audio.outputs.lock().unwrap()[0].1.clone();
    let heard = play_through(&host_audio, CaptureSource::System, 2, &output).await;
    let loud: Vec<f32> = heard.into_iter().skip_while(|s| s.abs() < 0.05).collect();
    assert!(loud.len() > 24_000, "most of the second is heard ({} samples)", loud.len());
    assert!(tone_purity(&loud[..24_000]) > 0.9, "the tone comes through clean");
    host.mgr.stop_audio_sink().await;
}
