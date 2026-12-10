// The shapes LinkApi hands the UI, read from untrusted JSON. Field names follow the Rust serializers
// (src-tauri/src/commands/ and the emit sites in src-tauri/src/core) and the JSON the Android plugin builds;
// where the two platforms differ, the platform module picks the fields apart and these readers check the rest.
import { isPermissionKey, type NativeScan, type PermissionKey } from '../types/link';
import { asErrorCode } from '../utils/errors';
import type { CommandEntry, VolumeSink } from '../types/peer';
import type {
  AudioDevice, AudioListener, AudioSinkStatus, BlockEntry, ConnectedDevice, DeviceApp,
  DeviceMountConfig, DevicePermissions, DiscoveredDevice, FsEntryInfo, FsRootInfo, FsTransferProgress, H264Status,
  InputGuestMode, InputGuestStatus, JoystickDriverStatus, JoystickStatus, LocalIdentity, LocalOutput, LocalOutputs, LocationReport, MprisBody,
  NotificationBody, OpenExternalResult, PairingProof, PortalFile, PortalPeerFile, PortalStatus, RecentPhoto,
  RemoteControlSignal, RemoteMicStatus, ShareOffer, ShareStatus, SpeedTestResult, StartResult, SystemInsets, TailscaleStatus,
  TrustedDevice, VcamNativeStatus, VcamStatus, WalkieTalkieBody,
} from '../types/link';
import { InvalidPayload, bool, isObj, json, list, num, obj, oneOf, optBool, optNum, optStr, str, strings } from './validate';

const optStrings = (o: Record<string, unknown>, key: string): string[] | undefined =>
  o[key] == null ? undefined : strings(o[key], key);

// ---- Devices and identity ----

export function parseLocalIdentity(v: unknown): LocalIdentity {
  const o = obj(v);
  return {
    deviceId: str(o, 'deviceId'),
    deviceName: str(o, 'deviceName'),
    deviceType: optStr(o, 'deviceType'),
    ipAddress: optStr(o, 'ipAddress'),
    ipAddresses: optStrings(o, 'ipAddresses'),
    incomingCapabilities: optStrings(o, 'incomingCapabilities'),
    outgoingCapabilities: optStrings(o, 'outgoingCapabilities'),
    fingerprint: optStr(o, 'fingerprint'),
    visibility: optBool(o, 'visibility'),
  };
}

export function parseDiscoveredDevice(v: unknown): DiscoveredDevice {
  const o = obj(v);
  return {
    deviceId: str(o, 'deviceId'),
    deviceName: str(o, 'deviceName'),
    deviceType: optStr(o, 'deviceType'),
    ipAddress: optStr(o, 'ipAddress'),
    ip: optStr(o, 'ip'),
    lastSeen: optNum(o, 'lastSeen'),
    intervalMs: optNum(o, 'intervalMs'),
    trusted: optBool(o, 'trusted'),
  };
}

export function parseConnectedDevice(v: unknown): ConnectedDevice {
  const o = obj(v);
  return {
    deviceId: str(o, 'deviceId'),
    deviceName: str(o, 'deviceName'),
    deviceType: optStr(o, 'deviceType'),
    ipAddress: optStr(o, 'ipAddress'),
    link: oneOf(o, 'link', ['lan', 'remote'] as const),
    incomingCapabilities: optStrings(o, 'incomingCapabilities'),
    outgoingCapabilities: optStrings(o, 'outgoingCapabilities'),
    allowedCapabilities: optStrings(o, 'allowedCapabilities'),
    driveLetter: optStr(o, 'driveLetter'),
    trusted: optBool(o, 'trusted') ?? false,
  };
}

export function parseTrustedDevice(v: unknown): TrustedDevice {
  const o = obj(v);
  return {
    deviceId: str(o, 'deviceId'),
    deviceName: str(o, 'deviceName'),
    lastKnownIp: optStr(o, 'lastKnownIp'),
    deviceType: optStr(o, 'deviceType'),
    pairedAt: optNum(o, 'pairedAt'),
  };
}

