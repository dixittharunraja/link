// Sharing between paired devices (core/share.rs), end to end over loopback: two cores, the offer, the user's
// answer, the pinned payload connection, and what the receiving platform is told.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::sync::mpsc::Receiver;

use super::helpers::{RecordingShell, RecordingStorage, TempDir};
use crate::core::platform::Platform;
use crate::core::packet::LinkPacket;
use crate::core::share::{ANSWER, DONE, OFFER, START};
use crate::core::transport::DeviceManager;

struct Side {
    mgr: Arc<DeviceManager>,
    id: String,
    /// What this side sent to the other.
    sent: Receiver<LinkPacket>,
    storage: Arc<RecordingStorage>,
    shell: Arc<RecordingShell>,
    dir: TempDir,
}

async fn core(label: &str, storage: RecordingStorage, device_type: &str) -> (Arc<DeviceManager>, TempDir, Arc<RecordingStorage>, Arc<RecordingShell>) {
    let dir = TempDir::new(label);
    let profile = crate::core::identity::DeviceProfile { default_name: "Test".into(), device_type: device_type.into() };
    let mgr = super::helpers::manager_as(dir.path(), &profile);
    let (storage, shell) = (Arc::new(storage), Arc::new(RecordingShell::default()));
    mgr.set_platform(Platform { storage: storage.clone(), shell: shell.clone(), controls: Arc::new(crate::core::platform::NoControls), device: Arc::new(crate::core::platform::NoDevice), audio: Arc::new(crate::core::platform::NoAudio), video: Arc::new(crate::core::platform::NoVideo), save_dir: dir.path().join("saved"), cache_dir: dir.path().join("cache"), ..Platform::default() });
    (mgr, dir, storage, shell)
}

/// A sender and a receiver that are paired and connected over loopback, the receiver allowing file access.
async fn pair(label: &str, sender_storage: RecordingStorage) -> (Side, Side) {
    pair_with(label, sender_storage, RecordingStorage::default(), "desktop").await
}

async fn pair_with(label: &str, sender_storage: RecordingStorage, receiver_storage: RecordingStorage, receiver_type: &str) -> (Side, Side) {
    let (a, a_dir, a_storage, a_shell) = core(&format!("{label}-tx"), sender_storage, "desktop").await;
    let (b, b_dir, b_storage, b_shell) = core(&format!("{label}-rx"), receiver_storage, receiver_type).await;
    let (a_id, b_id) = (a.identity.device_id.clone(), b.identity.device_id.clone());
    let (a_sent, _) = a.insert_test_peer_with_cert(&b_id, "127.0.0.1", &b.identity.cert_pem).await;
    let (b_sent, _) = b.insert_test_peer_with_cert(&a_id, "127.0.0.1", &a.identity.cert_pem).await;
    b.stores.permission_store.lock().unwrap().merge(&json!({ a_id.clone(): { "fileaccess": true } }), std::slice::from_ref(&a_id), true);
    (
        Side { mgr: a, id: a_id, sent: a_sent, storage: a_storage, shell: a_shell, dir: a_dir },
        Side { mgr: b, id: b_id, sent: b_sent, storage: b_storage, shell: b_shell, dir: b_dir },
    )
}

async fn next(rx: &mut Receiver<LinkPacket>, kind: &str) -> LinkPacket {
    loop {
        let packet = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("a packet in time").expect("open");
        if packet.packet_type == kind {
            return packet;
        }
    }
}

/// Runs a share of `sources` from `tx` to `rx` through the user's accept; returns the folder it was saved in.
async fn share(tx: &mut Side, rx: &mut Side, sources: Vec<String>) -> std::path::PathBuf {
    let id = tx.mgr.send_files(&rx.id, sources).await.unwrap();
    rx.mgr.on_share_offer(&tx.id, next(&mut tx.sent, OFFER).await).await;
    let save = rx.dir.path().join("saved");
    std::fs::create_dir_all(&save).unwrap();
    rx.mgr.accept_share(&id, &save.display().to_string()).await.unwrap();
    tx.mgr.on_share_answer(&rx.id, next(&mut rx.sent, ANSWER).await).await;
    rx.mgr.on_share_start(&tx.id, next(&mut tx.sent, START).await).await;
    let done = next(&mut rx.sent, DONE).await;
    assert_eq!(done.body["ok"], true, "{:?}", done.body);
    save
}

#[tokio::test]
async fn a_share_from_a_path_arrives_whole() {
    let (mut tx, mut rx) = pair("share-path", RecordingStorage::default()).await;
    let source = tx.dir.path().join("big.bin");
    let bytes: Vec<u8> = (0..1_500_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&source, &bytes).unwrap();
    let save = share(&mut tx, &mut rx, vec![source.display().to_string()]).await;
    assert_eq!(std::fs::read(save.join("big.bin")).unwrap(), bytes);
}

