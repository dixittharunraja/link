// Video capture and encoding: the platform captures and encodes H.264, the core runs the session.

/// What a video stream shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum VideoSource {
    /// The screen: the main one, or the second one a phone extends onto.
    Screen { extended: bool },
    /// A camera, by the side it faces.
    Camera { front: bool },
}

/// One encoded picture from the platform.
pub struct VideoFrame {
    pub data: Vec<u8>,
}

/// What else the platform tells a stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VideoNews {
    /// The picture is now this size (the bitrate follows it).
    Size(u32, u32),
    /// The source stopped by itself (the user ended sharing, the camera was taken): the session ends.
    Ended(String),
    /// The screen being streamed cannot be found (a monitor was renumbered).
    #[cfg(desktop)]
    Missing,
    /// The encoder gave out: the session ends without telling the viewer to stop, so its next request finds out why
    /// (on a PC, that the H.264 library is needed).
    #[cfg(desktop)]
    Failed(String),
}

/// Where a video stream's encoded pictures go: H.264 Annex B access units, each keyframe with its SPS and PPS.
#[derive(uniffi::Object)]
pub struct VideoInput {
    frames: tokio::sync::mpsc::Sender<VideoFrame>,
    news: tokio::sync::mpsc::UnboundedSender<VideoNews>,
    /// A picture was dropped because the network is behind; the next one must be a keyframe.
    dropped: std::sync::atomic::AtomicBool,
    /// On a PC with several monitors: which one an extended screen is, as the core moves it.
    #[cfg(desktop)]
    screen: std::sync::Arc<std::sync::atomic::AtomicU32>,
}

impl VideoInput {
    pub(crate) fn new(
        frames: tokio::sync::mpsc::Sender<VideoFrame>,
        news: tokio::sync::mpsc::UnboundedSender<VideoNews>,
        screen: std::sync::Arc<std::sync::atomic::AtomicU32>,
    ) -> Self {
        // A phone streams its one screen; only a PC moves an extended screen between monitors.
        #[cfg(mobile)]
        drop(screen);
        Self {
            frames,
            news,
            dropped: std::sync::atomic::AtomicBool::new(false),
            #[cfg(desktop)]
            screen,
        }
    }

    /// Whether the core has stopped taking pictures.
    pub(crate) fn closed(&self) -> bool {
        self.frames.is_closed()
    }

    /// Whether a picture was dropped since the last call.
    pub(crate) fn take_dropped(&self) -> bool {
        self.dropped.swap(false, std::sync::atomic::Ordering::Relaxed)
    }

    /// The monitor an extended screen is on now (0 when there is only one).
    #[cfg(desktop)]
    pub fn screen(&self) -> u32 {
        self.screen.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// The encoder gave out (see `VideoNews::Failed`).
    #[cfg(desktop)]
    pub fn failed(&self, reason: String) {
        let _ = self.news.send(VideoNews::Failed(reason));
    }

    /// The streamed screen is gone (see `VideoNews::Missing`).
    #[cfg(desktop)]
    pub fn missing(&self) {
        let _ = self.news.send(VideoNews::Missing);
    }
}

#[uniffi::export]
impl VideoInput {
    /// Hands over one encoded picture. A full queue drops it (the next is made a keyframe); false once the
    /// stream has ended on the core's side, so the platform stops.
    pub fn push(&self, frame: Vec<u8>) -> bool {
        match self.frames.try_send(VideoFrame { data: frame }) {
            Ok(()) => true,
            Err(tokio::sync::mpsc::error::TrySendError::Full(_)) => {
                self.dropped.store(true, std::sync::atomic::Ordering::Relaxed);
                true
            }
            Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => false,
        }
    }

    /// The pictures are now `width` × `height`.
    pub fn size(&self, width: u32, height: u32) {
        let _ = self.news.send(VideoNews::Size(width, height));
    }

    /// The source stopped by itself, with why.
    pub fn end(&self, reason: String) {
        let _ = self.news.send(VideoNews::Ended(reason));
    }
}

/// Video capture and encoding. The core runs the WebRTC session, asks for keyframes and sets the bitrate from the
/// viewer's feedback; the platform captures and encodes H.264. Every call is made off the async runtime.
#[uniffi::export(with_foreign)]
pub trait Video: Send + Sync {
    /// Starts stream `id` of `source`, shrunk to fit `max_long` × `max_short` (its long and short edges; even sizes), at most `fps` pictures a
    /// second and `bitrate_bps`, handing pictures to `into` until `video_stop(id)`. May block while the user is asked.
    /// None when it started, else why not (`consent_denied`, `permission_denied`, `unsupported`, ...).
    #[allow(clippy::too_many_arguments)] // the platform interface (Kotlin and Windows) takes each setting as is
    fn video_start(&self, id: u32, source: VideoSource, max_long: u32, max_short: u32, fps: u32, bitrate_bps: u32, into: std::sync::Arc<VideoInput>) -> Option<String>;
    /// The next picture is to be a keyframe.
    fn video_keyframe(&self, id: u32);
    fn video_bitrate(&self, id: u32, bitrate_bps: u32);
    fn video_stop(&self, id: u32);
    /// Whether this device can encode now. False on a PC that still needs the H.264 library.
    fn video_ready(&self) -> bool;
    /// True when sharing waits for this device's user (a phone's dialog); false shares on a permitted request.
    fn asks_before_sharing(&self) -> bool;
}

/// A platform without video.
pub struct NoVideo;

impl Video for NoVideo {
    fn video_start(&self, _id: u32, _source: VideoSource, _max_long: u32, _max_short: u32, _fps: u32, _bitrate_bps: u32, _into: std::sync::Arc<VideoInput>) -> Option<String> {
        Some("unsupported".into())
    }
    fn video_keyframe(&self, _id: u32) {}
    fn video_bitrate(&self, _id: u32, _bitrate_bps: u32) {}
    fn video_stop(&self, _id: u32) {}
    fn video_ready(&self) -> bool {
        false
    }
    fn asks_before_sharing(&self) -> bool {
        true
    }
}
