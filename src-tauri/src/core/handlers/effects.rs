use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use crate::core::input_line::{self, HoldFilter};
use crate::core::platform::{self, Located, Session, Sink};
use crate::core::plugins::location::Unavailable;
#[cfg(desktop)]
use crate::core::plugins::gamepad;
use crate::core::transport::DeviceManager;

// Everything a paired device's packet or input line can make happen on this PC goes through this trait:
// injected input, the presenter dot, game controllers, the clipboard, run commands, media and volume,
// locking, ringing, toasts, location and screen sharing. The live app uses SystemEffects; the dispatch tests
// (core/tests/dispatch.rs) put a recorder in its place and check that nothing reaches it while a
// permission is off.

#[async_trait::async_trait]
pub(crate) trait Effects: Send + Sync {
    /// One line of the input protocol (core/input_line.rs).
    fn input(&self, manager: &DeviceManager, line: &str);
    /// Typed text, applied whole.
    fn text(&self, manager: &DeviceManager, text: &str);
    fn presenter_move(&self, manager: &DeviceManager, dx: f64, dy: f64);
    fn presenter_stop(&self, manager: &DeviceManager);
    fn set_clipboard(&self, manager: &DeviceManager, text: &str);
    #[cfg(desktop)]
    fn run_command(&self, manager: &DeviceManager, key: &str);
    /// A command for the virtual game controllers (core/joystick.rs).
    #[cfg(desktop)]
    fn gamepad(&self, manager: &DeviceManager, command: gamepad::Command);
    async fn media_sessions(&self, manager: &DeviceManager) -> Vec<Session>;
    async fn media_control(&self, manager: &DeviceManager, player: String, action: String);
    async fn volume_sinks(&self, manager: &DeviceManager) -> Vec<Sink>;
    async fn set_volume(&self, manager: &DeviceManager, sink: String, percent: u32);
    async fn set_muted(&self, manager: &DeviceManager, sink: String, muted: bool);
    async fn lock_screen(&self, manager: &DeviceManager) -> bool;
    fn ring(&self, manager: &DeviceManager, on: bool);
    fn toast(&self, title: &str, body: &str);
    async fn locate(&self, manager: &DeviceManager, max_age: Duration, timeout: Duration, precise: bool) -> Result<Value, Unavailable>;
    /// Starts streaming this screen to a device that asked for it (the request body says which screen).
    async fn share_screen(&self, manager: &Arc<DeviceManager>, device_id: &str, body: &Value);
}

/// The real thing.
pub(crate) struct SystemEffects;

#[async_trait::async_trait]
impl Effects for SystemEffects {
    fn input(&self, manager: &DeviceManager, line: &str) {
        static HOLDS: std::sync::OnceLock<HoldFilter> = std::sync::OnceLock::new();
        let Some(event) = input_line::parse(line) else { return };
        if HOLDS.get_or_init(HoldFilter::default).admits(&event) {
            let controls = manager.platform().controls.clone();
            if crate::core::platform::guarded(|| controls.input(event)).is_none() {
                log::warn!("The platform's input adapter failed");
            }
        }
    }

    fn text(&self, manager: &DeviceManager, text: &str) {
        let Some(event) = input_line::text_event(text) else { return };
        let controls = manager.platform().controls.clone();
        if crate::core::platform::guarded(|| controls.input(event)).is_none() {
            log::warn!("The platform's input adapter failed");
        }
    }

    // These run on the one task that receives every device's input, so a throwing adapter must not end it.
    fn presenter_move(&self, manager: &DeviceManager, dx: f64, dy: f64) {
        let controls = manager.platform().controls.clone();
        if crate::core::platform::guarded(|| controls.presenter_move(dx, dy)).is_none() {
            log::warn!("The platform's presenter adapter failed");
        }
    }

    fn presenter_stop(&self, manager: &DeviceManager) {
        let controls = manager.platform().controls.clone();
        if crate::core::platform::guarded(|| controls.presenter_stop()).is_none() {
            log::warn!("The platform's presenter adapter failed");
        }
    }

    fn set_clipboard(&self, manager: &DeviceManager, text: &str) {
        manager.features.clipboard.apply_remote(text);
        let (device, text) = (manager.platform().device.clone(), text.to_string());
        tokio::task::spawn_blocking(move || platform::guarded(|| device.set_clipboard(text)));
    }

    #[cfg(desktop)]
    fn run_command(&self, manager: &DeviceManager, key: &str) {
        if let Ok(commands) = manager.stores.run_commands.lock() {
            commands.trigger(key);
        }
    }

    #[cfg(desktop)]
    fn gamepad(&self, manager: &DeviceManager, command: gamepad::Command) {
        manager.send_pad_command(command);
    }

    async fn media_sessions(&self, manager: &DeviceManager) -> Vec<Session> {
        let device = manager.platform().device.clone();
        platform::blocking(move || device.media_sessions()).await.unwrap_or_default()
    }

    async fn media_control(&self, manager: &DeviceManager, player: String, action: String) {
        let device = manager.platform().device.clone();
        platform::blocking(move || device.media_control(player, action)).await;
    }

    async fn volume_sinks(&self, manager: &DeviceManager) -> Vec<Sink> {
        let device = manager.platform().device.clone();
        platform::blocking(move || device.volume_sinks()).await.unwrap_or_default()
    }

    async fn set_volume(&self, manager: &DeviceManager, sink: String, percent: u32) {
        let device = manager.platform().device.clone();
        platform::blocking(move || device.set_volume(sink, percent)).await;
    }

    async fn set_muted(&self, manager: &DeviceManager, sink: String, muted: bool) {
        let device = manager.platform().device.clone();
        platform::blocking(move || device.set_muted(sink, muted)).await;
    }

    async fn lock_screen(&self, manager: &DeviceManager) -> bool {
        let device = manager.platform().device.clone();
        platform::blocking(move || device.lock()).await.unwrap_or(false)
    }

    fn ring(&self, manager: &DeviceManager, on: bool) {
        let device = manager.platform().device.clone();
        tokio::task::spawn_blocking(move || platform::guarded(|| device.ring(on)));
    }

    fn toast(&self, title: &str, body: &str) {
        crate::core::events::notify(title, body);
    }

    async fn locate(&self, manager: &DeviceManager, max_age: Duration, timeout: Duration, precise: bool) -> Result<Value, Unavailable> {
        let device = manager.platform().device.clone();
        let (age, wait) = (max_age.as_millis() as u64, timeout.as_millis() as u64);
        match platform::blocking(move || device.locate(age, wait, precise)).await {
            Some(Located::Fix { json }) => serde_json::from_str(&json).map_err(|_| Unavailable::NoFix),
            Some(Located::Unavailable { status }) => Err(match status.as_str() {
                "noPermission" => Unavailable::NoPermission,
                "off" => Unavailable::Off,
                _ => Unavailable::NoFix,
            }),
            None => Err(Unavailable::NoFix),
        }
    }

    async fn share_screen(&self, manager: &Arc<DeviceManager>, device_id: &str, body: &Value) {
        manager.share_screen_on_request(device_id, body).await;
    }
}
