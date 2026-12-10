use std::path::Path;

// The core must run under any host (the desktop app, the Android service), so it may not name Tauri.
#[test]
fn core_does_not_depend_on_tauri() {
    let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("core");
    let mut offenders = Vec::new();
    visit(&core, &mut offenders);
    assert!(offenders.is_empty(), "core files that use Tauri: {offenders:#?}");
}

fn visit(dir: &Path, offenders: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            if path.file_name().is_some_and(|n| n != "tests") {
                visit(&path, offenders);
            }
        } else if path.extension().is_some_and(|e| e == "rs") {
            let text = std::fs::read_to_string(&path).unwrap();
            if text.contains("tauri::") || text.contains("tauri_plugin") || text.contains("AppHandle") {
                offenders.push(path.display().to_string());
            }
        }
    }
}
