import React, { useSyncExternalStore } from 'react';
import { ShieldCheck } from 'lucide-react';
import { DialogCard } from '../DialogCard';
import { permissionReason } from '../../utils/permission-reasons';
import { answerDisclosure, getDisclosure, subscribeDisclosure } from '../../utils/permissionPrompt';
import { t } from '../../i18n';
import './app.css';

/**
 * The prominent disclosure shown before Link asks Android for a sensitive permission (utils/permissionPrompt).
 * It says what the permission is for and that it stays on this user's own devices; "Continue" opens
 * Android's request, "Not now" leaves the feature off. Continue takes focus, so OK on a TV remote works.
 */
const PermissionDisclosure: React.FC = () => {
  const pending = useSyncExternalStore(subscribeDisclosure, getDisclosure, getDisclosure);
  if (!pending) return null;
  const info = permissionReason(pending.key);
  const title = info?.title ?? t('common.permission.title');
  return (
    <DialogCard onCancel={() => answerDisclosure(false)} maxWidth="440px" zIndex={30000} ariaLabel={title}>
      <div className="app-disclosure-head">
        <ShieldCheck size={22} aria-hidden="true" className="app-disclosure-icon" />
        <h2 className="app-disclosure-title">{title}</h2>
      </div>
      {info && <p className="app-disclosure-reason">{info.reason}</p>}
      <p className="app-disclosure-privacy">{t('common.permission.privacy')}</p>
      <div className="app-disclosure-actions">
        <button
          type="button"
          className="app-disclosure-btn app-disclosure-later"
          onClick={() => answerDisclosure(false)}
        >
          {t('common.permission.notNow')}
        </button>
        <button
          type="button"
          className="app-disclosure-btn app-disclosure-continue"
          data-autofocus
          data-tv-initial
          onClick={() => answerDisclosure(true)}
        >
          {t('common.permission.continue')}
        </button>
      </div>
    </DialogCard>
  );
};

export default PermissionDisclosure;