#[cfg(unix)]
#[tokio::test]
async fn a_share_from_a_content_uri_arrives_whole() {
    use std::os::fd::IntoRawFd;
    let origin = TempDir::new("share-doc-origin");
    let file = origin.path().join("held.bin");
    std::fs::write(&file, b"from a provider").unwrap();
    let uri = "content://com.android.providers.media.documents/document/image%3A9";
    let mut storage = RecordingStorage::default();
    storage.documents.insert(uri.into(), crate::core::platform::DocumentInfo { name: "IMG_9.jpg".into(), size: Some(15) });
    storage.fds.lock().unwrap().insert(uri.into(), std::fs::File::open(&file).unwrap().into_raw_fd());
    let (mut tx, mut rx) = pair("share-doc", storage).await;
    let save = share(&mut tx, &mut rx, vec![uri.to_string()]).await;
    assert_eq!(std::fs::read(save.join("IMG_9.jpg")).unwrap(), b"from a provider");
}

#[tokio::test]
async fn a_received_share_is_scanned_and_notified() {
    let (mut tx, mut rx) = pair("share-scan", RecordingStorage::default()).await;
    let source = tx.dir.path().join("photo.jpg");
    std::fs::write(&source, b"jpeg").unwrap();
    let save = share(&mut tx, &mut rx, vec![source.display().to_string()]).await;
    let saved = rx.storage.saved.lock().unwrap().clone();
    assert_eq!(saved, vec![save.join("photo.jpg").display().to_string()]);
    let notes = rx.shell.notes.lock().unwrap().clone();
    assert!(notes.iter().any(|(title, _, open)| title == "Files received" && open.as_deref() == Some(saved[0].as_str())), "{notes:?}");
}

#[tokio::test]
async fn a_share_waits_for_accept() {
    let (mut tx, mut rx) = pair("share-wait", RecordingStorage::default()).await;
    let source = tx.dir.path().join("a.txt");
    std::fs::write(&source, b"a").unwrap();
    tx.mgr.send_files(&rx.id, vec![source.display().to_string()]).await.unwrap();
    rx.mgr.on_share_offer(&tx.id, next(&mut tx.sent, OFFER).await).await;
    let answered = tokio::time::timeout(Duration::from_millis(300), rx.sent.recv()).await;
    assert!(answered.is_err(), "the receiver answered without the user: {answered:?}");
    assert!(rx.shell.notes.lock().unwrap().iter().any(|(title, _, _)| title.contains("wants to send you files")));
}

#[test]
fn ffi_send_files_refuses_this_apps_own_uri() {
    let result = crate::ffi::send_files_for(None, "d".into(), vec!["content://in.rodix.link.fileprovider/my_images/x".into()]);
    match result {
        Err(crate::ffi::FfiError::Failed { reason }) => assert!(reason.contains("own files"), "{reason}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn a_phone_accepts_a_share_into_its_download_folder() {
    // A phone may be in a pocket with no screen open: it takes the files (the paired device holds fileaccess)
    // rather than letting the offer expire.
    let (mut tx, mut rx) = pair_with("share-phone", RecordingStorage::default(), RecordingStorage::default(), "phone").await;
    let source = tx.dir.path().join("note.txt");
    std::fs::write(&source, b"hi").unwrap();
    tx.mgr.send_files(&rx.id, vec![source.display().to_string()]).await.unwrap();
    rx.mgr.on_share_offer(&tx.id, next(&mut tx.sent, OFFER).await).await;
    let answer = next(&mut rx.sent, ANSWER).await;
    assert_eq!(answer.body["accepted"], true, "{:?}", answer.body);
    tx.mgr.on_share_answer(&rx.id, answer).await;
    rx.mgr.on_share_start(&tx.id, next(&mut tx.sent, START).await).await;
    assert_eq!(next(&mut rx.sent, DONE).await.body["ok"], true);
    assert_eq!(std::fs::read(rx.dir.path().join("saved").join("note.txt")).unwrap(), b"hi");
}

#[tokio::test]
async fn a_share_that_would_fill_the_device_is_refused() {
    let full = RecordingStorage { free: Some(100 * 1024 * 1024), ..Default::default() };
    let (mut tx, mut rx) = pair_with("share-full", RecordingStorage::default(), full, "phone").await;
    let source = tx.dir.path().join("a.bin");
    std::fs::write(&source, b"a").unwrap();
    tx.mgr.send_files(&rx.id, vec![source.display().to_string()]).await.unwrap();
    rx.mgr.on_share_offer(&tx.id, next(&mut tx.sent, OFFER).await).await;
    let answer = next(&mut rx.sent, ANSWER).await;
    assert_eq!((answer.body["accepted"].clone(), answer.body["reason"].clone()), (json!(false), json!("space")));
}

#[tokio::test]
async fn accepting_a_share_that_would_fill_the_device_fails() {
    let full = RecordingStorage { free: Some(100 * 1024 * 1024), ..Default::default() };
    let (mut tx, rx) = pair_with("share-full-pc", RecordingStorage::default(), full, "desktop").await;
    let source = tx.dir.path().join("a.bin");
    std::fs::write(&source, b"a").unwrap();
    let id = tx.mgr.send_files(&rx.id, vec![source.display().to_string()]).await.unwrap();
    rx.mgr.on_share_offer(&tx.id, next(&mut tx.sent, OFFER).await).await;
    let save = rx.dir.path().join("saved");
    std::fs::create_dir_all(&save).unwrap();
    assert!(rx.mgr.accept_share(&id, &save.display().to_string()).await.is_err());
}
