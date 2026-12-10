// The internet tunnel between two in-process devices (core/internet/tunnel.rs): the control connection
// and each feature's channels run through one WebRTC peer connection over loopback, with the SDP passed
// directly instead of through the rendezvous service.

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::helpers::{eventually, listen, node, trusted_record, Node};
use crate::core::internet::{is_tunnel_addr, Service};

/// Two paired devices joined by an in-process tunnel, a dialling b.
pub(super) async fn linked(label: &str) -> (Node, Node) {
    let (a, b) = (node(&format!("{label}-a")), node(&format!("{label}-b")));
    a.mgr.stores.trust_store.write().await.pair(trusted_record(&b.identity));
    b.mgr.stores.trust_store.write().await.pair(trusted_record(&a.identity));
    let port = listen(&b.mgr).await;
    b.mgr.net.internet.set_local_port_for_test(None, port);
    crate::core::internet::link_in_process(&a.mgr, &b.mgr).await.expect("the tunnel opens");
    let (a_id, b_id) = (a.identity.device_id.clone(), b.identity.device_id.clone());
    assert!(eventually(|| async { a.mgr.net.active_peers.read().await.get(&b_id).is_some_and(|p| p.trusted && is_tunnel_addr(&p.ip)) }).await, "a has b through the tunnel");
    assert!(eventually(|| async { b.mgr.net.active_peers.read().await.get(&a_id).is_some_and(|p| p.trusted) }).await, "b has a");
    (a, b)
}

/// An echo server on a free loopback port; returns the port and a counter of accepted connections.
async fn echo_server() -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let accepted = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = accepted.clone();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            tokio::spawn(async move {
                let (mut r, mut w) = socket.split();
                let _ = tokio::io::copy(&mut r, &mut w).await;
            });
        }
    });
    (port, accepted)
}

#[tokio::test]
async fn two_cores_link_through_an_in_process_tunnel() {
    let (a, b) = linked("tunnel-link").await;
    let at = a.mgr.endpoint(&b.identity.device_id, Service::Files).await.expect("an endpoint through the tunnel");
    assert!(at.ip().is_loopback());
    assert_ne!(at.port(), Service::Files.port(), "a forwarder of its own, not this device's file server");
}

#[tokio::test]
async fn a_stream_through_the_tunnel_reaches_the_service() {
    let (a, b) = linked("tunnel-stream").await;
    let (port, _) = echo_server().await;
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Files), port);
    let at = a.mgr.endpoint(&b.identity.device_id, Service::Files).await.unwrap();
    let mut socket = TcpStream::connect(at).await.unwrap();
    let sent: Vec<u8> = (0..1024 * 1024).map(|i| (i % 251) as u8).collect();
    let (mut r, mut w) = socket.split();
    let write = async {
        w.write_all(&sent).await.unwrap();
    };
    let read = async {
        let mut got = vec![0u8; sent.len()];
        r.read_exact(&mut got).await.unwrap();
        got
    };
    let (_, got) = tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(write, read) }).await.expect("echoed in time");
    assert!(got == sent, "the same megabyte comes back");
}

#[tokio::test]
async fn an_unlisted_channel_is_closed_unanswered() {
    let (a, b) = linked("tunnel-unlisted").await;
    let (port, accepted) = echo_server().await;
    for service in Service::ALL {
        b.mgr.net.internet.set_local_port_for_test(Some(service), port);
    }
    let closed = crate::core::internet::open_raw_channel_for_test(&a.mgr, &b.identity.device_id, "s:22").await;
    assert!(closed, "the channel is closed by the other end");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(accepted.load(std::sync::atomic::Ordering::SeqCst), 0, "nothing was connected to");
}

#[tokio::test]
async fn the_endpoint_follows_the_route() {
    let (a, b) = linked("tunnel-route").await;
    let b_id = b.identity.device_id.clone();
    let at = a.mgr.endpoint(&b_id, Service::Files).await.unwrap();
    crate::core::internet::close_tunnel_for_test(&b.mgr, &a.identity.device_id).await;
    assert!(eventually(|| async { a.mgr.endpoint(&b_id, Service::Files).await.is_none() }).await, "no endpoint once the tunnel is gone");
    assert!(TcpStream::connect(at).await.is_err(), "the old forwarder is closed");
}

