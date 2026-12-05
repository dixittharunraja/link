import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkApi, LinkFeature } from '../types/link';

// Both platform bridges against the same LinkApi: every member exists on both,
// every event delivers what the native side really sends (payloads copied from the Rust emitters and the Android
// plugin), and a malformed payload never reaches a subscriber.
const native = vi.hoisted(() => {
  type Handler = (event: { payload: unknown }) => void;
  const listeners = new Map<string, Set<Handler>>();
  const channels = new Map<string, (data: unknown) => void>();
  const state = { reply: (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => Promise.resolve(null) };
  class Channel<T> {
    static next = 1;
    readonly id = Channel.next++;
    constructor(readonly onmessage: (data: T) => void) {}
  }
  const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'link_register_listener') {
      const { event, handler } = args as { event: string; handler: Channel<unknown> };
      channels.set(event, (data) => handler.onmessage(data));
    }
    return state.reply(cmd, args);
  });
  const listen = vi.fn((event: string, handler: Handler) => {
    const set = listeners.get(event) ?? new Set<Handler>();
    set.add(handler);
    listeners.set(event, set);
    return Promise.resolve(() => set.delete(handler));
  });
  const fire = (event: string, payload: unknown) => listeners.get(event)?.forEach((h) => h({ payload }));
  const fireChannel = (event: string, payload: unknown) => channels.get(event)?.(payload);
  return { state, invoke, listen, listeners, channels, fire, fireChannel, Channel };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, Channel: native.Channel }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen, emit: vi.fn(() => Promise.resolve()) }));
vi.mock('../utils/platform', () => ({ IS_ANDROID: false, IS_TV: false, GUEST_REMOTE_CONTROL_ID: 'guest-remote-control' }));

const { createDesktopLink } = await import('./desktop');
const { createAndroidLink } = await import('./android');
const { UnsupportedError } = await import('./shared');

type Kind = 'both';

