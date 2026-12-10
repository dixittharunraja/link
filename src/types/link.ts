// The contract between the UI and the native side. LinkApi is implemented once, over Tauri commands and events
// (src/bridge/native.ts, src-tauri/src/commands/), on every platform. Payload shapes follow the Rust serializers
// (camelCase), and src/bridge/payloads.ts checks every one at runtime. A feature only some platforms have is listed
// by the core's capability report (app_features); the UI asks `supports(feature)` (LinkFeature) before showing it,
// and its call answers with a documented stub or an UnsupportedError elsewhere.

import type { LinkErrorCode } from '../utils/errors';
import type { CommandEntry, VolumeSink } from './peer';

/** Unsubscribes an event listener registered through LinkApi. */
type Unsubscribe = () => void;

/** This device, as the native side describes it (core/identity.rs DeviceIdentity). */
export interface LocalIdentity {
  deviceId: string;
  deviceName: string;
  deviceType?: string;
  ipAddress?: string;
  ipAddresses?: string[];
  incomingCapabilities?: string[];
  outgoingCapabilities?: string[];
  fingerprint?: string;
  visibility?: boolean;
}

/** A device with a live connection (device-connected event, get_connected_devices). */
export interface ConnectedDevice {
  deviceId: string;
  deviceName: string;
  deviceType?: string;
  ipAddress?: string;
  // How it is reached: on the local network or through Tailscale.
  link?: 'lan' | 'remote';
  incomingCapabilities?: string[];
  outgoingCapabilities?: string[];
  allowedCapabilities?: string[];
  driveLetter?: string;
  trusted: boolean;
}

/** A paired device from the trust store (core/trust.rs TrustedDevice). */
export interface TrustedDevice {
  deviceId: string;
  deviceName: string;
  lastKnownIp?: string;
  deviceType?: string;
  pairedAt?: number;
}

/** A device heard on the network (core/discovery.rs DiscoveredPeer). */
export interface DiscoveredDevice {
  deviceId: string;
  deviceName: string;
  deviceType?: string;
  ipAddress?: string;
  ip?: string;
  lastSeen?: number;
  intervalMs?: number;
  // Heard while paired: a device with visibility off announces itself to paired devices only.
  trusted?: boolean;
}

/** core/settings.rs BlockEntry. */
export interface BlockEntry {
  id: string;
  label: string;
  type: 'device' | 'ip';
  blockedAt?: number;
  deviceType?: string;
  ip?: string;
}

/** Every per-device permission switch: ALL_PERMISSION_KEYS in core/permissions.rs plus the phone's camera
 *  (LinkCapabilitiesSchema.java). A key missing from a device's entry is off, unless it is a simple control
 *  (utils/permissionPresets.ts). */
export const PERMISSION_KEYS = [
  'fileaccess', 'lock', 'runcommand', 'presenter', 'flashlight', 'touchpad', 'systemvolume', 'mpris',
  'telephony', 'notification', 'notificationMirroring', 'dnd', 'clipboard', 'remoteinput', 'remotecontrol', 'joystick',
  'location', 'camera',
] as const;
export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export function isPermissionKey(key: string): key is PermissionKey {
  return (PERMISSION_KEYS as readonly string[]).includes(key);
}

/** The space the phone's system bars take on each edge, in CSS pixels (MainActivity.watchSystemInsets). */
export interface SystemInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** What each paired device may do here: device id -> permission -> allowed. */
export type DevicePermissions = Record<string, Partial<Record<PermissionKey, boolean>>>;

/** The shell command whitelist, keyed by command id. */
type CommandList = Record<string, CommandEntry>;

/** A pairing QR's proof: the host's key fingerprint and a one-time token. */
export interface PairingProof {
  fingerprint: string;
  token: string;
}

interface PairByIpResult {
  // The code once the other device's pairing nonce is in; null when it never came (the reason arrives as onPairingFailed).
  pin: string | null;
  deviceId: string;
  verified?: boolean;
}

/** Android runtime permissions by name ('granted' or 'denied'). */
type RuntimePermissions = Record<string, string>;

interface EnabledStatus {
  enabled: boolean;
}

interface GrantedStatus {
  granted: boolean;
}

interface BatteryOptimizationStatus {
  isIgnoring: boolean;
}

interface LocationAccess {
  granted: boolean;
  precise: boolean;
  /** "Allow all the time": a fix can be taken while the phone is locked and Link is closed. */
  background: boolean;
}

export interface SpeedTestResult {
  latencyMs: number;
  uploadSpeedMbps: number;
  downloadSpeedMbps: number;
}

export interface TailscaleStatus {
  running: boolean;
  ip: string | null;
}

/** A notification mirrored from a phone (link.notification). */
export interface NotificationBody {
  id: string;
  appName: string;
  title?: string;
  text?: string;
  ticker?: string;
  requestReplyId?: string;
  isCancel?: boolean | string;
}

interface SystemVolumeBody {
  sinkList?: VolumeSink[];
}

export interface MprisBody {
  title?: string;
  artist?: string;
  player?: string;
  isPlaying?: boolean;
}

/** A link.location answer. It comes from another device, so every field is checked before use. */
export type NativeScan = { kind: 'scanned'; text: string } | { kind: 'cancelled' } | { kind: 'unavailable' };

export interface LocationReport {
  status?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  accuracy?: unknown;
  altitude?: unknown;
  speed?: unknown;
  provider?: unknown;
  time?: unknown;
  fresh?: unknown;
}

