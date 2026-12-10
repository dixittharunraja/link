// The PC's own features for paired devices: the clipboard, battery, lock, playback volumes and display
// brightness, media sessions, ringing and location, over the Windows code beside it in core/platform/windows.

use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use crate::core::platform::{Battery, Device, DeviceWatch, Located, Session, Sink};
use super::{location, media, power, ring, volume};
use super::sysevents;

#[derive(Default)]
pub struct WindowsDevice {
    // Where changes go while the core watches; None stops them (the system event thread runs for the process).
    news: Arc<Mutex<Option<Arc<DeviceWatch>>>>,
    events: Once,
    // The volume and media change subscriptions, alive only while watching.
    watchers: Mutex<Option<(volume::Watcher, media::Watcher)>>,
}

impl WindowsDevice {
    pub fn new() -> Self {
        Self::default()
    }

    /// Forwards the system events (sysevents) to whoever watches now. Started on the first watch.
    fn start_events(&self) {
        let news = self.news.clone();
        self.events.call_once(|| {
            let mut events = sysevents::start();
            let spawned = std::thread::Builder::new().name("link-device-events".into()).spawn(move || {
                while let Some(event) = events.blocking_recv() {
                    let Some(to) = news.lock().ok().and_then(|n| n.clone()) else { continue };
                    match event {
                        sysevents::Event::Clipboard => {
                            // The program that copied may still hold the clipboard open for a moment.
                            std::thread::sleep(Duration::from_millis(40));
                            if let Some(text) = read_clipboard() {
                                to.clipboard(text);
                            }
                        }
                        sysevents::Event::Locked(locked) => to.locked(locked),
                        sysevents::Event::Power => to.battery(),
                    }
                }
            });
            if let Err(e) = spawned {
                log::error!("Could not start the device event thread: {e}");
            }
        });
    }
}

fn read_clipboard() -> Option<String> {
    arboard::Clipboard::new().ok()?.get_text().ok()
}

impl Device for WindowsDevice {
    fn watch(&self, on: bool, news: Arc<DeviceWatch>) {
        if let Ok(mut current) = self.news.lock() {
            *current = on.then(|| news.clone());
        }
        let Ok(mut watchers) = self.watchers.lock() else { return };
        if !on {
            *watchers = None;
            return;
        }
        self.start_events();
        if watchers.is_none() {
            let (on_volume, on_media) = (news.clone(), news);
            *watchers = Some((volume::watch(move || on_volume.volume()), media::watch(move |_| on_media.media())));
        }
    }

    fn features(&self) -> Vec<String> {
        ["systemvolume", "lock", "mpris", "clipboard", "location"].map(String::from).to_vec()
    }

    fn clipboard(&self) -> Option<String> {
        read_clipboard()
    }

    fn set_clipboard(&self, text: String) {
        if let Ok(mut clipboard) = arboard::Clipboard::new() {
            let _ = clipboard.set_text(text);
        }
    }

    fn battery(&self) -> Option<Battery> {
        power::battery()
    }

    fn locked(&self) -> Option<bool> {
        Some(power::is_locked())
    }

    fn lock(&self) -> bool {
        power::lock_workstation()
    }

    fn volume_sinks(&self) -> Vec<Sink> {
        volume::list()
    }

    fn set_volume(&self, sink: String, percent: u32) {
        volume::set_volume(&sink, percent);
    }

    fn set_muted(&self, sink: String, muted: bool) {
        volume::set_muted(&sink, muted);
    }

    fn media_sessions(&self) -> Vec<Session> {
        media::sessions()
    }

    fn media_control(&self, player: String, action: String) {
        media::control(&player, &action);
    }

    fn ring(&self, on: bool) {
        if on { ring::start() } else { ring::stop() }
    }

    fn locate(&self, max_age_ms: u64, timeout_ms: u64, precise: bool) -> Located {
        match location::locate(Duration::from_millis(max_age_ms), Duration::from_millis(timeout_ms), precise) {
            Ok(fix) => Located::Fix { json: fix.to_string() },
            Err(e) => Located::Unavailable { status: e.status().to_string() },
        }
    }

    // A PC has no torch, Do Not Disturb switch for peers, phone notifications, calls or apps to open.
    crate::core::platform::no_phone_features!();
}
