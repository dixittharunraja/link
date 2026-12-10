# Changelog

User-visible changes to Link. Versions follow [Semantic Versioning](https://semver.org); while the version is 0.x,
a minor release may change things in ways that are not backward compatible.

## Unreleased

### Added

- Joystick turbo (Joystick settings > Turbo): choose which of A, B, X, Y, LB and RB repeat on their own while
  held, at 5, 10 or 15 presses a second. The PC does the repeating, so it stays even over Wi-Fi. Turbo buttons
  show a small "T". A PC on an older Link holds them down instead.
- Play on more outputs (Audio Sink, on the PC): the PC's sound plays on several of its own outputs at once,
  such as two or three Bluetooth headphones, with no phones needed. Each output has its own delay, to line
  them up, and its own volume. Small clock differences between outputs are corrected as it plays.
- Volume slider on the phone's PC touchpad (Remote input): it moves the PC's own volume, on the speaker
  its sound plays through, the same as the phone's volume slider from the PC.

### Changed

- Scanning a QR code on a phone now uses the phone's own scanner (Google Play services), so codes read at
  once, as with the camera app, and no camera permission is needed. Everywhere else (PCs, TVs, phones without
  Play services) Link's own camera view now uses a much faster, more tolerant QR decoder.
- Joystick button labels are now called "Xbox" and "PlayStation" (were "Letters" and "Shapes").
- Connect over the internet (Settings > Network & privacy, off by default): away from home, paired devices
  connect straight to each other, end-to-end encrypted, with no Tailscale and no relay. Link's rendezvous server
  only introduces them and never sees what they send; you can run your own (cloud/rendezvous) and enter its
  address in the same setting. Clipboard, notifications, calls and messages, battery, media, ring, run commands,
  remote control, Extend screen and the phone camera work this way; file browsing, transfers and audio still
  need the same network or Tailscale. While every paired device is connected, it does not use the server at all. Some networks block direct connections; there it does not connect. Both apps must be updated.
- On the phone and TV, Link now runs in the background on its own: it starts after a restart or an update
  (Settings > General > Start with the phone, on by default, once a device is paired), comes back if Android
  stops it, and opening or closing the app no longer drops your connections. A pairing request that arrives
  with the app closed is turned down at once instead of waiting.
- Device Visibility now starts off on the PC too, as it already did on the phone: a new install is hidden
  from unpaired devices until you turn it on. Pairing by QR code works either way.
- Pictures open in Link's own viewer everywhere: on the phone and TV too (they used to go to the gallery
  app), and from Recent photos on the PC (they used to open in another app). It shows a screen-sized
  preview first and the full picture on "Full quality". Swipe or use the arrow keys (the TV remote's
  left and right) to move between pictures, double-tap or double-click to zoom.
- The Connections tab has its own icon (a screen and a phone) instead of the generic phone.
- Choose the accent colour in Settings > General: any shade on a hue slider, with Reset for the default
  blue. Buttons, highlights and the current page take it, in both themes, and every shade stays readable.
- Add device opens as a two-column dialog instead of unfolding above the device list: this device's QR
  code, larger, beside nearby devices and the address field.
- Pairing several devices in a row works: once a device pairs with the QR code, the code redraws at once
  with a new one-time token instead of up to 30 seconds later.
- Pairing and the tools now both say "code" for the characters you compare on the two screens (tools
  used to say "PIN").
- A calmer, simpler look: borderless rounded cards, pill buttons and switches,
  small section labels, a floating tab bar on the phone, and a softer palette in both themes.
- Turning a permission on for a paired device no longer asks again in a Windows dialog.
- After pairing, the new device's permission switches open at once, set to Recommended (calls, notifications,
  clipboard, location, joystick). Change any of them, or close the list to keep Recommended. File access, remote input and control, run
  command and the phone camera are no longer on by default. A device that joined through another of your devices can
  do nothing sensitive until you answer on each device. Devices you had already paired keep their access.
- The device panel says which features the other device has turned off for this one, and where to turn them on.
- Pairing by code asks "Codes match, pair" or "They don’t match" instead of a plain Accept, and different codes come
  with a warning. Codes are shown in two groups of four in a font where 0/D and 8/B are easy to tell apart. A QR
  pairing request names the scanning device and its type.

- Requests to join a session (Audio Relay, Remote Mic, Walkie Talkie, Joystick, the Web Portal, Presenter, Remote
  Input, Remote Control and Extend Screen) now appear wherever you are in the app, not only while that tool is open.
  An open tool still shows its own requests.

- With every paired device connected, the phone stops browsing for them over mDNS until one drops (it keeps
  announcing itself).