/** link.remotecontrol.signal: WebRTC signalling and session state between viewer and host. */
export interface RemoteControlSignal {
  type: string;
  source?: string;
  facing?: string;
  reason?: string;
  sdp?: string;
  candidate?: RTCIceCandidateInit;
  cameras?: unknown;
  current?: unknown;
  [key: string]: unknown;
}

/** A 'denied' signal's reason when the phone allowed its camera but could not start it (Android 14+ in the background). */
export const CAMERA_UNAVAILABLE_REASON = 'camera-unavailable';

/** link.remotecontrol.input: pointer, key and scroll events from a viewer. */
export type RemoteControlInput = Record<string, unknown>;

/** One digitizer (pen or touch) sample. */
interface DigitizerEvent {
  x?: number;
  y?: number;
  touching?: boolean;
  active?: boolean;
  pressure?: number;
  tool?: string;
  [key: string]: unknown;
}

/** link.walkietalkie.* bodies. Sent by other devices, so handlers check what they rely on. */
export interface WalkieTalkieBody {
  sessionId?: string | null;
  deviceId?: string;
  name?: string;
  reason?: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  members?: { deviceId: string; name: string }[];
  [key: string]: unknown;
}

export type InputGuestMode = 'presenter' | 'touchpad' | 'remotecontrol' | 'extendscreen';

/** A device using this one's input server, unpaired (by address) or paired. */
interface InputGuestSession {
  ip?: string;
  deviceId?: string;
  name: string;
  mode: string;
}

export interface InputGuestStatus {
  admittedGuests?: InputGuestSession[];
  pairedSessions?: InputGuestSession[];
}

export type JoystickDriverStatus = 'unknown' | 'ready' | 'missing' | 'error';

export interface JoystickController {
  ip: string;
  name: string;
  padIndex: number;
}

export interface JoystickStatus {
  driverStatus?: JoystickDriverStatus;
  driverError?: string | null;
  connectedControllers?: JoystickController[];
}

export interface AudioListener {
  id: string;
  label: string;
}

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

/** One of this PC's outputs that can play a copy of its sound (local outputs). */
export interface LocalOutput {
  id: string;
  name: string;
  on: boolean;
  delayMs: number;
  volume: number;
}

/** The output being copied (the system's) and the others a copy can play on. */
export interface LocalOutputs {
  source?: string;
  outputs: LocalOutput[];
}

export interface AudioSinkStatus {
  hosting?: boolean;
  listening?: boolean;
  listeners?: AudioListener[];
  hostLabel?: string;
}

export interface RemoteMicStatus {
  hosting?: boolean;
  streaming?: boolean;
  listeners?: AudioListener[];
}

/** The result of starting a host (audio sink, remote mic, file portal). */
export interface StartResult {
  started: boolean;
  port?: number;
  error?: string;
}

/** A file staged for the file portal. */
export interface PortalFile {
  localPath: string;
  relPath: string;
}

export interface PortalPeerFile {
  id: string;
  name: string;
  size: number;
}

export interface PortalStatus {
  receiving?: boolean;
  webMode?: boolean;
  port?: number;
  stagedFiles?: { name: string; localPath: string }[];
  connected?: boolean;
  transferring?: boolean;
  isHost?: boolean;
  connId?: string;
  peerName?: string;
  sending?: boolean;
}

/** A file or folder on a paired device, as its file server lists it (LinkFsServer.java). */
export interface FsEntryInfo {
  name: string;
  size: number;
  isDirectory: boolean;
  mtime?: number;
}

/** A storage root (internal storage, SD card, a drive). */
export interface FsRootInfo {
  name: string;
  path: string;
  [key: string]: unknown;
}

export interface FsTransferProgress {
  transferId: string;
  direction: 'download' | 'upload';
  deviceId: string;
  path: string;
  transferred: number;
  total: number;
}

export interface DeviceMountConfig {
  preferredDriveLetter?: string;
  occupiedLetters?: string[];
  letters?: string[];
}

export interface RecentPhoto {
  path: string;
  name: string;
  size: number;
  modified: number;
}

export interface DeviceApp {
  package: string;
  label: string;
  icon?: string;
}

export interface VcamStatus {
  supported: boolean;
  available: boolean;
  registered: boolean;
  active: boolean;
  connected: boolean;
  width?: number;
  height?: number;
  cameraName?: string;
}

export interface VcamNativeStatus {
  available: boolean;
  offered: boolean;
  live: boolean;
  error: string | null;
}

export interface H264Status {
  supported: boolean;
  installed: boolean;
  version?: string;
  source?: string;
}

export interface OpenExternalResult {
  method: 'player' | 'playlist' | 'browser';
  player?: string;
}

// A paired device offering files to this PC; the user answers it before anything transfers.
export interface ShareOffer {
  transferId: string;
  deviceId: string;
  deviceName: string;
  count: number;
  totalSize: number;
  names: string[];
}

export interface ShareStatus {
  transferId: string;
  deviceId: string;
  state: string;
  message: string;
}

/**
 * Features only one platform has. `supports` answers for them, so a caller need not infer a feature from whether
 * a member exists; the stubs on the other platform keep every member callable either way.
 */
export type LinkFeature =
  // Android
  | 'locationAccess' | 'deviceApps' | 'sharedFiles' | 'immersiveMode' | 'mouseRelay' | 'joystickController'
  | 'remoteMicHost' | 'remoteControlHost' | 'vibrate'
  // Desktop
  | 'recentPhotos' | 'shareOffers' | 'commands' | 'virtualCamera' | 'h264' | 'driveMount' | 'remoteMicListen'
  | 'audioDevices' | 'localOutputs' | 'portalSaveDir' | 'openAtLogin' | 'joystickHost';

