// The phone hears devices come and go (its share shortcuts list them: LinkProcess). Calls reach the host in the
// order the events happened, one at a time on a blocking thread; a host that throws is logged, never allowed to
// take the core down.

use std::sync::{Arc, Weak};

use tokio::sync::broadcast::error::RecvError;

use crate::core::platform::PeerWatch;
use crate::core::transport::DeviceManager;

/// Watches the core's connect, pairing and disconnect events until aborted.
pub(crate) fn start(manager: Weak<DeviceManager>, host: Arc<dyn PeerWatch>) -> tokio::task::AbortHandle {
    let mut events = crate::core::events::subscribe();
    tokio::spawn(async move {
        loop {
            let news: Vec<(String, bool)> = match events.recv().await {
                Ok((event, payload)) => {
                    // A pairing finished on a live connection is a connect: the device was not paired when it
                    // connected.
                    let connected = match event.as_str() {
                        "device-connected" | "pairing-successful" => true,
                        "device-disconnected" => false,
                        _ => continue,
                    };
                    let Some(id) = payload.get("deviceId").and_then(|v| v.as_str()) else { continue };
                    vec![(id.to_string(), connected)]
                }
                // Events were missed: tell it who is connected now, so what it shows is right again.
                Err(RecvError::Lagged(missed)) => {
                    log::warn!("The phone missed {missed} core events; resyncing its peers");
                    let Some(manager) = manager.upgrade() else { return };
                    manager.connected_peers().await.iter().filter_map(|p| p["deviceId"].as_str()).map(|id| (id.to_string(), true)).collect()
                }
                Err(RecvError::Closed) => return,
            };
            for (id, connected) in news {
                let host = host.clone();
                if crate::core::platform::blocking(move || host.on_peer(id, connected)).await.is_none() {
                    log::error!("The phone's handler failed for a device {}", if connected { "connecting" } else { "leaving" });
                }
            }
        }
    })
    .abort_handle()
}
