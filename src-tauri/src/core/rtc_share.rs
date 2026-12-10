// Screen sharing for Remote Control over WebRTC: the screen is captured, encoded as H.264 and sent
// to the viewer as a real-time video track. The offer/answer and ICE candidates travel as
// `link.remotecontrol.signal` bodies (`webrtc_offer`, `webrtc_answer`, `webrtc_candidate`), as
// expected by the viewer in RemoteControlViewer.tsx: inside the TLS control channel for a paired
// device, or over the guest socket for an unpaired guest (see Viewer and core/input_guest.rs).
// Keyframe requests and loss reports come back as RTCP on the video track itself.
//
// One session is one task. It owns the peer connection and the encoder, so aborting the task (see
// DeviceManager::stop_screen_share) tears the whole session down. Sessions showing the same monitor
// share one capture of it (screen_capture::Subscription).

use crate::error::LinkError;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use bytes::Bytes;
use rtc::interceptor::{Attribute, AttributedPacket, Interceptor, Packet, Slot, StreamInfo, TaggedPacket};
use rtc::media::Sample;
use rtc::media_stream::MediaStreamTrack;
use rtc::peer_connection::configuration::media_engine::{MIME_TYPE_H264, MIME_TYPE_OPUS};
use rtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest;
use rtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication;
use rtc::rtcp::payload_feedbacks::receiver_estimated_maximum_bitrate::ReceiverEstimatedMaximumBitrate;
use rtc::rtcp::receiver_report::ReceiverReport;
use rtc::rtp_transceiver::rtp_sender::{RTCPFeedback, RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters, RtpCodecKind};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use webrtc::media_stream::track_local::static_sample::TrackLocalStaticSample;
use webrtc::media_stream::track_local::{TrackLocal, TrackLocalEvent};
use webrtc::media_stream::Track;
use rtc::peer_connection::configuration::interceptor_registry::register_default_interceptors;
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler,
    RTCIceCandidateInit, RTCIceGatheringState, RTCPeerConnectionState, RTCSessionDescription, Registry,
};

use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;

/// Biggest frame that is encoded when the viewer does not say how large its screen is, by its long
/// and short edges, so a portrait screen gets the same detail as a landscape one.
mod feedback;
use feedback::{poll_feedback, read_feedback, Feedback, FeedbackForwarder};
mod steering;
pub(crate) use steering::Steering;
use crate::core::platform::{Video, VideoFrame, VideoInput, VideoNews, VideoSource};

const MAX_LONG_EDGE: u32 = 1920;
const MAX_SHORT_EDGE: u32 = 1080;
/// What a viewer's own screen size is held to: never smaller than HD, so text stays sharp when the
/// viewer is a small window, and never larger than this, which the encoder can keep up with.
const MIN_VIEWPORT: (u32, u32) = (1280, 720);
const MAX_VIEWPORT: (u32, u32) = (2560, 1440);
/// The most frames a second that are sent. A frame is only made when the screen changed.
const FRAME_RATE: f32 = 60.0;
/// The most a full HD picture may cost, in bits a second. A ceiling, not a target: the encoder
/// spends only what a picture needs, and a still screen costs next to nothing. Screen content at
/// 1080p stays sharp within about 8 Mbps; more only fills the Wi-Fi and the phone's buffers when a
/// whole page scrolls. Bigger pictures get proportionally more, up to `MAX_BITRATE_BPS`.
const BITRATE_BPS_1080P: u32 = 8_000_000;
const MAX_BITRATE_BPS: u32 = 12_000_000;
/// The least the bitrate is cut to when the viewer reports loss: below this text turns to mush.
const MIN_BITRATE_BPS: u32 = 1_000_000;
/// A full picture (keyframe) this often lets a viewer that joins late, or loses packets, recover:
/// often at the start, when the viewer is still connecting, and less often afterwards. A viewer
/// that sends feedback asks for one itself when it needs it (PLI/FIR), so for it timed keyframes
/// are only a rare safety net.
const KEYFRAME_INTERVAL_AT_START: Duration = Duration::from_secs(1);
const KEYFRAME_INTERVAL: Duration = Duration::from_secs(3);
const KEYFRAME_INTERVAL_WITH_FEEDBACK: Duration = Duration::from_secs(30);
const START_PHASE: Duration = Duration::from_secs(10);
/// Keyframe requests closer together than this are answered once: a keyframe takes a moment to
/// arrive, and the viewer keeps asking until it has.
const KEYFRAME_REQUEST_GAP: Duration = Duration::from_millis(250);
/// How long to wait for ICE gathering before sending the offer with whatever was found.
const GATHER_TIMEOUT: Duration = Duration::from_secs(3);
/// How long the viewer has to answer the offer.
const ANSWER_TIMEOUT: Duration = if cfg!(test) { Duration::from_secs(4) } else { Duration::from_secs(30) };
const H264_FMTP: &str = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f";
const H264_PAYLOAD_TYPE: u8 = 102;
const OPUS_PAYLOAD_TYPE: u8 = 111;
/// Opus frame length. 20 ms is the usual balance between delay and packet overhead.
const AUDIO_FRAME_MS: usize = 20;

