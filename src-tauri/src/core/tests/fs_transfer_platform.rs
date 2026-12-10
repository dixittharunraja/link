// The phone's side of file transfers (core/fs_transfer.rs): a source may be a provider document, what is saved
// is announced to the media index, and files open through the platform's shell.

use std::path::Path;
use std::sync::Arc;

use super::helpers::{RecordingShell, RecordingStorage, TempDir};
use crate::core::fs_transfer::{announce_saved, open_received_file, source_info};
use crate::core::picked::check_source;
use crate::core::platform::{DocumentInfo, Platform};

#[tokio::test]
async fn a_content_uri_is_named_and_sized_by_its_provider() {
    let uri = "content://com.android.providers.media.documents/document/image%3A7";
    let mut storage = RecordingStorage::default();
    storage.documents.insert(uri.into(), DocumentInfo { name: "IMG_7.jpg".into(), size: Some(1234) });
    let platform = Platform { storage: Arc::new(storage), ..Platform::default() };
    let info = source_info(&platform, uri).await.unwrap();
    assert_eq!((info.name.as_str(), info.size, info.is_dir), ("IMG_7.jpg", 1234, false));
    assert!(source_info(&platform, "content://other/doc/1").await.is_err(), "a document the provider does not know");
}

#[tokio::test]
async fn a_path_source_is_named_and_sized_from_the_disk() {
    let dir = TempDir::new("xfer-path");
    std::fs::write(dir.path().join("a.txt"), b"hello").unwrap();
    let info = source_info(&Platform::default(), &dir.path().join("a.txt").display().to_string()).await.unwrap();
    assert_eq!((info.name.as_str(), info.size, info.is_dir), ("a.txt", 5, false));
}

#[test]
fn this_apps_own_content_uris_are_refused() {
    let own = [std::env::temp_dir().join("link-own")];
    for refused in ["content://in.rodix.link%2Efileprovider/my_cache_images/core/x", "content://in%2erodix%2elink.fileprovider/x", "content://in.rodix.link.fileprovider/my_images/Link/x", "content://10@in.rodix.link.debug.fileprovider/x", "content://in.rodix.link/x", "content:///x"] {
        assert!(check_source(Path::new(refused), &own).is_err(), "{refused}");
    }
    assert!(check_source(Path::new("content://com.android.providers.media.documents/document/image%3A7"), &own).is_ok());
}

#[tokio::test]
async fn saved_files_are_announced_to_the_media_index() {
    let dir = TempDir::new("xfer-saved");
    std::fs::create_dir_all(dir.path().join("album")).unwrap();
    std::fs::write(dir.path().join("album").join("a.jpg"), b"x").unwrap();
    std::fs::write(dir.path().join("b.jpg"), b"x").unwrap();
    let storage = Arc::new(RecordingStorage::default());
    let platform = Platform { storage: storage.clone(), ..Platform::default() };
    announce_saved(&platform, dir.path()).await;
    let mut saved = storage.saved.lock().unwrap().clone();
    saved.sort();
    assert_eq!(saved.len(), 2, "each file, not the folder: {saved:?}");
    assert!(saved[0].ends_with("a.jpg") && saved[1].ends_with("b.jpg"));
}

#[test]
fn a_received_document_opens_through_the_shell_and_a_program_shows_its_folder() {
    let dir = TempDir::new("xfer-open");
    let (doc, program) = (dir.path().join("notes.pdf"), dir.path().join("setup.exe"));
    let shell = RecordingShell::default();
    open_received_file(&shell, &doc).unwrap();
    open_received_file(&shell, &program).unwrap();
    let opened = shell.opened.lock().unwrap().clone();
    assert_eq!(opened, vec![doc.display().to_string(), dir.path().display().to_string()]);
}

#[test]
fn the_phones_private_app_folder_is_never_a_source() {
    // The core's folders sit inside the app's private storage; its web view's cookies, preferences and
    // databases sit beside them and are as private.
    let own = crate::core::fs_server::own_dirs(Path::new("/data/user/0/in.rodix.link/files/core"), Path::new("/data/user/0/in.rodix.link/cache/core"));
    assert!(own.contains(&std::path::PathBuf::from("/data/user/0/in.rodix.link")), "{own:?}");
    let own = crate::core::fs_server::own_dirs(Path::new("/data/data/in.rodix.link.debug/files/core"), Path::new("/x"));
    assert!(own.contains(&std::path::PathBuf::from("/data/data/in.rodix.link.debug")), "{own:?}");
}

#[test]
fn a_peers_folder_listing_cannot_name_a_place_outside_the_download() {
    use crate::core::fs_transfer::local_child;
    let base = Path::new("C:/Users/me/Downloads/Link/album");
    assert_eq!(local_child(base, "a.jpg"), Some(base.join("a.jpg")));
    for hostile in ["..", ".", "../x.bat", r"..\..\Startup\x.bat", "/etc/passwd", r"C:\Windows\x", "a/b", ""] {
        assert_eq!(local_child(base, hostile), None, "{hostile}");
    }
}

#[test]
fn a_download_never_replaces_a_file_already_there() {
    let dir = TempDir::new("xfer-unique");
    std::fs::write(dir.path().join("photo.jpg"), b"old").unwrap();
    let next = crate::core::fs_transfer::save_path(dir.path(), "photo.jpg");
    assert_eq!(next, dir.path().join("photo (1).jpg"));
    assert_eq!(crate::core::fs_transfer::save_path(dir.path(), "../x"), dir.path().join("x"));
}
