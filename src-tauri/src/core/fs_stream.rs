use crate::error::LinkError;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::stream::{self, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::core::transport::DeviceManager;

// A loopback-only HTTP server that lets any media player stream a file straight from a phone, with
// seeking: each HTTP Range request becomes one or more file-system reads on the peer. Only 127.0.0.1 is
// bound, and every URL carries its own random token that opens exactly one file of one device and expires
// once it has not been used for STREAM_TOKEN_IDLE (or after STREAM_TOKEN_MAX in any case): a URL handed to a
// player or left in a log cannot be turned into access to the rest of the phone, or used forever.

const STREAM_CHUNK: u64 = 1024 * 1024;
const READS_IN_FLIGHT: usize = 3;
const SIZE_TTL: Duration = Duration::from_secs(10);
const STREAM_TOKEN_IDLE: Duration = Duration::from_secs(30 * 60);
const STREAM_TOKEN_MAX: Duration = Duration::from_secs(12 * 3600);
const MAX_STREAM_TOKENS: usize = 256;
// Only the app's own page may read responses from script (thumbnails use fetch); players and <video> need no
// CORS. Release: the Windows web view's origins. Debug builds add the dev server.
const ALLOWED_ORIGINS: &[&str] = &["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"];
#[cfg(debug_assertions)]
const DEV_ORIGINS: &[&str] = &["http://localhost:5173"];
#[cfg(not(debug_assertions))]
const DEV_ORIGINS: &[&str] = &[];

/// What one stream token opens.
pub(crate) struct StreamGrant {
    device_id: String,
    path: String,
    created: Instant,
    last_used: Instant,
}

impl StreamGrant {
    fn live(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.last_used) < STREAM_TOKEN_IDLE && now.saturating_duration_since(self.created) < STREAM_TOKEN_MAX
    }
}

/// Looks up `token` for `path`: the device it belongs to when the token is live and was issued for exactly
/// this path. Using it keeps it alive.
pub(crate) fn redeem(tokens: &mut HashMap<String, StreamGrant>, token: &str, path: &str, now: Instant) -> Option<String> {
    tokens.retain(|_, g| g.live(now));
    let grant = tokens.get_mut(token)?;
    if grant.path != path {
        return None;
    }
    grant.last_used = now;
    Some(grant.device_id.clone())
}

/// Issues a token for one file, dropping expired ones and, past the cap, the least recently used.
pub(crate) fn issue(tokens: &mut HashMap<String, StreamGrant>, device_id: &str, path: &str, now: Instant) -> String {
    tokens.retain(|_, g| g.live(now));
    while tokens.len() >= MAX_STREAM_TOKENS {
        let Some(oldest) = tokens.iter().min_by_key(|(_, g)| g.last_used).map(|(t, _)| t.clone()) else { break };
        tokens.remove(&oldest);
    }
    let token = crate::core::input_relay::new_input_token();
    tokens.insert(token.clone(), StreamGrant { device_id: device_id.to_string(), path: path.to_string(), created: now, last_used: now });
    token
}

/// The CORS header for a request from `origin`: only the app's own origins get one.
pub(crate) fn cors_header(origin: Option<&str>) -> String {
    match origin.map(str::trim) {
        Some(o) if ALLOWED_ORIGINS.contains(&o) || DEV_ORIGINS.contains(&o) => format!("Access-Control-Allow-Origin: {o}\r\nVary: Origin\r\n"),
        _ => String::new(),
    }
}

pub(crate) struct StreamServer {
    port: u16,
    tokens: Mutex<HashMap<String, StreamGrant>>,
    // (device id, path) -> size and when it was read
    sizes: Mutex<HashMap<(String, String), (u64, Instant)>>,
}

// One per app, started on first use; it lives in DeviceManager (files.stream).

fn mime_for(path: &str) -> &'static str {
    match path.rsplit('.').next().map(str::to_lowercase).as_deref() {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("mkv") => "video/x-matroska",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("avi") => "video/x-msvideo",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("flac") => "audio/flac",
        Some("wav") => "audio/wav",
        Some("ogg") | Some("opus") => "audio/ogg",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("pdf") => "application/pdf",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn query_param(query: &str, key: &str) -> Option<String> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| urlencoding::decode(v).map(|c| c.into_owned()).unwrap_or_default())
}

/// Parses "bytes=a-b" (either bound optional) against the file size; returns the inclusive range.
fn parse_range(header: Option<&str>, size: u64) -> Option<(u64, u64)> {
    let spec = header?.trim().strip_prefix("bytes=")?;
    let (start, end) = spec.split_once('-')?;
    let (start, end) = match (start.parse::<u64>().ok(), end.parse::<u64>().ok()) {
        (Some(s), Some(e)) => (s, e.min(size.saturating_sub(1))),
        (Some(s), None) => (s, size.saturating_sub(1)),
        (None, Some(n)) => (size.saturating_sub(n), size.saturating_sub(1)),
        (None, None) => return None,
    };
    (start <= end && start < size).then_some((start, end))
}

async fn respond(stream: &mut TcpStream, status: &str, headers: &str, body: &[u8]) {
    let head = format!("HTTP/1.1 {}\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n", status, headers, body.len());
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(body).await;
}

