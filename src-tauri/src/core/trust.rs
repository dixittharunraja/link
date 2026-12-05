use std::collections::HashMap;
use std::fs;
use std::path::Path;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use crate::core::identity::compute_cert_fingerprint;
use crate::core::settings::FileWriter;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedDevice {
    pub device_id: String,
    pub device_name: String,
    pub cert_pem: String,
    pub paired_at: i64,
    #[serde(rename = "lastKnownIp", default, skip_serializing_if = "Option::is_none")]
    pub ip_address: Option<String>,
    /// The device's Tailscale address, learned while connected; used to reach it away from the LAN.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tailscale_ip: Option<String>,
    /// "phone", "tv", "desktop", ... as the device last said; unknown for a device introduced by the pool
    /// until it connects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_type: Option<String>,
}

pub struct TrustStore {
    file: FileWriter,
    devices: HashMap<String, TrustedDevice>,
    // Removals, as device id -> when (ms). Pool membership is a last-writer-wins set: a device is in the
    // pool when its pairing is newer than its removal. A removal is kept (and passed on in pool lists)
    // so a member that was offline when it happened cannot bring the device back, and drops it
    // itself when it reconnects. Pairing it again on purpose is always newer.
    removed: HashMap<String, i64>,
    // Devices this one let go of on its own account (the device itself said it unpaired this one, or it
    // was unpaired here outside the pool flow), as id -> when (ms). Unlike `removed` this is not passed on
    // in pool lists and never makes this device tell others to drop the device: it only stops a pool list
    // from bringing the device back here unless that list carries a newer pairing.
    removed_local: HashMap<String, i64>,
    removed_file: FileWriter,
    // Bumped on every change, for what follows the paired list (core/sendto.rs, core/mdns.rs).
    changed: tokio::sync::watch::Sender<u64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Removal {
    device_id: String,
    removed_at: i64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    local: bool,
}

impl TrustStore {
    pub fn new(config_dir: &Path) -> Self {
        let file_path = config_dir.join("trusted-devices.json");
        let removed_path = config_dir.join("removed-devices.json");
        let mut store = Self {
            file: FileWriter::new(file_path.clone()),
            devices: HashMap::new(),
            removed: HashMap::new(),
            removed_local: HashMap::new(),
            removed_file: FileWriter::new(removed_path.clone()),
            changed: tokio::sync::watch::Sender::new(0),
        };
        store.load(&file_path, &removed_path);
        store
    }

    /// When this device was removed from the pool, if it was.
    pub fn removed_at(&self, device_id: &str) -> Option<i64> {
        self.removed.get(device_id).copied()
    }

    /// When this device let go of `device_id` on its own account (see `removed_local`), if it did.
    pub fn locally_removed_at(&self, device_id: &str) -> Option<i64> {
        self.removed_local.get(device_id).copied()
    }

    /// Every removal this device knows of, for pool lists.
    pub fn removals(&self) -> Vec<(String, i64)> {
        self.removed.iter().map(|(id, at)| (id.clone(), *at)).collect()
    }

    /// Records that `device_id` was removed at `at` and drops it if its pairing is not newer. Returns
    /// whether anything changed, so a removal is only passed on once.
    pub fn remove_device(&mut self, device_id: &str, at: i64) -> bool {
        let mut changed = false;
        if self.removed.get(device_id).is_none_or(|known| *known < at) {
            self.removed.insert(device_id.to_string(), at);
            self.persist_removed();
            changed = true;
        }
        if self.devices.get(device_id).is_some_and(|d| d.paired_at <= at) {
            self.devices.remove(device_id);
            self.persist();
            changed = true;
        }
        changed
    }

    fn persist_removed(&self) {
        self.changed.send_modify(|n| *n += 1);
        let pool = self.removed.iter().map(|(id, at)| Removal { device_id: id.clone(), removed_at: *at, local: false });
        let local = self.removed_local.iter().map(|(id, at)| Removal { device_id: id.clone(), removed_at: *at, local: true });
        let list: Vec<Removal> = pool.chain(local).collect();
        if let Ok(json) = serde_json::to_string_pretty(&list) {
            self.removed_file.save(json.into_bytes());
        }
    }

    fn load(&mut self, file_path: &Path, removed_path: &Path) {
        let removals = fs::read_to_string(removed_path).ok().and_then(|c| serde_json::from_str::<Vec<Removal>>(&c).ok()).unwrap_or_default();
        for r in removals {
            if r.local {
                self.removed_local.insert(r.device_id, r.removed_at);
            } else {
                self.removed.insert(r.device_id, r.removed_at);
            }
        }
        if file_path.exists()
            && let Ok(content) = fs::read_to_string(file_path)
                && let Ok(list) = serde_json::from_str::<Vec<TrustedDevice>>(&content) {
                    for dev in list {
                        self.devices.insert(dev.device_id.clone(), dev);
                    }
                }
    }

    /// Wakes whoever follows the paired list; the value only counts changes.
    pub fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changed.subscribe()
    }

