import { useClaimGuestRequests } from '../../hooks/useGuestRequests';
import React, { lazy, Suspense, useId, useRef } from 'react';
import { ToolModalHeader } from '../ToolModalHeader';
import type { AppIdentity } from '../../hooks/useLocalSettings';
import type { PeerMap } from '../../state/peerMaps';
import { IS_ANDROID } from '../../utils/platform';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { t } from '../../i18n';
import Spinner from '../shared/Spinner';
import '../walkie/walkieModal.css';

// Mounted at startup but never visible until opened, so it can arrive a moment later.
const WalkieTalkieTab = lazy(() => import('../WalkieTalkieTab'));

interface WalkieTalkieModalProps {
  open: boolean;
  onClose: () => void;
  peers: PeerMap;
  localIdentity: AppIdentity;
  onSessionActiveChange: (active: boolean) => void;
}

/**
 * Walkie Talkie's session (peer connections, mixing AudioContext, members) lives only in WalkieTalkieTab's
 * React state, with no native session to resync from on remount. It is therefore mounted permanently at the
 * app root and only shown/hidden, so leaving the Tools tab does not end an active session.
 * While shown it behaves as a modal dialog: focus moves in and is kept there, Escape closes it, and focus
 * returns to the Walkie Talkie tile.
 */
const WalkieTalkieModal: React.FC<WalkieTalkieModalProps> = ({ open, onClose, peers, localIdentity, onSessionActiveChange }) => {
  // Mounted all the time but shown only when open: it answers join requests only while it can be seen.
  useClaimGuestRequests('walkie', open);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, open);
  useEscapeAndBack(onClose, open);
  return (
    // `hidden` as well as the class: it also takes the closed dialog out of the accessibility tree.
    <div className={open ? 'wt-modal-backdrop wt-modal-backdrop--open' : 'wt-modal-backdrop'} hidden={!open}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="wt-modal"
      >
        <ToolModalHeader title={t('common.walkieTalkie')} titleId={titleId} onClose={onClose} />
        <Suspense fallback={<Spinner />}>
          <WalkieTalkieTab
            peers={peers}
            localIdentity={localIdentity}
            isMobile={IS_ANDROID}
            onSessionActiveChange={onSessionActiveChange}
          />
        </Suspense>
      </div>
    </div>
  );
};

export default WalkieTalkieModal;
