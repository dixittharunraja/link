// Two in-process devices talking over loopback TLS, through the real handle_connection: who is trusted
// (the certificate, not the claimed id), what a pinned certificate mismatch does, and pairing v2 end to
// end, including the refusals an older Link or a device in the middle meets.
//
// The raw peers below speak the wire by hand (identity, then link.pair packets) so a test can send what a
// real device never would. Each raw peer connects from its own 127.0.0.x address, because the pair-request
// rate limit is per address and global to the process.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::net::{TcpListener, TcpSocket, TcpStream};

use super::helpers::{eventually, listen, node, sees, trusted_record, Node};
use crate::core::packet::{LinkPacket, PacketStreamReader, PACKET_TYPE_IDENTITY, PACKET_TYPE_PAIR};
use crate::core::pairing::{pair_commitment, PAIR_VERSION_MISMATCH_MESSAGE};

type Tls<S> = tokio_rustls::TlsStream<S>;

/// A peer driven by hand over TLS, presenting `cert_of`'s certificate.
struct RawPeer {
    reader: ReadHalf<Tls<TcpStream>>,
    writer: WriteHalf<Tls<TcpStream>>,
    packets: PacketStreamReader,
    queue: std::collections::VecDeque<LinkPacket>,
}

impl RawPeer {
    async fn dial(cert_of: &Node, claimed_id: &str, port: u16, source: [u8; 4]) -> Self {
        let socket = TcpSocket::new_v4().unwrap();
        socket.bind((std::net::Ipv4Addr::from(source), 0).into()).expect("bind a loopback source address");
        let stream = socket.connect(([127, 0, 0, 1], port).into()).await.unwrap();
        let name = rustls::pki_types::ServerName::try_from("link.local").unwrap();
        let tls = cert_of.mgr.tls_connector().connect(name, stream).await.expect("TLS handshake");
        Self::start(Tls::Client(tls), claimed_id).await
    }

    async fn start(tls: Tls<TcpStream>, claimed_id: &str) -> Self {
        let (reader, writer) = tokio::io::split(tls);
        let mut peer = Self { reader, writer, packets: PacketStreamReader::new(), queue: Default::default() };
        peer.send(PACKET_TYPE_IDENTITY, json!({ "deviceId": claimed_id, "deviceName": "Raw peer", "deviceType": "phone" })).await;
        peer
    }

    async fn send(&mut self, packet_type: &str, body: Value) {
        let bytes = LinkPacket::new(packet_type, body).serialize().unwrap();
        self.writer.write_all(&bytes).await.unwrap();
        self.writer.flush().await.unwrap();
    }

    /// The next link.pair packet, or None when none comes in time or the connection closes.
    async fn next_pair(&mut self, wait: Duration) -> Option<Value> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            while let Some(pkt) = self.queue.pop_front() {
                if pkt.packet_type == PACKET_TYPE_PAIR {
                    return Some(pkt.body);
                }
            }
            let mut buf = [0u8; 16 * 1024];
            match tokio::time::timeout_at(deadline, self.reader.read(&mut buf)).await {
                Ok(Ok(n)) if n > 0 => self.queue.extend(self.packets.push(&buf[..n])),
                _ => return None,
            }
        }
    }

    /// Whether the other side closed the connection within `wait`.
    async fn closed_within(&mut self, wait: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + wait;
        let mut buf = [0u8; 16 * 1024];
        loop {
            match tokio::time::timeout_at(deadline, self.reader.read(&mut buf)).await {
                Ok(Ok(0)) | Ok(Err(_)) => return true,
                Ok(Ok(_)) => continue,
                Err(_) => return false,
            }
        }
    }
}

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

#[tokio::test]
async fn two_devices_connect_and_know_each_other_by_certificate_but_untrusted() {
    let (a, b) = (node("tls-a1"), node("tls-b1"));
    let port = listen(&b.mgr).await;
    a.mgr.connect_to("127.0.0.1", port).await.unwrap();
    assert!(eventually(|| async { sees(&b.mgr, &a.identity.device_id).await.is_some() }).await, "B sees A");
    assert!(eventually(|| async { sees(&a.mgr, &b.identity.device_id).await.is_some() }).await, "A sees B");
    assert_eq!(sees(&b.mgr, &a.identity.device_id).await, Some(false), "not paired, so not trusted");
    let held = b.mgr.net.active_peers.read().await.get(&a.identity.device_id).map(|p| p.cert_pem.clone()).unwrap();
    assert_eq!(crate::core::identity::compute_cert_fingerprint(&held), a.identity.fingerprint, "the session holds the certificate from the handshake");
}

