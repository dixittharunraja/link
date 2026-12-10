// The device's own state, reported by the platform (platform::Device, DeviceWatch) and pushed to paired devices:
// each change goes only to the devices allowed to see it. The platform reports only while a paired device is
// connected, so nothing listens to the OS when there is nobody to tell.

use std::sync::{Arc, Weak};

use serde_json::json;

use crate::core::packet::LinkPacket;
use crate::core::mirror;
use crate::core::platform::{self, CallEvent, DeviceNews, DeviceWatch, PhoneNotification};
use crate::core::transport::DeviceManager;

impl DeviceManager {
    /// Starts reading what the platform reports. Once per core.
    pub(crate) fn start_device_news(self: &Arc<Self>) {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        if self.features.device_news.set(Arc::new(DeviceWatch::new(tx))).is_err() {
            return;
        }
        let weak: Weak<Self> = Arc::downgrade(self);
        crate::core::runtime::spawn(async move {
            while let Some(news) = rx.recv().await {
                let Some(mgr) = weak.upgrade() else { return };
                mgr.on_device_news(news).await;
            }
        });
    }

    /// Asks the platform to report changes while a paired device is connected, and to stop after the last one
    /// went. Called on every connect and disconnect.
    pub(crate) async fn refresh_device_watch(&self) {
        let Some(news) = self.features.device_news.get().cloned() else { return };
        let _turn = self.features.device_watch_turn.lock().await;
        let connected = !self.paired_peer_ids().await.is_empty();
        {
            let mut state = self.plugin_state.lock().await;
            if state.device_watching == connected {
                return;
            }
            state.device_watching = connected;
            // Calls that changed while nobody watched were never seen: start from no call. The bumped wait
            // also retires a pending number wait.
            let wait = state.call.wait + 1;
            state.call = CallTrack { wait, ..CallTrack::default() };
        }
        let device = self.platform().device.clone();
        if connected {
            let locked = platform::blocking({
                let device = device.clone();
                move || device.locked()
            })
            .await
            .flatten();
            self.plugin_state.lock().await.locked = locked;
        }
        if platform::blocking(move || device.watch(connected, news)).await.is_none() {
            log::warn!("The platform's device adapter failed to {} watching", if connected { "start" } else { "stop" });
        }
    }

    /// The permission keys this device carries out: the core's own and the platform's.
    pub(crate) async fn implemented_keys(&self) -> Vec<String> {
        let device = self.platform().device.clone();
        let extra = platform::blocking(move || device.features()).await.unwrap_or_default();
        crate::core::permissions::implemented(&extra)
    }

    async fn on_device_news(self: &Arc<Self>, news: DeviceNews) {
        match news {
            DeviceNews::Clipboard(text) => {
                if let Some(text) = self.features.clipboard.local_copy(text) {
                    self.broadcast_permitted("clipboard", || LinkPacket::new("link.clipboard", json!({ "content": text }))).await;
                }
            }
            DeviceNews::Locked(now) => {
                let changed = {
                    let mut state = self.plugin_state.lock().await;
                    let changed = state.locked != Some(now);
                    state.locked = Some(now);
                    changed
                };
                if changed {
                    self.broadcast_paired(|| crate::core::host::lock_packet(now, None)).await;
                }
            }
            DeviceNews::Battery => self.refresh_battery().await,
            DeviceNews::Volume => self.refresh_volume().await,
            DeviceNews::Media => self.refresh_media().await,
            DeviceNews::Torch(on) => self.broadcast_permitted("flashlight", || torch_packet(on)).await,
            DeviceNews::Dnd => {
                if let Some(dnd) = self.read_device(|d| d.dnd()).await {
                    self.broadcast_permitted("dnd", || dnd_packet(dnd)).await;
                }
            }
            DeviceNews::Notification(n) => self.mirror_notification(&n).await,
            DeviceNews::NotificationRemoved(id) => {
                // Only for one that was shown: forwarding a secret one's removal would tell a peer it existed.
                if !self.plugin_state.lock().await.mirrored_notifications.remove(&id) {
                    return;
                }
                self.broadcast_permitted("notification", || LinkPacket::new("link.notification", json!({ "id": id, "isCancel": true }))).await;
            }
            DeviceNews::Call { event, number, contact, photo_png } => self.on_call(event, number, contact, photo_png).await,
        }
    }

