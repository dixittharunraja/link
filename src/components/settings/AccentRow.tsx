import React, { useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import { BLUE_HUE, useAccent } from '../../hooks/useAccent';
import { SettingRow } from './SettingRow';

// What a screen reader says for a slider position: the nearest everyday colour name.
const HUE_NAMES: Array<[number, MessageKey]> = [
  [15, 'settings.hueRed'],
  [45, 'settings.hueOrange'],
  [80, 'settings.hueAmber'],
  [110, 'settings.hueYellow'],
  [165, 'settings.hueGreen'],
  [205, 'settings.hueTeal'],
  [265, 'settings.hueBlue'],
  [320, 'settings.hueViolet'],
  [345, 'settings.huePink'],
  [360, 'settings.hueRed'],
];
const hueName = (hue: number) => t(HUE_NAMES.find(([upTo]) => hue < upTo)?.[1] ?? 'settings.hueRed');

/**
 * The accent colour: a swatch of the current colour and Change, which opens one hue slider and a reset icon. It
 * changes only the hue, so whatever it is set to stays readable (see useAccent). Reset returns to the exact
 * default blue, which the slider can only come close to; it is greyed out while the blue is already chosen.
 */
export const AccentRow: React.FC = () => {
  const { accent, setAccent } = useAccent();
  const [open, setOpen] = useState(false);
  const hue = accent === 'blue' ? BLUE_HUE : accent;
  return (
    <SettingRow
      title={t('settings.accent')}
      description={t('settings.accentHint')}
      below
      action={
        <div className="set-accent-head">
          <span className="set-accent-swatch" aria-hidden="true" />
          <button type="button" className="set-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('common.done') : t('settings.accentChange')}
          </button>
        </div>
      }
    >
      {open && (
        <div className="set-accent">
          <input
            type="range"
            className="set-accent-slider"
            min={0}
            max={359}
            step={1}
            value={hue}
            aria-label={t('settings.accent')}
            aria-valuetext={accent === 'blue' ? t('settings.accentDefault') : hueName(hue)}
            onChange={(e) => setAccent(Number(e.target.value))}
          />
          <button
            type="button"
            className="set-btn set-accent-reset"
            disabled={accent === 'blue'}
            aria-label={t('settings.accentReset')}
            title={t('settings.accentReset')}
            onClick={() => setAccent('blue')}
          >
            {/* A counter-clockwise arrow: back to the default. */}
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12a9 9 0 1 0 3-6.7" />
              <polyline points="3 3 3 9 9 9" />
            </svg>
          </button>
        </div>
      )}
    </SettingRow>
  );
};
