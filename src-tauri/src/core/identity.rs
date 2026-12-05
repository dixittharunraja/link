use std::fs;
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use rcgen::{CertificateParams, KeyPair, DistinguishedName, DnType};
use base64::Engine;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub device_id: String,
    pub device_name: String,
    pub device_type: String,
    pub incoming_capabilities: Vec<String>,
    pub outgoing_capabilities: Vec<String>,
    pub visibility: bool,
    #[serde(skip_serializing)]
    pub cert_pem: String,
    #[serde(skip_serializing)]
    pub key_pem: String,
    pub fingerprint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip_address: Option<String>,
    pub ip_addresses: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct StoredIdentity {
    device_id: String,
    device_name: String,
}

/// Whether an address is in Tailscale's range (100.64.0.0/10, the carrier-grade NAT block).
/// Such an address is only reachable through the tailnet, so a connection to it is a remote one.
pub fn is_tailscale_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.octets()[0] == 100 && (64..=127).contains(&v4.octets()[1]),
        std::net::IpAddr::V6(_) => false,
    }
}

pub fn is_tailscale_addr(ip: &str) -> bool {
    ip.parse().is_ok_and(is_tailscale_ip)
}

/// Whether a connection at this address leaves the LAN: through Tailscale or Link's own internet tunnel.
pub fn is_remote_addr(ip: &str) -> bool {
    is_tailscale_addr(ip) || crate::core::internet::is_tunnel_addr(ip)
}

// This device's Tailscale address as of the last look at the adapters: Some(None) when it has none,
// None before the first look. The reconnect loop lists the adapters every few seconds anyway and
// refreshes it through note_local_addresses, so a connection does not enumerate them again.
static TAILSCALE_IP: std::sync::RwLock<Option<Option<String>>> = std::sync::RwLock::new(None);

fn find_tailscale_ip<'a>(addresses: impl IntoIterator<Item = &'a std::net::IpAddr>) -> Option<String> {
    addresses.into_iter().find(|ip| is_tailscale_ip(**ip)).map(|ip| ip.to_string())
}

/// Records this device's current addresses (the reconnect loop calls it whenever they change).
pub fn note_local_addresses<'a>(addresses: impl IntoIterator<Item = &'a std::net::IpAddr>) {
    let found = find_tailscale_ip(addresses);
    if let Ok(mut cached) = TAILSCALE_IP.write() {
        *cached = Some(found);
    }
}

/// This device's Tailscale address, when the Tailscale app is running and connected.
pub fn tailscale_ip() -> Option<String> {
    if let Some(cached) = TAILSCALE_IP.read().ok().and_then(|c| c.clone()) {
        return cached;
    }
    let addresses: Vec<std::net::IpAddr> = local_ip_address::list_afinet_netifas().ok()?.into_iter().map(|(_, ip)| ip).collect();
    note_local_addresses(&addresses);
    find_tailscale_ip(&addresses)
}

pub fn get_local_ips() -> (Option<String>, Vec<String>) {
    let mut ips: Vec<String> = Vec::new();
    if let Ok(ifas) = local_ip_address::list_afinet_netifas() {
        for (_name, ip) in ifas {
            if let std::net::IpAddr::V4(ipv4) = ip
                && !ipv4.is_loopback() && !ipv4.is_unspecified() && !ipv4.is_link_local() {
                    let s = ipv4.to_string();
                    if !ips.contains(&s) {
                        ips.push(s);
                    }
                }
        }
    }

    let primary = match local_ip_address::local_ip() {
        Ok(std::net::IpAddr::V4(ipv4)) if !ipv4.is_loopback() && !ipv4.is_unspecified() => Some(ipv4.to_string()),
        _ => ips.first().cloned(),
    };

    if let Some(ref p) = primary
        && !ips.contains(p) {
            ips.insert(0, p.clone());
        }

    (primary, ips)
}

pub fn get_config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Link")
}

pub fn compute_cert_fingerprint(cert_pem: &str) -> String {
    let clean = cert_pem
        .lines()
        .filter(|l| !l.starts_with("-----"))
        .collect::<Vec<_>>()
        .join("");

    let der_bytes = match base64::engine::general_purpose::STANDARD.decode(clean.as_bytes()) {
        Ok(b) => b,
        Err(_) => return String::new(),
    };
    
    let mut hasher = Sha256::new();
    hasher.update(&der_bytes);
    hex::encode(hasher.finalize())
}

