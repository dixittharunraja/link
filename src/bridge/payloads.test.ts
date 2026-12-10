import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as P from './payloads';
import { InvalidPayload } from './validate';

type Parser = (v: unknown) => unknown;

interface Row {
  /** A payload as the native side sends it. */
  valid: unknown;
  /** Fields the parsed value must have (toMatchObject). */
  expected?: unknown;
  /** Payloads that must be refused. */
  invalid: unknown[];
  /** Parsers that keep unknown fields on purpose (the type has an index signature). */
  keepsExtra?: boolean;
}

const identity = { deviceId: 'd1', deviceName: 'PC' };

// One row per payload type: a valid sample (from the Rust serializers or the Java plugin), and broken ones.
const ROWS: Record<string, [Parser, Row]> = {
  localIdentity: [P.parseLocalIdentity, {
    valid: { ...identity, deviceType: 'desktop', ipAddress: null, ipAddresses: ['10.0.0.2'], visibility: true, fingerprint: 'ab' },
    expected: { ...identity, ipAddress: undefined, ipAddresses: ['10.0.0.2'] },
    invalid: [null, 'x', { deviceId: 1, deviceName: 'PC' }, { deviceId: 'd1' }, { ...identity, ipAddresses: 'x' }],
  }],
  discoveredDevice: [P.parseDiscoveredDevice, {
    valid: { ...identity, ip: '10.0.0.2', lastSeen: 5, intervalMs: 1000, trusted: true },
    expected: { ...identity, lastSeen: 5, trusted: true },
    invalid: [[], { deviceId: 'd1', deviceName: 3 }, { ...identity, lastSeen: 'soon' }],
  }],
  connectedDevice: [P.parseConnectedDevice, {
    valid: { ...identity, link: 'remote', trusted: true, incomingCapabilities: ['a'], driveLetter: 'L' },
    expected: { ...identity, link: 'remote', trusted: true, driveLetter: 'L' },
    invalid: [{ ...identity, link: 'wifi' }, { ...identity, trusted: 'maybe' }, { deviceName: 'x' }],
  }],
  trustedDevice: [P.parseTrustedDevice, {
    valid: { ...identity, certPem: 'pem', pairedAt: 3, lastKnownIp: null, tailscaleIp: '100.1.1.1' },
    expected: { ...identity, pairedAt: 3 },
    invalid: [{ ...identity, pairedAt: '3' }, {}],
  }],
  blockEntry: [P.parseBlockEntry, {
    valid: { id: 'x', label: 'L', type: 'ip', blockedAt: 1 },
    expected: { id: 'x', type: 'ip' },
    invalid: [{ id: 'x', label: 'L' }, { id: 'x', label: 'L', type: 'mac' }],
  }],
  pairingProof: [P.parsePairingProof, { valid: { fingerprint: 'f', token: 't' }, expected: { token: 't' }, invalid: [{ token: 't' }] }],
  nativeScan: [P.parseNativeScan, { valid: { text: 'linkpair:x' }, expected: { kind: 'scanned', text: 'linkpair:x' }, invalid: [{}, null] }],
  enabled: [P.parseEnabled, { valid: { enabled: 1 }, expected: { enabled: true }, invalid: [{}, { enabled: 'yes' }] }],
  granted: [P.parseGranted, { valid: { granted: false }, expected: { granted: false }, invalid: [{ granted: null }] }],
  batteryOptimization: [P.parseBatteryOptimization, { valid: { isIgnoring: 'true' }, expected: { isIgnoring: true }, invalid: [{ isIgnoring: 2 }] }],
  locationAccess: [P.parseLocationAccess, { valid: { granted: true }, expected: { granted: true, precise: false }, invalid: [{ precise: true }] }],
  speedTest: [P.parseSpeedTest, {
    valid: { latencyMs: 3, uploadSpeedMbps: 1.5, downloadSpeedMbps: 2 },
    expected: { latencyMs: 3 },
    invalid: [{ latencyMs: 3, uploadSpeedMbps: 1 }, { latencyMs: Number.NaN, uploadSpeedMbps: 1, downloadSpeedMbps: 1 }],
  }],
  tailscaleStatus: [P.parseTailscaleStatus, { valid: { running: true, ip: null }, expected: { running: true, ip: null }, invalid: [{ ip: '1' }, { running: true, ip: 4 }] }],
  startResult: [P.parseStartResult, {
    valid: { started: true, port: 7000, saveDir: 'C:\\Downloads' },
    expected: { started: true, port: 7000 },
    invalid: [{ port: 7000 }, { started: true, port: '7000' }],
  }],
  driverStatus: [P.parseDriverStatus, {
    valid: { status: 'missing', error: 'driver_not_found' },
    expected: { status: 'missing', error: 'driver_not_found' },
    invalid: [{ status: 'broken' }, { error: null }],
  }],
  joystickStatus: [P.parseJoystickStatus, {
    valid: { driverStatus: 'ready', driverError: null, connectedControllers: [{ ip: '1', name: 'Pad', padIndex: 0 }, { ip: 2 }] },
    // The bad controller is dropped, the good one kept.
    expected: { driverStatus: 'ready', driverError: null, connectedControllers: [{ ip: '1', name: 'Pad', padIndex: 0 }] },
    invalid: [{ driverStatus: 'gone' }, { connectedControllers: {} }],
  }],
  inputGuestStatus: [P.parseInputGuestStatus, {
    valid: { hosting: true, admittedGuests: [{ ip: '1', name: 'G', mode: 'presenter' }], pairedSessions: [{ deviceId: 'd', name: 'P', mode: 'remotecontrol' }] },
    expected: { admittedGuests: [{ ip: '1', name: 'G', mode: 'presenter' }] },
    invalid: ['x', { admittedGuests: 'x' }],
  }],
  pinPendingObject: [P.parsePinPending, {
    valid: { connId: 'c', pin: '', remoteAddress: '1.2.3.4', deviceName: 'G', mode: 'presenter' },
    expected: { connId: 'c', pin: '', name: 'G', mode: 'presenter' },
    invalid: [{ connId: 'c', remoteAddress: '1' }, { connId: 'c', pin: '1', remoteAddress: '1', mode: 'flying' }],
  }],
  audioListener: [P.parseAudioListener, { valid: { id: 'a', label: 'L' }, expected: { id: 'a' }, invalid: [{ id: 'a' }] }],
  audioDevice: [P.parseAudioDevice, { valid: { id: 'a', name: 'Speakers', isDefault: true }, expected: { isDefault: true }, invalid: [{ id: 'a' }] }],
  audioSinkStatus: [P.parseAudioSinkStatus, {
    valid: { hosting: true, listening: false, hostLabel: 'PC', listeners: [{ id: 'a', label: 'L' }] },
    expected: { hosting: true, listeners: [{ id: 'a', label: 'L' }] },
    invalid: [{ hosting: 'yes' }, { listeners: 'x' }],
  }],
  remoteMicStatus: [P.parseRemoteMicStatus, { valid: { hosting: false, streaming: true, listeners: [] }, expected: { streaming: true }, invalid: [{ streaming: 'x' }] }],
  portalFile: [P.parsePortalFile, { valid: { localPath: '/a', relPath: 'a' }, expected: { relPath: 'a' }, invalid: [{ localPath: '/a' }] }],
  portalPeerFile: [P.parsePortalPeerFile, { valid: { id: '1', name: 'a', size: 3 }, expected: { size: 3 }, invalid: [{ id: '1', name: 'a', size: '3' }] }],
  portalStatus: [P.parsePortalStatus, {
    valid: { receiving: true, peerName: null, connId: null, stagedFiles: [{ name: 'a', localPath: '/a' }] },
    expected: { receiving: true, peerName: undefined, stagedFiles: [{ name: 'a', localPath: '/a' }] },
    invalid: [{ receiving: 'no' }, { port: '80' }],
  }],
  shareOffer: [P.parseShareOffer, {
    valid: { transferId: 't', deviceId: 'd', deviceName: 'P', count: 2, totalSize: 10, names: ['a', 'b'] },
    expected: { count: 2, names: ['a', 'b'] },
    invalid: [{ transferId: 't', deviceId: 'd', deviceName: 'P', count: 2, totalSize: 10, names: 'a' }, { transferId: 't', deviceId: 'd', deviceName: 'P', count: '2', totalSize: 1, names: [] }],
  }],
  shareStatus: [P.parseShareStatus, {
    valid: { transferId: 't', deviceId: 'd', state: 'received', message: 'ok', savedTo: 'C:\\x', bytes: 3 },
    expected: { state: 'received', message: 'ok' },
    invalid: [{ transferId: 't', deviceId: 'd' }],
  }],
  fsEntry: [P.parseFsEntry, { valid: { name: 'a', size: 3, isDirectory: false, mtime: 9 }, expected: { name: 'a', mtime: 9 }, invalid: [{ size: 3 }, { name: 'a', size: 'big' }] }],
  fsTransferProgress: [P.parseFsTransferProgress, {
    valid: { transferId: 't', direction: 'upload', deviceId: 'd', path: '/a', transferred: 1, total: 2 },
    expected: { direction: 'upload' },
    invalid: [{ transferId: 't', direction: 'sideways', deviceId: 'd', path: '/a', transferred: 1, total: 2 }, { transferId: 't', deviceId: 'd' }],
  }],
  recentPhoto: [P.parseRecentPhoto, { valid: { path: '/a.jpg', name: 'a.jpg', size: 3, modified: 4 }, expected: { modified: 4 }, invalid: [{ path: '/a.jpg' }] }],
  deviceMountConfig: [P.parseDeviceMountConfig, {
    valid: { preferredDriveLetter: '', occupiedLetters: ['C'], letters: ['L'] },
    expected: { letters: ['L'] },
    invalid: [{ letters: 'L' }, null],
  }],
  openExternal: [P.parseOpenExternal, { valid: { method: 'browser' }, expected: { method: 'browser' }, invalid: [{ method: 'shell' }, {}] }],
  vcamStatus: [P.parseVcamStatus, {
    valid: { supported: true, available: true, registered: false, active: false, connected: false, width: 1280, height: 720, cameraName: 'Link' },
    expected: { width: 1280 },
    invalid: [{ supported: true }],
  }],
  vcamNativeStatus: [P.parseVcamNativeStatus, {
    valid: { available: true, offered: false, live: false, error: null },
    expected: { error: null },
    invalid: [{ available: true, offered: false, live: 'no', error: null }],
  }],
  h264Status: [P.parseH264Status, { valid: { supported: true, installed: false, version: null }, expected: { installed: false }, invalid: [{ supported: true }] }],
  notification: [P.parseNotification, {
    valid: { id: 'n1', appName: 'Mail', title: 'Hi', text: 'Body', requestReplyId: 'r' },
    expected: { id: 'n1', appName: 'Mail', isCancel: false },
    invalid: [{ id: 'n1' }, { appName: 'Mail' }, { id: 'n1', appName: 'Mail', title: 5 }],
  }],
  notificationCancel: [P.parseNotification, { valid: { id: 'n1', isCancel: 'true' }, expected: { id: 'n1', appName: '', isCancel: true }, invalid: [{ isCancel: true }] }],
  mpris: [P.parseMpris, {
    valid: { title: 'Song', artist: 'A', player: 'p', isPlaying: true, playerList: ['p'], pos: 3 },
    expected: { title: 'Song', isPlaying: true },
    invalid: [undefined, { title: 5 }, { isPlaying: 'very' }],
  }],
  location: [P.parseLocation, { valid: { status: 'ok', latitude: 1, longitude: 2 }, expected: { latitude: 1 }, invalid: ['here', null] }],
  walkieTalkieBody: [P.parseWalkieTalkieBody, {
    valid: { sessionId: 's', sdp: { type: 'offer', sdp: 'v=0' }, members: [{ deviceId: 'd', name: 'P' }, { name: 'no id' }] },
    expected: { sessionId: 's', members: [{ deviceId: 'd', name: 'P' }] },
    invalid: [{ sdp: 'v=0' }, { sessionId: 5 }, { candidate: 'c' }, 'not json'],
    keepsExtra: true,
  }],
  remoteControlSignal: [P.parseRemoteControlSignal, {
    valid: { type: 'offer', sdp: 'v=0', source: 'screen' },
    expected: { type: 'offer', source: 'screen' },
    invalid: [{ sdp: 'v=0' }, { type: 'ice', candidate: 'c' }, null],
    keepsExtra: true,
  }],
  fsRoot: [P.parseFsRoot, { valid: { name: 'C:', path: 'C:\\', freeSpace: 1 }, expected: { name: 'C:', freeSpace: 1 }, invalid: [{ name: 'C:' }], keepsExtra: true }],
  peerPacket: [P.parsePeerPacket, {
    valid: { deviceId: 'd', type: 'link.battery', body: { isCharging: true } },
    expected: { deviceId: 'd', body: { isCharging: true } },
    invalid: [{ deviceId: 'd' }, { deviceId: 'd', type: 'x', body: 'str' }],
  }],
  incomingPairRequest: [P.parseIncomingPairRequest, {
    valid: { ...identity, verificationKey: null, viaQr: true },
    expected: { verificationKey: null, viaQr: true },
    invalid: [{ deviceId: 'd1' }],
  }],
  pairingFailed: [P.parsePairingFailed, { valid: { deviceId: 'd', reason: 'timeout', code: 'unreachable' }, expected: { reason: 'timeout', code: 'unreachable' }, invalid: [{ reason: 'x' }] }],
  speedTestProgress: [P.parseSpeedTestProgress, { valid: { deviceId: 'd', message: 'm' }, expected: { message: 'm' }, invalid: [{ deviceId: 'd' }] }],
  deviceRenamed: [P.parseDeviceRenamed, { valid: { deviceId: 'd', newName: 'N' }, expected: { newName: 'N' }, invalid: [{ newName: 'N' }] }],
  inputGuestAdmitted: [P.parseInputGuestAdmitted, {
    valid: { ok: true, mode: null, host: '10.0.0.2', hostDeviceType: 'desktop' },
    expected: { mode: 'touchpad', host: '10.0.0.2' },
    invalid: [{ mode: 'teleport' }, { mode: 3 }],
  }],
  listenerJoined: [P.parseListenerJoined, { valid: { connId: 'c', label: 'L' }, expected: { id: 'c', label: 'L' }, invalid: [{ label: 'L' }] }],
  walkieTalkieHostSignal: [P.parseWalkieTalkieHostSignal, { valid: { type: 'offer', body: '{"sessionId":"s"}' }, expected: { body: { sessionId: 's' } }, invalid: [{ body: {} }] }],
  portalConnectionAdmitted: [P.parsePortalConnectionAdmitted, { valid: { connId: 'c', deviceName: null }, expected: { deviceName: '' }, invalid: [{ deviceName: 'x' }] }],
  portalTransferStarted: [P.parsePortalTransferStarted, { valid: { connId: 'c', name: 'a', size: 1 }, expected: { size: 1 }, invalid: [{ connId: 'c', name: 'a' }] }],
  portalTransferProgress: [P.parsePortalTransferProgress, { valid: { connId: 'c', received: 1, size: 2 }, expected: { received: 1 }, invalid: [{ connId: 'c', received: '1', size: 2 }] }],
  portalTransferComplete: [P.parsePortalTransferComplete, { valid: { connId: 'c', destPath: '/d' }, expected: { destPath: '/d' }, invalid: [{ connId: 'c' }] }],
  portalSendProgress: [P.parsePortalSendProgress, { valid: { sent: 1, total: 2 }, expected: { total: 2 }, invalid: [{ sent: 1 }] }],
  muted: [P.parseMuted, { valid: { muted: true }, expected: true, invalid: [{}, null] }],
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(Object.entries(ROWS))('%s', (_name, [parse, row]) => {
  it('reads a valid payload', () => {
    const value = parse(row.valid);
    if (row.expected !== undefined) {
      if (isRecord(row.expected)) expect(value).toMatchObject(row.expected);
      else expect(value).toEqual(row.expected);
    }
  });

  it('refuses a malformed payload', () => {
    for (const bad of row.invalid) expect(() => parse(bad), JSON.stringify(bad)).toThrow(InvalidPayload);
  });

  it('tolerates extra fields', () => {
    if (!isRecord(row.valid)) return;
    const value = parse({ ...row.valid, fieldFromTheFuture: { nested: [1] } });
    if (row.keepsExtra) expect(value).toHaveProperty('fieldFromTheFuture');
    else expect(isRecord(value) && 'fieldFromTheFuture' in value).toBe(false);
    expect(isRecord(value) ? { ...value, fieldFromTheFuture: undefined } : value).toEqual(
      isRecord(value) ? { ...(parse(row.valid) as object), fieldFromTheFuture: undefined } : parse(row.valid),
    );
  });
});

describe('payloads with their own rules', () => {
  it('reads the core tuple form of a pin-pending event, name and mode optional', () => {
    expect(P.parsePinPending(['c', '1234', '10.0.0.3', null])).toEqual({ connId: 'c', pin: '1234', remoteAddress: '10.0.0.3', name: undefined, mode: undefined });
    expect(P.parsePinPending(['c', '', '10.0.0.3', 'G', 'remotecontrol'])).toMatchObject({ name: 'G', mode: 'remotecontrol' });
    expect(() => P.parsePinPending(['c'])).toThrow(InvalidPayload);
  });

  it('keeps only well-formed permission and command entries', () => {
    // Only known keys with true/false survive; anything else (a newer key, a string) is dropped.
    expect(P.parseDevicePermissions({ d1: { clipboard: true, location: false, drive: 'L', bad: 3, futureKey: true }, d2: 'x' })).toEqual({ d1: { clipboard: true, location: false } });
    expect(P.parseDevicePermissions(null)).toEqual({});
    expect(() => P.parseDevicePermissions([])).toThrow(InvalidPayload);
    expect(P.parseCommandList({ a: { name: 'n', command: 'c' }, b: { name: 'n' }, c: 3 })).toEqual({ a: { name: 'n', command: 'c' } });
    expect(P.parseCommandList(undefined)).toEqual({});
    expect(P.parseRuntimePermissions({ camera: 'granted', weird: 1 })).toEqual({ camera: 'granted' });
    expect(P.parseRuntimePermissions(null)).toEqual({});
  });

  it('answers an empty status while nothing runs', () => {
    expect(P.parsePortalStatus(null)).toEqual({});
    expect(P.parseAudioSinkStatus(undefined)).toEqual({});
    expect(P.parseRemoteMicStatus(null)).toEqual({});
    expect(P.parseInputGuestStatus(null)).toEqual({});
    expect(P.parseWalkieTalkieBody(null)).toEqual({});
  });

  it('reads preview bytes in any of the forms the IPC delivers', () => {
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    expect(P.parseBytes(buffer)).toBe(buffer);
    expect(new Uint8Array(P.parseBytes(new Uint8Array([0, 4, 5, 6]).subarray(1)))).toEqual(new Uint8Array([4, 5, 6]));
    expect(new Uint8Array(P.parseBytes([7, 8]))).toEqual(new Uint8Array([7, 8]));
    expect(() => P.parseBytes('jpeg')).toThrow(InvalidPayload);
    expect(() => P.parseBytes(['a'])).toThrow(InvalidPayload);
  });

  it('reads volume sinks, battery and app lists from peers', () => {
    expect(P.parseVolumeSinks([{ name: 's', volume: 50, muted: 1 }, { name: 2 }], 'sinks')).toEqual([
      { name: 's', description: 's', volume: 50, muted: true, maxVolume: undefined },
    ]);
    expect(() => P.parseVolumeSinks('s', 'sinks')).toThrow(InvalidPayload);
    expect(P.parseBattery({ isCharging: true, currentCharge: 80, thresholdEvent: 0 })).toEqual({ isCharging: true, currentCharge: 80 });
    expect(() => P.parseBattery({ isCharging: true })).toThrow(InvalidPayload);
    expect(P.parseDeviceApps([{ package: 'p', label: 'L', icon: 'data:' }, { label: 'x' }])).toEqual([{ package: 'p', label: 'L', icon: 'data:' }]);
  });

  it('reads the newer fields, and treats an omitted optional field like null', () => {
    // device-discovered with every field the core sends now.
    expect(P.parseDiscoveredDevice({ ...identity, ip: '10.0.0.2', ipAddress: '10.0.0.2', lastSeen: 9, intervalMs: 2000, trusted: false }))
      .toEqual({ ...identity, deviceType: undefined, ip: '10.0.0.2', ipAddress: '10.0.0.2', lastSeen: 9, intervalMs: 2000, trusted: false });
    // Omitted and null read the same.
    expect(P.parseTrustedDevice({ ...identity })).toEqual(P.parseTrustedDevice({ ...identity, lastKnownIp: null }));
    expect(P.parseLocalIdentity({ ...identity })).toEqual(P.parseLocalIdentity({ ...identity, ipAddress: null }));
    expect(P.parsePortalStatus({ receiving: true, port: 8080 })).toMatchObject({ port: 8080, connId: undefined, peerName: undefined });
    // The Android identity, trusted device, mic status and sinks.
    expect(P.parseLocalIdentity({ ...identity, fingerprint: 'ab', incomingCapabilities: ['a'], outgoingCapabilities: ['b'], visibility: false }))
      .toMatchObject({ fingerprint: 'ab', incomingCapabilities: ['a'], outgoingCapabilities: ['b'], visibility: false });
    expect(P.parseTrustedDevice({ ...identity, deviceType: 'tv', pairedAt: 7 })).toMatchObject({ deviceType: 'tv', pairedAt: 7 });
    expect(P.parseRemoteMicStatus({ hosting: true, streaming: false })).toMatchObject({ streaming: false });
    expect(P.parseVolumeSinks([{ name: 's', volume: 5, maxVolume: 15 }], 'sinks')[0].maxVolume).toBe(15);
  });

  it('reads the receiver and host stop events', () => {
    expect(P.parseAudioSinkStopped({})).toBe(true);
    expect(P.parseAudioSinkStopped(null)).toBe(true);
    expect(() => P.parseAudioSinkStopped('x')).toThrow(InvalidPayload);
    expect(P.parsePortalStopped({ reason: 'idle' })).toBe('idle');
    expect(P.parsePortalStopped({})).toBe('idle');
    expect(() => P.parsePortalStopped({ reason: 3 })).toThrow(InvalidPayload);
  });

  it('reads single-field events', () => {
    expect(P.strField('deviceId')({ deviceId: 'd' })).toBe('d');
    expect(() => P.strField('deviceId')({})).toThrow(InvalidPayload);
    expect(P.numField('latencyMs')({ latencyMs: 42 })).toBe(42);
    expect(() => P.numField('latencyMs')({ latencyMs: '42' })).toThrow(InvalidPayload);
    expect(P.optStrField('reason')(null)).toBeUndefined();
    expect(P.optStrField('reason')({ reason: 'r' })).toBe('r');
    expect(() => P.optStrField('reason')({ reason: 1 })).toThrow(InvalidPayload);
    expect(P.ignore(undefined)).toBe(true);
    expect(P.parsePortalPeerFiles({ files: [{ id: '1', name: 'a', size: 1 }], connId: 'c' })).toHaveLength(1);
  });
});