    /// Sends a notification to each device allowed to see it, as much of it as it may see.
    async fn mirror_notification(&self, n: &PhoneNotification) {
        // A secret one is shown to no one, so it neither uses up its app's icon nor is remembered for removal.
        if mirror::notification_body(n, false).is_none() {
            return;
        }
        self.plugin_state.lock().await.mirrored_notifications.insert(n.id.clone());
        for id in self.paired_peer_ids().await {
            if !self.allowed(&id, "notification") {
                continue;
            }
            let first = n.icon_png.is_some() && self.plugin_state.lock().await.icons_sent.entry(id.clone()).or_default().insert(n.package.clone());
            if let Some(body) = mirror::notification_body(n, first) {
                let _ = self.send_link_packet(&id, LinkPacket::new("link.notification", body)).await;
            }
        }
    }

    /// The phone's call state changed, or the ringing call's number arrived. A ring with no number waits
    /// CALL_NUMBER_WAIT for it (hidden caller ID still rings after that); the end cancels what was sent last, and
    /// an unanswered ring is also a missed call.
    async fn on_call(self: &Arc<Self>, event: CallEvent, number: Option<String>, contact: Option<String>, photo: Option<Vec<u8>>) {
        let (send, wait) = {
            let mut state = self.plugin_state.lock().await;
            let call = &mut state.call;
            let changed = call.state != Some(event);
            let number_arrived = !changed && number.is_some() && call.number.is_none();
            if !changed && !number_arrived {
                return;
            }
            call.state = Some(event);
            call.wait += 1;
            if number.is_some() {
                (call.number, call.contact, call.photo) = (number, contact, photo);
            }
            let mut send = Vec::new();
            match event {
                CallEvent::Ringing if call.number.is_none() => {}
                CallEvent::Ringing | CallEvent::Talking => {
                    let body = call.body(if event == CallEvent::Ringing { "ringing" } else { "talking" });
                    call.last = Some(body.clone());
                    send.push(body);
                }
                CallEvent::Ended => {
                    if let Some(last) = call.last.take() {
                        send.push(mirror::cancel_body(&last));
                        if last["event"] == "ringing" {
                            send.push(call.body("missedCall"));
                        }
                    }
                    (call.number, call.contact, call.photo) = (None, None, None);
                }
            }
            (send, (event == CallEvent::Ringing && call.number.is_none()).then_some(call.wait))
        };
        for body in send {
            self.broadcast_permitted("telephony", || LinkPacket::new("link.telephony", body.clone())).await;
        }
        if let Some(wait) = wait {
            let weak = Arc::downgrade(self);
            crate::core::runtime::spawn(async move {
                tokio::time::sleep(CALL_NUMBER_WAIT).await;
                let Some(mgr) = weak.upgrade() else { return };
                let body = {
                    let mut state = mgr.plugin_state.lock().await;
                    let call = &mut state.call;
                    if call.wait != wait || call.state != Some(CallEvent::Ringing) {
                        return;
                    }
                    let body = call.body("ringing");
                    call.last = Some(body.clone());
                    body
                };
                mgr.broadcast_permitted("telephony", || LinkPacket::new("link.telephony", body.clone())).await;
            });
        }
    }

    /// One read from the platform's device adapter, off the runtime; None when it has no answer or threw.
    pub(crate) async fn read_device<T: Send + 'static>(&self, read: impl FnOnce(&dyn platform::Device) -> Option<T> + Send + 'static) -> Option<T> {
        let device = self.platform().device.clone();
        platform::blocking(move || read(device.as_ref())).await.flatten()
    }
}

/// How long a ring with no number yet waits for it.
const CALL_NUMBER_WAIT: std::time::Duration = std::time::Duration::from_millis(800);

/// This phone's call as told to paired devices.
#[derive(Default)]
pub(crate) struct CallTrack {
    state: Option<CallEvent>,
    number: Option<String>,
    contact: Option<String>,
    photo: Option<Vec<u8>>,
    /// What was sent last, for the cancel.
    last: Option<serde_json::Value>,
    /// Bumped on every change, so a ring's wait knows it was overtaken.
    wait: u64,
}

impl CallTrack {
    fn body(&self, event: &str) -> serde_json::Value {
        mirror::call_body(event, self.number.as_deref(), self.contact.as_deref(), self.photo.as_deref())
    }
}

pub(crate) fn torch_packet(on: bool) -> LinkPacket {
    LinkPacket::new("link.flashlight", json!({ "enabled": on }))
}

pub(crate) fn dnd_packet(dnd: platform::DndState) -> LinkPacket {
    LinkPacket::new("link.dnd", json!({ "enabled": dnd.enabled, "granted": dnd.granted }))
}
