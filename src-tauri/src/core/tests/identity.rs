// A device's identity (id, name, certificate) is created once and must never change by itself: peers pin
// the certificate, so a new one would look like an impostor. Names are filtered so they cannot break the
// wire format.

use super::helpers::TempDir;
use crate::core::identity::{filter_device_name, load_or_create_identity, save_device_name};

#[test]
fn reserved_characters_are_removed_from_names() {
    assert_eq!(filter_device_name("Sam's \"PC\": (home); [main] <1>!?.,"), "Sams PC home main 1");
}

#[test]
fn names_are_capped_at_20_characters_counting_letters_not_bytes() {
    let long = "é".repeat(40);
    let filtered = filter_device_name(&long);
    assert_eq!(filtered.chars().count(), 20);
    assert_eq!(filter_device_name("Short name"), "Short name");
}

#[test]
fn the_identity_is_created_once_and_reused() {
    let dir = TempDir::new("identity-reuse");
    let first = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).expect("created");
    let second = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).expect("loaded");
    assert!(first.device_id.len() >= 32, "device ids are long enough to be unique");
    assert_eq!(first.device_id, second.device_id);
    assert_eq!(first.cert_pem, second.cert_pem, "the certificate peers pinned must not change");
    assert_eq!(first.fingerprint, second.fingerprint);
    assert!(!first.fingerprint.is_empty());
}

#[test]
fn a_rename_is_filtered_saved_and_keeps_the_same_identity() {
    let dir = TempDir::new("identity-rename");
    let before = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    let stored = save_device_name(dir.path(), "Living room: PC!").unwrap();
    assert_eq!(stored, "Living room PC");
    let after = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    assert_eq!(after.device_name, "Living room PC");
    assert_eq!(after.device_id, before.device_id);
    assert_eq!(after.cert_pem, before.cert_pem);
}

#[test]
fn only_addresses_in_tailscales_range_count_as_remote() {
    use crate::core::identity::is_tailscale_addr;
    assert!(is_tailscale_addr("100.64.0.1"));
    assert!(is_tailscale_addr("100.127.255.254"));
    assert!(!is_tailscale_addr("100.63.255.255"), "just below the range");
    assert!(!is_tailscale_addr("100.128.0.1"), "just above the range");
    assert!(!is_tailscale_addr("192.168.1.20"));
    assert!(!is_tailscale_addr("fd7a:115c:a1e0::1"), "only IPv4 is used");
    assert!(!is_tailscale_addr("not an address"));
}


fn profile(name: &str, kind: &str) -> crate::core::identity::DeviceProfile {
    crate::core::identity::DeviceProfile { default_name: name.into(), device_type: kind.into() }
}

fn new_identity(name: &str, kind: &str) -> (TempDir, crate::core::identity::DeviceIdentity) {
    let dir = TempDir::new("identity-profile");
    let identity = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &profile(name, kind)).unwrap();
    (dir, identity)
}

#[test]
fn the_host_profile_names_and_types_a_new_identity() {
    let (_dir, identity) = new_identity("Pixel 9", "phone");
    assert_eq!(identity.device_name, "Pixel 9");
    assert_eq!(identity.device_type, "phone");
}

