// The tokens that guard Link's plain local endpoints: the browser portal's download links (plain HTTP on
// the network, so tied to the admitted browser's address too) and the phone drive's loopback API (open to
// every process on this PC, so nothing is read past the head without the token).

use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use super::helpers::TempDir;
use crate::core::discovery::DiscoveryManager;
use crate::core::identity::load_or_create_identity;
use crate::core::mount::{driver_args, read_request, token_handoff, Incoming};
use crate::core::transport::DeviceManager;
use crate::core::trust::TrustStore;

/// A connected loopback pair: (this side, the other side).
async fn pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
    let (server, _) = listener.accept().await.unwrap();
    (server, client)
}

fn manager(dir: &TempDir) -> Arc<DeviceManager> {
    let identity = load_or_create_identity(dir.path()).expect("an identity");
    let trust = Arc::new(tokio::sync::RwLock::new(TrustStore::new(dir.path())));
    let discovery = Arc::new(DiscoveryManager::new(identity.clone()));
    DeviceManager::new(identity, trust, discovery, dir.path()).expect("a device manager")
}

/// The status line the portal answers a download request with.
async fn portal_status(mgr: &DeviceManager, query: &str, from: &str) -> String {
    let (server, mut client) = pair().await;
    let head = format!("GET /download/some-file{query} HTTP/1.1\r\nHost: x\r\n\r\n");
    crate::core::portal::serve_http(mgr, server, &head, from).await;
    let mut response = String::new();
    let _ = client.read_to_string(&mut response).await;
    response.lines().next().unwrap_or_default().to_string()
}

#[tokio::test]
async fn a_portal_download_needs_the_admitted_browsers_token_from_its_own_address() {
    let dir = TempDir::new("portal-token");
    let mgr = manager(&dir);
    let token = "a".repeat(64);
    mgr.features.portal.admit_test_download("conn-1", "192.168.1.20", &token);

    // Past the gate: the file id is unknown, so "not found" rather than "forbidden".
    assert!(portal_status(&mgr, &format!("?token={token}"), "192.168.1.20").await.contains("404"));
    // Wrong token, no token, a prefix of the token, or the right token from another address.
    for (query, from) in [
        (format!("?token={}", "b".repeat(64)), "192.168.1.20"),
        (String::new(), "192.168.1.20"),
        ("?token=".to_string(), "192.168.1.20"),
        (format!("?token={}", &token[..63]), "192.168.1.20"),
        (format!("?token={token}"), "192.168.1.21"),
    ] {
        assert!(portal_status(&mgr, &query, from).await.contains("403"), "{query} from {from} must be refused");
    }
    // The token dies with the browser's session.
    mgr.features.portal.end_test_session("conn-1");
    assert!(portal_status(&mgr, &format!("?token={token}"), "192.168.1.20").await.contains("403"));
}

/// What the mount's loopback API makes of one request carrying `token_header`.
async fn mount_request(token_header: Option<&str>, length: usize) -> Option<Incoming> {
    let (server, mut client) = pair().await;
    let header = token_header.map(|t| format!("X-Link-Token: {t}\r\n")).unwrap_or_default();
    let head = format!("GET /stat?path=%2F HTTP/1.1\r\n{header}Content-Length: {length}\r\n\r\n");
    client.write_all(head.as_bytes()).await.unwrap();
    // Only a small body is ever sent; a large length must be refused before anything is read.
    client.write_all(&vec![b'x'; length.min(16)]).await.unwrap();
    read_request(&mut BufReader::new(server), "secret-token").await
}

#[tokio::test]
async fn the_mount_api_answers_only_requests_with_its_token() {
    assert!(matches!(mount_request(Some("secret-token"), 4).await, Some(Incoming::Request(_))));
    for wrong in [Some("secret-tokeN"), Some("secret"), Some(""), None] {
        assert!(matches!(mount_request(wrong, 4).await, Some(Incoming::Forbidden)), "{wrong:?} must be refused");
    }
    // The token is checked before the size, so a stranger learns nothing from either.
    assert!(matches!(mount_request(None, 64 * 1024 * 1024).await, Some(Incoming::Forbidden)));
    assert!(matches!(mount_request(Some("secret-token"), 64 * 1024 * 1024).await, Some(Incoming::TooLarge)));
}

#[test]
fn the_drive_driver_gets_its_token_on_stdin_never_on_its_command_line() {
    let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let args = driver_args("Z", "Phone", 4321);
    assert!(args.iter().all(|a| !a.contains(token)));
    assert!(args.contains(&"--api-token-stdin".to_string()));
    assert_eq!(token_handoff(token), format!("{token}\n").into_bytes());
}

/// What the portal answers a plain-HTTP request on its (HTTPS) port with.
async fn portal_redirect(request: &str) -> String {
    let (server, mut client) = pair().await;
    client.write_all(request.as_bytes()).await.unwrap();
    crate::core::portal::redirect_to_https(server).await;
    let mut response = String::new();
    let _ = client.read_to_string(&mut response).await;
    response
}

#[tokio::test]
async fn plain_http_on_the_portal_port_is_sent_to_https_and_nothing_else() {
    let response = portal_redirect("GET /download/a?token=t HTTP/1.1\r\nHost: 192.168.1.5:1716\r\n\r\n").await;
    assert!(response.starts_with("HTTP/1.1 301"), "{response}");
    assert!(response.contains("Location: https://192.168.1.5:1716/download/a?token=t\r\n"), "{response}");
    // A Host header that could inject another header, or point the browser somewhere odd, is refused.
    let response = portal_redirect("GET / HTTP/1.1\r\nHost: evil.example/\r\n\r\n").await;
    assert!(response.starts_with("HTTP/1.1 400"), "{response}");
}
