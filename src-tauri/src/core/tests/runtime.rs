use std::path::{Path, PathBuf};

use crate::core::runtime::{self, CoreConfig};

fn fresh_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("link-runtime-{}-{}", name, uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn config(dir: &Path) -> CoreConfig {
    super::helpers::core_config(dir, super::helpers::desktop_profile())
}

// The only test that calls runtime::start: the core is one per process, so what needs the running core is
// checked here too.
#[test]
fn start_twice_returns_the_same_core() {
    let a = runtime::start(config(&fresh_dir("a"))).unwrap();
    let b = runtime::start(config(&fresh_dir("b"))).unwrap();
    assert!(std::ptr::eq(a, b), "the second start must return the running core");
    assert_eq!(a.identity.device_id, b.identity.device_id);
    assert!(runtime::get().is_some_and(|c| std::ptr::eq(c, a)));

    // A host thread outside any runtime (Java's) spawns on the core's.
    let task = std::thread::spawn(|| runtime::spawn(async { 7 })).join().unwrap();
    assert_eq!(a.handle().block_on(task).unwrap(), 7);

    // The activity is recreated (a rotation) in the same process and Tauri runs again: the core's runtime is
    // handed over once, and the second call must not panic.
    crate::adopt_core_runtime();
    crate::adopt_core_runtime();
}

#[test]
fn start_in_an_unusable_folder_is_an_error_not_a_panic() {
    let file = fresh_dir("file").join("not-a-folder");
    std::fs::write(&file, b"x").unwrap();
    let err = runtime::try_start_isolated(config(&file)).err().expect("a file is not a usable data folder");
    assert!(err.message.contains("not-a-folder"), "the error names the folder: {}", err.message);
}

#[test]
fn start_services_twice_starts_them_once() {
    // Android recreates the service, and each start asks again: the listeners and loops come up once.
    let core = runtime::try_start_isolated(config(&fresh_dir("services"))).unwrap();
    let starts = std::sync::atomic::AtomicUsize::new(0);
    for _ in 0..2 {
        core.start_services_with(|| {
            starts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        });
    }
    assert_eq!(starts.load(std::sync::atomic::Ordering::SeqCst), 1);
}



#[test]
fn the_android_adapters_hold_none_of_the_core_s_work() {
    // The core owns the ports, the reconnects, the paired list, files, input, audio and screen hosting. A copy in
    // the Android adapters would bind the same ports, answer with stale state or skip the core's checks.
    let owned_by_the_core = [
        "fsServer.start()", "deviceManager.startServer(", "internet.restart()", "startInputUdpServer()", "startDiscovery(",
        "attemptTrustedReconnects", "scanSubnet(", "redialMissingIfDue(", "refreshConnections(",
        "trusted_devices.json", "initializeForNewDevice", "deletePermissionsForDevice", ".connectTo(", "broadcastPoolSync(",
        "updateMyIdentity(", "LinkIdentity.loadOrCreate(", "LinkTls.loadOrCreate(",
        "runHeartbeatCycle", "SSLServerSocket(LINK_PORT",
        "link.fs.request", "\"link.share.", "PORTAL_TRANSFER_PORT",
        "link.input.token", "1717", "1748", "1749",
        "link.audiosink.", "link.remotemic.", "link.walkietalkie.", "MIMETYPE_AUDIO_",
        "link.speedtest.", "org.webrtc", "link.remotecontrol.", "PeerConnection", "@LinkMethod",
    ];
    for (path, src) in java_sources() {
        for stale in owned_by_the_core {
            assert!(!src.contains(stale), "{} still has {stale}", path.display());
        }
    }
    let gradle = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/android/app/build.gradle.kts")).unwrap();
    assert!(!gradle.contains("webrtc"), "the Java WebRTC library is still a dependency");
}

fn java_sources() -> Vec<(std::path::PathBuf, String)> {
    let mut out = Vec::new();
    let mut dirs = vec![std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/android/java/in/rodix/link"))];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else if path.extension().is_some_and(|e| e == "java" || e == "kt") {
                let text = std::fs::read_to_string(&path).unwrap();
                out.push((path, text));
            }
        }
    }
    out
}






#[test]
fn phone_audio_holds_the_low_latency_session() {
    // Without it the phone drops into Wi-Fi power save with the screen off, and UDP audio arrives
    // in bursts longer than the jitter buffer.
    for (file, owner) in [("LinkAudio.kt", "audio"), ("LinkVideo.kt", "video")] {
        let kt = std::fs::read_to_string(format!("{}/android/java/in/rodix/link/{file}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert!(kt.contains(&format!("LinkSessions.setLocalMedia(\"{owner}\", busy)")), "{file} never holds the low-latency session");
    }
}

#[test]
fn device_features_reach_the_os_only_through_the_platform() {
    // The core asks platform::Device; only the Windows adapter (platform/windows/device.rs) names the OS code.
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src/");
    for file in ["core/host.rs", "core/host/watchers.rs", "core/handlers/effects.rs", "core/handlers/system.rs", "core/device.rs"] {
        let src = std::fs::read_to_string(format!("{root}{file}")).unwrap();
        for os in ["platform::windows", "sysevents", "location::locate", "arboard"] {
            assert!(!src.contains(os), "{file} still names {os}");
        }
    }
    let desktop = std::fs::read_to_string(format!("{root}desktop.rs")).unwrap();
    assert!(desktop.contains("os::desktop_platform"), "the desktop takes its adapters from its OS");
    assert!(!desktop.contains("platform::windows"), "and never names one OS");
}



