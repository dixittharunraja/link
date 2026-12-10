import React from 'react';
import { SENSITIVITY_MAX, SENSITIVITY_MIN } from '../../types/joystick';

/** A small on/off-style button in the settings sheet; `on` marks the chosen option. */
export const ToggleButton: React.FC<{ on: boolean; onClick: () => void; children: React.ReactNode }> = ({ on, onClick, children }) => (
  <button type="button" aria-pressed={on} className={on ? 'jo-small-btn jo-toggle jo-toggle--on' : 'jo-small-btn jo-toggle'} onClick={onClick}>
    {children}
  </button>
);

/** One choice among several, shown as a row of ToggleButtons. */
export function ChoiceButtons<T extends string>({ value, options, onChange }: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <>
      {options.map((o) => (
        <ToggleButton key={o.value} on={value === o.value} onClick={() => onChange(o.value)}>{o.label}</ToggleButton>
      ))}
    </>
  );
}

/** A labelled row: a fixed-width caption, then the controls. */
export const SettingRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="jo-setting-row">
    <span className="jo-setting-label">{label}</span>
    {children}
  </div>
);

interface SensitivityRowProps {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint?: string;
}

// For sticks, 50 is neutral: left of it adds a curve for fine control near the centre (full output
// at the edge), right of it reaches full output with less travel. `hint` names the two ends.
export const SensitivityRow: React.FC<SensitivityRowProps> = ({ label, value, onChange, hint }) => (
  <div className="jo-setting-row" title={hint}>
    <span className="jo-setting-label jo-setting-label--fixed" aria-hidden="true">{label}</span>
    <input
      type="range"
      className="jo-range"
      aria-label={hint ? `${label}. ${hint}` : label}
      min={SENSITIVITY_MIN}
      max={SENSITIVITY_MAX}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
    <span className="jo-range-value">{value}</span>
  </div>
);

/** A titled block of the settings sheet. */
export const SettingsSection: React.FC<{ title: string; titleId?: string; children: React.ReactNode }> = ({ title, titleId, children }) => (
  <div>
    <div className="jo-section-title jo-section-title--spaced" id={titleId}>{title}</div>
    {children}
  </div>
);
