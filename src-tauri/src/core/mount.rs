use crate::error::LinkError;
use std::collections::HashMap;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use crate::core::transport::DeviceManager;

// Mounts a paired phone's storage as a drive letter. The platform's driver (platform::DriveMount, WinFsp on
// Windows) shows the drive to the file manager and turns every file operation into an HTTP call against the
// loopback API served here, which forwards it to the phone over the file-system channel (core/fs_client.rs).
// The API is token-protected and bound to 127.0.0.1 only.

const DRIVE_LETTERS: &str = "ZYXWVUTSRQPONMLKJIHGFED";

pub struct MountService {
    pub drive_letter: String,
    /// The platform's mounted drive; dropping it unmounts.
    driver: Option<Box<dyn std::any::Any + Send>>,
    api: tokio::task::AbortHandle,
}

impl Drop for MountService {
    fn drop(&mut self) {
        self.driver.take();
        self.api.abort();
        crate::core::fs_server::show_drive(&self.drive_letter);
    }
}

// ---- loopback HTTP API used by the driver ----

// Largest request body accepted. The driver uploads writes in 4 MB chunks (WriteChunkSize in
// native/link-fs-driver/LinkFileSystem.cs), and one oversized write call can push a chunk past
// that, so this leaves room above it.
const MAX_BODY: usize = 16 * 1024 * 1024;
// The loopback port is reachable by every process of every user on this PC, so everything before the token
// check is bounded: one request line or header, the number of headers, how long a request may take to
// arrive, how many connections may be open, and how much one read may ask for.
const MAX_HEAD_LINE: u64 = 16 * 1024;
const MAX_HEADERS: usize = 64;
const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);
const MAX_CONNECTIONS: usize = 32;
const MAX_READ: u64 = 16 * 1024 * 1024;

pub(crate) struct Request {
    method: String,
    path: String,
    query: HashMap<String, String>,
    body: Vec<u8>,
}

pub(crate) enum Incoming {
    Request(Request),
    Forbidden,
    TooLarge,
}

fn decode(value: &str) -> String {
    urlencoding::decode(&value.replace('+', " ")).map(|c| c.into_owned()).unwrap_or_default()
}

/// Compares secrets in time that depends only on their length, so a caller cannot find a token
/// byte by byte from response times.
pub(crate) fn same_secret(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && std::hint::black_box(a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y))) == 0
}

/// The drive driver's command line. Other processes can list it, so the loopback token is not on it:
/// the driver reads it from its standard input (token_handoff).
#[cfg(desktop)]
pub(crate) fn driver_args(letter: &str, label: &str, port: u16) -> Vec<String> {
    ["--drive-letter", letter, "--volume-label", label, "--api-port", &port.to_string(), "--api-token-stdin"].map(str::to_string).to_vec()
}

/// What the driver reads from its standard input: the token and a newline.
#[cfg(desktop)]
pub(crate) fn token_handoff(token: &str) -> Vec<u8> {
    format!("{token}\n").into_bytes()
}

/// Reads one request. The token is checked, and the body size bounded, before any body is read.
pub(crate) async fn read_request(reader: &mut BufReader<TcpStream>, expected_token: &str) -> Option<Incoming> {
    let mut line = String::new();
    if read_head_line(reader, &mut line).await? == 0 {
        return None;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();

    let (mut length, mut token) = (0usize, None);
    for headers in 0.. {
        if headers > MAX_HEADERS {
            return None;
        }
        let mut header = String::new();
        if read_head_line(reader, &mut header).await? == 0 {
            return None;
        }
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            match name.trim().to_lowercase().as_str() {
                "content-length" => length = value.trim().parse().unwrap_or(0),
                "x-link-token" => token = Some(value.trim().to_string()),
                _ => {}
            }
        }
    }
    if !token.is_some_and(|t| same_secret(t.as_bytes(), expected_token.as_bytes())) {
        return Some(Incoming::Forbidden);
    }
    if length > MAX_BODY {
        return Some(Incoming::TooLarge);
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).await.ok()?;

    let (path, query_string) = target.split_once('?').unwrap_or((&target, ""));
    let query = query_string
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(k, v)| (k.to_string(), decode(v)))
        .collect();
    Some(Incoming::Request(Request { method, path: path.to_string(), query, body }))
}