/// Which screen a session streams: the main one (remote control), or a second monitor that the
/// phone shows as an extended screen. The second monitor can be a real one or a virtual display.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Display {
    #[default]
    Primary,
    Extended,
}

impl Display {
    /// The platform video source that shows this screen.
    pub fn source(self) -> VideoSource {
        VideoSource::Screen { extended: self == Display::Extended }
    }
}

impl Display {
    /// The screen a viewer's `request` signal asks for; `"display": "extended"` means the second screen.
    pub fn from_request(body: &Value) -> Self {
        if body.get("display").and_then(|v| v.as_str()) == Some("extended") {
            Display::Extended
        } else {
            Display::Primary
        }
    }
}

/// Where a monitor sits on the Windows desktop, in pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// An extra monitor (not the main one) that phones can extend onto.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExtraScreen {
    /// Stays the same for as long as the monitor is connected, so a phone keeps its own screen
    /// when others come and go.
    pub id: u32,
    /// One of the virtual monitors Link switches on, as opposed to a physical one. The virtual
    /// display driver names its monitors "... (VDD by MTT)".
    pub is_virtual: bool,
}

/// A monitor of this machine. Android captures its screen through platform::Video (LinkVideo.kt), so there it
/// is a type with no values: nothing can hold one.
#[cfg(desktop)]
pub(crate) type Monitor = xcap::Monitor;
#[cfg(mobile)]
#[derive(Clone)]
pub(crate) enum Monitor {}

#[cfg(mobile)]
impl Monitor {
    fn all() -> Result<Vec<Monitor>, ()> {
        Ok(Vec::new())
    }
    pub(crate) fn id(&self) -> Result<u32, ()> {
        match *self {}
    }
    fn name(&self) -> Result<String, ()> {
        match *self {}
    }
    fn is_primary(&self) -> Result<bool, ()> {
        match *self {}
    }
    fn x(&self) -> Result<i32, ()> {
        match *self {}
    }
    fn y(&self) -> Result<i32, ()> {
        match *self {}
    }
    fn width(&self) -> Result<u32, ()> {
        match *self {}
    }
    fn height(&self) -> Result<u32, ()> {
        match *self {}
    }
}

/// The monitors besides the main one that are on the desktop right now.
pub fn extra_screens() -> Vec<ExtraScreen> {
    Monitor::all()
        .unwrap_or_default()
        .into_iter()
        .filter(|m| !m.is_primary().unwrap_or(true))
        .filter_map(|m| {
            let name = m.name().unwrap_or_default().to_ascii_lowercase();
            Some(ExtraScreen { id: m.id().ok()?, is_virtual: name.contains("vdd") || name.contains("mtt") })
        })
        .collect()
}

/// Windows hands out new monitor ids when the display set changes, which happens whenever another
/// phone's virtual monitor comes or goes. A phone holding a virtual monitor whose id has vanished
/// is moved onto a virtual monitor nobody else holds, so its stream carries on instead of freezing.
/// `phones` is each phone's current id and whether it holds a virtual monitor; ids are updated in place.
pub fn rebind_virtual_screens(phones: &mut [(u32, bool)], screens: &[ExtraScreen]) {
    let present = |id: u32| screens.iter().any(|s| s.id == id);
    let mut taken: Vec<u32> = phones.iter().map(|(id, _)| *id).filter(|id| *id != 0 && present(*id)).collect();
    for (id, virtual_lease) in phones.iter_mut() {
        if *id == 0 || present(*id) || !*virtual_lease {
            continue;
        }
        if let Some(free) = screens.iter().find(|s| s.is_virtual && !taken.contains(&s.id)) {
            *id = free.id;
            taken.push(free.id);
        }
    }
}

/// `screen` is the id of the extra monitor an extended session shows, so each phone has its own.
pub(crate) fn pick_monitor(display: Display, screen: u32) -> Option<Monitor> {
    let monitors = Monitor::all().ok()?;
    match display {
        Display::Primary => {
            let primary = monitors.iter().position(|m| m.is_primary().unwrap_or(false)).unwrap_or(0);
            monitors.into_iter().nth(primary)
        }
        Display::Extended => monitors.into_iter().find(|m| m.id().is_ok_and(|id| id == screen) && !m.is_primary().unwrap_or(true)),
    }
}

/// How much a captured screen is shrunk before encoding (1.0 when it already fits).
#[cfg(test)]
pub fn fit_scale(width: u32, height: u32) -> f64 {
    fit_scale_within(width, height, (MAX_LONG_EDGE, MAX_SHORT_EDGE))
}

