// The core as one instance per process, with its own tokio runtime. A host (the desktop app, the Android
// foreground service) starts it once and then attaches to it; starting it again returns the running
// core, so the service being recreated by Android, or the activity attaching later, never makes a second
// identity or runtime.
//
// `start` only builds the core: identity, trust store, discovery and the device manager. The network and
// the watchers come up in `start_services`, so a host can hold the core before it is ready to listen.

use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use tokio::runtime::{Handle, Runtime};
use tokio::sync::RwLock;
use tokio::task::JoinHandle;

use crate::core::discovery::DiscoveryManager;
use crate::core::platform::{KeyProtection, Network};
use crate::core::identity::{load_or_create_identity, DeviceIdentity, DeviceProfile};
use crate::core::transport::DeviceManager;
use crate::core::trust::TrustStore;
use crate::error::LinkError;

/// Where the core keeps its state and saves what it receives.
pub struct CoreConfig {
    pub data_dir: PathBuf,
    /// Seals the identity key at rest (platform::KeyProtection).
    pub keys: Arc<dyn KeyProtection>,
    /// The default name and type for a new identity.
    pub device: DeviceProfile,
    /// The host's network stack (platform::Network): the multicast lock on a phone.
    pub network: Arc<dyn Network>,
    /// The host's adapters, folders and capability report (platform::Platform).
    pub platform: crate::core::platform::Platform,
}

pub struct Core {
    pub identity: DeviceIdentity,
    pub trust_store: Arc<RwLock<TrustStore>>,
    pub discovery: Arc<DiscoveryManager>,
    pub device_manager: Arc<DeviceManager>,
    runtime: Runtime,
    services: std::sync::Once,
}

static CORE: OnceLock<Core> = OnceLock::new();
static START: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Starts the core, or returns the one already running (whose config wins).
pub fn start(config: CoreConfig) -> Result<&'static Core, LinkError> {
    let _one_at_a_time = START.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(core) = CORE.get() {
        return Ok(core);
    }
    let core = try_start_isolated(config)?;
    Ok(CORE.get_or_init(|| core))
}

pub fn get() -> Option<&'static Core> {
    CORE.get()
}

/// Builds a core that is not the process's: `start` wraps it, and tests use it directly.
pub(crate) fn try_start_isolated(config: CoreConfig) -> Result<Core, LinkError> {
    let folder = |e: &dyn std::fmt::Display| LinkError::from(format!("Link could not use its data folder {}: {}", config.data_dir.display(), e));
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("link-core")
        .build()
        .map_err(|e| LinkError::from(format!("Link could not start its runtime: {}", e)))?;
    // Building the managers may spawn tasks, so it runs inside the runtime.
    let _entered = runtime.enter();
    let identity = load_or_create_identity(&config.data_dir, config.keys.as_ref(), &config.device).map_err(|e| folder(&e))?;
    log::info!("Device identity initialized: {} ({})", identity.device_name, identity.device_id);
    let trust_store = Arc::new(RwLock::new(TrustStore::new(&config.data_dir)));
    let discovery = Arc::new(DiscoveryManager::new(identity.clone()));
    discovery.set_network(config.network.clone());
    let device_manager = DeviceManager::new(identity.clone(), trust_store.clone(), discovery.clone(), &config.data_dir)
        .map_err(|e| folder(&e))?;
    device_manager.set_platform(config.platform);
    drop(_entered);
    Ok(Core { identity, trust_store, discovery, device_manager, runtime, services: std::sync::Once::new() })
}

impl Core {
    pub fn handle(&self) -> Handle {
        self.runtime.handle().clone()
    }

    /// Brings up the network and the watchers: the listeners, discovery, mDNS, the reconnect loop and the
    /// internet relay. Once per core: a host asking again (Android recreating its service) changes nothing.
    pub fn start_services(&self) {
        self.start_services_with(|| self.bring_up_services());
    }

    /// `start_services` with what it starts given, so tests check the once-guard without binding ports.
    pub(crate) fn start_services_with(&self, start: impl FnOnce()) {
        self.services.call_once(start);
    }

    fn bring_up_services(&self) {
        let _entered = self.runtime.enter();
        let (manager, discovery) = (self.device_manager.clone(), self.discovery.clone());
        if !manager.stores.settings.lock().is_ok_and(|s| s.get_bool("visibility", false)) {
            discovery.set_visibility(false);
        }
        manager.start_watchers();

        let guests = manager.clone();
        spawn(async move {
            if let Err(e) = guests.start_input_guest_server().await {
                log::error!("[Link Input Guest Error]: {}", e);
            }
            // Only a PC hosts controllers; a phone is one.
            #[cfg(desktop)]
            if let Err(e) = guests.start_joystick_server().await {
                log::error!("[Link Joystick Error]: {}", e);
            }
        });
        let relay = manager.clone();
        spawn(async move {
            if let Err(e) = relay.start_input_relay().await {
                log::error!("[Link Input Relay Error]: {}", e);
            }
        });
        spawn(async move {
            match discovery.start().await {
                Ok(()) => log::info!("Discovery service active on port 1716"),
                Err(e) => log::error!("[Link Discovery Error]: {}", e),
            }
        });
        // Paired devices are also looked for over mDNS (core/mdns.rs); it follows the trust store and visibility.
        crate::core::mdns::start(manager.clone());
        // The reconnect loop needs the TLS server running first.
        spawn(async move {
            match manager.clone().start_server().await {
                Ok(()) => {
                    manager.start_reconnect_loop();
                    manager.start_internet();
                    if let Err(e) = crate::core::fs_server::start(manager.clone()).await {
                        log::error!("[Link File Server Error]: {}", e);
                    }
                }
                Err(e) => log::error!("[Link Transport Error]: {}", e),
            }
        });
    }
}

/// Spawns on the current runtime, or on the core's when called from a thread outside any runtime.
pub fn spawn<F>(future: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    match Handle::try_current() {
        Ok(handle) => handle.spawn(future),
        Err(_) => CORE.get().expect("the core is not started").runtime.spawn(future),
    }
}
