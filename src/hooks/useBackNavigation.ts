import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { pushBackHandler, handleHardwareBack } from '../utils/backNav';
import { IS_ANDROID } from '../utils/platform';
import { reportFailure } from '../utils/reportFailure';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { SetModal } from './useModal';
import type { PairRequest } from './usePairing';
import type { RemoteControlMode } from './useRemoteSessions';
import { link as linkApi } from '../bridge/link';


interface BackNavigationState {
  activeTab: string;
  handleSetActiveTab: (tab: string) => void;
  walkieTalkieOpen: boolean;
  setWalkieTalkieOpen: Dispatch<SetStateAction<boolean>>;
  activeModal: ModalDialogProps | null;
  setActiveModal: SetModal;
  activePairRequest: PairRequest | null;
  setActivePairRequest: Dispatch<SetStateAction<PairRequest | null>>;
  activeRemoteControlMode: RemoteControlMode | null;
  activeRemoteControlDeviceId: string | null;
  setActiveRemoteControlMode: Dispatch<SetStateAction<RemoteControlMode | null>>;
  setActiveRemoteControlDeviceId: Dispatch<SetStateAction<string | null>>;
}

/**
 * The app root's Android back handlers. They live together because the back stack asks the most recently
 * pushed handler first, so the order these effects run in is part of the behaviour: keep it.
 * Everything passed in must be state or a stable setter, or a handler would be re-pushed on every render.
 */
export function useBackNavigation({
  activeTab,
  handleSetActiveTab,
  walkieTalkieOpen,
  setWalkieTalkieOpen,
  activeModal,
  setActiveModal,
  activePairRequest,
  setActivePairRequest,
  activeRemoteControlMode,
  activeRemoteControlDeviceId,
  setActiveRemoteControlMode,
  setActiveRemoteControlDeviceId,
}: BackNavigationState) {
  // MainActivity forwards the hardware back press as a 'linkHardwareBack' DOM event so in-app navigation
  // handles it first. This root-level handler returns to the Devices tab; when already there, nothing
  // claims the press and the app is minimized (see the listener below).
  useEffect(() => {
    if (!IS_ANDROID) return;
    return pushBackHandler(() => {
      if (activeTab !== 'devices') {
        handleSetActiveTab('devices');
        return true;
      }
      return false;
    });
  }, [activeTab, handleSetActiveTab]);

  // Walkie Talkie's modal lives at the app root rather than in ToolsTab, so it registers its own
  // back handler.
  useEffect(() => {
    if (!walkieTalkieOpen) return;
    return pushBackHandler(() => {
      setWalkieTalkieOpen(false);
      return true;
    });
  }, [walkieTalkieOpen, setWalkieTalkieOpen]);

  // Back closes the generic ModalDialog.
  useEffect(() => {
    if (!activeModal) return;
    return pushBackHandler(() => {
      if (activeModal.onCancel) activeModal.onCancel();
      else if (activeModal.onConfirm) activeModal.onConfirm();
      else setActiveModal(null);
      return true;
    });
  }, [activeModal, setActiveModal]);

  // Back on an incoming pair request declines it without blocking, like the Reject button.
  useEffect(() => {
    if (!activePairRequest) return;
    return pushBackHandler(() => {
      reportFailure(linkApi.rejectPairing(activePairRequest.deviceId, false), 'nav.pairRequest.rejectFailed');
      setActivePairRequest(null);
      return true;
    });
  }, [activePairRequest, setActivePairRequest]);

  // Back exits the active remote input overlay.
  useEffect(() => {
    if (!activeRemoteControlMode) return;
    return pushBackHandler(() => {
      if (activeRemoteControlMode === 'presenter' && activeRemoteControlDeviceId && linkApi) {
        // Only hides the pointer on the other screen; the session is ending either way.
        linkApi.sendPresenterStop(activeRemoteControlDeviceId).catch(() => {});
      }
      setActiveRemoteControlMode(null);
      setActiveRemoteControlDeviceId(null);
      return true;
    });
  }, [activeRemoteControlMode, activeRemoteControlDeviceId, setActiveRemoteControlMode, setActiveRemoteControlDeviceId]);

  useEffect(() => {
    if (!IS_ANDROID) return;
    const onHardwareBack = () => {
      // A failed minimize leaves the app on screen, which is what Back did before; nothing to report.
      if (!handleHardwareBack()) linkApi.minimizeApp().catch(() => {});
    };
    window.addEventListener('linkHardwareBack', onHardwareBack);
    return () => window.removeEventListener('linkHardwareBack', onHardwareBack);
  }, []);
}
