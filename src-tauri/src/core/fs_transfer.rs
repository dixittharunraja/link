use crate::error::LinkError;
use std::collections::HashMap;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::stream::{self, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

use crate::core::platform::{self, Platform, Shell};
use crate::core::transport::DeviceManager;

// Download, upload and open-from-peer for the file explorer, built on the FsClient request
// channel. Large files move in 4 MB chunks with several requests in flight, so a high-latency
// link isn't paced by one round trip per chunk, and a folder moves several files at once, so a
// tree of small files isn't paced by one round trip per file either.

const CHUNK: u64 = 4 * 1024 * 1024;
const CONCURRENCY: usize = 4;
// Files of one folder transfer in flight at once. Each still bounds its own chunks to CONCURRENCY.
const FILE_CONCURRENCY: usize = 4;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Transfers {
    cancels: std::sync::Mutex<HashMap<String, Arc<AtomicBool>>>,
}

struct Progress {
    id: String,
    direction: &'static str,
    device_id: String,
    path: String,
    total: u64,
    transferred: u64,
    last_emit: Instant,
    cancelled: Arc<AtomicBool>,
}

impl Progress {
    fn check(&self) -> Result<(), LinkError> {
        if self.cancelled.load(Ordering::SeqCst) {
            Err("Transfer cancelled".into())
        } else {
            Ok(())
        }
    }

    fn advance(&mut self, bytes: u64, force: bool) {
        self.transferred += bytes;
        if !force && self.last_emit.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        self.last_emit = Instant::now();
        crate::core::events::emit(
            "fs-transfer-progress",
            json!({
                "transferId": self.id, "direction": self.direction, "deviceId": self.device_id,
                "path": self.path, "transferred": self.transferred, "total": self.total,
            }),
        );
    }
}

#[derive(Clone, Copy)]
enum Direction {
    Download,
    Upload,
}

/// One file of a folder transfer. Boxed: the files run as a stream of futures, and naming the
/// type keeps the Send check on the Tauri command from tripping over the closures' lifetimes.
type Job<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), LinkError>> + Send + 'a>>;

/// Progress shared by the files of a folder that are in flight together.
type SharedProgress = Mutex<Progress>;

fn check(progress: &SharedProgress) -> Result<(), LinkError> {
    progress.lock().unwrap_or_else(|e| e.into_inner()).check()
}

fn advance(progress: &SharedProgress, bytes: u64) {
    progress.lock().unwrap_or_else(|e| e.into_inner()).advance(bytes, false);
}

fn join_remote(parent: &str, name: &str) -> String {
    if parent.ends_with('/') || parent.ends_with('\\') {
        format!("{}{}", parent, name)
    } else {
        format!("{}/{}", parent, name)
    }
}

/// The entries of a whole-folder readdir reply (no `limit`, so it is one page).
fn entries(mut listing: Value) -> Vec<Value> {
    match listing.get_mut("files").map(Value::take) {
        Some(Value::Array(files)) => files,
        _ => Vec::new(),
    }
}

/// One item of a folder transfer, listed once up front: the walk gives both the total for the
/// progress bar and the work list, so no folder is listed twice.
struct Item {
    remote: String,
    local: PathBuf,
    is_dir: bool,
    size: u64,
}

/// Every file and folder under a local folder, parents before their children.
fn walk_local(dir: &Path, remote: &str, out: &mut Vec<Item>) -> Result<(), LinkError> {
    for entry in std::fs::read_dir(dir).map_err(LinkError::other)?.flatten() {
        let path = entry.path();
        let child_remote = join_remote(remote, &entry.file_name().to_string_lossy());
        if path.is_dir() {
            out.push(Item { remote: child_remote.clone(), local: path.clone(), is_dir: true, size: 0 });
            walk_local(&path, &child_remote, out)?;
        } else {
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            out.push(Item { remote: child_remote, local: path, is_dir: false, size });
        }
    }
    Ok(())
}

/// Where a peer's file named `name` goes inside `dir`: only a plain single name, never a folder step, a
/// root or "..", so a hostile listing cannot write outside the folder the user chose.
pub fn local_child(dir: &Path, name: &str) -> Option<PathBuf> {
    let plain = !name.contains(['/', '\\', ':']) && matches!(Path::new(name).components().collect::<Vec<_>>().as_slice(), [std::path::Component::Normal(_)]);
    plain.then(|| dir.join(name))
}

