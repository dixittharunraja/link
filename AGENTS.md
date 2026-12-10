# Link: guide for coding agents and contributors

Link is a cross-device suite (Windows PC and Android phone/TV) built on Tauri 2: a React + TypeScript UI, one Rust core
on every platform, and thin Kotlin/Java adapters for Android. This file is read by AI coding tools. People should start with
`README.md` and `CONTRIBUTING.md`, which this file does not replace.

## Layout

| Path | What lives there |
|---|---|
| `src/` | React UI shared by desktop and phone (`components/`, `hooks/`, `utils/`). `src/bridge/` is the only place that talks to Link's native code (`native.ts`: Tauri commands and events, the same on every platform), and it validates every payload (`payloads.ts`) before the UI sees it. A feature only some platforms have is in the core's capability report (`app_features`); the UI asks `supports(feature)`. The desktop title bar also uses Tauri's window API directly. |
| `src-tauri/src/` | Rust core. `core/` holds discovery, pairing, the transport, file server/client, streaming, audio, input, and the plugins. `commands/` holds the commands the UI can call, one file per feature (listed in `desktop.rs`); they return `CmdResult` (`error.rs`). `DeviceManager` (`core/transport.rs`) groups its state as `stores`, `pairing`, `net`, `files` and `features`; app state belongs in one of those, not in a new `static`. |
| `src-tauri/android/java/in/rodix/link/` | The Android adapters the Rust core calls through `core/platform` (UniFFI): storage, device features, audio, video, controls, network, key protection; new ones are Kotlin. The protocol lives only in the core. `LinkRustCore` starts the core once per process (from `LinkForegroundService`, `LinkBootReceiver` or the activity), so it runs with no screen. `LinkPlugin` is the screen's side: what needs the activity (permission prompts, settings pages, immersive mode), called from `commands/phone.rs`. `LinkProcess` keeps the foreground service, the active notification and the share shortcuts. |
| `src-tauri/gen/android/` | Generated Gradle project plus the committed manifest, `build.gradle.kts` and ProGuard rules. |
| `native/` | C# Windows drive driver and the virtual camera. |
| `scripts/` | Build, install, signing and release scripts (`node scripts/build.mjs ...`). |
| `vendor/` | Third-party installers the Windows installer bundles. Do not add built binaries elsewhere. |
| `docs/` | **Ignored by git.** Private notes only; never put anything there that the repo needs. |

## Commands

```bash
npm install
npm run dev                  # desktop app with hot reload
npm run typecheck            # TypeScript 7; the `typescript` 6.0 package stays only for typescript-eslint
npm run lint                 # ESLint (src only)
npm run lint:css             # no unused CSS classes; !important count never grows
npm test                     # Vitest
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --lib --manifest-path src-tauri/Cargo.toml   # Windows, needs CMake
npm run build:android:phone -- --fast   # when you touched src-tauri/android
npm run knip                 # unused files and exports
npm run dupes                # copy-pasted code
```

Run `typecheck`, `lint` and `test` before calling a change done. If a change touches Rust, also run `cargo check`.
A pre-commit hook (husky) runs ESLint on staged files.

## Rules that are easy to get wrong

- **Battery and data matter.** Link must cost almost nothing when idle. No new always-on timers, polling,
  wake locks or infinite CSS animations. Anything that uses the camera, microphone or screen starts only when asked
  and stops when done. Poll only while the page is visible (`useVisibleInterval`).
  The desktop web view lets Chromium throttle a hidden window (timers at most once a second) and stop rendering a
  covered one; only the once-a-minute "intensive" throttling is turned off (`tauri.conf.json`), so work that must run
  while Link sits in the tray (the virtual camera poll in `cameraManager.ts`) stays at 1 s. Do not turn the rest back off.
- **Photos and thumbnails stay small and lazy.** Grids use the device's ~256 px thumbnails, the viewer a ~1280 px
  preview, and the original only on request. Never download whole files just to browse. Keep previews in memory,
  not on disk.
- **Permissions are enforced on the exposed device**, per paired device, not only in the other device's UI.
- **Opening URLs is allow-listed.** `open_external` (Rust) and `openExternal` (Android) accept only the local stream
  address and a few fixed links. Add a link there only for a fixed, known URL, never an arbitrary one.
- **One look, from theme tokens.** Colours, surfaces and shapes come
  from the tokens at the top of `src/index.css` (`--accent-solid`, `--surface-muted`, `--radius-card`, ...), never a
  new hard-coded colour; both themes must keep working. Groups are a small `.section-label` above borderless rounded
  cards; controls are pills. Text on the blue is near-black (`--btn-primary-text`), in both themes.
  The user can swap the blue for another accent (`:root[data-accent=...]` in `index.css`), so use
  `--accent-solid` / `--accent-color`, or `color-mix()` of them, never the blue's own value.
- **Accessible names start with what is on screen** (voice control users say what they see), a clickable row is one
  real button with its other buttons beside it (never a button inside a button), and text meets 4.5:1 contrast.
  Check a changed screen with axe in both themes, not only in jsdom (which cannot measure colours).
- **Decide by error code, never by message text.** Commands reject with `{code, message}` (`src-tauri/src/error.rs`);
  the UI gets a `LinkError` (`src/utils/errors.ts`) and branches on `code`. Add a code there
  rather than matching a string.
- **The wire is the core's.** Every platform runs the same Rust core; a change to a packet or the pairing code
  keeps the fixed test vectors in `src-tauri/src/core/tests/` passing.
- **Files that need an outside app** (video, audio, documents) are handed to the system. If none can open the file,
  suggest VLC (Play Store on a phone, videolan.org on a PC); do not build a player.
- **No other products' names** in code, comments, docs or notices. Only vendors and dependencies Link actually
  ships or uses (listed in `THIRD_PARTY_NOTICES.md`) may be named. One exception: a user-facing label may name a
  product only to describe compatibility (the joystick's "Xbox" / "PlayStation" button labels), as plain text with no
  logos or artwork and a "Not affiliated with ..." note beside it.
- **Never commit** keystores, `keystore.properties`, `.env*`, `.exe`/`.apk` builds, or anything in `docs/`.
- **Line endings are LF** (`.editorconfig`). Windows editors sometimes write CRLF; Git normalises it, so do not
  "fix" whole files by hand.
- **Versions** live in `package.json`; keep `src-tauri/Cargo.toml` in step. Record user-visible changes under
  **Unreleased** in `CHANGELOG.md`.

## Making a change

A bug fix comes with a regression test that fails without the fix (TESTING.md). A change to a message both apps
exchange adds a case to `src-tauri/fixtures/protocol/contract.json`.

One purpose per change. Explain why in comments, not what. Many features need two real devices; say in the
description what you tested and on what, and say clearly what you could not test.