- The desktop window costs less while hidden or covered: Chromium may now slow its timers to once a second and
  stop drawing a covered window. Work that must run from the tray (starting the phone camera for a video call) is
  unaffected.

- Find my phone can now locate a locked phone with Link closed: after you allow Location for a device, the phone
  also asks for "Allow all the time" (explained first). Without it, location works only while Link is open, and the
  permissions dialog says so.

- With every paired device connected, the phone announces itself every 2 minutes instead of every 30 seconds,
  and the PC checks for network changes every 30 seconds instead of every 3 (a dropped connection still wakes it at once).
- The UI font (Outfit) ships with the app, so starting Link no longer contacts an online font service.
- Opening the update download, the release page or the game-controller driver page now says when the system refused to
  open it, instead of claiming it opened. The Windows update looks only for the .exe installer.
- Many actions that could fail silently (ringing, unpairing, volume, guest requests, joining a session) now say what
  went wrong and undo any change they showed early.
- Dialog-style overlays (presenter, remote input, TV remote) keep keyboard focus inside, close with Escape or Back, and
  return focus to where it was.
- Setup on a phone or TV now asks only for the persistent notification. Other permissions (files, calls, contacts,
  location, microphone, accessibility) are explained and asked for the first time you turn on the feature that needs them.
- Accessibility: every control has a name for screen readers, dialogs keep keyboard focus and close with Escape, focus is
  clearly visible for keyboard and TV remote, motion is reduced when the system asks, and text colours meet WCAG AA in
  both themes.
- Errors that used to be silent now show a short notice; empty lists explain what to do next.
- Sizes, speeds, dates and times follow the system locale. Narrow windows, landscape phones and small phones get
  tighter layouts; long names are shortened with the full name on hover.
- Saving a shell command that is declined on the PC now says so. The file receiver says when it stopped after 10 idle minutes.
- Faster start: about 50 kB less JavaScript is loaded at startup.
- A mounted phone drive no longer keeps the phone awake; it lets it sleep after 45 seconds without file activity.
- Less work while idle on the PC: connected devices exchange a keep-alive every 25 seconds instead of every 4
  (every 4 only during a live session such as remote control, input, a transfer, audio or a speed test), and a
  silent connection is closed after 80 seconds; the "Send to" shortcuts, mDNS and the discovered-device list
  now wake only when something changes instead of on a timer. Both apps must be updated together.
- Turning a permission on for a device now asks for confirmation in a system dialog; turning one off is still instant
  and stops what that device was doing with it at once.

### Security

- The browser Web Portal now uses HTTPS on the PC and the phone, so others on the same Wi-Fi can no longer read
  the files or the session link. Browsers warn about the certificate the first time (no authority signs one for a
  home network), and the portal screen says that is expected. On the PC an
  http:// address is sent on to https://.
- The code both screens show when a guest joins a tool (input, presenter, file transfer, joystick, walkie-talkie,
  audio, remote mic, or the Web Portal from the Link app) now comes from that connection's TLS session instead of
  the two devices' keys, so a device in the middle can no longer make the codes match by trying keys offline.
  Both apps must be updated together; an older version shows a different code.
- On the phone, presenter mode can only turn slides (page up/down, Escape, fullscreen) when Remote input is off;
  Enter, arrows, paste and the rest need Remote input, as on the PC.
- The phone applies another device's clipboard only while that device's Clipboard switch is on.
- A paired device whose File access is off goes through the code prompt in the Web Portal like a stranger.
- Unblocking a device on the PC is confirmed in a system dialog.
- A connection that has identified itself cannot switch to another device's identity.
- The virtual camera only identifies itself to the pipe it reads frames from (no impersonation).
- A device introduced through the pool is trusted only if its connection presents the certificate the pool vouched for.
- Phone-to-PC input (touchpad, keyboard, presenter, joystick) is now encrypted and protected against replay. Both apps
  must be updated together.
- Pairing requests must be fresh (within two minutes) and are rate-limited, as are guest and portal prompts.
- The PC's file access refuses device and network paths, resolves links before checking, and no longer allows writing
  to startup folders or reading credential stores.
- Opening a received file no longer goes through the command prompt, and received programs open their folder
  instead of running.
- The desktop window now has a strict Content Security Policy.
- On the phone, only the device viewing a screen or camera session can steer it, guests are limited to the mode they
  were admitted for, and secret or one-time-code notifications are no longer mirrored in full.
