import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import type { ModalDialogProps } from '../components/ModalDialog';
import { t } from '../i18n';

export type SetModal = Dispatch<SetStateAction<ModalDialogProps | null>>;
/** Shows a one-button information dialog that closes itself. */
export type ShowInfo = (title: string, message: string, confirmLabel?: string) => void;

/** The app's single generic ModalDialog. */
export function useModal() {
  const [activeModal, setActiveModal] = useState<ModalDialogProps | null>(null);
  const showInfo = useCallback<ShowInfo>((title, message, confirmLabel = t('common.ok')) => {
    setActiveModal({ type: 'info', title, message, confirmLabel, onConfirm: () => setActiveModal(null) });
  }, []);
  return { activeModal, setActiveModal, showInfo };
}