// Every LinkApi member, checked by the compiler: a member added to LinkApi without a row here fails `tsc`.
const MEMBERS = {
  isMobile: 'both', supports: 'both', getIdentity: 'both', getVisibility: 'both', setVisibility: 'both',
  getDiscoveredDevices: 'both', onDeviceDiscovered: 'both', onDeviceExpired: 'both', connectTo: 'both',
  requestPairing: 'both', requestPairingByIp: 'both', openPairingWindow: 'both', refreshPairingToken: 'both',
  closePairingWindow: 'both', openGuestQr: 'both', refreshGuestQr: 'both', closeGuestQr: 'both',
  rememberGuestScan: 'both', acceptPairing: 'both', cancelPairing: 'both', rejectPairing: 'both', unpair: 'both',
  exitPool: 'both', getBlocklist: 'both', blockDevice: 'both', unblockDevice: 'both', sendFindMyDevice: 'both',
  sendStopRinging: 'both', stopRingingLocal: 'both', requestDeviceLocation: 'both', onLocationReceived: 'both',
  getLocationAccess: 'both', refreshLocationAccess: 'both', renameDevice: 'both', sendLockRequest: 'both',
  sendLockStatusRequest: 'both', sendFlashlightToggle: 'both', sendDndSet: 'both', sendSetVolume: 'both',
  sendSetMute: 'both', sendMprisAction: 'both', runSpeedTest: 'both', pickCommandFile: 'both', getCommands: 'both',
  setCommand: 'both', removeCommand: 'both', sendRunCommandTrigger: 'both', sendNotificationReply: 'both',
  getPauseMusicEnabled: 'both', setPauseMusicEnabled: 'both', getScreensaverInhibitEnabled: 'both',
  setScreensaverInhibitEnabled: 'both', getOpenAtLogin: 'both', setOpenAtLogin: 'both', checkPermissions: 'both',
  requestPermissions: 'both', requestMobilePermission: 'both', checkNotificationAccess: 'both',
  requestNotificationAccess: 'both', checkAllFilesAccess: 'both', requestAllFilesAccess: 'both',
  checkDndPermission: 'both', requestDndPermission: 'both', isBatteryOptimizationIgnored: 'both',
  requestIgnoreBatteryOptimizations: 'both', checkAccessibility: 'both', requestAccessibility: 'both',
  checkOverlayPermission: 'both', requestOverlayPermission: 'both', minimizeApp: 'both', sendRemoteInput: 'both',
  sendRemoteControlSignal: 'both', sendRemoteControlInput: 'both', requestRemoteControlHost: 'both',
  requestCameraHost: 'both', stopRemoteControlHost: 'both', sendPresenterMove: 'both', cycleTargetDisplay: 'both',
  sendPresenterStop: 'both', sendSpecialKey: 'both', requestDeviceApps: 'both', launchDeviceApp: 'both',
  onDeviceAppsReceived: 'both', sendMouseMove: 'both', sendMouseScroll: 'both', sendMouseClick: 'both',
  sendMouseDrag: 'both', sendDigitizerSession: 'both', sendDigitizerEvent: 'both', sendDigitizerAction: 'both',
  sendJoystickHello: 'both', sendJoystickBye: 'both', sendJoystickState: 'both', vibrate: 'both',
  onJoystickHelloAck: 'both', onJoystickPinRequired: 'both', onJoystickPing: 'both',
  onJoystickForcedDisconnect: 'both', startJoystickHost: 'both', stopJoystickHost: 'both',
  requestShizukuPermission: 'both', getJoystickStatus: 'both', checkJoystickDriver: 'both',
  acceptJoystickGuest: 'both', rejectJoystickGuest: 'both', blockJoystickGuest: 'both', kickJoystickGuest: 'both',
  kickJoystickController: 'both', blockJoystickController: 'both', onJoystickDriverStatus: 'both',
  onJoystickRosterChanged: 'both', onJoystickGuestPinPending: 'both', startInputGuestHost: 'both',
  stopInputGuestHost: 'both', joinInputGuest: 'both', leaveInputGuest: 'both', getInputGuestStatus: 'both',
  acceptInputGuest: 'both', rejectInputGuest: 'both', blockInputGuest: 'both', kickInputGuest: 'both',
  onInputGuestPinPending: 'both', onInputGuestPinRequired: 'both', onInputGuestAdmitted: 'both',
  onInputGuestClosed: 'both', onInputGuestError: 'both', onInputGuestRosterChanged: 'both',
  getAudioSinkDevices: 'both', startAudioSink: 'both', switchAudioSinkDevice: 'both', setAudioSinkMuted: 'both',
  kickAudioSinkListener: 'both', blockAudioSinkListener: 'both', getAudioSinkListeners: 'both',
  getAudioSinkStatus: 'both', endAudioSink: 'both', joinAudioSinkGuest: 'both', joinAudioSinkPaired: 'both',
  acceptAudioSinkGuest: 'both', rejectAudioSinkGuest: 'both', blockAudioSinkGuest: 'both', leaveAudioSink: 'both',
  queryAudioSinkSessions: 'both', setAudioSinkListenerVolume: 'both', onAudioSinkListenerJoined: 'both',
  onAudioSinkListenerLeft: 'both', onAudioSinkGuestPinPending: 'both', onAudioSinkPairedSessionStarted: 'both',
  onAudioSinkPairedSessionEnded: 'both', onAudioSinkAdmitted: 'both', onAudioSinkStats: 'both',
  onAudioSinkHostMuted: 'both', onAudioSinkEnded: 'both', onAudioSinkStopped: 'both', onAudioSinkClosed: 'both', onAudioSinkError: 'both',
  onAudioSinkPinComputed: 'both', startRemoteMic: 'both', setRemoteMicMuted: 'both', kickRemoteMicListener: 'both',
  blockRemoteMicListener: 'both', acceptRemoteMicGuest: 'both', rejectRemoteMicGuest: 'both',
  blockRemoteMicGuest: 'both', getRemoteMicListeners: 'both', getRemoteMicStatus: 'both', endRemoteMic: 'both',
  queryRemoteMicSessions: 'both', joinRemoteMicPaired: 'both', joinRemoteMicGuest: 'both', leaveRemoteMic: 'both',
  getAudioOutputDevices: 'both', setRemoteMicOutputDevice: 'both', setRemoteMicVolume: 'both',
  onRemoteMicGuestPinPending: 'both', onRemoteMicListenerJoined: 'both', onRemoteMicListenerLeft: 'both',
  onRemoteMicError: 'both', onRemoteMicPairedSessionStarted: 'both', onRemoteMicPairedSessionEnded: 'both',
  onRemoteMicPinComputed: 'both', onRemoteMicAdmitted: 'both', onRemoteMicEnded: 'both', onRemoteMicClosed: 'both',
  sendWalkieTalkieSignal: 'both', broadcastWalkieTalkieSignal: 'both', onWalkieTalkieSignal: 'both',
  startWalkieTalkieGuestListener: 'both', stopWalkieTalkieGuestListener: 'both', acceptWalkieTalkieGuest: 'both',
  rejectWalkieTalkieGuest: 'both', kickWalkieTalkieGuest: 'both', blockWalkieTalkieGuest: 'both',
  blockWalkieTalkieMember: 'both', sendWalkieTalkieGuestSignal: 'both', onWalkieTalkieGuestPinPending: 'both',
  onWalkieTalkieGuestJoined: 'both', onWalkieTalkieGuestSignal: 'both', onWalkieTalkieGuestLeft: 'both',
  joinWalkieTalkieGuest: 'both', leaveWalkieTalkieGuest: 'both', sendWalkieTalkieGuestMessage: 'both',
  onWalkieTalkieGuestPinComputed: 'both', onWalkieTalkieHostSignal: 'both', onWalkieTalkieHostEnded: 'both',
  onWalkieTalkieHostClosed: 'both', onWalkieTalkieHostError: 'both', pickPortalFiles: 'both',
  pickPortalSaveDir: 'both', startPortalReceive: 'both', takePendingSharedFiles: 'both', onSharedFiles: 'both',
  acceptPortalGuest: 'both', rejectPortalGuest: 'both', blockPortalGuest: 'both', holdPortalGuest: 'both',
  disconnectPortalConnection: 'both', endPortalReceive: 'both', joinPortalGuest: 'both', setPortalDownloads: 'both',
  requestPortalDownload: 'both', leavePortalSend: 'both', getPortalStatus: 'both', onPortalGuestPinPending: 'both',
  onPortalConnectionAdmitted: 'both', onPortalConnectionClosed: 'both', onPortalPeerFilesChanged: 'both',
  onPortalFileStarted: 'both', onPortalTransferStarted: 'both', onPortalTransferProgress: 'both',
  onPortalTransferComplete: 'both', onPortalPinComputed: 'both', onPortalAdmitted: 'both',
  onPortalSendProgress: 'both', onPortalSendComplete: 'both', onPortalEnded: 'both', onPortalClosed: 'both',
  onPortalError: 'both', onPortalStopped: 'both', onAppResumed: 'both', getDeviceMountConfig: 'both',
  vcamStatus: 'both', vcamStart: 'both', vcamStop: 'both', vcamOpen: 'both', vcamConnected: 'both', vcamLog: 'both',
  getInternetConnect: 'both',
  setInternetConnect: 'both',
  setInternetServer: 'both',
  getRemoteTailscaleEnabled: 'both', setRemoteTailscaleEnabled: 'both', getTailscaleStatus: 'both',
  getRecentPhotos: 'both', getPhotoThumbnail: 'both', copyPhotoToClipboard: 'both', h264Status: 'both',
  h264Install: 'both', onH264ComponentNeeded: 'both', requestH264Component: 'both', acceptShare: 'both',
  rejectShare: 'both', sendFiles: 'both', onShareOffer: 'both', onShareOfferClosed: 'both', onShareStatus: 'both',
  vcamNativeStart: 'both', vcamNativeStop: 'both', vcamNativeStatus: 'both', vcamNativeConfig: 'both',
  cameraPreviewFrame: 'both', setDeviceMountLetter: 'both', onDeviceMountChanged: 'both', fsListRoots: 'both',
  fsReaddir: 'both', fsThumbnail: 'both', fsStat: 'both', fsRead: 'both', fsCreateDirectory: 'both',
  fsDelete: 'both', fsRename: 'both', fsDownloadFile: 'both', fsPickSavePath: 'both', fsPickSaveDirectory: 'both',
  fsMountDevice: 'both', fsUnmountDevice: 'both', fsUploadItem: 'both', fsPickUploadItems: 'both',
  expandDroppedPaths: 'both', getPathForFile: 'both', fsGetStreamUrl: 'both', fsCancelTransfer: 'both',
  openExternal: 'both', fsOpenDocument: 'both', onFsTransferProgress: 'both', getPermissions: 'both',
  setPermissions: 'both', getSystemInsets: 'both', onSystemInsets: 'both', getPermissionSetupPending: 'both', completePermissionSetup: 'both', onPermissionSetupNeeded: 'both', getTrustedDevices: 'both', getConnectedDevices: 'both', resyncDevices: 'both',
  openAppSettings: 'both', renameTrustedDevice: 'both', setImmersiveMode: 'both', setSystemGestureExclusion: 'both',
  onDeviceConnected: 'both', onDeviceDisconnected: 'both', onIncomingPairRequest: 'both', onPairingBlocked: 'both', onPairingTokenRenewed: 'both',
  onPairingSuccessful: 'both', onPairingFailed: 'both', onUnpaired: 'both', onTrustMismatch: 'both',
  onTrustListUpdated: 'both', onClipboardReceived: 'both', onBatteryReceived: 'both',
  onFindMyDeviceTriggered: 'both', onFindMyDeviceStopped: 'both', onInputKicked: 'both',
  onLockStateReceived: 'both', onLockResultReceived: 'both',
  onNotificationReceived: 'both', onNotificationCancelled: 'both',
  onSystemVolumeReceived: 'both', onFlashlightStateReceived: 'both', onDndStateReceived: 'both',
  onMprisStateReceived: 'both', onPeerCapabilitiesReceived: 'both', onSpeedTestProgress: 'both',
  onPresenterPositionReceived: 'both', onLocalIdentityUpdated: 'both', onCommandListReceived: 'both',
  onDeviceRenamed: 'both', onOwnDeviceRenamed: 'both', onRemoteControlSignal: 'both',
} satisfies Record<keyof LinkApi, Kind>;

