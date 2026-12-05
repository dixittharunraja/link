use crate::error::LinkError;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, OwnedSemaphorePermit, Semaphore};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

use crate::core::transport::DeviceManager;

// Serves this PC's files to paired devices that hold the "fileaccess" permission. The wire protocol
// is the phone's own file server's (LinkFsServer.java), so a phone reads a PC and another phone the
// same way (LinkFsClient.java):
//
//   One TLS WebSocket per connection; requests carry an `id` that their reply echoes.
//   text request    { id, action, path?, offset?, length?, limit?, newPath?, isDirectory?, max?, quality? }
//   binary request  u32 big-endian header length, JSON header { id, action: "write", path, offset }, raw bytes
//   text reply      { id, success, error? , ...result fields }   listRoots -> roots, readdir -> files + hasMore,
//                                                                 stat -> name / isDirectory / size / mtime
//   binary reply    u32 big-endian header length, JSON header { id, success: true }, raw bytes (read, thumbnail)
//
// The phone listens on a fixed port. This PC binds its listener on first use and hands the port out
// through the one remaining control packet, link.fs.request { action: "open" } -> { port }, which also
// registers the asking device's pinned certificate: a connection is served only when its client
// certificate is that pin and the device is still connected, and every request is checked against the
// device's fileaccess permission.

const MAX_READ: usize = 8 * 1024 * 1024;

// Drive letters that are other devices' mounted storage. Serving them back would show a phone its
// own files as a folder of this PC (and let it copy them into themselves), so they are neither
// listed nor reachable. Global on purpose: drive letters are machine-wide, and a mount releases its
// letter from Drop, where no DeviceManager is at hand.
static MOUNTED_DRIVES: std::sync::Mutex<Vec<char>> = std::sync::Mutex::new(Vec::new());

fn drive_char(letter: &str) -> Option<char> {
    let mut chars = letter.trim().chars();
    let first = chars.next().filter(char::is_ascii_alphabetic)?;
    matches!(chars.next(), None | Some(':')).then(|| first.to_ascii_uppercase())
}

pub fn hide_drive(letter: &str) {
    if let (Some(c), Ok(mut drives)) = (drive_char(letter), MOUNTED_DRIVES.lock())
        && !drives.contains(&c) {
            drives.push(c);
        }
}

pub fn show_drive(letter: &str) {
    if let (Some(c), Ok(mut drives)) = (drive_char(letter), MOUNTED_DRIVES.lock()) {
        drives.retain(|d| *d != c);
    }
}

fn is_mounted_drive(letter: char) -> bool {
    MOUNTED_DRIVES.lock().is_ok_and(|drives| drives.contains(&letter.to_ascii_uppercase()))
}

fn is_on_mounted_drive(path: &str) -> bool {
    let mut chars = path.trim().chars();
    matches!((chars.next(), chars.next()), (Some(c), Some(':')) if is_mounted_drive(c))
}

// Collapses "." and ".." lexically, the way Windows itself does before it touches the disk, so a path
// like C:\Users\x\..\..\Windows is judged by where it really lands.
fn normalize(path: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for component in Path::new(path).components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn env_dir(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_string()).to_lowercase().replace('/', "\\").trim_end_matches('\\').to_string()
}

/// The lower-case components of a path, drive included ("c:", "users", "x", ...).
fn parts(path: &Path) -> Vec<String> {
    let text = path.to_string_lossy().to_lowercase().replace('/', "\\");
    text.split('\\').filter(|p| !p.is_empty()).map(str::to_string).collect()
}

/// Whether `path` is `root` or inside it, judged component by component (so C:\Windows does not
/// cover C:\WindowsApps).
fn within(path: &[String], root: &str) -> bool {
    let root: Vec<&str> = root.split('\\').filter(|p| !p.is_empty()).collect();
    !root.is_empty() && path.len() >= root.len() && path.iter().zip(&root).all(|(a, b)| a == b)
}

