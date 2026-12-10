// The phone's connection to a PC's file server (core/fs_client.rs) must give up quickly when the PC
// does not answer, so the file list shows an error instead of loading for minutes.

use std::time::Duration;

use super::helpers::{manager_in, TempDir};
use crate::core::fs_client::{FsClient, CONNECT_TIMEOUT};

#[tokio::test]
async fn a_silent_server_fails_the_connection_instead_of_hanging() {
    let dir = TempDir::new("fs-silent");
    let manager = manager_in(dir.path());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    // Accepts, then never says a word: no TLS handshake ever comes back.
    let _held = tokio::spawn(async move {
        let (_socket, _) = listener.accept().await.unwrap();
        std::future::pending::<()>().await;
    });
    let started = std::time::Instant::now();
    let Err(e) = FsClient::connect(([127, 0, 0, 1], port).into(), &manager, "").await else { panic!("connected to a silent server") };
    assert!(e.message.contains("No answer"), "{}", e.message);
    assert!(started.elapsed() <= CONNECT_TIMEOUT + Duration::from_secs(1));
}
