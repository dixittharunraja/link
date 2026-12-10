// The host's storage and shell (core/platform): provider documents open through it, its calls never hold the
// runtime, and the phone's folders are the ones the core was started with.

use std::sync::Arc;
use std::time::Duration;

use crate::core::platform::{self, DocumentInfo, NoStorage, Platform, Storage, StorageRoot};

struct ThrowingStorage;

impl Storage for ThrowingStorage {
    fn roots(&self) -> Vec<StorageRoot> {
        std::thread::sleep(Duration::from_millis(300));
        Vec::new()
    }
    fn open_document(&self, _uri: String, _write: bool) -> Option<i32> {
        panic!("an adapter that throws");
    }
    fn describe(&self, _uri: String) -> Option<DocumentInfo> {
        None
    }
    fn recent_photos(&self, _limit: u32, _before_ms: u64) -> Vec<String> {
        Vec::new()
    }
    fn thumbnail(&self, _path: String, _max_px: u32, _quality: u8) -> Option<Vec<u8>> {
        None
    }
    fn media_saved(&self, _path: String) {}
    fn allocatable_bytes(&self, _path: String) -> Option<u64> {
        None
    }
}

fn with_storage(storage: Arc<dyn Storage>) -> Platform {
    Platform { storage, ..Platform::default() }
}

#[tokio::test]
async fn a_path_source_opens_as_a_file() {
    let dir = super::helpers::TempDir::new("plat-path");
    let file = dir.path().join("a.txt");
    std::fs::write(&file, b"hello").unwrap();
    let mut opened = platform::open_source(&Platform::default(), &file.display().to_string()).await.unwrap();
    let mut text = String::new();
    tokio::io::AsyncReadExt::read_to_string(&mut opened, &mut text).await.unwrap();
    assert_eq!(text, "hello");
}

#[tokio::test]
async fn a_document_the_storage_cannot_open_is_an_error() {
    let result = platform::open_source(&with_storage(Arc::new(NoStorage)), "content://x/doc/1").await;
    assert!(result.is_err());
}

#[tokio::test]
async fn a_storage_that_throws_is_an_error_not_a_panic() {
    let result = platform::open_source(&with_storage(Arc::new(ThrowingStorage)), "content://x/doc/1").await;
    assert!(result.is_err());
}

#[tokio::test]
async fn storage_calls_run_off_the_runtime() {
    // One worker thread: a call made on it would stop the ticker for the whole 300 ms.
    let ticks = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let counter = ticks.clone();
    let ticker = tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(10)).await;
            counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
    });
    let storage: Arc<dyn Storage> = Arc::new(ThrowingStorage);
    platform::blocking(move || storage.roots()).await;
    ticker.abort();
    assert!(ticks.load(std::sync::atomic::Ordering::Relaxed) >= 10, "the runtime kept running during the call");
}

#[test]
fn the_phone_folders_are_the_ones_the_core_was_started_with() {
    let dir = super::helpers::TempDir::new("plat-dirs");
    let core = crate::core::runtime::try_start_isolated(super::helpers::core_config(dir.path(), super::helpers::desktop_profile())).unwrap();
    let platform = core.device_manager.platform();
    assert_eq!(platform.save_dir, dir.path().join("Downloads"));
    assert_eq!(platform.cache_dir, dir.path().join("cache"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_provider_document_opens_through_its_descriptor() {
    use std::os::fd::IntoRawFd;
    struct FdStorage(std::path::PathBuf);
    impl Storage for FdStorage {
        fn roots(&self) -> Vec<StorageRoot> {
            Vec::new()
        }
        fn open_document(&self, _uri: String, _write: bool) -> Option<i32> {
            std::fs::File::open(&self.0).ok().map(|f| f.into_raw_fd())
        }
        fn describe(&self, _uri: String) -> Option<DocumentInfo> {
            None
        }
        fn recent_photos(&self, _limit: u32, _before_ms: u64) -> Vec<String> {
            Vec::new()
        }
        fn thumbnail(&self, _path: String, _max_px: u32, _quality: u8) -> Option<Vec<u8>> {
            None
        }
        fn media_saved(&self, _path: String) {}
        fn allocatable_bytes(&self, _path: String) -> Option<u64> {
            None
        }
    }
    let dir = super::helpers::TempDir::new("plat-fd");
    let file = dir.path().join("doc.bin");
    std::fs::write(&file, b"bytes").unwrap();
    let mut opened = platform::open_source(&with_storage(Arc::new(FdStorage(file))), "content://x/doc/1").await.unwrap();
    let mut got = Vec::new();
    tokio::io::AsyncReadExt::read_to_end(&mut opened, &mut got).await.unwrap();
    assert_eq!(got, b"bytes");
}
