import { useEffect, useState } from 'react';
import { GUEST_REMOTE_CONTROL_ID } from '../utils/platform';
import type { PeerMap } from '../state/peerMaps';
import type { PeerDevice } from '../types/peer';
import { link as linkApi } from '../bridge/link';


export type RemoteControlMode = 'presenter' | 'touchpad' | 'joystick';

/**
 * Which full-screen control surface is open, if any: a remote input overlay (presenter, touchpad,
 * joystick), a remote control or second-screen viewer, or a phone camera used as this PC's webcam.
 */
export function useRemoteSessions(peers: PeerMap) {
  // Full-screen remote input overlays (mobile only).
  const [activeRemoteControlMode, setActiveRemoteControlMode] = useState<RemoteControlMode | null>(null);
  const [activeRemoteControlDeviceId, setActiveRemoteControlDeviceId] = useState<string | null>(null);
  // Type of the controlled device, so PresenterOverlay can pick portrait or landscape to match it.
  const [activeRemoteControlHostDeviceType, setActiveRemoteControlHostDeviceType] = useState<string | undefined>(undefined);
  const [activeRemoteControlViewerDeviceId, setActiveRemoteControlViewerDeviceId] = useState<string | null>(null);
  // Whether that viewer shows the PC's second screen (phone as an extended display) rather than its main screen.
  const [remoteControlSecondScreen, setRemoteControlSecondScreen] = useState(false);
  // A paired phone whose camera is being used as a webcam on this PC.
  const [activeCameraDeviceId, setActiveCameraDeviceId] = useState<string | null>(null);
  // What kind of device an unpaired remote control viewer is looking at; a paired one has a peer entry.
  const [guestRemoteControlHostType, setGuestRemoteControlHostType] = useState<string | undefined>();


  // A host that kicks or loses the unpaired viewer ends the session; there is no peer state to show it.
  useEffect(() => {
    if (activeRemoteControlViewerDeviceId !== GUEST_REMOTE_CONTROL_ID) return;
    const close = () => setActiveRemoteControlViewerDeviceId(null);
    const unsubClosed = linkApi.onInputGuestClosed(close);
    const unsubError = linkApi.onInputGuestError(close);
    return () => {
      unsubClosed?.();
      unsubError?.();
    };
  }, [activeRemoteControlViewerDeviceId]);

  /** Opens a remote input overlay on `deviceId`. */
  const openInput = (mode: RemoteControlMode, deviceId: string) => {
    setActiveRemoteControlDeviceId(deviceId);
    setActiveRemoteControlMode(mode);
  };

  /** Opens the remote control viewer on a paired device, on its main screen or as its second screen. */
  const openViewer = (deviceId: string, secondScreen: boolean) => {
    setRemoteControlSecondScreen(secondScreen);
    setActiveRemoteControlViewerDeviceId(deviceId);
  };

  /** The same for an unpaired host admitted through the Tools tab. */
  const openGuestViewer = (secondScreen: boolean, hostDeviceType?: string) => {
    setRemoteControlSecondScreen(secondScreen);
    setGuestRemoteControlHostType(hostDeviceType);
    setActiveRemoteControlViewerDeviceId(GUEST_REMOTE_CONTROL_ID);
  };

  const closeInput = () => {
    setActiveRemoteControlMode(null);
    setActiveRemoteControlDeviceId(null);
  };

  const handleToolConnect = async (mode: 'presenter' | 'touchpad', target: string, hostDeviceType?: string) => {
    const rawTarget = target.trim();
    if (!rawTarget) return;

    let targetIp = rawTarget;
    if (targetIp.startsWith('link:')) {
      const parts = targetIp.split(':');
      if (parts.length >= 2) targetIp = parts[1];
    } else if (targetIp.startsWith('http://') || targetIp.startsWith('https://')) {
      targetIp = targetIp.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
    } else if (targetIp.includes(':')) {
      targetIp = targetIp.split(':')[0];
    }

    const normalizeIp = (i: string) => i.replace(/^::ffff:/, '').trim();
    const cleanTargetIp = normalizeIp(targetIp);

    // A paired device matched by id or IP is controlled over its existing connection.
    let matchedPeer: PeerDevice | undefined;
    if (peers.has(rawTarget)) {
      matchedPeer = peers.get(rawTarget);
    } else {
      matchedPeer = Array.from(peers.values()).find((p) => p.ipAddress && normalizeIp(p.ipAddress) === cleanTargetIp);
    }

    if (matchedPeer && matchedPeer.trusted) {
      setActiveRemoteControlDeviceId(matchedPeer.deviceId);
      setActiveRemoteControlMode(mode);
      setActiveRemoteControlHostDeviceType(matchedPeer.deviceType);
      return;
    }

    // Otherwise this is an unpaired guest session. hostDeviceType comes from the admission handshake
    // (see PresenterTab.tsx and RemoteInputTab.tsx) because the typed or scanned target may be a
    // comma-separated list of the host's addresses.
    setActiveRemoteControlDeviceId(cleanTargetIp);
    setActiveRemoteControlMode(mode);
    setActiveRemoteControlHostDeviceType(hostDeviceType);
  };

  return {
    activeRemoteControlMode,
    setActiveRemoteControlMode,
    activeRemoteControlDeviceId,
    setActiveRemoteControlDeviceId,
    activeRemoteControlHostDeviceType,
    setActiveRemoteControlHostDeviceType,
    activeRemoteControlViewerDeviceId,
    setActiveRemoteControlViewerDeviceId,
    remoteControlSecondScreen,
    activeCameraDeviceId,
    setActiveCameraDeviceId,
    guestRemoteControlHostType,
    openInput,
    openViewer,
    openGuestViewer,
    closeInput,
    handleToolConnect,
  };
}
