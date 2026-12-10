// The phone's own settings screens and window, for the page: runtime permissions, the special-access pages
// (notification listener, all-files access, Do Not Disturb, battery optimisation, accessibility), location access,
// immersive mode, the system bars, files shared in. They need the Android activity, so on a phone they are the
// Tauri plugin's (LinkPlugin.kt); a desktop answers what is true there: granted, nothing to do.

use super::*;
use serde_json::{Value, json};

/// What a desktop answers for each phone call: everything is granted, nothing needs doing.
#[cfg(any(desktop, test))]
fn desktop_answer(method: &str) -> CmdResult<Value> {
    Ok(match method {
        "checkNotificationAccess" | "checkAllFilesAccess" | "checkAccessibility" => json!({ "enabled": true }),
        "checkDndPermission" => json!({ "granted": true }),
        "isBatteryOptimizationIgnored" => json!({ "isIgnoring": true }),
        "checkPermissions" => json!({}),
        "getSystemInsets" => json!({ "top": 0, "right": 0, "bottom": 0, "left": 0 }),
        "takePendingSharedFiles" => json!({ "uris": [] }),
        // A PC has no system scanner: the page scans with its own camera view.
        "scanQr" => json!({ "unavailable": true }),
        "getLocationAccess" => {
            return Err(LinkError::new(crate::error::ErrorCode::Unsupported, "Location sharing is only available on Android."));
        }
        _ => Value::Null,
    })
}

/// One phone call: the plugin's method on Android, the desktop's answer elsewhere.
#[cfg(mobile)]
async fn phone(app: &tauri::AppHandle, method: &str, args: Value) -> CmdResult<Value> {
    crate::mobile::call_plugin(app, method, args).await
}

#[cfg(desktop)]
async fn phone(_app: &tauri::AppHandle, method: &str, _args: Value) -> CmdResult<Value> {
    desktop_answer(method)
}

// One Tauri command per phone call, each named after it (snake_case), taking the named arguments.
macro_rules! phone_commands {
    ($($name:ident => $method:literal $(, $arg:ident: $ty:ty)*;)*) => {$(
        #[tauri::command]
        pub async fn $name(app: tauri::AppHandle $(, $arg: $ty)*) -> CmdResult<Value> {
            phone(&app, $method, json!({ $(stringify!($arg): $arg),* })).await
        }
    )*};
}

phone_commands! {
    check_permissions => "checkPermissions";
    request_permissions => "requestPermissions", permissions: Vec<String>;
    check_notification_access => "checkNotificationAccess";
    request_notification_access => "requestNotificationAccess";
    check_all_files_access => "checkAllFilesAccess";
    request_all_files_access => "requestAllFilesAccess";
    check_dnd_permission => "checkDndPermission";
    request_dnd_permission => "requestDndPermission";
    is_battery_optimization_ignored => "isBatteryOptimizationIgnored";
    request_ignore_battery_optimizations => "requestIgnoreBatteryOptimizations";
    check_accessibility => "checkAccessibility";
    request_accessibility => "requestAccessibility";
    get_location_access => "getLocationAccess";
    minimize_app => "minimizeApp";
    open_app_settings => "openAppSettings";
    set_immersive_mode => "setImmersiveMode", enabled: bool;
    set_system_gesture_exclusion => "setSystemGestureExclusion", enabled: bool;
    get_system_insets => "getSystemInsets";
    take_pending_shared_files => "takePendingSharedFiles";
    scan_qr => "scanQr";
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phone_commands_answer_as_granted_on_the_desktop() {
        assert_eq!(desktop_answer("checkNotificationAccess").unwrap()["enabled"], true);
        assert_eq!(desktop_answer("checkDndPermission").unwrap()["granted"], true);
        assert_eq!(desktop_answer("isBatteryOptimizationIgnored").unwrap()["isIgnoring"], true);
        assert_eq!(desktop_answer("getSystemInsets").unwrap()["top"], 0);
        assert_eq!(desktop_answer("takePendingSharedFiles").unwrap()["uris"], json!([]));
        assert!(desktop_answer("minimizeApp").unwrap().is_null());
        assert_eq!(desktop_answer("scanQr").unwrap()["unavailable"], true);
        let err = desktop_answer("getLocationAccess").unwrap_err();
        assert_eq!(err.code, crate::error::ErrorCode::Unsupported);
    }
}
