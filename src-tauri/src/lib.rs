// The protocol core (core/) runs on every platform. The page reaches it through the commands in commands/,
// registered by desktop.rs on a PC and mobile.rs on Android; on Android, LinkRustCore starts the core through
// ffi.rs and the Kotlin adapters answer its platform calls.
mod error;
mod commands;
mod core;
mod ffi;

uniffi::setup_scaffolding!();
#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

/// Command line argument that makes this executable run as the display helper service.
pub const DISPLAY_SERVICE_ARG: &str = "--display-service";

/// Runs the Second Screen display helper service (Windows only; a no-op elsewhere).
pub fn run_display_service() {
    #[cfg(windows)]
    core::platform::windows::display::run_service();
}

/// Hands the core's runtime to Tauri, so commands and the core share one runtime. Once per process: on Android
/// the activity can be recreated (a rotation) and Tauri runs again in the same process, and setting Tauri's
/// runtime a second time panics. Must run before anything else touches Tauri. Without a core, Tauri keeps its own.
pub(crate) fn adopt_core_runtime() {
    static ADOPTED: std::sync::Once = std::sync::Once::new();
    if let Some(core) = core::runtime::get() {
        ADOPTED.call_once(|| tauri::async_runtime::set(core.handle()));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // On Android the activity started the core (LinkRustCore) before Tauri; the desktop starts it here.
    #[cfg(desktop)]
    let core = desktop::start_core();
    adopt_core_runtime();
    let builder = tauri::Builder::default();
    // On Android the core logs to logcat itself (ffi.rs); a second logger cannot be installed.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build());

    #[cfg(desktop)]
    let builder = desktop::attach(builder, core);
    #[cfg(mobile)]
    let builder = mobile::attach(builder);

    builder
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
