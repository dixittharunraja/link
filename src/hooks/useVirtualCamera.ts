import { useEffect } from 'react';
import { IS_ANDROID } from '../utils/platform';
import type { PeerMap } from '../state/peerMaps';

// The camera manager is desktop-only, so it is loaded on demand rather than shipped in every platform's
// startup bundle. Calls are chained on the one import promise, so they still run in order.
const loadCameraManager = () => import('../utils/cameraManager').then((m) => m.cameraManager);

/** Keeps the desktop's virtual webcam told which paired phones it may use. */
export function useVirtualCamera(peers: PeerMap) {
  // Starts the virtual webcam's on-demand watcher (desktop only; it does nothing unless the user turned it on).
  useEffect(() => {
    if (!IS_ANDROID) void loadCameraManager().then((m) => m.init()).catch(() => {});
  }, []);

  // Phones that are connected and have switched on "Allow Camera as Webcam" for this PC. The virtual
  // webcam may only ever use one of these.
  useEffect(() => {
    if (IS_ANDROID) return;
    const eligible = Array.from(peers.values())
      .filter((p) => p.deviceType === 'phone' && p.connected && p.allowedCapabilities?.includes('camera'))
      .map((p) => ({ id: p.deviceId, name: p.name || 'Phone' }));
    void loadCameraManager().then((m) => m.setPhones(eligible)).catch(() => {});
  }, [peers]);
}