/// Whether the components contain `run` as consecutive components anywhere.
fn has_run(path: &[String], run: &[&str]) -> bool {
    path.windows(run.len()).any(|w| w.iter().zip(run).all(|(a, b)| a == b))
}

/// Where in the path a user profile's AppData starts, if it is inside one.
fn appdata_at(path: &[String]) -> Option<usize> {
    path.iter().position(|p| p == "appdata")
}

/// This app's own folders: the trust store, permissions and the device's private key live in the
/// first; the web view's storage in the others. A paired device must never read or change them.
fn own_dirs() -> Vec<String> {
    let mut dirs = vec![crate::core::identity::get_config_dir()];
    for base in [dirs::data_dir(), dirs::data_local_dir()].into_iter().flatten() {
        dirs.push(base.join("in.rodix.link"));
    }
    dirs.into_iter().map(|d| parts(&d).join("\\")).collect()
}

/// Credential stores, this app's own data and operating-system folders: no remote device may read or
/// write them. `path` is already resolved (see check_path).
fn is_sensitive(path: &Path) -> bool {
    let p = parts(path);
    if p.is_empty() {
        return false;
    }
    let roots = [
        env_dir("SystemRoot", "C:\\Windows"),
        env_dir("ProgramFiles", "C:\\Program Files"),
        env_dir("ProgramFiles(x86)", "C:\\Program Files (x86)"),
        env_dir("CommonProgramFiles", "C:\\Program Files\\Common Files"),
    ];
    if roots.iter().any(|r| within(&p, r)) {
        return true;
    }
    is_secret_store(path)
}

/// This app's own data and the places that hold credentials and keys (the part of is_sensitive that is
/// about secrets rather than system folders). Also used for files the local UI asks to send
/// (core/picked.rs). `path` must already be resolved.
pub(crate) fn is_secret_store(path: &Path) -> bool {
    let p = parts(path);
    if p.is_empty() {
        return false;
    }
    if own_dirs().iter().any(|d| within(&p, d)) {
        return true;
    }
    if p.len() >= 2 && ["$recycle.bin", "system volume information", "recovery"].contains(&p[1].as_str()) {
        return true;
    }
    if p.iter().any(|c| [".ssh", ".aws", ".kube", ".gnupg"].contains(&c.as_str())) {
        return true;
    }
    // Machine-wide keys and certificates.
    if has_run(&p, &["programdata", "microsoft", "crypto"]) {
        return true;
    }
    if let Some(i) = appdata_at(&p) {
        let inside = &p[i + 1..];
        // Saved credentials, the DPAPI master keys that unlock them, the credential vault, user keys and
        // certificates.
        for store in ["credentials", "protect", "vault", "crypto", "systemcertificates"] {
            if has_run(inside, &["microsoft", store]) {
                return true;
            }
        }
        // Browser profiles (saved passwords, cookies): browsers built on the open-source Chromium engine
        // keep them in a "User Data" folder under Local, those built on Gecko in a "Profiles" folder
        // under Roaming. Matched by those folder names, whichever browser it is.
        if inside.first().is_some_and(|s| s == "local") && inside.iter().any(|c| c == "user data") {
            return true;
        }
        if inside.first().is_some_and(|s| s == "roaming") && inside.iter().any(|c| c == "profiles") {
            return true;
        }
    }
    false
}