/// How much a screen is shrunk to fit `limit` (its long and short edges); 1.0 when it already fits.
#[cfg(desktop)]
pub fn fit_scale_within(width: u32, height: u32, limit: (u32, u32)) -> f64 {
    let (long, short) = (width.max(height).max(1) as f64, width.min(height).max(1) as f64);
    (limit.0 as f64 / long).min(limit.1 as f64 / short).min(1.0)
}

/// The size of the viewer's own screen in pixels, from its `request` signal, as (long edge, short
/// edge). Streaming more than the viewer can show only costs time, and streaming less looks soft.
pub fn viewport_from_request(body: &Value) -> Option<(u32, u32)> {
    let viewport = body.get("viewport")?;
    let (w, h) = (viewport.get("width")?.as_u64()?, viewport.get("height")?.as_u64()?);
    if w == 0 || h == 0 || w > 20_000 || h > 20_000 {
        return None;
    }
    let (long, short) = (w.max(h) as u32, w.min(h) as u32);
    Some((long.clamp(MIN_VIEWPORT.0, MAX_VIEWPORT.0), short.clamp(MIN_VIEWPORT.1, MAX_VIEWPORT.1)))
}

/// The position and size of the extra screen with this id, or None when it is no longer connected.
pub fn second_screen(screen: u32) -> Option<Rect> {
    let m = pick_monitor(Display::Extended, screen)?;
    Some(Rect { x: m.x().ok()?, y: m.y().ok()?, width: m.width().ok()?, height: m.height().ok()? })
}

/// Who a session streams to, and where its signalling goes.
pub enum Viewer {
    /// A paired device, by id: signalling rides its control channel as `link.remotecontrol.signal`
    /// packets.
    Paired(String),
    /// An admitted guest: signalling bodies go to its socket, which wraps them as packets.
    Guest { name: String, signals: mpsc::UnboundedSender<Value> },
}

impl Viewer {
    fn label(&self) -> &str {
        match self {
            Viewer::Paired(id) => id,
            Viewer::Guest { name, .. } => name,
        }
    }

    async fn signal(&self, manager: &DeviceManager, body: Value) -> Result<(), LinkError> {
        match self {
            Viewer::Paired(id) => manager.send_link_packet(id, LinkPacket::new("link.remotecontrol.signal", body)).await,
            Viewer::Guest { signals, .. } => (signals.send(body).map_err(|_| "the guest left".to_string())).map_err(crate::error::LinkError::from),
        }
    }
}

/// Signalling coming back from the viewer.
pub enum Signal {
    Answer(String),
    Candidate(RTCIceCandidateInit),
}

/// Parses a `link.remotecontrol.signal` body from the viewer. None for any other signal type.
pub fn parse_signal(body: &Value) -> Option<Signal> {
    match body.get("type")?.as_str()? {
        "webrtc_answer" => Some(Signal::Answer(body.get("sdp")?.as_str()?.to_string())),
        "webrtc_candidate" => {
            let c = body.get("candidate")?;
            Some(Signal::Candidate(RTCIceCandidateInit {
                candidate: c.get("candidate")?.as_str()?.to_string(),
                sdp_mid: c.get("sdpMid").and_then(|v| v.as_str()).map(str::to_string),
                sdp_mline_index: c.get("sdpMLineIndex").and_then(|v| v.as_u64()).map(|v| v as u16),
                ..Default::default()
            }))
        }
        _ => None,
    }
}

#[derive(Clone)]
struct Handler {
    gathered: mpsc::UnboundedSender<()>,
    ended: mpsc::UnboundedSender<()>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gathered.send(());
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        log::info!("[RemoteControl] WebRTC connection state: {}", state);
        if matches!(state, RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed) {
            let _ = self.ended.send(());
        }
    }
}

/// Runs one screen-sharing session to `target` until the peer goes away, the connection fails, or
/// the task is aborted.
/// `screen` is shared with the host, which fills it in once this phone has a monitor of its own.
/// `viewport` is the viewer's screen size (long edge, short edge), when it said.
/// `started`, when given, hears whether the picture started (Err with the platform's reason).
pub async fn run(
    manager: Arc<DeviceManager>,
    viewer: Viewer,
    source: VideoSource,
    screen: Arc<AtomicU32>,
    viewport: Option<(u32, u32)>,
    mut signals: mpsc::UnboundedReceiver<Signal>,
    started: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
) {
    if let Err(e) = run_inner(&manager, &viewer, source, &screen, viewport, &mut signals, started).await {
        log::warn!("[RemoteControl] screen share to {} ended: {}", viewer.label(), e);
    }
}

