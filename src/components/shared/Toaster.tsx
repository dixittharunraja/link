import React, { useSyncExternalStore } from 'react';
import { CheckCircle2, Info, AlertTriangle, X } from 'lucide-react';
import { dismissToast, getToasts, subscribeToasts, type ToastKind } from '../../utils/toast';
import { t } from '../../i18n';

const ICONS: Record<ToastKind, typeof Info> = { info: Info, success: CheckCircle2, error: AlertTriangle };

/**
 * Shows the notices queued with utils/toast. Two live regions are always in the DOM (empty when idle) so
 * screen readers announce a notice as it appears: errors assertively, everything else politely. The notices
 * never take focus, so a TV remote's D-pad stays where it was.
 */
const Toaster: React.FC = () => {
  const items = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  const render = (kinds: ToastKind[]) =>
    items
      .filter((i) => kinds.includes(i.kind))
      .map((i) => {
        const Icon = ICONS[i.kind];
        return (
          <div key={i.id} className={`toast toast-${i.kind}`}>
            <Icon size={18} aria-hidden="true" className="toast-icon" />
            <span className="toast-message">{i.message}</span>
            <button type="button" className="toast-close" onClick={() => dismissToast(i.id)} aria-label={t('common.dismiss')}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        );
      });
  return (
    <div className="toast-stack">
      <div role="alert" aria-live="assertive" className="toast-region">
        {render(['error'])}
      </div>
      <div role="status" aria-live="polite" className="toast-region">
        {render(['info', 'success'])}
      </div>
    </div>
  );
};

export default Toaster;
