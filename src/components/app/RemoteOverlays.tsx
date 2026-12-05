import React, { lazy, Suspense, type MutableRefObject } from 'react';
// Eager: pointer moves that arrive while it was still loading would be lost, shifting the dot.
import PresenterDotOverlay, { type PresenterMoveHandler } from '../PresenterDotOverlay';
import { useJoystickSettings } from '../../hooks/useJoystickSettings';
import type { useRemoteSessions } from '../../hooks/useRemoteSessions';
import type { PeerMap } from '../../state/peerMaps';
import { GUEST_REMOTE_CONTROL_ID } from '../../utils/platform';
import { t } from '../../i18n';
import { sendQuietly } from '../overlays/sendInput';
import { link as linkApi } from '../../bridge/link';


// A device this one has no name for (a guest host) is called by its kind.
const kindName = (deviceType?: string) =>
  t(deviceType === 'phone' ? 'devices.typePhone' : deviceType === 'tv' ? 'devices.typeTv' : 'devices.typePc');

// Leaving is best effort: the overlay closes either way, and the host drops a guest that went quiet.
const leaveInputGuest = () => sendQuietly(linkApi.leaveInputGuest());

// Split out of the main bundle and loaded the first time they are shown.
const PresenterOverlay = lazy(() => import('../PresenterOverlay'));
const RemoteInputOverlay = lazy(() => import('../RemoteInputOverlay'));
const RemoteControlViewer = lazy(() => import('../RemoteControlViewer'));
const CameraViewer = lazy(() => import('../CameraViewer'));
const JoystickOverlay = lazy(() => import('../JoystickOverlay'));

interface RemoteOverlaysProps {
  remote: ReturnType<typeof useRemoteSessions>;
  peers: PeerMap;
  presenterDotSourceDeviceId: string | null;
  onPresenterDotClose: () => void;
  presenterMoveHandlerRef: MutableRefObject<PresenterMoveHandler | null>;
}

/** The full-screen control surfaces: remote input overlays (mobile only), the presenter dot, viewers. */
const RemoteOverlays: React.FC<RemoteOverlaysProps> = ({
  remote, peers, presenterDotSourceDeviceId, onPresenterDotClose, presenterMoveHandlerRef,
}) => {
  // Joystick settings, used when the controller is launched from DeviceControlPanel.
  const joystickSettings = useJoystickSettings();
  const {
    activeRemoteControlMode: mode,
    activeRemoteControlDeviceId: deviceId,
    activeRemoteControlHostDeviceType: hostDeviceType,
    activeRemoteControlViewerDeviceId: viewerId,
    activeCameraDeviceId: cameraId,
  } = remote;
  const viewerHostType = viewerId === GUEST_REMOTE_CONTROL_ID ? remote.guestRemoteControlHostType : viewerId ? peers.get(viewerId)?.deviceType : undefined;

  return (
    <>
      <Suspense fallback={null}>
      {mode === 'presenter' && deviceId && (
        <PresenterOverlay
          deviceId={deviceId}
          hostDeviceType={hostDeviceType}
          onClose={() => {
            leaveInputGuest();
            remote.closeInput();
            remote.setActiveRemoteControlHostDeviceType(undefined);
          }}
        />
      )}
      </Suspense>

      <Suspense fallback={null}>
      {mode === 'touchpad' && deviceId && (
        <RemoteInputOverlay
          deviceId={deviceId}
          hostDeviceType={hostDeviceType}
          onClose={() => {
            leaveInputGuest();
            remote.closeInput();
          }}
        />
      )}
      </Suspense>

      <Suspense fallback={null}>
      {mode === 'joystick' && deviceId && (
        <JoystickOverlay
          {...joystickSettings}
          host={deviceId}
          onClose={() => {
            sendQuietly(linkApi.sendJoystickBye(deviceId));
            remote.closeInput();
          }}
          onDisconnected={remote.closeInput}
        />
      )}
      </Suspense>

      {/* Mobile-to-mobile presenter: this device is being controlled by a peer */}
      {presenterDotSourceDeviceId && (
        <PresenterDotOverlay
          moveHandlerRef={presenterMoveHandlerRef}
          onClose={onPresenterDotClose}
        />
      )}

      <Suspense fallback={null}>
      {viewerId && (
        <RemoteControlViewer
          deviceId={viewerId}
          deviceName={peers.get(viewerId)?.name || kindName(viewerHostType)}
          hostDeviceType={viewerHostType}
          hostConnected={peers.get(viewerId)?.connected}
          onClose={() => remote.setActiveRemoteControlViewerDeviceId(null)}
          onEndSession={() => remote.setActiveRemoteControlViewerDeviceId(null)}
          secondScreen={remote.remoteControlSecondScreen}
        />
      )}
      </Suspense>

      <Suspense fallback={null}>
      {cameraId && (
        <CameraViewer
          deviceId={cameraId}
          deviceName={peers.get(cameraId)?.name || t('devices.typePhone')}
          onClose={() => remote.setActiveCameraDeviceId(null)}
        />
      )}
      </Suspense>
    </>
  );
};

export default RemoteOverlays;
