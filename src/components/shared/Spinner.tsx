import React from 'react';
import { t } from '../../i18n';

/** A loading indicator that screen readers announce. It spins only while shown (and not at all with
 *  reduced motion, see index.css), so it costs nothing once the content arrives. */
const Spinner: React.FC<{ label?: string; size?: number; inline?: boolean }> = ({ label, size = 18, inline = false }) => (
  <div className={inline ? 'spinner spinner-inline' : 'spinner'} role="status" aria-live="polite">
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="spin">
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
    <span className="spinner-label">{label ?? t('common.loading')}</span>
  </div>
);

export default Spinner;
