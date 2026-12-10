import React, { useState, useEffect, lazy, Suspense } from 'react';
import { t } from '../i18n';
import { toast } from '../utils/toast';
import { errorMessage } from '../utils/errors';
import { ConfirmDialog } from './DialogCard';
import { ScannerModal } from './ModalDialog';
import { PeerDevice, VolumeSink, CommandEntry } from '../types/peer';
import type { DevicePermissions, DiscoveredDevice, PermissionKey } from '../types/link';
import PeerList from './connections/PeerList';
import AddDevicePanel from './connections/AddDevicePanel';
import { nearbyDevices, pairedPeers } from './connections/peerLists';
import { usePairingQr } from './connections/usePairingQr';
import { useBackClose } from './connections/useBackClose';
import { link } from '../bridge/link';
import './connections/connections.css';
import { unsetPermission } from '../utils/permissionPresets';

// Full-screen overlay (it shares code with the touchpad overlay), loaded the first time it is opened.
const RemoteKeyboardOverlay = lazy(() => import('./RemoteKeyboardOverlay'));

// The device panel (with its photo strip and locate dialog) and the permissions dialog open on a tap, so they
// are kept out of the startup bundle and fetched once the app is idle.
const loadControlPanel = () => import('./DeviceControlPanel');
const loadPermissionsModal = () => import('./DevicePermissionsModal');
const DeviceControlPanel = lazy(loadControlPanel);
const DevicePermissionsModal = lazy(loadPermissionsModal);

type MediaAction = 'Previous' | 'PlayPause' | 'Next';
type ConfirmAction = { type: 'remove-device'; deviceId: string; name: string } | { type: 'exit-pool' };

interface ConnectionsTabProps {
  peers: Map<string, PeerDevice>;
  localDeviceType?: string;
  /** This device's addresses, joined; when they change (a new network) the pairing QR is drawn again. */
  localAddresses?: string;
  volumeSinks: Map<string, VolumeSink[]>;
  onPair: (id: string) => void;
  onToggleRing: (id: string) => void;
  onLock: (id: string) => void;
  onToggleFlashlight: (id: string) => void;
  onToggleDnd: (id: string) => void;
  onSpeedTest: (id: string) => void;
  peerCommandLists: Map<string, Record<string, CommandEntry>>;
  onRunCommandTrigger: (deviceId: string, key: string) => void;
  onUnpair: (id: string) => void;
  onSetVolume: (id: string, sinkName: string, vol: number) => void;
  onToggleMute: (id: string, sinkName: string) => void;
  onShowPresenter?: (id: string) => void;
  onShowTouchpad?: (id: string) => void;
  onShowJoystick?: (id: string) => void;
  onShowRemoteControl?: (id: string) => void;
  onShowCamera?: (id: string) => void;
  onShowSecondScreen?: (id: string) => void;
  devicePermissions?: DevicePermissions;
  onSetPermission?: (deviceId: string, permKey: PermissionKey, allowed: boolean) => void;
  onRenameTrustedDevice?: (deviceId: string, newName: string) => void;
  activeSpeedTestDeviceId?: string | null;
  discoveredPeers?: Map<string, DiscoveredDevice>;
  visibilityEnabled?: boolean;
  onVisibilityToggle?: (enabled: boolean) => void;
  onConnect?: (host: string) => void;
  showAddDevice?: boolean;
  onSetShowAddDevice?: (show: boolean) => void;
}

const ExitIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