export function parseBlockEntry(v: unknown): BlockEntry {
  const o = obj(v);
  const type = oneOf(o, 'type', ['device', 'ip'] as const);
  if (!type) throw new InvalidPayload('type: expected device|ip');
  return {
    id: str(o, 'id'),
    label: str(o, 'label'),
    type,
    blockedAt: optNum(o, 'blockedAt'),
    deviceType: optStr(o, 'deviceType'),
    ip: optStr(o, 'ip'),
  };
}

export function parsePairingProof(v: unknown): PairingProof {
  const o = obj(v);
  return { fingerprint: str(o, 'fingerprint'), token: str(o, 'token') };
}

export function parseDevicePermissions(v: unknown): DevicePermissions {
  const out: DevicePermissions = {};
  if (v == null) return out;
  for (const [deviceId, perms] of Object.entries(obj(v))) {
    if (!isObj(perms)) continue;
    const entry: Partial<Record<PermissionKey, boolean>> = {};
    for (const [key, value] of Object.entries(perms)) {
      // Unknown keys (from a newer version) are dropped rather than shown as switches nobody can explain.
      if (isPermissionKey(key) && typeof value === 'boolean') entry[key] = value;
    }
    out[deviceId] = entry;
  }
  return out;
}

// ---- Small status replies ----

export const parseEnabled = (v: unknown) => ({ enabled: bool(obj(v), 'enabled') });

/** The system QR scanner's answer: the code's text, or that it was cancelled or is not on this device. */
export function parseNativeScan(v: unknown): NativeScan {
  const o = obj(v);
  if (optBool(o, 'unavailable')) return { kind: 'unavailable' };
  if (optBool(o, 'cancelled')) return { kind: 'cancelled' };
  return { kind: 'scanned', text: str(o, 'text') };
}
export const parseInternetConnect = (v: unknown) => {
  const o = obj(v);
  return { enabled: bool(o, 'enabled'), server: str(o, 'server'), defaultServer: str(o, 'defaultServer') };
};
export const parseGranted = (v: unknown) => ({ granted: bool(obj(v), 'granted') });

/** The system bars' size; a value that is not a sane number of pixels counts as 0. */
export function parseSystemInsets(v: unknown): SystemInsets {
  const o = obj(v);
  const px = (k: string) => {
    const n = o[k];
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 400 ? Math.round(n) : 0;
  };
  return { top: px('top'), right: px('right'), bottom: px('bottom'), left: px('left') };
}
export const parseBatteryOptimization = (v: unknown) => ({ isIgnoring: bool(obj(v), 'isIgnoring') });

export function parseLocationAccess(v: unknown) {
  const o = obj(v);
  return { granted: bool(o, 'granted'), precise: optBool(o, 'precise') ?? false, background: optBool(o, 'background') ?? false };
}

export function parseRuntimePermissions(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v == null) return out;
  for (const [key, value] of Object.entries(obj(v))) if (typeof value === 'string') out[key] = value;
  return out;
}

export function parseSpeedTest(v: unknown): SpeedTestResult {
  const o = obj(v);
  return { latencyMs: num(o, 'latencyMs'), uploadSpeedMbps: num(o, 'uploadSpeedMbps'), downloadSpeedMbps: num(o, 'downloadSpeedMbps') };
}

export function parseTailscaleStatus(v: unknown): TailscaleStatus {
  const o = obj(v);
  return { running: bool(o, 'running'), ip: optStr(o, 'ip') ?? null };
}

export function parseCommandList(v: unknown): Record<string, CommandEntry> {
  const out: Record<string, CommandEntry> = {};
  if (v == null) return out;
  for (const [key, entry] of Object.entries(obj(v))) {
    if (!isObj(entry) || typeof entry.name !== 'string' || typeof entry.command !== 'string') continue;
    out[key] = { name: entry.name, command: entry.command };
  }
  return out;
}

export function parseStartResult(v: unknown): StartResult {
  const o = obj(v);
  return { started: bool(o, 'started'), port: optNum(o, 'port'), error: optStr(o, 'error') };
}

// ---- Joystick and input guests ----

