import React, { createContext, useContext, useId, useRef } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { t } from '../i18n';
import './dialogs/dialogs.css';

// The id of the open card's title, so DialogHeader can name the dialog for screen readers.
const TitleIdContext = createContext<string | undefined>(undefined);

interface DialogCardProps {
  children: React.ReactNode;
  onCancel: () => void;
  /** Defaults to 380px (dialogs.css). */
  maxWidth?: string;
  /** Defaults to the overlay's own stacking level. */
  zIndex?: number;
  /** The dialog's accessible name when it has no DialogHeader (otherwise the header names it). */
  ariaLabel?: string;
}

export const DialogCard: React.FC<DialogCardProps> = ({
  children,
  onCancel,
  maxWidth,
  zIndex,
  ariaLabel,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useDialogFocus(cardRef);
  useEscapeAndBack(onCancel);
  return (
    <div className="popup-overlay dlg-overlay" style={zIndex === undefined ? undefined : { zIndex }} onClick={onCancel}>
      <div
        ref={cardRef}
        className="card dlg-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={ariaLabel ? undefined : titleId}
        aria-label={ariaLabel}
        tabIndex={-1}
        style={maxWidth === undefined ? undefined : { maxWidth }}
        onClick={(e) => e.stopPropagation()}
      >
        <TitleIdContext.Provider value={titleId}>{children}</TitleIdContext.Provider>
      </div>
    </div>
  );
};

interface DialogHeaderProps {
  title: string;
  subtitle?: string;
}

const DialogHeader: React.FC<DialogHeaderProps> = ({ title, subtitle }) => (
  <>
    <h2 id={useContext(TitleIdContext)} className="dlg-card-title">{title}</h2>
    {subtitle && <div className="dlg-card-sub">{subtitle}</div>}
  </>
);

interface DialogFooterProps {
  onCancel: () => void;
  onConfirm: () => void;
  cancelLabel?: string;
  confirmLabel?: string;
  danger?: boolean;
  confirmDisabled?: boolean;
}

const DialogFooter: React.FC<DialogFooterProps> = ({
  onCancel,
  onConfirm,
  cancelLabel = t('common.cancel'),
  confirmLabel = t('common.confirm'),
  danger = false,
  confirmDisabled = false,
}) => (
  <div className="dlg-footer">
    <button onClick={onCancel} className="dlg-footer-cancel">
      {cancelLabel}
    </button>
    <button
      onClick={onConfirm}
      disabled={confirmDisabled}
      className={danger ? 'dlg-footer-confirm dlg-footer-confirm--danger' : 'dlg-footer-confirm'}
    >
      {confirmLabel}
    </button>
  </div>
);

interface ModalCloseButtonProps {
  onClose: () => void;
  ariaLabel?: string;
}

export const ModalCloseButton: React.FC<ModalCloseButtonProps> = ({ onClose, ariaLabel = t('common.close') }) => (
  <button onClick={onClose} aria-label={ariaLabel} className="dlg-close">
    <span aria-hidden="true">&times;</span>
  </button>
);

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel = t('common.confirm'),
  cancelLabel = t('common.cancel'),
  onConfirm,
  onCancel,
}) => {
  return (
    <DialogCard onCancel={onCancel}>
      <DialogHeader title={title} subtitle={message} />
      <DialogFooter
        onCancel={onCancel}
        onConfirm={onConfirm}
        cancelLabel={cancelLabel}
        confirmLabel={confirmLabel}
        danger
      />
    </DialogCard>
  );
};

interface InputDialogProps {
  title: string;
  subtitle: string;
  value: string;
  onChange: (val: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const InputDialog: React.FC<InputDialogProps> = ({
  title,
  subtitle,
  value,
  onChange,
  onSubmit,
  onCancel,
  confirmLabel = t('common.confirm'),
  cancelLabel = t('common.cancel'),
}) => {
  return (
    <DialogCard onCancel={onCancel}>
      <DialogHeader title={title} subtitle={subtitle} />
      <input
        type="text"
        aria-label={title}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus
        onKeyDown={(e) => e.key === 'Enter' && onSubmit()}
        className="dlg-input dlg-card-input"
      />
      <DialogFooter
        onCancel={onCancel}
        onConfirm={onSubmit}
        cancelLabel={cancelLabel}
        confirmLabel={confirmLabel}
      />
    </DialogCard>
  );
};


interface DeleteConfirmDialogProps {
  names: string[];
  includesFolders: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const DELETE_WORD = t('common.deleteWord');
const DELETE_LIST_MAX = 5;

/** Deleting from another device is permanent (there is no recycle bin on the other end), so the
 *  items are listed and the button stays disabled until the word is typed. */
export const DeleteConfirmDialog: React.FC<DeleteConfirmDialogProps> = ({ names, includesFolders, onConfirm, onCancel }) => {
  const [typed, setTyped] = React.useState('');
  const confirmed = typed.trim().toLowerCase() === DELETE_WORD;
  const count = names.length;
  const shown = names.slice(0, DELETE_LIST_MAX);
  // The word is shown in bold, so the sentence is split around its placeholder.
  const [typeBefore, typeAfter = ''] = t('common.typeToConfirm', { word: '{word}' }).split('{word}');
  return (
    <DialogCard onCancel={onCancel}>
      <DialogHeader
        title={count === 1 ? t('common.deleteOneTitle') : t('common.deleteManyTitle', { count })}
        subtitle={includesFolders ? `${t('common.cannotUndo')} ${t('common.foldersIncluded')}` : t('common.cannotUndo')}
      />
      <ul className="dlg-delete-list">
        {shown.map((name) => (
          <li key={name} className="dlg-delete-item">{name}</li>
        ))}
        {count > shown.length && <li className="dlg-delete-more">{t('common.andMore', { count: count - shown.length })}</li>}
      </ul>
      <label className="dlg-confirm-label">
        <span>{typeBefore}<strong className="dlg-confirm-word">{DELETE_WORD}</strong>{typeAfter}</span>
        <input
          type="text"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && confirmed && onConfirm()}
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="dlg-input dlg-card-input"
        />
      </label>
      <DialogFooter onCancel={onCancel} onConfirm={onConfirm} confirmLabel={t('common.delete')} confirmDisabled={!confirmed} danger />
    </DialogCard>
  );
};