#[tokio::test]
async fn a_lan_peer_is_reached_at_its_own_address() {
    let dir = super::helpers::TempDir::new("tunnel-lan");
    let mgr = super::helpers::manager_in(dir.path());
    let _rx = super::helpers::connect(&mgr, "lan-device", "10.0.0.5").await;
    if let Some(p) = mgr.net.active_peers.write().await.get_mut("lan-device") {
        p.trusted = true;
    }
    assert_eq!(mgr.endpoint("lan-device", Service::Files).await, Some("10.0.0.5:1741".parse().unwrap()));
    assert_eq!(mgr.endpoint("unknown", Service::Files).await, None);
}

#[tokio::test]
async fn files_list_and_read_through_the_tunnel() {
    let (a, b) = linked("tunnel-files").await;
    let shared = super::helpers::TempDir::new("tunnel-files-shared");
    let big: Vec<u8> = (0..4 * 1024 * 1024 + 1).map(|i| (i % 253) as u8).collect();
    std::fs::write(shared.path().join("big.bin"), &big).unwrap();
    let root = crate::core::platform::StorageRoot { path: shared.path().display().to_string(), label: "Internal storage".into(), total_bytes: 0, free_bytes: 0 };
    let storage = std::sync::Arc::new(super::helpers::RecordingStorage { roots: vec![root], ..Default::default() });
    b.mgr.set_platform(crate::core::platform::Platform { storage, ..crate::core::platform::Platform::default() });
    super::helpers::allow(&b.mgr, &a.identity.device_id, "fileaccess", true);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Files), listener.local_addr().unwrap().port());
    crate::core::fs_server::serve_on(b.mgr.clone(), listener);

    let b_id = b.identity.device_id.clone();
    let path = shared.path().join("big.bin").display().to_string();
    let listing = a.mgr.fs_request(&b_id, "readdir", serde_json::json!({ "path": shared.path().display().to_string(), "offset": 0, "limit": 50 })).await.expect("a listing through the tunnel");
    assert!(listing.to_string().contains("big.bin"), "{listing}");
    let mut got = Vec::new();
    while got.len() < big.len() {
        let reply = a.mgr.fs_request_data(&b_id, true, "read", serde_json::json!({ "path": path, "offset": got.len(), "length": 4 * 1024 * 1024 })).await.expect("a read");
        let data = reply.data.expect("bytes");
        assert!(!data.is_empty());
        got.extend(data);
    }
    assert!(got == big, "the whole file, byte for byte");
}

#[tokio::test]
async fn a_one_shot_listener_is_reached_only_while_it_is_offered() {
    // Transfers and the speed test serve each payload once, on a random port.
    let (a, b) = linked("tunnel-one-shot").await;
    let (port, _) = echo_server().await;
    let b_id = b.identity.device_id.clone();
    let offer = b.mgr.offer_one_shot(port);
    let addr = a.mgr.one_shot_endpoint(&b_id, port).await.expect("a door to b's listener");
    assert_ne!(addr.port(), port, "through the tunnel, not straight to the port");
    let mut socket = TcpStream::connect(addr).await.unwrap();
    socket.write_all(b"payload").await.unwrap();
    let mut echoed = [0u8; 7];
    tokio::time::timeout(Duration::from_secs(10), socket.read_exact(&mut echoed)).await.expect("an echo").unwrap();
    assert_eq!(&echoed, b"payload");
    drop(offer);
    assert!(crate::core::internet::open_raw_channel_for_test(&a.mgr, &b_id, &format!("o:{port}")).await, "a port no longer offered is closed");
}

#[tokio::test]
async fn input_reaches_the_paired_device_through_the_tunnel() {
    let (a, b) = linked("tunnel-input").await;
    let controls = std::sync::Arc::new(super::helpers::RecordingControls::default());
    b.mgr.set_platform(crate::core::platform::Platform { controls: controls.clone(), ..crate::core::platform::Platform::default() });
    super::helpers::allow(&b.mgr, &a.identity.device_id, "remoteinput", true);
    let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    b.mgr.net.internet.set_local_port_for_test(Some(Service::InputRelay), socket.local_addr().unwrap().port());
    b.mgr.serve_input_relay(socket);

    let b_id = b.identity.device_id.clone();
    assert!(eventually(|| async { a.mgr.input_target(&b_id).await.is_ok() }).await, "b sent a its input token");
    assert!(
        eventually(|| async {
            let _ = a.mgr.send_input_line(&b_id, "move 3 4").await;
            !controls.events.lock().unwrap().is_empty()
        })
        .await,
        "a's line moved b's pointer"
    );
}

