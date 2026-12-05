# Testing Link

Link runs on a PC, phones and TVs that talk to each other, so it is tested in layers: fast automated tests on every
change, a few tests that need a real phone, and a short checklist a person runs on real devices before a release.

## The rule for bug fixes

**Every bug fix comes with a regression test**: a test that reproduces the bug, fails before the fix and passes after
it. It then runs on every change, so the same bug cannot quietly come back. Usually that is one test, or one per app
when the bug was in both (for example the audio join race: `LinkAudioSinkClientRaceTest.java` and
`src-tauri/src/core/tests/audio_join.rs`). Name the test after the behaviour, not the ticket.

## Automated tests (run on every change, locally and in CI)

| What | Where | Run it | Covers |
|---|---|---|---|
| UI tests (Vitest + Testing Library) | `src/**/*.test.ts(x)` | `npm run test:coverage` (from a `D:\` path, see CONTRIBUTING) | Screens, hooks, the native bridge, accessibility (axe), translations |
| Rust tests | `src-tauri/src/core/tests/`, inline `#[cfg(test)]` | `cargo test --lib --manifest-path src-tauri/Cargo.toml` | Pairing (incl. real loopback TLS), trust and pool, every permission switch through the real dispatch, file paths, the input channel's crypto |
| Android local tests (JUnit) | `src-tauri/gen/android/app/src/test/` | in `src-tauri/gen/android`: `./gradlew :app:testArmDebugUnitTest` | Pure rules (policy, crypto, pool merge, paths), packet dispatch per permission |
| Android tests on a simulated Android (Robolectric) | same folder, `@RunWith(RobolectricTestRunner.class)` | same command | Code that needs real Android classes: app storage, notifications, the audio client's connection race |
| Shared protocol contract | `src-tauri/fixtures/protocol/contract.json` | runs with the Rust and Android tests above | Both apps read the same messages the same way (packet framing, pairing requests). Add a case when a message changes |
| Android coverage | — | `./gradlew :app:createArmDebugUnitTestCoverageReport`, then `node scripts/check-android-coverage.mjs` | Fails if coverage of the phone code drops below the floor in that script; raise the floor as tests are added |

## Tests on a real phone (before a release)

Instrumented tests in `src-tauri/gen/android/app/src/androidTest/` run inside the real app on a phone or the
emulator. CI only checks that they compile.

1. Open `src-tauri/gen/android` in Android Studio and let Gradle sync.
2. Connect your phone with USB debugging on (or start an emulator whose CPU matches a built ABI: the app's Rust
   library is built for ARM).
3. Right-click `app/src/androidTest/java/in/rodix/link` and choose **Run 'Tests in in.rodix.link'**.

They run against the debug build (`in.rodix.link.debug`), which has its own app data, so your installed app is not
touched. Today they check that the app opens, and that a guest join cancelled while still connecting never becomes a
second listener on a real audio relay server.

## Device checklist (a person, before each release)

Use the PC, one phone and the TV. Note the build, the devices and anything that failed.

- [ ] **Pairing:** pair the phone with the PC by PIN, and the TV by QR. Both screens show the same code.
- [ ] **Pool:** the TV appears on the phone without pairing them directly.
- [ ] **Permission setup:** right after pairing, both devices ask what the other may do; closing keeps Recommended.
      The TV (introduced through the pool) asks on the phone the first time they connect, and before you answer it
      cannot read the clipboard or locate the phone. Updating over an older install keeps existing devices' access.
- [ ] **Permissions:** turn Remote input off for the phone on the PC; the touchpad no longer types or clicks,
      the presenter still turns slides.
- [ ] **Input:** touchpad, keyboard and presenter from the phone to the PC; Remote Input from the PC to the TV.
- [ ] **Audio Relay:** the PC hosts, the phone joins by QR; audio plays. Cancel a join while it is connecting, join
      again, and leave it a few minutes: the screen and the sound must agree (playing and "listening", or neither).
- [ ] **Remote Mic and Walkie Talkie:** both directions, mute and kick.
- [ ] **Join requests:** with the phone on another tab, a guest asks to join Audio Relay; the request appears anyway.
- [ ] **Files:** browse the phone from the PC; copy a file both ways; mount the drive; on the TV, move through file
      rows with the remote (focus visible, OK opens).
- [ ] **Camera:** with Link closed to the tray, open the "Link Virtual Camera" in a video app; the phone camera starts
      within a few seconds.
- [ ] **Find my phone:** lock the phone, ask for its location from the PC; a position arrives.
- [ ] **Notifications:** a normal message is mirrored; a one-time code shows "Contents hidden".
- [ ] **Battery:** with everything connected and idle for 30 minutes, Android's battery screen shows Link near the
      bottom; the PC window hidden in the tray uses almost no CPU.
- [ ] **Update both apps together**, then pair again from scratch on a fresh install.
