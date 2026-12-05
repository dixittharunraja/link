import React from 'react';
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
 * The accent colour: one hue slider. It changes only the hue, so whatever it is set to stays readable (see
 * useAccent). Reset, at the end of the title line, returns to the exact default blue, which the slider can
 * only come close to; it is greyed out while the blue is already chosen.
 */
export const AccentRow: React.FC = () => {
  const { accent, setAccent } = useAccent();
  const hue = accent === 'blue' ? BLUE_HUE : accent;
  return (
    <SettingRow
      title={t('settings.accent')}
      description={t('settings.accentHint')}
      below
      action={
        <button
          type="button"
          className="set-btn"
          disabled={accent === 'blue'}
          aria-label={t('settings.accentReset')}
          onClick={() => setAccent('blue')}
        >
          {t('settings.reset')}
        </button>
      }
    >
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
      </div>
    </SettingRow>
  );
};