#[tokio::test]
async fn a_tunnel_restarts_ice_and_keeps_its_channels() {
    // A network change restarts ICE on the kept connection; the sessions running through it carry on.
    let (a, b) = linked("tunnel-restart").await;
    let (port, _) = echo_server().await;
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Portal), port);
    let b_id = b.identity.device_id.clone();
    let mut socket = TcpStream::connect(a.mgr.endpoint(&b_id, Service::Portal).await.unwrap()).await.unwrap();
    let mut echoed = [0u8; 6];
    socket.write_all(b"before").await.unwrap();
    socket.read_exact(&mut echoed).await.unwrap();

    // Both sides see their network change at once: one restarts, the other answers.
    let a_id = a.identity.device_id.clone();
    let (on_a, on_b) = tokio::join!(crate::core::internet::restart_tunnel_for_test(&a.mgr, &b_id), crate::core::internet::restart_tunnel_for_test(&b.mgr, &a_id));
    let (on_a, on_b) = (on_a.expect("a restarts or leaves it to b"), on_b.expect("b restarts or leaves it to a"));
    assert!(on_a != on_b, "exactly one side offered the restart");

    socket.write_all(b"after!").await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), socket.read_exact(&mut echoed)).await.expect("an echo after the restart").unwrap();
    assert_eq!(&echoed, b"after!");
    assert!(a.mgr.net.active_peers.read().await.contains_key(&b_id), "still connected");
}

#[tokio::test]
async fn a_stalled_reader_holds_the_sender_back() {
    // A service that stops reading must slow the sender down, not let it queue the whole file in memory.
    let (a, b) = linked("tunnel-backpressure").await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Portal), listener.local_addr().unwrap().port());
    tokio::spawn(async move {
        let held = listener.accept().await;
        tokio::time::sleep(Duration::from_secs(60)).await;
        drop(held);
    });
    let mut socket = TcpStream::connect(a.mgr.endpoint(&b.identity.device_id, Service::Portal).await.unwrap()).await.unwrap();
    let chunk = vec![0u8; 1024 * 1024];
    let mut sent = 0usize;
    let _ = tokio::time::timeout(Duration::from_secs(2), async {
        while socket.write_all(&chunk).await.is_ok() {
            sent += chunk.len();
        }
    })
    .await;
    assert!(sent < 64 * 1024 * 1024, "{} MiB went into a tunnel nobody reads", sent >> 20);
}

