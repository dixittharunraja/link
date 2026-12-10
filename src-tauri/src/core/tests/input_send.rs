// The phone (or PC) as the sending end of input: a paired device is sent input sealed with the token it
// issued; a host joined as an input guest, addressed by its address, with the token it admitted us with.

use std::sync::Arc;

use serde_json::json;

use super::helpers::TempDir;
use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;

const PC: &str = "pc-inputsend-0123456789abcdef0123";
const PC_IP: &str = "192.168.1.50";

async fn manager(label: &str) -> (Arc<DeviceManager>, TempDir) {
    let dir = TempDir::new(label);
    (super::helpers::manager_in(dir.path()), dir)
}

#[tokio::test]
async fn a_joined_guest_host_is_sent_input_with_its_admitted_token() {
    let (mgr, _dir) = manager("send-guest").await;
    mgr.admit_guest_session(PC_IP, "guest-token");
    let (ip, token) = mgr.input_target(PC_IP).await.expect("the admitted host");
    assert_eq!((ip.to_string(), token.as_str()), (format!("{PC_IP}:1717"), "guest-token"));
    let (ip, _) = mgr.input_target(&format!("{PC_IP}:1749")).await.expect("an address with its port");
    assert_eq!(ip.to_string(), format!("{PC_IP}:1717"), "the relay's own port");
}

#[tokio::test]
async fn after_leaving_a_guest_host_no_token_is_used() {
    let (mgr, _dir) = manager("send-left").await;
    mgr.admit_guest_session(PC_IP, "guest-token");
    mgr.leave_input_guest().await;
    assert!(mgr.input_target(PC_IP).await.is_err());
    assert!(mgr.input_target("10.9.9.9").await.is_err(), "a host never joined");
}

#[tokio::test]
async fn a_paired_device_uses_its_own_token_even_when_also_a_guest_host() {
    let (mgr, _dir) = manager("send-paired").await;
    mgr.insert_test_peer(PC, PC_IP).await;
    mgr.handle_host_packet(PC, &LinkPacket::new("link.input.token", json!({ "token": "paired-token" }))).await;
    mgr.admit_guest_session(PC_IP, "guest-token");
    let (_, token) = mgr.input_target(PC).await.expect("the paired device");
    assert_eq!(token, "paired-token");
}
