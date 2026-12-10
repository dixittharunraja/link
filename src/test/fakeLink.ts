import { vi, type Mock } from 'vitest';
import type { LinkApi, LinkFeature, LocalIdentity } from '../types/link';

type AnyFn = (...args: never[]) => unknown;
/** Every LinkApi member that is a function (required or optional). */
type LinkMethod = { [K in keyof LinkApi]-?: NonNullable<LinkApi[K]> extends AnyFn ? K : never }[keyof LinkApi];
/** The `on*` subscriptions. */
type LinkEvent = Extract<LinkMethod, `on${string}`>;
type MethodOf<K extends LinkMethod> = Extract<NonNullable<LinkApi[K]>, AnyFn>;
type CallbackOf<K extends LinkEvent> = Extract<Parameters<MethodOf<K>>[0], AnyFn>;
type Resolved<K extends LinkMethod> = Awaited<ReturnType<MethodOf<K>>>;

export const LOCAL_IDENTITY: LocalIdentity = {
  deviceId: 'local-device',
  deviceName: 'This PC',
  deviceType: 'desktop',
  ipAddress: '192.168.1.10',
  ipAddresses: ['192.168.1.10'],
  incomingCapabilities: [],
  outgoingCapabilities: [],
};

/**
 * What each request answers when a test has not said otherwise: empty lists and "off" states, so a component
 * renders its idle state without a test having to stub every startup call.
 */
const DEFAULTS: { [K in LinkMethod]?: () => Resolved<K> } = {
  getIdentity: () => ({ ...LOCAL_IDENTITY }),
  getVisibility: () => true,
  getDiscoveredDevices: () => [],
  getBlocklist: () => [],
  blockDevice: () => [],
  unblockDevice: () => [],
  getCommands: () => ({}),
  setCommand: () => ({}),
  removeCommand: () => ({}),
  getPermissions: () => ({}),
  getPermissionSetupPending: () => [],
  getSystemInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  setPermissions: () => true,
  getTrustedDevices: () => [],
  getConnectedDevices: () => [],
  getPauseMusicEnabled: () => false,
  getScreensaverInhibitEnabled: () => false,
  getOpenAtLogin: () => false,
  checkPermissions: () => ({}),
  checkNotificationAccess: () => ({ enabled: false }),
  checkAllFilesAccess: () => ({ enabled: false }),
  checkDndPermission: () => ({ granted: false }),
  isBatteryOptimizationIgnored: () => ({ isIgnoring: false }),
  checkAccessibility: () => ({ enabled: false }),
  checkOverlayPermission: () => ({ enabled: false }),
  runSpeedTest: () => ({ latencyMs: 3, uploadSpeedMbps: 100, downloadSpeedMbps: 200 }),
  renameDevice: (() => 'Renamed') as () => string,
  requestPairing: () => '123456',
  requestPairingByIp: () => null,
  openPairingWindow: () => ({ fingerprint: 'fp', token: 'tok' }),
  refreshPairingToken: () => 'tok2',
  openGuestQr: () => ({ fingerprint: 'fp', token: 'tok' }),
  refreshGuestQr: () => 'tok2',
  getAudioSinkDevices: () => [],
  getAudioOutputDevices: () => [],
  getLocalOutputs: () => ({ outputs: [] }),
  setLocalOutput: () => undefined,
  stopLocalOutputs: () => undefined,
  getAudioSinkListeners: () => [],
  getAudioSinkStatus: () => ({}),
  startAudioSink: () => ({ started: true, port: 7000 }),
  startRemoteMic: () => ({ started: true, port: 7001 }),
  startPortalReceive: () => ({ started: true, port: 7002 }),
  getRemoteMicListeners: () => [],
  getRemoteMicStatus: () => ({}),
  getPortalStatus: () => ({}),
  getInputGuestStatus: () => ({}),
  getJoystickStatus: () => ({ driverStatus: 'ready', connectedControllers: [] }),
  checkJoystickDriver: () => ({ driverStatus: 'ready', connectedControllers: [] }),
  takePendingSharedFiles: () => [],
  pickPortalFiles: () => [],
  pickPortalSaveDir: () => null,
  pickCommandFile: () => null,
  getLocationAccess: () => ({ granted: true, precise: true, background: true }),
  getDeviceMountConfig: () => ({ letters: ['L', 'M'], occupiedLetters: [] }),
  vcamStatus: () => ({ supported: false, available: false, registered: false, active: false, connected: false }),
  vcamConnected: () => false,
  vcamNativeStatus: () => ({ available: false, offered: false, live: false, error: null }),
  h264Status: () => ({ supported: true, installed: true }),
  getInternetConnect: () => ({ enabled: false, server: '', defaultServer: '' }),
  getRemoteTailscaleEnabled: () => false,
  getTailscaleStatus: () => ({ running: false, ip: null }),
  getRecentPhotos: () => [],
  getPhotoThumbnail: () => 'data:image/jpeg;base64,AAAA',
  requestRemoteControlHost: () => true,
  requestCameraHost: () => true,
  fsListRoots: () => [],
  fsReaddir: () => ({ entries: [], hasMore: false }),
  fsThumbnail: () => 'data:image/jpeg;base64,AAAA',
  fsRead: () => '',
  fsCreateDirectory: () => true,
  fsDelete: () => true,
  fsRename: () => true,
  fsDownloadFile: () => true,
  fsPickSavePath: () => null,
  fsPickSaveDirectory: () => null,
  fsMountDevice: () => true,
  fsUnmountDevice: () => true,
  fsUploadItem: () => true,
  fsPickUploadItems: () => [],
  expandDroppedPaths: () => [],
  fsGetStreamUrl: () => 'http://127.0.0.1:9/stream',
  fsCancelTransfer: () => true,
  fsOpenDocument: () => true,
  openExternal: () => ({ method: 'browser' }),
  sendFiles: () => 'transfer-1',
  cameraPreviewFrame: () => new ArrayBuffer(0),
};