export interface LinkApi {
  /** True on Android (phone and TV). */
  isMobile: boolean;
  /** Whether this platform has a feature; see LinkFeature. */
  supports: (feature: LinkFeature) => boolean;
  getIdentity: () => Promise<LocalIdentity>;
  getVisibility: () => Promise<boolean>;
  setVisibility: (enabled: boolean) => Promise<unknown>;
  getDiscoveredDevices: () => Promise<DiscoveredDevice[]>;
  onDeviceDiscovered: (cb: (info: DiscoveredDevice) => void) => Unsubscribe;
  onDeviceExpired: (cb: (deviceId: string) => void) => Unsubscribe;
  connectTo: (host: string) => Promise<unknown>;

  // Pairing
  // Resolves with the code once the other device has answered (pairing v2); null on the phone when it did not.
  requestPairing: (deviceId: string) => Promise<string | null>;
  requestPairingByIp: (ip: string, proof?: PairingProof) => Promise<PairByIpResult | null>;
  // Pairing is open only while the Add Device screen is; the QR carries the fingerprint and token these return.
  openPairingWindow: () => Promise<PairingProof>;
  refreshPairingToken: () => Promise<string | null>;
  closePairingWindow: () => Promise<void>;
  // A tool shows a QR carrying its fingerprint and a one-time token; a guest that scans it hands it back here.
  openGuestQr: (port: number) => Promise<PairingProof>;
  refreshGuestQr: (port: number) => Promise<string | null>;
  closeGuestQr: (port: number) => Promise<void>;
  rememberGuestScan: (addresses: string, fingerprint: string, token: string) => Promise<void>;
  acceptPairing: (deviceId: string) => Promise<unknown>;
  cancelPairing: (deviceId: string) => Promise<unknown>;
  rejectPairing: (deviceId: string, shouldBlock?: boolean, deviceName?: string, deviceType?: string) => Promise<unknown>;
  unpair: (deviceId: string) => Promise<unknown>;
  exitPool: () => Promise<unknown>;

  // Blocklist
  getBlocklist: () => Promise<BlockEntry[]>;
  blockDevice: (id: string, label: string, type: 'device' | 'ip') => Promise<BlockEntry[]>;
  unblockDevice: (id: string) => Promise<BlockEntry[]>;

  // Device Actions
  sendFindMyDevice: (deviceId: string) => Promise<unknown>;
  sendStopRinging: (deviceId: string) => Promise<unknown>;
  stopRingingLocal: () => Promise<unknown>;
  // Locate (utils/deviceLocation.ts): asks a paired phone where it is; answers come as onLocationReceived.
  requestDeviceLocation: (deviceId: string) => Promise<unknown>;
  onLocationReceived: (cb: (deviceId: string, body: LocationReport) => void) => Unsubscribe;
  // Android only (supports('locationAccess')): whether this phone may report its position; the desktop rejects, and
  // the permissions dialog shows no location hint there. refreshLocationAccess re-declares the background
  // service after a grant (a no-op on the desktop).
  getLocationAccess: () => Promise<LocationAccess>;
  refreshLocationAccess: () => Promise<unknown>;
  renameDevice: (newName: string) => Promise<string>;
  sendLockRequest: (deviceId: string, setLocked: boolean) => Promise<unknown>;
  sendLockStatusRequest: (deviceId: string) => Promise<unknown>;
  sendFlashlightToggle: (deviceId: string, enabled: boolean) => Promise<unknown>;
  sendDndSet: (deviceId: string, enabled: boolean) => Promise<unknown>;
  
  // Volume & MPRIS
  sendSetVolume: (deviceId: string, sinkName: string, volume: number) => Promise<unknown>;
  sendSetMute: (deviceId: string, sinkName: string, muted: boolean) => Promise<unknown>;
  sendMprisAction: (deviceId: string, player: string, action: string) => Promise<unknown>;

  // Speed Test & Commands
  runSpeedTest: (deviceId: string) => Promise<SpeedTestResult>;
  pickCommandFile: () => Promise<string | null>;
  getCommands: () => Promise<CommandList>;
  setCommand: (key: string, cmd: CommandEntry) => Promise<CommandList>;
  removeCommand: (key: string) => Promise<CommandList>;
  sendRunCommandTrigger: (deviceId: string, key: string) => Promise<unknown>;
  sendNotificationReply: (deviceId: string, replyId: string, message: string) => Promise<unknown>;

  // Config
  getPauseMusicEnabled: () => Promise<boolean>;
  setPauseMusicEnabled: (enabled: boolean) => Promise<unknown>;
  getScreensaverInhibitEnabled: () => Promise<boolean>;
  setScreensaverInhibitEnabled: (enabled: boolean) => Promise<unknown>;
  getOpenAtLogin: () => Promise<boolean>;
  setOpenAtLogin: (enabled: boolean) => Promise<unknown>;

