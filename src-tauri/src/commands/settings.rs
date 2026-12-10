// Per-device permissions, run commands, settings, the block list, starting at login.

use super::*;

/// Devices whose setup step (what they may do here) the user has not answered yet.
#[tauri::command]
pub async fn get_permission_setup_pending(state: State<'_, AppState>) -> CmdResult<Vec<String>> {
    Ok(state.device_manager.permissions().lock().map(|p| p.setup_pending()).unwrap_or_default())
}

/// The user answered (or closed) the setup step for a device; its permissions were saved through set_permissions.
#[tauri::command]
pub async fn complete_permission_setup(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    if let Ok(mut p) = state.device_manager.permissions().lock() {
        p.complete_setup(&device_id);
    }
    Ok(())
}

#[tauri::command]
pub async fn get_permissions(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.get_permissions())
}

/// Saves the permission switches as the user set them. No extra confirmation: the devices are ones the user
/// paired on purpose, and the page only runs Link's own code (the CSP in tauri.conf.json allows no other
/// script, and React escapes all text), so nothing but the user moves these switches.
#[tauri::command]
pub async fn set_permissions(permissions: serde_json::Value, state: State<'_, AppState>) -> CmdResult<bool> {
    state.device_manager.set_permissions(permissions, true).await;
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn get_commands(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    let commands = state.device_manager.stores.run_commands.lock().map_err(|e| e.to_string())?.all();
    serde_json::to_value(commands).map_err(|e| e.to_string()).map_err(LinkError::from)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn set_command(key: String, name: String, command: String, app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    // A stored command runs through the command interpreter when a paired device taps it, so a new or
    // changed command line is confirmed in a native dialog the page cannot answer for the user (a script
    // injected into the page could otherwise plant one).
    let unchanged = state.device_manager.stores.run_commands.lock().map_err(|e| e.to_string())?.all().get(&key).is_some_and(|e| e.command == command);
    if !unchanged {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        let text = format!("Allow paired devices that have the Run command permission to run this on this PC?

{}", command);
        let confirmed = on_dialog_thread(move || {
            app.dialog()
                .message(text)
                .title("Save run command")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Save".to_string(), "Cancel".to_string()))
                .blocking_show()
        })
        .await?;
        if !confirmed {
            return Err(LinkError::cancelled("Not saved"));
        }
    }
    state.device_manager.stores.run_commands.lock().map_err(|e| e.to_string())?.set(key, CommandEntry { name, command });
    state.device_manager.broadcast_command_list().await;
    get_commands(state).await
}

#[cfg(desktop)]
#[tauri::command]
pub async fn remove_command(key: String, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    state.device_manager.stores.run_commands.lock().map_err(|e| e.to_string())?.remove(&key);
    state.device_manager.broadcast_command_list().await;
    get_commands(state).await
}

// The phone runs no commands of its own (it only triggers a PC's), so it never picks one.
#[cfg(desktop)]
#[tauri::command]
pub async fn pick_command_file(app: tauri::AppHandle) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = on_dialog_thread(move || app.dialog().file().blocking_pick_file()).await?;
    Ok(picked.and_then(|p| p.into_path().ok()).map(|p| p.display().to_string()))
}

/// Whether Tailscale is running on this device, which is what "Use Tailscale when away" needs.
#[tauri::command]
pub async fn get_tailscale_status() -> CmdResult<serde_json::Value> {
    let ip = crate::core::identity::tailscale_ip();
    Ok(serde_json::json!({ "running": ip.is_some(), "ip": ip }))
}

/// "Connect over the internet": whether it is on, the server the user chose (empty: the built-in one)
/// and the built-in one (empty when this build has none).
#[tauri::command]
pub async fn get_internet_connect(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    use crate::core::internet::{default_server, SERVER_SETTING, SETTING};
    let settings = state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?;
    let server = settings.get_value(SERVER_SETTING).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    Ok(serde_json::json!({
        "enabled": settings.get_bool(SETTING, false),
        "server": server,
        "defaultServer": default_server().unwrap_or_default(),
    }))
}

/// Sets the rendezvous service to use (a wss:// address), or the built-in one when empty.
#[tauri::command]
pub async fn set_internet_server(server: String, state: State<'_, AppState>) -> CmdResult<()> {
    let server = server.trim().to_string();
    if !crate::core::internet::valid_server(&server) {
        return Err(crate::core::error::LinkError::refused("The server address must start with wss://"));
    }
    state
        .device_manager
        .stores
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .set_value(crate::core::internet::SERVER_SETTING, serde_json::Value::String(server));
    state.device_manager.net.internet.restart();
    Ok(())
}

#[tauri::command]
pub async fn get_setting(key: String, default: bool, state: State<'_, AppState>) -> CmdResult<bool> {
    Ok(state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?.get_bool(&key, default))
}

#[tauri::command]
pub async fn set_setting(key: String, value: bool, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?.set_bool(&key, value);
    if key == crate::core::internet::SETTING {
        state.device_manager.net.internet.restart();
    }
    if key == "screensaver_inhibit" {
        state.device_manager.refresh_screensaver().await;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_blocklist(state: State<'_, AppState>) -> CmdResult<Vec<BlockEntry>> {
    Ok(state.device_manager.stores.blocklist.lock().map_err(|e| e.to_string())?.entries())
}

#[tauri::command]
pub async fn block_device(id: String, label: String, kind: String, state: State<'_, AppState>) -> CmdResult<Vec<BlockEntry>> {
    state.device_manager.stores.blocklist.lock().map_err(|e| e.to_string())?.add(BlockEntry {
        id,
        label,
        kind,
        blocked_at: chrono::Utc::now().timestamp_millis(),
        device_type: None,
        ip: None,
    });
    get_blocklist(state).await
}

#[tauri::command]
pub async fn unblock_device(id: String, app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Vec<BlockEntry>> {
    // Confirmed natively, like a new run command: a script that got into the page must not be able to let a
    // blocked device back in on its own.
    let label = {
        let blocklist = state.device_manager.stores.blocklist.lock().map_err(|e| e.to_string())?;
        blocklist.entries().into_iter().find(|e| e.id == id).map(|e| e.label)
    };
    let Some(label) = label else { return get_blocklist(state).await };
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let text = format!("Unblock {}? It will be able to find and contact this device again.", label);
    let confirmed = on_dialog_thread(move || {
        app.dialog()
            .message(text)
            .title("Unblock device")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Unblock".to_string(), "Cancel".to_string()))
            .blocking_show()
    })
    .await?;
    if !confirmed {
        return Err(LinkError::cancelled("Not changed"));
    }
    state.device_manager.stores.blocklist.lock().map_err(|e| e.to_string())?.remove(&id);
    get_blocklist(state).await
}

// Open at login on the desktop (the system's autostart entry); on the phone, "Start with the phone": the core's
// startAtBoot setting, which the boot receiver asks about (ffi.rs, starts_at_boot).
#[cfg(desktop)]
#[tauri::command]
pub async fn get_open_at_login(app: tauri::AppHandle) -> CmdResult<bool> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|e| e.to_string()).map_err(LinkError::from)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn set_open_at_login(enabled: bool, app: tauri::AppHandle) -> CmdResult<()> {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    if enabled { launcher.enable() } else { launcher.disable() }.map_err(|e| e.to_string()).map_err(LinkError::from)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn get_open_at_login(state: State<'_, AppState>) -> CmdResult<bool> {
    Ok(state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?.get_bool("startAtBoot", true))
}

#[cfg(mobile)]
#[tauri::command]
pub async fn set_open_at_login(enabled: bool, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?.set_bool("startAtBoot", enabled);
    Ok(())
}