/// A new file in `dir` for a download named `name` (its last part only): " (1)" and on when one is there.
#[cfg(any(mobile, test))]
pub fn save_path(dir: &Path, name: &str) -> PathBuf {
    let name = safe_file_name(name.replace('\\', "/").rsplit('/').next().unwrap_or_default());
    crate::core::portal::unique_path(dir.join(name))
}

/// What is about to be sent: its name on the other device, its size, whether it is a folder.
pub struct SourceInfo {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
}

/// Names and sizes a source: a path from the disk, a provider document from its provider. A document whose
/// provider gives no size is measured through its descriptor.
pub async fn source_info(platform: &Platform, source: &str) -> Result<SourceInfo, LinkError> {
    if !platform::is_document(source) {
        let meta = tokio::fs::metadata(source).await.map_err(LinkError::other)?;
        let name = Path::new(source).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        return Ok(SourceInfo { name, size: if meta.is_dir() { 0 } else { meta.len() }, is_dir: meta.is_dir() });
    }
    let storage = platform.storage.clone();
    let uri = source.to_string();
    let doc = platform::blocking(move || storage.describe(uri)).await.flatten().ok_or("That file could not be read")?;
    let size = match doc.size {
        Some(size) => size,
        None => platform::open_source(platform, source).await?.metadata().await.map_err(LinkError::other)?.len(),
    };
    Ok(SourceInfo { name: safe_file_name(&doc.name), size, is_dir: false })
}

/// Tells the platform's media index about each file saved under `path` (a file or a folder), so a gallery
/// shows them without a rescan.
pub async fn announce_saved(platform: &Platform, path: &Path) {
    fn files(path: &Path, out: &mut Vec<String>) {
        match std::fs::read_dir(path) {
            Ok(entries) => entries.flatten().for_each(|e| files(&e.path(), out)),
            Err(_) if path.is_file() => out.push(path.display().to_string()),
            Err(_) => {}
        }
    }
    let storage = platform.storage.clone();
    let root = path.to_path_buf();
    platform::blocking(move || {
        let mut saved = Vec::new();
        files(&root, &mut saved);
        saved.into_iter().for_each(|p| storage.media_saved(p));
    })
    .await;
}

impl DeviceManager {
    /// Reads `length` bytes at `offset` from a file on the peer.
    pub async fn fs_read(&self, device_id: &str, path: &str, offset: u64, length: u64) -> Result<Vec<u8>, LinkError> {
        let reply = self.fs_request_data(device_id, true, "read", json!({ "path": path, "offset": offset, "length": length })).await?;
        (reply.data.ok_or_else(|| "The device sent no data for a read".to_string())).map_err(crate::error::LinkError::from)
    }

    pub async fn fs_stat(&self, device_id: &str, path: &str) -> Result<(bool, u64), LinkError> {
        let stat = self.fs_request(device_id, "stat", json!({ "path": path })).await?;
        Ok((stat["isDirectory"].as_bool().unwrap_or(false), stat["size"].as_u64().unwrap_or(0)))
    }

    fn begin_transfer(&self, id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.files.transfers.cancels.lock() {
            map.insert(id.to_string(), flag.clone());
        }
        flag
    }

    fn end_transfer(&self, id: &str) {
        if let Ok(mut map) = self.files.transfers.cancels.lock() {
            map.remove(id);
        }
    }

