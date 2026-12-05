import type { PermissionKey } from '../types/link';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { errorMessage } from '../utils/errors';
import { toast } from '../utils/toast';
import { reportFailure } from '../utils/reportFailure';
import { t } from '../i18n';
import { mutatePeer, replacePeer, withEntry, withoutKey, type PeerMap } from '../state/peerMaps';
import type { VolumeSink } from '../types/peer';
import type { DevicePermissions } from './useDevices';
import type { SetModal, ShowInfo } from './useModal';
import { link as linkApi } from '../bridge/link';


interface DeviceActionDeps {
  peers: PeerMap;
  setPeers: Dispatch<SetStateAction<PeerMap>>;
  volumeSinks: Map<string, VolumeSink[]>;
  setVolumeSinks: Dispatch<SetStateAction<Map<string, VolumeSink[]>>>;
  devicePermissions: DevicePermissions;
  setDevicePermissions: Dispatch<SetStateAction<DevicePermissions>>;
  addLog: (msg: string) => void;
  setActiveModal: SetModal;
  showInfo: ShowInfo;
}

/** What the device panel can do to a paired device. Each updates the list at once and rolls back on failure. */
export function useDeviceActions({
  peers, setPeers, volumeSinks, setVolumeSinks, devicePermissions, setDevicePermissions, addLog, setActiveModal, showInfo,
}: DeviceActionDeps) {
  const [activeSpeedTestDeviceId, setActiveSpeedTestDeviceId] = useState<string | null>(null);

  const handleRenameTrustedDevice = async (deviceId: string, newName: string) => {
    try {
      await linkApi.renameTrustedDevice(deviceId, newName);
      setPeers((prev) => replacePeer(prev, deviceId, (peer) => ({ ...peer, name: newName })));
      addLog(`Trusted device ${deviceId.slice(0, 8)} renamed to: ${newName}`);
    } catch (err) {
      showInfo(t('common.err.renameFailed'), errorMessage(err));
    }
  };

  const handleSetPermission = (devId: string, permKey: PermissionKey, allowed: boolean) => {
    const updated = {
      ...devicePermissions,
      [devId]: {
        ...(devicePermissions[devId] || {}),
        [permKey]: allowed
      }
    };
    const previous = devicePermissions[devId]?.[permKey];
    setDevicePermissions(updated);
    linkApi.setPermissions(updated)
      .then(() => addLog(`Permission updated: ${devId.slice(0, 8)} [${permKey}] = ${allowed}`))
      .catch((err: unknown) => {
        // The device still enforces the old value, so the switch must not claim otherwise. Only this
        // key is put back, so a toggle made while the save was in flight is not undone with it.
        setDevicePermissions((current) => {
          const forDevice = { ...(current[devId] || {}) };
          if (previous === undefined) delete forDevice[permKey];
          else forDevice[permKey] = previous;
          return { ...current, [devId]: forDevice };
        });
        // Turning one on asks for a native confirmation first; a "no" there arrives as this rejection.
        const reason = errorMessage(err);
        if (allowed === true && previous !== true) {
          showInfo(t('devices.perm.notTurnedOn'), t('devices.perm.notTurnedOnText', { reason }));
        } else {
          showInfo(t('common.err.permissionNotSaved'), reason);
        }
      });
  };

  const handleToggleRing = (id: string) => {
    const peer = peers.get(id);
    if (!peer) return;
    const ring = !peer.isRinging;
    setPeers((prev) => mutatePeer(prev, id, (p) => { p.isRinging = ring; }));
    reportFailure(
      ring ? linkApi.sendFindMyDevice(id) : linkApi.sendStopRinging(id),
      ring ? 'devices.err.ring' : 'devices.err.stopRing',
      () => setPeers((prev) => mutatePeer(prev, id, (p) => { p.isRinging = !ring; })),
    );
  };

  const handleLock = (id: string) => {
    const peer = peers.get(id);
    if (!peer) return;

    if (peer.isLocked) {
      // Operating systems offer no way to unlock a screen remotely without the user's credentials,
      // so query the peer's actual lock state instead (it may have been unlocked locally).
      linkApi.sendLockStatusRequest(id).catch((err: unknown) => {
        addLog(`Lock status query failed: ${errorMessage(err)}`);
        toast.error(t('common.err.lockStatus', { reason: errorMessage(err) }));
      });
      return;
    }

    setPeers((prev) => mutatePeer(prev, id, (p) => { p.isLocked = true; }));
    linkApi.sendLockRequest(id, true).catch((err: unknown) => {
      setPeers((prev) => mutatePeer(prev, id, (p) => { p.isLocked = false; }));
      addLog(`Lock request failed: ${errorMessage(err)}`);
      toast.error(t('common.err.lock', { reason: errorMessage(err) }));
    });
  };

  const handleToggleFlashlight = (id: string) => {
    const peer = peers.get(id);
    if (!peer) return;
    const target = !peer.flashlight;
    setPeers((prev) => mutatePeer(prev, id, (p) => { p.flashlight = target; }));
    linkApi.sendFlashlightToggle(id, target).catch((err: unknown) => {
      setPeers((prev) => mutatePeer(prev, id, (p) => { p.flashlight = !target; }));
      addLog(`Flashlight failed: ${errorMessage(err)}`);
      toast.error(t('common.err.flashlight', { reason: errorMessage(err) }));
    });
  };

  const handleToggleDnd = (id: string) => {
    const peer = peers.get(id);
    if (!peer) return;
    const target = !(peer.dnd && peer.dnd.enabled);
    setPeers((prev) => mutatePeer(prev, id, (p) => { p.dnd = { enabled: target, granted: p.dnd?.granted ?? true }; }));
    linkApi.sendDndSet(id, target).catch((err: unknown) => {
      setPeers((prev) => mutatePeer(prev, id, (p) => { p.dnd = { enabled: !target, granted: p.dnd?.granted ?? true }; }));
      addLog(`DND set failed: ${errorMessage(err)}`);
      toast.error(t('common.err.dnd', { reason: errorMessage(err) }));
    });
  };

  const handleSpeedTest = (id: string) => {
    addLog(`Speed test started with ${id.slice(0, 8)}...`);
    setActiveSpeedTestDeviceId(id);
    linkApi.runSpeedTest(id)
      .then((res) => {
        addLog(`Speed Test Completed: Latency: ${res.latencyMs}ms, Up: ${res.uploadSpeedMbps} Mbps, Down: ${res.downloadSpeedMbps} Mbps`);
        setActiveModal({
          type: 'speed-test',
          title: t('common.speedResults'),
          speedTestResults: {
            latencyMs: res.latencyMs,
            uploadSpeedMbps: res.uploadSpeedMbps,
            downloadSpeedMbps: res.downloadSpeedMbps,
          },
          confirmLabel: t('common.done'),
          onConfirm: () => setActiveModal(null),
        });
      })
      .catch((err: unknown) => {
        addLog(`Speed Test error: ${errorMessage(err)}`);
        showInfo(t('common.err.speedTest'), errorMessage(err));
      })
      .finally(() => {
        setActiveSpeedTestDeviceId(null);
      });
  };

  const handleUnpair = (id: string) => {
    const peer = peers.get(id);
    setPeers((prev) => withoutKey(prev, id));
    // Still paired on this side, so it goes back in the list.
    reportFailure(linkApi.unpair(id), 'devices.err.unpair', () => {
      if (peer) setPeers((prev) => (prev.has(id) ? prev : withEntry(prev, id, peer)));
    });
  };

  /** Sets one sink's volume in the list, but only while it still shows `from` (a later drag is kept). */
  const showVolume = (id: string, sinkName: string, from: number | undefined, to: number) => {
    setVolumeSinks((prev) => {
      const copy = new Map(prev);
      const list = copy.get(id) || [];
      const updated = list.map((s) => (s.name === sinkName && (from === undefined || s.volume === from) ? { ...s, volume: to } : s));
      copy.set(id, updated);
      return copy;
    });
  };

  const handleSetVolume = (id: string, sinkName: string, vol: number) => {
    const previous = volumeSinks.get(id)?.find((s) => s.name === sinkName)?.volume;
    showVolume(id, sinkName, undefined, vol);
    reportFailure(linkApi.sendSetVolume(id, sinkName, vol), 'devices.err.volume', () => {
      if (previous !== undefined) showVolume(id, sinkName, vol, previous);
    });
  };

  const handleToggleMute = (id: string, sinkName: string) => {
    const list = volumeSinks.get(id) || [];
    const sink = list.find((s) => s.name === sinkName);
    if (sink) {
      reportFailure(linkApi.sendSetMute(id, sinkName, !sink.muted), 'devices.err.mute');
    }
  };

  const handleRunCommandTrigger = (deviceId: string, key: string) => {
    reportFailure(linkApi.sendRunCommandTrigger(deviceId, key), 'devices.err.command');
    addLog(`Triggered command "${key}" on ${deviceId.slice(0, 8)}`);
  };

  return {
    activeSpeedTestDeviceId,
    handleRenameTrustedDevice,
    handleSetPermission,
    handleToggleRing,
    handleLock,
    handleToggleFlashlight,
    handleToggleDnd,
    handleSpeedTest,
    handleUnpair,
    handleSetVolume,
    handleToggleMute,
    handleRunCommandTrigger,
  };
}