#[tokio::test]
async fn a_paired_device_presenting_its_pinned_certificate_is_trusted() {
    let (a, b) = (node("tls-a2"), node("tls-b2"));
    b.mgr.stores.trust_store.write().await.pair(trusted_record(&a.identity));
    let port = listen(&b.mgr).await;
    a.mgr.connect_to("127.0.0.1", port).await.unwrap();
    assert!(eventually(|| async { sees(&b.mgr, &a.identity.device_id).await == Some(true) }).await);
}

#[tokio::test]
async fn a_device_claiming_a_paired_id_with_another_certificate_is_refused() {
    let (b, paired, impostor) = (node("tls-b3"), node("tls-p3"), node("tls-i3"));
    b.mgr.stores.trust_store.write().await.pair(trusted_record(&paired.identity));
    let port = listen(&b.mgr).await;
    // The impostor holds its own key but claims the paired device's id.
    let mut raw = RawPeer::dial(&impostor, &paired.identity.device_id, port, [127, 0, 0, 13]).await;
    assert!(raw.closed_within(Duration::from_secs(5)).await, "the connection is closed");
    assert_eq!(sees(&b.mgr, &paired.identity.device_id).await, None, "and never becomes a session");
    assert!(b.mgr.stores.trust_store.read().await.is_paired(&paired.identity.device_id), "the real pairing is untouched");
}

#[tokio::test]
async fn a_connection_without_a_client_certificate_is_dropped() {
    #[derive(Debug)]
    struct AnyServer;
    impl rustls::client::danger::ServerCertVerifier for AnyServer {
        fn verify_server_cert(&self, _: &rustls::pki_types::CertificateDer<'_>, _: &[rustls::pki_types::CertificateDer<'_>], _: &rustls::pki_types::ServerName<'_>, _: &[u8], _: rustls::pki_types::UnixTime) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
            Ok(rustls::client::danger::ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(&self, _: &[u8], _: &rustls::pki_types::CertificateDer<'_>, _: &rustls::DigitallySignedStruct) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
        }
        fn verify_tls13_signature(&self, _: &[u8], _: &rustls::pki_types::CertificateDer<'_>, _: &rustls::DigitallySignedStruct) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
        }
        fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
            crate::core::transport::tls::crypto_provider().signature_verification_algorithms.supported_schemes()
        }
    }
    let b = node("tls-b4");
    let port = listen(&b.mgr).await;
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(crate::core::transport::tls::crypto_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AnyServer))
        .with_no_client_auth();
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let name = rustls::pki_types::ServerName::try_from("link.local").unwrap();
    let tls = tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, stream).await.unwrap();
    let mut raw = RawPeer::start(Tls::Client(tls), "anonymous-device-0123456789abcdef").await;
    assert!(raw.closed_within(Duration::from_secs(5)).await, "no certificate, no session");
    assert_eq!(sees(&b.mgr, "anonymous-device-0123456789abcdef").await, None);
}

#[tokio::test]
async fn pairing_v2_end_to_end_makes_both_sides_trust_each_other() {
    let (a, b) = (node("tls-a5"), node("tls-b5"));
    let port = listen(&b.mgr).await;
    a.mgr.connect_to("127.0.0.1", port).await.unwrap();
    assert!(eventually(|| async { sees(&a.mgr, &b.identity.device_id).await.is_some() && sees(&b.mgr, &a.identity.device_id).await.is_some() }).await);

    let code = a.mgr.request_pairing(&b.identity.device_id).await.expect("a code once B's nonce is in");
    assert_eq!(code.len(), 8);
    // B prompts only after the reveal checked out.
    assert!(eventually(|| async {
        b.mgr.net.active_peers.read().await.get(&a.identity.device_id).is_some_and(|p| p.incoming_pairing.as_ref().is_some_and(|i| i.is_revealed()))
    }).await, "B holds a revealed request");
    b.mgr.accept_pairing(&a.identity.device_id).await.unwrap();

    assert!(eventually(|| async { a.mgr.stores.trust_store.read().await.is_paired(&b.identity.device_id) }).await, "A trusts B");
    assert!(b.mgr.stores.trust_store.read().await.is_paired(&a.identity.device_id), "B trusts A");
    assert_eq!(sees(&a.mgr, &b.identity.device_id).await, Some(true));
    assert_eq!(sees(&b.mgr, &a.identity.device_id).await, Some(true));
}