  // Mobile Permissions & Actions
  checkPermissions: () => Promise<RuntimePermissions>;
  // The same request as requestMobilePermission on Android; a no-op on the desktop.
  requestPermissions: (permission: string) => Promise<unknown>;
  requestMobilePermission: (permission: string) => Promise<unknown>;
  checkNotificationAccess: () => Promise<EnabledStatus>;
  requestNotificationAccess: () => Promise<unknown>;
  checkAllFilesAccess: () => Promise<EnabledStatus>;
  requestAllFilesAccess: () => Promise<unknown>;
  checkDndPermission: () => Promise<GrantedStatus>;
  requestDndPermission: () => Promise<unknown>;
  isBatteryOptimizationIgnored: () => Promise<BatteryOptimizationStatus>;
  requestIgnoreBatteryOptimizations: () => Promise<unknown>;
  checkAccessibility: () => Promise<EnabledStatus>;
  requestAccessibility: () => Promise<unknown>;
  checkOverlayPermission: () => Promise<EnabledStatus>;
  requestOverlayPermission: () => Promise<unknown>;
  minimizeApp: () => Promise<unknown>;
  /** Scans one QR code with the phone's system scanner (Google Play services); 'unavailable' on a PC or without it. */
  scanQrNative: () => Promise<NativeScan>;

  // Input Relays
  sendRemoteInput: (deviceId: string, text?: string, specialKey?: string) => Promise<unknown>;
  sendRemoteControlSignal: (deviceId: string, signalBody: RemoteControlSignal) => Promise<unknown>;
  sendRemoteControlInput: (deviceId: string, inputBody: RemoteControlInput) => Promise<unknown>;
  requestRemoteControlHost: (deviceId?: string) => Promise<boolean>;
  requestCameraHost: (deviceId?: string, facing?: string) => Promise<boolean>;
  stopRemoteControlHost: () => Promise<unknown>;
  sendPresenterMove: (deviceId: string, dx: number, dy: number) => Promise<unknown>;
  cycleTargetDisplay: (deviceId: string) => Promise<unknown>;
  sendPresenterStop: (deviceId: string) => Promise<unknown>;
  sendSpecialKey: (deviceId: string, key: number) => Promise<unknown>;
  // Android only (supports('deviceApps')): the apps on another Android device, and launching one there. The remote
  // shows its app buttons only where the feature is; on the desktop these reject or do nothing.
  requestDeviceApps: (deviceId: string) => Promise<unknown>;
  launchDeviceApp: (deviceId: string, packageName: string) => Promise<unknown>;
  onDeviceAppsReceived: (cb: (deviceId: string, apps: DeviceApp[]) => void) => Unsubscribe;
  sendMouseMove: (deviceId: string, dx: number, dy: number) => Promise<unknown>;
  sendMouseScroll: (deviceId: string, dx: number, dy: number) => Promise<unknown>;
  sendMouseClick: (deviceId: string, clickType: string) => Promise<unknown>;
  sendMouseDrag: (deviceId: string, hold: boolean) => Promise<unknown>;
  sendDigitizerSession: (deviceId: string, action: string, w: number, h: number) => Promise<unknown>;
  sendDigitizerEvent: (deviceId: string, payload: DigitizerEvent) => Promise<unknown>;
  sendDigitizerAction: (deviceId: string, action: string) => Promise<unknown>;
  sendJoystickHello: (host: string, name: string) => Promise<unknown>;
  sendJoystickBye: (host: string) => Promise<unknown>;
  /** `turbo`: bits of the buttons the host presses and releases on its own while held, `rate` times a second. */
  sendJoystickState: (host: string, lx: number, ly: number, rx: number, ry: number, lt: number, rt: number, buttons: number, turbo: number, rate: number) => Promise<unknown>;
  vibrate: (amplitude: number, durationMs: number) => Promise<unknown>;
  onJoystickHelloAck: (cb: (ok: boolean, padIndex: number | null, error: string | null) => void) => Unsubscribe;
  onJoystickPinRequired: (cb: (pin: string) => void) => Unsubscribe;
  onJoystickPing: (cb: () => void) => Unsubscribe;
  onJoystickForcedDisconnect: (cb: (reason: string) => void) => Unsubscribe;
  startJoystickHost: () => Promise<unknown>;
  stopJoystickHost: () => Promise<unknown>;
  getJoystickStatus: () => Promise<JoystickStatus>;
  checkJoystickDriver: () => Promise<JoystickStatus>;
  acceptJoystickGuest: (connId: string) => Promise<unknown>;
  rejectJoystickGuest: (connId: string) => Promise<unknown>;
  blockJoystickGuest: (connId: string) => Promise<unknown>;
  kickJoystickGuest: (connId: string) => Promise<unknown>;
  kickJoystickController: (ip: string) => Promise<unknown>;
  blockJoystickController: (ip: string, label?: string) => Promise<unknown>;
  onJoystickDriverStatus: (cb: (status: JoystickDriverStatus, error: string | null) => void) => Unsubscribe;
  onJoystickRosterChanged: (cb: () => void) => Unsubscribe;
  onJoystickGuestPinPending: (cb: (connId: string, pin: string, remoteAddress: string, name: string) => void) => Unsubscribe;
  // Input Guest Session (Presenter & Remote Control)
  startInputGuestHost: () => Promise<unknown>;
  stopInputGuestHost: () => Promise<unknown>;
  joinInputGuest: (host: string, name?: string, mode?: InputGuestMode) => Promise<unknown>;
  leaveInputGuest: () => Promise<unknown>;
  getInputGuestStatus: () => Promise<InputGuestStatus>;
  acceptInputGuest: (connId: string) => Promise<unknown>;
  rejectInputGuest: (connId: string) => Promise<unknown>;
  blockInputGuest: (connId: string) => Promise<unknown>;
  kickInputGuest: (ip: string) => Promise<unknown>;
  onInputGuestPinPending: (cb: (connId: string, pin: string, remoteAddress: string, name: string, mode: InputGuestMode) => void) => Unsubscribe;
  onInputGuestPinRequired: (cb: (pin: string) => void) => Unsubscribe;
  onInputGuestAdmitted: (cb: (mode: InputGuestMode, resolvedHost?: string, hostDeviceType?: string) => void) => Unsubscribe;
  onInputGuestClosed: (cb: (reason: string) => void) => Unsubscribe;
  onInputGuestError: (cb: (error: string) => void) => Unsubscribe;
  onInputGuestRosterChanged: (cb: () => void) => Unsubscribe;

