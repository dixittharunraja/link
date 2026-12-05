# Google Play policy declarations (draft)

Draft text for the Play Console *App content* forms and the in-app prominent disclosures. Keep it
in step with `app/src/main/AndroidManifest.xml`: when a permission is added or dropped, update this
file in the same change.

Link connects a user's own devices on the local network (phone or TV and a Windows PC). It has no
server, no account and no analytics: everything below goes only to devices the user has paired, or
admitted with a PIN shown on this phone, and is enforced per device on the phone (Settings, per
device permissions).

## How sensitive permissions are requested

- Nothing sensitive is requested at launch. Each runtime permission is requested when the user
  taps the feature that needs it, or the matching step of the onboarding guide. That step shows
  the explanation first and needs a tap to continue (see `src/components/OnboardingWizard.tsx`).
- Special access (all-files access, notification access, Do Not Disturb access, display over other
  apps, accessibility, battery optimisation) cannot be granted by a dialog. Link opens the system
  settings page only after the user taps the matching button.
- Declining any of them turns off only that feature.

## Per-permission use

| Permission | Feature | What is accessed and where it goes |
|---|---|---|
| `READ_PHONE_STATE`, `READ_CALL_LOG` | Incoming-call alerts on the PC | Ringing, answered or ended state, plus the incoming number. Since Android 10 the number arrives only with `READ_CALL_LOG`. Sent only to paired devices allowed "Telephony". The call log itself is never read or uploaded. |
| `ANSWER_PHONE_CALLS` | Call controls | Answer or reject the ringing call from a paired PC. |
| `READ_CONTACTS` | Caller ID | The incoming number is looked up to show a name (and photo) in the alert. The address book stays on the phone. |
| `MANAGE_EXTERNAL_STORAGE` (Android 11+); `READ`/`WRITE_EXTERNAL_STORAGE` (Android 10 only, `maxSdkVersion=29`) | Remote file browsing ("mount the phone as a drive") | Paired devices the user allowed "File access" can list, open, upload and download files in shared storage. A file manager over the LAN needs broad access; per-file pickers cannot serve it. |
| `RECORD_AUDIO`, `FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION` | Remote Mic, Audio Relay, Walkie Talkie, screen sharing for remote control | Microphone, system playback audio or the screen, captured only during a session the user starts (screen and playback capture after the system consent dialog), and streamed encrypted to the chosen device. The service adds the microphone or mediaProjection type only for the length of that session and drops it when the session ends. |
| `CAMERA`, `FOREGROUND_SERVICE_CAMERA` | Phone as a webcam; QR pairing | Camera frames, only while the user streams to a paired PC (allowed "Camera") or scans a pairing code. The service adds the camera type only while a stream runs. |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE_LOCATION` | Find my phone | One location fix, taken only when a paired device the user allowed "Location" asks for it. Shown on that device's map. No tracking or history is uploaded. The service holds the location type only while that fix is taken (30 s at most). |
| `SYSTEM_ALERT_WINDOW` | Presenter pointer | Draws the pointer dot over the app being presented from while a paired device steers it. |
| `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE` | Background connection | The always-on service runs as `connectedDevice` only and keeps sockets to paired devices alive. Its notification is an ordinary ongoing service notification; a user who swipes it away (Android 13+) is not overridden, it comes back only when a capture starts or ends. |
| `BIND_NOTIFICATION_LISTENER_SERVICE` (special access) | Notification mirroring, media controls | Notifications are mirrored only to paired devices allowed "Notifications". Lock-screen secret notifications and one-time codes are hidden or redacted (`LinkPolicy.notificationMirrorMode`). |
| `ACCESS_NOTIFICATION_POLICY` (special access) | Do Not Disturb sync | Read and set DND from a paired device. |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | Background keep-alive (optional step) | Use case to declare: companion app for the user's own PC. Doze drops the local connection, so incoming calls and notifications stop reaching the PC. Optional, and asked only from its own onboarding step. |
| `CHANGE_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE`, `WAKE_LOCK` | LAN discovery and transfers | Multicast lock while discovering. A low-latency Wi-Fi lock only during a screen, camera, audio or input session; a partial wake lock only while a file, audio or drive session is active. All are released when the session ends; nothing is held while idle. |

## Exported components

- `MainActivity` (launcher) and `ShareActivity` (share target) are exported, as the launcher and the share
  sheet require. Both accept only `content:` URIs from other apps' providers: `file:` URIs and Link's own
  authorities are dropped (`LinkShareUris`), so another app cannot make Link read its private files. A share
  to a paired device's Direct Share tile is sent only after a one-tap confirmation that names the device
  and the files, because the activity cannot tell the system share sheet from another app calling it.
- `rikka.shizuku.ShizukuProvider` is exported because the Shizuku API library requires it: the Shizuku
  service (another app) hands its binder to it. It is protected by `INTERACT_ACROSS_USERS_FULL`, which
  only the system and Shizuku running as shell hold. Shizuku is optional and used only for
  game-controller input on devices where the user set it up.
- The notification listener and accessibility services are exported with their system bind permissions,
  as Android requires.

## Large screens

The portrait lock is gone: Android 16 ignores it on screens 600 dp and wider anyway. The UI is the same
responsive web layout the desktop and TV use, so it follows the device orientation on phones and
tablets; TVs are fixed to landscape. Not yet checked on a real tablet or foldable.

## Accessibility service declaration

`LinkAccessibilityService` is **not** an accessibility tool (`isAccessibilityTool` is not set), so it
needs the Play Console accessibility declaration and the disclosure below. The settings page shows
`@string/accessibility_service_description` (`android/res/values/link_strings.xml`).

- **Purpose:** remote control of this phone or TV from the user's own paired PC or phone:
  - taps, swipes and global navigation (Back, Home, Recents, D-pad on TVs)
  - typing received text into the focused field
- **Data accessed:** only the focused input field, to insert text (`canRetrieveWindowContent`).
  Window lists are not requested. Screen content is not collected, stored or sent.
- **When it acts:** only while a paired device the user allowed "Remote input" is sending input, or
  while a remote-control screen session the user accepted on this device runs, and then only for the
  device that session streams to (a paired device allowed "Remote control", or a guest admitted with
  an on-screen PIN).

## Prominent disclosure text (shown before the request)

> **Accessibility (optional).** Link uses Android's Accessibility service to let you control this
> device from your other devices: it performs the taps, swipes and navigation they send and types
> their text into the focused field. Link reads only that text field and does not collect, store
> or share what is on your screen. Turn it on only if you want remote control.

> **Phone state and call log.** Link reads the state of incoming calls and the caller's number so
> your PC can show who is calling and pause playback. Your call history is not read or uploaded.

> **Contacts.** Link looks up the caller's number in your contacts to show a name on your PC. Your
> contacts stay on this phone.

> **All files access.** Lets your paired PC browse and transfer files on this phone over your
> local network. Nothing is uploaded anywhere else.

> **Location.** Lets your paired devices find this phone if it is lost. A location is taken only
> when one of your devices asks, and goes only to it.

## Data safety form (summary)

- **Collected or shared with third parties:** none. No data leaves the user's own devices, and
  there is no server or SDK that receives user data.
- **Encryption in transit:** yes. TLS with pinned certificates between paired devices, and
  AES-GCM for audio and input streams.
- **Deletion:** unpairing a device deletes its trust entry and its permissions. Uninstalling
  removes all data. Backup and device transfer are disabled (`data_extraction_rules.xml`), so
  the identity is never copied.

## Open items before submission

- Onboarding asks only for the persistent notification; every other permission is requested, with an
  explanation first, when the user turns on the feature that needs it (src/utils/permissionPrompt.ts).
- ACCESS_BACKGROUND_LOCATION is declared so Find my phone works while the phone is locked and Link is
  closed. Submit the background location declaration: core feature "find a lost device for its owner",
  a video showing a paired PC locating the locked phone, and the in-app disclosure
  (common.perm.backgroundLocation.reason) shown before Android's "Allow all the time" screen. It is only
  asked for after the user turns Location on for a device, and a fix is only taken when a paired device
  with Location allowed asks.
- `READ_CALL_LOG` is a restricted permission. Submit the Call Log declaration under the exception
  "connected device companion / caller ID", with a video of the incoming-call alert on the PC.
- The portrait lock was removed (see Large screens). Check the layout on a tablet and a foldable.
