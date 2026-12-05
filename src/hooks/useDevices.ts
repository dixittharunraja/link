import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../utils/errors';
import { toast } from '../utils/toast';
import { t } from '../i18n';
import { collectSubscriptions } from '../utils/subscriptions';
import { startLocationTracking } from '../utils/deviceLocation';
import { replacePeer, withEntry, withoutKey, type PeerMap } from '../state/peerMaps';
import type { DiscoveredDevice } from '../types/link';
import { link as linkApi } from '../bridge/link';


import type { DevicePermissions } from '../types/link';
export type { DevicePermissions };

/**
 * The device list: paired devices (online or not), devices discovered nearby, and the per-device
 * permissions this device grants. Kept in line with the trust store and the live connections.
 */
export function useDevices(addLog: (msg: string) => void) {
  const [peers, setPeers] = useState<PeerMap>(new Map());
  const [discoveredPeers, setDiscoveredPeers] = useState<Map<string, DiscoveredDevice>>(new Map());
  const [devicePermissions, setDevicePermissions] = useState<DevicePermissions>({});

  const peersRef = useRef(peers);
  useEffect(() => { peersRef.current = peers; }, [peers]);

  // Capability lists that arrived for a device the UI has not created an entry for yet (the packet
  // can beat the device-connected event, or the trusted-device list at startup). Applied as soon as
  // the entry exists, otherwise the control panel would hide every control until a reload.
  const pendingCapabilitiesRef = useRef<Map<string, string[]>>(new Map());

  // A WebView reload rebuilds only this JS layer; the native connections keep running. Query
  // them so connected devices do not show as offline after a reload.
  const reconcileConnectedDevices = useCallback(() => {
    if (!linkApi.getConnectedDevices) return;
    linkApi.getConnectedDevices()
      .then((list) => {
        if (!list || list.length === 0) return;
        setPeers((prev) => {
          const copy = new Map(prev);
          list.forEach((identity) => {
            const existing = copy.get(identity.deviceId);
            copy.set(identity.deviceId, {
              ...existing,
              deviceId: identity.deviceId,
              name: identity.deviceName,
              ipAddress: identity.ipAddress || existing?.ipAddress,
              link: identity.link ?? existing?.link,
              deviceType: identity.deviceType,
              incomingCapabilities: identity.incomingCapabilities || [],
              outgoingCapabilities: identity.outgoingCapabilities || [],
              allowedCapabilities: identity.allowedCapabilities ?? pendingCapabilitiesRef.current.get(identity.deviceId) ?? existing?.allowedCapabilities,
              driveLetter: identity.driveLetter,
              trusted: identity.trusted,
              connected: identity.trusted,
            });
          });
          return copy;
        });
      })
      .catch((err: unknown) => {
        addLog(`Failed to load connected devices: ${errorMessage(err)}`);
        toast.error(t('common.err.loadDevices', { reason: errorMessage(err) }));
      });
  }, [addLog]);

  // Brings the device list in line with the trust store and the live connections. Used after
  // anything that changes who is paired, so the list never waits for a reload to catch up.
  const refreshDevices = useCallback(() => {
    linkApi.getTrustedDevices()
      .then((list) => {
        setPeers((prev) => {
          const copy = new Map(prev);
          list.forEach((d) => {
            const existing = copy.get(d.deviceId);
            copy.set(d.deviceId, existing
              ? {
                  ...existing,
                  name: existing.name || d.deviceName,
                  ipAddress: existing.ipAddress || d.lastKnownIp,
                  // A live connection's own word wins; otherwise a type learned since (from the pool) is taken.
                  deviceType: existing.connected ? existing.deviceType ?? d.deviceType : d.deviceType ?? existing.deviceType,
                  trusted: true,
                }
              : { deviceId: d.deviceId, name: d.deviceName, ipAddress: d.lastKnownIp, deviceType: d.deviceType, trusted: true, connected: false });
          });
          return copy;
        });
      })
      .catch((err: unknown) => addLog(`Failed to refresh trusted devices: ${errorMessage(err)}`));
    reconcileConnectedDevices();
  }, [addLog, reconcileConnectedDevices]);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    linkApi.getPermissions()
      .then((perms) => setDevicePermissions(perms || {}))
      .catch((err: unknown) => addLog(`Failed to fetch permissions: ${errorMessage(err)}`));

    // Trusted devices start out offline; reconcileConnectedDevices marks the live ones.
    linkApi.getTrustedDevices()
      .then((list) => {
        setPeers((prev) => {
          const copy = new Map(prev);
          list.forEach((d) => {
            if (!copy.has(d.deviceId)) {
              copy.set(d.deviceId, {
                deviceId: d.deviceId,
                name: d.deviceName,
                ipAddress: d.lastKnownIp,
                deviceType: d.deviceType,
                trusted: true,
                connected: false,
              });
            }
          });
          return copy;
        });
      })
      .catch((err: unknown) => {
        addLog(`Failed to load trusted devices: ${errorMessage(err)}`);
        toast.error(t('common.err.loadDevices', { reason: errorMessage(err) }));
      });

    reconcileConnectedDevices();

    linkApi.getDiscoveredDevices()
      .then((list) => {
        if (!list || list.length === 0) return;
        setDiscoveredPeers(new Map(list.map((d) => [d.deviceId, d])));
      })
      .catch(() => {});

    events.onDeviceDiscovered?.((info) => {
      setDiscoveredPeers((prev) => withEntry(prev, info.deviceId, info));
      setPeers((prev) => {
        const existing = prev.get(info.deviceId);
        if (existing && info.ipAddress && existing.ipAddress !== info.ipAddress) {
          const copy = new Map(prev);
          copy.set(info.deviceId, { ...existing, ipAddress: info.ipAddress });
          return copy;
        }
        return prev;
      });
    });

    events.onDeviceExpired?.((deviceId: string) => {
      setDiscoveredPeers((prev) => withoutKey(prev, deviceId));
    });

    // Peers send their initial state (volume, battery, lock, media) only when the
    // connection is established, so ask them to resend it after a reload.
    if (linkApi.resyncDevices) {
      linkApi.resyncDevices().catch((err: unknown) => addLog(`Failed to resync devices: ${errorMessage(err)}`));
    }

    events.onDeviceConnected((identity, trusted) => {
      setPeers((prev) => {
        const copy = new Map(prev);
        // Keep the existing entry's battery, lock and ringing state across a
        // reconnect; the peer only resends them when they change.
        const existing = copy.get(identity.deviceId);
        copy.set(identity.deviceId, {
          ...existing,
          deviceId: identity.deviceId,
          name: existing?.name || identity.deviceName,
          ipAddress: identity.ipAddress || existing?.ipAddress,
          link: identity.link,
          deviceType: identity.deviceType,
          incomingCapabilities: identity.incomingCapabilities || [],
          outgoingCapabilities: identity.outgoingCapabilities || [],
          allowedCapabilities: pendingCapabilitiesRef.current.get(identity.deviceId) ?? identity.allowedCapabilities ?? existing?.allowedCapabilities,
          driveLetter: identity.driveLetter,
          trusted,
          connected: trusted,
        });
        return copy;
      });
      addLog(`Device connected: ${identity.deviceName} (trusted=${trusted})`);
    });

    events.onDeviceDisconnected((deviceId: string) => {
      setPeers((prev) => {
        const copy = new Map(prev);
        const peer = copy.get(deviceId);
        if (peer) {
          if (peer.trusted) {
            copy.set(deviceId, {
              ...peer,
              connected: false,
            });
          } else {
            copy.delete(deviceId);
          }
        }
        return copy;
      });
      addLog(`Device disconnected: ${deviceId.slice(0, 8)}`);
    });

    events.onTrustListUpdated?.(() => {
      addLog('Trust list updated from pool');
      refreshDevices();
      // A device learned from the pool connects soon; ask connected devices for their state so nothing waits for a reload.
      linkApi.resyncDevices().catch(() => {});
      linkApi.getPermissions()
        .then((perms) => {
          if (perms) setDevicePermissions(perms);
        })
        .catch(() => {});
    });

    events.onUnpaired((deviceId: string) => {
      addLog(`Unpaired from ${deviceId.slice(0, 8)}`);
      // A paired device is listed as discovered even with its visibility off (it announces itself to paired
      // devices only). Once it is removed that entry must go, or it would appear in Nearby Devices as a
      // stranger; a device that is visible is simply heard again a moment later.
      setDiscoveredPeers((prev) => withoutKey(prev, deviceId));
      setPeers((prev) => withoutKey(prev, deviceId));
      setDevicePermissions((prev) => {
        const copy = { ...prev };
        delete copy[deviceId];
        return copy;
      });
    });

    events.onTrustMismatch((deviceId: string) => {
      addLog(`⚠️ PIN Trust Mismatch for ${deviceId.slice(0, 8)}! Pinned cert mismatch.`);
    });

    // Keeps each paired phone's newest position ("last seen") even while no Locate screen is open.
    startLocationTracking();

    events.onDeviceRenamed((deviceId: string, newName: string) => {
      setPeers((prev) => replacePeer(prev, deviceId, (peer) => ({ ...peer, name: newName })));
      // A device heard on the network but not paired shows its name in the add-device list.
      setDiscoveredPeers((prev) => {
        const heard = prev.get(deviceId);
        return heard ? withEntry(prev, deviceId, { ...heard, deviceName: newName }) : prev;
      });
      addLog(`Device ${deviceId.slice(0, 8)} renamed to: ${newName}`);
    });

    events.onPeerCapabilitiesReceived((deviceId: string, capabilities: string[]) => {
      // The single per-peer visibility signal: every gated control in the device panel checks
      // membership in this list.
      setPeers((prev) => {
        // Remembered even without an entry, so a later device-connected or reconcile picks it up.
        pendingCapabilitiesRef.current.set(deviceId, capabilities);
        return replacePeer(prev, deviceId, (peer) => ({ ...peer, allowedCapabilities: capabilities }));
      });
    });

    events.onDeviceMountChanged?.((deviceId: string, driveLetter?: string) => {
      setPeers((prev) => replacePeer(prev, deviceId, (peer) => ({ ...peer, driveLetter })));
      if (driveLetter) {
        addLog(`File system mounted for device ${deviceId.slice(0, 8)} on drive ${driveLetter}`);
      } else {
        addLog(`File system unmounted for device ${deviceId.slice(0, 8)}`);
      }
    });

    return unsubscribeAll;
  }, [addLog, reconcileConnectedDevices, refreshDevices]);

  return {
    peers,
    setPeers,
    peersRef,
    discoveredPeers,
    devicePermissions,
    setDevicePermissions,
    refreshDevices,
  };
}