async fn run_inner(manager: &Arc<DeviceManager>, viewer: &Viewer, source: VideoSource, screen: &Arc<AtomicU32>, viewport: Option<(u32, u32)>, signals: &mut mpsc::UnboundedReceiver<Signal>, started: Option<tokio::sync::oneshot::Sender<Result<(), String>>>) -> Result<(), LinkError> {
    // The picture first: on a phone this is where its user agrees (or not), before any offer is made.
    let video = manager.platform().video.clone();
    let shares_audio = matches!(source, VideoSource::Screen { .. }) && !video.asks_before_sharing();
    let limit = viewport.unwrap_or((MAX_LONG_EDGE, MAX_SHORT_EDGE));
    let outcome = Stream::start(video, source, limit, screen.clone()).await;
    if let Some(started) = started {
        let _ = started.send(outcome.as_ref().map(drop).map_err(Clone::clone));
    }
    let mut stream = match outcome {
        Ok(stream) => stream,
        Err(reason) => {
            // A refusal is final; anything else the viewer's next request may get past.
            if matches!(reason.as_str(), "consent_denied" | "permission_denied") {
                let _ = viewer.signal(manager, json!({ "type": "denied" })).await;
            }
            return Err(format!("the video did not start: {reason}").into());
        }
    };
    let video_codec = RTCRtpCodecParameters {
        rtp_codec: RTCRtpCodec {
            mime_type: MIME_TYPE_H264.to_owned(),
            clock_rate: 90000,
            channels: 0,
            sdp_fmtp_line: H264_FMTP.to_owned(),
            // Besides these, the default interceptors below add "nack" (lost packets are sent
            // again) and "nack pli" (the viewer asks for a keyframe when it cannot decode). FIR is
            // the older form of that request, and REMB is the viewer's estimate of how much it can
            // receive, which the bitrate follows (see Feedback).
            rtcp_feedback: vec![
                RTCPFeedback { typ: "ccm".to_owned(), parameter: "fir".to_owned() },
                RTCPFeedback { typ: "goog-remb".to_owned(), parameter: String::new() },
            ],
        },
        payload_type: H264_PAYLOAD_TYPE,
    };

    let mut media_engine = MediaEngine::default();
    media_engine.register_codec(video_codec.clone(), RtpCodecKind::Video).map_err(LinkError::other)?;
    let opus_codec = RTCRtpCodecParameters {
        rtp_codec: RTCRtpCodec {
            mime_type: MIME_TYPE_OPUS.to_owned(),
            clock_rate: 48000,
            channels: 2,
            sdp_fmtp_line: "minptime=10;useinbandfec=1".to_owned(),
            rtcp_feedback: vec![],
        },
        payload_type: OPUS_PAYLOAD_TYPE,
    };
    media_engine.register_codec(opus_codec.clone(), RtpCodecKind::Audio).map_err(LinkError::other)?;
    let registry = register_default_interceptors(Registry::new(), &mut media_engine).map_err(LinkError::other)?;
    // Last in the chain, after the interceptors that act on RTCP themselves (the NACK responder
    // resends lost packets), so the feedback only this session can act on reaches it.
    let registry = registry.with(Slot::from(14_000), FeedbackForwarder::default());

    let (gathered_tx, mut gathered_rx) = mpsc::unbounded_channel();
    let (ended_tx, mut ended_rx) = mpsc::unbounded_channel();

    // A viewer reached over the internet gets STUN; on the LAN none (see internet::session_ice).
    let remote = match viewer {
        Viewer::Paired(id) => manager.reached_over_internet(id).await,
        Viewer::Guest { .. } => false,
    };
    let (ice, udp_addrs) = crate::core::internet::session_ice(remote);
    let peer: Arc<dyn PeerConnection> = Arc::new(
        PeerConnectionBuilder::new()
            .with_configuration(ice)
            .with_media_engine(media_engine)
            .with_interceptor_registry(registry)
            .with_handler(Arc::new(Handler { gathered: gathered_tx, ended: ended_tx }))
            .with_runtime(webrtc::runtime::default_runtime().ok_or("no async runtime for WebRTC")?)
            .with_udp_addrs(udp_addrs)
            .build()
            .await
            .map_err(LinkError::other)?,
    );

    let ssrc = rand_ssrc();
    let track = Arc::new(
        TrackLocalStaticSample::new(
            Instant::now(),
            MediaStreamTrack::new(
                "link-screen-stream".to_string(),
                "link-screen-track".to_string(),
                "link-screen".to_string(),
                RtpCodecKind::Video,
                vec![RTCRtpEncodingParameters {
                    rtp_coding_parameters: RTCRtpCodingParameters { ssrc: Some(ssrc), ..Default::default() },
                    codec: video_codec.rtp_codec.clone(),
                    ..Default::default()
                }],
            ),
        )
        .map_err(LinkError::other)?,
    );
    let sender = peer.add_track(track.clone() as Arc<dyn TrackLocal>).await.map_err(LinkError::other)?;

    // The PC's sound goes with the picture for both remote control and the second screen, so a video or a
    // call on either can be heard on the phone. If capture cannot start, the picture still works.
    let mut audio = None;
    if shares_audio {
        match crate::core::plugins::loopback::start(manager.platform().audio.clone(), crate::core::platform::CaptureSource::System, 2, None).await {
            Ok((capture, format, chunks)) => {
                let audio_ssrc = rand_ssrc();
                let audio_track = TrackLocalStaticSample::new(
                    Instant::now(),
                    MediaStreamTrack::new(
                        // The same stream as the video, so the viewer plays them together.
                        "link-screen-stream".to_string(),
                        "link-audio-track".to_string(),
                        "link-audio".to_string(),
                        RtpCodecKind::Audio,
                        vec![RTCRtpEncodingParameters {
                            rtp_coding_parameters: RTCRtpCodingParameters { ssrc: Some(audio_ssrc), ..Default::default() },
                            codec: opus_codec.rtp_codec.clone(),
                            ..Default::default()
                        }],
                    ),
                );
                match audio_track {
                    Ok(audio_track) => {
                        let audio_track = Arc::new(audio_track);
                        match peer.add_track(audio_track.clone() as Arc<dyn TrackLocal>).await {
                            Ok(audio_sender) => audio = Some((capture, format, chunks, audio_track, audio_sender)),
                            Err(e) => log::warn!("[RemoteControl] audio track not added: {e}"),
                        }
                    }
                    Err(e) => log::warn!("[RemoteControl] audio track not created: {e}"),
                }
            }
            Err(e) => log::info!("[RemoteControl] no audio for this session: {e}"),
        }
    }

    // Offer with every candidate already inside it (no trickle), so the viewer never receives a
    // candidate before it has a remote description to attach it to.
    let offer = peer.create_offer(None).await.map_err(LinkError::other)?;
    peer.set_local_description(offer).await.map_err(LinkError::other)?;
    let _ = tokio::time::timeout(GATHER_TIMEOUT, gathered_rx.recv()).await;
    let sdp = peer.local_description().await.ok_or("no local description")?.sdp;
    viewer.signal(manager, json!({ "type": "webrtc_offer", "sdp": sdp })).await?;

    // Wait for the viewer's answer, then start sending. Candidates that arrive first are held back
    // until the remote description is set.
    // A viewer that never answers must not keep the picture (on a phone: projection, encoder, wake lock) going.
    let answer_by = tokio::time::Instant::now() + ANSWER_TIMEOUT;
    let mut early_candidates = Vec::new();
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(answer_by) => return Err("the viewer never answered".into()),
            signal = signals.recv() => match signal.ok_or("signalling closed before an answer arrived")? {
                Signal::Answer(sdp) => {
                    let answer = RTCSessionDescription::answer(sdp).map_err(LinkError::other)?;
                    peer.set_remote_description(answer).await.map_err(LinkError::other)?;
                    break;
                }
                Signal::Candidate(c) => early_candidates.push(c),
            },
            news = stream.news.recv() => match news {
                Some(VideoNews::Size(width, height)) => stream.size = Some((width, height)),
                #[cfg(desktop)]
                Some(VideoNews::Missing) => {}
                Some(VideoNews::Ended(reason)) => {
                    let _ = viewer.signal(manager, json!({ "type": "stop" })).await;
                    return Err(format!("the source ended: {reason}").into());
                }
                #[cfg(desktop)]
                Some(VideoNews::Failed(reason)) => return Err(format!("the encoder failed: {reason}").into()),
                None => return Err("the video stream stopped".into()),
            },
        }
    }
    for c in early_candidates {
        let _ = peer.add_ice_candidate(c).await;
    }

    let payload_type = sender
        .get_parameters()
        .await
        .map_err(LinkError::other)?
        .rtp_parameters
        .codecs
        .first()
        .map(|c| c.payload_type)
        .ok_or("the viewer did not accept H.264 video")?;
    let ssrc = *track.ssrcs().await.first().ok_or("the video track has no SSRC")?;

    // The viewer's feedback: keyframe requests, loss reports and bandwidth estimates. It can arrive
    // on either track (a report covering both is filed under whichever it names first), so both are
    // read, and only what concerns the video is acted on.
    let feedback = Arc::new(Feedback::default());
    let (rtcp_tx, rtcp_rx) = mpsc::unbounded_channel();
    let mut _feedback_tasks = vec![
        AbortOnDrop(tokio::spawn(poll_feedback(track.clone() as Arc<dyn TrackLocal>, rtcp_tx.clone()))),
        AbortOnDrop(tokio::spawn(read_feedback(rtcp_rx, ssrc, feedback.clone()))),
    ];

    let _audio_task = match audio {
        Some((capture, format, chunks, audio_track, audio_sender)) => {
            _feedback_tasks.push(AbortOnDrop(tokio::spawn(poll_feedback(audio_track.clone() as Arc<dyn TrackLocal>, rtcp_tx))));
            let audio_payload = audio_sender.get_parameters().await.ok().and_then(|p| p.rtp_parameters.codecs.first().map(|c| c.payload_type));
            let audio_ssrc = audio_track.ssrcs().await.first().copied();
            match (audio_payload, audio_ssrc) {
                (Some(payload), Some(ssrc)) => Some(AbortOnDrop(tokio::spawn(send_audio(capture, format, chunks, audio_track, ssrc, payload)))),
                _ => {
                    log::info!("[RemoteControl] the viewer did not accept audio");
                    None
                }
            }
        }
        None => None,
    };

    // Keyframes and the bitrate follow the viewer's feedback (Steering); the platform only encodes.
    if let Some(bps) = stream.size.map(|size| feedback.bitrate(size)) {
        stream.bitrate(bps);
    }
    stream.keyframe();
    let mut steering = Steering::new(Instant::now());
    let mut last_sent = Instant::now();
    // A screen's viewer raises its keyboard while a text field here has focus.
    let mut text_focus = matches!(source, VideoSource::Screen { .. }).then(crate::core::platform::os::watch_text_focus).flatten();
    loop {
        let asked = feedback.keyframe_wanted.load(Ordering::Relaxed);
        let settled = steering.settled(Instant::now(), feedback.seen.load(Ordering::Relaxed));
        let check = tokio::time::Instant::from_std(steering.next_check(Instant::now(), settled, asked));
        tokio::select! {
            frame = stream.frames.recv() => {
                let Some(frame) = frame else { return Err("the video stream stopped".into()) };
                let duration = last_sent.elapsed().clamp(Duration::from_millis(1), Duration::from_secs(1));
                last_sent = Instant::now();
                let sample = Sample { data: Bytes::from(frame.data), duration, ..Sample::new(last_sent) };
                if let Err(e) = track.sample_writer(ssrc, payload_type).write_sample(&sample).await {
                    return Err(e.to_string().into());
                }
            }
            news = stream.news.recv() => match news {
                Some(VideoNews::Size(width, height)) => stream.size = Some((width, height)),
                Some(VideoNews::Ended(reason)) => {
                    let _ = viewer.signal(manager, json!({ "type": "stop" })).await;
                    return Err(format!("the source ended: {reason}").into());
                }
                #[cfg(desktop)]
                Some(VideoNews::Missing) => {
                    let manager = manager.clone();
                    tokio::spawn(async move { manager.reclaim_extended_screen().await });
                }
                #[cfg(desktop)]
                Some(VideoNews::Failed(reason)) => return Err(format!("the encoder failed: {reason}").into()),
                None => return Err("the video stream stopped".into()),
            },
            _ = feedback.changed.notified() => {}
            _ = tokio::time::sleep_until(check) => {}
            Some(focused) = focus_change(&mut text_focus) => {
                let _ = viewer.signal(manager, json!({ "type": "textFocus", "focused": focused })).await;
            }
            signal = signals.recv() => match signal {
                Some(Signal::Candidate(c)) => { let _ = peer.add_ice_candidate(c).await; }
                Some(Signal::Answer(_)) => {}
                None => return Ok(()),
            },
            _ = ended_rx.recv() => return Ok(()),
        }
        let asked = feedback.keyframe_wanted.load(Ordering::Relaxed);
        let now = Instant::now();
        let settled = steering.settled(now, feedback.seen.load(Ordering::Relaxed));
        if steering.keyframe(now, settled, asked, stream.input.take_dropped()) {
            feedback.keyframe_wanted.store(false, Ordering::Relaxed);
            stream.keyframe();
        }
        if let Some(size) = stream.size
            && let Some(bps) = steering.bitrate(feedback.bitrate(size), size) {
                stream.bitrate(bps);
            }
    }
}