  // Audio Sink
  getAudioSinkDevices: () => Promise<AudioDevice[]>;
  startAudioSink: (audioDeviceId?: string) => Promise<StartResult>;
  switchAudioSinkDevice: (audioDeviceId?: string) => Promise<unknown>;
  setAudioSinkMuted: (muted: boolean) => Promise<unknown>;
  kickAudioSinkListener: (connId: string) => Promise<unknown>;
  blockAudioSinkListener: (connId: string) => Promise<unknown>;
  getAudioSinkListeners: () => Promise<AudioListener[]>;
  getAudioSinkStatus: () => Promise<AudioSinkStatus>;
  endAudioSink: () => Promise<unknown>;
  joinAudioSinkGuest: (host: string) => Promise<unknown>;
  joinAudioSinkPaired: (deviceId: string, token: string, deviceName?: string) => Promise<unknown>;
  acceptAudioSinkGuest: (connId: string) => Promise<unknown>;
  rejectAudioSinkGuest: (connId: string) => Promise<unknown>;
  blockAudioSinkGuest: (connId: string) => Promise<unknown>;
  leaveAudioSink: () => Promise<unknown>;
  queryAudioSinkSessions: () => Promise<unknown>;
  setAudioSinkListenerVolume: (volume: number) => Promise<unknown>;
  onAudioSinkListenerJoined: (cb: (id: string, label: string) => void) => Unsubscribe;
  onAudioSinkListenerLeft: (cb: (id: string) => void) => Unsubscribe;
  onAudioSinkGuestPinPending: (cb: (connId: string, pin: string, remoteAddress: string, deviceName?: string) => void) => Unsubscribe;
  onAudioSinkPairedSessionStarted: (cb: (deviceId: string, token: string, host: string) => void) => Unsubscribe;
  onAudioSinkPairedSessionEnded: (cb: (deviceId: string) => void) => Unsubscribe;
  onAudioSinkAdmitted: (cb: (hostName: string) => void) => Unsubscribe;
  onAudioSinkLatency: (cb: (latencyMs: number) => void) => Unsubscribe;
  onAudioSinkHostMuted: (cb: (muted: boolean) => void) => Unsubscribe;
  /** The host this device listens to ended the session; on the desktop it also gives the reason. */
  onAudioSinkEnded: (cb: (reason?: string) => void) => Unsubscribe;
  /** Desktop: this PC stopped hosting (its own end, or the core stopping it). The phone ends hosting only from its UI. */
  onAudioSinkStopped: (cb: () => void) => Unsubscribe;
  onAudioSinkClosed: (cb: (reason: string) => void) => Unsubscribe;
  onAudioSinkError: (cb: (message: string) => void) => Unsubscribe;
  onAudioSinkPinComputed: (cb: (pin: string) => void) => Unsubscribe;

  // Remote Mic
  startRemoteMic: () => Promise<StartResult>;
  setRemoteMicMuted: (muted: boolean) => Promise<unknown>;
  kickRemoteMicListener: (connId: string) => Promise<unknown>;
  blockRemoteMicListener: (connId: string) => Promise<unknown>;
  acceptRemoteMicGuest: (connId: string) => Promise<unknown>;
  rejectRemoteMicGuest: (connId: string) => Promise<unknown>;
  blockRemoteMicGuest: (connId: string) => Promise<unknown>;
  getRemoteMicListeners: () => Promise<AudioListener[]>;
  getRemoteMicStatus: () => Promise<RemoteMicStatus>;
  endRemoteMic: () => Promise<unknown>;
  queryRemoteMicSessions: () => Promise<unknown>;
  joinRemoteMicPaired: (deviceId: string, token: string, deviceName?: string) => Promise<unknown>;
  joinRemoteMicGuest: (host: string) => Promise<unknown>;
  leaveRemoteMic: () => Promise<unknown>;
  // Listening is desktop only (the phone hosts; it answers with empty lists and no-ops). Playback endpoints (Windows ids) and where and how loud the received mic plays.
  getAudioOutputDevices: () => Promise<AudioDevice[]>;
  // Copies of this PC's sound on more of its own outputs (several headphones at once).
  getLocalOutputs: () => Promise<LocalOutputs>;
  setLocalOutput: (deviceId: string, on: boolean, delayMs: number, volume: number) => Promise<unknown>;
  stopLocalOutputs: () => Promise<unknown>;
  setRemoteMicOutputDevice: (deviceId: string) => Promise<unknown>;
  setRemoteMicVolume: (volume: number) => Promise<unknown>;
  onRemoteMicGuestPinPending: (cb: (connId: string, pin: string, remoteAddress: string, deviceName?: string) => void) => Unsubscribe;
  onRemoteMicListenerJoined: (cb: (id: string, label: string) => void) => Unsubscribe;
  onRemoteMicListenerLeft: (cb: (id: string) => void) => Unsubscribe;
  onRemoteMicError: (cb: (message: string) => void) => Unsubscribe;
  onRemoteMicPairedSessionStarted: (cb: (deviceId: string, token: string, host: string) => void) => Unsubscribe;
  onRemoteMicPairedSessionEnded: (cb: (deviceId: string) => void) => Unsubscribe;
  onRemoteMicPinComputed: (cb: (computedPin: string) => void) => Unsubscribe;
  onRemoteMicAdmitted: (cb: (hostName?: string) => void) => Unsubscribe;
  onRemoteMicEnded: (cb: (reason?: string) => void) => Unsubscribe;
  onRemoteMicClosed: (cb: (reason: string) => void) => Unsubscribe;

