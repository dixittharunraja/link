// The Android bridge: LinkApi over the Link plugin (LinkPlugin.java and its helpers). Loaded only on Android
// (utils/bridge.ts picks the platform), so the desktop never downloads it.
import { toLinkError } from '../utils/errors';
import { Channel, invoke } from '@tauri-apps/api/core';
import type { LinkApi } from '../types/link';
import { GUEST_REMOTE_CONTROL_ID } from '../utils/platform';
import {
  ignore, optStrField, parseAudioListener, parseAudioSinkStats, parseAudioSinkStatus, parseBattery, parseBlockEntry,
  parseBatteryOptimization, parseCommandList, parseConnectedDevice, parseDeviceApps, parseDevicePermissions,
  parseDeviceRenamed, parseDiscoveredDevice, parseDriverStatus, parseEnabled, parseFsEntry, parseFsRoot, parseInternetConnect,
  parseFsTransferProgress, parseGranted, parseSystemInsets, parseIncomingPairRequest, parseInputGuestAdmitted, parseInputGuestStatus,
  parseJoystickStatus, parseListenerJoined, parseLocalIdentity, parseLocation, parseLocationAccess, parseMpris,
  parseMuted, parsePairingFailed, parsePairingProof, parsePinPending, parsePortalConnectionAdmitted,
  parsePortalPeerFiles, parsePortalSendProgress, parsePortalStatus, parsePortalStopped, parsePortalTransferComplete,
  parsePortalTransferProgress, parsePortalTransferStarted, parseRemoteControlSignal, parseRemoteMicStatus,
  parseRuntimePermissions, parseSpeedTest, parseSpeedTestProgress, parseStartResult, parseTailscaleStatus,
  parseTrustedDevice, parseVolumeSinks, parseWalkieTalkieBody, parseWalkieTalkieHostSignal, strField,
} from './payloads';
import { createTypedHub, done, noopUnsub, supportsOf, unsupported } from './shared';
import { json, list, num, obj, optBool, optNum, optStr, reply, str, strings } from './validate';
import { t } from '../i18n';

type NativeCall = (args?: Record<string, unknown>) => Promise<unknown>;

const byDeviceId = strField('deviceId');
const byConnId = strField('connId');
const byPin = strField('pin');
const byReason = strField('reason');
const byMessage = strField('message');

/** `{ deviceId, ...fields }`: the device a peer event came from, and the rest read by `parse`. */
const fromDevice = <T>(parse: (o: Record<string, unknown>) => T) => (v: unknown) => {
  const o = obj(v);
  return { deviceId: str(o, 'deviceId'), value: parse(o) };
};