async fn serve(manager: Arc<DeviceManager>, mut stream: TcpStream) {
    let mut buf = vec![0u8; 8192];
    let Ok(n) = stream.read(&mut buf).await else { return };
    let request = String::from_utf8_lossy(&buf[..n]).to_string();
    let mut lines = request.lines();
    let target = lines.next().and_then(|l| l.strip_prefix("GET ")).and_then(|l| l.split(' ').next()).unwrap_or("");
    let header = |name: &str| {
        request.lines().skip(1).find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string()))
    };
    let range_header = header("range");
    let cors = cors_header(header("origin").as_deref());
    let (path_part, query) = target.split_once('?').unwrap_or((target, ""));

    let token = path_part.trim_start_matches('/').split('/').next().unwrap_or("");
    let Some(remote_path) = query_param(query, "p") else {
        return respond(&mut stream, "403 Forbidden", "", b"").await;
    };
    let device_id = manager.files.stream.get().and_then(|s| s.tokens.lock().ok().and_then(|mut t| redeem(&mut t, token, &remote_path, Instant::now())));
    let Some(device_id) = device_id else {
        return respond(&mut stream, "403 Forbidden", "", b"").await;
    };

    let Some(size) = cached_size(&manager, &device_id, &remote_path).await else {
        return respond(&mut stream, "404 Not Found", "", b"").await;
    };
    let (start, end, partial) = match parse_range(range_header.as_deref(), size) {
        Some((s, e)) => (s, e, true),
        None => (0, size.saturating_sub(1), false),
    };
    let length = if size == 0 { 0 } else { end - start + 1 };

    let mut headers = format!("{}Content-Type: {}\r\nAccept-Ranges: bytes\r\n", cors, mime_for(&remote_path));
    if partial {
        headers.push_str(&format!("Content-Range: bytes {}-{}/{}\r\n", start, end, size));
    }
    let head = format!("HTTP/1.1 {}\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n", if partial { "206 Partial Content" } else { "200 OK" }, headers, length);
    if stream.write_all(head.as_bytes()).await.is_err() {
        return;
    }

    if length == 0 {
        return;
    }
    // A few reads stay in flight ahead of the one being written, so playback is not paced by one
    // round trip per chunk.
    let (manager, device_id, remote_path) = (&manager, device_id.as_str(), remote_path.as_str());
    let chunks = (start..=end).step_by(STREAM_CHUNK as usize).map(|offset| (offset, STREAM_CHUNK.min(end - offset + 1)));
    let mut reads = stream::iter(chunks.map(|(offset, want)| async move { (want, manager.fs_read(device_id, remote_path, offset, want).await) })).buffered(READS_IN_FLIGHT);
    while let Some((want, read)) = reads.next().await {
        let Ok(bytes) = read else { return };
        if bytes.is_empty() || stream.write_all(&bytes).await.is_err() {
            return;
        }
        // A short read leaves the later chunks misaligned: the file changed under the player.
        if (bytes.len() as u64) < want {
            return;
        }
    }
}

/// The file's size, from a short-lived cache: a seeking player opens a connection per seek, and
/// each would otherwise wait for a stat round trip before its first byte.
async fn cached_size(manager: &DeviceManager, device_id: &str, path: &str) -> Option<u64> {
    let key = (device_id.to_string(), path.to_string());
    let sizes = &manager.files.stream.get()?.sizes;
    if let Some((size, at)) = sizes.lock().ok()?.get(&key)
        && at.elapsed() < SIZE_TTL {
            return Some(*size);
        }
    let Ok((false, size)) = manager.fs_stat(device_id, path).await else { return None };
    if let Ok(mut sizes) = sizes.lock() {
        if sizes.len() > 256 {
            sizes.clear();
        }
        sizes.insert(key, (size, Instant::now()));
    }
    Some(size)
}

impl DeviceManager {
    /// Returns a loopback URL a media player can stream `remote_path` from.
    pub async fn fs_stream_url(self: &Arc<Self>, device_id: &str, remote_path: &str) -> Result<String, LinkError> {
        if self.files.stream.get().is_none() {
            let listener = TcpListener::bind("127.0.0.1:0").await.map_err(LinkError::other)?;
            let port = listener.local_addr().map_err(LinkError::other)?.port();
            if self.files.stream.set(StreamServer { port, tokens: Mutex::new(HashMap::new()), sizes: Mutex::new(HashMap::new()) }).is_ok() {
                let manager = self.clone();
                tokio::spawn(async move {
                    while let Ok((stream, _)) = listener.accept().await {
                        tokio::spawn(serve(manager.clone(), stream));
                    }
                });
            }
        }
        let server = self.files.stream.get().ok_or("Stream server unavailable")?;
        let token = issue(&mut *server.tokens.lock().map_err(LinkError::other)?, device_id, remote_path, Instant::now());
        let file_name = remote_path.replace('\\', "/").rsplit('/').next().unwrap_or("file").to_string();
        Ok(format!(
            "http://127.0.0.1:{}/{}/{}?p={}",
            server.port,
            token,
            urlencoding::encode(&file_name),
            urlencoding::encode(remote_path)
        ))
    }
}
