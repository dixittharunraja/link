import React, { lazy } from 'react';
import type { PeerDevice } from '../../types/peer';
import type { ToolId } from './toolList';

// Each tool's panel is only rendered inside its dialog, so it is loaded the first time that tool is opened.
const AudioSinkTab = lazy(() => import('../AudioSinkTab'));
const RemoteMicTab = lazy(() => import('../RemoteMicTab'));
const FileTransferTab = lazy(() => import('../FileTransferTab'));
const JoystickTab = lazy(() => import('../JoystickTab'));
const PresenterTab = lazy(() => import('../PresenterTab'));
const RemoteInputTab = lazy(() => import('../RemoteInputTab'));
const RemoteControlGuestTab = lazy(() => import('../RemoteControlGuestTab'));
const ExtendScreenTab = lazy(() => import('../ExtendScreenTab'));

interface ToolPanelProps {
  tool: ToolId;
  peers: Map<string, PeerDevice>;
  localIdentity: { deviceId: string; deviceName: string; ipAddress?: string; ipAddresses?: string[]; deviceType?: string };
  isMobile: boolean;
  /** Closes the dialog; called before handing a session over to a full-screen view. */
  onClose: () => void;
  onShowPresenter?: (deviceId: string, hostDeviceType?: string) => void;
  onShowTouchpad?: (deviceId: string) => void;
  onShowRemoteControl?: (hostDeviceType?: string) => void;
  onShowExtendScreenGuest?: (hostDeviceType?: string) => void;
  sharedFiles?: string[];
  onSharedFilesHandled?: () => void;
}

/** The body of a tool's dialog. Suspends while the tool's code loads (ToolsTab shows the spinner). */
const ToolPanel: React.FC<ToolPanelProps> = ({
  tool,
  peers,
  localIdentity,
  isMobile,
  onClose,
  onShowPresenter,
  onShowTouchpad,
  onShowRemoteControl,
  onShowExtendScreenGuest,
  sharedFiles,
  onSharedFilesHandled,
}) => {
  // Each launcher closes the dialog first, so the full-screen view it opens is not covered by it.
  const handOff = <A extends unknown[]>(next?: (...args: A) => void) => (...args: A) => {
    onClose();
    next?.(...args);
  };
  switch (tool) {
    case 'audio-sink':
      return <AudioSinkTab peers={peers} localIdentity={localIdentity} isMobile={isMobile} />;
    case 'remote-mic':
      return <RemoteMicTab peers={peers} localIdentity={localIdentity} isMobile={isMobile} />;
    case 'file-transfer':
      return (
        <FileTransferTab
          isMobile={isMobile}
          localIdentity={localIdentity}
          incomingFiles={sharedFiles}
          onIncomingFilesHandled={onSharedFilesHandled}
        />
      );
    case 'joystick':
      return <JoystickTab localIdentity={localIdentity} isMobile={isMobile} />;
    case 'presenter':
      return <PresenterTab localIdentity={localIdentity} isMobile={isMobile} onLaunchPresenter={handOff(onShowPresenter)} />;
    case 'remote-input':
      return <RemoteInputTab localIdentity={localIdentity} isMobile={isMobile} onLaunchTouchpad={handOff((targetId: string) => onShowTouchpad?.(targetId))} />;
    case 'remote-control':
      return (
        <RemoteControlGuestTab localIdentity={localIdentity} isMobile={isMobile} onLaunchViewer={handOff(onShowRemoteControl)} />
      );
    case 'extend-screen':
      return (
        <ExtendScreenTab localIdentity={localIdentity} isMobile={isMobile} onLaunchGuest={handOff(onShowExtendScreenGuest)} />
      );
    default:
      // Walkie Talkie never opens here: its tile opens the instance App keeps mounted.
      return null;
  }
};

export default ToolPanel;
