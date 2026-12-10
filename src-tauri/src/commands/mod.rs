// The commands the UI can call, one module per feature, registered through link_commands! (below).
// Shared here: the app state every command reads, and the native dialog helpers.

use std::sync::Arc;
use tauri::State;
use crate::core::error::{CmdResult, LinkError};
use tokio::sync::RwLock;
use crate::core::audio_sink::Service;
use crate::core::discovery::{DiscoveredPeer, DiscoveryManager};
use crate::core::identity::DeviceIdentity;
use crate::core::trust::{TrustStore, TrustedDevice};
#[cfg(desktop)]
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
pub mod settings;
pub mod packets;
pub mod files;
pub mod guests;
pub mod input;
pub mod portal;
pub mod audio;
pub mod screen_host;
// The virtual webcam: only a PC has one.
#[cfg(desktop)]
pub mod camera;
pub mod phone;

pub struct AppState {
    pub identity: DeviceIdentity,
    pub trust_store: Arc<RwLock<TrustStore>>,
    pub discovery: Arc<DiscoveryManager>,
    pub device_manager: Arc<DeviceManager>,
}

impl AppState {
    /// The state commands read, from the running core; an error when there is none (on Android, a core that
    /// failed to start), so a command fails instead of the app.
    pub fn from_core(core: Option<&crate::core::runtime::Core>) -> Result<Self, LinkError> {
        let core = core.ok_or_else(|| LinkError::from("Link's core is not running.".to_string()))?;
        Ok(Self {
            identity: core.identity.clone(),
            trust_store: core.trust_store.clone(),
            discovery: core.discovery.clone(),
            device_manager: core.device_manager.clone(),
        })
    }
}

/// A save location the user just chose in a native dialog: recorded as allowed (core/picked.rs) and
/// handed to the UI.
#[cfg(desktop)]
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

