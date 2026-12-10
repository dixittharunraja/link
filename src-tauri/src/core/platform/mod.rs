// What the core needs from the operating system, as small traits the host supplies. Feature code calls these and
// never names an OS; each platform's implementations live beside this file (windows/), or in the host's own
// language (the Android Keystore adapter is Kotlin, reached through UniFFI).

#[cfg(windows)]
pub mod windows;
#[cfg(any(test, not(windows)))]
pub mod fallback;
mod keys;
pub use keys::*;
mod network;
pub use network::*;
mod storage;
pub use storage::*;
mod shell;
pub use shell::*;
mod controls;
pub use controls::*;
mod audio;
pub use audio::*;
mod video;
pub use video::*;
mod device;
pub use device::*;
mod drivers;
pub use drivers::*;

/// The OS steps shared code takes, answered by this OS: one folder per OS under platform/, the fallback for the rest.
#[cfg(windows)]
pub use windows::os;
#[cfg(not(windows))]
pub use fallback as os;

/// Whether a text field has keyboard focus on this computer, while watched (os::watch_text_focus): each change
/// arrives on `changes`. Watching stops when this is dropped.
pub struct TextFocus {
    pub changes: tokio::sync::mpsc::UnboundedReceiver<bool>,
    pub(crate) _stop: std::sync::mpsc::Sender<()>,
}

/// Runs an adapter call that must not take the core down if the host's code throws (UniFFI turns a foreign
/// exception in a call with no error type into a panic); None when it did.
pub fn guarded<T>(call: impl FnOnce() -> T) -> Option<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)).ok()
}

/// The host's storage, shell and controls, and the folders the core may use, as the core was started with them.
pub struct Platform {
    pub storage: std::sync::Arc<dyn Storage>,
    pub shell: std::sync::Arc<dyn Shell>,
    pub controls: std::sync::Arc<dyn Controls>,
    pub audio: std::sync::Arc<dyn Audio>,
    pub video: std::sync::Arc<dyn Video>,
    pub device: std::sync::Arc<dyn Device>,
    /// Where received files go when the user did not choose a folder.
    pub save_dir: std::path::PathBuf,
    /// Thumbnails and documents opened for a moment.
    pub cache_dir: std::path::PathBuf,
    /// The optional screens this platform has, as the UI names them (LinkFeature): the capability report.
    pub ui_features: Vec<String>,
    pub drivers: Drivers,
}

impl Default for Platform {
    fn default() -> Self {
        Self {
            storage: std::sync::Arc::new(NoStorage),
            shell: std::sync::Arc::new(NoShell),
            controls: std::sync::Arc::new(NoControls),
            audio: std::sync::Arc::new(NoAudio),
            video: std::sync::Arc::new(NoVideo),
            device: std::sync::Arc::new(NoDevice),
            save_dir: crate::core::picked::default_download_dir(),
            cache_dir: std::env::temp_dir().join("link-cache"),
            ui_features: Vec::new(),
            drivers: Drivers::default(),
        }
    }
}

/// Runs a host call off the runtime, so a slow one (a media database, a card) never holds a worker; None when
/// it failed (an adapter that threw).
pub async fn blocking<T: Send + 'static>(call: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let run = move || std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)).ok();
    tokio::task::spawn_blocking(run).await.ok().flatten()
}

/// What every save keeps free on the device, so a large transfer never fills it.
pub const STORAGE_RESERVE: u64 = 512 * 1024 * 1024;

/// Whether `size` more bytes fit in `dir` and still leave STORAGE_RESERVE free; true when the platform cannot tell.
pub async fn has_room(platform: &Platform, dir: &std::path::Path, size: u64) -> bool {
    let storage = platform.storage.clone();
    let dir = dir.display().to_string();
    let free = blocking(move || storage.allocatable_bytes(dir)).await.flatten();
    free.is_none_or(|free| free >= size.saturating_add(STORAGE_RESERVE))
}

/// A provider document is a `content://` URI; anything else is a path.
pub fn is_document(source: &str) -> bool {
    source.starts_with("content://")
}

/// Opens a file to read: a path, or a provider document through the storage.
pub async fn open_source(platform: &Platform, source: &str) -> Result<tokio::fs::File, crate::error::LinkError> {
    if !is_document(source) {
        return tokio::fs::File::open(source).await.map_err(|e| crate::error::LinkError::from(format!("Could not open {}: {}", source, e)));
    }
    let storage = platform.storage.clone();
    let uri = source.to_string();
    // Owned inside the blocking call: a caller that gives up meanwhile drops the file, not a bare descriptor.
    let file = blocking(move || storage.open_document(uri, false).map(take_fd)).await.flatten();
    file.ok_or_else(|| crate::error::LinkError::from("That file could not be opened"))?.map(tokio::fs::File::from_std)
}

/// How many bytes an opened source holds: its length, or `known` (the size listed when it was shared) for a
/// provider document served through a pipe, whose length reads as 0.
pub async fn source_len(file: &tokio::fs::File, known: u64) -> u64 {
    file.metadata().await.ok().filter(|m| m.is_file()).map_or(known, |m| m.len())
}

/// Takes ownership of a descriptor the host opened (and detached) for the core.
#[cfg(unix)]
pub(crate) fn take_fd(fd: i32) -> Result<std::fs::File, crate::error::LinkError> {
    use std::os::fd::FromRawFd;
    if fd < 0 {
        return Err("That file could not be opened".into());
    }
    // SAFETY: the host detached this descriptor for the core; nothing else owns or closes it.
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

#[cfg(not(unix))]
pub(crate) fn take_fd(_fd: i32) -> Result<std::fs::File, crate::error::LinkError> {
    Err(crate::error::LinkError::unsupported("Provider documents"))
}