#[test]
fn a_default_name_that_filters_to_nothing_becomes_link_device() {
    let (dir, identity) = new_identity("?!.", "phone");
    assert_eq!(identity.device_name, "Link device");
    // A stored name that filters to nothing keeps the id and gets the same plain name.
    std::fs::write(dir.path().join("identity.json"), format!(r#"{{"deviceId":"{}","deviceName":"(;)"}}"#, identity.device_id)).unwrap();
    let again = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &profile("Pixel 9", "phone")).unwrap();
    assert_eq!(again.device_id, identity.device_id);
    assert_eq!(again.device_name, "Link device");
}

#[test]
fn a_tv_does_not_offer_flashlight_ringing_or_locate() {
    let dropped = ["link.flashlight", "link.findmydevice.request", "link.location.request"];
    let (_dir, tv) = new_identity("Living room", "tv");
    for capability in dropped {
        assert!(!tv.incoming_capabilities.iter().any(|c| c == capability), "{capability} offered by a TV");
        assert!(!tv.outgoing_capabilities.iter().any(|c| c == capability), "{capability} asked by a TV");
    }
    let (_dir, phone) = new_identity("Pixel 9", "phone");
    assert!(phone.incoming_capabilities.iter().any(|c| c == "link.flashlight"));
}

#[test]
fn ids_both_sides_generate_are_valid() {
    use crate::core::identity::is_valid_device_id;
    let (_dir, identity) = new_identity("Pixel 9", "phone");
    assert!(is_valid_device_id(&identity.device_id));
    assert!(is_valid_device_id("0123456789abcdef0123456789abcdef"));
    assert!(is_valid_device_id("a1b2c3d4-e5f6-7890-abcd-ef1234567890"), "a dashed uuid (36)");
    assert!(is_valid_device_id(&"A_".repeat(19)), "38 is the longest");
}

#[test]
fn malformed_ids_are_rejected() {
    use crate::core::identity::is_valid_device_id;
    for bad in ["", &"a".repeat(31), &"a".repeat(39), "../../../../../../../../../../etc/pass", &format!("{} ", "a".repeat(32)), &"é".repeat(32)] {
        assert!(!is_valid_device_id(bad), "{bad:?} accepted");
    }
}

#[test]
fn a_stored_identity_with_an_invalid_id_is_replaced() {
    use crate::core::identity::is_valid_device_id;
    let dir = TempDir::new("identity-bad-id");
    std::fs::write(dir.path().join("identity.json"), format!(r#"{{"deviceId":"{}","deviceName":"PC"}}"#, "!".repeat(40))).unwrap();
    let identity = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &profile("Pixel 9", "phone")).unwrap();
    assert!(is_valid_device_id(&identity.device_id));
}

// ---- this device's own addresses, ranked ----

use crate::core::identity::rank_local_ips;
use std::net::Ipv4Addr;

fn named(list: &[(&str, [u8; 4])]) -> Vec<(String, Ipv4Addr)> {
    list.iter().map(|(n, ip)| (n.to_string(), Ipv4Addr::from(*ip))).collect()
}

#[test]
fn wifi_comes_before_mobile_data() {
    let ranked = rank_local_ips(&named(&[("rmnet_data0", [10, 1, 2, 3]), ("wlan0", [192, 168, 1, 5])]));
    assert_eq!(ranked, vec![Ipv4Addr::new(192, 168, 1, 5), Ipv4Addr::new(10, 1, 2, 3)]);
}

#[test]
fn the_hotspot_subnet_comes_before_other_adapters() {
    let ranked = rank_local_ips(&named(&[("rndis0", [10, 0, 0, 2]), ("ap0", [192, 168, 43, 1])]));
    assert_eq!(ranked, vec![Ipv4Addr::new(192, 168, 43, 1), Ipv4Addr::new(10, 0, 0, 2)]);
}

#[test]
fn ethernet_ranks_with_wifi_and_ties_keep_their_order() {
    let ranked = rank_local_ips(&named(&[("tun0", [100, 64, 0, 1]), ("ETH0", [10, 0, 0, 9]), ("Wi-Fi", [192, 168, 1, 7])]));
    assert_eq!(ranked, vec![Ipv4Addr::new(10, 0, 0, 9), Ipv4Addr::new(192, 168, 1, 7), Ipv4Addr::new(100, 64, 0, 1)]);
}

#[test]
fn loopback_link_local_and_unspecified_are_dropped() {
    let ranked = rank_local_ips(&named(&[("lo", [127, 0, 0, 1]), ("wlan0", [169, 254, 3, 4]), ("x", [0, 0, 0, 0]), ("wlan1", [192, 168, 1, 2])]));
    assert_eq!(ranked, vec![Ipv4Addr::new(192, 168, 1, 2)]);
}

#[test]
fn duplicates_appear_once() {
    let ranked = rank_local_ips(&named(&[("rmnet0", [192, 168, 1, 2]), ("wlan0", [192, 168, 1, 2])]));
    assert_eq!(ranked, vec![Ipv4Addr::new(192, 168, 1, 2)]);
}

#[test]
fn a_virtual_ethernet_adapter_does_not_outrank_wifi() {
    // Windows names Hyper-V and WSL switches "vEthernet (...)"; Linux names container links "veth...".
    let ranked = rank_local_ips(&named(&[("vEthernet (WSL)", [172, 20, 0, 1]), ("veth12ab", [172, 17, 0, 1]), ("Wi-Fi", [192, 168, 1, 7])]));
    assert_eq!(ranked[0], Ipv4Addr::new(192, 168, 1, 7));
}

#[test]
fn an_unreadable_identity_file_keeps_the_id_the_certificate_was_made_for() {
    // Peers know this device by the id in its certificate; a new id beside the old certificate makes every
    // paired device see a stranger.
    let dir = TempDir::new("identity-unreadable");
    let first = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    std::fs::write(dir.path().join("identity.json"), "{ half written").unwrap();
    let again = load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    assert_eq!(again.device_id, first.device_id);
    assert_eq!(again.cert_pem, first.cert_pem);
    let stored = std::fs::read_to_string(dir.path().join("identity.json")).unwrap();
    assert!(stored.contains(&first.device_id), "the recovered id is written back");
}

#[test]
fn a_new_identity_key_can_sign_for_the_rendezvous_service() {
    // The rendezvous service checks P-256 signatures; a key library that changes its default must not change ours.
    let (_dir, identity) = new_identity("Pixel 9", "phone");
    assert!(crate::core::internet::sign(&identity.key_pem, "00ff").is_ok());
}