    pub fn cancel_transfer(&self, id: &str) -> bool {
        match self.files.transfers.cancels.lock().ok().and_then(|mut m| m.remove(id)) {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    async fn new_progress(&self, direction: &'static str, device_id: &str, path: &str, total: u64) -> SharedProgress {
        let id = format!("transfer-{}-{}", chrono::Utc::now().timestamp_millis(), &uuid::Uuid::new_v4().simple().to_string()[..7]);
        let cancelled = self.begin_transfer(&id);
        Mutex::new(Progress {
            id,
            direction,
            device_id: device_id.to_string(),
            path: path.to_string(),
            total,
            transferred: 0,
            last_emit: Instant::now() - PROGRESS_INTERVAL,
            cancelled,
        })
    }

    /// Ends a transfer: forgets its cancel flag and, on success, sends the final progress event.
    fn finish(&self, progress: SharedProgress, result: Result<(), LinkError>) -> Result<bool, LinkError> {
        let mut progress = progress.into_inner().unwrap_or_else(|e| e.into_inner());
        self.end_transfer(&progress.id);
        result?;
        progress.advance(0, true);
        Ok(true)
    }

    /// Every file and folder under a remote folder, parents before their children.
    async fn walk_remote(&self, device_id: &str, remote: &str, local: &Path, out: &mut Vec<Item>) -> Result<(), LinkError> {
        for child in entries(self.fs_request(device_id, "readdir", json!({ "path": remote })).await?) {
            let name = child["name"].as_str().unwrap_or("").to_string();
            let Some(child_local) = local_child(local, &name) else { continue };
            let child_remote = join_remote(remote, &name);
            if child["isDirectory"].as_bool().unwrap_or(false) {
                out.push(Item { remote: child_remote.clone(), local: child_local.clone(), is_dir: true, size: 0 });
                Box::pin(self.walk_remote(device_id, &child_remote, &child_local, out)).await?;
            } else {
                out.push(Item { remote: child_remote, local: child_local, is_dir: false, size: child["size"].as_u64().unwrap_or(0) });
            }
        }
        Ok(())
    }

    /// Moves every file (not folder) of a folder transfer, FILE_CONCURRENCY at a time, stopping at the first
    /// failure or a cancel.
    async fn each_file(&self, device_id: &str, items: &[Item], progress: &SharedProgress, direction: Direction) -> Result<(), LinkError> {
        let jobs: Vec<Job<'_>> = items
            .iter()
            .filter(|i| !i.is_dir)
            .map(|item| -> Job<'_> {
                Box::pin(async move {
                    check(progress)?;
                    match direction {
                        Direction::Download => self.download_file(device_id, &item.remote, &item.local, item.size, progress).await,
                        Direction::Upload => self.upload_file(device_id, &item.local, &item.remote, item.size, progress).await,
                    }
                })
            })
            .collect();
        let mut files = stream::iter(jobs).buffer_unordered(FILE_CONCURRENCY);
        while let Some(outcome) = files.next().await {
            outcome?;
        }
        Ok(())
    }

    async fn download_file(&self, device_id: &str, remote: &str, local: &Path, size: u64, progress: &SharedProgress) -> Result<(), LinkError> {
        // tokio::fs runs the writes on the blocking pool, off the runtime's worker threads.
        let mut file = tokio::fs::File::create(local).await.map_err(LinkError::other)?;
        let offsets: Vec<u64> = (0..size).step_by(CHUNK as usize).collect();
        let mut chunks = stream::iter(offsets.into_iter().map(|offset| {
            let length = CHUNK.min(size - offset);
            async move { (offset, self.fs_read(device_id, remote, offset, length).await) }
        }))
        .buffered(CONCURRENCY);
        while let Some((offset, chunk)) = chunks.next().await {
            check(progress)?;
            let bytes = chunk?;
            file.seek(SeekFrom::Start(offset)).await.map_err(LinkError::other)?;
            file.write_all(&bytes).await.map_err(LinkError::other)?;
            advance(progress, bytes.len() as u64);
        }
        file.flush().await.map_err(LinkError::other)
    }

    /// Downloads a file or a whole folder tree. For a folder, `local` is the directory to create.
    pub async fn fs_download(&self, device_id: &str, remote: &str, local: &str) -> Result<bool, LinkError> {
        let (is_dir, size) = self.fs_stat(device_id, remote).await?;
        if !is_dir {
            let progress = self.new_progress("download", device_id, remote, size).await;
            let result = self.download_file(device_id, remote, Path::new(local), size, &progress).await;
            let done = self.finish(progress, result)?;
            announce_saved(&self.platform(), Path::new(local)).await;
            return Ok(done);
        }

        let mut items = Vec::new();
        self.walk_remote(device_id, remote, Path::new(local), &mut items).await?;
        let total = items.iter().map(|i| i.size).sum();
        let progress = self.new_progress("download", device_id, remote, total).await;
        let result = async {
            tokio::fs::create_dir_all(local).await.map_err(LinkError::other)?;
            for dir in items.iter().filter(|i| i.is_dir) {
                tokio::fs::create_dir_all(&dir.local).await.map_err(LinkError::other)?;
            }
            self.each_file(device_id, &items, &progress, Direction::Download).await
        }
        .await;
        let done = self.finish(progress, result)?;
        announce_saved(&self.platform(), Path::new(local)).await;
        Ok(done)
    }

    async fn upload_file(&self, device_id: &str, local: &Path, remote: &str, size: u64, progress: &SharedProgress) -> Result<(), LinkError> {
        self.fs_request(device_id, "create", json!({ "path": remote, "isDirectory": false })).await?;
        let file = platform::open_source(&self.platform(), &local.to_string_lossy()).await?;
        // A bounded producer: the next chunk is read from disk only when a write slot frees up, so
        // at most CONCURRENCY + 1 chunks are in memory however large the file.
        let reads = stream::unfold((file, 0u64), move |(mut file, offset)| async move {
            if offset >= size {
                return None;
            }
            let length = CHUNK.min(size - offset) as usize;
            let mut buf = vec![0u8; length];
            let read = file.read_exact(&mut buf).await.map(|_| buf).map_err(LinkError::other);
            Some(((offset, read), (file, offset + length as u64)))
        });
        let mut writes = std::pin::pin!(reads
            .map(|(offset, read)| async move {
                let buf = read?;
                self.fs_write(device_id, remote, offset, &buf).await.map(|_| buf.len() as u64)
            })
            .buffered(CONCURRENCY));
        while let Some(outcome) = writes.next().await {
            check(progress)?;
            advance(progress, outcome?);
        }
        Ok(())
    }

    pub async fn fs_upload(&self, device_id: &str, local: &str, remote_parent: &str) -> Result<bool, LinkError> {
        let info = source_info(&self.platform(), local).await?;
        let root = PathBuf::from(local);
        let root_remote = join_remote(remote_parent, &info.name);
        let mut items = vec![Item { remote: root_remote.clone(), local: root.clone(), is_dir: info.is_dir, size: info.size }];
        if info.is_dir {
            items = tokio::task::spawn_blocking(move || -> Result<Vec<Item>, LinkError> {
                walk_local(&root, &root_remote, &mut items)?;
                Ok(items)
            })
            .await
            .map_err(LinkError::other)??;
        }

        let total = items.iter().map(|i| i.size).sum();
        let progress = self.new_progress("upload", device_id, local, total).await;
        let result = async {
            // Folders first, in walk order (parents before children), then the files several at a time.
            for dir in items.iter().filter(|i| i.is_dir) {
                check(&progress)?;
                self.fs_request(device_id, "create", json!({ "path": dir.remote, "isDirectory": true })).await?;
            }
            self.each_file(device_id, &items, &progress, Direction::Upload).await
        }
        .await;
        self.finish(progress, result)
    }

    /// Fetches a document to a read-only copy in the cache and opens it with the system's default app.
    /// Read-only because the copy has no path back to the other device: an edit saved into it would
    /// otherwise be lost silently when the cache is cleared.
    pub async fn fs_open_document(&self, device_id: &str, remote: &str) -> Result<bool, LinkError> {
        let (is_dir, size) = self.fs_stat(device_id, remote).await?;
        if is_dir {
            return Err("Cannot open a directory".into());
        }
        let name = safe_file_name(remote.replace('\\', "/").rsplit('/').next().unwrap_or(""));
        let platform = self.platform();
        let dir = platform.cache_dir.join("documents").join(format!("link-doc-{}-{}", chrono::Utc::now().timestamp_millis(), &uuid::Uuid::new_v4().simple().to_string()[..6]));
        std::fs::create_dir_all(&dir).map_err(LinkError::other)?;
        let local = dir.join(name);

        let progress = self.new_progress("download", device_id, remote, size).await;
        let result = self.download_file(device_id, remote, &local, size, &progress).await;
        self.finish(progress, result)?;

        if let Ok(meta) = std::fs::metadata(&local) {
            let mut permissions = meta.permissions();
            permissions.set_readonly(true);
            let _ = std::fs::set_permissions(&local, permissions);
        }
        open_received_file(&*platform.shell, &local)?;
        Ok(true)
    }
}

/// A file name from a peer, made safe to create in a folder of ours: no folder parts, no stream or
/// device names, never "." or "..".
fn safe_file_name(name: &str) -> String {
    let name = name.trim().trim_end_matches(['.', ' ']);
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4);
    if name.is_empty() || device || name.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c)) {
        "document".to_string()
    } else {
        name.to_string()
    }
}