#[tokio::test]
async fn an_older_requester_gets_a_version_refusal_and_no_prompt() {
    let (b, old) = (node("tls-b6"), node("tls-o6"));
    let port = listen(&b.mgr).await;
    let mut raw = RawPeer::dial(&old, &old.identity.device_id, port, [127, 0, 0, 16]).await;
    raw.send(PACKET_TYPE_PAIR, json!({ "pair": true, "timestamp": now_secs() - 30 })).await;
    let answer = raw.next_pair(Duration::from_secs(5)).await.expect("an answer, not silence");
    assert_eq!(answer, json!({ "pair": false, "error": "version" }));
    assert!(b.mgr.net.active_peers.read().await.get(&old.identity.device_id).is_some_and(|p| p.incoming_pairing.is_none()));
    assert!(b.mgr.accept_pairing(&old.identity.device_id).await.is_err(), "nothing to accept");
}

#[tokio::test]
async fn a_wrong_reveal_is_refused_and_cannot_be_accepted() {
    let (b, mitm) = (node("tls-b7"), node("tls-m7"));
    let port = listen(&b.mgr).await;
    let mut raw = RawPeer::dial(&mitm, &mitm.identity.device_id, port, [127, 0, 0, 17]).await;
    raw.send(PACKET_TYPE_PAIR, json!({ "pair": true, "timestamp": now_secs() - 40, "v": 2, "commit": pair_commitment(&[0x11; 32]) })).await;
    let nonce = raw.next_pair(Duration::from_secs(5)).await.expect("B's nonce");
    assert_eq!(nonce["pairNonce"].as_str().map(str::len), Some(64));
    // Accepting before the reveal is not possible: the user has not seen a code yet.
    assert!(b.mgr.accept_pairing(&mitm.identity.device_id).await.is_err());
    // Having seen N_s, the middle device reveals a nonce other than the one it committed to.
    raw.send(PACKET_TYPE_PAIR, json!({ "pairReveal": "33".repeat(32) })).await;
    assert_eq!(raw.next_pair(Duration::from_secs(5)).await, Some(json!({ "pair": false })));
    assert!(b.mgr.accept_pairing(&mitm.identity.device_id).await.is_err());
    // And the right nonce afterwards is too late: the request is gone.
    raw.send(PACKET_TYPE_PAIR, json!({ "pairReveal": "11".repeat(32) })).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(b.mgr.accept_pairing(&mitm.identity.device_id).await.is_err());
    assert!(!b.mgr.stores.trust_store.read().await.is_paired(&mitm.identity.device_id));
}