  // Walkie Talkie
  sendWalkieTalkieSignal: (deviceId: string, type: string, body: WalkieTalkieBody) => Promise<unknown>;
  broadcastWalkieTalkieSignal: (type: string, body: WalkieTalkieBody) => Promise<unknown>;
  onWalkieTalkieSignal: (cb: (deviceId: string, type: string, body: WalkieTalkieBody) => void) => Unsubscribe;
  startWalkieTalkieGuestListener: () => Promise<unknown>;
  stopWalkieTalkieGuestListener: () => Promise<unknown>;
  acceptWalkieTalkieGuest: (connId: string) => Promise<unknown>;
  rejectWalkieTalkieGuest: (connId: string) => Promise<unknown>;
  kickWalkieTalkieGuest: (connId: string) => Promise<unknown>;
  blockWalkieTalkieGuest: (connId: string) => Promise<unknown>;
  blockWalkieTalkieMember: (deviceId: string, label: string) => Promise<unknown>;
  sendWalkieTalkieGuestSignal: (connId: string, type: string, body: WalkieTalkieBody) => Promise<unknown>;
  onWalkieTalkieGuestPinPending: (cb: (connId: string, pin: string, remoteAddress: string, deviceName?: string) => void) => Unsubscribe;
  onWalkieTalkieGuestJoined: (cb: (connId: string, remoteAddress: string, deviceName: string) => void) => Unsubscribe;
  onWalkieTalkieGuestSignal: (cb: (connId: string, type: string, body: WalkieTalkieBody) => void) => Unsubscribe;
  onWalkieTalkieGuestLeft: (cb: (connId: string) => void) => Unsubscribe;
  joinWalkieTalkieGuest: (host: string) => Promise<unknown>;
  leaveWalkieTalkieGuest: () => Promise<unknown>;
  sendWalkieTalkieGuestMessage: (type: string, body: WalkieTalkieBody) => Promise<unknown>;
  onWalkieTalkieGuestPinComputed: (cb: (pin: string) => void) => Unsubscribe;
  onWalkieTalkieHostSignal: (cb: (type: string, body: WalkieTalkieBody) => void) => Unsubscribe;
  onWalkieTalkieHostEnded: (cb: (reason?: string) => void) => Unsubscribe;
  onWalkieTalkieHostClosed: (cb: (reason: string) => void) => Unsubscribe;
  onWalkieTalkieHostError: (cb: (message: string) => void) => Unsubscribe;

