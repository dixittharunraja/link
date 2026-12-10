use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::core::transport::DeviceManager;

// Explorer's right-click "Send to" menu. Link keeps one shortcut per paired device in the user's
// SendTo folder, named "<device> (Link)". Choosing one starts Link as
//     link.exe --send-to <deviceId> <file or folder> ...
// (or hands that command line to the running copy, see desktop.rs), which offers the items to the device.
pub const ARG: &str = "--send-to";
const CONNECT_WAIT: Duration = Duration::from_secs(20);

/// The device and items named by a "Send to" command line, if it is one.
pub fn parse_args(args: &[String]) -> Option<(String, Vec<PathBuf>)> {
    let at = args.iter().position(|a| a == ARG)?;
    let device_id = args.get(at + 1)?.clone();
    let paths = args[at + 2..].iter().filter(|a| !a.starts_with("--")).map(PathBuf::from).collect::<Vec<_>>();
    (!paths.is_empty()).then_some((device_id, paths))
}

fn notify(title: &str, body: &str) {
    crate::core::events::notify(title, body);
}

/// Sends the items chosen in Explorer, waiting briefly for the device when Link has just started.
pub async fn handle(manager: Arc<DeviceManager>, device_id: String, paths: Vec<PathBuf>) {
    let name = manager.stores.trust_store.read().await.get(&device_id).map(|d| d.device_name.clone());
    let Some(name) = name else {
        notify("Couldn't send files", "That device is no longer paired with this PC.");
        return;
    };
    let waited = tokio::time::Instant::now();
    loop {
        if manager.net.active_peers.read().await.get(&device_id).is_some_and(|p| p.trusted) {
            break;
        }
        if waited.elapsed() > CONNECT_WAIT {
            notify("Couldn't send files", &format!("{} is not connected. Open Link on it and try again.", name));
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    if let Err(e) = manager.send_files(&device_id, paths.iter().map(|p| p.display().to_string()).collect()).await {
        notify("Couldn't send files", &e.message);
    }
}

/// Keeps the SendTo shortcuts in step with the paired devices: new pairings and renames appear, unpaired
/// devices disappear. Runs when the trust store changes (and once at start); the shortcuts are only
/// rewritten when the set of devices and names changed. A rewrite that failed is tried again on the next
/// change, or after RETRY at the latest.
pub fn start_shortcut_sync(manager: Arc<DeviceManager>) {
    const RETRY: Duration = Duration::from_secs(60);
    crate::core::runtime::spawn(async move {
        let mut changes = manager.stores.trust_store.read().await.subscribe();
        let mut applied: Option<BTreeMap<String, String>> = None;
        loop {
            let wanted: BTreeMap<String, String> =
                manager.stores.trust_store.read().await.list().into_iter().map(|d| (d.device_id, d.device_name)).collect();
            let failed = applied.as_ref() != Some(&wanted) && !crate::core::platform::os::apply_send_to(&wanted).await;
            if !failed {
                applied = Some(wanted);
            }
            let changed = async {
                if failed {
                    let _ = tokio::time::timeout(RETRY, changes.changed()).await;
                    Ok(())
                } else {
                    changes.changed().await
                }
            };
            if changed.await.is_err() {
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_send_to_command_line() {
        let args: Vec<String> = ["link.exe", "--send-to", "abc", "C:\\a b\\x.txt", "D:\\pics"].iter().map(|s| s.to_string()).collect();
        let (id, paths) = parse_args(&args).unwrap();
        assert_eq!(id, "abc");
        assert_eq!(paths, vec![PathBuf::from("C:\\a b\\x.txt"), PathBuf::from("D:\\pics")]);
        assert!(parse_args(&["link.exe".to_string(), "--minimized".to_string()]).is_none());
        assert!(parse_args(&["link.exe".to_string(), "--send-to".to_string(), "abc".to_string()]).is_none());
    }
}