// Extensions Windows runs rather than opens: programs, scripts, installers, shortcuts and the like.
const RUNNABLE_EXTENSIONS: &[&str] = &[
    "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "psd1", "ps1xml", "vbs", "vbe", "vb", "js", "jse", "wsf", "wsh", "ws",
    "wsc", "msi", "msp", "mst", "msc", "lnk", "url", "scf", "hta", "cpl", "reg", "inf", "jar", "appref-ms", "application",
    "gadget", "settingcontent-ms", "dll", "ocx", "sys", "drv", "chm", "hlp", "xll", "appx", "msix", "appxbundle", "msixbundle",
    "library-ms", "search-ms", "diagcab", "theme", "themepack", "website",
];

/// Whether Windows would run this file instead of opening it in a viewer. Trailing dots and spaces
/// are ignored, as Windows ignores them.
pub fn is_runnable_file(path: &std::path::Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let name = name.trim_end_matches(['.', ' ']);
    name.rsplit_once('.').is_some_and(|(_, ext)| RUNNABLE_EXTENSIONS.contains(&ext))
}

/// Opens a file that came from another device with its default app. A program or script is never
/// launched this way (a double-click on a "document" must not run code from a peer); its folder is
/// shown instead, so the user can decide.
pub fn open_received_file(shell: &dyn Shell, path: &Path) -> Result<(), LinkError> {
    let target = if is_runnable_file(path) { path.parent().ok_or("No folder to show")? } else { path };
    open_with(shell, &target.display().to_string())
}

