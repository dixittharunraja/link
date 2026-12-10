use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use crate::core::events::{self, EventSink};

// The sink is process-wide, so the tests that attach one must not overlap.
pub(super) static SINK_LOCK: Mutex<()> = Mutex::new(());

#[derive(Default)]
struct Recording(Mutex<Vec<(String, Value)>>);

impl EventSink for Recording {
    fn emit(&self, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_string(), payload));
    }
}


#[test]
fn emit_reaches_the_attached_sink_then_stops_after_detach() {
    let _guard = SINK_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let sink = Arc::new(Recording::default());
    events::set_sink(Some(sink.clone()));
    events::emit("peer-packet", json!({ "n": 1 }));
    events::set_sink(None);
    events::emit("peer-packet", json!({ "n": 2 }));
    assert_eq!(*sink.0.lock().unwrap(), vec![("peer-packet".to_string(), json!({ "n": 1 }))]);
}

#[tokio::test]
async fn the_core_hears_its_own_events_with_no_sink_attached() {
    let mut rx = events::subscribe();
    events::emit("device-disconnected", json!({ "deviceId": "abc" }));
    loop {
        let (event, payload) = rx.recv().await.unwrap();
        if event == "device-disconnected" && payload["deviceId"] == "abc" {
            break;
        }
    }
}
