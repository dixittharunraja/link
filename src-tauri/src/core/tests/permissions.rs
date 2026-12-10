// Per-device permissions decide what a paired device may do on this PC. These tests pin down the rules:
// simple controls are always allowed, everything else needs the switch, and decisions survive a restart.

use serde_json::json;

use super::helpers::TempDir;
use crate::core::permissions::{implemented, PairRoute, PermissionStore, ALL_PERMISSION_KEYS, CORE_KEYS, RECOMMENDED_KEYS, UNGATED_KEYS};

const PHONE: &str = "phone-0123456789abcdef0123456789ab";

/// Keys that are behind a switch (everything that is not always allowed).
fn gated_keys() -> Vec<&'static str> {
    ALL_PERMISSION_KEYS.iter().copied().filter(|k| !UNGATED_KEYS.contains(k)).collect()
}

#[test]
fn an_unknown_device_gets_nothing_that_needs_a_switch() {
    let dir = TempDir::new("perm-unknown");
    let store = PermissionStore::load(dir.path());
    for key in gated_keys() {
        assert!(!store.check("someone-else", key), "{key} must be denied without a grant");
    }
}

#[test]
fn simple_controls_are_always_allowed() {
    let dir = TempDir::new("perm-ungated");
    let store = PermissionStore::load(dir.path());
    for key in UNGATED_KEYS {
        assert!(store.check(PHONE, key), "{key} is meant to need no switch");
    }
}

#[test]
fn a_device_paired_here_starts_with_the_recommended_set_and_its_setup_step_due() {
    let dir = TempDir::new("perm-defaults");
    let mut store = PermissionStore::load(dir.path());
    store.init_defaults(PHONE, PairRoute::Here);
    for key in ALL_PERMISSION_KEYS {
        let expected = UNGATED_KEYS.contains(key) || RECOMMENDED_KEYS.contains(key);
        assert_eq!(store.check(PHONE, key), expected, "{key}");
    }
    for powerful in ["fileaccess", "runcommand", "remoteinput", "remotecontrol"] {
        assert!(!store.check(PHONE, powerful), "{powerful} stays off until the user turns it on");
    }
    assert_eq!(store.setup_pending(), vec![PHONE.to_string()]);
    drop(store);

    let reloaded = PermissionStore::load(dir.path());
    assert!(reloaded.check(PHONE, "clipboard") && !reloaded.check(PHONE, "fileaccess"), "saved");
    assert!(reloaded.is_setup_pending(PHONE), "the setup step is still due after a restart");
}

#[test]
fn a_device_introduced_by_the_pool_gets_nothing_behind_a_switch_until_set_up() {
    let dir = TempDir::new("perm-pool");
    let mut store = PermissionStore::load(dir.path());
    store.init_defaults(PHONE, PairRoute::Pool);
    for key in ALL_PERMISSION_KEYS {
        assert_eq!(store.check(PHONE, key), UNGATED_KEYS.contains(key), "{key}");
    }
    assert!(store.is_setup_pending(PHONE));
    store.complete_setup(PHONE);
    assert!(!store.is_setup_pending(PHONE));
    assert!(!PermissionStore::load(dir.path()).is_setup_pending(PHONE), "answering the step is saved");
}

#[test]
fn a_permission_added_later_starts_off_and_keeps_a_choice() {
    let dir = TempDir::new("perm-fill");
    let mut store = PermissionStore::load(dir.path());
    // Paired by an older version: no "location" key, and clipboard switched off by the user.
    store.replace(json!({ PHONE: { "clipboard": false, "flashlight": true } }));
    store.fill_missing(PHONE);
    assert!(!store.check(PHONE, "location"), "a new switch starts off until the user turns it on");
    assert!(!store.check(PHONE, "runcommand"));
    assert!(!store.check(PHONE, "clipboard"), "the user's choice is kept");
    assert_eq!(store.all()[PHONE]["dnd"], json!(true), "a simple control starts on");
    assert_eq!(PermissionStore::load(dir.path()).all()[PHONE]["location"], json!(false), "the filled value is saved");
}

