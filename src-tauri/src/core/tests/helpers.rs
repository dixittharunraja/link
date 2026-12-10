use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

/// A fresh, empty folder for one test, removed again when the value is dropped.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(label: &str) -> Self {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("link-test-{label}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create a temporary test folder");
        Self(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A PEM block around the given base64 body; the fingerprint only depends on the decoded bytes.
pub fn pem(base64_body: &str) -> String {
    format!("-----BEGIN CERTIFICATE-----\n{base64_body}\n-----END CERTIFICATE-----\n")
}

/// What a desktop host passes for a new identity.
pub fn desktop_profile() -> crate::core::identity::DeviceProfile {
    crate::core::identity::DeviceProfile { default_name: "Test PC".into(), device_type: "desktop".into() }
}

/// A core's start settings for a test: everything under `dir`, nothing from the host's platform.
/// A core on its own data folder, as most tests build it: a fresh desktop identity and no paired devices.
pub fn manager_in(dir: &std::path::Path) -> std::sync::Arc<crate::core::transport::DeviceManager> {
    manager_as(dir, &desktop_profile())
}

/// Turns one of `device`'s permission switches on or off.
pub fn allow(mgr: &crate::core::transport::DeviceManager, device: &str, key: &str, on: bool) {
    mgr.permissions().lock().unwrap().merge(&serde_json::json!({ device: { key: on } }), &[device.to_string()], true);
}

/// `device` connects from `ip`, and the core starts watching what it may hear about; the packets sent to it.
pub async fn connect(mgr: &std::sync::Arc<crate::core::transport::DeviceManager>, device: &str, ip: &str) -> tokio::sync::mpsc::Receiver<crate::core::packet::LinkPacket> {
    let (rx, _) = mgr.insert_test_peer(device, ip).await;
    mgr.refresh_device_watch().await;
    rx
}

/// Everything sent to the device so far, after the core had a moment to act.
pub async fn sent(rx: &mut tokio::sync::mpsc::Receiver<crate::core::packet::LinkPacket>) -> Vec<crate::core::packet::LinkPacket> {
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    let mut out = Vec::new();
    while let Ok(p) = rx.try_recv() {
        out.push(p);
    }
    out
}

/// A core whose identity describes `profile` (a phone, a TV).
pub fn manager_as(dir: &std::path::Path, profile: &crate::core::identity::DeviceProfile) -> std::sync::Arc<crate::core::transport::DeviceManager> {
    let identity = crate::core::identity::load_or_create_identity(dir, &crate::core::platform::NoKeyProtection, profile).expect("an identity");
    let trust = std::sync::Arc::new(tokio::sync::RwLock::new(crate::core::trust::TrustStore::new(dir)));
    let discovery = std::sync::Arc::new(crate::core::discovery::DiscoveryManager::new(identity.clone()));
    crate::core::transport::DeviceManager::new(identity, trust, discovery, dir).expect("a device manager")
}

pub fn core_config(dir: &std::path::Path, device: crate::core::identity::DeviceProfile) -> crate::core::runtime::CoreConfig {
    use std::sync::Arc;
    crate::core::runtime::CoreConfig {
        data_dir: dir.to_path_buf(),
        keys: Arc::new(crate::core::platform::NoKeyProtection),
        device,
        network: Arc::new(crate::core::platform::NoNetwork),
        platform: crate::core::platform::Platform { save_dir: dir.join("Downloads"), cache_dir: dir.join("cache"), ..Default::default() },
    }
}

/// A platform storage for tests: documents it describes, what it was told was saved, free space it reports.
#[derive(Default)]
pub struct RecordingStorage {
    pub documents: std::collections::HashMap<String, crate::core::platform::DocumentInfo>,
    pub saved: std::sync::Mutex<Vec<String>>,
    pub free: Option<u64>,
    /// Descriptors open_document hands over, each once.
    pub fds: std::sync::Mutex<std::collections::HashMap<String, i32>>,
    pub roots: Vec<crate::core::platform::StorageRoot>,
}

impl crate::core::platform::Storage for RecordingStorage {
    fn roots(&self) -> Vec<crate::core::platform::StorageRoot> {
        self.roots.clone()
    }
    fn open_document(&self, uri: String, _write: bool) -> Option<i32> {
        self.fds.lock().unwrap().remove(&uri)
    }
    fn describe(&self, uri: String) -> Option<crate::core::platform::DocumentInfo> {
        self.documents.get(&uri).cloned()
    }
    fn recent_photos(&self, _limit: u32, _before_ms: u64) -> Vec<String> {
        Vec::new()
    }
    fn thumbnail(&self, _path: String, _max_px: u32, _quality: u8) -> Option<Vec<u8>> {
        None
    }
    fn media_saved(&self, path: String) {
        self.saved.lock().unwrap().push(path);
    }
    fn allocatable_bytes(&self, _path: String) -> Option<u64> {
        self.free
    }
}

/// A platform shell for tests: what it was asked to open and to notify.
#[derive(Default)]
pub struct RecordingShell {
    pub opened: std::sync::Mutex<Vec<String>>,
    pub notes: std::sync::Mutex<Vec<(String, String, Option<String>)>>,
}

impl crate::core::platform::Shell for RecordingShell {
    fn open_with(&self, target: String, _mime: Option<String>) -> bool {
        self.opened.lock().unwrap().push(target);
        true
    }
    fn notify(&self, title: String, body: String, open_path: Option<String>) {
        self.notes.lock().unwrap().push((title, body, open_path));
    }
    fn hold_awake(&self, _held: bool) {}
}

/// Platform controls for tests: what was injected or vibrated; optionally an adapter that throws on its first call.
#[derive(Default)]
pub struct RecordingControls {
    pub events: std::sync::Mutex<Vec<crate::core::input_line::InputEvent>>,
    pub vibrations: std::sync::Mutex<Vec<(u8, u32)>>,
    pub panic_first: std::sync::atomic::AtomicBool,
}

impl RecordingControls {
    fn maybe_panic(&self) {
        if self.panic_first.swap(false, std::sync::atomic::Ordering::SeqCst) {
            panic!("an adapter that throws");
        }
    }
}

impl crate::core::platform::Controls for RecordingControls {
    fn input(&self, event: crate::core::input_line::InputEvent) {
        self.maybe_panic();
        self.events.lock().unwrap().push(event);
    }
    fn screen_size(&self) -> Option<crate::core::platform::ScreenSize> {
        self.maybe_panic();
        Some(crate::core::platform::ScreenSize { width: 1080.0, height: 2400.0 })
    }
    fn presenter_move(&self, _dx: f64, _dy: f64) {
        self.maybe_panic();
    }
    fn presenter_stop(&self) {
        self.maybe_panic();
    }
    fn overlay_allowed(&self) -> bool {
        true
    }
    fn request_overlay(&self) {}
    fn vibrate(&self, amplitude: u8, duration_ms: u32) {
        self.vibrations.lock().unwrap().push((amplitude, duration_ms));
    }
}

/// Platform audio for tests: records starts and stops, keeps what it was handed so the test can push captured
/// audio and pull playback; optionally refuses captures, or throws on its first call.
#[derive(Default)]
pub struct RecordingAudio {
    pub refuse: std::sync::Mutex<Option<String>>,
    pub panic_first: std::sync::atomic::AtomicBool,
    pub inputs: std::sync::Mutex<Vec<(crate::core::platform::CaptureSource, std::sync::Arc<crate::core::platform::AudioInput>)>>,
    pub outputs: std::sync::Mutex<Vec<(u32, std::sync::Arc<crate::core::platform::AudioOutput>)>>,
    pub calls: std::sync::Mutex<Vec<String>>,
    pub sources: std::sync::Mutex<std::collections::HashMap<u32, crate::core::platform::CaptureSource>>,
}

impl RecordingAudio {
    fn maybe_panic(&self) {
        if self.panic_first.swap(false, std::sync::atomic::Ordering::SeqCst) {
            panic!("an adapter that throws");
        }
    }

    /// The capture input most recently handed over for `source`.
    pub fn input(&self, source: crate::core::platform::CaptureSource) -> Option<std::sync::Arc<crate::core::platform::AudioInput>> {
        self.inputs.lock().unwrap().iter().rev().find(|(s, _)| *s == source).map(|(_, i)| i.clone())
    }

    pub fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl crate::core::platform::Audio for RecordingAudio {
    fn capture_start(
        &self,
        id: u32,
        source: crate::core::platform::CaptureSource,
        channels: u16,
        _device_id: Option<String>,
        into: std::sync::Arc<crate::core::platform::AudioInput>,
    ) -> Option<String> {
        self.maybe_panic();
        if let Some(reason) = self.refuse.lock().unwrap().clone() {
            return Some(reason);
        }
        self.calls.lock().unwrap().push(format!("capture_start {source:?} {channels}"));
        self.inputs.lock().unwrap().push((source, into));
        self.sources.lock().unwrap().insert(id, source);
        None
    }
    fn capture_stop(&self, id: u32) {
        let source = self.sources.lock().unwrap().get(&id).copied();
        self.calls.lock().unwrap().push(format!("capture_stop {}", source.map_or("unknown".to_string(), |s| format!("{s:?}"))));
    }
    fn playback_start(&self, id: u32, sample_rate: u32, channels: u16, from: std::sync::Arc<crate::core::platform::AudioOutput>) -> Option<String> {
        self.maybe_panic();
        self.calls.lock().unwrap().push(format!("playback_start {id} {sample_rate} {channels}"));
        self.outputs.lock().unwrap().push((id, from));
        None
    }
    fn playback_stop(&self, id: u32) {
        self.calls.lock().unwrap().push(format!("playback_stop {id}"));
    }
    fn capture_devices(&self) -> Vec<crate::core::platform::AudioDevice> {
        Vec::new()
    }
    fn output_devices(&self) -> Vec<crate::core::platform::AudioDevice> {
        Vec::new()
    }
}

/// A platform video adapter for tests: records calls and the inputs it was handed; refuses when told to.
#[derive(Default)]
pub struct RecordingVideo {
    pub refuse: std::sync::Mutex<Option<String>>,
    pub asks: bool,
    pub inputs: std::sync::Mutex<Vec<(u32, crate::core::platform::VideoSource, std::sync::Arc<crate::core::platform::VideoInput>)>>,
    pub calls: std::sync::Mutex<Vec<String>>,
    /// When set, the next start waits for a message here (the user still deciding).
    pub hold: std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>>,
}

impl RecordingVideo {
    pub fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    /// The most recently started stream: its id, source and input.
    pub fn last(&self) -> Option<(u32, crate::core::platform::VideoSource, std::sync::Arc<crate::core::platform::VideoInput>)> {
        self.inputs.lock().unwrap().last().cloned()
    }
}

impl crate::core::platform::Video for RecordingVideo {
    fn video_start(
        &self,
        id: u32,
        source: crate::core::platform::VideoSource,
        max_long: u32,
        max_short: u32,
        _fps: u32,
        _bitrate_bps: u32,
        into: std::sync::Arc<crate::core::platform::VideoInput>,
    ) -> Option<String> {
        let hold = self.hold.lock().unwrap().take();
        if let Some(decided) = hold {
            let _ = decided.recv();
        }
        if let Some(reason) = self.refuse.lock().unwrap().clone() {
            return Some(reason);
        }
        self.calls.lock().unwrap().push(format!("start {id} {source:?} {max_long}x{max_short}"));
        self.inputs.lock().unwrap().push((id, source, into));
        None
    }
    fn video_keyframe(&self, id: u32) {
        self.calls.lock().unwrap().push(format!("keyframe {id}"));
    }
    fn video_bitrate(&self, id: u32, bitrate_bps: u32) {
        self.calls.lock().unwrap().push(format!("bitrate {id} {bitrate_bps}"));
    }
    fn video_stop(&self, id: u32) {
        self.calls.lock().unwrap().push(format!("stop {id}"));
    }
    fn video_ready(&self) -> bool {
        true
    }
    fn asks_before_sharing(&self) -> bool {
        self.asks
    }
}

/// The platform's device features for tests: state it reports (set by the test), what it was asked to do,
/// and what it was handed to report through; optionally reads that throw, or actions it refuses.
#[derive(Default)]
pub struct RecordingDevice {
    pub battery: std::sync::Mutex<Option<crate::core::platform::Battery>>,
    pub sinks: std::sync::Mutex<Vec<crate::core::platform::Sink>>,
    pub sessions: std::sync::Mutex<Vec<crate::core::platform::Session>>,
    pub clipboard: std::sync::Mutex<Option<String>>,
    pub locked: std::sync::Mutex<Option<bool>>,
    pub torch: std::sync::Mutex<Option<bool>>,
    pub dnd: std::sync::Mutex<Option<crate::core::platform::DndState>>,
    pub apps: std::sync::Mutex<Vec<crate::core::platform::PhoneApp>>,
    pub features: Vec<String>,
    pub calls: std::sync::Mutex<Vec<String>>,
    pub watch: std::sync::Mutex<Option<std::sync::Arc<crate::core::platform::DeviceWatch>>>,
    pub panic_reads: std::sync::atomic::AtomicBool,
    pub refuse: bool,
    /// locked() takes this long, as a slow OS read would.
    pub slow_locked: Option<std::time::Duration>,
}

impl RecordingDevice {
    pub fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    fn call(&self, what: String) -> bool {
        self.calls.lock().unwrap().push(what);
        !self.refuse
    }

    fn read<T: Clone>(&self, value: &std::sync::Mutex<T>) -> T {
        if self.panic_reads.load(std::sync::atomic::Ordering::SeqCst) {
            panic!("an adapter that throws");
        }
        value.lock().unwrap().clone()
    }

    /// What the core handed `watch(true)`, to report through.
    pub fn news(&self) -> std::sync::Arc<crate::core::platform::DeviceWatch> {
        self.watch.lock().unwrap().clone().expect("the core never started watching")
    }
}

impl crate::core::platform::Device for RecordingDevice {
    fn watch(&self, on: bool, news: std::sync::Arc<crate::core::platform::DeviceWatch>) {
        self.calls.lock().unwrap().push(format!("watch {on}"));
        *self.watch.lock().unwrap() = on.then_some(news);
    }
    fn features(&self) -> Vec<String> {
        self.features.clone()
    }
    fn clipboard(&self) -> Option<String> {
        self.read(&self.clipboard)
    }
    fn set_clipboard(&self, text: String) {
        self.call(format!("clipboard {text}"));
    }
    fn battery(&self) -> Option<crate::core::platform::Battery> {
        self.read(&self.battery)
    }
    fn locked(&self) -> Option<bool> {
        if let Some(wait) = self.slow_locked {
            std::thread::sleep(wait);
        }
        self.read(&self.locked)
    }
    fn lock(&self) -> bool {
        self.call("lock".into())
    }
    fn volume_sinks(&self) -> Vec<crate::core::platform::Sink> {
        self.read(&self.sinks)
    }
    fn set_volume(&self, sink: String, percent: u32) {
        self.call(format!("volume {sink} {percent}"));
    }
    fn set_muted(&self, sink: String, muted: bool) {
        self.call(format!("mute {sink} {muted}"));
    }
    fn media_sessions(&self) -> Vec<crate::core::platform::Session> {
        self.read(&self.sessions)
    }
    fn media_control(&self, player: String, action: String) {
        self.call(format!("media {player} {action}"));
    }
    fn ring(&self, on: bool) {
        self.call(format!("ring {on}"));
    }
    fn locate(&self, max_age_ms: u64, timeout_ms: u64, precise: bool) -> crate::core::platform::Located {
        self.call(format!("locate {max_age_ms} {timeout_ms} {precise}"));
        crate::core::platform::Located::Unavailable { status: "unavailable".into() }
    }
    fn torch(&self) -> Option<bool> {
        self.read(&self.torch)
    }
    fn set_torch(&self, on: bool) -> bool {
        self.call(format!("torch {on}"))
    }
    fn dnd(&self) -> Option<crate::core::platform::DndState> {
        self.read(&self.dnd)
    }
    fn set_dnd(&self, on: bool) -> bool {
        self.call(format!("dnd {on}"))
    }
    fn reply_notification(&self, reply_id: String, message: String) -> bool {
        self.call(format!("reply {reply_id} {message}"))
    }
    fn call_action(&self, action: String) -> bool {
        self.call(format!("call {action}"))
    }
    fn apps(&self) -> Vec<crate::core::platform::PhoneApp> {
        self.read(&self.apps)
    }
    fn launch_app(&self, package: String) -> bool {
        self.call(format!("launch {package}"))
    }
}



// ---- Two in-process devices (transport_tls.rs, tunnel.rs) ----

use crate::core::identity::{load_or_create_identity, DeviceIdentity};
use crate::core::trust::{TrustStore, TrustedDevice};

pub struct Node {
    pub mgr: std::sync::Arc<crate::core::transport::DeviceManager>,
    pub identity: DeviceIdentity,
    _dir: TempDir,
}

pub fn node(label: &str) -> Node {
    let dir = TempDir::new(label);
    let identity = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &desktop_profile()).expect("an identity");
    let trust = std::sync::Arc::new(tokio::sync::RwLock::new(TrustStore::new(dir.path())));
    let discovery = std::sync::Arc::new(crate::core::discovery::DiscoveryManager::new(identity.clone()));
    let mgr = crate::core::transport::DeviceManager::new(identity.clone(), trust, discovery, dir.path()).expect("a device manager");
    Node { mgr, identity, _dir: dir }
}

/// Accepts TLS connections for `mgr` on an ephemeral loopback port (start_server uses the fixed one).
pub async fn listen(mgr: &std::sync::Arc<crate::core::transport::DeviceManager>) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mgr = mgr.clone();
    tokio::spawn(async move {
        while let Ok((stream, addr)) = listener.accept().await {
            let mgr = mgr.clone();
            tokio::spawn(async move {
                let Ok(tls) = mgr.tls_acceptor().accept(stream).await else { return };
                let cert = tls.get_ref().1.peer_certificates().and_then(|c| c.first()).map(|c| c.to_vec());
                let (r, w) = tokio::io::split(tls);
                mgr.handle_connection(r, w, addr.ip().to_string(), cert, false, None).await;
            });
        }
    });
    port
}

pub async fn eventually<F: Fn() -> Fut, Fut: std::future::Future<Output = bool>>(check: F) -> bool {
    for _ in 0..250 {
        if check().await {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    false
}

pub async fn sees(mgr: &crate::core::transport::DeviceManager, id: &str) -> Option<bool> {
    mgr.net.active_peers.read().await.get(id).map(|p| p.trusted)
}

pub fn trusted_record(identity: &DeviceIdentity) -> TrustedDevice {
    TrustedDevice {
        device_id: identity.device_id.clone(),
        device_name: identity.device_name.clone(),
        cert_pem: identity.cert_pem.clone(),
        paired_at: chrono::Utc::now().timestamp_millis(),
        ip_address: None,
        tailscale_ip: None,
        device_type: None,
    }
}

