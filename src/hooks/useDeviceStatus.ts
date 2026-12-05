import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { collectSubscriptions } from '../utils/subscriptions';
import { mutatePeer, withEntry, type PeerMap } from '../state/peerMaps';
import type { CommandEntry, VolumeSink } from '../types/peer';
import { link as linkApi } from '../bridge/link';


/**
 * State packets paired devices send about themselves (battery, lock, ringing, flashlight, do not
 * disturb, media, volume, command lists), folded into the device list or kept beside it.
 */
export function useDeviceStatus(peers: PeerMap, setPeers: Dispatch<SetStateAction<PeerMap>>, addLog: (msg: string) => void) {
  const [volumeSinks, setVolumeSinks] = useState<Map<string, VolumeSink[]>>(new Map());
  // Whitelists received from peers, so any device can view a paired desktop's commands.
  const [peerCommandLists, setPeerCommandLists] = useState<Map<string, Record<string, CommandEntry>>>(new Map());
  const [isRingingLocal, setIsRingingLocal] = useState<boolean>(false);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    events.onClipboardReceived((deviceId: string) => {
      addLog(`Clipboard content synced from ${deviceId.slice(0, 8)}`);
    });

    events.onBatteryReceived((deviceId: string, isCharging: boolean, currentCharge: number) => {
      setPeers((prev) => mutatePeer(prev, deviceId, (peer) => {
        peer.battery = { isCharging, currentCharge };
      }));
    });

    events.onFindMyDeviceTriggered((deviceId: string) => {
      addLog(`Remote ring alarm triggered by ${deviceId.slice(0, 8)}`);
      setIsRingingLocal(true);
    });

    events.onFindMyDeviceStopped((deviceId?: string) => {
      addLog(`Ring alarm stopped`);
      setIsRingingLocal(false);
      setPeers((prev) => {
        const copy = new Map(prev);
        if (deviceId && copy.has(deviceId)) {
          const p = copy.get(deviceId);
          if (p) p.isRinging = false;
        } else {
          copy.forEach((p) => {
            p.isRinging = false;
          });
        }
        return copy;
      });
    });

    events.onLockStateReceived((deviceId: string, isLocked: boolean) => {
      setPeers((prev) => mutatePeer(prev, deviceId, (peer) => { peer.isLocked = isLocked; }));
    });

    events.onLockResultReceived((deviceId: string, success: boolean) => {
      addLog(`Lock command result from ${deviceId.slice(0, 8)}: success=${success}`);
    });

    events.onCommandListReceived((deviceId: string, receivedCommands: Record<string, CommandEntry>) => {
      setPeerCommandLists((prev) => withEntry(prev, deviceId, receivedCommands));
    });

    events.onSystemVolumeReceived((deviceId: string, body) => {
      setVolumeSinks((prev) => withEntry(prev, deviceId, body.sinkList || []));
    });

    events.onFlashlightStateReceived((deviceId: string, enabled: boolean) => {
      // Button visibility comes from allowedCapabilities (see onPeerCapabilitiesReceived), not
      // from this value.
      setPeers((prev) => mutatePeer(prev, deviceId, (peer) => { peer.flashlight = enabled; }));
    });

    events.onDndStateReceived((deviceId: string, enabled: boolean, granted: boolean) => {
      setPeers((prev) => mutatePeer(prev, deviceId, (peer) => { peer.dnd = { enabled, granted }; }));
    });

    events.onMprisStateReceived((deviceId: string, body) => {
      addLog(`[Media] Received from ${deviceId}: "${body.title}" by ${body.artist}, playing: ${body.isPlaying}`);
      // Stored per device so one device's media never shows on another device's panel.
      setPeers((prev) => mutatePeer(prev, deviceId, (peer) => {
        peer.mprisState = {
          title: body.title,
          artist: body.artist,
          player: body.player,
          isPlaying: body.isPlaying,
        };
      }));
    });

    events.onSpeedTestProgress((deviceId: string, message: string) => {
      addLog(`[SpeedTest] Progress from ${deviceId.slice(0, 8)}: ${message}`);
    });

    return unsubscribeAll;
  }, [addLog, setPeers]);

  // A peer sends its volume sinks once, when the connection is established, and again only when they
  // change. If that packet arrives before this side is ready it is lost, and the volume control stays
  // missing until a reload asks again. So when a connected peer that may share volume has sent no sinks
  // yet, ask for its state again a few times.
  const peersWithoutVolume = Array.from(peers.values())
    .filter((p) => p.trusted && p.connected
      && (p.allowedCapabilities === undefined || p.allowedCapabilities.includes('systemvolume'))
      && !volumeSinks.has(p.deviceId))
    .map((p) => p.deviceId)
    .sort()
    .join(',');
  useEffect(() => {
    if (!peersWithoutVolume) return;
    const timers = [1500, 4000, 10000].map((delay) =>
      setTimeout(() => { linkApi.resyncDevices().catch(() => {}); }, delay));
    return () => timers.forEach(clearTimeout);
  }, [peersWithoutVolume]);

  const handleLocalStopRinging = async () => {
    addLog('Stopping alarm ring locally...');
    await linkApi.stopRingingLocal();
    setIsRingingLocal(false);
  };

  return { volumeSinks, setVolumeSinks, peerCommandLists, isRingingLocal, handleLocalStopRinging };
}