/// The next text-focus change, or never when focus is not watched (or the watcher stopped).
async fn focus_change(watch: &mut Option<crate::core::platform::TextFocus>) -> Option<bool> {
    match watch {
        Some(watch) => watch.changes.recv().await,
        None => std::future::pending().await,
    }
}

/// A running platform video stream; stopped when dropped.
struct Stream {
    video: Arc<dyn Video>,
    id: u32,
    input: Arc<VideoInput>,
    frames: mpsc::Receiver<VideoFrame>,
    news: mpsc::UnboundedReceiver<VideoNews>,
    /// The picture's size, once the platform said.
    size: Option<(u32, u32)>,
}

/// Stream ids, unique in the process so a screen and a camera stream never share one.
static NEXT_STREAM: AtomicU32 = AtomicU32::new(1);

impl Stream {
    /// Starts the platform's stream of `source` within `limit` (long and short edges). Err with the platform's reason.
    async fn start(video: Arc<dyn Video>, source: VideoSource, limit: (u32, u32), screen: Arc<AtomicU32>) -> Result<Self, String> {
        let (frames_tx, frames) = mpsc::channel(4);
        let (news_tx, news) = mpsc::unbounded_channel();
        let input = Arc::new(VideoInput::new(frames_tx, news_tx, screen));
        let id = NEXT_STREAM.fetch_add(1, Ordering::Relaxed);
        let (adapter, into) = (video.clone(), input.clone());
        let started = crate::core::platform::blocking(move || {
            let refused = adapter.video_start(id, source, limit.0, limit.1, FRAME_RATE as u32, MAX_BITRATE_BPS, into.clone());
            // The session ended while the user was being asked: nothing will stop this stream but us.
            if refused.is_none() && into.closed() {
                adapter.video_stop(id);
            }
            refused
        })
        .await;
        match started {
            Some(None) => Ok(Self { video, id, input, frames, news, size: None }),
            Some(Some(reason)) => Err(reason),
            None => Err("the video adapter failed".into()),
        }
    }