/** Members whose feature only one platform has: the other answers with an UnsupportedError, and `supports` agrees. */
const ONE_PLATFORM: [keyof LinkApi, LinkFeature, 'desktop' | 'android'][] = [
  ['getLocationAccess', 'locationAccess', 'android'],
  ['requestDeviceApps', 'deviceApps', 'android'],
  ['getRecentPhotos', 'recentPhotos', 'desktop'],
];

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  native.invoke.mockClear();
  native.listen.mockClear();
  native.listeners.clear();
  native.channels.clear();
  native.state.reply = () => Promise.resolve(null);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

type Subscribe = (cb: (...args: unknown[]) => void) => () => void;
const subscriber = (api: LinkApi, member: keyof LinkApi) => api[member] as unknown as Subscribe;

describe.each([
  ['desktop', createDesktopLink, false],
  ['android', createAndroidLink, true],
] as const)('%s bridge members', (platform, create, mobile) => {
  it.each(Object.keys(MEMBERS))('%s', (name) => {
    const api = create();
    const member = (api as unknown as Record<string, unknown>)[name];
    if (name === 'isMobile') {
      expect(member).toBe(mobile);
      return;
    }
    expect(typeof member, `${name} is implemented`).toBe('function');
  });

  it.each(ONE_PLATFORM)('%s answers by whether the platform has %s', async (name, feature, owner) => {
    const api = create();
    expect(api.supports(feature)).toBe(owner === platform);
    if (owner === platform) return;
    const call = api[name] as unknown as (...args: unknown[]) => Promise<unknown>;
    await expect(call('d')).rejects.toBeInstanceOf(UnsupportedError);
  });

  it('has no members LinkApi does not declare', () => {
    expect(Object.keys(create()).filter((k) => !(k in MEMBERS))).toEqual([]);
  });
});

// [member, event or packet, payload, the arguments the subscriber gets]
type EventCase = [keyof LinkApi, string, unknown, unknown[]];