const DRIVER_STATUSES = ['unknown', 'ready', 'missing', 'error'] as const;
const INPUT_GUEST_MODES = ['presenter', 'touchpad', 'remotecontrol', 'extendscreen'] as const;

export function parseDriverStatus(v: unknown): { status: JoystickDriverStatus; error: string | null } {
  const o = obj(v);
  const status = oneOf(o, 'status', DRIVER_STATUSES);
  if (!status) throw new InvalidPayload('status: expected a driver status');
  return { status, error: optStr(o, 'error') ?? null };
}

export function parseJoystickStatus(v: unknown): JoystickStatus {
  const o = obj(v);
  return {
    driverStatus: oneOf(o, 'driverStatus', DRIVER_STATUSES),
    driverError: optStr(o, 'driverError') ?? null,
    connectedControllers: list(o.connectedControllers, (c) => {
      const e = obj(c);
      return { ip: str(e, 'ip'), name: str(e, 'name'), padIndex: num(e, 'padIndex') };
    }, 'connectedControllers'),
  };
}

export function parseInputGuestStatus(v: unknown): InputGuestStatus {
  if (v == null) return {};
  const o = obj(v);
  const session = (s: unknown) => {
    const e = obj(s);
    return { ip: optStr(e, 'ip'), deviceId: optStr(e, 'deviceId'), name: str(e, 'name'), mode: str(e, 'mode') };
  };
  return { admittedGuests: list(o.admittedGuests, session, 'admittedGuests'), pairedSessions: list(o.pairedSessions, session, 'pairedSessions') };
}

/** A guest's mode as the host reported it; missing means the touchpad, an unknown one is refused. */
function parseInputGuestMode(o: Record<string, unknown>): InputGuestMode {
  return oneOf(o, 'mode', INPUT_GUEST_MODES) ?? 'touchpad';
}

interface PinPending {
  connId: string;
  pin: string;
  remoteAddress: string;
  name?: string;
  mode?: InputGuestMode;
}

/**
 * A guest waiting to be let in. The core sends a tuple `[connId, pin, address, name|null, mode?]`
 * (src-tauri/src/core/guest.rs); the Android plugin sends an object. `pin` is empty for a guest admitted by QR.
 */
export function parsePinPending(v: unknown): PinPending {
  if (Array.isArray(v)) {
    const [connId, pin, remoteAddress, name, mode] = v as unknown[];
    return parsePinPending({ connId, pin, remoteAddress, name, mode });
  }
  const o = obj(v);
  return {
    connId: str(o, 'connId'),
    pin: str(o, 'pin'),
    remoteAddress: str(o, 'remoteAddress'),
    name: optStr(o, 'name') ?? optStr(o, 'deviceName'),
    mode: oneOf(o, 'mode', INPUT_GUEST_MODES),
  };
}

// ---- Audio ----

export function parseAudioListener(v: unknown): AudioListener {
  const o = obj(v);
  return { id: str(o, 'id'), label: str(o, 'label') };
}

export function parseAudioDevice(v: unknown): AudioDevice {
  const o = obj(v);
  return { id: str(o, 'id'), name: str(o, 'name'), isDefault: optBool(o, 'isDefault') ?? false };
}

function parseLocalOutput(v: unknown): LocalOutput {
  const o = obj(v);
  return { id: str(o, 'id'), name: str(o, 'name'), on: bool(o, 'on'), delayMs: num(o, 'delayMs'), volume: num(o, 'volume') };
}

export function parseLocalOutputs(v: unknown): LocalOutputs {
  const o = obj(v);
  return { source: optStr(o, 'source'), outputs: list(o.outputs, parseLocalOutput, 'outputs') };
}

export function parseAudioSinkStatus(v: unknown): AudioSinkStatus {
  if (v == null) return {};
  const o = obj(v);
  return {
    hosting: optBool(o, 'hosting'),
    listening: optBool(o, 'listening'),
    listeners: list(o.listeners, parseAudioListener, 'listeners'),
    hostLabel: optStr(o, 'hostLabel'),
  };
}

export function parseRemoteMicStatus(v: unknown): RemoteMicStatus {
  if (v == null) return {};
  const o = obj(v);
  return { hosting: optBool(o, 'hosting'), streaming: optBool(o, 'streaming'), listeners: list(o.listeners, parseAudioListener, 'listeners') };
}

