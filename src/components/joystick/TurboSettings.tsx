import React from 'react';
import { t } from '../../i18n';
import type { TurboSettings, TurboSpeed } from '../../types/joystick';
import { BTN } from './geometry';
import { FACE_LABELS, type Skin } from './PadControls';
import { ChoiceButtons, SettingsSection, ToggleButton } from './SettingsParts';
import '../../i18n/en/tools';
import '../../i18n/en/joystick';

/** The buttons that can be set to turbo; the sticks, D-pad and menu buttons cannot. */
const turboButtons = (skin: Skin) => [
  { bit: BTN.A, label: FACE_LABELS[skin].a },
  { bit: BTN.B, label: FACE_LABELS[skin].b },
  { bit: BTN.X, label: FACE_LABELS[skin].x },
  { bit: BTN.Y, label: FACE_LABELS[skin].y },
  { bit: BTN.LeftShoulder, label: t('joystick.cap.lb') },
  { bit: BTN.RightShoulder, label: t('joystick.cap.rb') },
];

/** Settings for turbo: which buttons repeat while held, and how fast. */
export const TurboSection: React.FC<{ titleId: string; skin: Skin; turbo: TurboSettings; onChange: (turbo: TurboSettings) => void }> = ({
  titleId, skin, turbo, onChange,
}) => (
  <SettingsSection title={t('tools.joy.turbo')} titleId={titleId}>
    <div role="group" aria-labelledby={titleId} className="jo-inline">
      {turboButtons(skin).map(({ bit, label }) => (
        <ToggleButton key={bit} on={(turbo.buttons & bit) !== 0} onClick={() => onChange({ ...turbo, buttons: turbo.buttons ^ bit })}>
          {label}
        </ToggleButton>
      ))}
    </div>
    {turbo.buttons !== 0 && (
      <div role="group" aria-label={t('tools.joy.turboSpeed')} className="jo-inline">
        <ChoiceButtons<TurboSpeed>
          value={turbo.speed}
          options={[
            { value: 'slow', label: t('tools.joy.turboSlow') },
            { value: 'normal', label: t('tools.joy.turboNormal') },
            { value: 'fast', label: t('tools.joy.turboFast') },
          ]}
          onChange={(speed) => onChange({ ...turbo, speed })}
        />
      </div>
    )}
    <div className="jo-join-hint">{t('tools.joy.turboHint')}</div>
  </SettingsSection>
);
