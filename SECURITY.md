# Security Policy

Link pairs devices, moves files and clipboards between them, and can control a device's screen and camera. A
vulnerability here can be serious, so please report problems privately and give us a chance to fix them before they
are made public.

## Supported versions

Link is pre-1.0. Security fixes are made on the `main` branch and in the latest release only.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private reporting: open the repository's **Security** tab and choose **Report a vulnerability**. If that
option is not available, open a normal issue that says only "I have a security report" with no details, and a
maintainer will arrange a private channel.

Please include:

- what you found and which part of Link it affects (pairing, the TLS transport, the file system mount, remote control,
  the camera, the browser portal, an Android or Windows component, and so on);
- the version or commit, and the platforms involved;
- steps to reproduce, or a proof of concept;
- what an attacker would gain, and what they need first (for example "an attacker on the same Wi-Fi network").

We aim to acknowledge a report within a few days, and to tell you what we plan to do about it within two weeks. You
will be credited in the fix unless you prefer not to be.

## What is in scope

- Bypassing pairing, the trusted pool, or certificate pinning.
- Reaching a feature (files, clipboard, remote control, camera, run command) without the per-device permission for it.
- Remote code execution, privilege escalation, or reading or writing files outside what a permission allows.
- Weaknesses in the PIN-gated browser portal and guest sessions.
- The bundled Windows components (the installer, the file system driver, the virtual camera registration).

## What is out of scope

- Attacks that need an already-compromised device, or physical access to an unlocked device.
- Denial of service by a device that is already paired and trusted.
- Issues in third-party software we bundle that are not caused by how Link uses it (report those upstream).
  See `THIRD_PARTY_NOTICES.md` for what is bundled.

## Threat model