/// One line of the request head, at most MAX_HEAD_LINE bytes; None when it is longer (or the read fails).
async fn read_head_line(reader: &mut BufReader<TcpStream>, line: &mut String) -> Option<usize> {
    let n = (&mut *reader).take(MAX_HEAD_LINE).read_line(line).await.ok()?;
    if n as u64 == MAX_HEAD_LINE && !line.ends_with('\n') {
        return None;
    }
    Some(n)
}

async fn respond(stream: &mut BufReader<TcpStream>, status: &str, content_type: &str, body: &[u8]) -> bool {
    let head = format!("HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n", status, content_type, body.len());
    let out = stream.get_mut();
    out.write_all(head.as_bytes()).await.is_ok() && out.write_all(body).await.is_ok()
}

fn not_found(error: &str) -> bool {
    let lower = error.to_lowercase();
    lower.contains("not found") || lower.contains("access denied")
}

/// The entries of a whole-folder readdir reply.
fn listing_entries(mut reply: Value) -> Value {
    reply.get_mut("files").map(Value::take).filter(Value::is_array).unwrap_or_else(|| json!([]))
}

async fn route(manager: &DeviceManager, device_id: &str, roots: &Value, req: &Request) -> Result<(String, String, Vec<u8>), LinkError> {
    let path = req.query.get("path").cloned().unwrap_or_default();
    let number = |key: &str| req.query.get(key).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let json_body = || serde_json::from_slice::<Value>(&req.body).map_err(LinkError::other);
    let ok = |value: Value| Ok(("200 OK".to_string(), "application/json".to_string(), value.to_string().into_bytes()));

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/roots") => ok(roots.clone()),
        ("GET", "/stat") => ok(manager.fs_request(device_id, "stat", json!({ "path": path })).await?),
        ("GET", "/readdir") => ok(listing_entries(manager.fs_request(device_id, "readdir", json!({ "path": path })).await?)),
        ("GET", "/read") => {
            let bytes = manager.fs_read(device_id, &path, number("offset"), number("length").min(MAX_READ)).await?;
            Ok(("200 OK".into(), "application/octet-stream".into(), bytes))
        }
        ("POST", "/write") => {
            manager.fs_write(device_id, &path, number("offset"), &req.body).await?;
            ok(json!({ "ok": true }))
        }
        ("POST", "/create") => {
            let body = json_body()?;
            manager.fs_request(device_id, "create", json!({ "path": body["path"], "isDirectory": body["isDirectory"] })).await?;
            ok(json!({ "ok": true }))
        }
        ("POST", "/delete") => {
            let body = json_body()?;
            manager.fs_request(device_id, "delete", json!({ "path": body["path"] })).await?;
            ok(json!({ "ok": true }))
        }
        ("POST", "/rename") => {
            let body = json_body()?;
            manager.fs_request(device_id, "rename", json!({ "path": body["path"], "newPath": body["newPath"] })).await?;
            ok(json!({ "ok": true }))
        }
        _ => Ok(("404 Not Found".into(), "text/plain".into(), Vec::new())),
    }
}

