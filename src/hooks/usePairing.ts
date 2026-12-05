import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { errorMessage } from '../utils/errors';
import { collectSubscriptions } from '../utils/subscriptions';
import { reportFailure } from '../utils/reportFailure';
import { parsePairingQr } from '../utils/qr';
import { mutatePeer, type PeerMap } from '../state/peerMaps';
import type { DevicePermissions } from './useDevices';
import type { AppIdentity } from './useLocalSettings';
import type { SetModal, ShowInfo } from './useModal';
import { t } from '../i18n';
import { link as linkApi } from '../bridge/link';


export interface PairRequest {
  deviceId: string;
  deviceName: string;
  deviceType?: string;
  verificationKey: string | null;
  viaQr?: boolean;
}

interface PairingDeps {
  peers: PeerMap;
  peersRef: MutableRefObject<PeerMap>;
  setPeers: Dispatch<SetStateAction<PeerMap>>;
  setDevicePermissions: Dispatch<SetStateAction<DevicePermissions>>;
  refreshDevices: () => void;
  localIdentity: AppIdentity;
  addLog: (msg: string) => void;
  setActiveModal: SetModal;
  showInfo: ShowInfo;
  /** Called once a pairing completes, with the name to show for the new device. */
  onPaired: (deviceId: string, peerName: string) => void;
}