/// Folders that may be browsed but never modified: drive roots, the system trees, profile roots, and
/// anything that makes Windows run a program by itself (the Startup folders, the start menu and the
/// shell's own folders, per-user programs and the folder on PATH for app aliases, every folder on
/// PATH, shell profiles and version-control hooks). File access still lets a device change the user's
/// documents, which other programs may open and act on: it is close to running code as the user.
/// `path` is already resolved (see check_path).
fn is_protected(path: &Path) -> bool {
    let p = parts(path);
    if p.len() <= 1 {
        return true;
    }
    let roots = [
        env_dir("SystemRoot", "C:\\Windows"),
        env_dir("ProgramFiles", "C:\\Program Files"),
        env_dir("ProgramFiles(x86)", "C:\\Program Files (x86)"),
        // Holds the all-users Startup folder and machine-wide program data.
        env_dir("ProgramData", "C:\\ProgramData"),
    ];
    if roots.iter().any(|r| within(&p, r)) {
        return true;
    }
    // C:\Users and C:\Users\<name> themselves; folders inside a profile are not.
    if p[1] == "users" && p.len() <= 3 {
        return true;
    }
    // The start menu (and so the Startup folder) wherever it is, per user or for everyone.
    if has_run(&p, &["microsoft", "windows", "start menu"]) {
        return true;
    }
    if let Some(i) = appdata_at(&p) {
        let inside = &p[i + 1..];
        // Roaming\Microsoft\Windows: the start menu, Send To, the shell's other folders.
        if has_run(inside, &["roaming", "microsoft", "windows"])
            || has_run(inside, &["local", "microsoft", "windowsapps"])
            || has_run(inside, &["local", "programs"])
        {
            return true;
        }
    }
    // Shell profiles run at every shell start.
    if p.iter().any(|c| c == "windowspowershell") || has_run(&p, &["documents", "powershell"]) {
        return true;
    }
    // Version-control hooks and settings run commands on the next commit or checkout: anything in a
    // ".git" folder, and the per-user settings files.
    if p.iter().any(|c| c == ".git") || has_run(&p, &[".config", "git"]) {
        return true;
    }
    if p.last().is_some_and(|name| AUTORUN_FILES.contains(&name.as_str())) {
        return true;
    }
    // A program dropped into a folder on PATH runs in place of the one a command meant.
    on_path(&p)
}

/// Files that a shell or tool reads, and may run commands from, at every start.
const AUTORUN_FILES: &[&str] = &[".gitconfig", ".bashrc", ".bash_profile", ".profile", ".zshrc", ".inputrc"];

/// Whether `p` is a folder on PATH or directly inside one. PATH is searched one level deep, so only the
/// folder's own files matter; its subfolders stay writable (a PATH entry may be a drive root).
fn on_path(p: &[String]) -> bool {
    let Some(path) = std::env::var_os("PATH") else { return false };
    std::env::split_paths(&path).any(|dir| {
        let dir = parts(&dir);
        !dir.is_empty() && (p == dir.as_slice() || (p.len() == dir.len() + 1 && p.starts_with(&dir)))
    })
}

// DOS device names reach a device, not a file, whatever folder or extension they carry.
fn is_device_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or("").trim_end_matches([' ', '.']).to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul" | "conin$" | "conout$" | "clock$")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit())
}

/// Refuses path forms that bypass ordinary path handling: \\?\ and \\.\ prefixes, UNC shares, device
/// names, alternate data streams ("file.txt:stream"), and anything not rooted at a drive.
#[cfg(windows)]
fn check_syntax(raw: &str) -> Result<(), LinkError> {
    let bad = |why: &str| Err(format!("Access Denied: {why}.").into());
    if raw.contains('\0') {
        return bad("invalid path");
    }
    let unified = raw.replace('/', "\\");
    if unified.starts_with("\\\\") {
        return bad("network, device and raw paths are not served");
    }
    let bytes = unified.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return bad("the path must start with a drive, like C:\\");
    }
    if unified[2..].contains(':') {
        return bad("alternate data streams are not served");
    }
    if unified.split('\\').skip(1).any(is_device_name) {
        return bad("device names are not served");
    }
    Ok(())
}

#[cfg(not(windows))]
fn check_syntax(raw: &str) -> Result<(), LinkError> {
    if raw.contains('\0') || !raw.starts_with('/') {
        return Err("Access Denied: invalid path.".into());
    }
    Ok(())
}

/// Drops the \\?\ prefix canonicalize puts on a local drive path; a path that cannot do without it
/// (a network share reached through a link) is refused.
fn local_form(real: PathBuf) -> Result<PathBuf, LinkError> {
    let simple = dunce::simplified(&real).to_path_buf();
    if simple.to_string_lossy().starts_with("\\\\") {
        return Err("Access Denied: the path leads to a network or device location.".into());
    }
    Ok(simple)
}

