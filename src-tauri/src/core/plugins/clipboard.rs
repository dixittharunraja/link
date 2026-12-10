// Text clipboard sync: which copies are news for peers, and when this device's clipboard last changed. The OS
// clipboard itself is the platform's (platform::Device). Images and copied files are not synced.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Default)]
struct State {
    // The last text seen on the clipboard or written there for a peer. Only text that differs from it is news,
    // so a remote value is never echoed back to its sender, and the next real copy is never swallowed (a
    // one-shot "skip the next change" flag could eat it when the write sent no event).
    last_seen: String,
    updated_at: i64,
}

/// This device's clipboard guard, one per core.
#[derive(Default)]
pub struct Guard(Mutex<Option<State>>);

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl Guard {
    /// Runs `f` on the state, first filling it from `current` (the clipboard as the platform reads it now).
    fn with_state<T>(&self, current: impl FnOnce() -> Option<String>, f: impl FnOnce(&mut State) -> T) -> T {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let state = guard.get_or_insert_with(|| State { last_seen: current().unwrap_or_default(), updated_at: now_ms() });
        f(state)
    }

    /// The text the platform says was copied, if it is news.
    pub fn local_copy(&self, text: String) -> Option<String> {
        self.with_state(|| None, |state| {
            if text == state.last_seen {
                return None;
            }
            state.last_seen = text.clone();
            if text.is_empty() {
                return None;
            }
            state.updated_at = now_ms();
            Some(text)
        })
    }

    /// A peer's text is about to be written to the clipboard: its copy event is not news.
    pub fn apply_remote(&self, text: &str) {
        self.with_state(|| None, |state| {
            state.last_seen = text.to_string();
            state.updated_at = now_ms();
        });
    }

    /// (content, timestamp) sent to a peer right after it connects, so it can adopt the newer value. `current`
    /// is the clipboard now when the platform can read it: a copy made while nothing listened counts as made now.
    pub fn snapshot(&self, current: Option<String>) -> (String, i64) {
        let first = current.clone();
        self.with_state(|| first, |state| {
            if let Some(text) = current.filter(|t| !t.is_empty() && *t != state.last_seen) {
                state.last_seen = text;
                state.updated_at = now_ms();
            }
            (state.last_seen.clone(), state.updated_at)
        })
    }
}