pub fn load_or_create_identity(config_dir: &Path) -> Result<DeviceIdentity, Box<dyn std::error::Error>> {
    fs::create_dir_all(config_dir)?;
    let id_file = config_dir.join("identity.json");
    let cert_file = config_dir.join("cert.pem");
    let key_file = config_dir.join("key.pem");

    let (device_id, device_name) = if id_file.exists() {
        match fs::read_to_string(&id_file) {
            Ok(content) => match serde_json::from_str::<StoredIdentity>(&content) {
                Ok(stored) if stored.device_id.len() >= 32 => {
                    let name = received_device_name(&stored.device_name).unwrap_or_else(|| "Windows PC".to_string());
                    (stored.device_id, name)
                }
                _ => generate_new_identity_meta(config_dir)?,
            },
            Err(_) => generate_new_identity_meta(config_dir)?,
        }
    } else {
        generate_new_identity_meta(config_dir)?
    };

    let sealed_file = config_dir.join(SEALED_KEY_FILE);
    let existing = if cert_file.exists() && (sealed_file.exists() || key_file.exists()) {
        let cert = fs::read_to_string(&cert_file)?;
        match load_private_key(&key_file, &sealed_file) {
            Some(key) => Some((cert, key)),
            None => {
                // Sealed for a Windows account this profile no longer unlocks (e.g. a password reset by an
                // administrator): the key is gone, so a new identity is made and devices must pair again.
                log::error!("The TLS key could not be unsealed; making a new identity (paired devices must pair again)");
                None
            }
        }
    } else {
        None
    };
    let (cert_pem, key_pem) = match existing {
        Some(pair) => pair,
        None => {
            let (cert, key) = generate_self_signed_cert(&device_id)?;
            fs::write(&cert_file, &cert)?;
            store_private_key(&key, &key_file, &sealed_file)?;
            (cert, key)
        }
    };

    let fingerprint = compute_cert_fingerprint(&cert_pem);
    let (ip_address, ip_addresses) = get_local_ips();

    Ok(DeviceIdentity {
        device_id,
        device_name,
        device_type: "desktop".to_string(),
        incoming_capabilities: incoming_capabilities(),
        outgoing_capabilities: outgoing_capabilities(),
        visibility: true,
        cert_pem,
        key_pem,
        fingerprint,
        ip_address,
        ip_addresses,
    })
}

// The TLS private key at rest. On Windows it is sealed with DPAPI for the current user (CryptProtectData,
// with an app-specific entropy), so another account, an offline copy of the disk or a backup of the folder
// does not yield it; the folder's ACL already limits it to the user, SYSTEM and administrators. A key.pem
// left by an older version is sealed on first start (same key, so the certificate, fingerprint and every
// pairing stay) and removed once the sealed copy reads back. Elsewhere the PEM is kept as is.
const SEALED_KEY_FILE: &str = "key.dpapi";

fn load_private_key(key_file: &Path, sealed_file: &Path) -> Option<String> {
    if sealed_file.exists() {
        let sealed = fs::read(sealed_file).ok()?;
        return key_seal::open(&sealed).and_then(|bytes| String::from_utf8(bytes).ok());
    }
    let key = fs::read_to_string(key_file).ok()?;
    // Migration; on any failure the plaintext file stays and is used, so nothing breaks.
    if store_private_key(&key, key_file, sealed_file).is_err() {
        log::warn!("Could not seal the TLS key; it stays in key.pem");
    }
    Some(key)
}

