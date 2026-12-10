// What the core tells its host: events for the UI, plus the few things only a host can do (a system
// notification, bringing its window forward, its install and cache folders). The core runs under any host
// (the desktop app, the Android service), so it never names one: the host attaches a sink, and with none
// attached (the phone at boot, the app closed) everything here is a silent no-op.
//
// The core also hears its own events through `subscribe`, whether or not a host is attached.

use std::sync::{Arc, LazyLock, RwLock};

use serde_json::Value;
use tokio::sync::broadcast;

pub trait EventSink: Send + Sync {
    /// An event for the UI.
    fn emit(&self, event: &str, payload: Value);
    /// A system notification.
    fn notify(&self, _title: &str, _body: &str) {}
    /// Brings the host's main window to the front, where it has one.
    fn show_main_window(&self) {}
    /// The folder the host's bundled resources (the `vendor/` components) are installed in.
    #[cfg(desktop)]
    fn resource_dir(&self) -> Option<std::path::PathBuf> {
        None
    }
}

static SINK: RwLock<Option<Arc<dyn EventSink>>> = RwLock::new(None);

// A slow listener loses old events rather than holding up the core.
static LOCAL: LazyLock<broadcast::Sender<(String, Value)>> = LazyLock::new(|| broadcast::channel(256).0);

/// Attaches the host's sink, or detaches it with None (as when the Android activity goes).
pub fn set_sink(sink: Option<Arc<dyn EventSink>>) {
    *SINK.write().unwrap_or_else(|p| p.into_inner()) = sink;
}

fn sink() -> Option<Arc<dyn EventSink>> {
    SINK.read().unwrap_or_else(|p| p.into_inner()).clone()
}

pub fn emit(event: &str, payload: Value) {
    let _ = LOCAL.send((event.to_string(), payload.clone()));
    if let Some(sink) = sink() {
        sink.emit(event, payload);
    }
}

/// The core's own copy of every event.
pub fn subscribe() -> broadcast::Receiver<(String, Value)> {
    LOCAL.subscribe()
}

pub fn notify(title: &str, body: &str) {
    if let Some(sink) = sink() {
        sink.notify(title, body);
    }
}

pub fn show_main_window() {
    if let Some(sink) = sink() {
        sink.show_main_window();
    }
}

#[cfg(desktop)]
pub fn resource_dir() -> Option<std::path::PathBuf> {
    sink().and_then(|s| s.resource_dir())
}

