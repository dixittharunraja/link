import React from 'react';
import { formatPercent, t } from '../../i18n';
import { MAX_PARTICIPANTS } from './walkieTypes';
import '../../i18n/en/tools';
import './walkie.css';

/** "Participants (n / max)", announced as it changes. */
export const ParticipantCount: React.FC<{ count: number; wrap?: boolean }> = ({ count, wrap = false }) => (
  <div role="status" className={wrap ? 'wt-count wt-count--wrap' : 'wt-count'}>
    {t('tools.walkie.participants', { count, max: MAX_PARTICIPANTS })}
  </div>
);

/** Level of the incoming voices only; the system volume and other sounds are untouched. */
export const VolumeSlider: React.FC<{ volume: number; onChange: (volume: number) => void }> = ({ volume, onChange }) => (
  <div className="flex-row wt-volume">
    <span className="wt-volume-label" aria-hidden="true">{t('tools.volume')}</span>
    <input
      type="range"
      className="wt-volume-input"
      aria-label={t('tools.volume')}
      aria-valuetext={formatPercent(volume)}
      min="0"
      max="1"
      step="0.05"
      value={volume}
      onChange={(e) => onChange(parseFloat(e.target.value))}
    />
  </div>
);

/** An error under the panel it belongs to. */
export const PanelError: React.FC<{ message: string | null; small?: boolean }> = ({ message, small = false }) =>
  message ? <div role="alert" className={small ? 'wt-error wt-error--small' : 'wt-error'}>{message}</div> : null;