/** Pairing in both directions: requests this device sends (by id, address or scanned QR) and ones it receives. */
export function usePairing({
  peers, peersRef, setPeers, setDevicePermissions, refreshDevices, localIdentity, addLog, setActiveModal, showInfo, onPaired,
}: PairingDeps) {
  const [activePairRequest, setActivePairRequest] = useState<PairRequest | null>(null);
  const activePairRequestRef = useRef(activePairRequest);
  useEffect(() => { activePairRequestRef.current = activePairRequest; }, [activePairRequest]);

  // The latest callback, so the subscription below is made once and never sees a stale one.
  const onPairedRef = useRef(onPaired);
  useEffect(() => { onPairedRef.current = onPaired; });

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    const nameOf = (deviceId: string) => peersRef.current.get(deviceId)?.name
      || (activePairRequestRef.current?.deviceId === deviceId ? activePairRequestRef.current.deviceName : null)
      || deviceId.slice(0, 8);

    events.onIncomingPairRequest((deviceId: string, deviceName: string, deviceType: string | undefined, verificationKey: string | null, viaQr?: boolean) => {
      addLog(`Pair request received from ${deviceName || deviceId.slice(0, 8)}${viaQr ? ' (scanned the QR code)' : `. Code: ${verificationKey}`}`);
      setActivePairRequest({ deviceId, deviceName, deviceType, verificationKey, viaQr });
    });

    events.onPairingBlocked((deviceName: string) => {
      addLog(`Refused a second device using the same QR code: ${deviceName}`);
      showInfo(
        t('devices.pair.blockedTitle'),
        t('devices.pair.blockedBody', { name: deviceName || t('devices.pair.aDevice') }),
      );
    });

    events.onPairingSuccessful((deviceId: string) => {
      const peerName = nameOf(deviceId);
      addLog(`Paired successfully with ${peerName}`);
      setPeers((prev) => mutatePeer(prev, deviceId, (peer) => {
        peer.trusted = true;
        peer.connected = true;
      }));
      refreshDevices();
      // The other device sends its state (what it allows, battery, media and so on) once, the moment it accepts.
      // A reload used to be what asked for it again; ask now, and once more shortly after in case this side was
      // not ready for the first answer.
      linkApi.resyncDevices().catch(() => {});
      setTimeout(() => { linkApi.resyncDevices().catch(() => {}); }, 1500);
      linkApi.getPermissions()
        .then((perms) => setDevicePermissions(perms || {}))
        .catch((err: unknown) => addLog(`Failed to refresh permissions after pairing: ${errorMessage(err)}`));
      onPairedRef.current(deviceId, peerName);
    });

    events.onPairingFailed((deviceId, reason, code) => {
      const peerName = nameOf(deviceId);
      setActivePairRequest((prev) => (prev && prev.deviceId === deviceId ? null : prev));
      addLog(`Pairing failed with ${peerName}: ${reason}`);
      // The user cancelled on one side: nothing to explain.
      if (code === 'cancelled') return;
      const shown = code === 'version' ? t('devices.pair.versionMismatch') : reason;
      showInfo(t('devices.pair.failedTitle'), t('devices.pair.failedBody', { name: peerName, reason: shown }));
    });

    return unsubscribeAll;
  }, [addLog, peersRef, refreshDevices, setDevicePermissions, setPeers, showInfo]);

  // Surfaces pair requests that cannot reach the device, which would otherwise fail silently.
  const showPairingError = (err: unknown) => {
    const reason = typeof err === 'string' ? err : (err as Error)?.message || t('devices.pair.unreachable');
    addLog(`Pairing failed: ${reason}`);
    showInfo(t('devices.pair.startFailedTitle'), reason);
  };

  // A PIN dialog whose only button cancels: a successful pairing replaces it on its own.
  const showPinDialog = (title: string, pin: string, deviceId: string) => {
    setActiveModal({
      type: 'pin',
      title,
      message: t('devices.pair.confirmPin'),
      pin,
      cancelLabel: t('devices.pair.cancel'),
      onCancel: () => {
        reportFailure(linkApi.cancelPairing(deviceId), 'devices.err.cancelPairing');
        setActiveModal(null);
      },
    });
  };

  const handleConnect = (host: string) => {
    // A scanned pairing QR carries the device's key fingerprint and a one-time token beside its addresses.
    const scanned = parsePairingQr(host);
    const rawIps = (scanned ? scanned.addresses : host).split(',').map((s) => s.trim().split(':')[0]);
    const ownIp = localIdentity?.ipAddress;
    const ownIps = localIdentity?.ipAddresses || [];

    // Drop this device's own addresses so it cannot pair with itself.
    const filteredIps = rawIps.filter((ip) => ip !== ownIp && !ownIps.includes(ip) && ip !== '127.0.0.1');

    if (filteredIps.length === 0) {
      showInfo(t('devices.pair.selfTitle'), t('devices.pair.selfBody'));
      addLog(`Blocked manual connection to self IPs: ${rawIps.join(', ')}`);
      return;
    }

    const targetHost = filteredIps.join(',');
    addLog(`Sending manual pair request to ${targetHost}...`);
    linkApi.requestPairingByIp(targetHost, scanned ? { fingerprint: scanned.fingerprint, token: scanned.token } : undefined).then((res) => {
      if (res && res.deviceId && !res.pin) {
        // The other device never sent its pairing nonce; onPairingFailed already says why (often: update Link).
        addLog(`Pairing with ${res.deviceId.slice(0, 8)} did not start`);
      } else if (res && res.verified && res.deviceId) {
        addLog(`Pairing requested with ${res.deviceId.slice(0, 8)}. Verified by its QR code.`);
        setActiveModal({
          type: 'info',
          title: t('devices.pair.waitingTitle'),
          message: t('devices.pair.waitingBody'),
          confirmLabel: t('devices.pair.cancel'),
          onConfirm: () => {
            reportFailure(linkApi.cancelPairing(res.deviceId), 'devices.err.cancelPairing');
            setActiveModal(null);
          },
        });
      } else if (res && res.pin && res.deviceId) {
        addLog(`Pairing requested with ${res.deviceId.slice(0, 8)}. Pin: ${res.pin}`);
        showPinDialog(t('devices.pair.initiatedTitle'), res.pin, res.deviceId);
      } else {
        // Shown, not only logged: a scan that silently does nothing looks like a broken scanner.
        showPairingError(`No answer from ${targetHost}. Check that both devices are on the same network, then try again.`);
      }
    }).catch((err: unknown) => showPairingError(err));
  };

  const handlePair = (id: string) => {
    const peerName = peers.get(id)?.name || id.slice(0, 8);
    linkApi.requestPairing(id).then((pin) => {
      // No code: the other device never answered the request; onPairingFailed explains.
      if (!pin) {
        addLog(`Pairing with ${peerName} did not start`);
        return;
      }
      addLog(`Pairing requested with ${peerName}. Pin: ${pin}`);
      showPinDialog(`Pairing with ${peerName}`, pin, id);
    }).catch((err: unknown) => showPairingError(err));
  };

  return { activePairRequest, setActivePairRequest, handleConnect, handlePair };
}