    fn keyframe(&self) {
        if crate::core::platform::guarded(|| self.video.video_keyframe(self.id)).is_none() {
            log::warn!("[RemoteControl] the video adapter failed to make a keyframe");
        }
    }

    fn bitrate(&self, bps: u32) {
        if crate::core::platform::guarded(|| self.video.video_bitrate(self.id, bps)).is_none() {
            log::warn!("[RemoteControl] the video adapter failed to set the bitrate");
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        // Stopping may wait for the platform's threads, so not on an async worker.
        let (video, id) = (self.video.clone(), self.id);
        let stop = move || {
            let _ = crate::core::platform::guarded(|| video.video_stop(id));
        };
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn_blocking(stop)),
            Err(_) => stop(),
        }
    }
}

/// Stops the task it holds when dropped, so the audio ends with the session.
struct AbortOnDrop(tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Encodes what the PC is playing as Opus and sends it on the session's audio track. The capture
/// stops when this task is dropped.
async fn send_audio(
    capture: crate::core::plugins::loopback::Capture,
    format: crate::core::plugins::loopback::Format,
    mut chunks: crate::core::plugins::loopback::Chunks,
    track: Arc<TrackLocalStaticSample>,
    ssrc: u32,
    payload_type: u8,
) {
    use audiopus::coder::Encoder as OpusEncoder;
    use audiopus::{Application, Bitrate, Channels, SampleRate};

    let _capture = capture;
    let channels = match format.channels {
        1 => Channels::Mono,
        2 => Channels::Stereo,
        _ => return,
    };
    let float = format.is_float && format.bits_per_sample == 32;
    let int16 = !format.is_float && format.bits_per_sample == 16;
    if !(float || int16) || format.sample_rate != 48_000 {
        log::info!("[RemoteControl] audio format {:?} cannot be sent", format);
        return;
    }
    // Low delay rather than the general audio mode: it skips the speech coder's lookahead, which
    // only pays off at low bitrates, so the sound keeps up with the picture.
    let Ok(mut encoder) = OpusEncoder::new(SampleRate::Hz48000, channels, Application::LowDelay) else { return };
    let _ = encoder.set_bitrate(Bitrate::BitsPerSecond(96_000));
    let frame_samples = 48 * AUDIO_FRAME_MS * format.channels as usize;
    let mut pending: Vec<i16> = Vec::new();
    let mut packet = [0u8; 1500];
    while let Some(chunk) = chunks.recv().await {
        // Converted straight into the pending queue, without an intermediate byte buffer.
        if float {
            pending.extend(chunk.as_chunks::<4>().0.iter().map(|b| crate::core::audio_sink::float_sample_to_int16(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))));
        } else {
            pending.extend(chunk.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes([b[0], b[1]])));
        }
        // Whole frames are encoded straight from the queue and dropped from it once, together.
        let mut used = 0;
        while pending.len() - used >= frame_samples {
            let frame = &pending[used..used + frame_samples];
            used += frame_samples;
            let Ok(length) = encoder.encode(frame, &mut packet) else { continue };
            let sample = Sample {
                data: Bytes::copy_from_slice(&packet[..length]),
                duration: Duration::from_millis(AUDIO_FRAME_MS as u64),
                ..Sample::new(Instant::now())
            };
            if track.sample_writer(ssrc, payload_type).write_sample(&sample).await.is_err() {
                return;
            }
        }
        pending.drain(..used);
    }
}