async fn serve_connection(manager: Arc<DeviceManager>, device_id: String, token: String, roots: Value, stream: TcpStream) {
    let mut reader = BufReader::new(stream);
    while let Ok(Some(incoming)) = tokio::time::timeout(REQUEST_TIMEOUT, read_request(&mut reader, &token)).await {
        // An unread body leaves the stream out of step, so both refusals end the connection.
        let request = match incoming {
            Incoming::Request(request) => request,
            Incoming::Forbidden => {
                respond(&mut reader, "403 Forbidden", "text/plain", b"").await;
                return;
            }
            Incoming::TooLarge => {
                respond(&mut reader, "413 Payload Too Large", "text/plain", b"").await;
                return;
            }
        };
        let sent = match route(&manager, &device_id, &roots, &request).await {
            Ok((status, content_type, body)) => respond(&mut reader, &status, &content_type, &body).await,
            Err(error) if not_found(&error.message) => respond(&mut reader, "404 Not Found", "application/json", br#"{"error":"Not found"}"#).await,
            Err(error) => {
                log::warn!("Mount API {} {} failed: {}", request.method, request.path, error);
                respond(&mut reader, "500 Internal Server Error", "application/json", json!({ "error": error.message }).to_string().as_bytes()).await
            }
        };
        if !sent {
            return;
        }
    }
}

// ---- mounting ----

impl DeviceManager {
    fn drive_in_use(&self, letter: &str, mounts: &HashMap<String, MountService>) -> bool {
        self.platform().drivers.drive.letter_taken(letter) || mounts.values().any(|m| m.drive_letter == letter)
    }

    fn setting_map(&self, key: &str) -> serde_json::Map<String, Value> {
        self.stores.settings.lock().ok().and_then(|s| s.get_value(key)).and_then(|v| v.as_object().cloned()).unwrap_or_default()
    }

    #[cfg(desktop)]
    fn save_setting_map(&self, key: &str, map: serde_json::Map<String, Value>) {
        if let Ok(mut settings) = self.stores.settings.lock() {
            settings.set_value(key, Value::Object(map));
        }
    }

    /// Whether this device's storage should be mounted as a drive whenever it allows file access. On by
    /// default; unmounting it from the app records `false`, which is then kept.
    pub fn mount_enabled(&self, device_id: &str) -> bool {
        self.setting_map("device_mount_enabled").get(device_id).and_then(|v| v.as_bool()).unwrap_or(true)
    }

    #[cfg(desktop)]
    pub fn set_mount_enabled(&self, device_id: &str, enabled: bool) {
        let mut map = self.setting_map("device_mount_enabled");
        map.insert(device_id.to_string(), Value::Bool(enabled));
        self.save_setting_map("device_mount_enabled", map);
    }

    pub async fn mounted_letter(&self, device_id: &str) -> Option<String> {
        self.files.mounts.lock().await.get(device_id).map(|m| m.drive_letter.clone())
    }

    async fn announce_mount(&self, device_id: &str, letter: Option<&str>) {
        crate::core::events::emit("device-mount-changed", json!({ "deviceId": device_id, "driveLetter": letter }));
    }

    /// Mounts a paired phone's storage on a drive letter (its preferred one if free, else the
    /// first unused from Z down). Records the intent so the mount returns after a reconnect.
    pub async fn mount_device(self: &Arc<Self>, device_id: &str) -> Result<String, crate::core::error::LinkError> {
        // Connect-time auto-mount, reconnects and the UI can all ask at once; without this each
        // sees "not mounted yet" and the same phone ends up on two drive letters.
        static MOUNTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _one_at_a_time = MOUNTING.lock().await;
        if let Some(existing) = self.mounted_letter(device_id).await {
            return Ok(existing);
        }
        let drive = self.platform().drivers.drive.clone();
        drive.ready()?;
        let (name, _kind) = {
            let peer = self.connected_peers().await.into_iter().find(|p| p["deviceId"].as_str() == Some(device_id)).ok_or("Device is offline or unreachable")?;
            (peer["deviceName"].as_str().unwrap_or("Device").to_string(), peer["deviceType"].as_str().unwrap_or("phone").to_string())
        };

        let roots = self.fs_request(device_id, "listRoots", json!({})).await?;
        let roots: Vec<Value> = roots
            .get("roots")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|r| json!({ "name": r["name"], "path": r["path"], "totalSpace": r["totalSpace"].as_u64().unwrap_or(0), "freeSpace": r["freeSpace"].as_u64().unwrap_or(0) }))
            .collect();
        let roots = Value::Array(roots);

        let letter = {
            let mounts = self.files.mounts.lock().await;
            let preferred = self.setting_map("device_drive_letters").get(device_id).and_then(|v| v.as_str().map(str::to_string));
            preferred
                .filter(|l| !self.drive_in_use(l, &mounts))
                .or_else(|| DRIVE_LETTERS.chars().map(|c| format!("{}:", c)).find(|l| !self.drive_in_use(l, &mounts)))
                .unwrap_or_else(|| "Z:".to_string())
        };

        let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(LinkError::other)?;
        let port = listener.local_addr().map_err(LinkError::other)?.port();
        let api = {
            let (manager, device_id, token, roots) = (self.clone(), device_id.to_string(), token.clone(), roots.clone());
            let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
            tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    // The driver keeps a few connections open; past this many it is not the driver.
                    let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
                    let (manager, device_id, token, roots) = (manager.clone(), device_id.clone(), token.clone(), roots.clone());
                    tokio::spawn(async move {
                        serve_connection(manager, device_id, token, roots, stream).await;
                        drop(slot);
                    });
                }
            })
            .abort_handle()
        };

        let label = format!("{} (Link)", name);
        let driver = match drive.mount(&letter, &label, port, &token).await {
            Ok(driver) => driver,
            Err(error) => {
                api.abort();
                return Err(error);
            }
        };
        crate::core::fs_server::hide_drive(&letter);
        self.files.mounts.lock().await.insert(device_id.to_string(), MountService { drive_letter: letter.clone(), driver: Some(driver), api });
        self.announce_mount(device_id, Some(&letter)).await;
        Ok(letter)
    }

    pub async fn unmount_device(&self, device_id: &str) {
        let removed = self.files.mounts.lock().await.remove(device_id);
        if removed.is_some() {
            // Dropping the service kills the driver and removes the drive label.
            drop(removed);
            self.announce_mount(device_id, None).await;
        }
        self.drop_fs_clients(device_id).await;
    }

    /// The user's own choice of letter for a device; remounts at once if it is mounted now.
    #[cfg(desktop)]
    pub async fn set_drive_letter(self: &Arc<Self>, device_id: &str, letter: &str) {
        // From the UI, and later passed to reg and net as an argument: only "X:" for a letter Link may use.
        let valid = letter.len() == 2 && letter.ends_with(':') && letter.chars().next().is_some_and(|c| DRIVE_LETTERS.contains(c));
        if !letter.is_empty() && !valid {
            log::warn!("Ignoring an invalid drive letter {:?}", letter);
            return;
        }
        let mut map = self.setting_map("device_drive_letters");
        if letter.is_empty() {
            map.remove(device_id);
        } else {
            map.insert(device_id.to_string(), Value::String(letter.to_string()));
        }
        self.save_setting_map("device_drive_letters", map);
        if self.mounted_letter(device_id).await.is_some() {
            self.unmount_device(device_id).await;
            if let Err(error) = self.mount_device(device_id).await {
                log::warn!("Remount after drive letter change failed: {}", error);
            }
        }
    }

    #[cfg(desktop)]
    pub async fn mount_config(&self, device_id: &str) -> Value {
        let letters: Vec<String> = DRIVE_LETTERS.chars().map(|c| format!("{}:", c)).collect();
        let preferred = self.setting_map("device_drive_letters");
        let mounts = self.files.mounts.lock().await;
        let drive = self.platform().drivers.drive.clone();
        let occupied: Vec<&String> = letters
            .iter()
            .filter(|l| {
                drive.letter_taken(l)
                    || preferred.iter().any(|(id, v)| id != device_id && v.as_str() == Some(l.as_str()))
                    || mounts.iter().any(|(id, m)| id != device_id && &m.drive_letter == *l)
            })
            .collect();
        json!({
            "preferredDriveLetter": preferred.get(device_id).and_then(|v| v.as_str()).unwrap_or(""),
            "occupiedLetters": occupied,
            "letters": letters,
        })
    }

    /// A peer's capabilities changed: drop the drive when file access is revoked, bring it back
    /// when it is granted again and the user wanted it mounted.
    pub async fn on_file_access_changed(self: &Arc<Self>, device_id: &str, allowed: bool) {
        if !allowed {
            self.unmount_device(device_id).await;
        } else if self.mount_enabled(device_id)
            && let Err(error) = self.mount_device(device_id).await {
                log::warn!("Automatic mount of {} failed: {}", device_id, error);
            }
    }
}
