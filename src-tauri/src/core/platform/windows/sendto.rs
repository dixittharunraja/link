// Explorer's "Send to" shortcuts, one per paired device (core/sendto.rs keeps them in step).

use std::collections::BTreeMap;

use crate::core::sendto::ARG;

const SUFFIX: &str = " (Link).lnk";

pub async fn apply_send_to(devices: &BTreeMap<String, String>) -> bool {
    use base64::Engine;

    let Ok(exe) = std::env::current_exe() else { return false };
    let exe = exe.display().to_string();
    let mut script = String::from(
        "$ErrorActionPreference = 'Stop'\n$dir = [Environment]::GetFolderPath('SendTo')\n\
         Get-ChildItem -LiteralPath $dir -Filter ('* (Link).lnk') | Remove-Item -Force\n\
         $shell = New-Object -ComObject WScript.Shell\n",
    );
    let mut taken = Vec::new();
    for (id, name) in devices {
        let file = format!("{}{}", file_name(name, &mut taken), SUFFIX);
        script.push_str(&format!(
            "$s = $shell.CreateShortcut((Join-Path $dir {})); $s.TargetPath = {}; $s.Arguments = {}; $s.IconLocation = {}; \
             $s.Description = 'Send with Link'; $s.Save()\n",
            ps_quote(&file),
            ps_quote(&exe),
            ps_quote(&format!("{} {}", ARG, id)),
            ps_quote(&format!("{},0", exe)),
        ));
    }
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let status = tokio::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
        .creation_flags(super::process::CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await;
    let ok = status.is_ok_and(|s| s.success());
    if !ok {
        log::warn!("Could not update the Explorer Send to shortcuts");
    }
    ok
}

fn file_name(device_name: &str, taken: &mut Vec<String>) -> String {
    let mut base: String = device_name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    base = base.trim().trim_end_matches('.').to_string();
    if base.is_empty() {
        base = "Device".to_string();
    }
    let mut candidate = base.clone();
    let mut n = 2;
    while taken.iter().any(|t| t.eq_ignore_ascii_case(&candidate)) {
        candidate = format!("{} {}", base, n);
        n += 1;
    }
    taken.push(candidate.clone());
    candidate
}

// A PowerShell single-quoted string. PowerShell also ends such a string at the typographic single quotes
// (U+2018 to U+201B), which a paired device's name may contain, so every one of them is doubled, not only
// the ASCII one; otherwise a name like "a’;calc;’" would run code.
fn ps_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_unique_and_safe() {
        let mut taken = Vec::new();
        assert_eq!(file_name("Pixel 8", &mut taken), "Pixel 8");
        assert_eq!(file_name("pixel 8", &mut taken), "pixel 8 2");
        assert_eq!(file_name("a/b:c", &mut taken), "a_b_c");
    }

    // The Send To shortcuts are made by a generated PowerShell script that contains paired devices' names.
    // A name must never be able to end the quoted string it sits in.
    #[test]
    fn ascii_and_typographic_single_quotes_are_doubled() {
        assert_eq!(ps_quote("plain"), "'plain'");
        assert_eq!(ps_quote("it's"), "'it''s'");
        // PowerShell treats U+2018..U+201B as single quotes too.
        assert_eq!(ps_quote("a\u{2019};calc;\u{2019}"), "'a\u{2019}\u{2019};calc;\u{2019}\u{2019}'");
        for q in ['\u{2018}', '\u{2019}', '\u{201A}', '\u{201B}'] {
            assert_eq!(ps_quote(&q.to_string()), format!("'{q}{q}'"));
        }
    }
}
