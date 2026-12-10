// The bridge: LinkApi over Tauri commands (src-tauri/src/commands/) and events, the same on every platform. What only
// some platforms have is behind has(feature), from the core's capability report (app_features).
import { toLinkError } from '../utils/errors';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import type { LinkApi, LinkFeature, LocalIdentity } from '../types/link';
import { GUEST_REMOTE_CONTROL_ID, IS_ANDROID } from '../utils/platform';
import {
  ignore, optStrField, parseLocalOutputs, parseAudioDevice, parseAudioListener, parseAudioSinkStatus, parseAudioSinkStopped, parseBattery,
  parseBlockEntry,
  parseBytes, parseCommandList, parseConnectedDevice, parseDeviceMountConfig, parseDevicePermissions,
  parseDeviceApps, parseDeviceRenamed, parseDiscoveredDevice, parseDriverStatus, parseEnabled, parseNativeScan,parseFsEntry, parseFsRoot, parseFsTransferProgress, parseInternetConnect,
  parseH264Status, parseIncomingPairRequest, parseInputGuestAdmitted, parseInputGuestStatus, parseJoystickStatus,
  parseListenerJoined, parseLocalIdentity, parseLocation, parseMpris, parseMuted, parseNotification,
  parseOpenExternal, parsePairingFailed, parsePairingProof, parsePeerPacket, parsePinPending, parsePortalFile,
  parsePortalConnectionAdmitted, parsePortalPeerFiles, parsePortalSendProgress, parsePortalStatus, parsePortalStopped,
  parsePortalTransferComplete, parsePortalTransferProgress, parsePortalTransferStarted, parseRecentPhoto,
  parseRemoteControlSignal, parseRemoteMicStatus, parseShareOffer, parseShareStatus, parseSpeedTest,
  parseSpeedTestProgress, parseStartResult, parseTailscaleStatus, parseTrustedDevice, parseVcamNativeStatus,
  parseVcamStatus, parseVolumeSinks, parseRuntimePermissions, parseGranted, parseBatteryOptimization, parseSystemInsets,
  parseLocationAccess, parseWalkieTalkieBody, parseWalkieTalkieHostSignal, strField, numField,
} from './payloads';
import { createTypedHub, done, supportsOf, unsupported } from './shared';
import {
  asBool, asNullableStr, asStr, guard, isObj, json, list, obj, optBool, optNum, optStr, reply, str, strings, tuple,
} from './validate';
import { t } from '../i18n';

type Body = Record<string, unknown>;
type PacketHandler = (deviceId: string, body: Body, type: string) => void;

/** A command whose reply is checked before the caller sees it. */
const parsePresenterPosition = (v: unknown) => {
  const o = obj(v);
  return { deviceId: str(o, 'deviceId'), dx: optNum(o, 'dx') ?? 0, dy: optNum(o, 'dy') ?? 0, stop: optBool(o, 'stop') ?? false };
};

// The sentence an UnsupportedError carries, by feature (common.unsupported.* in the translations).
const UNSUPPORTED_TEXT = {
  virtualCamera: 'common.unsupported.vcam',
  h264: 'common.unsupported.h264',
  recentPhotos: 'common.unsupported.recentPhotos',
} as const;
const unsupportedText = (feature: LinkFeature) =>
  t(feature in UNSUPPORTED_TEXT ? UNSUPPORTED_TEXT[feature as keyof typeof UNSUPPORTED_TEXT] : 'common.unsupported.generic');

function call<T>(cmd: string, args: Record<string, unknown> | undefined, parse: (v: unknown) => T, name = cmd): Promise<T> {
  // Commands reject with {code, message} (core/error.rs); callers get a LinkError.
  return invoke<unknown>(cmd, args).then(reply(name, parse), (err: unknown) => {
    throw toLinkError(err);
  });
}

const byDeviceId = strField('deviceId');
const byConnId = strField('connId');
const byPin = strField('pin');
const byReason = strField('reason');
const byMessage = strField('message');