const DESKTOP_EVENTS: EventCase[] = [
  ['onDeviceDiscovered', 'device-discovered', { deviceId: 'd', deviceName: 'P', deviceType: 'phone', ipAddress: '1' }, [{ deviceId: 'd', deviceName: 'P', deviceType: 'phone', ipAddress: '1' }]],
  ['onDeviceExpired', 'device-expired', { deviceId: 'd' }, ['d']],
  ['onDeviceConnected', 'device-connected', { deviceId: 'd', deviceName: 'P', link: 'lan', trusted: true }, [expect.objectContaining({ deviceId: 'd', link: 'lan' }), true]],
  ['onDeviceDisconnected', 'device-disconnected', { deviceId: 'd' }, ['d']],
  ['onIncomingPairRequest', 'incoming-pair-request', { deviceId: 'd', deviceName: 'P', deviceType: 'phone', verificationKey: '123456', viaQr: true }, ['d', 'P', 'phone', '123456', true]],
  ['onPairingBlocked', 'pairing-blocked', { deviceName: 'P' }, ['P']],
  ['onPairingTokenRenewed', 'pairing-token-renewed', { token: 'abc' }, ['abc']],
  ['onPairingSuccessful', 'pairing-successful', { deviceId: 'd' }, ['d']],
  ['onPermissionSetupNeeded', 'permission-setup-needed', { deviceId: 'd' }, ['d']],
  ['onPairingFailed', 'pairing-failed', { deviceId: 'd', reason: 'rejected', code: 'refused' }, ['d', 'rejected', 'refused']],
  ['onUnpaired', 'unpaired', { deviceId: 'd' }, ['d']],
  ['onTrustMismatch', 'trust-mismatch', { deviceId: 'd' }, ['d']],
  ['onTrustListUpdated', 'trust-list-updated', {}, []],
  ['onClipboardReceived', 'clipboard-received', { deviceId: 'd' }, ['d']],
  ['onFindMyDeviceTriggered', 'find-my-device-triggered', { deviceId: 'd' }, ['d']],
  ['onFindMyDeviceStopped', 'find-my-device-stopped', { deviceId: 'd' }, ['d']],
  ['onSpeedTestProgress', 'speed-test-progress', { deviceId: 'd', message: 'm' }, ['d', 'm']],
  ['onDeviceRenamed', 'device-renamed', { deviceId: 'd', newName: 'N' }, ['d', 'N']],
  ['onOwnDeviceRenamed', 'own-device-renamed', { newName: 'N' }, ['N']],
  ['onJoystickDriverStatus', 'joystick-driver-status', { status: 'ready', error: null }, ['ready', null]],
  ['onJoystickRosterChanged', 'joystick-roster-changed', null, []],
  ['onJoystickGuestPinPending', 'joystick-guest-pin-pending', ['c', '1234', '10.0.0.3', null], ['c', '1234', '10.0.0.3', '']],
  ['onInputGuestPinPending', 'input-guest-pin-pending', ['c', '', '10.0.0.3', 'G', 'presenter'], ['c', '', '10.0.0.3', 'G', 'presenter']],
  ['onInputGuestPinRequired', 'input-guest-pin-required', { pin: '1' }, ['1']],
  ['onInputGuestAdmitted', 'input-guest-admitted', { mode: null, host: '10.0.0.2', hostDeviceType: null }, ['touchpad', '10.0.0.2', undefined]],
  ['onInputGuestClosed', 'input-guest-closed', { reason: 'kicked' }, ['kicked']],
  ['onInputGuestError', 'input-guest-error', { error: null }, ['Failed to connect']],
  ['onInputGuestRosterChanged', 'input-guest-roster-changed', null, []],
  ['onAudioSinkListenerJoined', 'audio-sink-listener-joined', { connId: 'c', label: 'L' }, ['c', 'L']],
  ['onAudioSinkListenerLeft', 'audio-sink-listener-left', { connId: 'c' }, ['c']],
  ['onAudioSinkGuestPinPending', 'audio-sink-guest-pin-pending', ['c', '1', 'a', 'G'], ['c', '1', 'a', 'G']],
  ['onAudioSinkAdmitted', 'audio-sink-admitted', { hostName: 'PC' }, ['PC']],
  ['onAudioSinkHostMuted', 'audio-sink-host-muted', { muted: true }, [true]],
  ['onAudioSinkEnded', 'audio-sink-ended', {}, [undefined]],
  ['onAudioSinkStopped', 'audio-sink-stopped', {}, []],
  ['onAudioSinkClosed', 'audio-sink-closed', { reason: 'r' }, ['r']],
  ['onAudioSinkError', 'audio-sink-error', { message: 'm' }, ['m']],
  ['onAudioSinkPinComputed', 'audio-sink-pin-computed', { pin: '1' }, ['1']],
  ['onRemoteMicError', 'remote-mic-error', { message: 'm' }, ['m']],
  ['onRemoteMicPinComputed', 'remote-mic-pin-computed', { pin: '1' }, ['1']],
  ['onRemoteMicAdmitted', 'remote-mic-admitted', { hostName: null }, ['']],
  ['onRemoteMicEnded', 'remote-mic-ended', { reason: 'r' }, ['r']],
  ['onRemoteMicClosed', 'remote-mic-closed', { reason: 'r' }, ['r']],
  ['onWalkieTalkieGuestPinPending', 'walkie-talkie-guest-pin-pending', ['c', '1', 'a', null], ['c', '1', 'a', '']],
  ['onWalkieTalkieGuestJoined', 'walkie-talkie-guest-joined', ['c', 'a', 'G'], ['c', 'a', 'G']],
  ['onWalkieTalkieGuestSignal', 'walkie-talkie-guest-signal', ['c', 'offer', null], ['c', 'offer', {}]],
  ['onWalkieTalkieGuestLeft', 'walkie-talkie-guest-left', 'c', ['c']],
  ['onWalkieTalkieGuestPinComputed', 'walkie-talkie-guest-pin-computed', { pin: '1' }, ['1']],
  ['onWalkieTalkieHostSignal', 'walkie-talkie-host-signal', { type: 'answer', body: { sessionId: 's' } }, ['answer', { sessionId: 's' }]],
  ['onWalkieTalkieHostEnded', 'walkie-talkie-host-ended', { reason: 'r' }, ['r']],
  ['onWalkieTalkieHostClosed', 'walkie-talkie-host-closed', { reason: 'r' }, ['r']],
  ['onWalkieTalkieHostError', 'walkie-talkie-host-error', { message: 'm' }, ['m']],
  ['onPortalGuestPinPending', 'portal-guest-pin-pending', ['c', '1', 'a', 'G'], ['c', '1', 'a', 'G']],
  ['onPortalConnectionAdmitted', 'portal-connection-admitted', { connId: 'c', deviceName: 'G' }, ['c', 'G']],
  ['onPortalConnectionClosed', 'portal-connection-closed', { connId: 'c' }, ['c']],
  ['onPortalPeerFilesChanged', 'portal-peer-files-changed', { files: [{ id: '1', name: 'a', size: 2 }], connId: 'c' }, [[{ id: '1', name: 'a', size: 2 }]]],
  ['onPortalTransferStarted', 'portal-transfer-started', { connId: 'c', name: 'a', size: 2 }, ['c', 'a', 2]],
  ['onPortalTransferProgress', 'portal-transfer-progress', { connId: 'c', received: 1, size: 2 }, ['c', 1, 2]],
  ['onPortalTransferComplete', 'portal-transfer-complete', { connId: 'c', destPath: '/d' }, ['c', '/d']],
  ['onPortalPinComputed', 'portal-pin-computed', { pin: '1' }, ['1']],
  ['onPortalAdmitted', 'portal-admitted', { deviceName: null }, [undefined]],
  ['onPortalSendProgress', 'portal-send-progress', { sent: 1, total: 2 }, [1, 2]],
  ['onPortalSendComplete', 'portal-send-complete', {}, []],
  ['onPortalEnded', 'portal-ended', {}, []],
  ['onPortalClosed', 'portal-closed', { reason: 'r' }, ['r']],
  ['onPortalError', 'portal-error', { message: 'm' }, ['m']],
  ['onPortalStopped', 'portal-stopped', { reason: 'idle' }, ['idle']],
  ['onH264ComponentNeeded', 'h264-component-needed', null, ['screen']],
  ['onShareOffer', 'share-offer', { transferId: 't', deviceId: 'd', deviceName: 'P', count: 1, totalSize: 2, names: ['a'] }, [expect.objectContaining({ transferId: 't', names: ['a'] })]],
  ['onShareOfferClosed', 'share-offer-closed', { transferId: 't' }, ['t']],
  ['onShareStatus', 'share-status', { transferId: 't', deviceId: 'd', state: 'received', message: 'ok', bytes: 2 }, [{ transferId: 't', deviceId: 'd', state: 'received', message: 'ok' }]],
  ['onDeviceMountChanged', 'device-mount-changed', { deviceId: 'd', driveLetter: null }, ['d', undefined]],
  ['onFsTransferProgress', 'fs-transfer-progress', { transferId: 't', direction: 'download', deviceId: 'd', path: '/a', transferred: 1, total: 2 }, [expect.objectContaining({ direction: 'download' })]],
];