fn rand_ssrc() -> u32 {
    let mut bytes = [0u8; 4];
    bytes.copy_from_slice(&uuid::Uuid::new_v4().as_bytes()[..4]);
    u32::from_be_bytes(bytes)
}

#[cfg(test)]
mod screen_tests {
    use super::{ExtraScreen, rebind_virtual_screens};

    fn virtual_screen(id: u32) -> ExtraScreen {
        ExtraScreen { id, is_virtual: true }
    }

    #[test]
    fn a_phone_whose_monitor_was_renumbered_gets_a_free_one_and_others_keep_theirs() {
        // Phone A still has monitor 20; phone B's monitor 11 became 30 and a third, 40, is unused.
        let mut phones = [(20, true), (11, true)];
        rebind_virtual_screens(&mut phones, &[virtual_screen(20), virtual_screen(30)]);
        assert_eq!(phones, [(20, true), (30, true)]);
    }

    #[test]
    fn two_stale_phones_never_end_up_on_the_same_monitor() {
        let mut phones = [(1, true), (2, true)];
        rebind_virtual_screens(&mut phones, &[virtual_screen(7), virtual_screen(8)]);
        assert_ne!(phones[0].0, phones[1].0);
        assert!(phones.iter().all(|(id, _)| *id == 7 || *id == 8));
    }