  // Portal Mode
  /** Android answers with content:// URIs, the desktop with staged files. */
  pickPortalFiles: (mode?: 'file' | 'directory') => Promise<string[] | PortalFile[]>;
  pickPortalSaveDir: () => Promise<string | null>;
  startPortalReceive: (webMode?: boolean) => Promise<StartResult>;
  takePendingSharedFiles: () => Promise<string[]>;
  onSharedFiles: (cb: () => void) => Unsubscribe;
  acceptPortalGuest: (connId: string, saveDir?: string) => Promise<unknown>;
  rejectPortalGuest: (connId: string) => Promise<unknown>;
  blockPortalGuest: (connId: string) => Promise<unknown>;
  holdPortalGuest: (connId?: string, hold?: boolean) => Promise<unknown>;
  disconnectPortalConnection: (connId: string) => Promise<unknown>;
  endPortalReceive: () => Promise<unknown>;
  joinPortalGuest: (host: string, files: PortalFile[]) => Promise<unknown>;
  setPortalDownloads: (files: { name: string; localPath: string }[]) => Promise<unknown>;
  requestPortalDownload: (fileId: string, saveDir?: string) => Promise<unknown>;
  leavePortalSend: () => Promise<unknown>;
  getPortalStatus: () => Promise<PortalStatus>;
  onPortalGuestPinPending: (cb: (connId: string, pin: string, remoteAddress: string, deviceName?: string) => void) => Unsubscribe;
  onPortalConnectionAdmitted: (cb: (connId: string, deviceName: string) => void) => Unsubscribe;
  onPortalConnectionClosed: (cb: (connId: string) => void) => Unsubscribe;
  onPortalPeerFilesChanged: (cb: (files: PortalPeerFile[]) => void) => Unsubscribe;
  onPortalFileStarted: (cb: (name: string) => void) => Unsubscribe;
  onPortalTransferStarted: (cb: (connId: string, name: string, size: number) => void) => Unsubscribe;
  onPortalTransferProgress: (cb: (connId: string, received: number, size: number) => void) => Unsubscribe;
  onPortalTransferComplete: (cb: (connId: string, destPath: string) => void) => Unsubscribe;
  onPortalPinComputed: (cb: (pin: string) => void) => Unsubscribe;
  onPortalAdmitted: (cb: (receiverDeviceName?: string) => void) => Unsubscribe;
  onPortalSendProgress: (cb: (sent: number, total: number) => void) => Unsubscribe;
  onPortalSendComplete: (cb: () => void) => Unsubscribe;
  onPortalEnded: (cb: () => void) => Unsubscribe;
  onPortalClosed: (cb: (reason: string) => void) => Unsubscribe;
  onPortalError: (cb: (message: string) => void) => Unsubscribe;
  /** The receiver stopped by itself (reason 'idle': no guest for a while). */
  onPortalStopped: (cb: (reason: string) => void) => Unsubscribe;
  onAppResumed: (cb: () => void) => Unsubscribe;
  getDeviceMountConfig: (deviceId: string) => Promise<DeviceMountConfig>;
  vcamStatus: () => Promise<VcamStatus>;
  vcamStart: () => Promise<unknown>;
  vcamStop: () => Promise<void>;
  vcamOpen: () => Promise<unknown>;
  vcamConnected: () => Promise<boolean>;
  vcamLog: (message: string) => Promise<void>;
  /** "Connect over the internet": on or off, the server the user chose (empty: built in) and the built-in one. */
  getInternetConnect: () => Promise<{ enabled: boolean; server: string; defaultServer: string }>;
  setInternetConnect: (enabled: boolean) => Promise<void>;
  /** A wss:// rendezvous server of the user's own, or '' for the built-in one. */
  setInternetServer: (server: string) => Promise<void>;
  getRemoteTailscaleEnabled: () => Promise<boolean>;
  setRemoteTailscaleEnabled: (enabled: boolean) => Promise<void>;
  getTailscaleStatus: () => Promise<TailscaleStatus>;
  /** Desktop only (supports('recentPhotos')): the photo strip shows only there; the phone rejects. */
  getRecentPhotos: (deviceId: string, limit?: number, before?: number) => Promise<RecentPhoto[]>;
  /** `size` and `mtime` (from the listing) key the disk cache; without them the photo is stat'ed first. */
  getPhotoThumbnail: (deviceId: string, path: string, size?: number, mtime?: number) => Promise<string>;
  copyPhotoToClipboard: (deviceId: string, path: string) => Promise<void>;
  h264Status: () => Promise<H264Status>;
  h264Install: () => Promise<unknown>;
  onH264ComponentNeeded: (cb: (feature: 'screen' | 'camera') => void) => Unsubscribe;
  /** Shows the same one-time download prompt screen sharing uses, worded for `feature`. */
  requestH264Component: (feature: 'screen' | 'camera') => Promise<void>;
  acceptShare: (transferId: string, saveDir: string) => Promise<void>;
  rejectShare: (transferId: string) => Promise<void>;
  sendFiles: (deviceId: string, paths: string[]) => Promise<string>;
  onShareOffer: (cb: (offer: ShareOffer) => void) => Unsubscribe;
  onShareOfferClosed: (cb: (transferId: string) => void) => Unsubscribe;
  onShareStatus: (cb: (status: ShareStatus) => void) => Unsubscribe;
  /** Receives the phone's camera in Rust (no WebView, no JPEG). Rejects when the H.264 component is missing. */
  vcamNativeStart: (deviceId: string) => Promise<void>;
  vcamNativeStop: (deviceId: string) => Promise<void>;
  vcamNativeStatus: (deviceId: string) => Promise<VcamNativeStatus>;
  vcamNativeConfig: (mirror: boolean, fill: boolean, zoom: number) => Promise<void>;
  /** The Camera panel's preview from Rust: 8-byte little-endian picture number then a JPEG, empty if nothing newer than `since`. */
  cameraPreviewFrame: (since: number) => Promise<ArrayBuffer>;
  setDeviceMountLetter: (deviceId: string, driveLetter: string) => Promise<unknown>;
  onDeviceMountChanged: (cb: (deviceId: string, driveLetter?: string) => void) => Unsubscribe;

  // File Explorer Client
  fsListRoots: (deviceId: string) => Promise<FsRootInfo[]>;
  /** One page of a folder, sorted by name; `limit` 0 (the default) returns the whole folder. */
  fsReaddir: (deviceId: string, path: string, offset?: number, limit?: number) => Promise<{ entries: FsEntryInfo[]; hasMore: boolean }>;
  /** A ~256 px JPEG of an image file on the device as a data URL, made by the device's `thumbnail`
   *  action and cached on disk by path, size and mtime. A `max` above 256 asks for a larger preview
   *  instead (desktop only), which is not cached on disk. */
  fsThumbnail: (deviceId: string, path: string, size: number, mtime: number, max?: number) => Promise<string>;
  fsStat: (deviceId: string, path: string) => Promise<FsEntryInfo>;
  fsRead: (deviceId: string, path: string, offset: number, length: number) => Promise<string>;
  fsCreateDirectory: (deviceId: string, path: string) => Promise<boolean>;
  fsDelete: (deviceId: string, path: string) => Promise<boolean>;
  fsRename: (deviceId: string, path: string, newPath: string) => Promise<boolean>;
  fsDownloadFile: (deviceId: string, remotePath: string, localPath: string) => Promise<boolean>;
  fsPickSavePath: (defaultName: string) => Promise<string | null>;
  fsPickSaveDirectory: () => Promise<string | null>;
  fsMountDevice: (deviceId: string) => Promise<boolean>;
  fsUnmountDevice: (deviceId: string) => Promise<boolean>;
  fsUploadItem: (deviceId: string, localPath: string, remoteParentPath: string) => Promise<boolean>;
  fsPickUploadItems: (mode: 'file' | 'directory') => Promise<string[]>;
  expandDroppedPaths: (filePaths: string[]) => Promise<PortalFile[]>;
  getPathForFile: (file: File) => string;
  fsGetStreamUrl: (deviceId: string, remotePath: string) => Promise<string>;
  fsCancelTransfer: (transferId: string) => Promise<boolean>;
  openExternal: (target: string) => Promise<OpenExternalResult>;
  fsOpenDocument: (deviceId: string, remotePath: string) => Promise<boolean>;
  onFsTransferProgress: (cb: (info: FsTransferProgress) => void) => Unsubscribe;