// [member, packet type, body, the arguments the subscriber gets]; the sender is always 'd'.
const DESKTOP_PACKETS: EventCase[] = [
  ['onBatteryReceived', 'link.battery', { isCharging: true, currentCharge: 80, batteryQuantity: 1 }, ['d', true, 80]],
  ['onLocationReceived', 'link.location', { status: 'ok', latitude: 1 }, ['d', expect.objectContaining({ latitude: 1 })]],
  ['onInputKicked', 'link.input.kicked', {}, ['d']],
  ['onLockStateReceived', 'link.lock', { isLocked: true }, ['d', true]],
  ['onLockResultReceived', 'link.lock', { isLocked: true, lockResult: false }, ['d', false]],
  ['onNotificationReceived', 'link.notification', { id: 'n', appName: 'Mail' }, ['d', expect.objectContaining({ id: 'n', appName: 'Mail' })]],
  ['onNotificationCancelled', 'link.notification', { id: 'n', isCancel: true }, ['d', 'n']],
  ['onSystemVolumeReceived', 'link.systemvolume', { sinkList: [{ name: 's', description: 'S', volume: 5, muted: false, maxVolume: 100, enabled: true }] }, ['d', { sinkList: [{ name: 's', description: 'S', volume: 5, muted: false, maxVolume: 100 }] }]],
  ['onFlashlightStateReceived', 'link.flashlight', { enabled: true }, ['d', true]],
  ['onDndStateReceived', 'link.dnd', { enabled: true }, ['d', true, true]],
  ['onMprisStateReceived', 'link.mpris', { title: 'T', isPlaying: false, playerList: [] }, ['d', { title: 'T', artist: undefined, player: undefined, isPlaying: false }]],
  ['onPeerCapabilitiesReceived', 'link.capabilities', { capabilities: ['a'] }, ['d', ['a']]],
  ['onCommandListReceived', 'link.runcommand', { commandList: '{"k":{"name":"n","command":"c"}}', canAddCommand: false }, ['d', { k: { name: 'n', command: 'c' } }]],
  ['onWalkieTalkieSignal', 'link.walkietalkie.offer', { sessionId: 's' }, ['d', 'link.walkietalkie.offer', { sessionId: 's' }]],
  ['onAudioSinkPairedSessionEnded', 'link.audiosink.ended', {}, ['d']],
  ['onRemoteMicPairedSessionEnded', 'link.remotemic.ended', {}, ['d']],
  ['onRemoteControlSignal', 'link.remotecontrol.signal', { type: 'offer', sdp: 'v=0' }, ['d', { type: 'offer', sdp: 'v=0' }]],
];

// [member, event, malformed payload]
const DESKTOP_MALFORMED: [keyof LinkApi, string, unknown][] = [
  ['onDeviceExpired', 'device-expired', { id: 'd' }],
  ['onDeviceConnected', 'device-connected', { deviceId: 'd' }],
  ['onJoystickGuestPinPending', 'joystick-guest-pin-pending', ['c']],
  ['onInputGuestAdmitted', 'input-guest-admitted', { mode: 'teleport' }],
  ['onWalkieTalkieGuestLeft', 'walkie-talkie-guest-left', { connId: 'c' }],
  ['onWalkieTalkieGuestJoined', 'walkie-talkie-guest-joined', ['c', 5]],
  ['onShareOffer', 'share-offer', { transferId: 't' }],
  ['onPortalTransferProgress', 'portal-transfer-progress', { connId: 'c', received: '1', size: 2 }],
  ['onFsTransferProgress', 'fs-transfer-progress', null],
];

const DESKTOP_MALFORMED_PACKETS: [keyof LinkApi, string, unknown][] = [
  ['onBatteryReceived', 'link.battery', { isCharging: true, currentCharge: 'full' }],
  ['onMprisStateReceived', 'link.mpris', { title: 7 }],
  ['onSystemVolumeReceived', 'link.systemvolume', { sinkList: 'loud' }],
  ['onCommandListReceived', 'link.runcommand', { commandList: '{not json' }],
  ['onWalkieTalkieSignal', 'link.walkietalkie.offer', { sdp: 'v=0' }],
  ['onNotificationReceived', 'link.notification', { title: 'no id' }],
  ['onRemoteControlSignal', 'link.remotecontrol.signal', { sdp: 'v=0' }],
];

describe('desktop events', () => {
  it.each(DESKTOP_EVENTS)('%s delivers %s', (member, event, payload, args) => {
    const cb = vi.fn();
    const off = subscriber(createDesktopLink(), member)(cb);
    native.fire(event, payload);
    expect(cb).toHaveBeenCalledWith(...args);
    off();
  });

  it.each(DESKTOP_PACKETS)('%s delivers a %s packet', async (member, type, body, args) => {
    const cb = vi.fn();
    const off = subscriber(createDesktopLink(), member)(cb);
    native.fire('peer-packet', { deviceId: 'd', type, body });
    expect(cb).toHaveBeenCalledWith(...args);
    off();
  });

  it.each(DESKTOP_MALFORMED)('%s drops a malformed %s', (member, event, payload) => {
    const cb = vi.fn();
    subscriber(createDesktopLink(), member)(cb);
    native.fire(event, payload);
    expect(cb).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`dropped invalid ${event}`));
  });

  it.each(DESKTOP_MALFORMED_PACKETS)('%s drops a malformed %s packet', (member, type, body) => {
    const cb = vi.fn();
    subscriber(createDesktopLink(), member)(cb);
    native.fire('peer-packet', { deviceId: 'd', type, body });
    expect(cb).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('drops a peer packet without a sender before any handler sees it', () => {
    const cb = vi.fn();
    createDesktopLink().onBatteryReceived(cb);
    native.fire('peer-packet', { type: 'link.battery', body: { isCharging: true, currentCharge: 1 } });
    expect(cb).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('dropped invalid peer-packet'));
  });

  it('ignores command packets and state packets without the field it reports', () => {
    const api = createDesktopLink();
    const flash = vi.fn();
    const dnd = vi.fn();
    const lock = vi.fn();
    const cancelled = vi.fn();
    const commands = vi.fn();
    api.onFlashlightStateReceived(flash);
    api.onDndStateReceived(dnd);
    api.onLockResultReceived(lock);
    api.onNotificationCancelled(cancelled);
    api.onCommandListReceived(commands);
    native.fire('peer-packet', { deviceId: 'd', type: 'link.flashlight', body: { enabled: true, isCommand: true } });
    native.fire('peer-packet', { deviceId: 'd', type: 'link.dnd', body: { enabled: true, isCommand: true } });
    native.fire('peer-packet', { deviceId: 'd', type: 'link.lock', body: { isLocked: true } });
    native.fire('peer-packet', { deviceId: 'd', type: 'link.notification', body: { id: 'n', appName: 'Mail' } });
    native.fire('peer-packet', { deviceId: 'd', type: 'link.runcommand', body: { canAddCommand: false } });
    expect([flash, dnd, lock, cancelled, commands].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('routes a guest host remote control signal and ignores its other packets', () => {
    const cb = vi.fn();
    createDesktopLink().onRemoteControlSignal(cb);
    native.fire('input-guest-packet', { packetType: 'link.remotecontrol.signal', body: { type: 'denied' } });
    native.fire('input-guest-packet', { packetType: 'link.other', body: {} });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith('guest-remote-control', { type: 'denied' });
  });

  it('finds the address of a paired host that announces a session', async () => {
    native.state.reply = (cmd) =>
      Promise.resolve(cmd === 'get_connected_devices' ? [{ deviceId: 'd', deviceName: 'P', ipAddress: '10.0.0.9', trusted: true }] : null);
    const api = createDesktopLink();
    const sink = vi.fn();
    const mic = vi.fn();
    api.onAudioSinkPairedSessionStarted(sink);
    api.onRemoteMicPairedSessionStarted(mic);
    native.fire('peer-packet', { deviceId: 'd', type: 'link.audiosink.started', body: { token: 't', port: 1 } });
    native.fire('peer-packet', { deviceId: 'gone', type: 'link.remotemic.started', body: { token: 't', port: 1 } });
    native.fire('peer-packet', { deviceId: 'd', type: 'link.remotemic.started', body: { port: 1 } });
    await flush();
    expect(sink).toHaveBeenCalledWith('d', 't', '10.0.0.9');
    expect(mic).not.toHaveBeenCalled();
  });

  it('reads the identity again when the addresses change', async () => {
    native.state.reply = (cmd) => Promise.resolve(cmd === 'get_identity' ? { deviceId: 'me', deviceName: 'PC', ipAddresses: ['1'] } : null);
    const cb = vi.fn();
    createDesktopLink().onLocalIdentityUpdated(cb);
    native.fire('local-addresses-changed', null);
    await flush();
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'me', ipAddresses: ['1'] }));
  });
});

