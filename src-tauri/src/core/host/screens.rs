// What this PC streams to a paired device: its screen (remote control, a second screen through Extend
// screen) and, the other way round, a phone's camera received for the virtual webcam.

use super::*;

/// Only one phone at a time looks for a screen, so two never claim the same monitor.
static SCREENS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

impl DeviceManager {
    /// Whether this screen can be encoded: by the GPU's H.264 encoder, or else by Cisco's library.
    /// Only a PC without a working hardware encoder needs the library; if it is missing there the
    /// user is asked (at most once a minute) instead of failing quietly; viewers keep asking for
    /// the stream, so it starts by itself after the download.
    pub(crate) async fn h264_ready(&self) -> bool {
        // The platform looks (a PC: its GPU, once, then the library), on a blocking thread.
        let video = self.platform().video.clone();
        if crate::core::platform::blocking(move || video.video_ready()).await.unwrap_or(false) {
            return true;
        }
        let ask = {
            let mut state = self.plugin_state.lock().await;
            let due = state.h264_prompted_at.is_none_or(|t| t.elapsed() > Duration::from_secs(60));
            if due {
                state.h264_prompted_at = Some(std::time::Instant::now());
            }
            due
        };
        if ask {
            self.emit("h264-component-needed", Value::Null).await;
        }
        false
    }

    /// A viewer's request (its permission already checked); returns whether it is consumed here, out of the UI's
    /// sight. A PC shares at once and the UI also sees it; a phone's UI asks its user (then calls host_stream), unless
    /// the phone already streams to someone else.
    pub(crate) async fn on_screen_request(self: &Arc<Self>, device_id: &str, body: &Value) -> bool {
        let refuse = if self.platform().video.asks_before_sharing() {
            // Busy with another viewer: told at once, rather than left to its own timeout.
            self.hosting_another(device_id).await
        } else {
            // A PC shares its screen, never a camera; sharing the screen in its place would surprise the viewer.
            body.get("source").and_then(Value::as_str) == Some("camera")
        };
        if refuse {
            let _ = self.send_link_packet(device_id, LinkPacket::new("link.remotecontrol.signal", json!({ "type": "denied" }))).await;
            return true;
        }
        if !self.platform().video.asks_before_sharing() {
            self.effects().share_screen(self, device_id, body).await;
        }
        false
    }

    /// Whether a stream to a device other than `device_id` runs, on a device that hosts one at a time (a phone).
    pub(crate) async fn hosting_another(&self, device_id: &str) -> bool {
        if !self.platform().video.asks_before_sharing() {
            return false;
        }
        let state = self.plugin_state.lock().await;
        state.captures.iter().any(|(id, c)| id != device_id && !c.handle.is_finished())
    }

    /// This device's user agreed to share `source` with `device_id`: true once it streams. False when that device
    /// may not have it, another device is being streamed to, or the platform refused (the user declined).
    pub async fn host_stream(self: &Arc<Self>, device_id: &str, source: VideoSource) -> bool {
        let key = if matches!(source, VideoSource::Camera { .. }) { "camera" } else { "remotecontrol" };
        if !self.allowed(device_id, key) {
            return false;
        }
        {
            let state = self.plugin_state.lock().await;
            let running = |id: &str| state.captures.get(id).is_some_and(|c| !c.handle.is_finished());
            if state.captures.keys().any(|id| id != device_id && running(id)) {
                return false;
            }
            // The device already watching resumes; asking for the other source (screen or camera) switches to it.
            if state.captures.get(device_id).is_some_and(|c| !c.handle.is_finished() && c.source == source) {
                return true;
            }
        }
        self.plugin_state.lock().await.drop_capture(device_id);
        let (started_tx, started) = tokio::sync::oneshot::channel();
        self.start_stream(device_id, source, rtc_share::Display::Primary, None, Some(started_tx)).await;
        matches!(started.await, Ok(Ok(())))
    }

    /// Whether this device's user shares its screen with `device_id` right now: on a phone, the only time that
    /// device's taps may land.
    pub(crate) async fn shares_screen_with(&self, device_id: &str) -> bool {
        let state = self.plugin_state.lock().await;
        state.captures.get(device_id).is_some_and(|c| {
            !c.handle.is_finished() && c.live.load(std::sync::atomic::Ordering::Relaxed) && matches!(c.source, VideoSource::Screen { .. })
        })
    }