export interface FakeLink {
  /** The object installed as window.link. It stays the same object for the whole test file. */
  readonly api: LinkApi;
  /** The spy behind a member; set answers with mockResolvedValue / mockImplementation. */
  mock<K extends LinkMethod>(name: K): Mock<MethodOf<K>>;
  /** Calls every live subscriber of an `on*` event, as the native side would. */
  emit<K extends LinkEvent>(name: K, ...args: Parameters<CallbackOf<K>>): void;
  /** How many live subscribers an event has (to check that unmounting unsubscribes). */
  listenerCount(name: LinkEvent): number;
  /** Makes members absent, for code paths that check whether the platform has them. */
  remove(...names: (keyof LinkApi)[]): void;
  /** Makes `supports` answer false for these features (every feature is supported otherwise). */
  unsupport(...features: LinkFeature[]): void;
  /** Sets `isMobile`. */
  setMobile(mobile: boolean): void;
  /** Forgets all spies, answers, subscribers and removals. Runs after every test (src/test/setup.ts). */
  reset(): void;
}

function create(): FakeLink {
  const spies = new Map<string, Mock<AnyFn>>();
  const listeners = new Map<string, Set<AnyFn>>();
  const removed = new Set<string>();
  const unsupported = new Set<LinkFeature>();
  let mobile = false;

  const spyFor = (name: string): Mock<AnyFn> => {
    let spy = spies.get(name);
    if (spy) return spy;
    if (/^on[A-Z]/.test(name)) {
      spy = vi.fn((cb: AnyFn) => {
        const set = listeners.get(name) ?? new Set<AnyFn>();
        set.add(cb);
        listeners.set(name, set);
        return () => {
          set.delete(cb);
        };
      }) as unknown as Mock<AnyFn>;
    } else if (name === 'supports') {
      spy = vi.fn((feature: LinkFeature) => !unsupported.has(feature)) as unknown as Mock<AnyFn>;
    } else if (name === 'getPathForFile') {
      spy = vi.fn((file: File) => `C:\\dropped\\${file.name}`) as unknown as Mock<AnyFn>;
    } else {
      const answer = (DEFAULTS as Record<string, (() => unknown) | undefined>)[name];
      spy = vi.fn(() => Promise.resolve(answer ? answer() : undefined)) as unknown as Mock<AnyFn>;
    }
    spies.set(name, spy);
    return spy;
  };

  const api = new Proxy({} as LinkApi, {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (removed.has(prop)) return undefined;
      if (prop === 'isMobile') return mobile;
      // Promise resolution and React DevTools probe for these; the API object is not a thenable.
      if (prop === 'then' || prop === 'toJSON' || prop === '$$typeof') return undefined;
      return spyFor(prop);
    },
    has(_target, prop) {
      return typeof prop === 'string' && !removed.has(prop);
    },
    set() {
      return false;
    },
  });

  return {
    api,
    mock: <K extends LinkMethod>(name: K) => spyFor(name) as unknown as Mock<MethodOf<K>>,
    emit: (name, ...args) => {
      const set = listeners.get(name);
      if (!set) return;
      for (const cb of [...set]) (cb as (...a: unknown[]) => unknown)(...args);
    },
    listenerCount: (name) => listeners.get(name)?.size ?? 0,
    remove: (...names) => names.forEach((n) => removed.add(n)),
    unsupport: (...features) => features.forEach((f) => unsupported.add(f)),
    setMobile: (value) => {
      mobile = value;
    },
    reset: () => {
      spies.clear();
      listeners.clear();
      removed.clear();
      unsupported.clear();
      mobile = false;
    },
  };
}

/**
 * The window.link every jsdom test file starts with (installed by src/test/setup.ts before the file's own
 * imports, because many modules read window.link once at import time). Tests tune it through this handle.
 */
export const fakeLink: FakeLink = create();
