// What a paired device sees of this phone's notifications and calls. A notification goes out as the user would
// see it on the lock screen at most: secret ones never, and a one-time code or one the user hid there only as
// the app's public version (or "Contents hidden").

use base64::Engine;
use serde_json::{json, Map, Value};

use crate::core::platform::PhoneNotification;

// android.app.Notification.VISIBILITY_SECRET / _PRIVATE and Ranking.VISIBILITY_NO_OVERRIDE.
const VISIBILITY_SECRET: i32 = -1;
const VISIBILITY_PRIVATE: i32 = 0;
const VISIBILITY_NO_OVERRIDE: i32 = -1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mirror {
    Skip,
    Full,
    Redacted,
}

/// How a notification is mirrored. `app_visibility` is the app's; `user_override` the lock-screen setting the
/// user chose for that app or channel. The app's own default (private, what nearly every app leaves it at) is
/// not a request to hide, or no message would ever be mirrored with its text; the user's choice of it is.
pub fn mirror_mode(app_visibility: i32, user_override: i32, texts: &[&str]) -> Mirror {
    let effective = if user_override != VISIBILITY_NO_OVERRIDE { user_override } else { app_visibility };
    if effective == VISIBILITY_SECRET {
        Mirror::Skip
    } else if user_override == VISIBILITY_PRIVATE || texts.iter().any(|t| looks_like_one_time_code(t)) {
        Mirror::Redacted
    } else {
        Mirror::Full
    }
}

/// Whether text reads like a one-time code ("Your code is 123456", "OTP: 4821"): a word codes are announced with
/// and a 4-8 digit number (or 3+3, 4+4 split by a space or hyphen) that is not part of a longer number, a
/// decimal or an amount.
pub fn looks_like_one_time_code(text: &str) -> bool {
    text.chars().count() >= 4 && has_code_word(&text.to_lowercase()) && has_code_number(text.as_bytes())
}

fn has_code_word(lower: &str) -> bool {
    let word = |w: &str| {
        lower.match_indices(w).any(|(i, _)| {
            let before = lower[..i].chars().next_back();
            let after = lower[i + w.len()..].chars().next();
            !before.is_some_and(is_word) && !after.is_some_and(is_word)
        })
    };
    ["code", "codes", "otp", "pin"].iter().any(|w| word(w))
        || ["passcode", "verification", "verify", "2fa", "one-time", "one time", "onetime", "two-factor", "two factor"].iter().any(|w| lower.contains(w))
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn has_code_number(b: &[u8]) -> bool {
    let run = |from: usize| b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
    // Not followed by a digit, nor by a separator and a digit (a decimal or a grouped amount).
    let clean_end = |end: usize| !(b.get(end).is_some_and(u8::is_ascii_digit) || (matches!(b.get(end), Some(b'.' | b',')) && b.get(end + 1).is_some_and(u8::is_ascii_digit)));
    (0..b.len()).any(|i| {
        if !b[i].is_ascii_digit() || (i > 0 && matches!(b[i - 1], b'0'..=b'9' | b'.' | b',')) {
            return false;
        }
        let first = run(i);
        if (4..=8).contains(&first) && clean_end(i + first) {
            return true;
        }
        let split = i + first;
        (first == 3 || first == 4) && matches!(b.get(split), Some(b'-' | b' ')) && run(split + 1) == first && clean_end(split + 1 + first)
    })
}

/// The link.notification body a device gets, or None when it must not see it. The icon goes only when asked
/// (once per app per connection).
pub fn notification_body(n: &PhoneNotification, with_icon: bool) -> Option<Value> {
    let text = n.text.clone().or_else(|| n.big_text.clone());
    let texts: Vec<&str> = [&n.title, &text, &n.big_text, &n.ticker].into_iter().flatten().map(String::as_str).collect();
    let (title, text, ticker) = match mirror_mode(n.app_visibility, n.user_override, &texts) {
        Mirror::Skip => return None,
        Mirror::Full => (n.title.clone(), text, n.ticker.clone()),
        Mirror::Redacted => {
            // A public version is meant for strangers' eyes, but it is checked for a code all the same.
            let public = [&n.public_title, &n.public_text];
            if public.iter().any(|p| p.is_some()) && !public.iter().any(|p| p.as_deref().is_some_and(looks_like_one_time_code)) {
                (n.public_title.clone(), n.public_text.clone(), None)
            } else {
                (Some(n.app_name.clone()), Some("Contents hidden".into()), None)
            }
        }
    };
    let mut body = Map::new();
    body.insert("id".into(), json!(n.id));
    body.insert("appName".into(), json!(n.app_name));
    body.insert("isClearable".into(), json!(n.clearable));
    body.insert("time".into(), json!(n.time_ms.to_string()));
    if let Some(icon) = n.icon_png.as_deref().filter(|_| with_icon) {
        body.insert("iconBase64".into(), json!(base64::engine::general_purpose::STANDARD.encode(icon)));
    }
    let fields = [("requestReplyId", n.reply_id.clone()), ("title", title), ("text", text), ("ticker", ticker)];
    for (key, value) in fields {
        if let Some(v) = value {
            body.insert(key.into(), json!(v));
        }
    }
    Some(Value::Object(body))
}

/// A link.telephony body: the contact's name, or the number standing in for it.
pub fn call_body(event: &str, number: Option<&str>, contact: Option<&str>, photo: Option<&[u8]>) -> Value {
    let mut body = Map::new();
    body.insert("event".into(), json!(event));
    if let Some(n) = number {
        body.insert("phoneNumber".into(), json!(n));
    }
    if let Some(name) = contact.or(number) {
        body.insert("contactName".into(), json!(name));
    }
    if let Some(p) = photo {
        body.insert("iconBase64".into(), json!(base64::engine::general_purpose::STANDARD.encode(p)));
    }
    Value::Object(body)
}

/// The call ended: the last body again, marked cancelled, without the photo.
pub fn cancel_body(last: &Value) -> Value {
    let mut body = last.clone();
    if let Some(map) = body.as_object_mut() {
        map.insert("isCancel".into(), json!("true"));
        map.remove("iconBase64");
    }
    body
}
