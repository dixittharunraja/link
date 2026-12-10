// The device's own features a paired device reads and drives (clipboard, battery, media, location, and on a
// phone the torch, Do Not Disturb, notifications, calls and apps).

/// A battery's state.
#[derive(Clone, Copy, PartialEq, Eq, Debug, uniffi::Record)]
pub struct Battery {
    pub is_charging: bool,
    pub charge: u32,
}

/// A volume the device lets a peer change: a playback device on a PC, an audio stream on a phone.
#[derive(Clone, PartialEq, Eq, Debug, uniffi::Record)]
pub struct Sink {
    pub id: String,
    pub name: String,
    pub volume: u32,
    pub muted: bool,
}

/// A player and what it is playing.
#[derive(Clone, PartialEq, Debug, Default, uniffi::Record)]
pub struct Session {
    pub player: String,
    pub player_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub is_playing: bool,
    pub can_play: bool,
    pub can_pause: bool,
    pub can_go_next: bool,
    pub can_go_previous: bool,
    pub can_seek: bool,
    pub length_ms: i64,
    pub pos_ms: i64,
}

/// Do Not Disturb, and whether the user let this app change it.
#[derive(Clone, Copy, PartialEq, Eq, Debug, uniffi::Record)]
pub struct DndState {
    pub enabled: bool,
    pub granted: bool,
}

/// Where the device is, or why it cannot say.
#[derive(Clone, PartialEq, Debug, uniffi::Enum)]
pub enum Located {
    /// The fix as the packet carries it (JSON).
    Fix { json: String },
    /// noPermission, off or unavailable.
    Unavailable { status: String },
}

/// An app a peer may open on this device.
#[derive(Clone, PartialEq, Debug, uniffi::Record)]
pub struct PhoneApp {
    pub package: String,
    pub label: String,
    pub icon_png: Option<Vec<u8>>,
}

/// A notification posted on this device, as the OS gave it; the core decides what of it a peer sees.
#[derive(Clone, PartialEq, Debug, uniffi::Record)]
pub struct PhoneNotification {
    pub id: String,
    pub package: String,
    pub app_name: String,
    pub clearable: bool,
    pub time_ms: i64,
    pub title: Option<String>,
    pub text: Option<String>,
    /// The expanded text, when the app gave one.
    pub big_text: Option<String>,
    pub ticker: Option<String>,
    /// The app's own lock-screen version, when it gave one.
    pub public_title: Option<String>,
    pub public_text: Option<String>,
    /// The app's visibility (Notification.visibility) and the user's override for it.
    pub app_visibility: i32,
    pub user_override: i32,
    /// Set when the notification takes a typed reply.
    pub reply_id: Option<String>,
    pub icon_png: Option<Vec<u8>>,
}

/// The phone's call state, as the OS reports it (ringing again once the number is known).
#[derive(Clone, Copy, PartialEq, Eq, Debug, uniffi::Enum)]
pub enum CallEvent {
    Ringing,
    Talking,
    Ended,
}

pub(crate) enum DeviceNews {
    Clipboard(String),
    Locked(bool),
    Battery,
    Volume,
    Media,
    Torch(bool),
    Dnd,
    Notification(Box<PhoneNotification>),
    NotificationRemoved(String),
    Call { event: CallEvent, number: Option<String>, contact: Option<String>, photo_png: Option<Vec<u8>> },
}

/// Where the platform reports what changed on the device, while the core watches (`Device::watch`). Each call
/// only queues: the core reads and sends on its own task.
#[derive(uniffi::Object)]
pub struct DeviceWatch {
    news: tokio::sync::mpsc::UnboundedSender<DeviceNews>,
}

impl DeviceWatch {
    pub(crate) fn new(news: tokio::sync::mpsc::UnboundedSender<DeviceNews>) -> Self {
        Self { news }
    }

    fn send(&self, news: DeviceNews) {
        let _ = self.news.send(news);
    }
}

#[uniffi::export]
impl DeviceWatch {
    /// Text was copied (the core ignores text it wrote itself).
    pub fn clipboard(&self, text: String) {
        self.send(DeviceNews::Clipboard(text));
    }
    pub fn locked(&self, locked: bool) {
        self.send(DeviceNews::Locked(locked));
    }
    /// The battery changed; the core reads it.
    pub fn battery(&self) {
        self.send(DeviceNews::Battery);
    }
    /// A volume changed; the core reads them all.
    pub fn volume(&self) {
        self.send(DeviceNews::Volume);
    }
    /// A player changed; the core reads them all.
    pub fn media(&self) {
        self.send(DeviceNews::Media);
    }
    pub fn torch(&self, on: bool) {
        self.send(DeviceNews::Torch(on));
    }
    /// Do Not Disturb changed; the core reads it.
    pub fn dnd(&self) {
        self.send(DeviceNews::Dnd);
    }
    pub fn notification(&self, notification: PhoneNotification) {
        self.send(DeviceNews::Notification(Box::new(notification)));
    }
    pub fn notification_removed(&self, id: String) {
        self.send(DeviceNews::NotificationRemoved(id));
    }
    /// The call state changed, or the ringing call's number became known. `contact` and `photo_png` are the
    /// address book's for `number`.
    pub fn call(&self, event: CallEvent, number: Option<String>, contact: Option<String>, photo_png: Option<Vec<u8>>) {
        self.send(DeviceNews::Call { event, number, contact, photo_png });
    }
}