// ---- File portal, sharing, file explorer ----

export function parsePortalFile(v: unknown): PortalFile {
  const o = obj(v);
  return { localPath: str(o, 'localPath'), relPath: str(o, 'relPath') };
}

export function parsePortalPeerFile(v: unknown): PortalPeerFile {
  const o = obj(v);
  return { id: str(o, 'id'), name: str(o, 'name'), size: num(o, 'size') };
}

export function parsePortalStatus(v: unknown): PortalStatus {
  // The core answers null while no portal session exists.
  if (v == null) return {};
  const o = obj(v);
  return {
    receiving: optBool(o, 'receiving'),
    webMode: optBool(o, 'webMode'),
    port: optNum(o, 'port'),
    stagedFiles: list(o.stagedFiles, (f) => {
      const e = obj(f);
      return { name: str(e, 'name'), localPath: str(e, 'localPath') };
    }, 'stagedFiles'),
    connected: optBool(o, 'connected'),
    transferring: optBool(o, 'transferring'),
    isHost: optBool(o, 'isHost'),
    connId: optStr(o, 'connId'),
    peerName: optStr(o, 'peerName'),
    sending: optBool(o, 'sending'),
  };
}

export function parseShareOffer(v: unknown): ShareOffer {
  const o = obj(v);
  return {
    transferId: str(o, 'transferId'),
    deviceId: str(o, 'deviceId'),
    deviceName: str(o, 'deviceName'),
    count: num(o, 'count'),
    totalSize: num(o, 'totalSize'),
    names: strings(o.names, 'names'),
  };
}

export function parseShareStatus(v: unknown): ShareStatus {
  const o = obj(v);
  return { transferId: str(o, 'transferId'), deviceId: str(o, 'deviceId'), state: str(o, 'state'), message: optStr(o, 'message') ?? '' };
}

export function parseFsEntry(v: unknown): FsEntryInfo {
  const o = obj(v);
  return { name: str(o, 'name'), size: optNum(o, 'size') ?? 0, isDirectory: optBool(o, 'isDirectory') ?? false, mtime: optNum(o, 'mtime') };
}

export function parseFsRoot(v: unknown): FsRootInfo {
  const o = obj(v);
  // FsRootInfo keeps the extra fields (free and total space) the explorer shows when present.
  return { ...o, name: str(o, 'name'), path: str(o, 'path') };
}

export function parseFsTransferProgress(v: unknown): FsTransferProgress {
  const o = obj(v);
  const direction = oneOf(o, 'direction', ['download', 'upload'] as const);
  if (!direction) throw new InvalidPayload('direction: expected download|upload');
  return {
    transferId: str(o, 'transferId'),
    direction,
    deviceId: str(o, 'deviceId'),
    path: str(o, 'path'),
    transferred: num(o, 'transferred'),
    total: num(o, 'total'),
  };
}

export function parseRecentPhoto(v: unknown): RecentPhoto {
  const o = obj(v);
  return { path: str(o, 'path'), name: str(o, 'name'), size: num(o, 'size'), modified: num(o, 'modified') };
}

export function parseDeviceMountConfig(v: unknown): DeviceMountConfig {
  const o = obj(v);
  return {
    preferredDriveLetter: optStr(o, 'preferredDriveLetter'),
    occupiedLetters: optStrings(o, 'occupiedLetters'),
    letters: optStrings(o, 'letters'),
  };
}

export function parseOpenExternal(v: unknown): OpenExternalResult {
  const o = obj(v);
  const method = oneOf(o, 'method', ['player', 'playlist', 'browser'] as const);
  if (!method) throw new InvalidPayload('method: expected player|playlist|browser');
  return { method, player: optStr(o, 'player') };
}

/** camera_preview_frame answers raw bytes; depending on the IPC path they arrive as a buffer, a view or numbers. */
export function parseBytes(v: unknown): ArrayBuffer {
  if (v instanceof ArrayBuffer) return v;
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice().buffer;
  if (Array.isArray(v) && v.every((b) => typeof b === 'number')) return new Uint8Array(v as number[]).buffer;
  throw new InvalidPayload('reply: expected bytes');
}