#[test]
fn turning_a_switch_off_blocks_that_feature_only() {
    let dir = TempDir::new("perm-revoke");
    let mut store = PermissionStore::load(dir.path());
    store.init_defaults(PHONE, PairRoute::Here);

    let mut all = store.all();
    all[PHONE]["fileaccess"] = json!(false);
    store.replace(all);

    assert!(!store.check(PHONE, "fileaccess"));
    assert!(store.check(PHONE, "clipboard"), "other switches are untouched");
    assert!(!store.effective(PHONE, &implemented(&[])).contains(&"fileaccess".to_string()));

    let reloaded = PermissionStore::load(dir.path());
    assert!(!reloaded.check(PHONE, "fileaccess"), "the change is saved");
}

#[test]
fn a_simple_control_cannot_be_switched_off_by_a_stored_value() {
    let dir = TempDir::new("perm-ungated-stored");
    let mut store = PermissionStore::load(dir.path());
    store.replace(json!({ PHONE: { "lock": false, "systemvolume": false } }));
    assert!(store.check(PHONE, "lock"));
    assert!(store.check(PHONE, "systemvolume"));
}

#[test]
fn forgetting_a_device_removes_all_of_its_grants() {
    let dir = TempDir::new("perm-delete");
    let mut store = PermissionStore::load(dir.path());
    store.init_defaults(PHONE, PairRoute::Here);
    store.delete(PHONE);
    for key in gated_keys() {
        assert!(!store.check(PHONE, key), "{key} must be gone after forgetting the device");
    }
    assert!(PermissionStore::load(dir.path()).all().get(PHONE).is_none(), "removal is saved");
}

#[test]
fn effective_lists_only_features_this_pc_implements() {
    let dir = TempDir::new("perm-effective");
    let mut store = PermissionStore::load(dir.path());
    store.init_defaults(PHONE, PairRoute::Here);
    let keys = implemented(&["systemvolume".to_string(), "lock".to_string(), "nonsense".to_string()]);
    assert!(keys.iter().all(|k| ALL_PERMISSION_KEYS.contains(&k.as_str())), "only known keys are advertised");
    assert!(CORE_KEYS.iter().all(|k| keys.contains(&k.to_string())));
    let effective = store.effective(PHONE, &keys);
    for key in &effective {
        assert!(keys.contains(key), "{key} is advertised but not implemented");
    }
    // A device paired here gets the implemented features that are simple controls or in the Recommended set.
    let expected = keys.iter().filter(|k| UNGATED_KEYS.contains(&k.as_str()) || RECOMMENDED_KEYS.contains(&k.as_str())).count();
    assert_eq!(effective.len(), expected);
}

#[test]
fn a_corrupt_permissions_file_denies_rather_than_crashes() {
    let dir = TempDir::new("perm-corrupt");
    std::fs::write(dir.path().join("device-permissions.json"), "{ this is not json").unwrap();
    let store = PermissionStore::load(dir.path());
    assert!(!store.check(PHONE, "fileaccess"));
    assert!(store.check(PHONE, "lock"), "always-allowed controls still work");
}

#[test]
fn a_record_missing_keys_keeps_them_off() {
    // No carry-over from the old "unset means on" rule: installed copies are not kept compatible.
    let dir = TempDir::new("perm-no-carry-over");
    std::fs::write(dir.path().join("device-permissions.json"), json!({ PHONE: { "clipboard": false } }).to_string()).unwrap();
    let store = PermissionStore::load(dir.path());
    assert!(!store.check(PHONE, "fileaccess"));
    assert!(!dir.path().join("permission-model-v2").exists(), "no migration marker");
}

#[test]
fn forgetting_a_device_also_drops_its_pending_setup() {
    let dir = TempDir::new("perm-forget-setup");
    let mut store = PermissionStore::load(dir.path());
    store.init_defaults(PHONE, PairRoute::Here);
    assert!(store.is_setup_pending(PHONE));
    store.delete(PHONE);
    assert!(!store.is_setup_pending(PHONE));
}

#[test]
fn a_non_boolean_stored_value_counts_as_off() {
    let dir = TempDir::new("perm-non-bool");
    std::fs::write(dir.path().join("device-permissions.json"), json!({ PHONE: { "fileaccess": "yes", "clipboard": 1 } }).to_string()).unwrap();
    let store = PermissionStore::load(dir.path());
    assert!(!store.check(PHONE, "fileaccess"));
    assert!(!store.check(PHONE, "clipboard"));
}

#[test]
fn the_seeded_keys_have_no_duplicates() {
    let unique: std::collections::BTreeSet<_> = ALL_PERMISSION_KEYS.iter().collect();
    assert_eq!(unique.len(), ALL_PERMISSION_KEYS.len());
}