/// Checks a path a peer sent and returns the one to operate on. The parent folders are resolved on
/// disk (junctions, symbolic links and 8.3 short names included), so a link cannot carry a request
/// into a folder that is refused by name; when the path itself exists it is resolved too, and both
/// forms must pass. The last component is kept as given, so deleting or renaming a link acts on the
/// link, not on what it points to. `write` adds the write protections.
pub(crate) fn check_path(raw: &str, write: bool) -> Result<PathBuf, LinkError> {
    check_syntax(raw)?;
    let lexical = normalize(raw);
    let (parent_real, leaf) = match (lexical.parent(), lexical.file_name()) {
        (Some(parent), Some(leaf)) => {
            // Folders that do not exist yet (a create of a\b\c) are judged under the nearest one that does.
            let mut existing = parent.to_path_buf();
            let mut missing = Vec::new();
            let real = loop {
                match std::fs::canonicalize(&existing) {
                    Ok(real) => break real,
                    Err(e) => {
                        let (Some(up), Some(name)) = (existing.parent().map(Path::to_path_buf), existing.file_name().map(|n| n.to_os_string())) else {
                            return Err(e.to_string().into());
                        };
                        missing.push(name);
                        existing = up;
                    }
                }
            };
            let mut real = local_form(real)?;
            for name in missing.into_iter().rev() {
                real.push(name);
            }
            (real, Some(leaf.to_os_string()))
        }
        // A drive root.
        _ => (local_form(std::fs::canonicalize(&lexical).map_err(LinkError::other)?)?, None),
    };
    let path = match &leaf {
        Some(leaf) => parent_real.join(leaf),
        None => parent_real,
    };
    let target = std::fs::canonicalize(&path).ok().map(local_form).transpose()?;
    let forms: Vec<&Path> = std::iter::once(path.as_path()).chain(target.as_deref()).collect();
    if forms.iter().any(|p| is_sensitive(p)) {
        return Err("Access Denied: Path contains system-sensitive or credential data.".into());
    }
    if forms.iter().any(|p| is_on_mounted_drive(&p.to_string_lossy())) {
        return Err("Access Denied: This drive is another device's storage.".into());
    }
    if write && forms.iter().any(|p| is_protected(p)) {
        return Err("Access Denied: This folder is protected from changes by other devices.".into());
    }
    Ok(path)
}

#[cfg(windows)]
fn drives() -> Vec<Value> {
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives};
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    // SAFETY: GetLogicalDrives takes no arguments and touches no memory of ours.
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1 << i) != 0)
        .filter_map(|i| {
            let letter = (b'A' + i) as char;
            if is_mounted_drive(letter) {
                return None;
            }
            let root: Vec<u16> = format!("{}:\\", letter).encode_utf16().chain(std::iter::once(0)).collect();
            // SAFETY: root is a NUL-terminated UTF-16 string that outlives the call.
            let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
            if kind != DRIVE_FIXED && kind != DRIVE_REMOVABLE {
                return None;
            }
            let (mut free, mut total, mut total_free) = (0u64, 0u64, 0u64);
            // SAFETY: root is a NUL-terminated UTF-16 string and the three out pointers are valid, writable u64s for the call.
            unsafe { GetDiskFreeSpaceExW(root.as_ptr(), &mut free, &mut total, &mut total_free) };
            Some(json!({ "name": format!("{}:", letter), "path": format!("{}:\\", letter), "totalSpace": total, "freeSpace": free }))
        })
        .collect()
}

#[cfg(not(windows))]
fn drives() -> Vec<Value> {
    vec![json!({ "name": "/", "path": "/", "totalSpace": 0, "freeSpace": 0 })]
}