// ---- Video ----

export function parseVcamStatus(v: unknown): VcamStatus {
  const o = obj(v);
  return {
    supported: bool(o, 'supported'),
    available: bool(o, 'available'),
    registered: bool(o, 'registered'),
    active: bool(o, 'active'),
    connected: bool(o, 'connected'),
    width: optNum(o, 'width'),
    height: optNum(o, 'height'),
    cameraName: optStr(o, 'cameraName'),
  };
}

export function parseVcamNativeStatus(v: unknown): VcamNativeStatus {
  const o = obj(v);
  return { available: bool(o, 'available'), offered: bool(o, 'offered'), live: bool(o, 'live'), error: optStr(o, 'error') ?? null };
}

export function parseH264Status(v: unknown): H264Status {
  const o = obj(v);
  return { supported: bool(o, 'supported'), installed: bool(o, 'installed'), version: optStr(o, 'version'), source: optStr(o, 'source') };
}

// ---- Packet bodies from another device ----

export function parseBattery(o: Record<string, unknown>) {
  return { isCharging: optBool(o, 'isCharging') ?? false, currentCharge: num(o, 'currentCharge') };
}

export function parseNotification(v: unknown): NotificationBody {
  const o = obj(v);
  const cancel = o.isCancel === true || o.isCancel === 'true';
  return {
    id: str(o, 'id'),
    // A cancel names only the id.
    appName: cancel ? optStr(o, 'appName') ?? '' : str(o, 'appName'),
    title: optStr(o, 'title'),
    text: optStr(o, 'text'),
    ticker: optStr(o, 'ticker'),
    requestReplyId: optStr(o, 'requestReplyId'),
    isCancel: cancel,
  };
}

export function parseVolumeSinks(v: unknown, field: string): VolumeSink[] {
  return list(v, (s) => {
    const o = obj(s);
    return {
      name: str(o, 'name'),
      description: optStr(o, 'description') ?? str(o, 'name'),
      volume: num(o, 'volume'),
      muted: optBool(o, 'muted') ?? false,
      maxVolume: optNum(o, 'maxVolume'),
    };
  }, field);
}

export function parseMpris(v: unknown): MprisBody {
  const o = obj(v);
  return { title: optStr(o, 'title'), artist: optStr(o, 'artist'), player: optStr(o, 'player'), isPlaying: optBool(o, 'isPlaying') };
}

/** Every field of a location report is checked again where it is used (utils/deviceLocation.ts). */
export function parseLocation(v: unknown): LocationReport {
  const o = obj(v);
  const { status, latitude, longitude, accuracy, altitude, speed, provider, time, fresh } = o;
  return { status, latitude, longitude, accuracy, altitude, speed, provider, time, fresh };
}

export function parseDeviceApps(v: unknown): DeviceApp[] {
  return list(v, (a) => {
    const o = obj(a);
    return { package: str(o, 'package'), label: str(o, 'label'), icon: optStr(o, 'icon') };
  }, 'apps');
}

/** The full packet body is kept (the tab reads more than the typed fields); the typed ones are checked. */
export function parseWalkieTalkieBody(v: unknown): WalkieTalkieBody {
  if (v == null) return {};
  const o = obj(json(v, 'body'), 'body');
  if (o.sessionId != null) str(o, 'sessionId');
  optStr(o, 'deviceId');
  optStr(o, 'name');
  optStr(o, 'reason');
  if (o.sdp != null) obj(o.sdp, 'sdp');
  if (o.candidate != null) obj(o.candidate, 'candidate');
  const members = o.members == null ? undefined : list(o.members, (m) => {
    const e = obj(m);
    return { deviceId: str(e, 'deviceId'), name: optStr(e, 'name') ?? '' };
  }, 'members');
  return members ? { ...o, members } : o;
}

export function parseRemoteControlSignal(v: unknown): RemoteControlSignal {
  const o = obj(v, 'signal');
  optStr(o, 'sdp');
  if (o.candidate != null) obj(o.candidate, 'candidate');
  return { ...o, type: str(o, 'type') };
}