#[tokio::test]
async fn a_resent_request_gets_the_same_nonce_and_a_replayed_reveal_changes_nothing() {
    let (b, r) = (node("tls-b8"), node("tls-r8"));
    let port = listen(&b.mgr).await;
    let mut raw = RawPeer::dial(&r, &r.identity.device_id, port, [127, 0, 0, 18]).await;
    let request = json!({ "pair": true, "timestamp": now_secs() - 50, "v": 2, "commit": pair_commitment(&[0x11; 32]) });
    raw.send(PACKET_TYPE_PAIR, request.clone()).await;
    let first = raw.next_pair(Duration::from_secs(5)).await.unwrap();
    raw.send(PACKET_TYPE_PAIR, request).await;
    let second = raw.next_pair(Duration::from_secs(5)).await.unwrap();
    assert_eq!(first, second, "a repeat is answered with the same nonce, not a new exchange");
    raw.send(PACKET_TYPE_PAIR, json!({ "pairReveal": "11".repeat(32) })).await;
    assert!(eventually(|| async {
        b.mgr.net.active_peers.read().await.get(&r.identity.device_id).is_some_and(|p| p.incoming_pairing.as_ref().is_some_and(|i| i.is_revealed()))
    }).await);
    // A second (wrong) reveal is ignored: the request stays acceptable and nothing is sent back.
    raw.send(PACKET_TYPE_PAIR, json!({ "pairReveal": "33".repeat(32) })).await;
    assert_eq!(raw.next_pair(Duration::from_millis(300)).await, None);
    b.mgr.accept_pairing(&r.identity.device_id).await.unwrap();
    assert_eq!(raw.next_pair(Duration::from_secs(5)).await, Some(json!({ "pair": true })));
    assert!(b.mgr.stores.trust_store.read().await.is_paired(&r.identity.device_id));
}

#[tokio::test]
async fn an_unsolicited_accept_does_not_make_a_device_trusted() {
    let (b, r) = (node("tls-b9"), node("tls-r9"));
    let port = listen(&b.mgr).await;
    let mut raw = RawPeer::dial(&r, &r.identity.device_id, port, [127, 0, 0, 19]).await;
    raw.send(PACKET_TYPE_PAIR, json!({ "pair": true })).await;
    raw.send(PACKET_TYPE_PAIR, json!({ "pairNonce": "22".repeat(32) })).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(sees(&b.mgr, &r.identity.device_id).await, Some(false));
    assert!(!b.mgr.stores.trust_store.read().await.is_paired(&r.identity.device_id));
}

/// A raw peer that A dials: it answers the TLS handshake as a server.
async fn raw_listener(cert_of: &Node) -> (u16, tokio::sync::oneshot::Receiver<RawPeer>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (acceptor, id) = (cert_of.mgr.tls_acceptor(), cert_of.identity.device_id.clone());
    let (tx, rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let tls = acceptor.accept(stream).await.unwrap();
        let _ = tx.send(RawPeer::start(Tls::Server(tls), &id).await);
    });
    (port, rx)
}

#[tokio::test]
async fn an_older_responder_that_accepts_without_a_nonce_is_refused_with_an_update_message() {
    let (a, old) = (node("tls-a10"), node("tls-o10"));
    let (port, raw) = raw_listener(&old).await;
    a.mgr.connect_to("127.0.0.1", port).await.unwrap();
    let mut raw = raw.await.unwrap();
    assert!(eventually(|| async { sees(&a.mgr, &old.identity.device_id).await.is_some() }).await);
    let mgr = a.mgr.clone();
    let id = old.identity.device_id.clone();
    let request = tokio::spawn(async move { mgr.request_pairing(&id).await });
    let sent = raw.next_pair(Duration::from_secs(5)).await.expect("the request");
    assert_eq!(sent["v"], json!(2));
    assert!(sent["commit"].as_str().is_some_and(|c| c.len() == 64));
    // An older Link shows its own (v1) prompt and the user accepts.
    raw.send(PACKET_TYPE_PAIR, json!({ "pair": true })).await;
    let refused = request.await.unwrap().unwrap_err();
    assert_eq!(refused.code, crate::core::error::ErrorCode::Version);
    assert_eq!(refused.message, PAIR_VERSION_MISMATCH_MESSAGE);
    let told = raw.next_pair(Duration::from_secs(5)).await.expect("told to let go");
    assert_eq!(told["unpair"], json!(true));
    assert!(!a.mgr.stores.trust_store.read().await.is_paired(&old.identity.device_id));
}

#[tokio::test]
async fn an_older_responder_that_never_answers_ends_in_a_clear_error_not_a_hang() {
    let (a, old) = (node("tls-a11"), node("tls-o11"));
    let (port, raw) = raw_listener(&old).await;
    a.mgr.connect_to("127.0.0.1", port).await.unwrap();
    let mut raw = raw.await.unwrap();
    assert!(eventually(|| async { sees(&a.mgr, &old.identity.device_id).await.is_some() }).await);
    let started = std::time::Instant::now();
    let result = a.mgr.request_pairing(&old.identity.device_id).await;
    assert!(result.as_ref().is_err_and(|e| e.code == crate::core::error::ErrorCode::Version && e.message.contains("up to date")), "{result:?}");
    assert!(started.elapsed() < Duration::from_secs(15));
    // A late accept after that is ignored.
    let _ = raw.next_pair(Duration::from_millis(100)).await;
    raw.send(PACKET_TYPE_PAIR, json!({ "pair": true })).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!a.mgr.stores.trust_store.read().await.is_paired(&old.identity.device_id));
}

