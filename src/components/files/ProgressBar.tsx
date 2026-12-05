import React from 'react';
import './files.css';

/** A progress bar that screen readers read as a percentage. `fraction` runs from 0 to 1. */
const ProgressBar: React.FC<{ label: string; fraction: number; valueText?: string }> = ({ label, fraction, valueText }) => (
  <div
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(fraction * 100)}
    aria-valuetext={valueText}
    className="fxf-bar"
  >
    <div className="fxf-bar-fill" style={{ width: `${fraction * 100}%` }} />
  </div>
);

/** How far `done` is through `total`, from 0 to 1 (0 while the total is unknown). */
export function progressFraction(done: number, total: number): number {
  return total > 0 ? Math.min(1, done / total) : 0;
}

export default ProgressBar;
