import React, { useId, useRef } from 'react';
import { BellRing } from 'lucide-react';
import { t } from '../../i18n';
import './app.css';
import { useDialogFocus } from '../../hooks/useDialogFocus';

/**
 * Full-screen alert while this device is ringing (a paired device used Find My Device). An alert dialog:
 * screen readers announce it, and Stop takes focus so Enter, Space or a TV remote's OK silences it at once.
 */
const RingingAlert: React.FC<{ onStop: () => void }> = ({ onStop }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const bodyId = useId();
  useDialogFocus(ref);
  return (
    <div
      ref={ref}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-tv-layer=""
      className="app-ring"
    >
      <div aria-hidden="true" className="app-ring-icon">
        <BellRing size={40} color="#4cc3f5" strokeWidth={2.2} />
      </div>
      <h2 id={titleId} className="app-ring-title">{t('common.ring.title')}</h2>
      <p id={bodyId} className="app-ring-body">{t('common.ring.body')}</p>

      <button type="button" data-tv-initial="" onClick={onStop} className="app-ring-stop">
        {t('common.ring.stop')}
      </button>
    </div>
  );
};

export default RingingAlert;
