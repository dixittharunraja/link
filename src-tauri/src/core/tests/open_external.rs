// What the UI may hand to the system browser (open_external, via fs_transfer::check_external_url): the
// local stream address and a few fixed sites, judged on the parsed URL, never by string prefix.

use crate::core::fs_transfer::{check_external_url as check, is_runnable_file};

#[test]
fn the_fixed_links_and_the_local_stream_open() {
    for url in [
        "http://127.0.0.1:53211/media/abc?token=1",
        "https://vb-audio.com/Cable/",
        "https://github.com/dixittharunraja/link/releases",
        "https://github.com/ViGEm/ViGEmBus/releases",
        "https://www.videolan.org/vlc/",
        "https://www.openstreetmap.org/?mlat=12.97160&mlon=77.59460#map=16/12.97160/77.59460",
        "https://www.openstreetmap.org/?mlat=-33.8&mlon=151.2&zoom=12",
    ] {
        assert!(check(url).is_ok(), "{url} should open");
    }
}

#[test]
fn look_alikes_of_the_allowed_links_are_refused() {
    for url in [
        "http://127.0.0.1:@evil.example/",
        "http://127.0.0.1:80@evil.example/",
        "http://user:pass@127.0.0.1:8080/",
        "http://127.0.0.1/",
        "http://127.0.0.2:8080/",
        "http://localhost:8080/",
        "https://127.0.0.1:8080/",
        "https://vb-audio.com.evil.example/",
        "https://vb-audio.com:8443/",
        "https://github.com/dixittharunraja/link-evil/",
        "https://github.com/dixittharunraja/link/../../evil/repo",
        "https://github.com/someone/else",
        "https://github.com/ViGEm/ViGEmBus/releases/download/x/evil.exe",
        "https://github.com/ViGEm/ViGEmBus/releases?x=1",
        "https://github.com/ViGEm/other",
        "http://www.videolan.org/vlc/",
        "https://www.videolan.org/other/",
        "file:///C:/Windows/System32/calc.exe",
        "C:\\Windows\\System32\\calc.exe",
        "javascript:alert(1)",
        "ms-settings:privacy",
        "https://vb-audio.com/ & calc",
        "",
    ] {
        assert!(check(url).is_err(), "{url:?} must be refused");
    }
}

#[test]
fn map_links_carry_only_numeric_coordinates() {
    for url in [
        "https://www.openstreetmap.org/search?query=x",
        "https://www.openstreetmap.org/?mlat=12&mlon=77&q=evil",
        "https://www.openstreetmap.org/?mlat=abc&mlon=77",
        "https://www.openstreetmap.org/?mlat=91&mlon=77",
        "https://www.openstreetmap.org/?mlat=12&mlon=181",
        "https://www.openstreetmap.org/?mlat=NaN&mlon=77",
        "https://www.openstreetmap.org/?mlat=12&mlat=13",
        "https://www.openstreetmap.org/?mlat=12&mlon=77#map=16/12/77/extra",
        "https://www.openstreetmap.org/?mlat=12&mlon=77#layers=evil",
        "https://www.openstreetmap.org/?zoom=99",
        "https://openstreetmap.org/?mlat=12&mlon=77",
    ] {
        assert!(check(url).is_err(), "{url} must be refused");
    }
}

#[test]
fn programs_and_scripts_from_a_peer_are_recognised() {
    use std::path::Path;
    for name in ["setup.exe", "run.BAT", "x.cmd", "a.ps1", "b.vbs", "c.js", "d.msi", "e.lnk", "f.hta", "g.scr", "h.reg", "evil.exe.", "evil.exe . "] {
        assert!(is_runnable_file(Path::new(name)), "{name} would run");
    }
    for name in ["report.pdf", "photo.jpg", "song.mp3", "notes.txt", "archive.zip", "exe", "no-extension"] {
        assert!(!is_runnable_file(Path::new(name)), "{name} is a document");
    }
}
