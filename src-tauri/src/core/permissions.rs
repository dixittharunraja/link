use std::fs;

use serde_json::{Map, Value};

use crate::core::settings::FileWriter;

// Per-device permissions for what a paired peer may do on this machine, stored in
// device-permissions.json as { deviceId: { permissionKey: bool } }. A device paired here starts with the
// Recommended set and the UI asks the user to confirm or change it (Full control / Recommended / Choose); a device
// introduced through the pool starts with nothing behind a switch until the user answers that same step here. A
// check needs an explicit "on": a device with no record gets nothing behind a switch. The presets match
// LinkPermissionRules.java and src/utils/permissionPresets.ts.

pub const ALL_PERMISSION_KEYS: &[&str] = &[
    "fileaccess", "lock", "runcommand", "presenter", "flashlight", "touchpad", "systemvolume", "mpris",
    "telephony", "notification", "notificationMirroring", "dnd", "clipboard", "remoteinput", "remotecontrol", "joystick",
    "location",
];

// Keys this desktop actually executes; only these are advertised to peers, so a phone never shows
// a button for something the PC can't do yet.
pub const IMPLEMENTED_KEYS: &[&str] = &["systemvolume", "lock", "mpris", "runcommand", "remoteinput", "presenter", "clipboard", "fileaccess", "remotecontrol", "joystick", "location"];

// Simple controls every paired device may use, with no switch in the permissions menu: lock, volume,
// media keys, and the presenter (which may only change slides and move its dot; typing and every
// other key need "remoteinput", see core/handlers/input.rs). Everything else has a switch and is refused
// while it is off.
pub const UNGATED_KEYS: &[&str] = &["lock", "systemvolume", "mpris", "presenter", "touchpad", "flashlight", "dnd"];

// The everyday features a device gets with the Recommended preset. The powerful ones (file access, remote input
// and control, run command, the camera) stay off until the user turns them on.
pub const RECOMMENDED_KEYS: &[&str] = &["telephony", "notification", "notificationMirroring", "clipboard", "location", "joystick"];

/// How a device came to be trusted here, which decides where its permissions start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairRoute {
    /// Paired on this device, with the user present: Recommended, then the setup step.
    Here,
    /// Introduced by another pool member: nothing behind a switch until the user answers the setup step here.
    Pool,
}

/// A fresh record for `route`: simple controls on, the Recommended set on for a device paired here.
pub fn defaults_for(route: PairRoute) -> Map<String, Value> {
    ALL_PERMISSION_KEYS
        .iter()
        .map(|k| {
            let on = UNGATED_KEYS.contains(k) || (route == PairRoute::Here && RECOMMENDED_KEYS.contains(k));
            (k.to_string(), Value::Bool(on))
        })
        .collect()
}

pub struct PermissionStore {
    file: FileWriter,
    data: Map<String, Value>,
    // Devices whose setup step (choosing what they may do) the user has not answered yet, kept in
    // permission-setup.json so the step still appears after a restart.
    setup_file: FileWriter,
    setup_pending: std::collections::BTreeSet<String>,
}