/// Writes the key sealed when sealing works (and reads back), removing any plaintext copy; else as PEM.
fn store_private_key(key_pem: &str, key_file: &Path, sealed_file: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let sealed = key_seal::seal(key_pem.as_bytes()).filter(|s| key_seal::open(s).as_deref() == Some(key_pem.as_bytes()));
    let Some(sealed) = sealed else {
        fs::write(key_file, key_pem)?;
        return Ok(());
    };
    let tmp = sealed_file.with_extension("dpapi.tmp");
    fs::write(&tmp, &sealed)?;
    fs::rename(&tmp, sealed_file)?;
    if fs::read(sealed_file).ok().and_then(|s| key_seal::open(&s)).as_deref() != Some(key_pem.as_bytes()) {
        let _ = fs::remove_file(sealed_file);
        fs::write(key_file, key_pem)?;
        return Ok(());
    }
    if key_file.exists() {
        fs::remove_file(key_file)?;
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) mod key_seal {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

    const ENTROPY: &[u8] = b"link.tls.key.v1";

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        // SAFETY: on success the API returns a LocalAlloc'd buffer of cbData bytes, freed here once copied.
        let bytes = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize) }.to_vec();
        unsafe { LocalFree(out.pbData.cast()) };
        bytes
    }

    /// DPAPI-seals `data` for the current Windows user.
    pub fn seal(data: &[u8]) -> Option<Vec<u8>> {
        let (input, entropy) = (blob(data), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: all blobs point at live buffers; `out` receives an allocation freed by `take`.
        let ok = unsafe { CryptProtectData(&input, std::ptr::null(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) } != 0;
        ok.then(|| take(out))
    }

    /// Opens what `seal` produced, for the same user; None for anything else.
    pub fn open(sealed: &[u8]) -> Option<Vec<u8>> {
        let (input, entropy) = (blob(sealed), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: as in `seal`.
        let ok = unsafe { CryptUnprotectData(&input, std::ptr::null_mut(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) } != 0;
        ok.then(|| take(out))
    }
}

#[cfg(not(windows))]
pub(crate) mod key_seal {
    pub fn seal(_data: &[u8]) -> Option<Vec<u8>> {
        None
    }
    pub fn open(_sealed: &[u8]) -> Option<Vec<u8>> {
        None
    }
}

fn generate_new_identity_meta(config_dir: &Path) -> Result<(String, String), Box<dyn std::error::Error>> {
    let id = Uuid::new_v4().simple().to_string(); // 32 hex chars (128-bit)
    let hostname = match whoami::fallible::hostname() {
        Ok(h) => h,
        Err(_) => "Windows-PC".to_string(),
    };
    let clean_name = received_device_name(&hostname).unwrap_or_else(|| "Windows PC".to_string());
    
    let stored = StoredIdentity {
        device_id: id.clone(),
        device_name: clean_name.clone(),
    };
    fs::write(config_dir.join("identity.json"), serde_json::to_string_pretty(&stored)?)?;
    Ok((id, clean_name))
}

fn generate_self_signed_cert(common_name: &str) -> Result<(String, String), Box<dyn std::error::Error>> {
    let mut params = CertificateParams::default();
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, common_name);
    params.distinguished_name = dn;
    
    let key_pair = KeyPair::generate()?;
    let cert = params.self_signed(&key_pair)?;
    
    Ok((cert.pem(), key_pair.serialize_pem()))
}

// Protocol packet types this desktop receives and sends. Peers gate their UI on these exact strings
// (the phone shows Presenter only if "link.presenter" is listed, Remote Input only if
// "link.touchpad.request" is, and so on), so this must stay in step with what core/handlers/ handles.
fn incoming_capabilities() -> Vec<String> {
    [
        "link.clipboard", "link.clipboard.connect", "link.battery",
        "link.findmydevice.request", "link.runcommand.request", "link.presenter",
        "link.systemvolume", "link.systemvolume.request", "link.lock.request", "link.lock",
        "link.touchpad.request", "link.mpris.request", "link.telephony", "link.notification",
        "link.flashlight", "link.dnd", "link.rename", "link.rename.request",
        "link.digitizer.session", "link.digitizer",
        "link.remotecontrol.signal", "link.remotecontrol.input",
        "link.fs.request", "link.capabilities", "link.location", "link.location.request",
    ]
    .iter()
    .map(|c| c.to_string())
    .collect()
}

fn outgoing_capabilities() -> Vec<String> {
    [
        "link.clipboard", "link.clipboard.connect", "link.battery",
        "link.findmydevice.request", "link.runcommand",
        "link.systemvolume", "link.lock.request", "link.lock", "link.mpris",
        "link.flashlight", "link.dnd", "link.rename", "link.rename.request",
        "link.telephony.request",
        "link.remotecontrol.signal", "link.remotecontrol.input",
        "link.fs.response", "link.capabilities", "link.location.request", "link.location",
    ]
    .iter()
    .map(|c| c.to_string())
    .collect()
}

const MAX_NAME_LENGTH: usize = 20;

/// Strips characters reserved by the wire format and caps the length. LinkIdentity.java applies
/// the same rule, to its own name and to every name it receives.
pub fn filter_device_name(input: &str) -> String {
    input
        .chars()
        .filter(|c| !"\"',;:.!?()[]<>".contains(*c) && !c.is_control())
        .take(MAX_NAME_LENGTH)
        .collect::<String>()
        .trim()
        .to_string()
}

/// A name another device sent (identity, discovery, rename), filtered the same way as our own;
/// None when nothing usable is left.
pub fn received_device_name(input: &str) -> Option<String> {
    Some(filter_device_name(input)).filter(|n| !n.is_empty())
}

/// Persists a new device name in identity.json and returns the filtered name actually stored.
pub fn save_device_name(config_dir: &Path, new_name: &str) -> Result<String, Box<dyn std::error::Error>> {
    let id_file = config_dir.join("identity.json");
    let filtered = filter_device_name(new_name);
    let mut stored: StoredIdentity = serde_json::from_str(&fs::read_to_string(&id_file)?)?;
    // Nothing usable left after filtering: keep the current name.
    if filtered.is_empty() {
        return Ok(stored.device_name);
    }
    stored.device_name = filtered.clone();
    crate::core::settings::write_atomic(&id_file, serde_json::to_string_pretty(&stored)?)?;
    Ok(filtered)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cert_generation() {
        let res = generate_self_signed_cert("test_device");
        assert!(res.is_ok(), "Cert generation failed: {:?}", res.err());
        let (cert, key) = res.unwrap();
        assert!(cert.contains("BEGIN CERTIFICATE"));
        assert!(key.contains("PRIVATE KEY"));
    }

    #[test]
    fn test_load_or_create_identity() {
        let temp_dir = std::env::temp_dir().join(format!("link_test_{}", Uuid::new_v4()));
        let res = load_or_create_identity(&temp_dir);
        assert!(res.is_ok(), "Load/create identity failed: {:?}", res.err());
        let id = res.unwrap();
        assert_eq!(id.device_id.len(), 32);
        assert!(!id.fingerprint.is_empty());
        let _ = fs::remove_dir_all(&temp_dir);
    }
}
