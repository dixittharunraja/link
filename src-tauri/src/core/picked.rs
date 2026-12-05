// Paths the web view hands back to the core. The UI is not trusted with the file system: if its page
// were ever compromised (a script injected into it), the commands that save or send files would
// otherwise write anywhere (a startup folder: code runs at the next logon) or send anything (this
// device's private key) to a peer it chose.
//
// - A destination (where received files are saved) must be one the user picked in a native dialog in
//   this run, or a place inside a folder they picked, or Link's default download folder. The dialog
//   commands record their result here; the UI cannot add to the list itself.
// - A source (a file to send) may be anything the user dropped or picked, but never inside Link's own
//   configuration folder (the TLS key, the trusted devices, the run commands) nor a credential store (the
//   same list the file server refuses to remote devices: saved credentials, DPAPI keys, browser profiles,
//   .ssh and similar; fs_server::is_secret_store). Links are resolved before the check.

use crate::error::LinkError;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

// The newest picks are kept; older ones fall out. A flow uses its pick right away.
const MAX_PICKS: usize = 64;

/// Paths the user chose in a native dialog (files or folders). Owned by DeviceManager (files.picks).
#[derive(Default)]
pub struct Picks(Mutex<Vec<PathBuf>>);

impl Picks {
    /// Records paths the user chose in a native dialog (files or folders).
    pub fn remember<'a>(&self, paths: impl IntoIterator<Item = &'a Path>) {
        let Ok(mut picks) = self.0.lock() else { return };
        for path in paths {
            let path = normalize(path);
            picks.retain(|p| *p != path);
            picks.push(path);
        }
        let excess = picks.len().saturating_sub(MAX_PICKS);
        picks.drain(..excess);
    }

    /// Whether `path` may be written: a pick, a path inside a picked folder, or inside the default folder.
    pub fn check_destination(&self, path: &str) -> Result<PathBuf, LinkError> {
        let candidate = PathBuf::from(path);
        if !candidate.is_absolute() || has_parent_step(&candidate) {
            return Err("That save location is not allowed".into());
        }
        let candidate = normalize(&candidate);
        let allowed = candidate.starts_with(normalize(&default_download_dir()))
            || self.0.lock().is_ok_and(|picks| picks.iter().any(|p| candidate.starts_with(p)));
        if allowed { Ok(candidate) } else { Err("Choose where to save in the dialog first".into()) }
    }
}

/// Link's default download folder, used when the user did not choose one.
pub fn default_download_dir() -> PathBuf {
    dirs::download_dir().unwrap_or_else(std::env::temp_dir).join("Link")
}

fn normalize(path: &Path) -> PathBuf {
    // Separators and "." are folded; ".." is refused separately, never resolved.
    path.components().filter(|c| !matches!(c, Component::CurDir)).collect()
}

fn has_parent_step(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

/// Whether `path` may be sent to another device: anything but Link's own configuration folder and the
/// credential stores.
pub fn check_source(path: &Path, config_dir: &Path) -> Result<(), LinkError> {
    let resolved = dunce::canonicalize(path).unwrap_or_else(|_| normalize(path));
    let config = dunce::canonicalize(config_dir).unwrap_or_else(|_| normalize(config_dir));
    if has_parent_step(&resolved) || resolved.starts_with(&config) {
        return Err("Link's own settings and keys cannot be sent".into());
    }
    if crate::core::fs_server::is_secret_store(&resolved) {
        return Err("Saved passwords and keys cannot be sent".into());
    }
    Ok(())
}