/// Hands an allow-listed URL (see open_external) to the system's default browser.
pub fn open_url(shell: &dyn Shell, url: &str) -> Result<(), LinkError> {
    open_with(shell, url)
}

/// Asks the platform's shell to open `target` with its handler. No command interpreter is involved, so
/// nothing in the target (an "&" in a file name, say) is ever read as a command.
fn open_with(shell: &dyn Shell, target: &str) -> Result<(), LinkError> {
    if shell.open_with(target.to_string(), None) { Ok(()) } else { Err("No app could open this. VLC opens most media files.".into()) }
}

/// Checks a URL the UI wants opened in the browser and returns the exact form to open. Only the local
/// stream address and a few fixed sites pass (AGENTS.md); the URL is parsed, so a look-alike such as
/// "http://127.0.0.1:@elsewhere/" or a different port, scheme or host is refused, not matched by prefix.
pub fn check_external_url(target: &str) -> Result<String, LinkError> {
    let refuse = || Err("Refusing to open this URL".into());
    if target.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return refuse();
    }
    let Ok(url) = url::Url::parse(target) else { return refuse() };
    if !url.username().is_empty() || url.password().is_some() {
        return refuse();
    }
    let host = url.host();
    let ok = match url.scheme() {
        // The local file stream (fs_stream.rs) on whatever port it got.
        "http" => host == Some(url::Host::Ipv4(std::net::Ipv4Addr::LOCALHOST)) && url.port().is_some(),
        "https" if url.port().is_none() => match host {
            Some(url::Host::Domain("vb-audio.com")) => true,
            // This project, and the game controller driver Link installs (JoystickTab links to its releases).
            Some(url::Host::Domain("github.com")) => {
                let path = url.path();
                path == "/dixittharunraja/link"
                    || path.starts_with("/dixittharunraja/link/")
                    || (path == "/ViGEm/ViGEmBus/releases" && url.query().is_none() && url.fragment().is_none())
            }
            Some(url::Host::Domain("www.videolan.org")) => url.path().starts_with("/vlc/"),
            Some(url::Host::Domain("www.openstreetmap.org")) => is_map_link(&url),
            _ => false,
        },
        _ => false,
    };
    if ok { Ok(url.as_str().to_string()) } else { refuse() }
}

/// "Open in Maps": https://www.openstreetmap.org/?mlat=LAT&mlon=LON[&zoom=Z][#map=Z/LAT/LON], numbers only.
fn is_map_link(url: &url::Url) -> bool {
    let number = |v: &str, limit: f64| v.parse::<f64>().is_ok_and(|n| n.is_finite() && n.abs() <= limit) && v.len() <= 20;
    let zoom = |v: &str| v.parse::<u8>().is_ok_and(|z| z <= 19);
    if url.path() != "/" {
        return false;
    }
    let mut seen = Vec::new();
    for (key, value) in url.query_pairs() {
        let valid = match key.as_ref() {
            "mlat" | "lat" => number(&value, 90.0),
            "mlon" | "lon" => number(&value, 180.0),
            "zoom" => zoom(&value),
            _ => false,
        };
        if !valid || seen.contains(&key) {
            return false;
        }
        seen.push(key);
    }
    match url.fragment() {
        None => true,
        Some(fragment) => {
            let Some(rest) = fragment.strip_prefix("map=") else { return false };
            let parts: Vec<&str> = rest.split('/').collect();
            parts.len() == 3 && zoom(parts[0]) && number(parts[1], 90.0) && number(parts[2], 180.0)
        }
    }
}