    fn persist(&self) {
        self.changed.send_modify(|n| *n += 1);
        let list: Vec<&TrustedDevice> = self.devices.values().collect();
        if let Ok(json) = serde_json::to_string_pretty(&list) {
            // A torn write would forget every pairing, so the writer replaces the file whole.
            self.file.save(json.into_bytes());
        }
    }

    pub fn is_paired(&self, device_id: &str) -> bool {
        self.devices.contains_key(device_id)
    }

    pub fn get(&self, device_id: &str) -> Option<&TrustedDevice> {
        self.devices.get(device_id)
    }

    pub fn pair(&mut self, mut device: TrustedDevice) {
        // Pairing it again lifts the removal, and is newer than it even when the clocks disagree.
        let lifted = [self.removed.remove(&device.device_id), self.removed_local.remove(&device.device_id)];
        for removed_at in lifted.iter().flatten() {
            // Saturating: the removal time can come from a peer and be as large as i64::MAX.
            device.paired_at = device.paired_at.max(removed_at.saturating_add(1));
        }
        if lifted.iter().any(Option::is_some) {
            self.persist_removed();
        }
        self.devices.insert(device.device_id.clone(), device);
        self.persist();
    }

    /// Lets go of a device and remembers when, so a pool list that still names it (with the pairing
    /// this device dropped) cannot bring it straight back.
    pub fn unpair(&mut self, device_id: &str) -> Option<TrustedDevice> {
        self.unpair_at(device_id, chrono::Utc::now().timestamp_millis())
    }

    pub fn unpair_at(&mut self, device_id: &str, at: i64) -> Option<TrustedDevice> {
        let removed = self.forget(device_id);
        if let Some(device) = &removed {
            let at = at.max(device.paired_at);
            if self.removed_local.get(device_id).is_none_or(|known| *known < at) {
                self.removed_local.insert(device_id.to_string(), at);
                self.persist_removed();
            }
        }
        removed
    }

    /// Lets go of a device without remembering it (leaving the pool: joining it again brings everyone back).
    pub fn forget(&mut self, device_id: &str) -> Option<TrustedDevice> {
        let removed = self.devices.remove(device_id);
        if removed.is_some() {
            self.persist();
        }
        removed
    }

    pub fn list(&self) -> Vec<TrustedDevice> {
        self.devices.values().cloned().collect()
    }

    /// Records a paired device's Tailscale address; returns whether it changed.
    pub fn set_tailscale_ip(&mut self, device_id: &str, ip: &str) -> bool {
        match self.devices.get_mut(device_id) {
            Some(dev) if dev.tailscale_ip.as_deref() != Some(ip) => {
                dev.tailscale_ip = Some(ip.to_string());
                self.persist();
                true
            }
            _ => false,
        }
    }

    /// Records the type a paired device says it is, when it changed. Returns whether it did.
    /// A device type from the wire, if it is a short plain word ("phone", "tv", "desktop"); anything else is
    /// ignored rather than stored.
    pub fn valid_device_type(device_type: &str) -> bool {
        !device_type.is_empty() && device_type.len() <= 16 && device_type.chars().all(|c| c.is_ascii_alphanumeric())
    }

    pub fn set_device_type(&mut self, device_id: &str, device_type: &str) -> bool {
        match self.devices.get_mut(device_id) {
            Some(dev) if dev.device_type.as_deref() != Some(device_type) => {
                dev.device_type = Some(device_type.to_string());
                self.persist();
                true
            }
            _ => false,
        }
    }

    /// Refreshes where a paired device was last seen; false when nothing changed.
    pub fn set_ip(&mut self, device_id: &str, ip: &str) -> bool {
        match self.devices.get_mut(device_id) {
            Some(dev) if dev.ip_address.as_deref() != Some(ip) => {
                dev.ip_address = Some(ip.to_string());
                self.persist();
                true
            }
            _ => false,
        }
    }

    pub fn rename(&mut self, device_id: &str, new_name: &str) {
        if let Some(dev) = self.devices.get_mut(device_id) {
            dev.device_name = new_name.to_string();
            self.persist();
        }
    }

    /// Computes the pool hash, which changes whenever the set of trusted devices changes:
    /// 1. For each device, compute s_i = ID_i || ':' || FP_i
    /// 2. Sort lexicographically by device_id
    /// 3. Join with '|'
    /// 4. Truncated SHA-256 (first 16 hex chars)
    pub fn compute_pool_hash(&self) -> String {
        let mut sorted: Vec<&TrustedDevice> = self.devices.values().collect();
        sorted.sort_by(|a, b| a.device_id.cmp(&b.device_id));

        let canonical: String = sorted
            .iter()
            .map(|d| {
                let fp = compute_cert_fingerprint(&d.cert_pem);
                format!("{}:{}", d.device_id, fp)
            })
            .collect::<Vec<_>>()
            .join("|");

        let mut hasher = Sha256::new();
        hasher.update(canonical.as_bytes());
        let hash_hex = hex::encode(hasher.finalize());
        hash_hex.chars().take(16).collect()
    }
}
