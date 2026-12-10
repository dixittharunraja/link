// What the Android service calls in the core, through Kotlin bindings UniFFI generates from this file
// (scripts/build.mjs). Kept to the few calls a host needs; everything else stays inside the core.

use std::path::PathBuf;
use std::sync::Arc;

use crate::core::identity::DeviceProfile;
use crate::core::platform::{KeyProtection, Network, Shell, Storage};
use crate::core::runtime::{self, Core, CoreConfig};
use crate::error::LinkError;

#[derive(Debug, uniffi::Error)]
pub enum FfiError {
    // Not "message": Kotlin exceptions already have one (Throwable.message).
    Failed { reason: String },
}

impl std::fmt::Display for FfiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FfiError::Failed { reason } => f.write_str(reason),
        }
    }
}

impl std::error::Error for FfiError {}

/// Starts the core (or finds it running): `data_dir` is where it keeps its state, `save_dir` where it
/// saves what it receives, `device` names and types a new identity, `keys` seals its key (the Keystore),
/// `network` holds the multicast lock.
#[uniffi::export]
#[allow(clippy::too_many_arguments, reason = "one argument per host adapter; UniFFI exports take them flat")]
pub fn start_core(
    data_dir: String,
    save_dir: String,
    cache_dir: String,
    device: DeviceProfile,
    keys: Arc<dyn KeyProtection>,
    network: Arc<dyn Network>,
    storage: Arc<dyn Storage>,
    shell: Arc<dyn Shell>,
    controls: Arc<dyn crate::core::platform::Controls>,
    audio: Arc<dyn crate::core::platform::Audio>,
    video: Arc<dyn crate::core::platform::Video>,
    features: Arc<dyn crate::core::platform::Device>,
    ui_features: Vec<String>,
) -> Result<(), FfiError> {
    #[cfg(target_os = "android")]
    android_logger::init_once(android_logger::Config::default().with_max_level(log::LevelFilter::Info).with_tag("LinkCore"));
    let platform = crate::core::platform::Platform { storage, shell, controls, audio, video, device: features, save_dir: PathBuf::from(save_dir), cache_dir: PathBuf::from(cache_dir), ui_features, ..Default::default() };
    let config = CoreConfig { data_dir: PathBuf::from(data_dir), keys, device, network, platform };
    start_core_with(|config| runtime::start(config).map(drop), config)
}

/// `start_core` with the starter given, so tests can start a core that is not the process's.
pub(crate) fn start_core_with(
    start: impl FnOnce(CoreConfig) -> Result<(), LinkError>,
    config: CoreConfig,
) -> Result<(), FfiError> {
    start(config).map_err(|e| FfiError::Failed { reason: e.message })
}

/// An event for the page from the phone's own code (system bars, files shared in, the app resumed), sent like
/// every core event. A body that is not JSON is dropped.
#[uniffi::export]
pub fn emit_ui_event(name: String, body: String) {
    match serde_json::from_str(&body) {
        Ok(body) => crate::core::events::emit(&name, body),
        Err(e) => log::warn!("Dropped the page event {name}: {e}"),
    }
}

/// Brings up the core's network (listeners, discovery, connections); once per process, a no-op without a core.
/// The Android service calls it; the activity and the boot receiver do not.
#[uniffi::export]
pub fn start_services() {
    if let Some(core) = runtime::get() {
        core.start_services();
    }
}

/// How long broadcasts are heard after the app comes to the front, so a new device to pair with shows up.
pub const LISTEN_WHILE_IN_USE: std::time::Duration = std::time::Duration::from_secs(60);

/// The host's network changed (a callback from the system): the reconnect loop looks now, even when parked
/// with every paired device connected. `switched` (a network came or went) redials even when the addresses read
/// the same; otherwise (its addresses or routes changed) the loop compares the addresses itself.
#[uniffi::export]
pub fn network_changed(switched: bool) {
    network_changed_for(runtime::get(), switched);
}

pub(crate) fn network_changed_for(core: Option<&Core>, switched: bool) {
    if let Some(core) = core {
        if switched {
            core.discovery.host_network_changed();
        } else {
            core.discovery.host_network_refreshed();
        }
    }
}