fn millis(time: std::io::Result<std::time::SystemTime>) -> u64 {
    time.ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn s<'a>(body: &'a Value, key: &str) -> &'a str {
    body.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

fn number(body: &Value, key: &str) -> u64 {
    body.get(key).and_then(|v| v.as_u64()).unwrap_or(0)
}

/// What an action produced: reply fields for metadata, raw bytes for reads and thumbnails.
enum Reply {
    Json(Value),
    Bytes(Vec<u8>),
}

/// One page of a folder: entries sorted by name, so pages line up across requests, and only the
/// page's entries have their metadata read. `limit` 0 means the rest of the folder.
fn read_dir_page(path: &Path, offset: usize, limit: usize) -> std::io::Result<Value> {
    let mut entries: Vec<std::fs::DirEntry> = std::fs::read_dir(path)?.filter_map(|e| e.ok()).collect();
    entries.sort_by_key(|e| e.file_name());
    let start = offset.min(entries.len());
    let end = if limit == 0 { entries.len() } else { start.saturating_add(limit).min(entries.len()) };
    let files: Vec<Value> = entries[start..end]
        .iter()
        .map(|e| {
            let meta = e.metadata().ok();
            json!({
                "name": e.file_name().to_string_lossy(),
                "isDirectory": meta.as_ref().is_some_and(|m| m.is_dir()),
                "size": meta.as_ref().map(|m| m.len()).unwrap_or(0),
                "mtime": meta.map(|m| millis(m.modified())).unwrap_or(0),
            })
        })
        .collect();
    Ok(json!({ "files": files, "hasMore": end < entries.len() }))
}

/// Runs one file-system action. `data` is a write's bytes. Blocking I/O: call from a blocking thread.
fn run(body: &Value, data: &[u8]) -> Result<Reply, LinkError> {
    let action = s(body, "action");
    if action == "listRoots" {
        return Ok(Reply::Json(json!({ "roots": drives() })));
    }
    let writes = matches!(action, "create" | "delete" | "rename" | "write");
    // Every path is checked and resolved before anything touches it (check_path); the operation then
    // runs on the resolved path, not on the string the peer sent.
    let path = check_path(s(body, "path"), writes)?;
    let io = |e: std::io::Error| e.to_string();
    let done = || Ok(Reply::Json(json!({})));

    match action {
        "readdir" => (read_dir_page(&path, number(body, "offset") as usize, number(body, "limit") as usize).map(Reply::Json).map_err(io)).map_err(crate::error::LinkError::from),
        "stat" => {
            let meta = std::fs::metadata(&path).map_err(io)?;
            Ok(Reply::Json(json!({
                "name": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "isDirectory": meta.is_dir(),
                "size": meta.len(),
                "mtime": millis(meta.modified()),
            })))
        }
        "read" => {
            let length = (number(body, "length") as usize).min(MAX_READ);
            let mut file = std::fs::File::open(&path).map_err(io)?;
            file.seek(SeekFrom::Start(number(body, "offset"))).map_err(io)?;
            let mut buf = vec![0u8; length];
            let mut filled = 0;
            while filled < length {
                match file.read(&mut buf[filled..]).map_err(io)? {
                    0 => break,
                    n => filled += n,
                }
            }
            buf.truncate(filled);
            Ok(Reply::Bytes(buf))
        }
        "thumbnail" => {
            let max = number(body, "max").clamp(64, 4096) as u32;
            let quality = body.get("quality").and_then(|v| v.as_u64()).unwrap_or(70).clamp(30, 95) as u8;
            crate::core::photos::thumbnail_jpeg(&path, max, quality).map(Reply::Bytes)
        }
        "create" => {
            if body.get("isDirectory").and_then(|v| v.as_bool()).unwrap_or(false) {
                std::fs::create_dir_all(&path).map_err(io)?;
            } else {
                std::fs::write(&path, b"").map_err(io)?;
            }
            done()
        }
        "delete" => {
            // On the link itself when the last component is one (remove_dir_all does not follow it).
            if path.is_dir() {
                std::fs::remove_dir_all(&path).map_err(io)?;
            } else if path.exists() || std::fs::symlink_metadata(&path).is_ok() {
                std::fs::remove_file(&path).map_err(io)?;
            }
            done()
        }
        "rename" => {
            let new_path = check_path(s(body, "newPath"), true)?;
            std::fs::rename(&path, &new_path).map_err(io)?;
            done()
        }
        "write" => {
            let mut file = std::fs::OpenOptions::new().write(true).open(&path).map_err(io)?;
            file.seek(SeekFrom::Start(number(body, "offset"))).map_err(io)?;
            file.write_all(data).map_err(io)?;
            done()
        }
        other => Err(format!("Unknown action: {}", other).into()),
    }
}

