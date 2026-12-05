use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use crate::core::plugins::location::{self, Unavailable};
use crate::core::plugins::media::{self, Session};
use crate::core::plugins::volume::{self, Sink};
use crate::core::plugins::{clipboard, gamepad, input, power, ring};
use crate::core::transport::DeviceManager;

// Everything a paired device's packet or input line can make happen on this PC goes through this trait:
// injected input, the presenter dot, game controllers, the clipboard, run commands, media and volume,
// locking, ringing, toasts, location and screen sharing. The live app uses SystemEffects; the dispatch tests
// (core/tests/dispatch.rs) put a recorder in its place and check that nothing reaches it while a
// permission is off.

#[async_trait::async_trait]
pub(crate) trait Effects: Send + Sync {
    /// One line of the input protocol (core/plugins/input.rs).
    fn input(&self, line: &str);
    fn presenter_move(&self, app: Option<&AppHandle>, dx: f64, dy: f64);
    fn presenter_stop(&self, app: Option<&AppHandle>);
    fn set_clipboard(&self, text: &str);
    fn run_command(&self, manager: &DeviceManager, key: &str);
    /// A command for the virtual game controllers (core/joystick.rs).
    fn gamepad(&self, manager: &DeviceManager, command: gamepad::Command);
    async fn media_sessions(&self) -> Vec<Session>;
    async fn media_control(&self, player: String, action: String);
    async fn volume_sinks(&self) -> Vec<Sink>;
    async fn set_volume(&self, sink: String, percent: u32);
    async fn set_muted(&self, sink: String, muted: bool);
    fn lock_screen(&self) -> bool;
    fn ring(&self, on: bool);
    fn toast(&self, app: Option<&AppHandle>, title: &str, body: &str);
    async fn locate(&self, max_age: Duration, timeout: Duration, precise: bool) -> Result<Value, Unavailable>;
    /// Starts streaming this screen to a device that asked for it (the request body says which screen).
    async fn share_screen(&self, manager: &Arc<DeviceManager>, device_id: &str, body: &Value);
}

fn presenter() -> &'static crate::core::presenter::Presenter {
    static PRESENTER: std::sync::OnceLock<crate::core::presenter::Presenter> = std::sync::OnceLock::new();
    PRESENTER.get_or_init(Default::default)
}

/// The real thing.
pub(crate) struct SystemEffects;

#[async_trait::async_trait]
impl Effects for SystemEffects {
    fn input(&self, line: &str) {
        input::run_line(line);
    }

    fn presenter_move(&self, app: Option<&AppHandle>, dx: f64, dy: f64) {
        if let Some(app) = app {
            presenter().move_dot(app, dx, dy);
        }
    }

    fn presenter_stop(&self, app: Option<&AppHandle>) {
        if let Some(app) = app {
            presenter().stop(app);
        }
    }

    fn set_clipboard(&self, text: &str) {
        clipboard::apply_remote(text);
    }

    fn run_command(&self, manager: &DeviceManager, key: &str) {
        if let Ok(commands) = manager.stores.run_commands.lock() {
            commands.trigger(key);
        }
    }

    fn gamepad(&self, manager: &DeviceManager, command: gamepad::Command) {
        manager.send_pad_command(command);
    }

    async fn media_sessions(&self) -> Vec<Session> {
        media::sessions().await
    }

    async fn media_control(&self, player: String, action: String) {
        media::control(player, action).await;
    }

    async fn volume_sinks(&self) -> Vec<Sink> {
        volume::list().await
    }

    async fn set_volume(&self, sink: String, percent: u32) {
        volume::set_volume(sink, percent).await;
    }

    async fn set_muted(&self, sink: String, muted: bool) {
        volume::set_muted(sink, muted).await;
    }

    fn lock_screen(&self) -> bool {
        power::lock_workstation()
    }

    fn ring(&self, on: bool) {
        if on { ring::start() } else { ring::stop() }
    }

    fn toast(&self, app: Option<&AppHandle>, title: &str, body: &str) {
        if let Some(app) = app {
            let _ = app.notification().builder().title(title).body(body).show();
        }
    }

    async fn locate(&self, max_age: Duration, timeout: Duration, precise: bool) -> Result<Value, Unavailable> {
        tokio::task::spawn_blocking(move || location::locate(max_age, timeout, precise)).await.unwrap_or(Err(Unavailable::NoFix))
    }

    async fn share_screen(&self, manager: &Arc<DeviceManager>, device_id: &str, body: &Value) {
        manager.share_screen_on_request(device_id, body).await;
    }
}