describe('desktop replies', () => {
  it('checks command replies and rejects a malformed one', async () => {
    const replies: Record<string, unknown> = {
      get_identity: { deviceId: 'me', deviceName: 'PC', ipAddress: null },
      get_blocklist: [{ id: '1', label: 'x', type: 'ip' }, { id: 2 }],
      get_portal_status: null,
      vcam_status: { supported: true },
      fs_request: { files: [{ name: 'a', size: 1, isDirectory: false }], hasMore: true },
      camera_preview_frame: [1, 2],
    };
    native.state.reply = (cmd) => Promise.resolve(replies[cmd]);
    const api = createDesktopLink();
    await expect(api.getIdentity()).resolves.toMatchObject({ deviceId: 'me', ipAddress: undefined });
    await expect(api.getBlocklist()).resolves.toEqual([{ id: '1', label: 'x', type: 'ip', blockedAt: undefined, deviceType: undefined, ip: undefined }]);
    await expect(api.getPortalStatus()).resolves.toEqual({});
    await expect(api.vcamStatus()).rejects.toThrow('invalid reply to vcam_status');
    await expect(api.fsReaddir('d', '/')).resolves.toEqual({ entries: [{ name: 'a', size: 1, isDirectory: false, mtime: undefined }], hasMore: true });
    await expect(api.fsStat('d', '/a')).rejects.toThrow('invalid reply to fs_request stat');
    expect(new Uint8Array(await api.cameraPreviewFrame(0))).toEqual(new Uint8Array([1, 2]));
  });

  it('sends keystrokes to a device one after another, even when one fails', async () => {
    // The core runs each send_packet as its own task, in no set order, so a key is handed over only once the
    // previous one is through; otherwise fast typing reached the phone shuffled.
    const pending: { text: unknown; settle: (ok: boolean) => void }[] = [];
    native.state.reply = (cmd, args) =>
      cmd === 'send_packet'
        ? new Promise((resolve, reject) => {
            pending.push({ text: (args?.body as { text?: unknown }).text, settle: (ok) => (ok ? resolve(null) : reject(new Error('lost'))) });
          })
        : Promise.resolve(null);
    const api = createDesktopLink();
    const first = api.sendRemoteInput('d', 'h');
    const second = api.sendRemoteInput('d', 'i');
    const third = api.sendRemoteInput('d', '!');
    await flush();
    expect(pending.map((p) => p.text)).toEqual(['h']);
    pending[0].settle(false);
    await expect(first).rejects.toThrow('lost');
    await flush();
    expect(pending.map((p) => p.text)).toEqual(['h', 'i']);
    pending[1].settle(true);
    await second;
    await flush();
    pending[2].settle(true);
    await third;
    expect(pending.map((p) => p.text)).toEqual(['h', 'i', '!']);
  });

  it('answers the Android-only stubs without calling the core', async () => {
    const api = createDesktopLink();
    await expect(api.takePendingSharedFiles()).resolves.toEqual([]);
    await expect(api.checkDndPermission()).resolves.toEqual({ granted: true });
    expect(api.onDeviceAppsReceived(vi.fn())).toBeTypeOf('function');
    expect(api.supports('recentPhotos')).toBe(true);
    expect(api.supports('deviceApps')).toBe(false);
    expect(native.invoke).not.toHaveBeenCalled();
  });
});

