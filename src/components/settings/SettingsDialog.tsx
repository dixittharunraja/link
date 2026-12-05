import React, { useId, useRef } from 'react';
import { ModalCloseButton } from '../DialogCard';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import './settings.css';

/**
 * The frame both Settings dialogs share: a modal backdrop, a labelled dialog with a title and a close button.
 * Escape and Back close it; focus moves in, stays in, and returns to the opener on close.
 */
export const SettingsDialog: React.FC<{
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
}> = ({ title, onClose, wide, children }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useEscapeAndBack(onClose);
  useDialogFocus(dialogRef);
  return (
    <div className="modal">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={wide ? 'modal-content set-dialog set-dialog-wide' : 'modal-content set-dialog'}
      >
        <div className="set-dialog-head">
          <h2 id={titleId} className="set-dialog-title">{title}</h2>
          <ModalCloseButton onClose={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
};
