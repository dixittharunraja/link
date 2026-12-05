// Stream URLs: one token per file, expiring when unused, and CORS only for the app's own page.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::core::fs_stream::{cors_header, issue, redeem};

#[test]
fn a_token_opens_only_its_own_file_and_expires_when_idle() {
    let mut tokens = HashMap::new();
    let start = Instant::now();
    let t = issue(&mut tokens, "phone", "/sdcard/DCIM/a.mp4", start);
    assert_eq!(t.len(), 64);
    assert_eq!(redeem(&mut tokens, &t, "/sdcard/DCIM/a.mp4", start).as_deref(), Some("phone"));
    assert_eq!(redeem(&mut tokens, &t, "/sdcard/Documents/secret.pdf", start), None, "another path");
    assert_eq!(redeem(&mut tokens, "not-a-token", "/sdcard/DCIM/a.mp4", start), None);
    // Kept alive by use (a player seeking), then dropped after 30 minutes without.
    let later = start + Duration::from_secs(25 * 60);
    assert!(redeem(&mut tokens, &t, "/sdcard/DCIM/a.mp4", later).is_some());
    assert!(redeem(&mut tokens, &t, "/sdcard/DCIM/a.mp4", later + Duration::from_secs(31 * 60)).is_none());
    // And never past 12 hours, however busy.
    let t2 = issue(&mut tokens, "phone", "/b.mp3", start);
    let mut now = start;
    while now < start + Duration::from_secs(12 * 3600 - 600) {
        now += Duration::from_secs(600);
        assert!(redeem(&mut tokens, &t2, "/b.mp3", now).is_some());
    }
    assert!(redeem(&mut tokens, &t2, "/b.mp3", start + Duration::from_secs(12 * 3600 + 1)).is_none());
}

#[test]
fn tokens_are_capped() {
    let mut tokens = HashMap::new();
    let now = Instant::now();
    for i in 0..300 {
        issue(&mut tokens, "phone", &format!("/f{i}"), now + Duration::from_millis(i));
    }
    assert!(tokens.len() <= 256);
}

#[test]
fn cors_is_only_for_the_app_itself() {
    assert!(cors_header(Some("http://tauri.localhost")).contains("Access-Control-Allow-Origin: http://tauri.localhost"));
    assert!(cors_header(Some("https://tauri.localhost")).contains("https://tauri.localhost"));
    assert_eq!(cors_header(Some("https://evil.example")), "");
    assert_eq!(cors_header(Some("null")), "");
    assert_eq!(cors_header(None), "");
    assert!(!cors_header(Some("http://tauri.localhost")).contains('*'));
}
