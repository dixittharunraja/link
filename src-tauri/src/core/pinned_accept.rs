// Accepting a paired device's payload connection (share, speed test) on a port that is open to the network.
//
// The port is announced to one paired device over the control channel, but anyone on the network can connect
// to it first. Handshakes therefore run side by side, each with its own deadline, and the first connection
// that presents the expected pinned certificate wins; a stranger who connects and stalls cannot hold the real
// peer out, and at most MAX_PENDING handshakes run at once so a flood cannot pile them up.

use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::server::TlsStream;
use tokio_rustls::TlsAcceptor;

const MAX_PENDING: usize = 8;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// The first connection to `listener` whose TLS client certificate has SHA-256 `pinned` (lowercase hex),
/// or None once `deadline` passes.
pub(crate) async fn accept_pinned(listener: &TcpListener, acceptor: &TlsAcceptor, pinned: &str, deadline: tokio::time::Instant) -> Option<TlsStream<TcpStream>> {
    let (won_tx, mut won_rx) = tokio::sync::mpsc::channel(1);
    let mut handshakes = tokio::task::JoinSet::new();
    let winner = loop {
        tokio::select! {
            accepted = tokio::time::timeout_at(deadline, listener.accept()) => {
                let Ok(Ok((stream, _))) = accepted else { break None };
                while handshakes.try_join_next().is_some() {}
                if handshakes.len() >= MAX_PENDING {
                    continue; // dropped; the real peer is already among those being checked or retries
                }
                let _ = stream.set_nodelay(true);
                let (acceptor, pinned, won_tx) = (acceptor.clone(), pinned.to_string(), won_tx.clone());
                handshakes.spawn(async move {
                    let Ok(Ok(tls)) = tokio::time::timeout(HANDSHAKE_TIMEOUT, acceptor.accept(stream)).await else { return };
                    let presented = tls.get_ref().1.peer_certificates().and_then(|c| c.first()).map(|c| hex::encode(Sha256::digest(c.as_ref())));
                    if presented.as_deref() == Some(pinned.as_str()) {
                        let _ = won_tx.try_send(tls);
                    }
                });
            }
            Some(tls) = won_rx.recv() => break Some(tls),
        }
    };
    handshakes.abort_all();
    winner
}
