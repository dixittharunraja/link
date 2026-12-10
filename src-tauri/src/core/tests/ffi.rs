use std::sync::Arc;

use crate::core::runtime::try_start_isolated;
use crate::ffi::{starts_at_boot_for, start_core_with, FfiError};

fn phone() -> crate::core::identity::DeviceProfile {
    crate::core::identity::DeviceProfile { default_name: "Pixel 9".into(), device_type: "phone".into() }
}

#[test]
fn start_core_with_a_bad_folder_returns_failed_naming_it() {
    let file = std::env::temp_dir().join(format!("link-ffi-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&file, b"x").unwrap();
    let result = start_core_with(|config| try_start_isolated(config).map(drop), super::helpers::core_config(&file, phone()));
    match result {
        Err(FfiError::Failed { reason }) => assert!(reason.contains(&file.display().to_string()), "{reason}"),
        other => panic!("expected Failed, got {other:?}"),
    }
}

#[test]
fn start_core_with_good_folders_succeeds() {
    let dir = std::env::temp_dir().join(format!("link-ffi-{}", uuid::Uuid::new_v4().simple()));
    let result = start_core_with(|config| try_start_isolated(config).map(drop), super::helpers::core_config(&dir, phone()));
    assert!(result.is_ok(), "{result:?}");
}

#[test]
fn the_phone_starts_at_boot_only_when_allowed_and_paired() {
    let dir = super::helpers::TempDir::new("ffi-boot");
    let config = super::helpers::core_config(dir.path(), phone());
    let core = try_start_isolated(config).unwrap();
    assert!(!starts_at_boot_for(&core), "nothing paired: nothing to reconnect to");
    let peer = crate::core::trust::TrustedDevice {
        device_id: "0123456789abcdef0123456789abcdef".into(),
        device_name: "PC".into(),
        cert_pem: String::new(),
        paired_at: 1,
        ip_address: None,
        tailscale_ip: None,
        device_type: None,
    };
    core.handle().block_on(async { core.trust_store.write().await.pair(peer) });
    assert!(starts_at_boot_for(&core));
    core.device_manager.stores.settings.lock().unwrap().set_bool("startAtBoot", false);
    assert!(!starts_at_boot_for(&core), "Start with the phone turned off");
}


#[test]
fn network_changed_wakes_a_parked_reconnect_loop() {
    let dir = super::helpers::TempDir::new("ffi-net");
    let config = super::helpers::core_config(dir.path(), phone());
    let core = try_start_isolated(config).unwrap();
    let redial = core.discovery.redial_signal();
    crate::ffi::network_changed_for(Some(&core), true);
    let woke = core.handle().block_on(async { tokio::time::timeout(std::time::Duration::from_millis(200), redial.notified()).await.is_ok() });
    assert!(woke, "the reconnect loop must look at the network now, not at its next wake");
    // Even if the addresses read the same afterwards (another Wi-Fi handing out the same one).
    assert!(core.discovery.take_network_news(), "the next pass counts as a network change");
    assert!(!core.discovery.take_network_news(), "once");
}

#[test]
fn an_address_refresh_wakes_the_loop_without_counting_as_a_new_network() {
    // IPv6 privacy addresses and DNS refreshes change link properties often; a full pass (backoff reset,
    // fast discovery, the remote session restarted) is only for a real switch. The address compare decides.
    let dir = super::helpers::TempDir::new("ffi-net-props");
    let config = super::helpers::core_config(dir.path(), phone());
    let core = try_start_isolated(config).unwrap();
    let redial = core.discovery.redial_signal();
    crate::ffi::network_changed_for(Some(&core), false);
    let woke = core.handle().block_on(async { tokio::time::timeout(std::time::Duration::from_millis(200), redial.notified()).await.is_ok() });
    assert!(woke);
    assert!(!core.discovery.take_network_news());
}


fn isolated(label: &str) -> (crate::core::runtime::Core, super::helpers::TempDir) {
    let dir = super::helpers::TempDir::new(label);
    let config = super::helpers::core_config(dir.path(), phone());
    (try_start_isolated(config).unwrap(), dir)
}

#[test]
fn the_paired_and_connected_lists_come_from_the_core() {
    let (core, _dir) = isolated("ffi-paired");
    let id = "0123456789abcdef0123456789abcdef";
    let peer = crate::core::trust::TrustedDevice {
        device_id: id.into(),
        device_name: "PC".into(),
        cert_pem: String::new(),
        paired_at: 7,
        ip_address: Some("10.0.0.2".into()),
        tailscale_ip: None,
        device_type: Some("desktop".into()),
    };
    core.handle().block_on(async { core.trust_store.write().await.pair(peer) });
    let paired = crate::ffi::trusted_devices_for(&core);
    assert_eq!(paired.len(), 1);
    assert_eq!((paired[0].device_id.as_str(), paired[0].device_name.as_str()), (id, "PC"));
    assert!(crate::ffi::connected_devices_for(&core).is_empty());
}

#[test]
fn the_host_can_ask_from_inside_its_callback() {
    // The peer watch's on_peer runs on one of the core's blocking threads and asks who is connected.
    let (core, _dir) = isolated("ffi-reentrant");
    let core = Arc::new(core);
    let inner = core.clone();
    let peers = core.handle().block_on(async move { tokio::task::spawn_blocking(move || crate::ffi::connected_devices_for(&inner).len()).await });
    assert_eq!(peers.ok(), Some(0), "no panic");
}

#[tokio::test]
async fn a_ui_event_from_the_phone_reaches_the_page() {
    // Kotlin/Java tell the page about the screen (insets, files shared in) through the core's event sink.
    let mut events = crate::core::events::subscribe();
    crate::ffi::emit_ui_event("system-insets".into(), r#"{"top":24}"#.into());
    crate::ffi::emit_ui_event("system-insets".into(), "not json".into());
    loop {
        let (name, body) = events.recv().await.unwrap();
        if name == "system-insets" {
            assert_eq!(body, serde_json::json!({ "top": 24 }));
            break;
        }
    }
    // The malformed one was dropped, not sent with a broken body.
    while let Ok((name, _)) = events.try_recv() {
        assert_ne!(name, "system-insets");
    }
}