#[tokio::test]
async fn a_stalled_connection_does_not_hold_the_paired_device_out_of_a_payload_port() {
    let (server, peer, stranger) = (node("tls-s12"), node("tls-p12"), node("tls-x12"));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let acceptor = server.mgr.tls_acceptor();
    let pinned = peer.identity.fingerprint.clone();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    let accept = tokio::spawn(async move { crate::core::pinned_accept::accept_pinned(&listener, &acceptor, &pinned, deadline).await.is_some() });

    // Connects and never says a word, then a stranger with a valid handshake but the wrong certificate.
    let _staller = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let name = rustls::pki_types::ServerName::try_from("link.local").unwrap();
    let _wrong = stranger.mgr.tls_connector().connect(name.clone(), TcpStream::connect(("127.0.0.1", port)).await.unwrap()).await;
    let started = std::time::Instant::now();
    let _right = peer.mgr.tls_connector().connect(name, TcpStream::connect(("127.0.0.1", port)).await.unwrap()).await.unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(5), accept).await.expect("accepted in time").unwrap(), "the pinned peer is accepted");
    assert!(started.elapsed() < Duration::from_secs(5), "well before the stalled handshake's own timeout");
}

/// One loopback TLS session from `client` to `server`, as (client's guest code, server's guest code).
async fn guest_codes(client: &Node, server: &Node) -> (String, String) {
    use crate::core::guest::session_guest_code;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let acceptor = server.mgr.tls_acceptor();
    let accepted = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let tls = acceptor.accept(stream).await.unwrap();
        session_guest_code(tls.get_ref().1).expect("an exported code once the handshake is done")
    });
    let name = rustls::pki_types::ServerName::try_from("link.local").unwrap();
    let tls = client.mgr.tls_connector().connect(name, TcpStream::connect(("127.0.0.1", port)).await.unwrap()).await.unwrap();
    let mine = session_guest_code(tls.get_ref().1).expect("an exported code once the handshake is done");
    (mine, accepted.await.unwrap())
}

#[tokio::test]
async fn both_ends_of_a_guest_session_show_the_same_code_and_a_relay_cannot_match_them() {
    let (guest, host, middle) = (node("tls-g13"), node("tls-h13"), node("tls-m13"));
    let (guest_side, host_side) = guest_codes(&guest, &host).await;
    assert_eq!(guest_side, host_side, "one session, one code");
    assert_eq!(guest_side.len(), 8);
    assert!(guest_side.chars().all(|c| c.is_ascii_digit() || c.is_ascii_uppercase()));

    // A device in the middle holds two sessions, one with each side: what each screen shows comes from a
    // different session, so the two codes differ even though the same certificates are involved.
    let (guest_sees, _) = guest_codes(&guest, &middle).await;
    let (_, host_sees) = guest_codes(&middle, &host).await;
    assert_ne!(guest_sees, host_sees);
    // Even a fresh session between the same two devices has a code of its own.
    assert_ne!(guest_codes(&guest, &host).await.0, guest_side);
}

#[tokio::test]
async fn an_identity_packet_with_a_malformed_id_is_refused() {
    let (a, b) = (node("tls-badid-a"), node("tls-badid-b"));
    let port = listen(&b.mgr).await;
    // The id keys the trust store, the permissions file and file names: path characters never get that far.
    let bad = format!("../../{}", "x".repeat(30));
    let mut raw = RawPeer::dial(&a, &bad, port, [127, 0, 0, 1]).await;
    assert!(raw.closed_within(Duration::from_secs(5)).await, "a malformed id ends the connection");
    assert_eq!(sees(&b.mgr, &bad).await, None);
}

