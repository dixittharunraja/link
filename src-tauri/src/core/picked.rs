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
#[cfg(desktop)]
const MAX_PICKS: usize = 64;

/// Paths the user chose in a native dialog (files or folders). Owned by DeviceManager (files.picks).
#[derive(Default)]
pub struct Picks(Mutex<Vec<PathBuf>>);

impl Picks {
    /// Records paths the user chose in a native dialog (files or folders).
    #[cfg(desktop)]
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
    pub fn check_destination(&self, path: &str, default_dir: &Path) -> Result<PathBuf, LinkError> {
        let candidate = PathBuf::from(path);
        if !candidate.is_absolute() || has_parent_step(&candidate) {
            return Err("That save location is not allowed".into());
        }
        let candidate = normalize(&candidate);
        let allowed = candidate.starts_with(normalize(default_dir))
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
pub fn check_source(path: &Path, own_dirs: &[PathBuf]) -> Result<(), LinkError> {
    let text = path.to_string_lossy();
    if crate::core::platform::is_document(&text) {
        return check_document(&text);
    }
    let resolved = dunce::canonicalize(path).unwrap_or_else(|_| normalize(path));
    let own = own_dirs.iter().map(|d| dunce::canonicalize(d).unwrap_or_else(|_| normalize(d)));
    if has_parent_step(&resolved) || own.into_iter().any(|d| resolved.starts_with(&d)) {
        return Err("Link's own settings and keys cannot be sent".into());
    }
    if crate::core::fs_server::is_secret_store(&resolved, own_dirs) {
        return Err("Saved passwords and keys cannot be sent".into());
    }
    Ok(())
}

// This app's own provider documents (its file provider shares the private folders) are never sent.
const APP_IDS: &[&str] = &["in.rodix.link", "in.rodix.link.debug"];

/// A provider document may be sent unless it is this app's own: the authority, without a "user@" part,
/// is neither an app id nor one of its sub-authorities.
fn check_document(uri: &str) -> Result<(), LinkError> {
    let rest = uri.strip_prefix("content://").unwrap_or_default();
    // Decoded as the platform decodes it before resolving the provider ("%2E" is ".").
    let authority = urlencoding::decode(rest.split('/').next().unwrap_or_default()).map(|a| a.into_owned()).unwrap_or_default();
    let authority = authority.rsplit('@').next().unwrap_or_default().to_ascii_lowercase();
    let own = APP_IDS.iter().any(|id| authority == *id || authority.starts_with(&format!("{id}.")));
    if authority.is_empty() || own { Err("Link's own files cannot be sent".into()) } else { Ok(()) }
}