- Unpairing a device now sticks: the next pool sync no longer brings it back.
- Pairing uses a new exchange in which both devices add a random value and the requesting device commits to its value
  before it sees the other's, so a device in the middle can no longer steer the code both screens show. Both apps must
  be updated; pairing with an older version now says so ("update Link on both devices") instead of waiting.
- Received files are saved only where you chose in the save dialog (or Link's download folder), and Link's own keys
  and settings can never be sent to another device.
- A new or changed run command must be confirmed in a system dialog before paired devices can run it.
- The phone drive on the PC can be used only by the Windows user who mounted it, and its local connection now limits
  request sizes, connection counts and waiting time.
- The virtual display service protects its settings folder before writing to it, and the virtual display and virtual
  camera ignore a look-alike service started by another Windows user.
- Device names can no longer break the script that creates the "Send to" shortcuts.
- File sharing and the speed test now accept connections in parallel, so a stalled stranger cannot hold up a transfer.
- The browser portal on the PC stops by itself after 10 minutes without a guest.
- The TLS private key is now encrypted at rest: with Windows data protection on the PC and with a key held by the
  Android Keystore on the phone. Existing keys are converted on first start and stay the same, so pairings are kept.
- A local stream link opens only the one file it was made for, expires when unused, and can be read by the app's own
  page only.
- The phone drive's driver no longer receives its access token on its command line.
- The installer locks down the virtual display's settings folder.
- Files in credential stores (saved passwords, key folders, browser profiles) cannot be sent, by any route.
- On the phone, a pairing request from an older version of Link no longer undoes an existing pairing, and it no
  longer uses up the QR code.
- Switching off "Remote input" now stops all typing from that device: the presenter can only change slides and move its
  dot, for paired devices and presenter guests alike. Incoming clipboard text now follows the "Clipboard" switch, and a
  paired device joining as a touchpad, presenter, remote-control or game-controller guest is held to its own switches.
- The app window can send paired devices only the kinds of messages it uses, so a script injected into it cannot
  change pairings or the device pool.
- File access can no longer write into folders on PATH, `.git` folders, version-control settings or shell profiles.
  Giving a device file access still lets it change your files; see SECURITY.md.
- The virtual display service limits how many local clients it serves and drops ones that send nothing.
- The desktop window no longer loads fonts from another site.

### Fixed

- On the phone, if Link's connection server broke (for example when the network went away under it),
  it could retry flat out and drain the battery; it now waits a moment between tries and logs why.
  The blocked-devices list and device permissions now say when they cannot be read, instead of showing
  an empty list.
- Typing on the PC into the phone (Remote input, Remote control) no longer garbles words when you type fast:
  keys could arrive out of order, and the phone could write back the text from before the previous key.
- The phone camera looks sharper on the PC and uses data only where it shows: the virtual webcam is now
  1080p, and the phone sends 1080p (about 5 Mbps) only while a program on the PC is using that webcam.
  With just the Camera panel open it sends 720p (about 2.5 Mbps), and through Tailscale at most 2.5 Mbps.
  The Camera panel's preview is twice as large with less JPEG blocking. Update both apps together; the
  Windows installer updates the virtual camera too.
- The Do not disturb button no longer pulses as if busy while the phone is offline or has not given DND access;
  it is just greyed out. Only a running speed test pulses.
- Extend screen could fail with "no second screen is available" when the virtual display's settings file
  was left unreadable by an older install; it is now replaced with a fresh one.
- Remote control and Extend screen pictures no longer get stuck at their lowest quality (about 1 Mbps and
  ten frames a second) on a good network.
- Touches, keys, game controller and audio sent through the phone's tool connections are sent at once
  instead of being batched, which cut their delay.
- A TV or PC that joined through another of your devices no longer shows as a phone while it is offline: devices now
  share each other’s type, and one whose type is still unknown gets a neutral icon.
- Audio Sink (and Remote Mic) on a guest could go back to the connect screen while audio kept playing. A join
  that was replaced or cancelled while still connecting could later connect anyway and play on its own; the
  host ending a session also left the guest's playback running. Both now stop, on the phone and on the PC.

- A permission with no saved value showed as off in a device's permissions, although the PC and the phone treat it
  as on (every permission starts on). The switch now shows what is really allowed.
- Screen readers and keyboards could not use the Files tab rows properly (a row was a button that held other
  buttons). The file name is now the row's own button; mouse, touch and the TV remote work as before.
- "Open in Maps" now opens OpenStreetMap, on the PC and the phone.
- A permission that fails to save now switches back and says so.
- Turning on the webcam without the video component no longer leaves the switch stuck as busy.

## 0.1.0

Initial public release of Link for Windows, Android, and Android TV.
