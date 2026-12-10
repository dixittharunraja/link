use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

// Caps how often one address may make this PC show a prompt (a pair request, a guest or portal
// admission). Each prompt interrupts the user, and a flood of them is how a stranger gets one accepted
// by mistake. Kept in memory only and pruned as it is used, so it costs nothing while idle.

/// The most addresses remembered at once.
const MAX_KEYS: usize = 256;

pub struct PromptLimiter {
    max: usize,
    per: Duration,
    seen: Mutex<Option<HashMap<String, VecDeque<Instant>>>>,
}

impl PromptLimiter {
    /// How many addresses it remembers, for tests.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.seen.lock().map_or(0, |s| s.as_ref().map_or(0, HashMap::len))
    }

    pub const fn new(max: usize, per: Duration) -> Self {
        Self { max, per, seen: Mutex::new(None) }
    }

    /// Whether `key` (an address) may have one more prompt at `now`; counts it when it may.
    pub fn allow(&self, key: &str, now: Instant) -> bool {
        let Ok(mut guard) = self.seen.lock() else { return true };
        let seen = guard.get_or_insert_with(HashMap::new);
        let per = self.per;
        let fresh = |t: &Instant| now.saturating_duration_since(*t) < per;
        if seen.len() >= MAX_KEYS {
            seen.retain(|_, times| times.back().is_some_and(fresh));
        }
        // Still full with fresh addresses (a flood, easy with IPv6): the ones heard from longest ago go first.
        if seen.len() >= MAX_KEYS {
            let mut by_age: Vec<(Instant, String)> = seen.iter().filter_map(|(k, t)| t.back().map(|at| (*at, k.clone()))).collect();
            by_age.sort();
            for (_, key) in by_age.into_iter().take(seen.len() + 1 - MAX_KEYS / 2) {
                seen.remove(&key);
            }
        }
        let times = seen.entry(clean_key(key)).or_default();
        while times.front().is_some_and(|t| !fresh(t)) {
            times.pop_front();
        }
        if times.len() >= self.max {
            return false;
        }
        times.push_back(now);
        true
    }
}

// An IPv4 address may arrive mapped into IPv6; both forms are the same sender.
fn clean_key(key: &str) -> String {
    key.trim_start_matches("::ffff:").to_string()
}

