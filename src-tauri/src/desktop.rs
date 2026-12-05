use std::sync::Arc;
use tokio::sync::RwLock;
use crate::core::discovery::DiscoveryManager;
use crate::core::identity::{load_or_create_identity, get_config_dir};
use crate::core::trust::TrustStore;
use crate::core::transport::DeviceManager;
use tauri::Manager;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use crate::commands::{self, AppState};

pub fn attach(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    log::info!("Starting Link device identity initialization");
    let config_dir = get_config_dir();
    let identity = match load_or_create_identity(&config_dir) {
        Ok(id) => {
            log::info!("Device identity initialized: {} ({})", id.device_name, id.device_id);
            id
        },
        Err(e) => panic!("Failed to load/create device identity: {}", e),
    };

    let trust_store = Arc::new(RwLock::new(TrustStore::new(&config_dir)));
    let discovery = Arc::new(DiscoveryManager::new(identity.clone()));
    let device_manager = match DeviceManager::new(identity.clone(), trust_store.clone(), discovery.clone(), &config_dir) {
        Ok(dm) => dm,
        Err(e) => panic!("Failed to create DeviceManager: {}", e),
    };

    let app_state = AppState {
        identity,
        trust_store,
        discovery: discovery.clone(),
        device_manager: device_manager.clone(),
    };

    // A second launch (a double click, or Explorer's Send to) hands its command line to the running copy.
    let relay = device_manager.clone();
    builder
        .plugin(tauri_plugin_single_instance::init(move |app, args, _cwd| {
            match crate::core::sendto::parse_args(&args) {
                Some((device_id, paths)) => {
                    let (manager, app) = (relay.clone(), app.clone());
                    tauri::async_runtime::spawn(crate::core::sendto::handle(manager, app, device_id, paths));
                }
                None => crate::core::sendto::show_main_window(app),
            }
        }))
        .manage(app_state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .setup(move |app| {
            device_manager.set_app_handle(app.handle().clone());
            discovery.set_app_handle(app.handle().clone());
            if !device_manager.stores.settings.lock().is_ok_and(|s| s.get_bool("visibility", false)) {
                discovery.set_visibility(false);
            }
            device_manager.start_watchers();

            // Open on Startup is on by default: turned on once, at the first run of an installed build.
            // After that the Settings toggle decides (turning it off is never undone).
            if !cfg!(debug_assertions) {
                if let Ok(mut settings) = device_manager.stores.settings.lock() {
                    if !settings.get_bool("openAtLoginInitialised", false) {
                        use tauri_plugin_autostart::ManagerExt;
                        let _ = app.autolaunch().enable();
                        settings.set_bool("openAtLoginInitialised", true);
                    }
                }
            }

            let guests = device_manager.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = guests.start_input_guest_server().await {
                    log::error!("[Link Input Guest Error]: {}", e);
                }
                if let Err(e) = guests.start_joystick_server().await {
                    log::error!("[Link Joystick Error]: {}", e);
                }
            });

            let relay = device_manager.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = relay.start_input_relay().await {
                    log::error!("[Link Input Relay Error]: {}", e);
                }
            });

            let disc = discovery.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = disc.start().await {
                    log::error!("[Link Discovery Error]: {}", e);
                } else {
                    log::info!("Discovery service active on port 1716");
                }
            });

            // Paired devices are also looked for over mDNS (core/mdns.rs); it follows the trust store and visibility.
            crate::core::mdns::start(device_manager.clone());

            // The reconnect loop needs the TLS server running first.
            let dm = device_manager.clone();
            tauri::async_runtime::spawn(async move {
                let reconnecting = dm.clone();
                match dm.start_server().await {
                    Ok(()) => {
                        reconnecting.start_reconnect_loop();
                        reconnecting.start_internet();
                    }
                    Err(e) => log::error!("[Link Transport Error]: {}", e),
                }
            });

            let show_i = MenuItem::with_id(app, "show", "Open Link", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit Link", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("Link")
                .on_menu_event(|app, event| {
                    match event.id.as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_visible().unwrap_or(false) {
                                let _ = window.set_focus();
                            } else {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;

            // The window starts hidden (tauri.conf.json). Launched at sign-in (the autostart entry passes
            // --minimized) Link stays in the tray; opened by hand it shows, maximized.
            let args: Vec<String> = std::env::args().collect();
            let at_login = args.iter().any(|a| a == "--minimized" || a == crate::core::sendto::ARG);
            if let Some((device_id, paths)) = crate::core::sendto::parse_args(&args) {
                tauri::async_runtime::spawn(crate::core::sendto::handle(device_manager.clone(), app.handle().clone(), device_id, paths));
            }
            crate::core::sendto::start_shortcut_sync(device_manager.clone());
            if let Some(window) = app.get_webview_window("main").filter(|_| !at_login) {
                let _ = window.maximize();
                let _ = window.show();
                let _ = window.set_focus();
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Link running in the tray, so devices stay connected; Quit is in
            // the tray menu.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::devices::get_identity,
            commands::devices::get_visibility,
            commands::devices::set_visibility,
            commands::devices::get_discovered_devices,
            commands::devices::get_trusted_devices,
            commands::devices::request_pairing,
            commands::devices::request_pairing_by_ip,
            commands::devices::open_pairing_window,
            commands::devices::refresh_pairing_token,
            commands::devices::close_pairing_window,
            commands::devices::accept_pairing,
            commands::devices::cancel_pairing,
            commands::devices::reject_pairing,
            commands::devices::unpair,
            commands::devices::exit_pool,
            commands::devices::open_guest_qr,
            commands::devices::refresh_guest_qr,
            commands::devices::close_guest_qr,
            commands::devices::remember_guest_scan,
            commands::devices::connect_to,
            commands::packets::set_packet_subscriptions,
            commands::devices::rename_device,
            commands::devices::rename_trusted_device,
            commands::devices::get_pool_hash,
            commands::devices::get_connected_devices,
            commands::packets::send_packet,
            commands::packets::run_speed_test,
            commands::files::fs_request,
            commands::settings::get_permissions,
            commands::settings::get_permission_setup_pending,
            commands::settings::complete_permission_setup,
            commands::settings::set_permissions,
            commands::settings::get_commands,
            commands::settings::set_command,
            commands::settings::remove_command,
            commands::settings::pick_command_file,
            commands::settings::get_tailscale_status,
            commands::settings::get_setting,
            commands::settings::get_internet_connect,
            commands::settings::set_internet_server,
            commands::settings::set_setting,
            commands::settings::get_blocklist,
            commands::settings::block_device,
            commands::settings::unblock_device,
            commands::devices::send_input_line,
            commands::devices::stop_ringing_local,
            commands::packets::broadcast_packet,
            commands::devices::resync_devices,
            commands::settings::get_open_at_login,
            commands::settings::set_open_at_login,
            commands::files::fs_read,
            commands::files::fs_download_file,
            commands::files::fs_upload_item,
            commands::files::fs_cancel_transfer,
            commands::files::fs_open_document,
            commands::files::fs_get_stream_url,
            commands::files::open_external,
            commands::files::fs_pick_save_path,
            commands::files::fs_pick_save_directory,
            commands::files::fs_pick_upload_items,
            commands::files::fs_mount_device,
            commands::guests::get_input_guest_status,
            commands::guests::kick_input_guest,
            commands::guests::join_input_guest,
            commands::guests::leave_input_guest,
            commands::guests::send_input_guest_packet,
            commands::guests::accept_input_guest,
            commands::guests::reject_input_guest,
            commands::guests::block_input_guest,
            commands::guests::get_joystick_status,
            commands::guests::check_joystick_driver,
            commands::guests::kick_joystick_controller,
            commands::guests::block_joystick_controller,
            commands::guests::accept_joystick_guest,
            commands::guests::reject_joystick_guest,
            commands::guests::block_joystick_guest,
            commands::guests::start_walkie_talkie_guest_listener,
            commands::guests::stop_walkie_talkie_guest_listener,
            commands::guests::accept_walkie_talkie_guest,
            commands::guests::reject_walkie_talkie_guest,
            commands::guests::kick_walkie_talkie_guest,
            commands::guests::block_walkie_talkie_guest,
            commands::guests::block_walkie_talkie_member,
            commands::guests::send_walkie_talkie_guest_signal,
            commands::guests::join_walkie_talkie_guest,
            commands::guests::leave_walkie_talkie_guest,
            commands::portal::pick_portal_files,
            commands::portal::pick_portal_save_dir,
            commands::portal::start_portal_receive,
            commands::portal::end_portal_receive,
            commands::portal::hold_portal_guest,
            commands::portal::accept_portal_guest,
            commands::portal::reject_portal_guest,
            commands::portal::block_portal_guest,
            commands::portal::disconnect_portal_connection,
            commands::portal::set_portal_downloads,
            commands::portal::request_portal_download,
            commands::portal::join_portal_guest,
            commands::portal::leave_portal_send,
            commands::portal::get_portal_status,
            commands::audio::get_audio_sink_devices,
            commands::audio::start_audio_sink,
            commands::audio::switch_audio_sink_device,
            commands::audio::set_audio_sink_muted,
            commands::audio::kick_audio_sink_listener,
            commands::audio::block_audio_sink_listener,
            commands::audio::accept_audio_sink_guest,
            commands::audio::reject_audio_sink_guest,
            commands::audio::block_audio_sink_guest,
            commands::audio::get_audio_sink_listeners,
            commands::audio::get_audio_sink_status,
            commands::audio::end_audio_sink,
            commands::audio::join_audio_sink_guest,
            commands::audio::join_audio_sink_paired,
            commands::audio::leave_audio_sink,
            commands::audio::join_remote_mic_guest,
            commands::audio::join_remote_mic_paired,
            commands::audio::leave_remote_mic,
            commands::audio::get_remote_mic_status,
            commands::audio::get_audio_output_devices,
            commands::audio::set_listen_output_device,
            commands::audio::set_listen_volume,
            commands::audio::query_audio_sink_sessions,
            commands::audio::query_remote_mic_sessions,
            commands::guests::send_walkie_talkie_guest_message,
            commands::files::fs_unmount_device,
            commands::files::get_recent_photos,
            commands::files::get_photo_thumbnail,
            commands::files::copy_photo_to_clipboard,
            commands::files::get_device_mount_config,
            commands::files::set_device_mount_letter,
            commands::camera::vcam_status,
            commands::camera::vcam_start,
            commands::camera::vcam_stop,
            commands::camera::vcam_native_start,
            commands::camera::vcam_native_stop,
            commands::camera::vcam_native_status,
            commands::camera::vcam_native_config,
            commands::camera::camera_preview_frame,
            commands::camera::vcam_open,
            commands::camera::vcam_connected,
            commands::camera::vcam_log,
            commands::camera::h264_status,
            commands::camera::h264_install,
            commands::files::accept_share,
            commands::files::reject_share,
            commands::files::send_files,
        ])
}
