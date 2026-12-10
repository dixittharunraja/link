use std::fs;
use std::path::Path;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use rcgen::{CertificateParams, KeyPair, DistinguishedName, DnType};
use base64::Engine;

use crate::core::platform::{KeyError, KeyProtection};
use crate::core::settings::write_atomic;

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
#[serde(rename_all = "camelCase")]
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
    let addresses: Vec<std::net::IpAddr> = interfaces().into_iter().map(|(_, ip)| ip).collect();
    note_local_addresses(&addresses);
    find_tailscale_ip(&addresses)
}

/// Every adapter's address, with the adapter's name (getifaddrs, which works on Android too).
pub fn interfaces() -> Vec<(String, std::net::IpAddr)> {
    if_addrs::get_if_addrs().unwrap_or_default().into_iter().map(|i| { let ip = i.ip(); (i.name, ip) }).collect()
}

/// This device's IPv4 addresses, best first: Wi-Fi and Ethernet, then a phone's own hotspot subnet, then the
/// rest (mobile data, tunnels). The first is the one shown in QR codes, so a PC on the phone's hotspot or Wi-Fi
/// is not handed an address it cannot reach. Loopback, link-local and unspecified addresses are left out.
pub fn rank_local_ips(interfaces: &[(String, std::net::Ipv4Addr)]) -> Vec<std::net::Ipv4Addr> {
    let rank = |name: &str, ip: &std::net::Ipv4Addr| {
        let name = name.to_ascii_lowercase();
        // Virtual switches (Hyper-V/WSL "vEthernet", container "veth") are not the network people are on.
        let virtual_link = name.starts_with("vethernet") || name.starts_with("veth");
        if !virtual_link && ["wlan", "wifi", "wi-fi", "eth"].iter().any(|n| name.contains(n)) {
            0
        } else if ip.octets()[..3] == [192, 168, 43] {
            1
        } else {
            2
        }
    };
    let mut usable: Vec<(u8, std::net::Ipv4Addr)> = Vec::new();
    for (name, ip) in interfaces {
        if ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() {
            continue;
        }
        let r = rank(name, ip);
        match usable.iter_mut().find(|(_, seen)| seen == ip) {
            Some(entry) => entry.0 = entry.0.min(r),
            None => usable.push((r, *ip)),
        }
    }
    usable.sort_by_key(|(r, _)| *r); // stable: ties keep the adapters' order
    usable.into_iter().map(|(_, ip)| ip).collect()
}

/// This device's IPv4 addresses, ranked (rank_local_ips), with the first as the primary one.
pub fn get_local_ips() -> (Option<String>, Vec<String>) {
    let v4: Vec<(String, std::net::Ipv4Addr)> = interfaces()
        .into_iter()
        .filter_map(|(name, ip)| match ip {
            std::net::IpAddr::V4(v4) => Some((name, v4)),
            std::net::IpAddr::V6(_) => None,
        })
        .collect();
    let ips: Vec<String> = rank_local_ips(&v4).iter().map(|ip| ip.to_string()).collect();
    (ips.first().cloned(), ips)
}

#[cfg(desktop)]
pub fn get_config_dir() -> std::path::PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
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

/// What the host knows about this device that the core cannot: its default name (the PC's host name, the
/// phone's model) and its type ("desktop", "phone", "tv"), which peers use for icons and TV-only controls.
#[derive(Debug, Clone, uniffi::Record)]
pub struct DeviceProfile {
    pub default_name: String,
    pub device_type: String,
}

/// The name used when neither the stored name nor the host's default survives the filter.
const FALLBACK_NAME: &str = "Link device";