#[tokio::test]
async fn a_payload_server_that_never_answers_times_out() {
    let a = node("payload-silent");
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    // Accepts and then says nothing: no TLS handshake ever comes.
    tokio::spawn(async move {
        let _held = listener.accept().await;
        tokio::time::sleep(Duration::from_secs(30)).await;
    });
    let connector = a.mgr.tls_connector();
    let attempt = crate::core::share::connect_pinned(&connector, ([127, 0, 0, 1], port).into(), "00", Duration::from_millis(200));
    let result = tokio::time::timeout(Duration::from_secs(5), attempt).await;
    assert!(matches!(result, Ok(Err(_))), "an error within the timeout, not a hang");
}

#[tokio::test]
async fn the_payload_client_refuses_a_server_with_another_certificate() {
    let (a, b, c) = (node("payload-a"), node("payload-b"), node("payload-c"));
    let port = listen(&b.mgr).await;
    // A pinned C, but B answers.
    let result = crate::core::share::connect_pinned(&a.mgr.tls_connector(), ([127, 0, 0, 1], port).into(), &c.identity.fingerprint, Duration::from_secs(5)).await;
    assert!(result.is_err());
    let ok = crate::core::share::connect_pinned(&a.mgr.tls_connector(), ([127, 0, 0, 1], port).into(), &b.identity.fingerprint, Duration::from_secs(5)).await;
    assert!(ok.is_ok(), "the pinned server is accepted");
}

#[tokio::test]
async fn refused_pair_requests_do_not_use_up_the_qr_token() {
    let (b, x, y) = (node("adm-b"), node("adm-x"), node("adm-y"));
    b.mgr.discovery.set_visibility(false);
    let token = b.mgr.open_pairing_window();
    let port = listen(&b.mgr).await;
    let request = |timestamp: i64| json!({ "pair": true, "v": 2, "commit": pair_commitment(&[0x11; 32]), "timestamp": timestamp, "token": token });

    let mut raw = RawPeer::dial(&x, &x.identity.device_id, port, [127, 0, 0, 31]).await;
    // A stale timestamp, an older protocol, and a replayed timestamp: each refused, each carrying the token.
    raw.send(PACKET_TYPE_PAIR, request(now_secs() - 600)).await;
    assert_eq!(raw.next_pair(Duration::from_secs(5)).await, Some(json!({ "pair": false })), "stale");
    raw.send(PACKET_TYPE_PAIR, json!({ "pair": true, "timestamp": now_secs(), "token": token })).await;
    assert_eq!(raw.next_pair(Duration::from_secs(5)).await, Some(json!({ "pair": false, "error": "version" })), "old");
    // Then the address runs into the rate limit.
    for _ in 0..6 {
        raw.send(PACKET_TYPE_PAIR, request(now_secs() - 700)).await;
        let _ = raw.next_pair(Duration::from_secs(5)).await;
    }

    let still = b.mgr.pairing.pairing_window.lock().unwrap().current_token(std::time::Instant::now());
    assert_eq!(still.as_deref(), Some(token.as_str()), "no refused request used the token");
    // And the token still admits a real request from another device.
    let mut real = RawPeer::dial(&y, &y.identity.device_id, port, [127, 0, 0, 32]).await;
    // Its own timestamp: the replay guard rightly refuses one another certificate already used.
    real.send(PACKET_TYPE_PAIR, request(now_secs() - 5)).await;
    let answer = real.next_pair(Duration::from_secs(5)).await.expect("an answer");
    assert!(answer.get("nonce").is_some() || answer.get("pairNonce").is_some(), "admitted: {answer}");
}

#[test]
fn the_rate_limiter_keeps_its_memory_bounded() {
    let limiter = crate::core::ratelimit::PromptLimiter::new(5, Duration::from_secs(60));
    let now = std::time::Instant::now();
    // A flood of addresses within one window (easy with IPv6): every entry is fresh, so pruning stale ones
    // is not enough.
    for i in 0..10_000 {
        limiter.allow(&format!("10.0.{}.{}", i / 256, i % 256), now);
    }
    assert!(limiter.len() <= 256, "kept {}", limiter.len());
}