export function createLink(features: readonly LinkFeature[] = []): LinkApi {
  const supports = supportsOf(features);
  // A call behind a feature this platform lacks never reaches the core (its command may not exist here): an action
  // rejects with UnsupportedError, a status read answers `off`.
  const has = <T,>(feature: LinkFeature, run: () => Promise<T>, off?: T): Promise<T> =>
    supports(feature) ? run() : off !== undefined ? Promise.resolve(off) : unsupported(feature, unsupportedText(feature));
  let immersiveHolders = 0;
  const requestPermission = (permission: string) => invoke('request_permissions', { permissions: [permission] });
  // The core cannot show Android's permission prompt, so a start that needs one asks first (a desktop answers at
  // once); a refusal reaches the core as permission_denied.
  const withPermission = async <T,>(permission: 'microphone' | 'camera', start: () => Promise<T>) => {
    await requestPermission(permission).catch(() => undefined);
    return start();
  };
  const on = createTypedHub((eventName, dispatch) => {
    const unlistenPromise = listen<unknown>(eventName, (event) => dispatch(event.payload));
    return () => {
      unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
    };
  });

  // The Rust core forwards plugin packets from a paired peer as one 'peer-packet' event; each on*Received
  // below picks out its own packet type.
  const packetHandlers = new Map<string, Set<PacketHandler>>();
  let packetListenerStarted = false;

  // The core is told which types (and "prefix*" keys) have handlers, and emits only those. A new key is reported
  // at once, before a packet for it can be missed; a removal waits a moment, so a component that unmounts and
  // mounts again costs no extra calls.
  let reportedPacketKeys = '';
  let reportQueued = false;
  let reportTimer: ReturnType<typeof setTimeout> | undefined;
  function reportPacketKeys() {
    reportQueued = false;
    reportTimer = undefined;
    const types = [...packetHandlers.keys()].sort();
    const joined = types.join('\n');
    if (joined === reportedPacketKeys) return;
    reportedPacketKeys = joined;
    invoke('set_packet_subscriptions', { types }).catch(() => { reportedPacketKeys = ''; });
  }
  function packetKeysChanged(added: boolean) {
    if (added) {
      if (reportTimer !== undefined) clearTimeout(reportTimer);
      reportTimer = undefined;
      if (!reportQueued) {
        reportQueued = true;
        queueMicrotask(reportPacketKeys);
      }
    } else if (!reportQueued && reportTimer === undefined) {
      reportTimer = setTimeout(reportPacketKeys, 1000);
    }
  }

  function dispatchPacket(payload: unknown) {
    const packet = guard('peer-packet', parsePeerPacket, payload);
    if (!packet) return;
    const { deviceId, type, body } = packet;
    packetHandlers.get(type)?.forEach((h) => h(deviceId, body, type));
    // A trailing "*" subscribes to every packet type with that prefix.
    packetHandlers.forEach((handlers, key) => {
      if (key.endsWith('*') && type.startsWith(key.slice(0, -1))) handlers.forEach((h) => h(deviceId, body, type));
    });
  }

  /** Subscribes to one packet type (or "prefix*"); a body `parse` rejects is reported and dropped. */
  function onPacket<T>(packetType: string, parse: (body: Body) => T | null, deliver: (deviceId: string, value: T, type: string) => void) {
    if (!packetListenerStarted) {
      packetListenerStarted = true;
      listen<unknown>('peer-packet', (event) => dispatchPacket(event.payload)).catch(() => { packetListenerStarted = false; });
    }
    const handler: PacketHandler = (deviceId, body, type) => {
      const value = guard(type, parse, body);
      if (value !== null) deliver(deviceId, value, type);
    };
    const existing = packetHandlers.get(packetType);
    const handlers = existing ?? new Set<PacketHandler>();
    if (!existing) {
      packetHandlers.set(packetType, handlers);
      packetKeysChanged(true);
    }
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
      if (handlers.size === 0 && packetHandlers.get(packetType) === handlers) {
        packetHandlers.delete(packetType);
        packetKeysChanged(false);
      }
    };
  }

  const fsRequest = <T>(deviceId: string, action: string, args: Record<string, unknown>, parse: (v: unknown) => T) =>
    call('fs_request', { deviceId, action, args }, parse, `fs_request ${action}`);

  const sendInputLine = (deviceId: string, line: string) => invoke('send_input_line', { deviceId, line });

  const sendPacket = (deviceId: string, packetType: string, body: Record<string, unknown> = {}) =>
    invoke('send_packet', { deviceId, packetType, body });

  // Each send_packet is its own async task in the core, and tasks are not run in the order they were
  // invoked, so fast typing reached the phone shuffled. Input on one queue (a device's keys, its remote
  // control) is therefore sent one after another.
  const inputTail = new Map<string, Promise<unknown>>();
  const inOrder = (queue: string, send: () => Promise<unknown>) => {
    const previous = inputTail.get(queue) ?? Promise.resolve();
    const sent = previous.catch(() => {}).then(send);
    inputTail.set(queue, sent);
    void sent.finally(() => {
      if (inputTail.get(queue) === sent) inputTail.delete(queue);
    }).catch(() => {});
    return sent;
  };

  const connectedDevices = () => call('get_connected_devices', undefined, (v) => list(v, parseConnectedDevice, 'devices'));

  // A paired host announces a session with a token; the address to join is the one it connects from.
  const onPairedSession = (packetType: string, cb: (deviceId: string, token: string, host: string) => void) =>
    onPacket(packetType, (body) => str(body, 'token'), (deviceId, token) => {
      connectedDevices()
        .then((peers) => {
          const host = peers.find((peer) => peer.deviceId === deviceId)?.ipAddress;
          if (host) cb(deviceId, token, host);
        })
        .catch(() => {});
    });

  // The guest tuple events: [connId, pin, address, name|null(, mode)] (src-tauri/src/core/guest.rs).
  const onPinPending = (eventName: string, cb: (connId: string, pin: string, remoteAddress: string, name: string) => void) =>
    on(eventName, parsePinPending, (p) => cb(p.connId, p.pin, p.remoteAddress, p.name ?? ''));

  const notificationCancelled = (body: Body) => body.isCancel === true || body.isCancel === 'true';

  return {
    isMobile: IS_ANDROID,
    supports,

    // Identity & Discovery
    getIdentity: () => call('get_identity', undefined, parseLocalIdentity),
    getVisibility: () => call('get_visibility', undefined, asBool),
    setVisibility: (enabled) => invoke('set_visibility', { enabled }),
    getDiscoveredDevices: () => call('get_discovered_devices', undefined, (v) => list(v, parseDiscoveredDevice, 'devices')),
    onDeviceDiscovered: (cb) => on('device-discovered', parseDiscoveredDevice, cb),
    onDeviceExpired: (cb) => on('device-expired', byDeviceId, cb),
    connectTo: (host) => invoke('connect_to', { host }),

    // Pairing
    requestPairing: (deviceId) => call('request_pairing', { deviceId }, asNullableStr),
    requestPairingByIp: (ip, proof) =>
      call('request_pairing_by_ip', { ip, fingerprint: proof?.fingerprint ?? null, token: proof?.token ?? null }, (v) => {
        if (v == null) return null;
        const o = obj(v);
        return { pin: optStr(o, 'pin') ?? null, deviceId: str(o, 'deviceId'), verified: optBool(o, 'verified') };
      }),
    openPairingWindow: () => call('open_pairing_window', undefined, parsePairingProof),
    openGuestQr: (port) => call('open_guest_qr', { port }, parsePairingProof),
    refreshGuestQr: (port) => call('refresh_guest_qr', { port }, asNullableStr),
    closeGuestQr: (port) => invoke('close_guest_qr', { port }),
    rememberGuestScan: (addresses, fingerprint, token) => invoke('remember_guest_scan', { addresses, fingerprint, token }),
    refreshPairingToken: () => call('refresh_pairing_token', undefined, asNullableStr),
    closePairingWindow: () => invoke('close_pairing_window'),
    acceptPairing: (deviceId) => invoke('accept_pairing', { deviceId }),
    cancelPairing: (deviceId) => invoke('cancel_pairing', { deviceId }),
    rejectPairing: (deviceId) => invoke('reject_pairing', { deviceId }),
    unpair: (deviceId) => invoke('unpair', { deviceId }),
    exitPool: () => invoke('exit_pool'),

    // Blocklist
    getBlocklist: () => call('get_blocklist', undefined, (v) => list(v, parseBlockEntry, 'blocklist')),
    blockDevice: (id, label, type) => call('block_device', { id, label, kind: type }, (v) => list(v, parseBlockEntry, 'blocklist')),
    unblockDevice: (id) => call('unblock_device', { id }, (v) => list(v, parseBlockEntry, 'blocklist')),

    // Device Actions
    sendFindMyDevice: (deviceId) => sendPacket(deviceId, 'link.findmydevice.request'),
    sendStopRinging: (deviceId) => sendPacket(deviceId, 'link.findmydevice.request', { cancel: true }),
    stopRingingLocal: () => invoke('stop_ringing_local'),
    requestDeviceLocation: (deviceId) => sendPacket(deviceId, 'link.location.request'),
    // The PC never reports its own position.
    getLocationAccess: () => has('locationAccess', () => call('get_location_access', undefined, parseLocationAccess)),
    refreshLocationAccess: done,
    renameDevice: (newName) => call('rename_device', { newName }, asStr),
    sendLockRequest: (deviceId, setLocked) => sendPacket(deviceId, 'link.lock.request', { setLocked }),
    sendLockStatusRequest: (deviceId) => sendPacket(deviceId, 'link.lock.request'),
    sendFlashlightToggle: (deviceId, enabled) => sendPacket(deviceId, 'link.flashlight', { enabled, isCommand: true }),
    sendDndSet: (deviceId, enabled) => sendPacket(deviceId, 'link.dnd', { enabled, isCommand: true }),

    // Volume & MPRIS
    sendSetVolume: (deviceId, sinkName, volume) => sendPacket(deviceId, 'link.systemvolume.request', { name: sinkName, volume }),
    sendSetMute: (deviceId, sinkName, muted) => sendPacket(deviceId, 'link.systemvolume.request', { name: sinkName, muted }),
    sendMprisAction: (deviceId, player, action) => sendPacket(deviceId, 'link.mpris.request', { player, action }),

    // Speed Test & Commands
    runSpeedTest: (deviceId) => call('run_speed_test', { deviceId }, parseSpeedTest),
    pickCommandFile: () => has('commands', () => call('pick_command_file', undefined, asNullableStr), null),
    getCommands: () => has('commands', () => call('get_commands', undefined, parseCommandList), {}),
    setCommand: (key, entry) => has('commands', () => call('set_command', { key, name: entry.name, command: entry.command }, parseCommandList), {}),
    removeCommand: (key) => has('commands', () => call('remove_command', { key }, parseCommandList), {}),
    sendRunCommandTrigger: (deviceId, key) => sendPacket(deviceId, 'link.runcommand.request', { key }),
    sendNotificationReply: (deviceId, replyId, message) =>
      sendPacket(deviceId, 'link.notification.reply', { requestReplyId: replyId, message }),

    // Config
    getPauseMusicEnabled: () => call('get_setting', { key: 'pause_music', default: true }, asBool),
    setPauseMusicEnabled: (enabled) => invoke('set_setting', { key: 'pause_music', value: enabled }),
    getScreensaverInhibitEnabled: () => call('get_setting', { key: 'screensaver_inhibit', default: true }, asBool),
    setScreensaverInhibitEnabled: (enabled) => invoke('set_setting', { key: 'screensaver_inhibit', value: enabled }),
    getInternetConnect: () => call('get_internet_connect', undefined, parseInternetConnect),
    setInternetConnect: (enabled) => invoke<void>('set_setting', { key: 'internet_connect', value: enabled }),
    setInternetServer: (server) => invoke<void>('set_internet_server', { server }),
    getRemoteTailscaleEnabled: () => call('get_setting', { key: 'remote_tailscale', default: false }, asBool),
    setRemoteTailscaleEnabled: (enabled) => invoke<void>('set_setting', { key: 'remote_tailscale', value: enabled }),
    getTailscaleStatus: () => call('get_tailscale_status', undefined, parseTailscaleStatus),
    getOpenAtLogin: () => call('get_open_at_login', undefined, asBool),
    setOpenAtLogin: (enabled) => invoke('set_open_at_login', { enabled }),

    // Android permissions and actions: the desktop has none of these, so it reports everything as allowed.
    checkPermissions: () => call('check_permissions', undefined, parseRuntimePermissions),
    requestPermissions: requestPermission,
    requestMobilePermission: requestPermission,
    checkNotificationAccess: () => call('check_notification_access', undefined, parseEnabled),
    requestNotificationAccess: () => invoke('request_notification_access'),
    checkAllFilesAccess: () => call('check_all_files_access', undefined, parseEnabled),
    requestAllFilesAccess: () => invoke('request_all_files_access'),
    checkDndPermission: () => call('check_dnd_permission', undefined, parseGranted),
    requestDndPermission: () => invoke('request_dnd_permission'),
    isBatteryOptimizationIgnored: () => call('is_battery_optimization_ignored', undefined, parseBatteryOptimization),
    requestIgnoreBatteryOptimizations: () => invoke('request_ignore_battery_optimizations'),
    checkAccessibility: () => call('check_accessibility', undefined, parseEnabled),
    requestAccessibility: () => invoke('request_accessibility'),
    checkOverlayPermission: () => call('check_overlay_permission', undefined, parseEnabled),
    requestOverlayPermission: () => invoke('request_overlay_permission'),
    minimizeApp: () => invoke('minimize_app'),
    scanQrNative: () => call('scan_qr', undefined, parseNativeScan),

    // Input Relays
    sendRemoteInput: (deviceId, text, specialKey) => {
      const body: Record<string, string> = {};
      if (text) body.text = text;
      if (specialKey) body.specialKey = specialKey;
      return inOrder(`keys:${deviceId}`, () => sendPacket(deviceId, 'link.remoteinput.send', body));
    },
    // An unpaired host viewed by address has no device id; the viewer uses a stand-in and these route it through
    // the guest socket instead of a paired connection.
    sendRemoteControlSignal: (deviceId, signal) => {
      if (deviceId !== GUEST_REMOTE_CONTROL_ID) return sendPacket(deviceId, 'link.remotecontrol.signal', signal);
      return signal.type === 'stop'
        ? invoke('leave_input_guest')
        : invoke('send_input_guest_packet', { packetType: 'link.remotecontrol.signal', body: signal });
    },
    sendRemoteControlInput: (deviceId, input) =>
      deviceId === GUEST_REMOTE_CONTROL_ID
        ? inOrder('control:guest', () => invoke('send_input_guest_packet', { packetType: 'link.remotecontrol.input', body: input }))
        : inOrder(`control:${deviceId}`, () => sendPacket(deviceId, 'link.remotecontrol.input', input)),
    onRemoteControlSignal: (cb) => {
      const unsubGuest = on(
        'input-guest-packet',
        (v) => {
          const o = obj(v);
          return str(o, 'packetType') === 'link.remotecontrol.signal' ? parseRemoteControlSignal(o.body) : null;
        },
        (signal) => { if (signal) cb(GUEST_REMOTE_CONTROL_ID, signal); },
      );
      const unsubPaired = onPacket('link.remotecontrol.signal', parseRemoteControlSignal, (id, signal) => cb(id, signal));
      return () => { unsubGuest(); unsubPaired(); };
    },
    // Sharing chosen by this device's user (a phone's dialog); a PC shares on a permitted request by itself.
    requestRemoteControlHost: (deviceId) => invoke<boolean>('host_screen', { deviceId }).then((granted) => granted === true),
    requestCameraHost: (deviceId, facing) =>
      withPermission('camera', () => invoke<boolean>('host_camera', { deviceId, facing })).then((granted) => granted === true),
    stopRemoteControlHost: () => invoke('stop_screen_host'),
    sendPresenterMove: (deviceId, dx, dy) => sendInputLine(deviceId, `pmove ${dx} ${dy}`),
    cycleTargetDisplay: (deviceId) => sendPacket(deviceId, 'link.target.display'),
    sendPresenterStop: (deviceId) =>
      sendPacket(deviceId, 'link.presenter', { stop: true }).then(() => sendInputLine(deviceId, 'pstop')),
    sendSpecialKey: (deviceId, key) => sendInputLine(deviceId, `special ${key}`),
    // The phone-to-phone apps panel.
    requestDeviceApps: (deviceId) => has('deviceApps', () => sendPacket(deviceId, 'link.apps.request', {})),
    launchDeviceApp: (deviceId, packageName) => (supports('deviceApps') ? sendPacket(deviceId, 'link.apps.launch', { package: packageName }) : done()),
    // A TV's app list; asking for it starts on Android, but the answer is read the same way.
    onDeviceAppsReceived: (cb) => onPacket('link.apps.list', (body) => parseDeviceApps(body.apps), (id, apps) => cb(id, apps)),
    // Mouse and joystick relays drive another device from a phone; the PC is only ever their target.
    // The phone's touchpad (mouseRelay): its lines go to the core's input relay, as the presenter's do.
    sendMouseMove: (deviceId, dx, dy) => sendInputLine(deviceId, `move ${dx} ${dy}`),
    sendMouseScroll: (deviceId, dx, dy) => sendInputLine(deviceId, `scroll ${dx} ${dy}`),
    sendMouseClick: (deviceId, clickType) => sendInputLine(deviceId, `click ${clickType}`),
    sendMouseDrag: (deviceId, hold) => {
      const line = hold ? 'hold left' : 'release left';
      // Sent again shortly after: a lost hold or release would leave the button stuck.
      for (const delay of [40, 120]) setTimeout(() => { sendInputLine(deviceId, line).catch(() => {}); }, delay);
      return sendInputLine(deviceId, line);
    },
    sendDigitizerSession: (deviceId, action, w, h) =>
      sendPacket(deviceId, 'link.digitizer.session', { action, width: w, height: h, resolutionX: 100, resolutionY: 100 }),
    sendDigitizerEvent: (deviceId, payload) =>
      sendInputLine(deviceId, `dig ${payload.x || 0} ${payload.y || 0} ${payload.touching || false}`),
    sendDigitizerAction: (deviceId, action) => sendInputLine(deviceId, action),
    // This device as a controller for a host (core/joystick_client.rs); the session is the core's, so the
    // host argument of bye and state is not needed.
    sendJoystickHello: (host, name) => invoke('send_joystick_hello', { host, name }),
    sendJoystickBye: () => invoke('send_joystick_bye'),
    sendJoystickState: (_host, lx, ly, rx, ry, lt, rt, buttons, turbo, rate) => invoke('send_joystick_state', { lx, ly, rx, ry, lt, rt, buttons, turbo, rate }),
    vibrate: (amplitude, durationMs) => invoke('vibrate', { amplitude, durationMs }),
    onJoystickHelloAck: (cb) =>
      on('joystick-hello-ack', (v) => {
        const o = obj(v);
        return { ok: optBool(o, 'ok') ?? false, padIndex: optNum(o, 'padIndex') ?? null, error: optStr(o, 'error') || null };
      }, (a) => cb(a.ok, a.padIndex, a.error)),
    onJoystickPinRequired: (cb) => on('joystick-pin-required', byPin, cb),
    onJoystickPing: (cb) => on('joystick-ping', ignore, () => cb()),
    onJoystickForcedDisconnect: (cb) => on('joystick-forced-disconnect', optStrField('reason'), (reason) => cb(reason || 'disconnected')),
    // The desktop's joystick host runs whenever the app does; there is nothing to start or stop.
    startJoystickHost: done,
    stopJoystickHost: done,
    getJoystickStatus: () => has('joystickHost', () => call('get_joystick_status', undefined, parseJoystickStatus)),
    checkJoystickDriver: () => has('joystickHost', () => call('check_joystick_driver', undefined, parseJoystickStatus)),
    acceptJoystickGuest: (connId) => has('joystickHost', () => invoke('accept_joystick_guest', { connId })),
    rejectJoystickGuest: (connId) => has('joystickHost', () => invoke('reject_joystick_guest', { connId })),
    blockJoystickGuest: (connId) => has('joystickHost', () => invoke('block_joystick_guest', { connId })),
    kickJoystickGuest: done,
    kickJoystickController: (ip) => has('joystickHost', () => invoke('kick_joystick_controller', { ip })),
    blockJoystickController: (ip, name) => has('joystickHost', () => invoke('block_joystick_controller', { ip, name })),
    onJoystickDriverStatus: (cb) => on('joystick-driver-status', parseDriverStatus, (s) => cb(s.status, s.error)),
    onJoystickRosterChanged: (cb) => on('joystick-roster-changed', ignore, () => cb()),
    onJoystickGuestPinPending: (cb) => onPinPending('joystick-guest-pin-pending', cb),
    // The input guest server runs with the app on the desktop.
    startInputGuestHost: done,
    stopInputGuestHost: done,
    joinInputGuest: (host, name, mode) => invoke('join_input_guest', { host, name, mode }),
    leaveInputGuest: () => invoke('leave_input_guest'),
    getInputGuestStatus: () => call('get_input_guest_status', undefined, parseInputGuestStatus),
    acceptInputGuest: (connId) => invoke('accept_input_guest', { connId }),
    rejectInputGuest: (connId) => invoke('reject_input_guest', { connId }),
    blockInputGuest: (connId) => invoke('block_input_guest', { connId }),
    kickInputGuest: (ip) => invoke('kick_input_guest', { ip }),
    onInputGuestPinPending: (cb) =>
      on('input-guest-pin-pending', parsePinPending, (p) => cb(p.connId, p.pin, p.remoteAddress, p.name ?? '', p.mode ?? 'touchpad')),
    onInputGuestPinRequired: (cb) => on('input-guest-pin-required', byPin, cb),
    onInputGuestAdmitted: (cb) =>
      on('input-guest-admitted', parseInputGuestAdmitted, (a) => cb(a.mode, a.host, a.hostDeviceType)),
    onInputGuestClosed: (cb) => on('input-guest-closed', optStrField('reason'), (reason) => cb(reason || 'disconnected')),
    onInputGuestError: (cb) => on('input-guest-error', optStrField('error'), (error) => cb(error || t('common.err.connectFailed'))),
    onInputGuestRosterChanged: (cb) => on('input-guest-roster-changed', ignore, () => cb()),

    // Audio Sink
    getAudioSinkDevices: () => call('get_audio_sink_devices', undefined, (v) => list(v, parseAudioDevice, 'devices')),
    startAudioSink: (audioDeviceId) => withPermission('microphone', () => call('start_audio_sink', { audioDeviceId }, parseStartResult)),
    switchAudioSinkDevice: (audioDeviceId) => invoke('switch_audio_sink_device', { audioDeviceId }),
    setAudioSinkMuted: (muted) => invoke('set_audio_sink_muted', { muted }),
    kickAudioSinkListener: (connId) => invoke('kick_audio_sink_listener', { connId }),
    blockAudioSinkListener: (connId) => invoke('block_audio_sink_listener', { connId }),
    getAudioSinkListeners: () => call('get_audio_sink_listeners', undefined, (v) => list(v, parseAudioListener, 'listeners')),
    getAudioSinkStatus: () => call('get_audio_sink_status', undefined, parseAudioSinkStatus),
    endAudioSink: () => invoke('end_audio_sink'),
    joinAudioSinkGuest: (host) => invoke('join_audio_sink_guest', { host }),
    joinAudioSinkPaired: (deviceId, token, hostName) => invoke('join_audio_sink_paired', { deviceId, token, hostName }),
    acceptAudioSinkGuest: (connId) => invoke('accept_audio_sink_guest', { connId }),
    rejectAudioSinkGuest: (connId) => invoke('reject_audio_sink_guest', { connId }),
    blockAudioSinkGuest: (connId) => invoke('block_audio_sink_guest', { connId }),
    leaveAudioSink: () => invoke('leave_audio_sink'),
    queryAudioSinkSessions: () => invoke('query_audio_sink_sessions'),
    setAudioSinkListenerVolume: (volume) => invoke('set_listen_volume', { service: 'sink', volume }),
    onAudioSinkListenerJoined: (cb) =>
      on('audio-sink-listener-joined', parseListenerJoined, (l) => cb(l.id, l.label)),
    onAudioSinkListenerLeft: (cb) => on('audio-sink-listener-left', byConnId, cb),
    onAudioSinkGuestPinPending: (cb) => onPinPending('audio-sink-guest-pin-pending', cb),
    onAudioSinkPairedSessionStarted: (cb) => onPairedSession('link.audiosink.started', cb),
    onAudioSinkPairedSessionEnded: (cb) => onPacket('link.audiosink.ended', ignore, (deviceId) => cb(deviceId)),
    onAudioSinkLatency: (cb) => on('audio-sink-latency', numField('latencyMs'), cb),
    onAudioSinkAdmitted: (cb) => on('audio-sink-admitted', optStrField('hostName'), (name) => cb(name ?? '')),
    onAudioSinkHostMuted: (cb) => on('audio-sink-host-muted', parseMuted, cb),
    onAudioSinkEnded: (cb) => on('audio-sink-ended', optStrField('reason'), cb),
    onAudioSinkStopped: (cb) => on('audio-sink-stopped', parseAudioSinkStopped, () => cb()),
    onAudioSinkClosed: (cb) => on('audio-sink-closed', byReason, cb),
    onAudioSinkError: (cb) => on('audio-sink-error', byMessage, cb),
    onAudioSinkPinComputed: (cb) => on('audio-sink-pin-computed', byPin, cb),

    // Remote Mic. The PC only listens (a phone hosts), so the host side answers like an idle host.
    // Only a phone has the microphone service; the core answers unsupported elsewhere.
    startRemoteMic: () => withPermission('microphone', () => call('start_remote_mic', undefined, parseStartResult)),
    setRemoteMicMuted: (muted) => invoke('set_remote_mic_muted', { muted }),
    kickRemoteMicListener: (connId) => invoke('kick_remote_mic_listener', { connId }),
    blockRemoteMicListener: (connId) => invoke('block_remote_mic_listener', { connId }),
    acceptRemoteMicGuest: (connId) => invoke('accept_remote_mic_guest', { connId }),
    rejectRemoteMicGuest: (connId) => invoke('reject_remote_mic_guest', { connId }),
    blockRemoteMicGuest: (connId) => invoke('block_remote_mic_guest', { connId }),
    getRemoteMicListeners: () => call('get_remote_mic_listeners', undefined, (v) => list(v, parseAudioListener, 'listeners')),
    getRemoteMicStatus: () => call('get_remote_mic_status', undefined, parseRemoteMicStatus),
    endRemoteMic: () => invoke('end_remote_mic'),
    queryRemoteMicSessions: () => invoke('query_remote_mic_sessions'),
    joinRemoteMicPaired: (deviceId, token, hostName) => invoke('join_remote_mic_paired', { deviceId, token, hostName }),
    joinRemoteMicGuest: (host) => invoke('join_remote_mic_guest', { host }),
    leaveRemoteMic: () => invoke('leave_remote_mic'),
    getAudioOutputDevices: () => call('get_audio_output_devices', undefined, (v) => list(v, parseAudioDevice, 'devices')),
    getLocalOutputs: () => call('get_local_outputs', undefined, parseLocalOutputs),
    setLocalOutput: (deviceId, on, delayMs, volume) => invoke('set_local_output', { deviceId, on, delayMs: Math.round(delayMs), volume }),
    stopLocalOutputs: () => invoke('stop_local_outputs'),
    setRemoteMicOutputDevice: (deviceId) => invoke('set_listen_output_device', { service: 'mic', deviceId: deviceId || null }),
    setRemoteMicVolume: (volume) => invoke('set_listen_volume', { service: 'mic', volume }),
    onRemoteMicGuestPinPending: (cb) => onPinPending('remote-mic-guest-pin-pending', cb),
    onRemoteMicListenerJoined: (cb) =>
      on('remote-mic-listener-joined', parseListenerJoined, (l) => cb(l.id, l.label)),
    onRemoteMicListenerLeft: (cb) => on('remote-mic-listener-left', byConnId, cb),
    onRemoteMicError: (cb) => on('remote-mic-error', byMessage, cb),
    onRemoteMicPairedSessionStarted: (cb) => onPairedSession('link.remotemic.started', cb),
    onRemoteMicPairedSessionEnded: (cb) => onPacket('link.remotemic.ended', ignore, (deviceId) => cb(deviceId)),
    onRemoteMicPinComputed: (cb) => on('remote-mic-pin-computed', byPin, cb),
    onRemoteMicAdmitted: (cb) => on('remote-mic-admitted', optStrField('hostName'), (name) => cb(name ?? '')),
    onRemoteMicEnded: (cb) => on('remote-mic-ended', optStrField('reason'), cb),
    onRemoteMicClosed: (cb) => on('remote-mic-closed', byReason, cb),

    // Walkie Talkie
    sendWalkieTalkieSignal: (deviceId, type, body) => sendPacket(deviceId, type, body || {}),
    broadcastWalkieTalkieSignal: (type, body) => invoke('broadcast_packet', { packetType: type, body: body || {} }),
    // Every link.walkietalkie.* packet is forwarded; WalkieTalkieTab interprets the bodies.
    onWalkieTalkieSignal: (cb) => onPacket('link.walkietalkie.*', parseWalkieTalkieBody, (id, body, type) => cb(id, type, body)),
    startWalkieTalkieGuestListener: () => invoke('start_walkie_talkie_guest_listener'),
    stopWalkieTalkieGuestListener: () => invoke('stop_walkie_talkie_guest_listener'),
    acceptWalkieTalkieGuest: (connId) => invoke('accept_walkie_talkie_guest', { connId }),
    rejectWalkieTalkieGuest: (connId) => invoke('reject_walkie_talkie_guest', { connId }),
    kickWalkieTalkieGuest: (connId) => invoke('kick_walkie_talkie_guest', { connId }),
    blockWalkieTalkieGuest: (connId) => invoke('block_walkie_talkie_guest', { connId }),
    blockWalkieTalkieMember: (deviceId, label) => invoke('block_walkie_talkie_member', { deviceId, label }),
    sendWalkieTalkieGuestSignal: (connId, type, body) =>
      invoke('send_walkie_talkie_guest_signal', { connId, kind: type, body: body || {} }),
    onWalkieTalkieGuestPinPending: (cb) => onPinPending('walkie-talkie-guest-pin-pending', cb),
    // [connId, address, name]
    onWalkieTalkieGuestJoined: (cb) =>
      on('walkie-talkie-guest-joined', (v) => {
        const [connId, remoteAddress, deviceName] = tuple(v, 3);
        return { connId: asStr(connId), remoteAddress: asStr(remoteAddress), deviceName: asNullableStr(deviceName) ?? '' };
      }, (g) => cb(g.connId, g.remoteAddress, g.deviceName)),
    // [connId, type, body|null]
    onWalkieTalkieGuestSignal: (cb) =>
      on('walkie-talkie-guest-signal', (v) => {
        const [connId, type, body] = tuple(v, 2);
        return { connId: asStr(connId), type: asStr(type), body: parseWalkieTalkieBody(body) };
      }, (s) => cb(s.connId, s.type, s.body)),
    // A bare connId string.
    onWalkieTalkieGuestLeft: (cb) => on('walkie-talkie-guest-left', asStr, cb),
    joinWalkieTalkieGuest: (host) => invoke('join_walkie_talkie_guest', { host }),
    leaveWalkieTalkieGuest: () => invoke('leave_walkie_talkie_guest'),
    sendWalkieTalkieGuestMessage: (type, body) => invoke('send_walkie_talkie_guest_message', { kind: type, body: body || {} }),
    onWalkieTalkieGuestPinComputed: (cb) => on('walkie-talkie-guest-pin-computed', byPin, cb),
    onWalkieTalkieHostSignal: (cb) =>
      on('walkie-talkie-host-signal', parseWalkieTalkieHostSignal, (s) => cb(s.type, s.body)),
    onWalkieTalkieHostEnded: (cb) => on('walkie-talkie-host-ended', optStrField('reason'), cb),
    onWalkieTalkieHostClosed: (cb) => on('walkie-talkie-host-closed', byReason, cb),
    onWalkieTalkieHostError: (cb) => on('walkie-talkie-host-error', byMessage, cb),

    // File Portal
    pickPortalFiles: (mode = 'file') => call('pick_portal_files', { mode }, (v) => list(v, parsePortalFile, 'files')),
    pickPortalSaveDir: () => call('pick_portal_save_dir', undefined, asNullableStr),
    startPortalReceive: (webMode) => call('start_portal_receive', { webMode }, parseStartResult),
    // Files shared from another app's share sheet arrive only on the phone.
    takePendingSharedFiles: () => call('take_pending_shared_files', undefined, (v) => (v == null ? [] : strings(obj(v).uris, 'uris'))),
    onSharedFiles: (cb) => on('shared-files', ignore, () => cb()),
    acceptPortalGuest: (connId, saveDir) => invoke('accept_portal_guest', { connId, saveDir }),
    rejectPortalGuest: (connId) => invoke('reject_portal_guest', { connId }),
    blockPortalGuest: (connId) => invoke('block_portal_guest', { connId }),
    holdPortalGuest: (connId) => invoke('hold_portal_guest', { connId }),
    disconnectPortalConnection: (connId) => invoke('disconnect_portal_connection', { connId }),
    endPortalReceive: () => invoke('end_portal_receive'),
    joinPortalGuest: (host, files) =>
      invoke('join_portal_guest', { host, files: files.map((f) => ({ name: f.relPath, localPath: f.localPath })) }),
    setPortalDownloads: (files) => invoke('set_portal_downloads', { files }),
    requestPortalDownload: (fileId, saveDir) => invoke('request_portal_download', { fileId, saveDir }),
    leavePortalSend: () => invoke('leave_portal_send'),
    getPortalStatus: () => call('get_portal_status', undefined, parsePortalStatus),
    onPortalGuestPinPending: (cb) => onPinPending('portal-guest-pin-pending', cb),
    onPortalConnectionAdmitted: (cb) =>
      on('portal-connection-admitted', parsePortalConnectionAdmitted, (c) => cb(c.connId, c.deviceName)),
    onPortalConnectionClosed: (cb) => on('portal-connection-closed', byConnId, cb),
    onPortalPeerFilesChanged: (cb) =>
      on('portal-peer-files-changed', parsePortalPeerFiles, cb),
    onPortalFileStarted: (cb) => on('portal-file-started', strField('name'), cb),
    onPortalTransferStarted: (cb) =>
      on('portal-transfer-started', parsePortalTransferStarted, (t) => cb(t.connId, t.name, t.size)),
    onPortalTransferProgress: (cb) =>
      on('portal-transfer-progress', parsePortalTransferProgress, (p) => cb(p.connId, p.received, p.size)),
    onPortalTransferComplete: (cb) =>
      on('portal-transfer-complete', parsePortalTransferComplete, (c) => cb(c.connId, c.destPath)),
    onPortalPinComputed: (cb) => on('portal-pin-computed', byPin, cb),
    onPortalAdmitted: (cb) => on('portal-admitted', optStrField('deviceName'), cb),
    onPortalSendProgress: (cb) =>
      on('portal-send-progress', parsePortalSendProgress, (p) => cb(p.sent, p.total)),
    onPortalSendComplete: (cb) => on('portal-send-complete', ignore, () => cb()),
    onPortalEnded: (cb) => on('portal-ended', ignore, () => cb()),
    onPortalClosed: (cb) => on('portal-closed', byReason, cb),
    onPortalError: (cb) => on('portal-error', byMessage, cb),
    onPortalStopped: (cb) => on('portal-stopped', parsePortalStopped, cb),
    // The phone tells the page when it comes back to the foreground; a desktop window has no such state.
    onAppResumed: (cb) => on('app-resumed', ignore, () => cb()),
    getDeviceMountConfig: (deviceId) =>
      has('driveMount', () => call('get_device_mount_config', { deviceId }, parseDeviceMountConfig), { preferredDriveLetter: '', occupiedLetters: [], letters: [] }),
    vcamStatus: () =>
      has('virtualCamera', () => call('vcam_status', undefined, parseVcamStatus), { supported: false, available: false, registered: false, active: false, connected: false }),
    vcamStart: () => has('virtualCamera', () => invoke('vcam_start')),
    vcamStop: () => has('virtualCamera', () => invoke<void>('vcam_stop'), undefined as void),
    vcamOpen: () => has('virtualCamera', () => invoke('vcam_open')),
    vcamConnected: () => has('virtualCamera', () => call('vcam_connected', undefined, asBool), false),
    vcamLog: (message) => has('virtualCamera', () => invoke<void>('vcam_log', { message }), undefined as void),
    h264Status: () => has('h264', () => call('h264_status', undefined, parseH264Status), { supported: false, installed: false }),
    // The newest photos on a paired phone, read on demand (the strip on its card); nothing is stored here.
    getRecentPhotos: (deviceId, limit, before) =>
      has('recentPhotos', () => call('get_recent_photos', { deviceId, limit, before }, (v) => list(v, parseRecentPhoto, 'photos'))),
    getPhotoThumbnail: (deviceId, path, size, mtime) =>
      has('recentPhotos', () => call('get_photo_thumbnail', { deviceId, path, size, mtime }, asStr)),
    copyPhotoToClipboard: (deviceId, path) => has('recentPhotos', () => invoke<void>('copy_photo_to_clipboard', { deviceId, path })),
    h264Install: () => has('h264', () => invoke('h264_install')),
    // Rust asks for screen sharing (no payload); the virtual webcam asks from the page with `feature: 'camera'`.
    onH264ComponentNeeded: (cb) =>
      on('h264-component-needed', (v) => (isObj(v) && v.feature === 'camera' ? 'camera' as const : 'screen' as const), cb),
    requestH264Component: (feature) => emit('h264-component-needed', { feature }),

    // Sharing files with paired devices: a device offers files, the user accepts, picks a folder, and the files
    // stream in.
    acceptShare: (transferId, saveDir) => invoke<void>('accept_share', { transferId, saveDir }),
    rejectShare: (transferId) => invoke<void>('reject_share', { transferId }),
    sendFiles: (deviceId, paths) => call('send_files', { deviceId, paths }, asStr),
    onShareOffer: (cb) => on('share-offer', parseShareOffer, cb),
    onShareOfferClosed: (cb) => on('share-offer-closed', strField('transferId'), cb),
    onShareStatus: (cb) => on('share-status', parseShareStatus, cb),
    vcamNativeStart: (deviceId) => has('virtualCamera', () => invoke<void>('vcam_native_start', { deviceId })),
    vcamNativeStop: (deviceId) => has('virtualCamera', () => invoke<void>('vcam_native_stop', { deviceId }), undefined as void),
    vcamNativeStatus: (deviceId) =>
      has('virtualCamera', () => call('vcam_native_status', { deviceId }, parseVcamNativeStatus), { available: false, offered: false, live: false, error: null }),
    vcamNativeConfig: (mirror, fill, zoom) => has('virtualCamera', () => invoke<void>('vcam_native_config', { mirror, fill, zoom }), undefined as void),
    cameraPreviewFrame: (since) => has('virtualCamera', () => call('camera_preview_frame', { since }, parseBytes), new ArrayBuffer(0)),
    setDeviceMountLetter: (deviceId, driveLetter) => has('driveMount', () => invoke('set_device_mount_letter', { deviceId, driveLetter }), { success: false }),
    onDeviceMountChanged: (cb) =>
      on('device-mount-changed', (v) => {
        const o = obj(v);
        return { deviceId: str(o, 'deviceId'), driveLetter: optStr(o, 'driveLetter') };
      }, (m) => cb(m.deviceId, m.driveLetter)),

    // Filesystem Explorer: replies of the device's file server (LinkFsServer.java on a phone, fs_server.rs on a
    // PC), passed through by Rust, which rejects only replies that carry an error.
    fsListRoots: (deviceId) => fsRequest(deviceId, 'listRoots', {}, (v) => list(obj(v).roots, parseFsRoot, 'roots')),
    fsReaddir: (deviceId, path, offset = 0, limit = 0) =>
      fsRequest(deviceId, 'readdir', { path, offset, limit }, (v) => {
        const o = obj(v);
        return { entries: list(o.files, parseFsEntry, 'files'), hasMore: optBool(o, 'hasMore') ?? false };
      }),
    fsThumbnail: (deviceId, path, size, mtime, max) => call('get_photo_thumbnail', { deviceId, path, size, mtime, max }, asStr),
    fsStat: (deviceId, path) => fsRequest(deviceId, 'stat', { path }, parseFsEntry),
    fsRead: (deviceId, path, offset, length) => call('fs_read', { deviceId, path, offset, length }, asStr),
    fsCreateDirectory: (deviceId, path) => fsRequest(deviceId, 'create', { path, isDirectory: true }, () => true),
    fsDelete: (deviceId, path) => fsRequest(deviceId, 'delete', { path }, () => true),
    fsRename: (deviceId, path, newPath) => fsRequest(deviceId, 'rename', { path, newPath }, () => true),
    fsDownloadFile: (deviceId, remotePath, localPath) => call('fs_download_file', { deviceId, remotePath, localPath }, asBool),
    fsPickSavePath: (defaultName) => call('fs_pick_save_path', { defaultName }, asNullableStr),
    fsPickSaveDirectory: () => call('fs_pick_save_directory', undefined, asNullableStr),
    fsMountDevice: (deviceId) => has('driveMount', () => call('fs_mount_device', { deviceId }, asBool), true),
    fsUnmountDevice: (deviceId) => has('driveMount', () => call('fs_unmount_device', { deviceId }, asBool), true),
    fsUploadItem: (deviceId, localPath, remoteParentPath) =>
      call('fs_upload_item', { deviceId, localPath, remoteParentPath }, asBool),
    fsPickUploadItems: (mode) => call('fs_pick_upload_items', { mode }, (v) => strings(v, 'paths')),
    fsCancelTransfer: (transferId) => call('fs_cancel_transfer', { transferId }, asBool),
    // Dropped files reach the desktop as paths through the window's own drop handler, not through these.
    expandDroppedPaths: () => Promise.resolve([]),
    getPathForFile: () => '',
    fsGetStreamUrl: (deviceId, remotePath) => call('fs_get_stream_url', { deviceId, remotePath }, asStr),
    openExternal: (target) => call('open_external', { target }, parseOpenExternal),
    fsOpenDocument: (deviceId, remotePath) => call('fs_open_document', { deviceId, remotePath }, asBool),
    onFsTransferProgress: (cb) => on('fs-transfer-progress', parseFsTransferProgress, cb),

    // Permissions & Devices
    getPermissions: () => call('get_permissions', undefined, parseDevicePermissions),
    setPermissions: (permissions) => call('set_permissions', { permissions }, asBool),
    getPermissionSetupPending: () => call('get_permission_setup_pending', undefined, (v) => strings(v, 'deviceIds')),
    completePermissionSetup: (deviceId) => call('complete_permission_setup', { deviceId }, () => undefined),
    onPermissionSetupNeeded: (cb) => on('permission-setup-needed', byDeviceId, cb),
    getTrustedDevices: () => call('get_trusted_devices', undefined, (v) => list(v, parseTrustedDevice, 'devices')),
    getConnectedDevices: connectedDevices,
    resyncDevices: () => invoke('resync_devices'),
    // Android system screens and bars; the desktop has no equivalent.
    openAppSettings: () => invoke('open_app_settings'),
    renameTrustedDevice: (deviceId, newName) => invoke('rename_trusted_device', { deviceId, newName }),
    setImmersiveMode: (enabled) => {
      // Several screens may ask at once; the bars come back when the last one lets go.
      immersiveHolders = Math.max(0, immersiveHolders + (enabled ? 1 : -1));
      return invoke('set_immersive_mode', { enabled: immersiveHolders > 0 });
    },
    setSystemGestureExclusion: (enabled) => invoke('set_system_gesture_exclusion', { enabled }),

    // Event Listeners
    onDeviceConnected: (cb) => on('device-connected', parseConnectedDevice, (device) => cb(device, device.trusted)),
    onDeviceDisconnected: (cb) => on('device-disconnected', byDeviceId, cb),
    onIncomingPairRequest: (cb) =>
      on('incoming-pair-request', parseIncomingPairRequest, (r) => cb(r.deviceId, r.deviceName, r.deviceType, r.verificationKey, r.viaQr)),
    onPairingBlocked: (cb) => on('pairing-blocked', strField('deviceName'), cb),
    onPairingTokenRenewed: (cb) => on('pairing-token-renewed', strField('token'), cb),
    // A PC window has no system bars over it.
    getSystemInsets: () => call('get_system_insets', undefined, parseSystemInsets),
    onSystemInsets: (cb) => on('system-insets', parseSystemInsets, cb),
    onPairingSuccessful: (cb) => on('pairing-successful', byDeviceId, cb),
    onPairingFailed: (cb) =>
      on('pairing-failed', parsePairingFailed, (f) => cb(f.deviceId, f.reason, f.code)),
    onUnpaired: (cb) => on('unpaired', byDeviceId, cb),
    onTrustMismatch: (cb) => on('trust-mismatch', byDeviceId, cb),
    onTrustListUpdated: (cb) => on('trust-list-updated', ignore, () => cb()),
    onClipboardReceived: (cb) => on('clipboard-received', byDeviceId, cb),
    onBatteryReceived: (cb) => onPacket('link.battery', parseBattery, (id, b) => cb(id, b.isCharging, b.currentCharge)),
    onFindMyDeviceTriggered: (cb) => on('find-my-device-triggered', byDeviceId, cb),
    onFindMyDeviceStopped: (cb) => on('find-my-device-stopped', byDeviceId, cb),
    onLocationReceived: (cb) => onPacket('link.location', parseLocation, (id, report) => cb(id, report)),
    onInputKicked: (cb) => onPacket('link.input.kicked', ignore, (id) => cb(id)),
    onLockStateReceived: (cb) => onPacket('link.lock', (body) => optBool(body, 'isLocked') ?? false, (id, locked) => cb(id, locked)),
    onLockResultReceived: (cb) =>
      onPacket('link.lock', (body) => ({ result: optBool(body, 'lockResult') }), (id, r) => {
        if (r.result !== undefined) cb(id, r.result);
      }),
    onNotificationReceived: (cb) =>
      onPacket('link.notification', (body) => (notificationCancelled(body) ? false : parseNotification(body)), (id, n) => {
        if (n) cb(id, n);
      }),
    onNotificationCancelled: (cb) =>
      onPacket('link.notification', (body) => (notificationCancelled(body) ? str(body, 'id') : false), (id, n) => {
        if (n) cb(id, n);
      }),
    onSystemVolumeReceived: (cb) =>
      onPacket('link.systemvolume', (body) => ({ sinkList: parseVolumeSinks(body.sinkList, 'sinkList') }), (id, volume) => cb(id, volume)),
    // isCommand packets are requests aimed at the receiver, not state reports.
    onFlashlightStateReceived: (cb) =>
      onPacket('link.flashlight', (body) => (body.isCommand ? false : { enabled: optBool(body, 'enabled') ?? false }), (id, s) => {
        if (s) cb(id, s.enabled);
      }),
    onDndStateReceived: (cb) =>
      onPacket('link.dnd', (body) => (body.isCommand ? false : { enabled: optBool(body, 'enabled') ?? false, granted: optBool(body, 'granted') ?? true }), (id, s) => {
        if (s) cb(id, s.enabled, s.granted);
      }),
    onMprisStateReceived: (cb) => onPacket('link.mpris', parseMpris, (id, state) => cb(id, state)),
    onPeerCapabilitiesReceived: (cb) => onPacket('link.capabilities', (body) => strings(body.capabilities, 'capabilities'), (id, caps) => cb(id, caps)),
    onSpeedTestProgress: (cb) =>
      on('speed-test-progress', parseSpeedTestProgress, (p) => cb(p.deviceId, p.message)),
    // The phone-to-phone presenter dot; a PC moves its real pointer instead.
    // The phone-to-phone presenter dot (LinkControls.kt); a PC moves its real pointer instead.
    onPresenterPositionReceived: (cb) =>
      on('presenter-position', parsePresenterPosition, (p) => cb(p.deviceId, p.dx, p.dy, p.stop)),
    onLocalIdentityUpdated: (cb) =>
      on('local-addresses-changed', ignore, () => {
        call('get_identity', undefined, parseLocalIdentity).then((identity: LocalIdentity) => cb(identity)).catch(() => {});
      }),
    onCommandListReceived: (cb) =>
      onPacket('link.runcommand', (body) => (body.commandList === undefined ? false : parseCommandList(json(body.commandList, 'commandList'))), (id, commands) => {
        if (commands) cb(id, commands);
      }),
    onDeviceRenamed: (cb) =>
      on('device-renamed', parseDeviceRenamed, (r) => cb(r.deviceId, r.newName)),
    onOwnDeviceRenamed: (cb) => on('own-device-renamed', strField('newName'), cb),
  };
}