// ---- link.fs.request: where to connect ----

/// Answers one link.fs.request packet ({ action: "open" } -> { port }). The caller spawns this.
pub async fn handle_request(manager: Arc<DeviceManager>, device_id: String, body: Value) -> Value {
    let request_id = body.get("requestId").cloned().unwrap_or(Value::Null);
    let outcome = if !manager.allowed(&device_id, "fileaccess") {
        Err("Permission denied: File access is disabled.".into())
    } else if s(&body, "action") == "open" {
        server_port(&manager, &device_id).await.map(|port| json!({ "port": port }))
    } else {
        Err(format!("Unknown file-system request: {}", s(&body, "action")).into())
    };
    match outcome {
        Ok(result) => json!({ "requestId": request_id, "success": true, "result": result }),
        Err(error) => json!({ "requestId": request_id, "success": false, "error": error.message }),
    }
}

// ---- The file server ----

const MAX_HEADER: usize = 64 * 1024;
const MAX_CONNECTIONS: usize = 32;
// Requests one connection runs at once; the client keeps a few chunks in flight on its bulk connection.
const MAX_IN_FLIGHT: usize = 8;
// Thumbnails decode whole images; this many at once across all connections bounds the memory.
static THUMBNAILS: Semaphore = Semaphore::const_new(3);
// Bytes of read buffers in flight across every connection: 32 connections with 8 requests of up to
// MAX_READ each would otherwise be 2 GB.
const READ_BUDGET_BYTES: usize = 64 * 1024 * 1024;
static READ_BUDGET: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(READ_BUDGET_BYTES)));
// How long a file request keeps the heartbeat at the busy pace.
const FILE_SESSION: Duration = Duration::from_secs(15);
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// The file server one port serves for every device, and which certificate belongs to which device.
/// Owned by DeviceManager (files.file_server).
#[derive(Default)]
pub struct FileServer {
    port: tokio::sync::Mutex<Option<u16>>,
    // Certificate fingerprint -> device id, filled as devices are told the port.
    peers: std::sync::Mutex<HashMap<String, String>>,
}