    /// A switch was turned off: the stream it allowed (by `source`) ends, and the viewer is told it was refused.
    pub(crate) async fn end_stream_for_revoke(&self, device_id: &str, source: impl Fn(VideoSource) -> bool) {
        let ended = {
            let mut state = self.plugin_state.lock().await;
            let matching = state.captures.get(device_id).is_some_and(|c| source(c.source));
            if matching {
                state.drop_capture(device_id);
            }
            matching
        };
        if ended {
            let _ = self.send_link_packet(device_id, LinkPacket::new("link.remotecontrol.signal", json!({ "type": "denied" }))).await;
        }
    }

    /// Ends every stream this device hosts.
    pub async fn stop_hosted_streams(&self) {
        let mut state = self.plugin_state.lock().await;
        let ids: Vec<String> = state.captures.keys().cloned().collect();
        for id in ids {
            state.drop_capture(&id);
        }
    }

    /// A viewer's request for this screen (its permission already checked): the main screen, or an
    /// extra one of its own to extend onto.
    pub(crate) async fn share_screen_on_request(self: &Arc<Self>, device_id: &str, body: &Value) {
        let display = rtc_share::Display::from_request(body);
        if display == rtc_share::Display::Extended && !self.claim_extended_screen(device_id).await {
            // Nothing to extend onto: the viewer says how to add a second screen.
            let _ = self.send_link_packet(device_id, LinkPacket::new("link.remotecontrol.signal", json!({ "type": "no_second_screen" }))).await;
        } else {
            self.start_stream(device_id, display.source(), display, rtc_share::viewport_from_request(body), None).await;
        }
    }

