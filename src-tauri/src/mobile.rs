use serde_json::Value;
use tauri::plugin::{Builder as PluginBuilder, PluginHandle, TauriPlugin};
use tauri::{Builder, Manager, Wry};

use crate::commands::AppState;
use crate::error::{ErrorCode, LinkError};

const ANDROID_PACKAGE: &str = "in.rodix.link";

struct LinkHandle(PluginHandle<Wry>);

fn init() -> TauriPlugin<Wry> {
    PluginBuilder::new("link")
        .setup(|app, api| {
            app.manage(LinkHandle(api.register_android_plugin(ANDROID_PACKAGE, "LinkPlugin")?));
            Ok(())
        })
        .build()
}

/// A call to the plugin's method (commands/phone.rs). A rejection keeps its code (LinkErrorCode), so the UI can tell
/// failures apart as on the desktop.
pub(crate) async fn call_plugin(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, LinkError> {
    app.state::<LinkHandle>()
        .0
        .run_mobile_plugin_async(method, args)
        .await
        .map_err(|e| match e {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => {
                LinkError::new(r.code.as_deref().map_or(ErrorCode::Other, ErrorCode::from_name), r.message.unwrap_or_default())
            }
            other => LinkError::from(other.to_string()),
        })
}

/// The page as the core's host while the activity is open: core events reach it as Tauri events.
struct PageSink(tauri::AppHandle);

impl crate::core::events::EventSink for PageSink {
    fn emit(&self, event: &str, payload: Value) {
        use tauri::Emitter;
        let _ = self.0.emit(event, payload);
    }
}

pub fn attach(builder: Builder<Wry>) -> Builder<Wry> {
    builder
        .setup(|app| {
            crate::core::events::set_sink(Some(std::sync::Arc::new(PageSink(app.handle().clone()))));
            // The core was started by LinkRustCore before Tauri; without one the shared commands answer with an
            // error (state not managed) and the page still opens.
            match AppState::from_core(crate::core::runtime::get()) {
                Ok(state) => {
                    app.manage(state);
                }
                Err(e) => log::error!("{}", e.message),
            }
            Ok(())
        })
        .plugin(init())
        .plugin(tauri_plugin_dialog::init())
        // The page's calls: the core's commands, and the phone's settings (commands/phone.rs), as on a desktop.
        .invoke_handler(crate::commands::link_commands![])
}