#[tokio::test]
async fn joystick_state_reaches_the_host_through_the_tunnel() {
    let (phone, host) = linked("tunnel-joystick").await;
    let (pads, received) = crate::core::plugins::gamepad::Gamepads::recording();
    host.mgr.use_test_pads(pads);
    super::helpers::allow(&host.mgr, &phone.identity.device_id, "joystick", true);
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    host.mgr.serve_joystick_on(port).await.expect("the host listens");
    host.mgr.net.internet.set_local_port_for_test(Some(Service::Joystick), port);
    let relay = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    host.mgr.net.internet.set_local_port_for_test(Some(Service::InputRelay), relay.local_addr().unwrap().port());
    host.mgr.serve_input_relay(relay);

    phone.mgr.join_joystick(&host.identity.device_id, "My Phone").await.unwrap();
    assert!(eventually(|| async { phone.mgr.joystick_client_token().is_some() }).await, "admitted without a PIN, as a paired device");
    let mut seen = Vec::new();
    for _ in 0..250 {
        let _ = phone.mgr.send_joystick_line("js 10 -20 30 -40 50 60 7").await;
        seen.extend(received.try_iter());
        if seen.iter().any(|c| matches!(c, crate::core::plugins::gamepad::Command::Report { lx: 10, .. })) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the state never reached a pad: {seen:?}");
}

#[test]
fn two_controllers_at_one_address_keep_their_own_pads() {
    // Two paired phones reached over the internet both show at the tunnel's address.
    let dir = super::helpers::TempDir::new("tunnel-two-pads");
    let mgr = super::helpers::manager_in(dir.path());
    mgr.join_test_controller("127.0.0.1", "token-one", Some("phone-one"));
    mgr.join_test_controller("127.0.0.1", "token-two", Some("phone-two"));
    let tokens = mgr.joystick_tokens();
    assert!(tokens.contains(&"token-one".to_string()) && tokens.contains(&"token-two".to_string()), "{tokens:?}");
}

#[tokio::test]
async fn an_old_connection_ending_leaves_the_rejoined_controller_plugged_in() {
    // A phone that rejoins (new tunnel, new socket) replaces its controller before the old socket closes.
    let dir = super::helpers::TempDir::new("tunnel-rejoin-pad");
    let mgr = super::helpers::manager_in(dir.path());
    mgr.join_test_controller("127.0.0.1", "old-token", Some("phone"));
    mgr.join_test_controller("127.0.0.1", "new-token", Some("phone"));
    mgr.joystick_left("phone", "old-token").await;
    assert_eq!(mgr.joystick_tokens(), vec!["new-token".to_string()]);
}

#[tokio::test]
async fn blocking_one_device_reached_over_the_internet_blocks_only_that_device() {
    // Every device reached over the internet shows at the tunnel's address, so the address is never blocked.
    let dir = super::helpers::TempDir::new("tunnel-block");
    let mgr = super::helpers::manager_in(dir.path());
    let _a = mgr.insert_test_peer("phone-a", "127.0.0.1").await;
    let _b = mgr.insert_test_peer("phone-b", "127.0.0.1").await;
    mgr.block_guest_device("phone-a", "Phone A").await;
    assert!(mgr.is_blocked("phone-a"));
    assert!(!mgr.is_blocked("127.0.0.1"), "the tunnel's address is everyone's");
    mgr.block_guest("127.0.0.1", Some("A guest")).await;
    assert!(!mgr.is_blocked("phone-b") && !mgr.is_blocked("127.0.0.1"), "a guest at the tunnel's address is not anyone in particular");
}

#[tokio::test]
async fn a_second_tunnel_to_the_same_device_leaves_one_that_works() {
    // Both devices dial at once: two tunnels open, the transport keeps one session and drops the other.
    let (a, b) = linked("tunnel-twice").await;
    let _ = crate::core::internet::link_in_process(&a.mgr, &b.mgr).await;
    let (port, _) = echo_server().await;
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Portal), port);
    let b_id = b.identity.device_id.clone();
    tokio::time::sleep(Duration::from_secs(2)).await;
    let reached = async {
        let mut socket = TcpStream::connect(a.mgr.endpoint(&b_id, Service::Portal).await?).await.ok()?;
        socket.write_all(b"twice").await.ok()?;
        let mut echoed = [0u8; 5];
        tokio::time::timeout(Duration::from_secs(5), socket.read_exact(&mut echoed)).await.ok()?.ok()?;
        Some(echoed)
    };
    assert_eq!(reached.await.as_ref().map(|e| &e[..]), Some(&b"twice"[..]), "b's service is reached through the tunnel that stayed");
}

#[tokio::test]
async fn the_file_client_refuses_a_server_that_is_not_the_paired_device() {
    // Whoever relays the tunnel could answer the file channel itself: the server's certificate must be the device's.
    let (a, b) = linked("tunnel-files-pin").await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Files), listener.local_addr().unwrap().port());
    crate::core::fs_server::serve_on(b.mgr.clone(), listener);
    let addr = a.mgr.endpoint(&b.identity.device_id, Service::Files).await.unwrap();
    assert!(crate::core::fs_client::FsClient::connect(addr, &a.mgr, &"0".repeat(64)).await.is_err(), "a certificate other than the pinned one");
    let (_, pinned) = a.mgr.peer_endpoint(&b.identity.device_id).await.unwrap();
    crate::core::fs_client::FsClient::connect(addr, &a.mgr, &pinned).await.expect("the device's own");
}

#[tokio::test]
async fn a_stream_opened_right_after_another_closed_works() {
    // A closed channel's stream id is reused for the next one; a late close from the other end must not land on it.
    let (a, b) = linked("tunnel-reopen").await;
    let (port, _) = echo_server().await;
    b.mgr.net.internet.set_local_port_for_test(Some(Service::Portal), port);
    let addr = a.mgr.endpoint(&b.identity.device_id, Service::Portal).await.unwrap();
    for round in 0..5u8 {
        let mut socket = TcpStream::connect(addr).await.unwrap();
        socket.write_all(&[round; 4]).await.unwrap();
        let mut echoed = [0u8; 4];
        tokio::time::timeout(Duration::from_secs(5), socket.read_exact(&mut echoed)).await.expect("an echo").unwrap_or_else(|e| panic!("round {round}: {e}"));
        assert_eq!(echoed, [round; 4]);
    }
}

#[tokio::test]
async fn the_speed_test_runs_through_the_tunnel() {
    let (a, b) = linked("tunnel-speed").await;
    let started = std::time::Instant::now();
    let result = a.mgr.run_speed_test(&b.identity.device_id).await.expect("a speed test through the tunnel");
    eprintln!("SPEED {} in {:?}", serde_json::to_string(&result).unwrap(), started.elapsed());
}