| Attacker | What Link defends | Where |
|---|---|---|
| Someone on the same network (passive or active, including a machine in the middle during pairing) | Pairing codes cannot be steered; traffic is TLS with pinned certificates; UDP input is sealed with ChaCha20-Poly1305 and replay-checked; every listener caps connections, handshakes and request sizes and times out stalled peers | `core/pairing.rs`, `core/transport.rs`, `core/input_crypto.rs`, `core/pinned_accept.rs` |
| A stranger who can reach a guest tool, the portal or the share port | Nothing happens without the user's Accept (or a one-time QR token); prompts are rate-limited per address; payload ports serve only the paired device's pinned certificate | `core/guest.rs`, `core/portal.rs`, `core/share.rs` |
| Another local user, or a non-elevated process of another user | Loopback APIs require a 256-bit token and bound everything before checking it; the drive is mounted for its user only; the display helper pipe and the virtual camera pipe refuse servers outside the expected session, and the display helper serves a few clients at a time and drops one that sends nothing within 5 seconds; the SYSTEM service protects its settings folder before writing to it | `core/mount.rs`, `native/link-fs-driver`, `core/display_helper.rs`, `native/link-vcam` |
| A script injected into the desktop web view | No plugin APIs are exposed to the page; commands that save files accept only locations the user picked in a native dialog (or Link's download folder); Link's own keys and settings cannot be sent; it may send paired devices only the packet types the UI uses (never pairing, pool, identity or input-token packets); a new run command, turning a permission on, and unblocking a device must be confirmed in a native dialog; URLs open only from an allow-list. Not covered: such a script could still accept a pending pair request (the in-app prompt is the only confirmation) or send a non-secret user file it can name to a portal host; the strict Content Security Policy is the defence there | `commands/`, `core/picked.rs`, `capabilities/` |

Out of reach of this model: malware running as the same user (it can read the key file and the app's memory), and
an already-paired device (see "Known design decisions").

## Design notes that help when reviewing

- Everything runs on the local network; there is no cloud service or relay.
- Devices authenticate with self-signed certificates pinned on first contact. A changed certificate aborts the
  connection. Rust tests (`core/tests/transport_tls.rs`) run two devices over loopback TLS to check that a session is
  bound to the certificate from the handshake, not the id a peer claims.
- **Pairing (v2, commit-reveal).** Both devices contribute 32 random bytes. The requester first sends only a
  commitment (SHA-256 of its nonce), the responder answers with its own nonce, and only then does the requester
  reveal. The 8-hex-digit code hashes both public keys, the timestamp and both nonces, so nobody, including a machine
  in the middle, can choose a key or nonce that makes the two screens agree: an attacker gets one guess per pairing
  (1 in 2^32). The responder shows nothing before the reveal checks out, and accepts nothing it has not prompted for.
  A request without the v2 fields is refused with a "different version" reason rather than falling back, so the
  version cannot be stripped. Requests must be fresh (within 2 minutes), are rate-limited per address, and a
  timestamp offered by one certificate cannot be reused by another. The QR path adds a one-time token and the
  responder's key fingerprint, and runs the same exchange.
- **Guest codes** (a stranger joining the input/presenter, file transfer, joystick, walkie-talkie, audio or remote-mic
  tool, or the Web Portal from the Link app) come from the TLS session itself: the first 4 bytes, as 8 hex digits,
  of the keying-material exporter (RFC 5705 / RFC 8446) with label `EXPORTER-link-guest-code-v1`, no context, 16
  bytes. Both ends of one session compute it locally and nothing is sent. A machine in the middle holds two
  sessions with different secrets, so it cannot make the two screens agree, however many keys it tries (codes
  that hashed only the two public keys could be matched by grinding keys offline). `core/guest.rs`
  (`session_guest_code`) and `LinkGuestCode.java` share a fixed test vector; a loopback test checks that both ends
  agree and that a relay's two sessions do not. Browsers on the portal use a random PIN instead (below).
- **Secrets at rest.** The desktop's TLS key is sealed with DPAPI for the current Windows user (`key.dpapi`, in the
  user's app-data folder, which Windows already limits to the user, SYSTEM and administrators); a `key.pem` from an
  older version is sealed and removed on first start, keeping the same key. On the phone the key is an app-private
  file (backups are off) sealed with AES-GCM under a non-exportable Android Keystore key; an older plaintext file is
  sealed and removed on first start, keeping the same key. The RSA key itself is not a Keystore key, because every
  TLS server and client in the app uses it as an ordinary key: while Link runs, it is in the app's memory. The trust
  store and settings are not encrypted.
- **Local helpers.** The drive driver receives its loopback token on its standard input, not its command line. The
  stream server's URLs each carry their own token that opens one file of one device and expires after 30 minutes
  unused (12 hours at most); only the app's own page origins get CORS. The installer removes any junction or link
  at `C:\VirtualDisplayDriver` and limits the folder to SYSTEM and administrators (users read), and the display
  service re-checks it before each write.
- **Updates** are not installed by the app: the update check only opens the release page on the allow-listed site,
  and the user downloads and runs the installer. The only file Link downloads and loads itself (the OpenH264 codec)
  is checked against a pinned SHA-256 before every load.
- **The browser portal is HTTPS with the device's own certificate**, which no browser trusts (no authority signs a
  certificate for a home-network address), so the browser warns once and the guest continues past it. Everything
  after the handshake, files and the session token included, is encrypted, so others on the network cannot read or
  change it. A guest is not asked to check the certificate, so someone who can intercept traffic on the same network
  could still put themselves in the middle on that first visit. On the desktop a plain-HTTP request to the port only
  gets a redirect to the https:// address; the phone's port speaks only TLS. The portal is off until the user starts
  it, stops by itself after 10 minutes without a guest, every browser must be accepted on the device with the PIN, and
  download tokens are 256-bit, tied to the accepted browser's address and dropped when its session ends. Paired
  devices never use it.
- **Connect over the internet** (off by default, Settings) lets paired devices reach each other away from the LAN
  without a relay. A rendezvous service (`cloud/rendezvous`, a Cloudflare Worker) only forwards WebRTC offers and
  answers between devices. A device takes its address there (the SHA-256 of its TLS certificate) only by signing a
  fresh challenge with that certificate's key, and a device answers offers only from paired devices. The data channel
  then carries Link's ordinary TLS connection with the same pinned certificates, so the service, the STUN server and
  the network cannot read or alter it; a malicious service could at most refuse to introduce devices or learn which
  addresses talk to each other and when. While on, the service sees each device's public IP address and when it is
  online. Both ends hand the channel to Link's transport over 127.0.0.1, so such a session shows the peer as
  loopback; Link never stores or shares a loopback address as a device's address. Screen and camera sessions with such a peer
  make their own direct WebRTC connection, asking the STUN server for their public address (on the LAN they still
  use no STUN server); their signalling goes over the tunnel. Features that open their own TCP connection (file
  browsing, transfers, audio) do not work over the internet yet.
- Camera access has no system prompt on the phone, so Link checks a per-device permission on the phone itself. It is
  off until the user turns it on for that device (see below); the phone enforces the switch whatever the other device
  asks.

## Known design decisions

These are deliberate. They are written down so a reviewer does not have to rediscover them, and so you can tell a
reported issue from an intended trade-off.

- **Permissions are chosen per device right after pairing.** A device paired on this device starts with the
  Recommended set (calls, notifications, clipboard, location, the joystick) and the user is asked at once: Recommended,
  Full control, or each switch. File access, remote input and control, run command and the phone's camera stay off
  unless the user turns them on. A device introduced by another pool member, never seen here, gets nothing behind a
  switch until the user answers the same question on this device; a permission added in an update starts off. Simple
  controls (lock, volume, media, presenter, touchpad, flashlight, DND) are always allowed. The presets are defined
  identically in `core/permissions.rs`, `LinkPermissionRules.java` and `src/utils/permissionPresets.ts`. The exposed
  device enforces every switch itself, and an unset switch counts as off on both. Devices paired before this rule keep
  the access they had (written out once on the first start of the new version). Removing a device from the pool
  revokes everything at once. A paired device can still introduce another identity to the pool (it vouches for a new
  certificate); that identity can do nothing sensitive until the user allows it on each device, but switches are still
  not a way to contain a device you no longer trust: remove it from the pool instead.
- **The desktop web view has a strict Content Security Policy** (`tauri.conf.json`). Scripts load only from the app
  itself; images, media and connections are limited to the app, `data:`/`blob:`, the local stream server on
  127.0.0.1 and the update check. Fonts are bundled with the app; no font or style is loaded from another site.
  `style-src` allows inline styles because the UI uses inline style attributes. The
  development build runs without the policy.
- **The release profile keeps unwinding panics** (`panic = "unwind"`). The core relies on a panicking task or thread
  taking down only itself, so a fault in one feature does not close the app. Aborting would turn any such panic into a
  crash of the whole program.
- **Every switch is enforced on this PC, in one place.** A paired device's packets go through one table
  (`core/handlers/`) that names the permission each packet type needs and checks it before any handler runs;
  UDP input lines are classified the same way (`line_permissions`). A paired device that joins a guest tool
  (touchpad, presenter, remote control, game controller) is held to its own switches too. Tests run every
  packet and input line of each feature through the real dispatch with the switch off and on
  (`core/tests/dispatch.rs`). Turning a switch off is instant and ends what it had running; turning one on
  needs a native confirmation dialog, so a script in the web view cannot turn permissions back on.
- **The presenter has no switch, and needs none:** it can only change slides (arrows, Page Up/Down, F5,
  Escape) and move its dot. Typing, Enter, shortcuts, clicks and pointer moves need "Remote input", for a
  paired device and for a guest admitted as a presenter alike.
- **File access to a device means that device can run code as you.** Link refuses writes to the places
  Windows or common tools run programs from by themselves (Startup and the start menu, the system and program
  folders, per-user programs, every folder on PATH, shell profiles, `.git` folders and version-control
  settings), but a device that can change your documents and folders can still plant something another
  program opens and acts on. Turn file access off for any device you would not let run programs on this PC.
- **A trusted device is trusted.** The threat model does not cover a device that is already paired and then misbehaves
  (see "What is out of scope"). Per-device permissions limit what such a device can reach, but they are not a sandbox.