impl PermissionStore {
    pub fn load(config_dir: &std::path::Path) -> Self {
        let path = config_dir.join("device-permissions.json");
        let data = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Map<String, Value>>(&s).ok())
            .unwrap_or_default();
        let setup_path = config_dir.join("permission-setup.json");
        let setup_pending = fs::read_to_string(&setup_path)
            .ok()
            .and_then(|s| serde_json::from_str::<std::collections::BTreeSet<String>>(&s).ok())
            .unwrap_or_default();
        let mut store = Self { file: FileWriter::new(path), data, setup_file: FileWriter::new(setup_path), setup_pending };
        store.carry_over_old_records(&config_dir.join("permission-model-v2"));
        store
    }

    /// Before the setup step existed, a key a device had no value for was treated as on. Run once (the marker
    /// file records it): every stored device gets those keys written out as on, so the new rule (unset means
    /// off) takes nothing away from a device paired before it.
    fn carry_over_old_records(&mut self, marker: &std::path::Path) {
        if marker.exists() {
            return;
        }
        let mut changed = false;
        for perms in self.data.values_mut() {
            let Value::Object(perms) = perms else { continue };
            for key in ALL_PERMISSION_KEYS {
                if !perms.contains_key(*key) {
                    perms.insert(key.to_string(), Value::Bool(true));
                    changed = true;
                }
            }
        }
        if changed {
            self.persist();
        }
        let _ = fs::write(marker, b"");
    }

    fn persist_setup(&self) {
        if let Ok(json) = serde_json::to_string(&self.setup_pending) {
            self.setup_file.save(json.into_bytes());
        }
    }

    /// Devices still waiting for the user to choose what they may do.
    pub fn setup_pending(&self) -> Vec<String> {
        self.setup_pending.iter().cloned().collect()
    }

    pub fn is_setup_pending(&self, device_id: &str) -> bool {
        self.setup_pending.contains(device_id)
    }

    /// The user answered the setup step (or closed it) for this device.
    pub fn complete_setup(&mut self, device_id: &str) {
        if self.setup_pending.remove(device_id) {
            self.persist_setup();
        }
    }

    fn persist(&self) {
        if let Ok(json) = serde_json::to_string_pretty(&self.data) {
            self.file.save(json.into_bytes());
        }
    }

    pub fn all(&self) -> Value {
        Value::Object(self.data.clone())
    }

    /// Replaces every record, for tests; the UI goes through `merge`.
    #[cfg(test)]
    pub fn replace(&mut self, all: Value) {
        if let Value::Object(map) = all {
            self.data = map;
            self.persist();
        }
    }

    pub fn check(&self, device_id: &str, key: &str) -> bool {
        if UNGATED_KEYS.contains(&key) {
            return true;
        }
        matches!(self.data.get(device_id).and_then(|d| d.get(key)), Some(Value::Bool(true)))
    }

    /// A newly trusted device: its starting record for `route`, and the setup step marked as due.
    pub fn init_defaults(&mut self, device_id: &str, route: PairRoute) {
        self.data.insert(device_id.to_string(), Value::Object(defaults_for(route)));
        self.persist();
        if self.setup_pending.insert(device_id.to_string()) {
            self.persist_setup();
        }
    }

    /// Gives a paired device a value for every key it has none for yet, so a permission added in an
    /// update reaches devices paired before it: on only for a simple control, off for anything behind a
    /// switch until the user turns it on. Existing values are kept.
    pub fn fill_missing(&mut self, device_id: &str) {
        let Some(Value::Object(perms)) = self.data.get_mut(device_id) else { return };
        let mut changed = false;
        for key in ALL_PERMISSION_KEYS {
            if !perms.contains_key(*key) {
                perms.insert(key.to_string(), Value::Bool(UNGATED_KEYS.contains(key)));
                changed = true;
            }
        }
        if changed {
            self.persist();
        }
    }

    /// For a device that is paired: its record, created with the defaults if it has none (a device
    /// paired before permissions were stored), and completed with any key added since.
    pub fn ensure(&mut self, device_id: &str) {
        if self.data.get(device_id).is_some_and(Value::is_object) {
            self.fill_missing(device_id);
        } else {
            // Paired before permissions were stored: treated like a device paired here.
            self.init_defaults(device_id, PairRoute::Here);
        }
    }

    fn current(&self, device_id: &str, key: &str) -> bool {
        matches!(self.data.get(device_id).and_then(|d| d.get(key)), Some(Value::Bool(true)))
    }

    /// Applies an update from the UI: only to devices in `paired`, only known keys with boolean values.
    /// Devices and keys it leaves out keep their values. A switch going on is applied only with
    /// `allow_grants`. Returns the (device, key) pairs that went from on to off.
    pub fn merge(&mut self, update: &Value, paired: &[String], allow_grants: bool) -> Vec<(String, String)> {
        let Some(devices) = update.as_object() else { return vec![] };
        let mut revoked = Vec::new();
        let mut changed = false;
        for (device_id, perms) in devices {
            let Some(perms) = perms.as_object() else { continue };
            if !paired.contains(device_id) {
                continue;
            }
            for (key, value) in perms {
                let (true, Value::Bool(on)) = (ALL_PERMISSION_KEYS.contains(&key.as_str()), value) else { continue };
                let was = self.current(device_id, key);
                if *on == was || (*on && !allow_grants) {
                    continue;
                }
                let record = self.data.entry(device_id.clone()).or_insert_with(|| Value::Object(Map::new()));
                if let Value::Object(record) = record {
                    record.insert(key.clone(), Value::Bool(*on));
                    changed = true;
                    if !*on {
                        revoked.push((device_id.clone(), key.clone()));
                    }
                }
            }
        }
        if changed {
            self.persist();
        }
        revoked
    }

    pub fn delete(&mut self, device_id: &str) {
        if self.data.remove(device_id).is_some() {
            self.persist();
        }
        self.complete_setup(device_id);
    }

    /// The implemented features currently allowed for this peer, ungated ones included.
    pub fn effective(&self, device_id: &str) -> Vec<String> {
        IMPLEMENTED_KEYS.iter().filter(|k| self.check(device_id, k)).map(|k| k.to_string()).collect()
    }
}
