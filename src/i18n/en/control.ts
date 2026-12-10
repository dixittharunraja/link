import type { Catalog } from '.';
import { registerMessages } from '../messages';

// The device control panel and the per-device permissions dialog. Both load on demand, so these strings stay out of
// the startup bundle. Keys keep their 'devices.' prefix: they describe a device, only the loading differs.
export const control = {
  // Permissions dialog
  'devices.perm.clipboard': 'Clipboard sync',
  'devices.perm.clipboardDesc': 'Send this device your clipboard content.',
  'devices.perm.files': 'Allow file access',
  'devices.perm.filesDesc': 'Let this device browse and mount this device’s folders.',
  'devices.perm.telephony': 'Allow telephony',
  'devices.perm.telephonyDesc': 'Send this device your incoming call notifications.',
  'devices.perm.notifications': 'Allow notification mirroring',
  'devices.perm.notificationsDesc': 'Send this device your app notifications.',
  'devices.perm.input': 'Allow remote input',
  'devices.perm.inputDesc':
    'Let this device send mouse clicks, touchpad movements, stylus input, keyboard typing and D-pad commands to this system.',
  'devices.perm.camera': 'Allow camera as webcam',
  'devices.perm.cameraDesc': 'Let this device use your camera as its webcam. Your camera only turns on when it asks.',
  'devices.perm.location': 'Allow location',
  'devices.perm.locationPhoneDesc':
    'Let this device see where your phone is, to find it if it is lost. It also keeps your last known position.',
  'devices.perm.locationPcDesc':
    'Let this device see where this PC is, to find it if it is lost. Needs Location services and "Let desktop apps access your location" on in Windows Settings.',
  'devices.perm.noLocationAccess': 'Link has no location access, so this device cannot locate your phone yet.',
  'devices.perm.allowLocation': 'Allow location',
  'devices.perm.approximateOnly':
    'Only approximate location is allowed, so positions are off by up to a few kilometres. Allow precise location for Link in Android settings for GPS accuracy.',
  'devices.perm.foregroundOnly': 'Location works only while Link is open. Allow it all the time so a lost, locked phone can still be found.',
  'devices.perm.allowAllTheTime': 'Allow all the time',
  'devices.perm.remoteControl': 'Allow remote control and extend screen',
  'devices.perm.remoteControlDesc':
    'Let this device view your screen, use it as an extra display, and interact with touch, mouse and keyboard input.',
  'devices.perm.joystick': 'Allow joystick',
  'devices.perm.joystickDesc': 'Let this device act as a game controller on this system.',
  'devices.perm.commands': 'Allow run command',
  'devices.perm.commandsDesc': 'Let this device see and trigger your allowed commands.',
  // Device control panel
  'devices.panel.groupQuick': 'Quick',
  'devices.panel.groupTools': 'Tools',
  'devices.panel.groupCommands': 'Commands',
  'devices.panel.ring': 'Ring',
  // Shown on the Ring button while the device rings; short so the button keeps its size.
  'devices.panel.stopRinging': 'Stop',
  'devices.panel.locate': 'Locate',
  'devices.panel.lock': 'Lock',
  'devices.panel.unlock': 'Unlock',
  'devices.panel.flashlight': 'Flashlight',
  'devices.panel.dnd': 'Do not disturb',
  'devices.panel.speedTest': 'Speed test',
  'devices.panel.speedTestRunning': 'Testing the connection speed to {name}…',
  'devices.panel.presenter': 'Presenter',
  'devices.panel.remoteInput': 'Remote input',
  'devices.panel.remoteControl': 'Remote control',
  'devices.panel.extendScreen': 'Extend screen',
  'devices.panel.camera': 'Camera',
  'devices.panel.joystick': 'Joystick',
  'devices.panel.connected': 'Connected',
  'devices.panel.unpaired': 'This device is not paired. Pair it to trust it and see its controls.',
  'devices.panel.pairDevice': 'Pair device',
  'devices.panel.offline': '{name} is offline. These controls work again when it reconnects.',
  'devices.panel.lastSeen': 'Last seen {when} · {accuracy}. Show on map',
  'devices.panel.volume': 'Volume',
  'devices.panel.alarmNoMute': 'The alarm volume cannot be muted',
  'devices.panel.brightness': 'Screen brightness',
  'devices.panel.mute': 'Mute',
  'devices.panel.unmute': 'Unmute',
  'devices.panel.muteNamed': 'Mute {name}',
  'devices.panel.media': 'Media',
  'devices.panel.unknownTrack': 'Unknown track',
  'devices.panel.unknownArtist': 'Unknown artist',
  'devices.panel.previous': 'Previous',
  'devices.panel.play': 'Play',
  'devices.panel.pause': 'Pause',
  'devices.panel.next': 'Next',
  'devices.panel.mount': 'Virtual drive',
  'devices.panel.mountedOn': 'Mounted on {letter}',
  'devices.panel.notMounted': 'Not mounted',
  'devices.panel.autoDetect': 'Automatic',
  'devices.panel.driveLetter': 'Drive letter: {letter}',
  'devices.panel.driveLetterList': 'Drive letters',
  'devices.panel.mountFailed': 'Could not mount the drive: {reason}',
  'devices.panel.unmountFailed': 'Could not unmount the drive: {reason}',
  'devices.panel.letterFailed': 'Could not change the drive letter: {reason}',
} satisfies Catalog;

registerMessages(control);