  // Permissions & Devices
  getPermissions: () => Promise<DevicePermissions>;
  setPermissions: (permissions: DevicePermissions) => Promise<boolean>;
  /** Devices whose setup step (what they may do here) has not been answered yet. */
  getPermissionSetupPending: () => Promise<string[]>;
  completePermissionSetup: (deviceId: string) => Promise<void>;
  /** A device whose setup step is due has connected. */
  onPermissionSetupNeeded: (cb: (deviceId: string) => void) => Unsubscribe;
  getTrustedDevices: () => Promise<TrustedDevice[]>;
  getConnectedDevices: () => Promise<ConnectedDevice[]>;
  resyncDevices: () => Promise<unknown>;
  openAppSettings: () => Promise<unknown>;
  renameTrustedDevice: (deviceId: string, newName: string) => Promise<unknown>;
  setImmersiveMode: (enabled: boolean) => Promise<unknown>;
  setSystemGestureExclusion: (enabled: boolean) => Promise<unknown>;

  // Event Listeners
  onDeviceConnected: (cb: (identity: ConnectedDevice, trusted: boolean) => void) => Unsubscribe;
  onDeviceDisconnected: (cb: (deviceId: string) => void) => Unsubscribe;
  onIncomingPairRequest: (cb: (deviceId: string, deviceName: string, deviceType: string | undefined, verificationKey: string | null, viaQr?: boolean) => void) => Unsubscribe;
  onPairingBlocked: (cb: (deviceName: string) => void) => Unsubscribe;
  /** A pairing QR token was used up; this is its replacement, for the QR on screen. */
  onPairingTokenRenewed: (cb: (token: string) => void) => Unsubscribe;
  /** The phone's status and navigation bars (and display cutout), in CSS pixels; all 0 on a PC. */
  getSystemInsets: () => Promise<SystemInsets>;
  /** They changed: rotation, or switching between gesture and button navigation. */
  onSystemInsets: (cb: (insets: SystemInsets) => void) => Unsubscribe;
  onPairingSuccessful: (cb: (deviceId: string) => void) => Unsubscribe;
  /** code says why (LinkErrorCode); reason is English text for the log. */
  onPairingFailed: (cb: (deviceId: string, reason: string, code: LinkErrorCode) => void) => Unsubscribe;
  onUnpaired: (cb: (deviceId: string) => void) => Unsubscribe;
  onTrustMismatch: (cb: (deviceId: string) => void) => Unsubscribe;
  onTrustListUpdated: (cb: () => void) => Unsubscribe;
  onClipboardReceived: (cb: (deviceId: string) => void) => Unsubscribe;
  onBatteryReceived: (cb: (deviceId: string, isCharging: boolean, currentCharge: number) => void) => Unsubscribe;
  onFindMyDeviceTriggered: (cb: (deviceId: string) => void) => Unsubscribe;
  onFindMyDeviceStopped: (cb: (deviceId: string) => void) => Unsubscribe;
  onInputKicked: (cb: (deviceId: string) => void) => Unsubscribe;
  onLockStateReceived: (cb: (deviceId: string, isLocked: boolean) => void) => Unsubscribe;
  onLockResultReceived: (cb: (deviceId: string, success: boolean) => void) => Unsubscribe;
  onNotificationReceived: (cb: (deviceId: string, notif: NotificationBody) => void) => Unsubscribe;
  onNotificationCancelled: (cb: (deviceId: string, id: string) => void) => Unsubscribe;
  onSystemVolumeReceived: (cb: (deviceId: string, body: SystemVolumeBody) => void) => Unsubscribe;
  onFlashlightStateReceived: (cb: (deviceId: string, enabled: boolean) => void) => Unsubscribe;
  onDndStateReceived: (cb: (deviceId: string, enabled: boolean, granted: boolean) => void) => Unsubscribe;
  onMprisStateReceived: (cb: (deviceId: string, body: MprisBody) => void) => Unsubscribe;
  onPeerCapabilitiesReceived: (cb: (deviceId: string, capabilities: string[]) => void) => Unsubscribe;
  onSpeedTestProgress: (cb: (deviceId: string, message: string) => void) => Unsubscribe;
  onPresenterPositionReceived: (cb: (deviceId: string, dx: number, dy: number, stop: boolean) => void) => Unsubscribe;
  onLocalIdentityUpdated: (cb: (identity: LocalIdentity) => void) => Unsubscribe;
  onCommandListReceived: (cb: (deviceId: string, commands: CommandList) => void) => Unsubscribe;
  onDeviceRenamed: (cb: (deviceId: string, newName: string) => void) => Unsubscribe;
  onOwnDeviceRenamed: (cb: (newName: string) => void) => Unsubscribe;
  onRemoteControlSignal: (cb: (deviceId: string, signalBody: RemoteControlSignal) => void) => Unsubscribe;
}