const ANDROID_EVENTS: EventCase[] = [
  ['onDeviceDiscovered', 'deviceDiscovered', { deviceId: 'd', deviceName: 'P', deviceType: 'desktop', ipAddress: '1', trusted: false, connected: false }, [expect.objectContaining({ deviceId: 'd', trusted: false })]],
  ['onDeviceConnected', 'deviceConnected', { deviceId: 'd', deviceName: 'P', trusted: true, link: 'lan', deviceType: 'desktop' }, [expect.objectContaining({ deviceId: 'd' }), true]],
  ['onJoystickHelloAck', 'joystickHelloAck', { ok: true, padIndex: 2 }, [true, 2, null]],
  ['onJoystickPinRequired', 'joystickPinRequired', { pin: '1' }, ['1']],
  ['onJoystickPing', 'joystickPing', {}, []],
  ['onJoystickForcedDisconnect', 'joystickForcedDisconnect', {}, ['disconnected']],
  ['onJoystickDriverStatus', 'joystickDriverStatus', { status: 'missing', error: 'permission_needed' }, ['missing', 'permission_needed']],
  ['onJoystickGuestPinPending', 'joystickGuestPinPending', { connId: 'c', pin: '1', remoteAddress: 'a', name: 'G' }, ['c', '1', 'a', 'G']],
  ['onInputGuestPinPending', 'inputGuestPinPending', { connId: 'c', pin: '1', remoteAddress: 'a', name: 'G', mode: 'touchpad' }, ['c', '1', 'a', 'G', 'touchpad']],
  ['onInputGuestAdmitted', 'inputGuestAdmitted', { ok: true, mode: 'remotecontrol', host: 'h' }, ['remotecontrol', 'h', undefined]],
  ['onInputGuestClosed', 'inputGuestClosed', { ok: false, error: 'kicked' }, ['kicked']],
  ['onInputGuestError', 'inputGuestError', { ok: false, error: 'refused' }, ['refused']],
  ['onDeviceAppsReceived', 'deviceAppsReceived', { deviceId: 'd', appsJson: '[{"package":"p","label":"L"}]' }, ['d', [{ package: 'p', label: 'L', icon: undefined }]]],
  ['onIncomingPairRequest', 'incomingPairRequest', { deviceId: 'd', deviceName: 'P', deviceType: 'phone', verificationKey: null, viaQr: false }, ['d', 'P', 'phone', null, false]],
  ['onPairingFailed', 'pairingFailed', { deviceId: 'd', reason: 'r' }, ['d', 'r', 'other']],
  ['onBatteryReceived', 'batteryReceived', { deviceId: 'd', isCharging: false, currentCharge: -1 }, ['d', false, -1]],
  ['onLocationReceived', 'locationReceived', { deviceId: 'd', body: '{"status":"ok","latitude":1}' }, ['d', expect.objectContaining({ latitude: 1 })]],
  ['onLockStateReceived', 'lockStateReceived', { deviceId: 'd', isLocked: true }, ['d', true]],
  ['onLockResultReceived', 'lockResultReceived', { deviceId: 'd', success: true }, ['d', true]],
  ['onSystemVolumeReceived', 'systemVolumeReceived', { deviceId: 'd', sinks: [{ name: 's', description: 'S', volume: 1, muted: true }] }, ['d', { sinkList: [{ name: 's', description: 'S', volume: 1, muted: true, maxVolume: undefined }] }]],
  ['onFlashlightStateReceived', 'flashlightStateReceived', { deviceId: 'd', enabled: true }, ['d', true]],
  ['onDndStateReceived', 'dndStateReceived', { deviceId: 'd', enabled: false, granted: false }, ['d', false, false]],
  ['onPresenterPositionReceived', 'presenterPositionReceived', { deviceId: 'd', stop: true }, ['d', 0, 0, true]],
  ['onMprisStateReceived', 'mprisStateReceived', { deviceId: 'd', state: { title: 'T' } }, ['d', expect.objectContaining({ title: 'T' })]],
  ['onPeerCapabilitiesReceived', 'peerCapabilitiesReceived', { deviceId: 'd', capabilities: ['x'] }, ['d', ['x']]],
  ['onCommandListReceived', 'commandListReceived', { deviceId: 'd', commands: '{"k":{"name":"n","command":"c"}}' }, ['d', { k: { name: 'n', command: 'c' } }]],
  ['onDeviceRenamed', 'deviceRenamed', { deviceId: 'd', newName: 'N' }, ['d', 'N']],
  ['onOwnDeviceRenamed', 'ownDeviceRenamed', { newName: 'N' }, ['N']],
  ['onAudioSinkPairedSessionStarted', 'audioSinkPairedSessionStarted', { deviceId: 'd', token: 't', host: 'h' }, ['d', 't', 'h']],
  ['onAudioSinkStats', 'audioSinkStats', { latencyMs: 1, bufferMs: 2, underruns: 0, dropped: 0, clockSynced: true }, [expect.objectContaining({ bufferMs: 2 })]],
  ['onAudioSinkEnded', 'audioSinkEnded', {}, []],
  ['onRemoteMicGuestPinPending', 'remoteMicGuestPinPending', { connId: 'c', pin: '1', remoteAddress: 'a', deviceName: 'G' }, ['c', '1', 'a', 'G']],
  ['onRemoteMicListenerJoined', 'remoteMicListenerJoined', { connId: 'c', label: 'L' }, ['c', 'L']],
  ['onRemoteMicListenerLeft', 'remoteMicListenerLeft', { connId: 'c' }, ['c']],
  ['onWalkieTalkieSignal', 'walkieTalkieSignal', { deviceId: 'd', type: 'link.walkietalkie.offer', body: '{"sessionId":"s"}' }, ['d', 'link.walkietalkie.offer', { sessionId: 's' }]],
  ['onWalkieTalkieGuestJoined', 'walkieTalkieGuestJoined', { connId: 'c', remoteAddress: 'a', deviceName: 'G' }, ['c', 'a', 'G']],
  ['onWalkieTalkieGuestSignal', 'walkieTalkieGuestSignal', { connId: 'c', type: 'offer', body: '{}' }, ['c', 'offer', {}]],
  ['onWalkieTalkieGuestLeft', 'walkieTalkieGuestLeft', { connId: 'c' }, ['c']],
  ['onWalkieTalkieHostSignal', 'walkieTalkieHostSignal', { type: 't', body: '{"reason":"r"}' }, ['t', { reason: 'r' }]],
  ['onPortalFileStarted', 'portalFileStarted', { fileIndex: 0, fileCount: 2, name: 'a' }, [0, 2, 'a']],
  ['onPortalAdmitted', 'portalAdmitted', { deviceName: 'R' }, ['R']],
  ['onPortalStopped', 'portalStopped', { reason: 'idle' }, ['idle']],
  ['onSharedFiles', 'sharedFiles', {}, []],
  ['onAppResumed', 'appResumed', {}, []],
  ['onFsTransferProgress', 'fsTransferProgress', { transferId: 't', direction: 'upload', deviceId: 'd', path: '/a', transferred: 1, total: 2 }, [expect.objectContaining({ direction: 'upload' })]],
  ['onRemoteControlSignal', 'remoteControlSignalReceived', { deviceId: 'd', signal: { type: 'offer' } }, ['d', { type: 'offer' }]],
  ['onRemoteControlSignal', 'inputGuestMessage', { message: '{"type":"packet","packetType":"link.remotecontrol.signal","body":{"type":"denied"}}' }, ['guest-remote-control', { type: 'denied' }]],
];

