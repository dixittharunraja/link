// The host's shell: other apps, notifications, power.

/// What the core asks of the host's shell: other apps, notifications, power.
#[uniffi::export(with_foreign)]
pub trait Shell: Send + Sync {
    /// Opens a file or link with the app the system chooses; false when none can.
    fn open_with(&self, target: String, mime: Option<String>) -> bool;
    /// A notification (shown even with no window open); tapping it opens `open_path` if given.
    fn notify(&self, title: String, body: String, open_path: Option<String>);
    /// Keep the CPU running (true) while the file server works, or let it sleep (false).
    fn hold_awake(&self, held: bool);
}

pub struct NoShell;

impl Shell for NoShell {
    fn open_with(&self, _target: String, _mime: Option<String>) -> bool {
        false
    }
    fn notify(&self, _title: String, _body: String, _open_path: Option<String>) {}
    fn hold_awake(&self, _held: bool) {}
}
