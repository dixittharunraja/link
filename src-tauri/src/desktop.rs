use std::sync::Arc;
use crate::core::identity::get_config_dir;
use crate::core::runtime::{self, Core, CoreConfig};
use tauri::Manager;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use crate::commands::{self, AppState};
use crate::core::events::EventSink;

/// The desktop app as the core's host: events go to the window, notifications to the system.
struct TauriSink(tauri::AppHandle);

impl EventSink for TauriSink {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        use tauri::Emitter;
        let _ = self.0.emit(event, payload);
    }

    fn notify(&self, title: &str, body: &str) {
        use tauri_plugin_notification::NotificationExt;
        let _ = self.0.notification().builder().title(title).body(body).show();
    }

    fn show_main_window(&self) {
        show_main_window(&self.0);
    }

    fn resource_dir(&self) -> Option<std::path::PathBuf> {
        self.0.path().resource_dir().ok()
    }
}

/// Brings the main window to the front (a second launch without a "Send to" request, an incoming share).
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Starts the core, before anything else touches Tauri (lib.rs then hands its runtime to Tauri). A core
/// that cannot start (its data folder unusable) ends the app.
pub fn start_core() -> &'static Core {
    let platform = crate::core::platform::os::desktop_platform(&get_config_dir());
    let ui_features = desktop_ui_features(&platform);
    let config = CoreConfig {
        data_dir: get_config_dir(),
        keys: crate::core::platform::os::desktop_keys(),
        device: desktop_profile(),
        network: Arc::new(crate::core::platform::NoNetwork),
        platform: crate::core::platform::Platform {
            save_dir: crate::core::picked::default_download_dir(),
            cache_dir: dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("Link"),
            ui_features,
            ..platform
        },
    };
    
    (match runtime::start(config) {
        Ok(core) => core,
        Err(e) => {
            // The log plugin attaches its logger only in Tauri's setup, which has not run yet, and an
            // installed build has no console: the reason goes to the log file and a message box itself.
            let message = format!("Link could not start: {}", e.message);
            if let Some(dir) = dirs::data_local_dir() {
                let _ = record_startup_failure(&dir.join("in.rodix.link").join("logs"), &message);
            }
            crate::core::platform::os::show_fatal(&message);
            std::process::exit(1);
        }
    }) as _
}

/// A new identity is named after the computer.
fn desktop_profile() -> crate::core::identity::DeviceProfile {
    let default_name = whoami::fallible::hostname().unwrap_or_else(|_| "Windows PC".to_string());
    crate::core::identity::DeviceProfile { default_name, device_type: "desktop".into() }
}

/// Appends a line to Link.log, where tauri-plugin-log writes once it is attached.
fn record_startup_failure(log_dir: &std::path::Path, message: &str) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::create_dir_all(log_dir)?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(log_dir.join("Link.log"))?;
    writeln!(file, "[ERROR] {}", message)
}

pub fn attach(builder: tauri::Builder<tauri::Wry>, core: &'static Core) -> tauri::Builder<tauri::Wry> {
    let device_manager = core.device_manager.clone();
    let app_state = AppState::from_core(Some(core)).expect("the core is given");

    // A second launch (a double click, or Explorer's Send to) hands its command line to the running copy.
    let relay = device_manager.clone();
    builder
        .plugin(tauri_plugin_single_instance::init(move |app, args, _cwd| {
            match crate::core::sendto::parse_args(&args) {
                Some((device_id, paths)) => {
                    tauri::async_runtime::spawn(crate::core::sendto::handle(relay.clone(), device_id, paths));
                }
                None => show_main_window(app),
            }
        }))
        .manage(app_state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .setup(move |app| {
            crate::core::events::set_sink(Some(Arc::new(TauriSink(app.handle().clone()))));
            core.start_services();

            // Open on Startup is on by default: turned on once, at the first run of an installed build.
            // After that the Settings toggle decides (turning it off is never undone).
            if !cfg!(debug_assertions)
                && let Ok(mut settings) = device_manager.stores.settings.lock()
                    && !settings.get_bool("openAtLoginInitialised", false) {
                        use tauri_plugin_autostart::ManagerExt;
                        let _ = app.autolaunch().enable();
                        settings.set_bool("openAtLoginInitialised", true);
                    }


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
                tauri::async_runtime::spawn(crate::core::sendto::handle(device_manager.clone(), device_id, paths));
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
        .invoke_handler(crate::commands::link_commands![
            commands::settings::get_commands,
            commands::settings::set_command,
            commands::settings::remove_command,
            commands::settings::pick_command_file,
            commands::files::fs_mount_device,
            commands::guests::get_joystick_status,
            commands::guests::check_joystick_driver,
            commands::guests::kick_joystick_controller,
            commands::guests::block_joystick_controller,
            commands::guests::accept_joystick_guest,
            commands::guests::reject_joystick_guest,
            commands::guests::block_joystick_guest,
            commands::files::fs_unmount_device,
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
        ])
}

/// The optional screens a desktop has (the UI's LinkFeature names): the common ones, and those its drivers and
/// the H.264 component make possible.
fn desktop_ui_features(platform: &crate::core::platform::Platform) -> Vec<String> {
    let mut features = vec!["recentPhotos", "shareOffers", "commands", "remoteMicListen", "audioDevices", "localOutputs", "portalSaveDir", "openAtLogin"];
    if platform.drivers.camera.supported() {
        features.push("virtualCamera");
    }
    if crate::core::platform::os::OPENH264.is_some() {
        features.push("h264");
    }
    if platform.drivers.drive.supported() {
        features.push("driveMount");
    }
    if crate::core::platform::os::HOSTS_GAMEPADS {
        features.push("joystickHost");
    }
    features.into_iter().map(String::from).collect()
}

#[cfg(test)]
mod tests {
    use super::record_startup_failure;

    #[test]
    fn a_core_that_cannot_start_leaves_its_reason_in_the_log_file() {
        let dir = std::env::temp_dir().join(format!("link-startup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        record_startup_failure(&dir, "Link could not use its data folder X: denied").unwrap();
        record_startup_failure(&dir, "second").unwrap();
        let log = std::fs::read_to_string(dir.join("Link.log")).unwrap();
        assert!(log.contains("Link could not use its data folder X: denied"));
        assert!(log.contains("second"), "appends, never overwrites the existing log");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
