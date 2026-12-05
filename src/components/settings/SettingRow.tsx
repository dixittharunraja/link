import React from 'react';
import './settings.css';

// One setting: what it is and a short line about it on the left, its control on the right. Every row on
// the Settings page uses it so spacing, type sizes and alignment stay the same from card to card. A control
// too wide to sit beside the text (`below`) goes underneath at full width instead.
export const SettingRow: React.FC<{
  title: React.ReactNode;
  description?: React.ReactNode;
  below?: boolean;
  /** A small button at the right end of the title line, for a control that sits `below` (e.g. Reset). */
  action?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ title, description, below, action, children }) => {
  const text = (
    <div className="set-row-text">
      <div className="set-row-title">{title}</div>
      {description && <div className="set-row-desc">{description}</div>}
    </div>
  );
  return (
    <div className={below ? 'set-row set-row-below' : 'set-row'}>
      {action ? (
        <div className="set-row-head">
          {text}
          {action}
        </div>
      ) : (
        text
      )}
      {children && <div className="set-row-control">{children}</div>}
    </div>
  );
};

/** A row of mutually exclusive options drawn as one control. */
export const Segmented: React.FC<{
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  fill?: boolean;
  label: string;
}> = ({ value, options, onChange, fill, label }) => (
  <div role="radiogroup" aria-label={label} className={fill ? 'set-segmented set-segmented-fill' : 'set-segmented'}>
    {options.map(([key, optionLabel]) => (
      <button
        key={key}
        type="button"
        role="radio"
        aria-checked={key === value}
        className="theme-toggle-btn set-seg-btn"
        onClick={() => onChange(key)}
      >
        {optionLabel}
      </button>
    ))}
  </div>
);

/** One group of settings: a small label above a single card of rows divided by hairlines (the Screentime look). */
export const SettingsGroup: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="set-group" aria-label={title}>
    <h2 className="section-label">{title}</h2>
    <div className="card set-group-card">
      <div className="set-stack">{children}</div>
    </div>
  </section>
);