const ConnectionsTab: React.FC<ConnectionsTabProps> = ({
  peers,
  localDeviceType,
  localAddresses,
  volumeSinks,
  onPair,
  onToggleRing,
  onLock,
  onToggleFlashlight,
  onToggleDnd,
  onSpeedTest,
  peerCommandLists,
  onRunCommandTrigger,
  onUnpair,
  onSetVolume,
  onToggleMute,
  onShowPresenter,
  onShowTouchpad,
  onShowJoystick,
  onShowRemoteControl,
  onShowCamera,
  onShowSecondScreen,
  devicePermissions = {},
  onSetPermission,
  onRenameTrustedDevice,
  activeSpeedTestDeviceId,
  discoveredPeers,
  visibilityEnabled = false,
  onVisibilityToggle,
  onConnect,
  showAddDevice,
  onSetShowAddDevice,
}) => {
  const peerList = pairedPeers(peers);
  const [panelDeviceId, setPanelDeviceId] = useState<string | null>(null);
  const [permissionsDeviceId, setPermissionsDeviceId] = useState<string | null>(null);
  const [keyboardDeviceId, setKeyboardDeviceId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const selectedDevice = panelDeviceId ? peers.get(panelDeviceId) : undefined;
  const permissionsDevice = permissionsDeviceId ? peers.get(permissionsDeviceId) : undefined;
  const keyboardDevice = keyboardDeviceId ? peers.get(keyboardDeviceId) : undefined;

  // The parent may own whether Add device is shown (the top bar opens it too); otherwise this tab does.
  const [localShowAddDevice, setLocalShowAddDevice] = useState(false);
  const isAddDeviceVisible = showAddDevice ?? localShowAddDevice;
  const setIsAddDeviceVisible = onSetShowAddDevice || setLocalShowAddDevice;
  const [ipInput, setIpInput] = useState('');
  const [showScannerModal, setShowScannerModal] = useState(false);
  const qrDataUrl = usePairingQr(isAddDeviceVisible, localAddresses);

  // Fetch the device panel's code while idle, so the first tap on a device does not wait for it.
  useEffect(() => {
    const prefetch = () => {
      loadControlPanel().catch(() => {});
      loadPermissionsModal().catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(prefetch, 1500);
    return () => clearTimeout(timer);
  }, []);

  // Back closes this tab's dialogs and panels.
  useBackClose(!!panelDeviceId, () => setPanelDeviceId(null));
  useBackClose(!!permissionsDeviceId, () => setPermissionsDeviceId(null));
  useBackClose(!!keyboardDeviceId, () => setKeyboardDeviceId(null));

  // Media controls for the device whose control panel is open.
  const sendMedia = (action: MediaAction) => {
    const api = link;
    if (!panelDeviceId || !api.sendMprisAction) return;
    const player = selectedDevice?.mprisState?.player || '';
    Promise.resolve(api.sendMprisAction(panelDeviceId, player, action)).catch((err: unknown) =>
      toast.error(t('devices.mediaFailed', { reason: errorMessage(err) })),
    );
  };

  // Unset means off, except for simple controls: both the PC and the phone treat a missing key that way.
  const getPermission = (devId: string, permKey: PermissionKey): boolean =>
    devicePermissions[devId]?.[permKey] ?? unsetPermission(permKey);

  const connectTyped = () => {
    const trimmed = ipInput.trim();
    if (trimmed && onConnect) onConnect(trimmed);
    setIsAddDeviceVisible(false);
  };

  const handleDecodedHost = (host: string) => {
    setShowScannerModal(false);
    setIsAddDeviceVisible(false);
    setIpInput(host);
    onConnect?.(host);
  };

  const exitPool = () => {
    setConfirmAction(null);
    link.exitPool().then(
      () => window.location.reload(),
      (err: unknown) => toast.error(t('devices.exitPoolFailed', { reason: errorMessage(err) })),
    );
  };

  // A full-screen tool replaces the panel it was opened from.
  const closePanelThen = (show?: (id: string) => void) => (id: string) => {
    setPanelDeviceId(null);
    show?.(id);
  };

  const selectedMprisState = selectedDevice?.mprisState || null;

  return (
    <div id="tab-devices" className="tab-content active">
      <PeerList
        peers={peerList}
        discoveredPeers={discoveredPeers}
        onOpen={setPanelDeviceId}
        onRename={(deviceId, name) => onRenameTrustedDevice?.(deviceId, name)}
        onPermissions={setPermissionsDeviceId}
        onRemove={(deviceId, name) => setConfirmAction({ type: 'remove-device', deviceId, name })}
      />

      {/* The one Add device button, there whether or not anything is paired; Exit pool only once something is. */}
      <div className="conn-toolbar">
        <button
          type="button"
          className="conn-toolbar-btn conn-add-toggle"
          onClick={() => setIsAddDeviceVisible(true)}
          aria-haspopup="dialog"
        >
          {t('devices.addDevicePlus')}
        </button>
        {peerList.length > 0 && (
          <button
            type="button"
            className="conn-toolbar-btn conn-exit-btn"
            onClick={() => setConfirmAction({ type: 'exit-pool' })}
          >
            <ExitIcon />
            {t('devices.exitPool')}
          </button>
        )}
      </div>

      {isAddDeviceVisible && (
        <AddDevicePanel
          ipInput={ipInput}
          onIpInputChange={setIpInput}
          onConnectTyped={connectTyped}
          onScan={() => setShowScannerModal(true)}
          visibilityEnabled={visibilityEnabled}
          onVisibilityToggle={onVisibilityToggle}
          qrDataUrl={qrDataUrl}
          nearby={nearbyDevices(discoveredPeers, peers)}
          onPairNearby={(id) => {
            onPair(id);
            setIsAddDeviceVisible(false);
          }}
          onClose={() => setIsAddDeviceVisible(false)}
        />
      )}

      <Suspense fallback={null}>
        {panelDeviceId && selectedDevice && (
          <DeviceControlPanel
            deviceId={panelDeviceId}
            device={selectedDevice}
            selectedSinks={volumeSinks.get(panelDeviceId) || []}
            isMediaActive={!!selectedMprisState}
            mprisState={selectedMprisState}
            peerCommands={peerCommandLists.get(panelDeviceId) || {}}
            activeSpeedTestDeviceId={activeSpeedTestDeviceId}
            onClose={() => setPanelDeviceId(null)}
            onPair={onPair}
            onToggleRing={onToggleRing}
            onLock={onLock}
            onSpeedTest={onSpeedTest}
            onToggleFlashlight={onToggleFlashlight}
            onToggleDnd={onToggleDnd}
            onShowPresenter={closePanelThen(onShowPresenter)}
            onShowTouchpad={closePanelThen(onShowTouchpad)}
            onShowJoystick={closePanelThen(onShowJoystick)}
            onShowRemoteControl={closePanelThen(onShowRemoteControl)}
            onShowCamera={closePanelThen(onShowCamera)}
            onShowSecondScreen={onShowSecondScreen ? closePanelThen(onShowSecondScreen) : undefined}
            onShowRemoteInput={setKeyboardDeviceId}
            onRunCommandTrigger={onRunCommandTrigger}
            onSetVolume={onSetVolume}
            onToggleMute={onToggleMute}
            onMprisPrev={() => sendMedia('Previous')}
            onMprisPlay={() => sendMedia('PlayPause')}
            onMprisNext={() => sendMedia('Next')}
          />
        )}

        {permissionsDeviceId && permissionsDevice && (
          <DevicePermissionsModal
            deviceName={permissionsDevice.name}
            localDeviceType={localDeviceType}
            getPermission={(permKey) => getPermission(permissionsDeviceId, permKey)}
            setPermission={(permKey, allowed) => onSetPermission?.(permissionsDeviceId, permKey, allowed)}
            onClose={() => setPermissionsDeviceId(null)}
          />
        )}
      </Suspense>

      {keyboardDeviceId && keyboardDevice && (
        <Suspense fallback={null}>
          <RemoteKeyboardOverlay
            deviceId={keyboardDeviceId}
            deviceName={keyboardDevice.name}
            deviceType={keyboardDevice.deviceType}
            mediaVolume={(volumeSinks.get(keyboardDeviceId) || []).find((s) => s.name === 'media')}
            onSetVolume={(sink, vol) => onSetVolume(keyboardDeviceId, sink, vol)}
            onClose={() => setKeyboardDeviceId(null)}
          />
        </Suspense>
      )}

      {confirmAction?.type === 'remove-device' && (
        <ConfirmDialog
          title={t('devices.removeTitle')}
          message={t('devices.removeMessage', { name: confirmAction.name })}
          confirmLabel={t('devices.remove')}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            setConfirmAction(null);
            onUnpair(confirmAction.deviceId);
          }}
        />
      )}

      {confirmAction?.type === 'exit-pool' && (
        <ConfirmDialog
          title={t('devices.exitPool')}
          message={t('devices.exitPoolMessage')}
          confirmLabel={t('devices.exitPool')}
          onCancel={() => setConfirmAction(null)}
          onConfirm={exitPool}
        />
      )}

      <ScannerModal
        open={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onDecoded={handleDecodedHost}
        title={t('devices.scanTitle')}
      />
    </div>
  );
};

export default ConnectionsTab;
