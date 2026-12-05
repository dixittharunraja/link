import React from 'react';
import { t } from '../../i18n';
import './dialogs.css';

/** An 8-character pairing or guest code split in two (A1B2 C3D4), which people compare far more reliably than
 *  one run. Other PINs are shown as they are. */
function groupCode(pin: string): string {
  return pin.length === 8 ? `${pin.slice(0, 4)} ${pin.slice(4)}` : pin;
}

// PIN box shared by every dialog that shows a pairing or guest PIN.
export const PinDisplayBox: React.FC<{ pin: string; label?: string }> = ({ pin, label = t('common.pin.verification') }) => (
  <div className="dlg-pin">
    <div className="dlg-pin-label">{label}</div>
    <div className="dlg-pin-value" aria-label={pin.split('').join(' ')}>{groupCode(pin)}</div>
  </div>
);