/// Ids are 32 to 38 letters, digits, dashes or underscores: what both sides generate, and safe in a path.
pub fn is_valid_device_id(id: &str) -> bool {
    (32..=38).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn load_or_create_identity(config_dir: &Path, keys: &dyn KeyProtection, device: &DeviceProfile) -> Result<DeviceIdentity, Box<dyn std::error::Error>> {
    fs::create_dir_all(config_dir)?;
    let id_file = config_dir.join("identity.json");
    let cert_file = config_dir.join("cert.pem");
    let key_file = config_dir.join("key.pem");

    let stored = fs::read_to_string(&id_file)
        .ok()
        .and_then(|content| serde_json::from_str::<StoredIdentity>(&content).ok())
        .filter(|stored| is_valid_device_id(&stored.device_id));
    let (device_id, device_name) = match stored {
        Some(stored) => {
            let name = received_device_name(&stored.device_name).unwrap_or_else(|| FALLBACK_NAME.to_string());
            (stored.device_id, name)
        }
        // Peers pinned the certificate and know this device by the id it was made for: a new id beside it would
        // make every paired device see a stranger, so an unreadable identity file takes the id back from it.
        None => match fs::read_to_string(&cert_file).ok().and_then(|pem| cert_device_id(&pem)) {
            Some(id) => write_identity_meta(config_dir, id, device)?,
            None => write_identity_meta(config_dir, Uuid::new_v4().simple().to_string(), device)?,
        },
    };

    let sealed_file = config_dir.join(SEALED_KEY_FILE);
    let existing = if cert_file.exists() && (sealed_file.exists() || key_file.exists()) {
        let cert = fs::read_to_string(&cert_file)?;
        match load_private_key(&key_file, &sealed_file, keys)? {
            Some(key) => Some((cert, key)),
            None => {
                // Sealed by a key the host no longer has (an account password reset by an administrator, a phone
                // restored from a backup): the key is gone, so a new identity is made and devices must pair again.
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
            // An old certificate goes first, then the key, then the certificate, each file whole (written aside,
            // synced, renamed): a crash anywhere leaves either no certificate (made again next start) or a pair
            // that matches, never a new key beside the old certificate.
            if cert_file.exists() {
                fs::remove_file(&cert_file)?;
            }
            store_private_key(&key, &key_file, &sealed_file, keys)?;
            write_atomic(&cert_file, &cert)?;
            (cert, key)
        }
    };

    let fingerprint = compute_cert_fingerprint(&cert_pem);
    let (ip_address, ip_addresses) = get_local_ips();

    Ok(DeviceIdentity {
        device_id,
        device_name,
        device_type: device.device_type.clone(),
        incoming_capabilities: for_device(incoming_capabilities(), &device.device_type),
        outgoing_capabilities: for_device(outgoing_capabilities(), &device.device_type),
        visibility: true,
        cert_pem,
        key_pem,
        fingerprint,
        ip_address,
        ip_addresses,
    })
}

// The TLS private key at rest, sealed by what the host supplies (platform::KeyProtection). A key.pem (a
// platform with nothing to seal with, or sealing that failed) is sealed once protection works (same key, so the
// certificate, fingerprint and every pairing stay) and removed once the sealed copy reads back.
const SEALED_KEY_FILE: &str = "key.sealed";

/// The stored key; None when there is none or it can never be opened again; an error when the key store
/// cannot answer now (the start fails and the next one tries again, so a passing error never replaces it).
fn load_private_key(key_file: &Path, sealed_file: &Path, keys: &dyn KeyProtection) -> Result<Option<String>, KeyError> {
    if sealed_file.exists() {
        let Ok(sealed) = fs::read(sealed_file) else { return Ok(None) };
        return Ok(keys.open(sealed)?.and_then(|bytes| String::from_utf8(bytes).ok()));
    }
    let Ok(key) = fs::read_to_string(key_file) else { return Ok(None) };
    // On any failure the plaintext file stays and is used, so nothing breaks.
    if store_private_key(&key, key_file, sealed_file, keys).is_err() {
        log::warn!("Could not seal the TLS key; it stays in key.pem");
    }
    Ok(Some(key))
}

/// Writes the key sealed when sealing works (and reads back), removing any plaintext copy; else as PEM.
fn store_private_key(key_pem: &str, key_file: &Path, sealed_file: &Path, keys: &dyn KeyProtection) -> Result<(), Box<dyn std::error::Error>> {
    let opens = |sealed: &[u8]| keys.open(sealed.to_vec()).ok().flatten().as_deref() == Some(key_pem.as_bytes());
    let Some(sealed) = keys.seal(key_pem.as_bytes().to_vec()).ok().flatten().filter(|s| opens(s)) else {
        write_atomic(key_file, key_pem)?;
        // A sealed copy that is left would be read first next time, fail to open again, and replace the
        // identity on every start.
        if sealed_file.exists() {
            fs::remove_file(sealed_file)?;
        }
        return Ok(());
    };
    write_atomic(sealed_file, &sealed)?;
    if !fs::read(sealed_file).is_ok_and(|s| opens(&s)) {
        let _ = fs::remove_file(sealed_file);
        write_atomic(key_file, key_pem)?;
        return Ok(());
    }
    if key_file.exists() {
        fs::remove_file(key_file)?;
    }
    Ok(())
}

/// The device id a certificate was made for (its common name), when it is a valid id.
fn cert_device_id(cert_pem: &str) -> Option<String> {
    let clean: String = cert_pem.lines().filter(|l| !l.starts_with("-----")).collect();
    let der = base64::engine::general_purpose::STANDARD.decode(clean.as_bytes()).ok()?;
    let (_, cert) = x509_parser::parse_x509_certificate(&der).ok()?;
    let id = cert.subject().iter_common_name().next()?.as_str().ok()?.to_string();
    is_valid_device_id(&id).then_some(id)
}

fn write_identity_meta(config_dir: &Path, id: String, device: &DeviceProfile) -> Result<(String, String), Box<dyn std::error::Error>> {
    let clean_name = received_device_name(&device.default_name).unwrap_or_else(|| FALLBACK_NAME.to_string());

    let stored = StoredIdentity {
        device_id: id.clone(),
        device_name: clean_name.clone(),
    };
    write_atomic(&config_dir.join("identity.json"), serde_json::to_string_pretty(&stored)?)?;
    Ok((id, clean_name))
}

fn generate_self_signed_cert(common_name: &str) -> Result<(String, String), Box<dyn std::error::Error>> {
    let mut params = CertificateParams::default();
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, common_name);
    params.distinguished_name = dn;
    
    // P-256 by name: the rendezvous service checks P-256 signatures, and rcgen's default has changed before.
    let key_pair = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)?;
    let cert = params.self_signed(&key_pair)?;
    
    Ok((cert.pem(), key_pair.serialize_pem()))
}

/// A TV stays where it is installed, has no flashlight and no GPS, and ringing it is pointless (and loud in a
/// living room), so peers are not offered those controls.
fn for_device(capabilities: Vec<String>, device_type: &str) -> Vec<String> {
    const NOT_ON_A_TV: [&str; 3] = ["link.flashlight", "link.findmydevice.request", "link.location.request"];
    if device_type != "tv" {
        return capabilities;
    }
    capabilities.into_iter().filter(|c| !NOT_ON_A_TV.contains(&c.as_str())).collect()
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
        "link.capabilities", "link.location", "link.location.request",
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
        "link.capabilities", "link.location.request", "link.location",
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