/// The app came to the front: hear broadcasts for a while, announce now and redial missing devices.
#[uniffi::export]
pub fn app_in_use() {
    app_in_use_for(runtime::get());
}

pub(crate) fn app_in_use_for(core: Option<&Core>) {
    if let Some(core) = core {
        let _entered = core.handle().enter();
        core.discovery.listen_for(LISTEN_WHILE_IN_USE);
        core.discovery.redial_signal().notify_one();
    }
}

/// Whether the phone should start Link after it boots: "Start with the phone" is on (the default) and a
/// device is paired to reconnect to. Called after `start_core`; false if the core did not start.
#[uniffi::export]
pub fn starts_at_boot() -> bool {
    runtime::get().is_some_and(starts_at_boot_for)
}

pub(crate) fn starts_at_boot_for(core: &Core) -> bool {
    let allowed = core.device_manager.stores.settings.lock().map_or(true, |s| s.get_bool("startAtBoot", true));
    // Called from a host thread, outside the core's runtime.
    allowed && !core.trust_store.blocking_read().list().is_empty()
}

// ---- What the phone's adapters ask of the core ----
// Each is called from a Java thread, or from inside a PeerWatch callback (one of the core's blocking
// threads); block_on is allowed on both, never on one of the core's async workers.

/// A device connected now, as the phone's Java features need to know it.
#[derive(uniffi::Record)]
pub struct ConnectedPeer {
    pub device_id: String,
    pub device_type: String,
    pub trusted: bool,
}

/// A paired device.
#[derive(uniffi::Record)]
pub struct PairedDevice {
    pub device_id: String,
    pub device_name: String,
}

/// `host` hears devices connect and disconnect.
#[uniffi::export]
pub fn set_peer_watch(host: Arc<dyn crate::core::platform::PeerWatch>) {
    if let Some(core) = runtime::get() {
        let _entered = core.handle().enter();
        core.device_manager.set_peer_watch(host);
    }
}

/// Offers files to a paired device (the share sheet, which has no web view): provider documents or paths,
/// opened before this returns, so the caller's grant only has to last until then. Returns the transfer id.
#[uniffi::export]
pub fn send_files(device_id: String, sources: Vec<String>) -> Result<String, FfiError> {
    send_files_for(runtime::get(), device_id, sources)
}

pub(crate) fn send_files_for(core: Option<&Core>, device_id: String, sources: Vec<String>) -> Result<String, FfiError> {
    let fail = |e: LinkError| FfiError::Failed { reason: e.message };
    let own = core.map(|c| c.device_manager.own_dirs()).unwrap_or_default();
    for source in &sources {
        crate::core::picked::check_source(std::path::Path::new(source), &own).map_err(fail)?;
    }
    let core = core.ok_or_else(|| FfiError::Failed { reason: "Link's core is not running".into() })?;
    core.handle().block_on(core.device_manager.send_files(&device_id, sources)).map_err(fail)
}

#[uniffi::export]
pub fn connected_devices() -> Vec<ConnectedPeer> {
    runtime::get().map(connected_devices_for).unwrap_or_default()
}

pub(crate) fn connected_devices_for(core: &Core) -> Vec<ConnectedPeer> {
    core.handle().block_on(async {
        core.device_manager
            .net
            .active_peers
            .read()
            .await
            .values()
            .map(|p| ConnectedPeer {
                device_id: p.device_id.clone(),
                device_type: p.device_type.clone(),
                trusted: p.trusted,
            })
            .collect()
    })
}

#[uniffi::export]
pub fn trusted_devices() -> Vec<PairedDevice> {
    runtime::get().map(trusted_devices_for).unwrap_or_default()
}

pub(crate) fn trusted_devices_for(core: &Core) -> Vec<PairedDevice> {
    core.handle().block_on(async {
        core.trust_store
            .read()
            .await
            .list()
            .into_iter()
            .map(|d| PairedDevice { device_id: d.device_id, device_name: d.device_name })
            .collect()
    })
}

/// A session with `device_id` is running (a transfer, a stream): the connection is watched closely for that long.
#[uniffi::export]
pub fn mark_session(device_id: String, seconds: u32) {
    if let Some(core) = runtime::get() {
        core.handle().block_on(core.device_manager.mark_session(&device_id, std::time::Duration::from_secs(seconds.into())));
    }
}