    #[test]
    fn real_monitors_and_phones_without_a_screen_are_left_alone() {
        let mut phones = [(5, false), (0, true)];
        rebind_virtual_screens(&mut phones, &[virtual_screen(9)]);
        assert_eq!(phones, [(5, false), (0, true)]);
    }
}

#[cfg(test)]
mod pipeline_tests {
    use super::*;

    #[test]
    fn the_viewer_screen_size_is_read_and_kept_within_sane_limits() {
        let size = |w: u64, h: u64| viewport_from_request(&json!({ "viewport": { "width": w, "height": h } }));
        assert_eq!(size(2340, 1080), Some((2340, 1080)));
        assert_eq!(size(1080, 2340), Some((2340, 1080)), "portrait and landscape are the same budget");
        assert_eq!(size(800, 480), Some(MIN_VIEWPORT), "tiny windows still get HD");
        assert_eq!(size(7680, 4320), Some(MAX_VIEWPORT), "huge ones are held to what the encoder keeps up with");
        assert_eq!(size(0, 100), None);
        assert_eq!(viewport_from_request(&json!({})), None);
    }

    #[test]
    fn loss_cuts_the_bitrate_and_a_clean_link_brings_it_back() {
        let feedback = Feedback::default();
        let full_hd = (1920, 1080);
        assert_eq!(feedback.bitrate(full_hd), BITRATE_BPS_1080P);
        feedback.on_loss(64); // 25% lost
        assert!(feedback.bitrate(full_hd) < BITRATE_BPS_1080P * 4 / 5);
        for _ in 0..20 {
            feedback.on_loss(0);
        }
        assert_eq!(feedback.bitrate(full_hd), BITRATE_BPS_1080P);
        for _ in 0..50 {
            feedback.on_loss(255);
        }
        assert_eq!(feedback.bitrate(full_hd), MIN_BITRATE_BPS, "never below the floor");
    }

    #[test]
    fn the_viewers_low_starting_estimate_does_not_hold_a_clean_link_down() {
        let feedback = Feedback::default();
        let full_hd = (1920, 1080);
        // A browser's first estimate is low; on a clean link the stream still starts at full quality.
        feedback.estimate.store(300_000, Ordering::Relaxed);
        assert_eq!(feedback.bitrate(full_hd), BITRATE_BPS_1080P);
        // Once packets are lost, the estimate is a ceiling (a little under it).
        feedback.estimate.store(2_000_000, Ordering::Relaxed);
        feedback.on_loss(12);
        assert_eq!(feedback.bitrate(full_hd), 1_800_000);
        // Clean again: back to the full ceiling.
        for _ in 0..20 {
            feedback.on_loss(0);
        }
        assert_eq!(feedback.bitrate(full_hd), BITRATE_BPS_1080P);
    }

    #[test]
    fn bigger_pictures_may_cost_more_up_to_a_limit() {
        assert_eq!(Feedback::ceiling((1920, 1080)), BITRATE_BPS_1080P);
        assert_eq!(Feedback::ceiling((3840, 2160)), MAX_BITRATE_BPS);
        assert_eq!(Feedback::ceiling((1280, 720)), BITRATE_BPS_1080P * 3 / 4);
    }

    #[test]
    fn a_screen_is_only_shrunk_to_the_viewer_never_enlarged() {
        assert_eq!(fit_scale_within(1920, 1080, (2340, 1080)), 1.0);
        assert_eq!(fit_scale_within(3840, 2160, (2340, 1080)), 0.5);
        assert_eq!(fit_scale_within(1280, 720, (2560, 1440)), 1.0);
    }

}
