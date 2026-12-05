// The system state this PC pushes to paired devices as it changes: media sessions, volume, battery, lock
// state, the clipboard and the screensaver, plus ringing.

use super::*;

impl DeviceManager {
    pub(crate) async fn broadcast_media(&self) {
        let sessions = self.effects().media_sessions().await;
        self.plugin_state.lock().await.media = sessions.clone();
        self.broadcast_permitted("mpris", || media_packet(&sessions)).await;
    }

    /// After a media control: the state the player reports next (through the media watcher) is sent
    /// even if nothing changed, so a phone that showed the control as applied learns the truth. If the
    /// player raises no event, the state is read and sent after MEDIA_CONTROL_SAFETY.
    pub(crate) async fn media_control_sent(self: &Arc<Self>) {
        let seq = {
            let mut state = self.plugin_state.lock().await;
            state.media_control_seq += 1;
            state.media_control = Some(state.media_control_seq);
            state.media_control_seq
        };
        let mgr = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(MEDIA_CONTROL_SAFETY).await;
            let unanswered = {
                let mut state = mgr.plugin_state.lock().await;
                let unanswered = state.media_control == Some(seq);
                if unanswered {
                    state.media_control = None;
                }
                unanswered
            };
            if unanswered {
                mgr.broadcast_media().await;
            }
        });
    }

    /// Reads the media sessions and tells the permitted peers when something other than the
    /// playback position changed.
    pub(super) async fn refresh_media(&self) {
        self.on_media_state(self.effects().media_sessions().await).await;
    }

    /// Takes a media state (read fresh, or rebuilt by the media watcher after an event) and tells the
    /// permitted peers when something other than the playback position changed, or when a control is
    /// waiting for its answer.
    pub(super) async fn on_media_state(&self, sessions: Vec<Session>) {
        let changed = {
            let mut state = self.plugin_state.lock().await;
            let changed = !same_media(&state.media, &sessions) || state.media_control.take().is_some();
            if changed {
                state.media = sessions.clone();
            }
            changed
        };
        if changed {
            self.broadcast_permitted("mpris", || media_packet(&sessions)).await;
        }
    }

    /// Reads the playback devices and tells the permitted peers when they changed. Nothing is sent
    /// while a peer's volume requests are being applied: apply_volume_requests replies with the
    /// result, and a read in between would send the requester a stale step.
    pub(super) async fn refresh_volume(&self) {
        let sinks = volume::list().await;
        let changed = {
            let mut state = self.plugin_state.lock().await;
            let changed = !state.volume_worker && !sinks.is_empty() && state.volume != sinks;
            if changed {
                state.volume = sinks.clone();
            }
            changed
        };
        if changed {
            self.broadcast_permitted("systemvolume", || volume_packet(&sinks)).await;
        }
    }

    /// Queues a volume change for apply_volume_requests, starting it if it is not running.
    pub(crate) async fn queue_volume_request(self: &Arc<Self>, sink: String, percent: Option<u32>, muted: Option<bool>) {
        let start = {
            let mut state = self.plugin_state.lock().await;
            let pending = state.volume_pending.entry(sink).or_default();
            if percent.is_some() {
                pending.volume = percent;
            }
            if muted.is_some() {
                pending.muted = muted;
            }
            !std::mem::replace(&mut state.volume_worker, true)
        };
        if start {
            tokio::spawn(self.clone().apply_volume_requests());
        }
    }

    /// Applies queued volume requests, newest per sink, until none are left, then sends every
    /// permitted peer (the requester included) the result once. The stored state is updated too, so
    /// the change notifications this raises do not send the same state again and the requester's
    /// slider does not jump back.
    pub(super) async fn apply_volume_requests(self: Arc<Self>) {
        loop {
            let next = {
                let mut state = self.plugin_state.lock().await;
                let sink = state.volume_pending.keys().next().cloned();
                sink.and_then(|s| state.volume_pending.remove_entry(&s))
            };
            match next {
                Some((sink, request)) => {
                    if let Some(percent) = request.volume {
                        self.effects().set_volume(sink.clone(), percent).await;
                    }
                    if let Some(muted) = request.muted {
                        self.effects().set_muted(sink, muted).await;
                    }
                }
                None => {
                    let sinks = self.effects().volume_sinks().await;
                    {
                        let mut state = self.plugin_state.lock().await;
                        // A request that came in while the list was read is applied before replying.
                        if !state.volume_pending.is_empty() {
                            continue;
                        }
                        state.volume_worker = false;
                        if !sinks.is_empty() {
                            state.volume = sinks.clone();
                        }
                    }
                    self.broadcast_permitted("systemvolume", || volume_packet(&sinks)).await;
                    return;
                }
            }
        }
    }

    /// Keeps the display awake only while the setting is on and a paired device is connected.
    /// Called when a device connects, disconnects or is unpaired, and when the setting changes.
    pub async fn refresh_screensaver(&self) {
        let enabled = self.stores.settings.lock().is_ok_and(|s| s.get_bool("screensaver_inhibit", true));
        let connected = !self.paired_peer_ids().await.is_empty();
        screensaver::set_wanted(enabled && connected);
        // Same lifecycle (every connect, disconnect and unpair passes through here).
        self.refresh_state_watchers(connected).await;
    }

    /// Subscribes to the Windows volume and media change events while a paired device is connected
    /// (nobody to tell otherwise) and drops the subscriptions when the last one goes.
    pub(super) async fn refresh_state_watchers(&self, connected: bool) {
        let mut state = self.plugin_state.lock().await;
        if !connected {
            state.volume_watch = None;
            state.media_watch = None;
            return;
        }
        if state.volume_watch.is_none()
            && let Some(tx) = state.volume_events.clone() {
                state.volume_watch = Some(volume::watch(move || {
                    let _ = tx.send(());
                }));
            }
        if state.media_watch.is_none()
            && let Some(tx) = state.media_events.clone() {
                state.media_watch = Some(media::watch(move |sessions| {
                    let _ = tx.send(sessions);
                }));
            }
    }

    pub(crate) async fn stop_ringing(&self, device_id: &str, tell_peer: bool) {
        self.effects().ring(false);
        {
            let mut state = self.plugin_state.lock().await;
            if state.ringer.as_deref() == Some(device_id) {
                state.ringer = None;
            }
        }
        if tell_peer {
            let _ = self.send_link_packet(device_id, LinkPacket::new("link.findmydevice.request", json!({ "cancel": true }))).await;
        }
        self.emit("find-my-device-stopped", json!({ "deviceId": device_id })).await;
    }

    /// The user dismissed the ring on this PC: stop it and tell whoever asked.
    pub async fn stop_local_ringing(&self) {
        let ringer = self.plugin_state.lock().await.ringer.clone();
        match ringer {
            Some(id) => self.stop_ringing(&id, true).await,
            None => self.effects().ring(false),
        }
    }

    /// Reads the battery and tells paired devices when it changed.
    pub(super) async fn refresh_battery(self: &Arc<Self>) {
        let now = power::battery();
        let changed = {
            let mut state = self.plugin_state.lock().await;
            let changed = now.is_some() && state.battery != now;
            state.battery = now;
            changed
        };
        if let (true, Some(b)) = (changed, now) {
            self.broadcast_paired(|| battery_packet(b)).await;
        }
    }

    pub fn start_watchers(self: &Arc<Self>) {
        // Volume and media changes are pushed by Windows too, through watchers that only exist while a
        // paired device is connected (refresh_state_watchers). They deliver here: the volume watcher
        // says something changed and the state is read fresh (refresh_volume skips it mid-drag), the
        // media watcher hands over the rebuilt state.
        let mgr = self.clone();
        let (volume_tx, mut volume_rx) = tokio::sync::mpsc::unbounded_channel();
        let (media_tx, mut media_rx) = tokio::sync::mpsc::unbounded_channel();
        tauri::async_runtime::spawn(async move {
            {
                let mut state = mgr.plugin_state.lock().await;
                state.volume_events = Some(volume_tx);
                state.media_events = Some(media_tx);
            }
            // A device may have connected before the senders were in place.
            mgr.refresh_state_watchers(!mgr.paired_peer_ids().await.is_empty()).await;
            loop {
                tokio::select! {
                    Some(()) = volume_rx.recv() => mgr.refresh_volume().await,
                    Some(sessions) = media_rx.recv() => mgr.on_media_state(sessions).await,
                    else => break,
                }
            }
        });

        // Clipboard, lock state and battery are pushed by Windows (see sysevents.rs) instead of being polled.
        let mgr = self.clone();
        let mut events = sysevents::start();
        tauri::async_runtime::spawn(async move {
            let mut locked = power::is_locked();
            mgr.refresh_battery().await;
            while let Some(event) = events.recv().await {
                match event {
                    sysevents::Event::Clipboard => {
                        // The program that copied may still hold the clipboard open for a moment.
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        let changed = tokio::task::spawn_blocking(clipboard::poll).await.ok().flatten();
                        if let Some(text) = changed {
                            mgr.broadcast_permitted("clipboard", || LinkPacket::new("link.clipboard", json!({ "content": text }))).await;
                        }
                    }
                    sysevents::Event::Locked(now) => {
                        if now != locked {
                            locked = now;
                            mgr.broadcast_paired(|| lock_packet(now, None)).await;
                        }
                    }
                    sysevents::Event::Power => mgr.refresh_battery().await,
                }
            }
        });

        // Keep the display awake only while the setting is on and a paired device is connected. A
        // connect applies it through initial_sync; a disconnect is heard here (transport.rs emits the
        // event after the peer is gone), and the settings and unpair commands apply it themselves.
        let mgr = self.clone();
        tauri::async_runtime::spawn(async move {
            mgr.refresh_screensaver().await;
            if let Some(app) = mgr.app_handle().await {
                use tauri::Listener;
                let on_disconnect = mgr.clone();
                app.listen("device-disconnected", move |_| {
                    let mgr = on_disconnect.clone();
                    tauri::async_runtime::spawn(async move { mgr.refresh_screensaver().await });
                });
            }
        });
    }
}
