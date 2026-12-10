// The browser portal on a phone (core/portal.rs): uploads that would fill its storage are refused, what
// arrives is announced to the media index, and a provider document can be offered for download.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use tokio_tungstenite::tungstenite::protocol::Role;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::helpers::{RecordingStorage, TempDir};
use crate::core::platform::{DocumentInfo, Platform};
use crate::core::portal::{run_session, PortalFile};
use crate::core::transport::DeviceManager;

fn manager(dir: &TempDir, storage: RecordingStorage) -> (Arc<DeviceManager>, Arc<RecordingStorage>) {
    let mgr = super::helpers::manager_in(dir.path());
    let storage = Arc::new(storage);
    mgr.set_platform(Platform { storage: storage.clone(), save_dir: dir.path().join("saved"), cache_dir: dir.path().join("cache"), ..Platform::default() });
    (mgr, storage)
}

/// A browser session in memory: the portal's side runs, the returned socket is the browser's.
async fn session(mgr: &Arc<DeviceManager>, save_dir: std::path::PathBuf) -> (WebSocketStream<tokio::io::DuplexStream>, tokio::task::JoinHandle<(u16, String)>) {
    let (portal, browser) = tokio::io::duplex(1 << 20);
    let portal = WebSocketStream::from_raw_socket(portal, Role::Server, None).await;
    let browser = WebSocketStream::from_raw_socket(browser, Role::Client, None).await;
    let (keep, commands) = tokio::sync::mpsc::channel(4);
    let task = tokio::spawn(run_session(mgr.clone(), portal, "conn-1".into(), commands, save_dir, false));
    std::mem::forget(keep);
    (browser, task)
}

async fn upload(browser: &mut WebSocketStream<tokio::io::DuplexStream>, name: &str, bytes: &[u8]) {
    browser.send(Message::Text(json!({ "type": "file-info", "name": name, "size": bytes.len() }).to_string().into())).await.unwrap();
    browser.send(Message::Binary(bytes.to_vec().into())).await.unwrap();
}

#[tokio::test]
async fn a_portal_upload_that_would_fill_the_phone_is_refused() {
    let dir = TempDir::new("portal-full");
    let (mgr, _) = manager(&dir, RecordingStorage { free: Some(100 * 1024 * 1024), ..Default::default() });
    let (mut browser, task) = session(&mgr, dir.path().to_path_buf()).await;
    upload(&mut browser, "movie.mp4", b"0123456789").await;
    let (code, reason) = tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
    assert_eq!(code, 4507, "{reason}");
    assert!(!dir.path().join("movie.mp4").exists(), "nothing written");
}

#[tokio::test]
async fn a_portal_upload_is_scanned() {
    let dir = TempDir::new("portal-scan");
    let (mgr, storage) = manager(&dir, RecordingStorage { free: Some(64 * 1024 * 1024 * 1024), ..Default::default() });
    let (mut browser, _task) = session(&mgr, dir.path().to_path_buf()).await;
    upload(&mut browser, "photo.jpg", b"jpeg bytes").await;
    let reply = tokio::time::timeout(Duration::from_secs(5), browser.next()).await.unwrap().unwrap().unwrap();
    assert_eq!(reply.into_text().unwrap().as_str(), json!({ "type": "received" }).to_string());
    assert_eq!(std::fs::read(dir.path().join("photo.jpg")).unwrap(), b"jpeg bytes");
    for _ in 0..50 {
        if !storage.saved.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(*storage.saved.lock().unwrap(), vec![dir.path().join("photo.jpg").display().to_string()]);
}

#[tokio::test]
async fn a_portal_download_lists_a_content_uri_by_its_provider() {
    let dir = TempDir::new("portal-doc-list");
    let uri = "content://com.android.providers.media.documents/document/video%3A3";
    let mut storage = RecordingStorage::default();
    storage.documents.insert(uri.into(), DocumentInfo { name: "VID_3.mp4".into(), size: Some(42) });
    let (mgr, _) = manager(&dir, storage);
    mgr.set_portal_downloads(vec![PortalFile { name: "VID_3.mp4".into(), local_path: uri.into() }]).await;
    let listing = mgr.features.portal.listing();
    assert_eq!(listing["files"][0]["name"], "VID_3.mp4");
    assert_eq!(listing["files"][0]["size"], 42);
}

#[cfg(unix)]
#[tokio::test]
async fn a_portal_download_serves_a_content_uri() {
    use std::os::fd::IntoRawFd;
    use tokio::io::AsyncReadExt;
    let dir = TempDir::new("portal-doc");
    let held = dir.path().join("held.bin");
    std::fs::write(&held, b"provider bytes").unwrap();
    let uri = "content://com.android.providers.media.documents/document/video%3A4";
    let storage = RecordingStorage::default();
    let mut storage = storage;
    storage.documents.insert(uri.into(), DocumentInfo { name: "VID_4.mp4".into(), size: Some(14) });
    storage.fds.lock().unwrap().insert(uri.into(), std::fs::File::open(&held).unwrap().into_raw_fd());
    let (mgr, _) = manager(&dir, storage);
    mgr.set_portal_downloads(vec![PortalFile { name: "VID_4.mp4".into(), local_path: uri.into() }]).await;
    let id = mgr.features.portal.listing()["files"][0]["id"].as_str().unwrap().to_string();
    let token = "a".repeat(64);
    mgr.features.portal.admit_test_download("conn-1", "192.168.1.20", &token);
    let (server, mut client) = tokio::io::duplex(1 << 16);
    crate::core::portal::serve_http(&mgr, server, &format!("GET /download/{id}?token={token} HTTP/1.1\r\n\r\n"), "192.168.1.20").await;
    let mut response = Vec::new();
    client.read_to_end(&mut response).await.unwrap();
    assert!(response.ends_with(b"\r\n\r\nprovider bytes"), "{}", String::from_utf8_lossy(&response));
}

#[tokio::test]
async fn a_download_names_its_file_before_the_bytes_go() {
    // The sender's screen shows "Uploading <name>" only once it hears which file started.
    let dir = TempDir::new("portal-started");
    let file = dir.path().join("notes.txt");
    std::fs::write(&file, b"hello").unwrap();
    let (mgr, _) = manager(&dir, RecordingStorage::default());
    mgr.set_portal_downloads(vec![PortalFile { name: "notes.txt".into(), local_path: file.display().to_string() }]).await;
    let id = mgr.features.portal.listing()["files"][0]["id"].as_str().unwrap().to_string();
    let mut events = crate::core::events::subscribe();
    let (mut browser, _task) = session(&mgr, dir.path().join("saved")).await;
    browser.send(Message::Text(json!({ "type": "request-download", "fileId": id }).to_string().into())).await.unwrap();
    let started = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            // Other tests emit too; a backlog is skipped, the timeout still bounds the wait.
            let Ok((event, payload)) = events.recv().await else { continue };
            if event == "portal-file-started" && payload["name"] == "notes.txt" {
                return payload;
            }
        }
    })
    .await
    .expect("the file's start is announced");
    assert_eq!(started, json!({ "name": "notes.txt" }));
}