/// The device's own features a paired device reads and drives: clipboard, battery, lock, volume, media,
/// ringing, location, and on a phone the torch, Do Not Disturb, notifications, calls and apps. Calls may be
/// slow; the core makes them off its runtime.
#[uniffi::export(with_foreign)]
pub trait Device: Send + Sync {
    /// Start (true) or stop reporting changes to `news`. The core asks only while a paired device is connected.
    fn watch(&self, on: bool, news: std::sync::Arc<DeviceWatch>);
    /// Permission keys this platform carries out beyond the core's own (permissions::CORE_KEYS).
    fn features(&self) -> Vec<String>;
    fn clipboard(&self) -> Option<String>;
    fn set_clipboard(&self, text: String);
    fn battery(&self) -> Option<Battery>;
    fn locked(&self) -> Option<bool>;
    /// Locks the screen; false when it could not.
    fn lock(&self) -> bool;
    fn volume_sinks(&self) -> Vec<Sink>;
    fn set_volume(&self, sink: String, percent: u32);
    fn set_muted(&self, sink: String, muted: bool);
    fn media_sessions(&self) -> Vec<Session>;
    fn media_control(&self, player: String, action: String);
    /// Rings loudly so the device can be found (true), or stops (false).
    fn ring(&self, on: bool);
    /// A fix no older than `max_age_ms`, else a fresh one within `timeout_ms`.
    fn locate(&self, max_age_ms: u64, timeout_ms: u64, precise: bool) -> Located;
    fn torch(&self) -> Option<bool>;
    fn set_torch(&self, on: bool) -> bool;
    fn dnd(&self) -> Option<DndState>;
    fn set_dnd(&self, on: bool) -> bool;
    /// Sends a typed reply to the notification that offered `reply_id`.
    fn reply_notification(&self, reply_id: String, message: String) -> bool;
    /// mute, reject or accept the ringing call.
    fn call_action(&self, action: String) -> bool;
    fn apps(&self) -> Vec<PhoneApp>;
    fn launch_app(&self, package: String) -> bool;
}

/// The Device answers for a phone's own features (torch, Do Not Disturb, notifications, calls, apps), for a
/// device that has none of them.
macro_rules! no_phone_features {
    () => {
        fn torch(&self) -> Option<bool> {
            None
        }
        fn set_torch(&self, _on: bool) -> bool {
            false
        }
        fn dnd(&self) -> Option<$crate::core::platform::DndState> {
            None
        }
        fn set_dnd(&self, _on: bool) -> bool {
            false
        }
        fn reply_notification(&self, _reply_id: String, _message: String) -> bool {
            false
        }
        fn call_action(&self, _action: String) -> bool {
            false
        }
        fn apps(&self) -> Vec<$crate::core::platform::PhoneApp> {
            Vec::new()
        }
        fn launch_app(&self, _package: String) -> bool {
            false
        }
    };
}
#[cfg(windows)]
pub(crate) use no_phone_features;

/// A platform without device features: nothing to read, every action refused.
pub struct NoDevice;

impl Device for NoDevice {
    fn watch(&self, _on: bool, _news: std::sync::Arc<DeviceWatch>) {}
    fn features(&self) -> Vec<String> {
        Vec::new()
    }
    fn clipboard(&self) -> Option<String> {
        None
    }
    fn set_clipboard(&self, _text: String) {}
    fn battery(&self) -> Option<Battery> {
        None
    }
    fn locked(&self) -> Option<bool> {
        None
    }
    fn lock(&self) -> bool {
        false
    }
    fn volume_sinks(&self) -> Vec<Sink> {
        Vec::new()
    }
    fn set_volume(&self, _sink: String, _percent: u32) {}
    fn set_muted(&self, _sink: String, _muted: bool) {}
    fn media_sessions(&self) -> Vec<Session> {
        Vec::new()
    }
    fn media_control(&self, _player: String, _action: String) {}
    fn ring(&self, _on: bool) {}
    fn locate(&self, _max_age_ms: u64, _timeout_ms: u64, _precise: bool) -> Located {
        Located::Unavailable { status: "unavailable".into() }
    }
    no_phone_features!();
}