/// The invoke handler: the commands every Link app registers, plus the ones the caller lists (desktop.rs adds
/// the PC-only ones; a phone registers just these). One list, so a shared command cannot be left off one app.
macro_rules! link_commands {
    ($($own:tt)*) => {
        tauri::generate_handler![
            crate::commands::devices::get_identity,
            crate::commands::devices::app_features,
            crate::commands::phone::check_permissions,
            crate::commands::phone::request_permissions,
            crate::commands::phone::check_notification_access,
            crate::commands::phone::request_notification_access,
            crate::commands::phone::check_all_files_access,
            crate::commands::phone::request_all_files_access,
            crate::commands::phone::check_dnd_permission,
            crate::commands::phone::request_dnd_permission,
            crate::commands::phone::is_battery_optimization_ignored,
            crate::commands::phone::request_ignore_battery_optimizations,
            crate::commands::phone::check_accessibility,
            crate::commands::phone::request_accessibility,
            crate::commands::phone::get_location_access,
            crate::commands::phone::minimize_app,
            crate::commands::phone::scan_qr,
            crate::commands::phone::open_app_settings,
            crate::commands::phone::set_immersive_mode,
            crate::commands::phone::set_system_gesture_exclusion,
            crate::commands::phone::get_system_insets,
            crate::commands::phone::take_pending_shared_files,
            crate::commands::devices::rename_device,
            crate::commands::devices::get_trusted_devices,
            crate::commands::devices::rename_trusted_device,
            crate::commands::devices::get_visibility,
            crate::commands::devices::set_visibility,
            crate::commands::devices::get_discovered_devices,
            crate::commands::devices::connect_to,
            crate::commands::devices::request_pairing,
            crate::commands::devices::request_pairing_by_ip,
            crate::commands::devices::open_pairing_window,
            crate::commands::devices::refresh_pairing_token,
            crate::commands::devices::close_pairing_window,
            crate::commands::devices::open_guest_qr,
            crate::commands::devices::refresh_guest_qr,
            crate::commands::devices::close_guest_qr,
            crate::commands::devices::remember_guest_scan,
            crate::commands::devices::accept_pairing,
            crate::commands::devices::cancel_pairing,
            crate::commands::devices::reject_pairing,
            crate::commands::devices::unpair,
            crate::commands::devices::exit_pool,
            crate::commands::devices::get_connected_devices,
            crate::commands::devices::resync_devices,
            crate::commands::settings::get_blocklist,
            crate::commands::settings::block_device,
            crate::commands::settings::unblock_device,
            crate::commands::settings::get_permissions,
            crate::commands::settings::set_permissions,
            crate::commands::settings::get_permission_setup_pending,
            crate::commands::settings::complete_permission_setup,
            crate::commands::settings::get_internet_connect,
            crate::commands::settings::set_internet_server,
            crate::commands::settings::get_tailscale_status,
            crate::commands::settings::get_setting,
            crate::commands::settings::set_setting,
            crate::commands::settings::get_open_at_login,
            crate::commands::settings::set_open_at_login,
            crate::commands::files::fs_request,
            crate::commands::files::fs_read,
            crate::commands::files::fs_download_file,
            crate::commands::files::fs_upload_item,
            crate::commands::files::fs_cancel_transfer,
            crate::commands::files::fs_open_document,
            crate::commands::files::fs_get_stream_url,
            crate::commands::files::open_external,
            crate::commands::files::fs_pick_save_path,
            crate::commands::files::fs_pick_save_directory,
            crate::commands::files::fs_pick_upload_items,
            crate::commands::files::get_recent_photos,
            crate::commands::files::get_photo_thumbnail,
            crate::commands::files::send_files,
            crate::commands::files::accept_share,
            crate::commands::files::reject_share,
            crate::commands::portal::pick_portal_files,
            crate::commands::portal::pick_portal_save_dir,
            crate::commands::portal::start_portal_receive,
            crate::commands::portal::end_portal_receive,
            crate::commands::portal::hold_portal_guest,
            crate::commands::packets::set_packet_subscriptions,
            crate::commands::packets::send_packet,
            crate::commands::packets::run_speed_test,
            crate::commands::devices::stop_ringing_local,
            crate::commands::devices::send_input_line,
            crate::commands::input::check_overlay_permission,
            crate::commands::input::request_overlay_permission,
            crate::commands::guests::get_input_guest_status,
            crate::commands::guests::kick_input_guest,
            crate::commands::guests::join_input_guest,
            crate::commands::guests::leave_input_guest,
            crate::commands::guests::send_input_guest_packet,
            crate::commands::guests::accept_input_guest,
            crate::commands::guests::reject_input_guest,
            crate::commands::guests::block_input_guest,
            crate::commands::audio::accept_audio_sink_guest,
            crate::commands::screen_host::host_camera,
            crate::commands::screen_host::host_screen,
            crate::commands::screen_host::stop_screen_host,
            crate::commands::audio::accept_remote_mic_guest,
            crate::commands::audio::block_audio_sink_guest,
            crate::commands::audio::block_audio_sink_listener,
            crate::commands::audio::block_remote_mic_guest,
            crate::commands::audio::block_remote_mic_listener,
            crate::commands::audio::end_audio_sink,
            crate::commands::audio::end_remote_mic,
            crate::commands::audio::get_audio_output_devices,
            crate::commands::audio::get_audio_sink_devices,
            crate::commands::audio::get_audio_sink_listeners,
            crate::commands::audio::get_audio_sink_status,
            crate::commands::audio::get_local_outputs,
            crate::commands::audio::set_local_output,
            crate::commands::audio::stop_local_outputs,
            crate::commands::audio::get_remote_mic_listeners,
            crate::commands::audio::get_remote_mic_status,
            crate::commands::audio::join_audio_sink_guest,
            crate::commands::audio::join_audio_sink_paired,
            crate::commands::audio::join_remote_mic_guest,
            crate::commands::audio::join_remote_mic_paired,
            crate::commands::audio::kick_audio_sink_listener,
            crate::commands::audio::kick_remote_mic_listener,
            crate::commands::audio::leave_audio_sink,
            crate::commands::audio::leave_remote_mic,
            crate::commands::audio::query_audio_sink_sessions,
            crate::commands::audio::query_remote_mic_sessions,
            crate::commands::audio::reject_audio_sink_guest,
            crate::commands::audio::reject_remote_mic_guest,
            crate::commands::audio::set_audio_sink_muted,
            crate::commands::audio::set_listen_output_device,
            crate::commands::audio::set_listen_volume,
            crate::commands::audio::set_remote_mic_muted,
            crate::commands::audio::start_audio_sink,
            crate::commands::audio::start_remote_mic,
            crate::commands::audio::switch_audio_sink_device,
            crate::commands::guests::accept_walkie_talkie_guest,
            crate::commands::guests::block_walkie_talkie_guest,
            crate::commands::guests::block_walkie_talkie_member,
            crate::commands::guests::join_walkie_talkie_guest,
            crate::commands::guests::kick_walkie_talkie_guest,
            crate::commands::guests::leave_walkie_talkie_guest,
            crate::commands::guests::reject_walkie_talkie_guest,
            crate::commands::guests::send_walkie_talkie_guest_message,
            crate::commands::guests::send_walkie_talkie_guest_signal,
            crate::commands::guests::start_walkie_talkie_guest_listener,
            crate::commands::guests::stop_walkie_talkie_guest_listener,
            crate::commands::packets::broadcast_packet,
            crate::commands::guests::send_joystick_hello,
            crate::commands::guests::send_joystick_bye,
            crate::commands::guests::send_joystick_state,
            crate::commands::guests::vibrate,
            crate::commands::portal::accept_portal_guest,
            crate::commands::portal::reject_portal_guest,
            crate::commands::portal::block_portal_guest,
            crate::commands::portal::disconnect_portal_connection,
            crate::commands::portal::set_portal_downloads,
            crate::commands::portal::request_portal_download,
            crate::commands::portal::join_portal_guest,
            crate::commands::portal::leave_portal_send,
            crate::commands::portal::get_portal_status,
            $($own)*
        ]
    };
}
pub(crate) use link_commands;

#[cfg(test)]
mod tests {
    #[test]
    fn a_command_without_a_core_reports_an_error() {
        let Err(e) = super::AppState::from_core(None) else { panic!("state without a core") };
        assert!(e.message.contains("not running"), "{}", e.message);
    }
}
