// The commands the UI can call, one module per feature. desktop.rs lists them in tauri::generate_handler!.
// Shared here: the app state every command reads, and the native dialog helpers.

use std::sync::Arc;
use tauri::State;
use crate::core::error::{CmdResult, LinkError};
use tokio::sync::RwLock;
use crate::core::audio_sink::Service;
use crate::core::discovery::{DiscoveredPeer, DiscoveryManager};
use crate::core::identity::DeviceIdentity;
use crate::core::trust::{TrustStore, TrustedDevice};
use crate::core::plugins::runcommand::CommandEntry;
use crate::core::settings::BlockEntry;
use crate::core::transport::{DeviceManager, LINK_PORT};

// Accept, reject and block for a guest's join request; each feature module declares its own three commands.
// Defined before the modules so they can use it (a macro is visible only after its definition).
macro_rules! guest_decision {
    ($name:ident, $decision:expr) => {
        #[tauri::command]
        pub async fn $name(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
            state.device_manager.features.guests.decide(&conn_id, $decision);
            Ok(())
        }
    };
}

pub mod devices;
pub mod packets;
pub mod settings;
pub mod files;
pub mod guests;
pub mod portal;
pub mod audio;
pub mod camera;

pub struct AppState {
    pub identity: DeviceIdentity,
    pub trust_store: Arc<RwLock<TrustStore>>,
    pub discovery: Arc<DiscoveryManager>,
    pub device_manager: Arc<DeviceManager>,
}

/// A save location the user just chose in a native dialog: recorded as allowed (core/picked.rs) and
/// handed to the UI.
fn remember_pick(state: &AppState, picked: Option<std::path::PathBuf>) -> Option<String> {
    let picked = picked?;
    state.device_manager.files.picks.remember([picked.as_path()]);
    Some(picked.display().to_string())
}

/// Runs a native file dialog off the async workers. The dialog stays open until the user answers,
/// and waiting for it on a worker would hold up the transport and every other command meanwhile.
async fn on_dialog_thread<T: Send + 'static>(dialog: impl FnOnce() -> T + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(dialog).await.map_err(|e| LinkError::from(e.to_string()))
}