export function parsePeerPacket(v: unknown): { deviceId: string; type: string; body: Record<string, unknown> } {
  const o = obj(v);
  return { deviceId: str(o, 'deviceId'), type: str(o, 'type'), body: o.body == null ? {} : obj(o.body, 'body') };
}

// ---- Single-field events ----

/** A required string field, e.g. `{ deviceId }`. */
export const strField = (key: string) => (v: unknown): string => str(obj(v), key);
/** A required number field, e.g. `{ latencyMs }`. */
export const numField = (key: string) => (v: unknown): number => num(obj(v), key);
/** An optional string field of a payload that may itself be null. */
export const optStrField = (key: string) => (v: unknown): string | undefined => (v == null ? undefined : optStr(obj(v), key));
/** Events that carry nothing the UI reads. */
export const ignore = (_v: unknown): true => true;

// ---- Object events both platforms send with the same fields ----

export function parseIncomingPairRequest(v: unknown) {
  const o = obj(v);
  return {
    deviceId: str(o, 'deviceId'),
    deviceName: str(o, 'deviceName'),
    deviceType: optStr(o, 'deviceType'),
    verificationKey: optStr(o, 'verificationKey') ?? null,
    viaQr: optBool(o, 'viaQr') ?? false,
  };
}

export function parsePairingFailed(v: unknown) {
  const o = obj(v);
  return { deviceId: str(o, 'deviceId'), reason: optStr(o, 'reason') ?? '', code: asErrorCode(o.code) };
}

export function parseSpeedTestProgress(v: unknown) {
  const o = obj(v);
  return { deviceId: str(o, 'deviceId'), message: str(o, 'message') };
}

export function parseDeviceRenamed(v: unknown) {
  const o = obj(v);
  return { deviceId: str(o, 'deviceId'), newName: str(o, 'newName') };
}

export function parseInputGuestAdmitted(v: unknown) {
  const o = obj(v);
  return { mode: parseInputGuestMode(o), host: optStr(o, 'host'), hostDeviceType: optStr(o, 'hostDeviceType') };
}

/** `{ connId, label }` of an audio listener that joined. */
export function parseListenerJoined(v: unknown) {
  const o = obj(v);
  return { id: str(o, 'connId'), label: optStr(o, 'label') ?? '' };
}

export function parseWalkieTalkieHostSignal(v: unknown) {
  const o = obj(v);
  return { type: str(o, 'type'), body: parseWalkieTalkieBody(o.body) };
}

export function parsePortalConnectionAdmitted(v: unknown) {
  const o = obj(v);
  return { connId: str(o, 'connId'), deviceName: optStr(o, 'deviceName') ?? '' };
}

export function parsePortalTransferStarted(v: unknown) {
  const o = obj(v);
  return { connId: str(o, 'connId'), name: str(o, 'name'), size: num(o, 'size') };
}

export function parsePortalTransferProgress(v: unknown) {
  const o = obj(v);
  return { connId: str(o, 'connId'), received: num(o, 'received'), size: num(o, 'size') };
}

export function parsePortalTransferComplete(v: unknown) {
  const o = obj(v);
  return { connId: str(o, 'connId'), destPath: str(o, 'destPath') };
}

export function parsePortalSendProgress(v: unknown) {
  const o = obj(v);
  return { sent: num(o, 'sent'), total: num(o, 'total') };
}

export function parsePortalPeerFiles(v: unknown): PortalPeerFile[] {
  return list(obj(v).files, parsePortalPeerFile, 'files');
}

export const parseMuted = (v: unknown): boolean => bool(obj(v), 'muted');

/** audio-sink-stopped: `{}`, nothing to read beyond that it is an object (or nothing). */
export const parseAudioSinkStopped = (v: unknown): true => {
  if (v != null) obj(v);
  return true;
};

/** portal-stopped / portalStopped: the receiver stopped by itself; only 'idle' is sent today. */
export const parsePortalStopped = (v: unknown): string => (v == null ? undefined : optStr(obj(v), 'reason')) ?? 'idle';
