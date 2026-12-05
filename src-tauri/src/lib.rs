// Desktop runs the protocol in Rust (core/); Android runs it in the Java layer under
// src-tauri/android and reaches the renderer through the `link` mobile plugin (mobile.rs).
mod error;
#[cfg(not(target_os = "android"))]
mod commands;
#[cfg(not(target_os = "android"))]
mod core;
#[cfg(not(target_os = "android"))]
mod desktop;
#[cfg(target_os = "android")]
mod mobile;

/// Command line argument that makes this executable run as the display helper service.
pub const DISPLAY_SERVICE_ARG: &str = "--display-service";

/// Runs the Second Screen display helper service (Windows only; a no-op elsewhere).
pub fn run_display_service() {
    #[cfg(all(windows, not(target_os = "android")))]
    core::display_helper::run_service();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(
        tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
    );

    #[cfg(not(target_os = "android"))]
    let builder = desktop::attach(builder);
    #[cfg(target_os = "android")]
    let builder = mobile::attach(builder);

    builder
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