export function createAndroidLink(): LinkApi {
  // Every native handler lives in LinkPlugin.java and is reached by name through the single `link_call` Rust
  // command (src-tauri/src/mobile.rs), so this Proxy lets the table below read as plain method calls.
  // Rejections arrive as {code, message} (mobile.rs keeps Java's LinkErrorCode); callers get a LinkError.
  const native = new Proxy({} as Record<string, NativeCall>, {
    get: (_target, method: string): NativeCall => (args = {}) =>
      invoke<unknown>('link_call', { method, args }).catch((err: unknown) => {
        throw toLinkError(err);
      }),
  });
  /** A plugin call whose result is checked before the caller sees it. */
  const get = <T>(method: string, args: Record<string, unknown> | undefined, parse: (v: unknown) => T): Promise<T> =>
    native[method](args).then(reply(method, parse));
  /** A plugin call whose result the caller does not read. */
  const run = (method: string, args?: Record<string, unknown>): Promise<void> => native[method](args).then(() => undefined);

  // One native channel per event name, fanned out to every subscriber; each on* below returns its own
  // unsubscribe, and the channel is removed with the last one.
  const on = createTypedHub((eventName, dispatch) => {
    const channel = new Channel<unknown>(dispatch);
    invoke('link_register_listener', { event: eventName, handler: channel }).catch(() => {});
    return () => {
      invoke('link_remove_listener', { event: eventName, channelId: channel.id }).catch(() => {});
    };
  });

  // How many open views currently want the system bars hidden (see setImmersiveMode below).
  let immersiveHolders = 0;

  const requestPermission = (permission: string) => native.requestPermissions({ permissions: [permission] });
  const sendGuestPacket = (packetType: string, body: unknown) =>
    native.sendInputGuestMessage({ message: JSON.stringify({ type: 'packet', packetType, body }) });
  const onPinPending = (eventName: string, cb: (connId: string, pin: string, remoteAddress: string, name: string) => void) =>
    on(eventName, parsePinPending, (p) => cb(p.connId, p.pin, p.remoteAddress, p.name ?? ''));
  const devices = (v: unknown) => obj(v).devices;
  const blocklist = (v: unknown) => list(obj(v).entries, parseBlockEntry, 'entries');
  const fsResult = (v: unknown) => obj(v).result;
  const ok = (v: unknown) => optBool(obj(v), 'result') ?? false;
  const granted = (v: unknown) => (v == null ? false : optBool(obj(v), 'granted') ?? false);
  const uris = (v: unknown) => (v == null ? [] : strings(obj(v).uris, 'uris'));

  return {
    isMobile: true,
    supports: supportsOf([
      'locationAccess', 'deviceApps', 'sharedFiles', 'immersiveMode', 'mouseRelay', 'joystickController',
      'remoteMicHost', 'remoteControlHost', 'vibrate',
    ]),

    // Identity & Discovery
    getIdentity: () => get('getIdentity', undefined, parseLocalIdentity),
    getVisibility: () => get('getVisibility', undefined, (v) => parseEnabled(v).enabled),
    setVisibility: (enabled) => native.setVisibility({ enabled }),
    getDiscoveredDevices: () => get('getDiscoveredDevices', undefined, (v) => list(devices(v), parseDiscoveredDevice, 'devices')),
    onDeviceDiscovered: (cb) => on('deviceDiscovered', parseDiscoveredDevice, cb),
    onDeviceExpired: (cb) => on('deviceExpired', byDeviceId, cb),
    connectTo: (host) => {
      const [ip, portStr] = host.split(':');
      const port = portStr ? parseInt(portStr, 10) : undefined;
      return native.connectTo({ host: ip, port });
    },

    // Pairing
    requestPairing: (deviceId) => get('requestPairing', { deviceId }, (v) => optStr(obj(v), 'verificationKey') ?? null),
    requestPairingByIp: (ip, proof) =>
      get('requestPairingByIp', { ip, fingerprint: proof?.fingerprint, token: proof?.token }, (v) => {
        const o = obj(v);
        const pin = optStr(o, 'pin');
        return pin ? { pin, deviceId: str(o, 'deviceId'), verified: optBool(o, 'verified') ?? false } : null;
      }),
    openPairingWindow: () => get('openPairingWindow', {}, parsePairingProof),
    openGuestQr: (port) => get('openGuestQr', { port }, parsePairingProof),
    refreshGuestQr: (port) => get('refreshGuestQr', { port }, (v) => (v == null ? null : optStr(obj(v), 'token') ?? null)),
    closeGuestQr: (port) => run('closeGuestQr', { port }),
    rememberGuestScan: (addresses, fingerprint, token) => run('rememberGuestScan', { addresses, fingerprint, token }),
    refreshPairingToken: () => get('refreshPairingToken', {}, (v) => (v == null ? null : optStr(obj(v), 'token') ?? null)),
    closePairingWindow: () => run('closePairingWindow', {}),
    acceptPairing: (deviceId) => native.acceptPairing({ deviceId }),
    cancelPairing: (deviceId) => native.cancelPairing({ deviceId }),
    rejectPairing: (deviceId, shouldBlock, deviceName, deviceType) =>
      native.rejectPairing({ deviceId, shouldBlock, deviceName, deviceType }),
    unpair: (deviceId) => native.unpair({ deviceId }),
    exitPool: () => native.exitPool(),

    // Blocklist (LinkBlocklist.java)
    getBlocklist: () => get('getBlocklist', undefined, blocklist),
    blockDevice: (id, label, type) => get('blockDevice', { id, label, type }, blocklist),
    unblockDevice: (id) => get('unblockDevice', { id }, blocklist),

    // Device Actions
    sendFindMyDevice: (deviceId) => native.sendFindMyDevice({ deviceId }),
    sendStopRinging: (deviceId) => native.stopFindMyDevice({ deviceId }),
    stopRingingLocal: () => native.stopFindMyDevice(),
    requestDeviceLocation: (deviceId) => native.requestDeviceLocation({ deviceId }),
    getLocationAccess: () => get('getLocationAccess', undefined, parseLocationAccess),
    refreshLocationAccess: () => native.refreshLocationAccess(),
    renameDevice: (newName) => get('renameDevice', { name: newName }, (v) => str(obj(v), 'name')),
    sendLockRequest: (deviceId, setLocked) => native.sendLockRequest({ deviceId, setLocked }),
    sendLockStatusRequest: (deviceId) => native.sendLockQuery({ deviceId }),
    sendFlashlightToggle: (deviceId, enabled) => native.sendFlashlightToggle({ deviceId, enabled }),
    sendDndSet: (deviceId, enabled) => native.sendDndSet({ deviceId, enabled }),

    // Volume & MPRIS
    sendSetVolume: (deviceId, sinkName, volume) => native.sendSetVolume({ deviceId, name: sinkName, volume }),
    sendSetMute: (deviceId, sinkName, muted) => native.sendSetMute({ deviceId, name: sinkName, muted }),
    sendMprisAction: (deviceId, player, action) => native.sendMprisAction({ deviceId, player, action }),

    // Speed test and commands. The phone has no whitelist of its own (these are stubs), but it can view and
    // trigger a paired desktop's.
    runSpeedTest: (deviceId) => get('runSpeedTest', { deviceId }, parseSpeedTest),
    pickCommandFile: () => Promise.resolve(null),
    getCommands: () => Promise.resolve({}),
    setCommand: () => Promise.resolve({}),
    removeCommand: () => Promise.resolve({}),
    sendRunCommandTrigger: (deviceId, key) => native.triggerCommand({ deviceId, key }),
    // Replies go from a PC to the phone that posted the notification; the phone never mirrors a PC's.
    sendNotificationReply: done,

    // Desktop-only settings; stubs here.
    getPauseMusicEnabled: () => Promise.resolve(false),
    setPauseMusicEnabled: done,
    getScreensaverInhibitEnabled: () => Promise.resolve(false),
    setScreensaverInhibitEnabled: done,
    getInternetConnect: () => get('getInternetConnect', undefined, parseInternetConnect),
    setInternetConnect: (enabled) => run('setInternetConnect', { enabled }),
    setInternetServer: (server) => run('setInternetServer', { server }),
    getRemoteTailscaleEnabled: () => get('getRemoteTailscale', undefined, (v) => parseEnabled(v).enabled),
    setRemoteTailscaleEnabled: (enabled) => run('setRemoteTailscale', { enabled }),
    getTailscaleStatus: () => get('getTailscaleStatus', undefined, parseTailscaleStatus),
    // On the phone, "Start with the phone": Link's core starts in the background after a reboot.
    getOpenAtLogin: () => get('getStartAtBoot', undefined, (v) => parseEnabled(v).enabled),
    setOpenAtLogin: (enabled) => run('setStartAtBoot', { enabled }),

    // Android permissions and system settings. checkPermissions and requestPermissions are Tauri's own plugin
    // commands (src-tauri/src/mobile.rs), not @LinkMethods.
    checkPermissions: () => get('checkPermissions', undefined, parseRuntimePermissions),
    requestPermissions: requestPermission,
    requestMobilePermission: requestPermission,
    checkNotificationAccess: () => get('checkNotificationAccess', undefined, parseEnabled),
    requestNotificationAccess: () => native.requestNotificationAccess(),
    checkAllFilesAccess: () => get('checkAllFilesAccess', undefined, parseEnabled),
    requestAllFilesAccess: () => native.requestAllFilesAccess(),
    checkDndPermission: () => get('checkDndPermission', undefined, parseGranted),
    requestDndPermission: () => native.requestDndPermission(),
    isBatteryOptimizationIgnored: () => get('isBatteryOptimizationIgnored', undefined, parseBatteryOptimization),
    requestIgnoreBatteryOptimizations: () => native.requestIgnoreBatteryOptimizations(),
    checkAccessibility: () => get('checkAccessibility', undefined, parseEnabled),
    requestAccessibility: () => native.requestAccessibility(),
    checkOverlayPermission: () => get('checkOverlayPermission', undefined, parseEnabled),
    requestOverlayPermission: () => native.requestOverlayPermission(),

    // Back at the root moves the task to the background rather than finishing it, as Android apps normally do
    // (see the 'linkHardwareBack' listener in App.tsx).
    minimizeApp: () => native.minimizeApp(),

    // Input Relays
    sendRemoteInput: (deviceId, text, specialKey) => native.sendRemoteInput({ deviceId, text, specialKey }),
    sendPresenterMove: (deviceId, dx, dy) => native.sendPresenterMove({ deviceId, dx, dy }),
    cycleTargetDisplay: (deviceId) => native.cycleTargetDisplay({ deviceId }),
    sendPresenterStop: (deviceId) => native.sendPresenterStop({ deviceId }),
    sendSpecialKey: (deviceId, key) => native.sendSpecialKey({ deviceId, specialKey: key }),
    // The apps on another Android device (a TV), for the remote's app buttons.
    requestDeviceApps: (deviceId) => native.requestDeviceApps({ deviceId }),
    launchDeviceApp: (deviceId, packageName) => native.launchDeviceApp({ deviceId, packageName }),
    onDeviceAppsReceived: (cb) =>
      on('deviceAppsReceived', fromDevice((o) => parseDeviceApps(json(o.appsJson ?? '[]', 'appsJson'))), (e) => cb(e.deviceId, e.value)),
    sendMouseMove: (deviceId, dx, dy) => native.sendMouseMove({ deviceId, dx, dy }),
    sendMouseScroll: (deviceId, dx, dy) => native.sendMouseScroll({ deviceId, dx, dy }),
    sendMouseClick: (deviceId, clickType) => native.sendMouseClick({ deviceId, clickType }),
    sendMouseDrag: (deviceId, hold) => native.sendMouseDrag({ deviceId, hold }),
    sendDigitizerSession: (deviceId, action, w, h) =>
      native.sendDigitizerSession({ deviceId, action, width: w, height: h, resolutionX: 100, resolutionY: 100 }),
    sendDigitizerEvent: (deviceId, payload) => native.sendDigitizerEvent({ deviceId, ...payload }),
    sendDigitizerAction: (deviceId, action) => native.sendDigitizerAction({ deviceId, action }),
    // Joystick sessions are addressed by the typed or scanned host IP, not a device id
    // (see src-tauri/src/core/joystick.rs).
    sendJoystickHello: (host, name) => native.sendJoystickHello({ host, name }),
    sendJoystickBye: (host) => native.sendJoystickBye({ host }),
    // About 60Hz over UDP to the input relay (port 1717).
    sendJoystickState: (host, lx, ly, rx, ry, lt, rt, buttons) =>
      native.sendJoystickState({ host, lx, ly, rx, ry, lt, rt, buttons }),

    // Joystick host
    startJoystickHost: () => native.startJoystickHost(),
    stopJoystickHost: () => native.stopJoystickHost(),
    getJoystickStatus: () => get('getJoystickStatus', undefined, parseJoystickStatus),
    checkJoystickDriver: () => get('checkJoystickDriver', undefined, parseJoystickStatus),
    requestShizukuPermission: () => native.requestShizukuPermission(),
    acceptJoystickGuest: (connId) => native.acceptJoystickGuest({ connId }),
    rejectJoystickGuest: (connId) => native.rejectJoystickGuest({ connId }),
    blockJoystickGuest: (connId) => native.blockJoystickGuest({ connId }),
    // A phone host drops a controller by address (kickJoystickController); the per-connection kick and the
    // controller blocklist are the desktop host's.
    kickJoystickGuest: done,
    kickJoystickController: (ip) => native.kickJoystickController({ ip }),
    blockJoystickController: done,

    onJoystickHelloAck: (cb) =>
      on('joystickHelloAck', (v) => {
        const o = obj(v);
        return { ok: optBool(o, 'ok') ?? false, padIndex: optNum(o, 'padIndex') ?? null, error: optStr(o, 'error') || null };
      }, (a) => cb(a.ok, a.padIndex, a.error)),
    onJoystickPinRequired: (cb) => on('joystickPinRequired', byPin, cb),
    // Heartbeat and forced disconnect, used by JoystickOverlay.tsx to close a dead session.
    onJoystickPing: (cb) => on('joystickPing', ignore, () => cb()),
    onJoystickForcedDisconnect: (cb) => on('joystickForcedDisconnect', optStrField('reason'), (reason) => cb(reason || 'disconnected')),
    onJoystickDriverStatus: (cb) => on('joystickDriverStatus', parseDriverStatus, (s) => cb(s.status, s.error)),
    onJoystickRosterChanged: (cb) => on('joystickRosterChanged', ignore, () => cb()),
    onJoystickGuestPinPending: (cb) => onPinPending('joystickGuestPinPending', cb),
    // Input guest sessions (presenter, touchpad, remote control)
    startInputGuestHost: () => native.startInputGuestHost(),
    stopInputGuestHost: () => native.stopInputGuestHost(),
    getInputGuestStatus: () => get('getInputGuestStatus', undefined, parseInputGuestStatus),
    acceptInputGuest: (connId) => native.acceptInputGuest({ connId }),
    rejectInputGuest: (connId) => native.rejectInputGuest({ connId }),
    blockInputGuest: (connId) => native.blockInputGuest({ connId }),
    kickInputGuest: (ip) => native.kickInputGuest({ ip }),
    joinInputGuest: (host, name, mode) => native.joinInputGuest({ host, name, mode }),
    leaveInputGuest: () => native.leaveInputGuest(),
    onInputGuestPinPending: (cb) =>
      on('inputGuestPinPending', parsePinPending, (p) => cb(p.connId, p.pin, p.remoteAddress, p.name ?? '', p.mode ?? 'touchpad')),
    onInputGuestPinRequired: (cb) => on('inputGuestPinRequired', byPin, cb),
    onInputGuestAdmitted: (cb) => on('inputGuestAdmitted', parseInputGuestAdmitted, (a) => cb(a.mode, a.host, a.hostDeviceType)),
    // LinkInputGuests.java puts the reason of both in `error`.
    onInputGuestClosed: (cb) => on('inputGuestClosed', optStrField('error'), (error) => cb(error || 'disconnected')),
    onInputGuestError: (cb) => on('inputGuestError', optStrField('error'), (error) => cb(error || t('common.err.connectFailed'))),
    onInputGuestRosterChanged: (cb) => on('inputGuestRosterChanged', ignore, () => cb()),
    vibrate: (amplitude, durationMs) => native.vibrate({ amplitude, durationMs }),

    // Stored natively (LinkDevicePermissions.java) so native code can enforce them.
    getPermissions: () => get('getPermissions', undefined, parseDevicePermissions),
    setPermissions: (permissions) => native.setPermissions(permissions).then(() => true),
    getPermissionSetupPending: () => get('getPermissionSetupPending', undefined, (v) => strings(obj(v).deviceIds, 'deviceIds')),
    completePermissionSetup: (deviceId) => run('completePermissionSetup', { deviceId }),
    onPermissionSetupNeeded: (cb) => on('permissionSetupNeeded', byDeviceId, cb),
    getTrustedDevices: () => get('getTrustedDevices', undefined, (v) => list(devices(v), parseTrustedDevice, 'devices')),
    getConnectedDevices: () => get('getConnectedDevices', undefined, (v) => list(devices(v), parseConnectedDevice, 'devices')),
    resyncDevices: () => native.resyncDevices(),
    openAppSettings: () => native.openAppSettings(),
    renameTrustedDevice: (deviceId, newName) => native.renameTrustedDevice({ deviceId, name: newName }),
    // Several full-screen views can be open at once (the viewer and its keyboard, for example), and each asks on
    // open and lets go on close. The bars return only when the last one lets go.
    setImmersiveMode: (enabled) => {
      immersiveHolders = Math.max(0, immersiveHolders + (enabled ? 1 : -1));
      return native.setImmersiveMode({ enabled: immersiveHolders > 0 });
    },
    setSystemGestureExclusion: (enabled) => native.setSystemGestureExclusion({ enabled }),

    // Event listeners
    onDeviceConnected: (cb) => on('deviceConnected', parseConnectedDevice, (device) => cb(device, device.trusted)),
    onDeviceDisconnected: (cb) => on('deviceDisconnected', byDeviceId, cb),
    onIncomingPairRequest: (cb) =>
      on('incomingPairRequest', parseIncomingPairRequest, (r) => cb(r.deviceId, r.deviceName, r.deviceType, r.verificationKey, r.viaQr)),
    onPairingBlocked: (cb) => on('pairingBlocked', strField('deviceName'), cb),
    onPairingTokenRenewed: (cb) => on('pairingTokenRenewed', strField('token'), cb),
    getSystemInsets: () => get('getSystemInsets', undefined, parseSystemInsets),
    onSystemInsets: (cb) => on('systemInsets', parseSystemInsets, cb),
    // The native side only says the network changed; the addresses are read once, here.
    onLocalIdentityUpdated: (cb) =>
      on('localAddressesChanged', ignore, () => {
        get('getIdentity', undefined, parseLocalIdentity).then(cb).catch(() => {});
      }),
    onPairingSuccessful: (cb) => on('pairingSuccessful', byDeviceId, cb),
    onPairingFailed: (cb) => on('pairingFailed', parsePairingFailed, (f) => cb(f.deviceId, f.reason, f.code)),
    onUnpaired: (cb) => on('unpaired', byDeviceId, cb),
    onTrustMismatch: (cb) => on('trustMismatch', byDeviceId, cb),
    onTrustListUpdated: (cb) => on('trustListUpdated', ignore, () => cb()),
    // The phone's own clipboard sync needs no UI.
    onClipboardReceived: noopUnsub,
    onBatteryReceived: (cb) => on('batteryReceived', fromDevice(parseBattery), (e) => cb(e.deviceId, e.value.isCharging, e.value.currentCharge)),
    onFindMyDeviceTriggered: (cb) => on('findMyDeviceTriggered', byDeviceId, cb),
    onFindMyDeviceStopped: (cb) => on('findMyDeviceStopped', byDeviceId, cb),
    onLocationReceived: (cb) =>
      on('locationReceived', fromDevice((o) => parseLocation(json(o.body, 'body'))), (e) => cb(e.deviceId, e.value)),
    onInputKicked: (cb) => on('inputKicked', byDeviceId, cb),
    onLockStateReceived: (cb) => on('lockStateReceived', fromDevice((o) => optBool(o, 'isLocked') ?? false), (e) => cb(e.deviceId, e.value)),
    onLockResultReceived: (cb) => on('lockResultReceived', fromDevice((o) => optBool(o, 'success') ?? false), (e) => cb(e.deviceId, e.value)),
    // A PC mirrors a phone's notifications; the phone posts its own.
    onNotificationReceived: noopUnsub,
    onNotificationCancelled: noopUnsub,
    onSystemVolumeReceived: (cb) =>
      on('systemVolumeReceived', fromDevice((o) => ({ sinkList: parseVolumeSinks(o.sinks, 'sinks') })), (e) => cb(e.deviceId, e.value)),
    onFlashlightStateReceived: (cb) =>
      on('flashlightStateReceived', fromDevice((o) => optBool(o, 'enabled') ?? false), (e) => cb(e.deviceId, e.value)),
    onDndStateReceived: (cb) =>
      on('dndStateReceived', fromDevice((o) => ({ enabled: optBool(o, 'enabled') ?? false, granted: optBool(o, 'granted') ?? true })), (e) =>
        cb(e.deviceId, e.value.enabled, e.value.granted)),
    // Mobile-to-mobile presenter: a peer drives this device's pointer-dot overlay (see PresenterDotOverlay.tsx).
    onPresenterPositionReceived: (cb) =>
      on('presenterPositionReceived', fromDevice((o) => ({ dx: optNum(o, 'dx') ?? 0, dy: optNum(o, 'dy') ?? 0, stop: optBool(o, 'stop') ?? false })), (e) =>
        cb(e.deviceId, e.value.dx, e.value.dy, e.value.stop)),
    // LinkMediaVolume.java leaves `state` out when the peer's body did not parse; that report is dropped.
    onMprisStateReceived: (cb) => on('mprisStateReceived', fromDevice((o) => parseMpris(o.state)), (e) => cb(e.deviceId, e.value)),
    onPeerCapabilitiesReceived: (cb) =>
      on('peerCapabilitiesReceived', fromDevice((o) => strings(o.capabilities, 'capabilities')), (e) => cb(e.deviceId, e.value)),
    onSpeedTestProgress: (cb) => on('speedTestProgress', parseSpeedTestProgress, (p) => cb(p.deviceId, p.message)),
    onCommandListReceived: (cb) =>
      on('commandListReceived', fromDevice((o) => parseCommandList(json(o.commands, 'commands'))), (e) => cb(e.deviceId, e.value)),
    onDeviceRenamed: (cb) => on('deviceRenamed', parseDeviceRenamed, (r) => cb(r.deviceId, r.newName)),
    onOwnDeviceRenamed: (cb) => on('ownDeviceRenamed', strField('newName'), cb),

    // Audio Sink. Android hosts through AudioPlaybackCaptureConfiguration and MediaProjection (API 29+, see
    // LinkAudioCapture.java and LinkAudioSinkServer.java); startAudioSink() handles the RECORD_AUDIO and
    // MediaProjection prompts natively and resolves once the user responds.
    // The phone captures what it plays; there is no output device to choose.
    getAudioSinkDevices: () => Promise.resolve([]),
    switchAudioSinkDevice: done,
    startAudioSink: () => get('startAudioSink', undefined, parseStartResult),
    setAudioSinkMuted: (muted) => native.setAudioSinkMuted({ muted }),
    kickAudioSinkListener: (connId) => native.kickAudioSinkListener({ connId }),
    blockAudioSinkListener: (connId) => native.blockAudioSinkListener({ connId }),
    getAudioSinkListeners: () => get('getAudioSinkListeners', undefined, (v) => list(obj(v).listeners, parseAudioListener, 'listeners')),
    // AudioSinkTab.tsx reads this on mount to restore an active hosting or listening session.
    getAudioSinkStatus: () => get('getAudioSinkStatus', undefined, parseAudioSinkStatus),
    endAudioSink: () => native.endAudioSink(),

    joinAudioSinkGuest: (host) => native.joinAudioSinkGuest({ host }),
    joinAudioSinkPaired: (host, token) => native.joinAudioSinkPaired({ host, token }),
    acceptAudioSinkGuest: (connId) => native.acceptAudioSinkGuest({ connId }),
    rejectAudioSinkGuest: (connId) => native.rejectAudioSinkGuest({ connId }),
    blockAudioSinkGuest: (connId) => native.blockAudioSinkGuest({ connId }),
    leaveAudioSink: () => native.leaveAudioSink(),
    queryAudioSinkSessions: () => native.queryAudioSinkSessions(),
    // Android plays through a native AudioTrack, so volume is set natively (LinkAudioSinkClient.setVolume()).
    setAudioSinkListenerVolume: (volume) => native.setAudioSinkListenerVolume({ volume }),

    onAudioSinkListenerJoined: (cb) => on('audioSinkListenerJoined', parseListenerJoined, (l) => cb(l.id, l.label)),
    onAudioSinkListenerLeft: (cb) => on('audioSinkListenerLeft', byConnId, cb),
    onAudioSinkGuestPinPending: (cb) => onPinPending('audioSinkGuestPinPending', cb),
    onAudioSinkPairedSessionStarted: (cb) =>
      on('audioSinkPairedSessionStarted', fromDevice((o) => ({ token: str(o, 'token'), host: str(o, 'host') })), (e) =>
        cb(e.deviceId, e.value.token, e.value.host)),
    onAudioSinkPairedSessionEnded: (cb) => on('audioSinkPairedSessionEnded', byDeviceId, cb),
    onAudioSinkStats: (cb) => on('audioSinkStats', parseAudioSinkStats, cb),
    onAudioSinkAdmitted: (cb) => on('audioSinkAdmitted', optStrField('hostName'), (name) => cb(name ?? '')),
    onAudioSinkHostMuted: (cb) => on('audioSinkHostMuted', parseMuted, cb),
    onAudioSinkEnded: (cb) => on('audioSinkEnded', ignore, () => cb()),
    // The phone stops hosting only from its own UI, which already knows.
    onAudioSinkStopped: noopUnsub,
    onAudioSinkClosed: (cb) => on('audioSinkClosed', byReason, cb),
    onAudioSinkError: (cb) => on('audioSinkError', byMessage, cb),
    onAudioSinkPinComputed: (cb) => on('audioSinkPinComputed', byPin, cb),

    // Remote Mic. The phone only hosts (a PC listens), so the listener side is stubbed: empty lists, no-ops, and
    // events that never fire.
    startRemoteMic: () => get('startRemoteMic', undefined, parseStartResult),
    setRemoteMicMuted: (muted) => native.setRemoteMicMuted({ muted }),
    kickRemoteMicListener: (connId) => native.kickRemoteMicListener({ connId }),
    blockRemoteMicListener: (connId) => native.blockRemoteMicListener({ connId }),
    acceptRemoteMicGuest: (connId) => native.acceptRemoteMicGuest({ connId }),
    rejectRemoteMicGuest: (connId) => native.rejectRemoteMicGuest({ connId }),
    blockRemoteMicGuest: (connId) => native.blockRemoteMicGuest({ connId }),
    getRemoteMicListeners: () => get('getRemoteMicListeners', undefined, (v) => list(obj(v).listeners, parseAudioListener, 'listeners')),
    // RemoteMicTab.tsx reads this on mount to restore an active hosting session.
    getRemoteMicStatus: () => get('getRemoteMicStatus', undefined, parseRemoteMicStatus),
    endRemoteMic: () => native.endRemoteMic(),
    queryRemoteMicSessions: done,
    joinRemoteMicPaired: done,
    joinRemoteMicGuest: done,
    leaveRemoteMic: done,
    getAudioOutputDevices: () => Promise.resolve([]),
    setRemoteMicOutputDevice: done,
    setRemoteMicVolume: done,
    onRemoteMicGuestPinPending: (cb) => onPinPending('remoteMicGuestPinPending', cb),
    onRemoteMicListenerJoined: (cb) => on('remoteMicListenerJoined', parseListenerJoined, (l) => cb(l.id, l.label)),
    onRemoteMicListenerLeft: (cb) => on('remoteMicListenerLeft', byConnId, cb),
    onRemoteMicError: (cb) => on('remoteMicError', byMessage, cb),
    onRemoteMicPairedSessionStarted: noopUnsub,
    onRemoteMicPairedSessionEnded: noopUnsub,
    onRemoteMicPinComputed: noopUnsub,
    onRemoteMicAdmitted: noopUnsub,
    onRemoteMicEnded: noopUnsub,
    onRemoteMicClosed: noopUnsub,

    // Walkie Talkie: a signalling relay only; the session logic and WebRTC audio live in WalkieTalkieTab.tsx.
    // wry's RustWebChromeClient grants RECORD_AUDIO for getUserMedia, so no native audio code is involved.
    // Bodies travel to and from the plugin as JSON strings.
    sendWalkieTalkieSignal: (deviceId, type, body) =>
      native.sendWalkieTalkieSignal({ deviceId, type, body: JSON.stringify(body || {}) }),
    broadcastWalkieTalkieSignal: (type, body) => native.broadcastWalkieTalkieSignal({ type, body: JSON.stringify(body || {}) }),
    onWalkieTalkieSignal: (cb) =>
      on('walkieTalkieSignal', fromDevice((o) => ({ type: str(o, 'type'), body: parseWalkieTalkieBody(o.body) })), (e) =>
        cb(e.deviceId, e.value.type, e.value.body)),

    // Host side: unpaired guests joining by IP and PIN
    startWalkieTalkieGuestListener: () => native.startWalkieTalkieGuestListener(),
    stopWalkieTalkieGuestListener: () => native.stopWalkieTalkieGuestListener(),
    acceptWalkieTalkieGuest: (connId) => native.acceptWalkieTalkieGuest({ connId }),
    rejectWalkieTalkieGuest: (connId) => native.rejectWalkieTalkieGuest({ connId }),
    kickWalkieTalkieGuest: (connId) => native.kickWalkieTalkieGuest({ connId }),
    blockWalkieTalkieGuest: (connId) => native.blockWalkieTalkieGuest({ connId }),
    blockWalkieTalkieMember: (deviceId, label) => native.blockWalkieTalkieMember({ deviceId, label }),
    sendWalkieTalkieGuestSignal: (connId, type, body) =>
      native.sendWalkieTalkieGuestSignal({ connId, type, body: JSON.stringify(body || {}) }),
    onWalkieTalkieGuestPinPending: (cb) => onPinPending('walkieTalkieGuestPinPending', cb),
    onWalkieTalkieGuestJoined: (cb) =>
      on('walkieTalkieGuestJoined', (v) => {
        const o = obj(v);
        return { connId: str(o, 'connId'), remoteAddress: str(o, 'remoteAddress'), deviceName: optStr(o, 'deviceName') ?? '' };
      }, (g) => cb(g.connId, g.remoteAddress, g.deviceName)),
    onWalkieTalkieGuestSignal: (cb) =>
      on('walkieTalkieGuestSignal', (v) => {
        const o = obj(v);
        return { connId: str(o, 'connId'), type: str(o, 'type'), body: parseWalkieTalkieBody(o.body) };
      }, (s) => cb(s.connId, s.type, s.body)),
    onWalkieTalkieGuestLeft: (cb) => on('walkieTalkieGuestLeft', byConnId, cb),

    // Guest side: joining another device's session by IP
    joinWalkieTalkieGuest: (host) => native.joinWalkieTalkieGuest({ host }),
    leaveWalkieTalkieGuest: () => native.leaveWalkieTalkieGuest(),
    sendWalkieTalkieGuestMessage: (type, body) => native.sendWalkieTalkieGuestMessage({ type, body: JSON.stringify(body || {}) }),
    onWalkieTalkieGuestPinComputed: (cb) => on('walkieTalkieGuestPinComputed', byPin, cb),
    onWalkieTalkieHostSignal: (cb) => on('walkieTalkieHostSignal', parseWalkieTalkieHostSignal, (s) => cb(s.type, s.body)),
    onWalkieTalkieHostEnded: (cb) => on('walkieTalkieHostEnded', optStrField('reason'), cb),
    onWalkieTalkieHostClosed: (cb) => on('walkieTalkieHostClosed', byReason, cb),
    onWalkieTalkieHostError: (cb) => on('walkieTalkieHostError', byMessage, cb),

    // File Transfer (one-off transfers with unpaired devices). pickPortalFiles() uses ACTION_OPEN_DOCUMENT and
    // returns content:// URIs instead of paths; FileTransferTab.tsx treats them as opaque strings. Android has no
    // save-directory picker (see LinkFileTransferServer.java), so pickPortalSaveDir answers "none chosen".
    pickPortalFiles: () => get('pickPortalFiles', undefined, uris),
    pickPortalSaveDir: () => Promise.resolve(null),
    startPortalReceive: (webMode) => get('startPortalReceive', { webMode: !!webMode }, parseStartResult),
    acceptPortalGuest: (connId) => native.acceptPortalGuest({ connId }),
    rejectPortalGuest: (connId) => native.rejectPortalGuest({ connId }),
    blockPortalGuest: (connId) => native.blockPortalGuest({ connId }),
    // Holding a guest while a save folder is picked is the desktop's; the phone saves to Downloads.
    holdPortalGuest: done,
    endPortalReceive: () => native.endPortalReceive(),
    disconnectPortalConnection: (connId) => native.disconnectPortalConnection({ connId }),
    joinPortalGuest: (host, files) => native.joinPortalGuest({ host, uris: files }),
    setPortalDownloads: (files) => native.setPortalDownloads({ files }),
    requestPortalDownload: (fileId, saveDir) => native.requestPortalDownload({ fileId, saveDir }),
    leavePortalSend: () => native.leavePortalSend(),
    getPortalStatus: () => get('getPortalStatus', undefined, parsePortalStatus),
    // Files shared to "File Transfer (Link)" from another app's share sheet. They arrive as content:// URIs, the
    // same opaque strings pickPortalFiles() returns, and are staged in the File Transfer tool like picked files.
    takePendingSharedFiles: () => get('takePendingSharedFiles', undefined, uris),
    onSharedFiles: (cb) => on('sharedFiles', ignore, () => cb()),

    onPortalGuestPinPending: (cb) => onPinPending('portalGuestPinPending', cb),
    onPortalConnectionAdmitted: (cb) => on('portalConnectionAdmitted', parsePortalConnectionAdmitted, (c) => cb(c.connId, c.deviceName)),
    onPortalConnectionClosed: (cb) => on('portalConnectionClosed', byConnId, cb),
    onPortalPeerFilesChanged: (cb) => on('portalPeerFilesChanged', parsePortalPeerFiles, cb),
    onPortalFileStarted: (cb) =>
      on('portalFileStarted', (v) => {
        const o = obj(v);
        return { fileIndex: num(o, 'fileIndex'), fileCount: num(o, 'fileCount'), name: str(o, 'name') };
      }, (f) => cb(f.fileIndex, f.fileCount, f.name)),
    onPortalTransferStarted: (cb) => on('portalTransferStarted', parsePortalTransferStarted, (t) => cb(t.connId, t.name, t.size)),
    onPortalTransferProgress: (cb) => on('portalTransferProgress', parsePortalTransferProgress, (p) => cb(p.connId, p.received, p.size)),
    onPortalTransferComplete: (cb) => on('portalTransferComplete', parsePortalTransferComplete, (c) => cb(c.connId, c.destPath)),
    onPortalPinComputed: (cb) => on('portalPinComputed', byPin, cb),
    onPortalAdmitted: (cb) => on('portalAdmitted', optStrField('deviceName'), cb),
    onPortalSendProgress: (cb) => on('portalSendProgress', parsePortalSendProgress, (p) => cb(p.sent, p.total)),
    onPortalSendComplete: (cb) => on('portalSendComplete', ignore, () => cb()),
    onPortalEnded: (cb) => on('portalEnded', ignore, () => cb()),
    onPortalClosed: (cb) => on('portalClosed', byReason, cb),
    onPortalError: (cb) => on('portalError', byMessage, cb),
    // The web receiver stopped itself after its idle timeout.
    onPortalStopped: (cb) => on('portalStopped', parsePortalStopped, cb),
    onAppResumed: (cb) => on('appResumed', ignore, () => cb()),

    // Windows-only features (drive letters, the virtual webcam, the H.264 component, receiving a camera in Rust).
    // Status calls answer "not available" and the actions that need them reject with UnsupportedError.
    getDeviceMountConfig: () => Promise.resolve({ preferredDriveLetter: '', occupiedLetters: [], letters: [] }),
    vcamStatus: () => Promise.resolve({ supported: false, available: false, registered: false, active: false, connected: false }),
    vcamStart: () => unsupported('virtualCamera', t('common.unsupported.vcam')),
    vcamStop: done,
    vcamOpen: () => unsupported('virtualCamera', t('common.unsupported.vcam')),
    vcamConnected: () => Promise.resolve(false),
    vcamLog: done,
    h264Status: () => Promise.resolve({ supported: false, installed: false }),
    h264Install: () => unsupported('h264', t('common.unsupported.h264')),
    onH264ComponentNeeded: noopUnsub,
    requestH264Component: done,
    vcamNativeStart: () => unsupported('virtualCamera', t('common.unsupported.vcamNative')),
    vcamNativeStop: done,
    vcamNativeStatus: () => Promise.resolve({ available: false, offered: false, live: false, error: null }),
    vcamNativeConfig: done,
    cameraPreviewFrame: () => Promise.resolve(new ArrayBuffer(0)),
    setDeviceMountLetter: () => Promise.resolve({ success: false }),
    onDeviceMountChanged: noopUnsub,
    // The recent-photos strip and paired-device share offers are
    // the desktop's; the phone never shows them.
    getRecentPhotos: () => unsupported('recentPhotos', t('common.unsupported.recentPhotos')),
    getPhotoThumbnail: () => unsupported('recentPhotos', t('common.unsupported.recentPhotos')),
    copyPhotoToClipboard: () => unsupported('recentPhotos', t('common.unsupported.recentPhotos')),
    acceptShare: done,
    rejectShare: done,
    sendFiles: () => unsupported('shareOffers', t('common.unsupported.sendFiles')),
    onShareOffer: noopUnsub,
    onShareOfferClosed: noopUnsub,
    onShareStatus: noopUnsub,

    // File explorer
    fsListRoots: (deviceId) => get('fsListRoots', { deviceId }, (v) => list(fsResult(v), parseFsRoot, 'roots')),
    fsReaddir: (deviceId, path, offset = 0, limit = 0) =>
      get('fsReaddir', { deviceId, path, offset, limit }, (v) => ({
        entries: list(fsResult(v), parseFsEntry, 'files'),
        hasMore: optBool(obj(v), 'hasMore') ?? false,
      })),
    fsThumbnail: (deviceId, path, size, mtime, max) => get('fsThumbnail', { deviceId, path, size, mtime, ...(max ? { max } : {}) }, (v) => str(obj(v), 'dataUrl')),
    fsStat: (deviceId, path) => get('fsStat', { deviceId, path }, (v) => parseFsEntry(fsResult(v))),
    // Reading file bytes into the page is the desktop's (its viewer); the phone streams through fsGetStreamUrl.
    fsRead: () => Promise.resolve(''),
    fsCreateDirectory: (deviceId, path) => get('fsCreateDirectory', { deviceId, path }, ok),
    fsDelete: (deviceId, path) => get('fsDelete', { deviceId, path }, ok),
    fsRename: (deviceId, path, newPath) => get('fsRename', { deviceId, path, newPath }, ok),
    // Android's scoped storage has no equivalent of the desktop save path, so localPath is unused and
    // LinkPlugin.downloadFsFile picks the destination.
    fsDownloadFile: (deviceId, remotePath) => native.fsDownloadFile({ deviceId, remotePath }).then(() => true),
    // No save dialogs on Android. These resolve non-null so the explorer's cancel check does not fire; the values
    // are ignored by fsDownloadFile.
    fsPickSavePath: (defaultName) => Promise.resolve(defaultName),
    fsPickSaveDirectory: () => Promise.resolve('Link/Downloads'),
    // Drive letters are a Windows feature.
    fsMountDevice: () => Promise.resolve(true),
    fsUnmountDevice: () => Promise.resolve(true),
    fsUploadItem: (deviceId, localPath, remoteParentPath) =>
      native.fsUploadItem({ deviceId, localPath, remoteParentPath }).then(() => true),
    // content:// URIs, treated as opaque strings like pickPortalFiles(); a cancelled pick answers {}.
    fsPickUploadItems: (mode) => get('fsPickUploadItems', { mode }, (v) => (v == null ? [] : strings(obj(v).paths, 'paths'))),
    fsCancelTransfer: (transferId) => native.fsCancelTransfer({ transferId }).then(() => true),
    // There is no drag and drop of local files into the phone's WebView.
    expandDroppedPaths: () => Promise.resolve([]),
    getPathForFile: () => '',
    fsGetStreamUrl: (deviceId, remotePath) => get('fsGetStreamUrl', { deviceId, remotePath }, (v) => optStr(obj(v), 'url') ?? ''),
    // ACTION_VIEW with an explicit MIME type always opens a player app, so there is no browser fallback to report.
    openExternal: (target) => native.openExternal({ url: target }).then(() => ({ method: 'player' as const })),
    fsOpenDocument: (deviceId, remotePath) => native.fsOpenDocument({ deviceId, remotePath }).then(() => true),
    onFsTransferProgress: (cb) => on('fsTransferProgress', parseFsTransferProgress, cb),

    // Remote control
    sendRemoteControlSignal: (deviceId, signal) => {
      if (deviceId !== GUEST_REMOTE_CONTROL_ID) return native.sendRemoteControlSignal({ deviceId, signal });
      if (signal.type === 'stop') return native.leaveInputGuest();
      // An unpaired host (PC or phone) takes the same WebRTC signalling over the guest socket.
      return sendGuestPacket('link.remotecontrol.signal', signal);
    },
    sendRemoteControlInput: (deviceId, input) =>
      deviceId === GUEST_REMOTE_CONTROL_ID
        ? sendGuestPacket('link.remotecontrol.input', input)
        : native.sendRemoteControlInput({ deviceId, input }),
    requestRemoteControlHost: (deviceId) => get('requestRemoteControlHost', { deviceId }, granted),
    requestCameraHost: (deviceId, facing) => get('requestCameraHost', { deviceId, facing }, granted),
    stopRemoteControlHost: () => native.stopRemoteControlHost(),
    onRemoteControlSignal: (cb) => {
      const unsubPaired = on('remoteControlSignalReceived', fromDevice((o) => parseRemoteControlSignal(o.signal)), (e) =>
        cb(e.deviceId, e.value));
      // A host reached as an unpaired guest sends its answers (offer, denied) over the guest socket.
      const unsubGuest = on('inputGuestMessage', (v) => {
        const message = obj(json(str(obj(v), 'message'), 'message'), 'message');
        return message.type === 'packet' && message.packetType === 'link.remotecontrol.signal'
          ? parseRemoteControlSignal(message.body)
          : false;
      }, (signal) => { if (signal) cb(GUEST_REMOTE_CONTROL_ID, signal); });
      return () => { unsubPaired(); unsubGuest(); };
    },
  };
}