#[test]
fn the_ui_features_come_from_the_host() {
    // The host says which optional screens this platform has (capability report); the UI shows only those.
    let mut with = config(&fresh_dir("ui-features"));
    with.platform.ui_features = vec!["deviceApps".into()];
    let core = runtime::try_start_isolated(with).unwrap();
    assert_eq!(core.device_manager.platform().ui_features, ["deviceApps"]);
    let bare = runtime::try_start_isolated(config(&fresh_dir("ui-features-none"))).unwrap();
    assert!(bare.device_manager.platform().ui_features.is_empty());
}


#[tokio::test]
async fn the_server_binds_once_its_port_is_free() {
    // Another program (or the previous run, still closing) holds the port when the core starts.
    let held = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = held.local_addr().unwrap();
    let bind = tokio::spawn(crate::core::transport::bind_retrying(addr, std::time::Duration::from_millis(50)));
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(!bind.is_finished(), "it keeps trying while the port is taken");
    drop(held);
    let listener = tokio::time::timeout(std::time::Duration::from_secs(3), bind).await.expect("bound once free").unwrap();
    assert_eq!(listener.local_addr().unwrap(), addr);
}

#[test]
fn windows_code_lives_under_platform() {
    // OS code sits in core/platform/<os>/ (platform::os, or a trait), so a new OS adds a folder rather than
    // branches in feature code.
    let core = std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src/core"));
    let mut mixed = Vec::new();
    let mut dirs = vec![core.clone()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(&core).unwrap().to_string_lossy().replace('\\', "/");
            if path.is_dir() {
                if name != "platform" && name != "tests" {
                    dirs.push(path);
                }
            } else if path.extension().is_some_and(|e| e == "rs")
                && branches_on_windows(&std::fs::read_to_string(&path).unwrap()) {
                    mixed.push(name);
                }
        }
    }
    assert!(mixed.is_empty(), "Windows code outside core/platform/: {mixed:?}");
}

/// Whether a `cfg(...)`, `cfg!(...)` or `cfg_attr(...)` anywhere in `src` names Windows, however it is combined.
fn branches_on_windows(src: &str) -> bool {
    let mut rest = src;
    while let Some(at) = rest.find("cfg") {
        rest = &rest[at + 3..];
        let after = rest.trim_start_matches(['!', '_', 'a', 't', 'r']);
        let Some(inner) = after.strip_prefix('(') else { continue };
        let (mut depth, mut end) = (1, inner.len());
        for (i, c) in inner.char_indices() {
            depth += match c { '(' => 1, ')' => -1, _ => 0 };
            if depth == 0 {
                end = i;
                break;
            }
        }
        let condition = &inner[..end];
        if condition.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '"').any(|w| w == "windows" || w == "\"windows\"") {
            return true;
        }
    }
    false
}

#[test]
fn a_windows_branch_is_found_however_it_is_written() {
    assert!(branches_on_windows("#[cfg(all(windows, target_arch = \"x86_64\"))]"));
    assert!(branches_on_windows("if cfg!(any(windows, unix)) {}"));
    assert!(branches_on_windows("#[cfg_attr(windows, path = \"a.rs\")]"));
    assert!(branches_on_windows("#[cfg(target_os = \"windows\")]"));
    assert!(!branches_on_windows("#[cfg(test)] fn windows_like() {}"));
    assert!(!branches_on_windows("// the windows of a car, cfg(test)"));
}

#[test]
fn the_phone_never_sees_the_private_key() {
    // The TLS key is the core's alone, sealed by the platform; no export hands it to Kotlin or Java.
    let ffi = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/ffi.rs")).unwrap();
    assert!(!ffi.contains("key_pem") && !ffi.contains("IdentityPem"), "ffi.rs exports the private key");
    for (path, src) in java_sources() {
        assert!(!src.contains("identityPem") && !src.contains("getMyKey"), "{} reads the private key", path.display());
    }
}

/// The quoted names between `start` and the next `end` in a source file.
fn quoted_names(src: &str, start: &str, end: &str) -> Vec<String> {
    let from = src.find(start).unwrap_or_else(|| panic!("{start} not found")) + start.len();
    let block = &src[from..from + src[from..].find(end).unwrap()];
    block.split(['"', '\'']).skip(1).step_by(2).map(str::to_string).collect()
}

#[test]
fn ui_feature_lists_agree() {
    // The core reports what the host lists; the page keeps only the names it knows, so a misspelt one would hide
    // its screen everywhere without a test noticing.
    let root = env!("CARGO_MANIFEST_DIR");
    let read = |path: &str| std::fs::read_to_string(format!("{root}/{path}")).unwrap();
    let known = quoted_names(&read("../src/bridge/shared.ts"), "const ALL_FEATURES: readonly LinkFeature[] = [", "]");
    let phone = quoted_names(&read("android/java/in/rodix/link/LinkRustCore.kt"), "UI_FEATURES = listOf(", ")");
    let desktop = quoted_names(&read("src/desktop.rs"), "fn desktop_ui_features", "features.into_iter()");
    assert!(known.len() > 10 && phone.len() > 5 && desktop.len() > 5, "{known:?} {phone:?} {desktop:?}");
    let unknown: Vec<_> = phone.iter().chain(&desktop).filter(|f| !known.contains(f)).collect();
    assert!(unknown.is_empty(), "not in ALL_FEATURES (src/bridge/shared.ts): {unknown:?}");
}
