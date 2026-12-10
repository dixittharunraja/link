// What a paired device may reach through this device's file server (core/fs_server.rs Scope): only inside the
// storage volumes the platform reports, never this app's own folders, and photos and thumbnails from the
// platform where it has them (the phone's media index and image decoder).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::json;

use super::helpers::TempDir;
use crate::core::fs_server::{run, Reply, Scope};
use crate::core::platform::{DocumentInfo, Storage, StorageRoot};

#[derive(Default)]
struct FakeStorage {
    photos: Vec<String>,
    thumbnails: Mutex<Vec<String>>,
}

impl Storage for FakeStorage {
    fn roots(&self) -> Vec<StorageRoot> {
        Vec::new()
    }
    fn open_document(&self, _uri: String, _write: bool) -> Option<i32> {
        None
    }
    fn describe(&self, _uri: String) -> Option<DocumentInfo> {
        None
    }
    fn recent_photos(&self, limit: u32, _before_ms: u64) -> Vec<String> {
        self.photos.iter().take(limit as usize).cloned().collect()
    }
    fn thumbnail(&self, path: String, _max_px: u32, _quality: u8) -> Option<Vec<u8>> {
        self.thumbnails.lock().unwrap().push(path);
        Some(b"JPEG".to_vec())
    }
    fn media_saved(&self, _path: String) {}
    fn allocatable_bytes(&self, _path: String) -> Option<u64> {
        None
    }
}

fn root(dir: &Path) -> StorageRoot {
    StorageRoot { path: dir.display().to_string(), label: "Internal storage".into(), total_bytes: 100, free_bytes: 40 }
}

fn scope(dir: &Path, own: Vec<PathBuf>, storage: Arc<FakeStorage>) -> Scope {
    Scope::new(vec![root(dir)], own, storage)
}

fn path(p: &Path) -> String {
    p.display().to_string()
}

#[test]
fn roots_are_the_storage_roots() {
    let dir = TempDir::new("scope-roots");
    let s = scope(dir.path(), vec![], Arc::default());
    let Reply::Json(reply) = run(&s, &json!({ "action": "listRoots" }), &[]).unwrap() else { panic!("json") };
    assert_eq!(reply["roots"][0]["name"], "Internal storage");
    assert_eq!(reply["roots"][0]["totalSpace"], 100);
    assert_eq!(reply["roots"][0]["freeSpace"], 40);
}

#[test]
fn a_path_outside_the_roots_is_refused() {
    let (inside, outside) = (TempDir::new("scope-in"), TempDir::new("scope-out"));
    std::fs::write(inside.path().join("a.txt"), b"x").unwrap();
    std::fs::write(outside.path().join("b.txt"), b"x").unwrap();
    let s = scope(inside.path(), vec![], Arc::default());
    assert!(s.check(&path(&inside.path().join("a.txt")), false).is_ok());
    assert!(s.check(&path(&outside.path().join("b.txt")), false).is_err(), "another folder");
    let climb = format!("{}{}..{}{}", path(inside.path()), std::path::MAIN_SEPARATOR, std::path::MAIN_SEPARATOR, outside.path().file_name().unwrap().to_string_lossy());
    assert!(s.check(&climb, false).is_err(), "climbing out of the root");
}

#[test]
fn a_scope_with_no_roots_serves_nothing() {
    let dir = TempDir::new("scope-none");
    std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
    let s = Scope::new(vec![], vec![], Arc::new(FakeStorage::default()));
    assert!(s.check(&path(&dir.path().join("a.txt")), false).is_err(), "no volumes reported: nothing is served");
}

#[test]
fn this_apps_own_folders_are_refused_even_inside_a_root() {
    let dir = TempDir::new("scope-own");
    let own = dir.path().join("core");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("key.pem"), b"secret").unwrap();
    let app_data = dir.path().join("Android").join("data").join("in.rodix.link");
    std::fs::create_dir_all(&app_data).unwrap();
    let s = scope(dir.path(), vec![own.clone()], Arc::default());
    assert!(s.check(&path(&own.join("key.pem")), false).is_err(), "the core's data folder");
    assert!(s.check(&path(&app_data), false).is_err(), "apps' private folders on the shared storage");
    assert!(s.check(&path(dir.path()), false).is_ok(), "the root itself");
}

#[test]
fn recent_photos_come_from_the_storage_and_stay_inside_the_roots() {
    let (dir, outside) = (TempDir::new("scope-photos"), TempDir::new("scope-photos-out"));
    for name in ["p1.jpg", "p2.heic", "notes.txt"] {
        std::fs::write(dir.path().join(name), b"img").unwrap();
    }
    std::fs::write(outside.path().join("x.jpg"), b"img").unwrap();
    let storage = Arc::new(FakeStorage {
        photos: vec![path(&dir.path().join("p1.jpg")), path(&outside.path().join("x.jpg")), path(&dir.path().join("notes.txt")), path(&dir.path().join("p2.heic"))],
        ..Default::default()
    });
    let s = scope(dir.path(), vec![], storage);
    let Reply::Json(reply) = run(&s, &json!({ "action": "recentPhotos", "limit": 60 }), &[]).unwrap() else { panic!("json") };
    let names: Vec<&str> = reply["photos"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["p1.jpg", "p2.heic"]);
    assert_eq!(reply["photos"][0]["size"], 3);
    assert!(reply["photos"][0]["modified"].as_u64().unwrap() > 0);
}

#[test]
fn a_thumbnail_comes_from_the_storage_when_it_makes_one() {
    let dir = TempDir::new("scope-thumb");
    std::fs::write(dir.path().join("p.heic"), b"img").unwrap();
    let storage = Arc::new(FakeStorage::default());
    let s = scope(dir.path(), vec![], storage.clone());
    let reply = run(&s, &json!({ "action": "thumbnail", "path": path(&dir.path().join("p.heic")), "max": 256 }), &[]).unwrap();
    assert!(matches!(reply, Reply::Bytes(b) if b == b"JPEG"));
    assert_eq!(storage.thumbnails.lock().unwrap().len(), 1);
}