/// Port of the file server, started on first use. Registers `device_id` as allowed to connect.
async fn server_port(manager: &Arc<DeviceManager>, device_id: &str) -> Result<u16, LinkError> {
    let (_, pinned) = manager.peer_endpoint(device_id).await.ok_or_else(|| "Device is not connected".to_string())?;
    if let Ok(mut peers) = manager.files.file_server.peers.lock() {
        peers.retain(|_, id| id != device_id);
        peers.insert(pinned, device_id.to_string());
    }
    let mut port = manager.files.file_server.port.lock().await;
    if let Some(port) = *port {
        return Ok(port);
    }
    let listener = TcpListener::bind("0.0.0.0:0").await.map_err(LinkError::other)?;
    let bound = listener.local_addr().map_err(LinkError::other)?.port();
    let manager = manager.clone();
    tokio::spawn(async move {
        let open = Arc::new(AtomicUsize::new(0));
        while let Ok((stream, _)) = listener.accept().await {
            // Unauthenticated sockets are capped so a flood cannot pile up handshakes.
            if open.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
                continue;
            }
            open.fetch_add(1, Ordering::SeqCst);
            let (manager, open) = (manager.clone(), open.clone());
            tokio::spawn(async move {
                serve(manager, stream).await;
                open.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    *port = Some(bound);
    Ok(bound)
}

/// Splits a binary request into its JSON header and payload.
fn split_frame(frame: &[u8]) -> Option<(Value, &[u8])> {
    let len = u32::from_be_bytes(frame.get(..4)?.try_into().ok()?) as usize;
    if len > MAX_HEADER {
        return None;
    }
    let header = serde_json::from_slice(frame.get(4..4 + len)?).ok()?;
    Some((header, &frame[4 + len..]))
}

fn binary_reply(header: &Value, data: &[u8]) -> Message {
    let head = header.to_string().into_bytes();
    let mut frame = Vec::with_capacity(4 + head.len() + data.len());
    frame.extend_from_slice(&(head.len() as u32).to_be_bytes());
    frame.extend_from_slice(&head);
    frame.extend_from_slice(data);
    Message::Binary(frame.into())
}

/// The message answering request `id` with `outcome`.
fn reply_message(id: Value, outcome: Result<Reply, LinkError>) -> Message {
    match outcome {
        Ok(Reply::Bytes(bytes)) => binary_reply(&json!({ "id": id, "success": true }), &bytes),
        Ok(Reply::Json(fields)) => {
            let mut reply = json!({ "id": id, "success": true });
            if let (Some(out), Value::Object(fields)) = (reply.as_object_mut(), fields) {
                out.extend(fields);
            }
            Message::Text(reply.to_string().into())
        }
        Err(error) => Message::Text(json!({ "id": id, "success": false, "error": error.message }).to_string().into()),
    }
}

async fn serve(manager: Arc<DeviceManager>, stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let Ok(Ok(tls)) = tokio::time::timeout(HANDSHAKE_TIMEOUT, manager.tls_acceptor().accept(stream)).await else { return };
    let Some(presented) = tls.get_ref().1.peer_certificates().and_then(|c| c.first()).map(|c| hex::encode(Sha256::digest(c.as_ref()))) else { return };
    let Some(device_id) = manager.files.file_server.peers.lock().ok().and_then(|p| p.get(&presented).cloned()) else { return };
    // Still connected, and still paired with this same certificate.
    if manager.peer_endpoint(&device_id).await.map(|(_, pinned)| pinned) != Some(presented) {
        return;
    }
    let config = WebSocketConfig::default().max_message_size(Some(MAX_HEADER + 2 * MAX_READ)).max_frame_size(Some(MAX_HEADER + 2 * MAX_READ));
    let Ok(Ok(socket)) = tokio::time::timeout(HANDSHAKE_TIMEOUT, tokio_tungstenite::accept_async_with_config(tls, Some(config))).await else { return };

    let (mut sink, mut source) = socket.split();
    let (tx, mut rx) = mpsc::channel::<(Message, Option<OwnedSemaphorePermit>)>(MAX_IN_FLIGHT * 2);
    let writer = tokio::spawn(async move {
        while let Some((message, _budget)) = rx.recv().await {
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });

    let slots = Arc::new(Semaphore::new(MAX_IN_FLIGHT));
    // Only requests count as activity: the client's keep-alive pings would hold an unused connection open forever.
    let mut deadline = tokio::time::Instant::now() + IDLE_TIMEOUT;
    loop {
        let Ok(Some(Ok(message))) = tokio::time::timeout_at(deadline, source.next()).await else { break };
        let (header, data, offset) = match message {
            Message::Text(text) => match serde_json::from_str::<Value>(text.as_str()) {
                Ok(header) => (header, Default::default(), 0usize),
                Err(_) => continue,
            },
            Message::Binary(frame) => match split_frame(&frame) {
                Some((header, data)) => {
                    let offset = frame.len() - data.len();
                    (header, frame, offset)
                }
                None => continue,
            },
            Message::Close(_) => break,
            _ => continue,
        };
        deadline = tokio::time::Instant::now() + IDLE_TIMEOUT;
        let Ok(slot) = slots.clone().acquire_owned().await else { break };
        let (manager, device_id, tx) = (manager.clone(), device_id.clone(), tx.clone());
        tokio::spawn(async move {
            let id = header.get("id").cloned().unwrap_or(Value::Null);
            // A read's buffer counts against READ_BUDGET from before it is filled until its reply is written.
            let mut budget = None;
            let outcome = if !manager.allowed(&device_id, "fileaccess") || manager.is_blocked(&device_id) {
                Err("Permission denied: File access is disabled.".into())
            } else {
                let _decoding = match s(&header, "action") {
                    "thumbnail" => THUMBNAILS.acquire().await.ok(),
                    _ => None,
                };
                if s(&header, "action") == "read" {
                    let bytes = (number(&header, "length") as usize).clamp(1, MAX_READ) as u32;
                    budget = READ_BUDGET.clone().acquire_many_owned(bytes).await.ok();
                }
                // Reading or writing files is a session: the heartbeat keeps the busy pace meanwhile.
                manager.mark_session(&device_id, FILE_SESSION).await;
                tokio::task::spawn_blocking(move || run(&header, &data[offset..])).await.unwrap_or_else(|e| Err(e.to_string().into()))
            };
            let _ = tx.send((reply_message(id, outcome), budget)).await;
            drop(slot);
        });
    }
    drop(tx);
    let _ = writer.await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("link-fs-server-{}-{}", name, std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn frames_split_into_header_and_data() {
        let Message::Binary(frame) = binary_reply(&json!({ "action": "write", "path": "x" }), &[1, 2, 3]) else { panic!("binary") };
        let (header, data) = split_frame(&frame).unwrap();
        assert_eq!((header["action"].as_str(), data), (Some("write"), &[1u8, 2, 3][..]));
        assert!(split_frame(&[0, 0]).is_none());
        assert!(split_frame(&[0, 0, 0, 9, b'{']).is_none());
    }

    #[test]
    fn reads_and_writes_raw_bytes() {
        let dir = temp_dir("rw");
        let file = dir.join("data.bin");
        let path = file.to_string_lossy().to_string();
        std::fs::write(&file, b"").unwrap();
        run(&json!({ "action": "write", "path": path, "offset": 0 }), &[9u8, 8, 7, 6]).unwrap();
        match run(&json!({ "action": "read", "path": path, "offset": 1, "length": 10 }), &[]).unwrap() {
            Reply::Bytes(bytes) => assert_eq!(bytes, vec![8, 7, 6]),
            Reply::Json(_) => panic!("read must return bytes"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pages_a_folder_in_name_order() {
        let dir = temp_dir("page");
        for name in ["c.txt", "a.txt", "b.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let path = dir.to_string_lossy().to_string();
        let first = read_dir_page(Path::new(&path), 0, 2).unwrap();
        let names = |page: &Value| page["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!((names(&first), first["hasMore"].as_bool()), (vec!["a.txt".to_string(), "b.txt".to_string()], Some(true)));
        let rest = read_dir_page(Path::new(&path), 2, 2).unwrap();
        assert_eq!((names(&rest), rest["hasMore"].as_bool()), (vec!["c.txt".to_string()], Some(false)));
        assert_eq!(read_dir_page(Path::new(&path), 0, 0).unwrap()["files"].as_array().unwrap().len(), 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn replies_carry_the_id_and_fields() {
        let Message::Text(text) = reply_message(json!("r1"), Ok(Reply::Json(json!({ "roots": [] })))) else { panic!("text") };
        let reply: Value = serde_json::from_str(text.as_str()).unwrap();
        assert_eq!((reply["id"].as_str(), reply["success"].as_bool(), reply["roots"].is_array()), (Some("r1"), Some(true), true));
        let Message::Text(text) = reply_message(json!("r2"), Err("nope".into())) else { panic!("text") };
        assert!(text.as_str().contains("\"success\":false"));
    }
}
