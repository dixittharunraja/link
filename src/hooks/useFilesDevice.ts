import { useEffect, useState } from 'react';
import { hasFileAccess } from '../utils/fileAccess';
import type { PeerMap } from '../state/peerMaps';

/**
 * The device shown in the Files tab, chosen by the switcher in the page header. Kept on an eligible
 * device: falls back to another one if the current device disconnects or loses file access, and picks
 * the first one when nothing is selected, so the tab opens straight onto a file list.
 */
export function useFilesDevice(peers: PeerMap) {
  const [filesSelectedDeviceId, setFilesSelectedDeviceId] = useState<string | null>(null);
  useEffect(() => {
    const eligible = Array.from(peers.values()).filter(hasFileAccess);
    const stillEligible = filesSelectedDeviceId && eligible.some((p) => p.deviceId === filesSelectedDeviceId);
    if (!stillEligible) {
      setFilesSelectedDeviceId(eligible[0]?.deviceId || null);
    }
  }, [peers, filesSelectedDeviceId]);
  return { filesSelectedDeviceId, setFilesSelectedDeviceId };
}
