// The identity key at rest is sealed by whatever the host supplies (DPAPI on Windows, the Android Keystore on a
// phone). These fakes stand in for a host so the rules are checked without an OS.
use crate::core::identity::load_or_create_identity;
use crate::core::platform::{KeyError, KeyProtection, NoKeyProtection};

use super::helpers::TempDir;

/// Seals by XOR with a tag byte it checks on open.
struct XorKeys;
impl KeyProtection for XorKeys {
    fn seal(&self, plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(Some(std::iter::once(0xA5).chain(plain.into_iter().map(|b| b ^ 0x5a)).collect()))
    }
    fn open(&self, sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        let Some((&tag, body)) = sealed.split_first() else { return Ok(None) };
        Ok((tag == 0xA5).then(|| body.iter().map(|b| b ^ 0x5a).collect()))
    }
}

/// A protector whose key is gone for good (a restored backup, a reset Keystore): nothing opens or seals.
struct RefusingKeys;
impl KeyProtection for RefusingKeys {
    fn seal(&self, _plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(None)
    }
    fn open(&self, _sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(None)
    }
}

/// A protector that cannot answer right now (the Keystore busy just after boot).
struct UnavailableKeys;
impl KeyProtection for UnavailableKeys {
    fn seal(&self, _plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Err(KeyError::Unavailable { reason: "busy".into() })
    }
    fn open(&self, _sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Err(KeyError::Unavailable { reason: "busy".into() })
    }
}

#[test]
fn a_new_identity_is_written_sealed_by_the_host_protector() {
    let dir = TempDir::new("keys-sealed");
    let first = load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    assert!(dir.path().join("key.sealed").exists());
    assert!(!dir.path().join("key.pem").exists(), "no plaintext key");
    let sealed = std::fs::read(dir.path().join("key.sealed")).unwrap();
    assert!(!String::from_utf8_lossy(&sealed).contains("PRIVATE KEY"));
    assert_eq!(load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap().fingerprint, first.fingerprint);
}

#[test]
fn a_key_the_protector_cannot_open_makes_a_new_identity() {
    let dir = TempDir::new("keys-refused");
    let first = load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    let after = load_or_create_identity(dir.path(), &RefusingKeys, &super::helpers::desktop_profile()).expect("a new identity, not an error");
    assert_ne!(after.fingerprint, first.fingerprint);
}

#[test]
fn without_protection_the_key_stays_as_pem() {
    let dir = TempDir::new("keys-none");
    let first = load_or_create_identity(dir.path(), &NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    assert!(dir.path().join("key.pem").exists());
    assert_eq!(load_or_create_identity(dir.path(), &NoKeyProtection, &super::helpers::desktop_profile()).unwrap().fingerprint, first.fingerprint);
}

#[test]
fn a_plaintext_key_is_sealed_once_protection_works() {
    let dir = TempDir::new("keys-upgrade");
    let first = load_or_create_identity(dir.path(), &NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    let sealed = load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    assert_eq!(sealed.fingerprint, first.fingerprint);
    assert!(dir.path().join("key.sealed").exists());
    assert!(!dir.path().join("key.pem").exists());
}

#[cfg(windows)]
#[test]
fn dpapi_seals_a_new_identity_and_keeps_it() {
    use crate::core::platform::windows::Dpapi;
    let dir = TempDir::new("keys-dpapi");
    let first = load_or_create_identity(dir.path(), &Dpapi, &super::helpers::desktop_profile()).unwrap();
    assert!(dir.path().join("key.sealed").exists());
    assert!(!dir.path().join("key.pem").exists());
    assert_eq!(load_or_create_identity(dir.path(), &Dpapi, &super::helpers::desktop_profile()).unwrap().fingerprint, first.fingerprint);
}

#[cfg(windows)]
#[test]
fn a_dpapi_sealed_key_opens_only_with_its_own_entropy_and_bytes() {
    use crate::core::platform::windows::Dpapi;
    let sealed = Dpapi.seal(b"secret key".to_vec()).unwrap().unwrap();
    assert_eq!(Dpapi.open(sealed.clone()).unwrap().as_deref(), Some(&b"secret key"[..]));
    let mut tampered = sealed;
    let last = tampered.len() - 1;
    tampered[last] ^= 1;
    assert_eq!(Dpapi.open(tampered).unwrap(), None);
}

#[test]
fn a_key_that_stays_unopenable_is_replaced_once_not_on_every_start() {
    let dir = TempDir::new("keys-refused-again");
    load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    let second = load_or_create_identity(dir.path(), &RefusingKeys, &super::helpers::desktop_profile()).unwrap();
    let third = load_or_create_identity(dir.path(), &RefusingKeys, &super::helpers::desktop_profile()).unwrap();
    assert_eq!(third.fingerprint, second.fingerprint, "every start would otherwise break every pairing");
}

#[test]
fn a_protector_that_cannot_answer_fails_the_start_and_keeps_the_identity() {
    let dir = TempDir::new("keys-unavailable");
    let first = load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    assert!(load_or_create_identity(dir.path(), &UnavailableKeys, &super::helpers::desktop_profile()).is_err());
    let later = load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    assert_eq!(later.fingerprint, first.fingerprint, "a passing error must not replace the identity");
}

/// Cannot open the old key, and notes whether the old certificate was still on disk when the new key was handed
/// over to be written.
struct WatchingKeys {
    cert: std::path::PathBuf,
    cert_present_at_seal: std::sync::atomic::AtomicBool,
}
impl KeyProtection for WatchingKeys {
    fn seal(&self, _plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        self.cert_present_at_seal.store(self.cert.exists(), std::sync::atomic::Ordering::SeqCst);
        Ok(None)
    }
    fn open(&self, _sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(None)
    }
}

#[test]
fn a_crash_while_replacing_the_key_never_pairs_it_with_the_old_certificate() {
    // The new key is written before the new certificate; were the old certificate still there, a crash in
    // between would load a key and a certificate that do not match, on every start.
    let dir = TempDir::new("keys-replace-order");
    load_or_create_identity(dir.path(), &XorKeys, &super::helpers::desktop_profile()).unwrap();
    let keys = WatchingKeys { cert: dir.path().join("cert.pem"), cert_present_at_seal: true.into() };
    load_or_create_identity(dir.path(), &keys, &super::helpers::desktop_profile()).unwrap();
    assert!(!keys.cert_present_at_seal.load(std::sync::atomic::Ordering::SeqCst), "the old certificate goes first");
}