    /// Streams this screen to `device_id` over WebRTC until asked to stop or the peer goes away.
    /// The viewer retries its request every few seconds until video arrives, so a request that
    /// lands while a session for the same peer is still being set up is ignored rather than
    /// restarting it.
    pub(super) async fn start_stream(
        self: &Arc<Self>,
        device_id: &str,
        source: VideoSource,
        display: rtc_share::Display,
        viewport: Option<(u32, u32)>,
        started: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    ) {
        const SETTLE: Duration = Duration::from_secs(8);
        {
            let state = self.plugin_state.lock().await;
            let settling = state
                .captures
                .get(device_id)
                .is_some_and(|c| !c.handle.is_finished() && c.display == display && c.started.elapsed() < SETTLE);
            if settling {
                return;
            }
        }
        if !self.h264_ready().await {
            return;
        }
        // Only this phone's own session is replaced; other phones keep streaming, and the virtual
        // monitors stay on so restarting a stream does not switch them off and on again.
        let (signals_tx, signals_rx) = tokio::sync::mpsc::unbounded_channel();
        let screen = {
            let mut state = self.plugin_state.lock().await;
            match display {
                rtc_share::Display::Extended => state.screens.entry(device_id.to_string()).or_default().clone(),
                // A phone that switched back to the main screen no longer needs its own monitor.
                rtc_share::Display::Primary => {
                    state.screens.remove(device_id);
                    state.display_leases.remove(device_id);
                    Arc::new(std::sync::atomic::AtomicU32::new(0))
                }
            }
        };
        let viewer = rtc_share::Viewer::Paired(device_id.to_string());
        // The stream counts as live (taps may land) only once the picture started.
        let live = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (started_tx, started_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        {
            let live = live.clone();
            tokio::spawn(async move {
                let outcome = started_rx.await.unwrap_or_else(|_| Err("the session ended".into()));
                live.store(outcome.is_ok(), std::sync::atomic::Ordering::Relaxed);
                if let Some(started) = started {
                    let _ = started.send(outcome);
                }
            });
        }
        let task = tokio::spawn(rtc_share::run(self.clone(), viewer, source, screen.clone(), viewport, signals_rx, Some(started_tx)));
        let mut state = self.plugin_state.lock().await;
        if let Some(old) = state.captures.remove(device_id) {
            old.handle.abort();
        }
        state.captures.insert(
            device_id.to_string(),
            Capture { handle: task.abort_handle(), started: std::time::Instant::now(), display, source, live, signals: signals_tx },
        );
        drop(state);
        // A stream keeps the heartbeat at the busy pace for as long as it runs (session_active).
        self.mark_session(device_id, Duration::from_secs(1)).await;
    }

    /// Hands the viewer's WebRTC answer or ICE candidate to the running screen-share session.
    pub(crate) async fn forward_rtc_signal(&self, device_id: &str, body: &Value) -> bool {
        let Some(signal) = rtc_share::parse_signal(body) else { return false };
        let state = self.plugin_state.lock().await;
        // Only the peer this session is streaming to may steer it. For any other device these
        // packets are the other direction (this PC is the viewer and the phone is the host), so
        // they belong to the UI and must not be consumed here.
        if let Some(capture) = state.captures.get(device_id) {
            let _ = capture.signals.send(signal);
            return true;
        }
        false
    }

    /// Starts receiving `device_id`'s camera natively for the virtual webcam. Fails when the H.264
    /// component is missing; the UI then receives the camera itself.
    #[cfg(desktop)]
    pub async fn start_camera_rx(self: &Arc<Self>, device_id: &str) -> Result<(), crate::core::error::LinkError> {
        if !camera_rx::available(self.platform().drivers.camera.as_ref(), &self.stores.config_dir) {
            return Err(crate::core::error::LinkError::unsupported("The H.264 component is not installed."));
        }
        let (signals_tx, signals_rx) = tokio::sync::mpsc::unbounded_channel();
        let status = Arc::new(camera_rx::Status::default());
        let task = tokio::spawn(camera_rx::run(self.clone(), device_id.to_string(), signals_rx, status.clone()));
        let session = CameraRx { handle: task.abort_handle(), signals: signals_tx, status };
        if let Some(old) = self.plugin_state.lock().await.camera_rx.insert(device_id.to_string(), session) {
            old.handle.abort();
        }
        self.mark_session(device_id, Duration::from_secs(1)).await;
        Ok(())
    }

    #[cfg(desktop)]
    pub async fn stop_camera_rx(&self, device_id: &str) {
        if let Some(old) = self.plugin_state.lock().await.camera_rx.remove(device_id) {
            old.handle.abort();
        }
    }

    /// How a native camera session is doing, for the UI.
    #[cfg(desktop)]
    pub async fn camera_rx_status(&self, device_id: &str) -> Value {
        let session = self.plugin_state.lock().await.camera_rx.get(device_id).map(|s| s.status.clone());
        let mut status = session.map(|s| s.to_json()).unwrap_or_else(|| json!({ "offered": false, "live": false, "error": null }));
        status["available"] = json!(camera_rx::available(self.platform().drivers.camera.as_ref(), &self.stores.config_dir));
        status
    }

    /// Hands the phone's WebRTC offer or ICE candidate to the native camera session, if there is one.
    #[cfg(desktop)]
    pub(crate) async fn forward_camera_signal(&self, device_id: &str, body: &Value) -> bool {
        let Some(signal) = camera_rx::parse_signal(body) else { return false };
        match self.plugin_state.lock().await.camera_rx.get(device_id) {
            Some(session) => session.signals.send(signal).is_ok(),
            None => false,
        }
    }

    /// A phone receives no camera natively: every signal is the UI's.
    #[cfg(mobile)]
    pub(crate) async fn forward_camera_signal(&self, _device_id: &str, _body: &Value) -> bool {
        false
    }

    /// Gives `device_id` its own screen to extend onto: a real extra monitor nobody else is using,
    /// otherwise a virtual one that the installed helper service switches on just for this phone.
    /// Several phones can extend at once, and none of them disturbs the others' monitors. False
    /// when no screen could be found.
    pub(super) async fn claim_extended_screen(&self, device_id: &str) -> bool {
        use std::sync::atomic::Ordering;
        let _serial = SCREENS.lock().await;
        self.rebind_screens().await;
        let (mine, claimed, mut leased) = {
            let mut state = self.plugin_state.lock().await;
            let mine = state.screens.entry(device_id.to_string()).or_default().clone();
            let claimed: Vec<u32> = state.screens.iter().filter(|(id, _)| *id != device_id).map(|(_, s)| s.load(Ordering::Relaxed)).collect();
            (mine, claimed, state.display_leases.contains_key(device_id))
        };
        // The viewer retries while it waits, so a phone that already has its screen is done.
        let connected = tokio::task::spawn_blocking(rtc_share::extra_screens).await.unwrap_or_default();
        if mine.load(Ordering::Relaxed) != 0 && connected.iter().any(|s| s.id == mine.load(Ordering::Relaxed)) {
            return true;
        }
        mine.store(0, Ordering::Relaxed);
        // Windows takes a moment to bring a new monitor up.
        for attempt in 0..50 {
            let screens = tokio::task::spawn_blocking(rtc_share::extra_screens).await.unwrap_or_default();
            let free = |wanted_virtual: bool| screens.iter().find(|s| s.is_virtual == wanted_virtual && !claimed.contains(&s.id)).copied();
            if let Some(screen) = free(leased) {
                mine.store(screen.id, Ordering::Relaxed);
                return true;
            }
            if !leased {
                // No spare real monitor: switch on a virtual one for this phone alone.
                let display = self.platform().drivers.display.clone();
                match tokio::task::spawn_blocking(move || display.acquire()).await {
                    Ok(Ok(lease)) => {
                        self.plugin_state.lock().await.display_leases.insert(device_id.to_string(), lease);
                        leased = true;
                        continue;
                    }
                    Ok(Err(reason)) => log::info!("virtual display unavailable: {reason}"),
                    Err(_) => {}
                }
                break;
            }
            if matches!(attempt, 6 | 16 | 30 | 44) {
                // New monitors can come up duplicated rather than extended; ask Windows to extend them.
                let display = self.platform().drivers.display.clone();
                let _ = tokio::task::spawn_blocking(move || display.extend_desktop()).await;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        // Give up: this phone has no screen, and must not keep a monitor switched on for nothing.
        let mut state = self.plugin_state.lock().await;
        if !state.captures.contains_key(device_id) {
            state.screens.remove(device_id);
            state.display_leases.remove(device_id);
        }
        false
    }

    /// An unpaired guest extending this PC (input_guest.rs) gets its own screen the same way as a
    /// paired phone, keyed by its guest key. None when no screen could be found.
    pub(crate) async fn claim_guest_screen(&self, key: &str) -> Option<Arc<std::sync::atomic::AtomicU32>> {
        if !self.claim_extended_screen(key).await {
            return None;
        }
        self.plugin_state.lock().await.screens.get(key).cloned()
    }

    /// Gives a guest's extra screen up; a virtual monitor switched on for it goes off with its lease.
    pub(crate) async fn release_guest_screen(&self, key: &str) {
        let mut state = self.plugin_state.lock().await;
        state.screens.remove(key);
        state.display_leases.remove(key);
    }

    /// Points every phone that holds a virtual monitor at a monitor that still exists. Windows renumbers
    /// monitors when one comes or goes, so a phone's stored id can go stale while its monitor is fine.
    /// The caller holds `SCREENS`.
    pub(super) async fn rebind_screens(&self) {
        use std::sync::atomic::Ordering;
        let screens = tokio::task::spawn_blocking(rtc_share::extra_screens).await.unwrap_or_default();
        let state = self.plugin_state.lock().await;
        let mut phones: Vec<(&String, u32, bool)> =
            state.screens.iter().map(|(id, s)| (id, s.load(Ordering::Relaxed), state.display_leases.contains_key(id))).collect();
        let mut ids: Vec<(u32, bool)> = phones.iter().map(|(_, id, leased)| (*id, *leased)).collect();
        rtc_share::rebind_virtual_screens(&mut ids, &screens);
        for ((device, old, _), (new, _)) in phones.drain(..).zip(ids) {
            if new != old {
                log::info!("[RemoteControl] {device}: its extended screen was renumbered ({old} -> {new})");
                state.screens[device].store(new, Ordering::Relaxed);
            }
        }
    }

    /// Called by a stream that cannot find its monitor any more.
    #[cfg(desktop)]
    pub(crate) async fn reclaim_extended_screen(&self) {
        let _serial = SCREENS.lock().await;
        self.rebind_screens().await;
    }

    pub(crate) async fn stop_screen_share(&self, device_id: &str) {
        self.plugin_state.lock().await.drop_capture(device_id);
    }
}