const ANDROID_MALFORMED: [keyof LinkApi, string, unknown][] = [
  ['onDeviceExpired', 'deviceExpired', {}],
  ['onDeviceAppsReceived', 'deviceAppsReceived', { deviceId: 'd', appsJson: '[oops' }],
  ['onLocationReceived', 'locationReceived', { deviceId: 'd', body: 'not json' }],
  ['onMprisStateReceived', 'mprisStateReceived', { deviceId: 'd' }],
  ['onCommandListReceived', 'commandListReceived', { deviceId: 'd', commands: '{' }],
  ['onWalkieTalkieSignal', 'walkieTalkieSignal', { deviceId: 'd', type: 'x', body: '{"sdp":"v=0"}' }],
  ['onBatteryReceived', 'batteryReceived', { deviceId: 'd', isCharging: true }],
  ['onAudioSinkStats', 'audioSinkStats', { latencyMs: 'slow' }],
  ['onRemoteControlSignal', 'remoteControlSignalReceived', { deviceId: 'd' }],
  ['onRemoteControlSignal', 'inputGuestMessage', { message: 'not json' }],
];

describe('android events', () => {
  it.each(ANDROID_EVENTS)('%s delivers %s', (member, event, payload, args) => {
    const cb = vi.fn();
    const off = subscriber(createAndroidLink(), member)(cb);
    native.fireChannel(event, payload);
    expect(cb).toHaveBeenCalledWith(...args);
    off();
  });

  it.each(ANDROID_MALFORMED)('%s drops a malformed %s', (member, event, payload) => {
    const cb = vi.fn();
    subscriber(createAndroidLink(), member)(cb);
    native.fireChannel(event, payload);
    expect(cb).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`dropped invalid ${event}`));
  });

  it('ignores guest messages that are not a remote control signal', () => {
    const cb = vi.fn();
    createAndroidLink().onRemoteControlSignal(cb);
    native.fireChannel('inputGuestMessage', { message: '{"type":"packet","packetType":"link.other","body":{}}' });
    expect(cb).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('android replies', () => {
  const call = (method: string) => native.invoke.mock.calls.find(([cmd, args]) => cmd === 'link_call' && (args as { method: string }).method === method);

  it('unwraps and checks plugin results', async () => {
    const replies: Record<string, unknown> = {
      getBlocklist: {},
      requestPairing: { verificationKey: null },
      refreshPairingToken: { token: 't' },
      fsReaddir: { result: [{ name: 'a', size: 1, isDirectory: true }], hasMore: false },
      fsStat: { result: { name: 'a', size: 1, isDirectory: false, mtime: 4 } },
      fsDelete: { result: true },
      pickPortalFiles: {},
      fsPickUploadItems: { paths: ['content://a'] },
      requestCameraHost: { granted: true },
      checkPermissions: { camera: 'granted' },
      getRemoteTailscale: { enabled: 'yes' },
      getStartAtBoot: { enabled: true },
    };
    native.state.reply = (_cmd, args) => Promise.resolve(replies[(args as { method: string }).method]);
    const api = createAndroidLink();
    await expect(api.getBlocklist()).resolves.toEqual([]);
    await expect(api.requestPairing('d')).resolves.toBeNull();
    await expect(api.refreshPairingToken()).resolves.toBe('t');
    await expect(api.fsReaddir('d', '/')).resolves.toEqual({ entries: [{ name: 'a', size: 1, isDirectory: true, mtime: undefined }], hasMore: false });
    await expect(api.fsStat('d', '/a')).resolves.toMatchObject({ mtime: 4 });
    await expect(api.fsDelete('d', '/a')).resolves.toBe(true);
    await expect(api.pickPortalFiles()).resolves.toEqual([]);
    await expect(api.fsPickUploadItems('file')).resolves.toEqual(['content://a']);
    await expect(api.requestCameraHost('d', 'back')).resolves.toBe(true);
    await expect(api.checkPermissions()).resolves.toEqual({ camera: 'granted' });
    await expect(api.getRemoteTailscaleEnabled()).rejects.toThrow('invalid reply to getRemoteTailscale');
    // "Start with the phone" rides on the open-at-login setting.
    await expect(api.getOpenAtLogin()).resolves.toBe(true);
    await api.setOpenAtLogin(false);
    expect(call('setStartAtBoot')?.[1]).toMatchObject({ args: { enabled: false } });
  });

  it('asks for a runtime permission the same way through either name', async () => {
    const api = createAndroidLink();
    await api.requestPermissions('camera');
    expect(call('requestPermissions')?.[1]).toEqual({ method: 'requestPermissions', args: { permissions: ['camera'] } });
  });

  it('keeps the bars hidden until the last full-screen view lets go', async () => {
    const api = createAndroidLink();
    await api.setImmersiveMode(true);
    await api.setImmersiveMode(true);
    await api.setImmersiveMode(false);
    await api.setImmersiveMode(false);
    await api.setImmersiveMode(false);
    const states = native.invoke.mock.calls
      .filter(([, args]) => (args as { method?: string } | undefined)?.method === 'setImmersiveMode')
      .map(([, args]) => (args as { args: { enabled: boolean } }).args.enabled);
    expect(states).toEqual([true, true, true, false, false]);
  });

  it('answers the desktop-only stubs without calling the plugin', async () => {
    const api = createAndroidLink();
    await expect(api.getAudioOutputDevices()).resolves.toEqual([]);
    await expect(api.pickPortalSaveDir()).resolves.toBeNull();
    await expect(api.sendFiles('d', ['/a'])).rejects.toBeInstanceOf(UnsupportedError);
    await expect(api.vcamStart()).rejects.toMatchObject({ feature: 'virtualCamera' });
    await expect(api.getPhotoThumbnail('d', '/a')).rejects.toMatchObject({ feature: 'recentPhotos' });
    await expect(api.copyPhotoToClipboard('d', '/a')).rejects.toBeInstanceOf(UnsupportedError);
    await expect(api.h264Install()).rejects.toMatchObject({ feature: 'h264' });
    await expect(api.vcamOpen()).rejects.toBeInstanceOf(UnsupportedError);
    await expect(api.vcamNativeStart('d')).rejects.toBeInstanceOf(UnsupportedError);
    expect(api.supports('deviceApps')).toBe(true);
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it('reads the identity again when the addresses change', async () => {
    native.state.reply = (_cmd, args) =>
      Promise.resolve((args as { method?: string } | undefined)?.method === 'getIdentity' ? { deviceId: 'me', deviceName: 'Phone' } : null);
    const cb = vi.fn();
    createAndroidLink().onLocalIdentityUpdated(cb);
    native.fireChannel('localAddressesChanged', {});
    await flush();
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'me' }));
  });
});
