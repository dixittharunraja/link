import React from 'react';
import { t } from '../../i18n';
import type { JoystickController } from '../../types/link';
import { AudioListenerRow } from '../AudioListenerRow';
import { SessionHostQr } from '../SessionHostQr';
import '../../i18n/en/tools';

// The host accepts up to four virtual pads (MAX_PADS in core/plugins/gamepad.rs).
const MAX_PADS = 4;

interface HostPanelProps {
  qrDataUrl: string | null;
  ipAddress?: string;
  controllers: JoystickController[];
  onKick: (c: JoystickController) => void;
  onBlock: (c: JoystickController) => void;
}

const PadIcon: React.FC = () => (
  <svg aria-hidden="true" className="jo-pad-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" y1="12" x2="10" y2="12" /><line x1="8" y1="10" x2="8" y2="14" />
    <circle cx="15" cy="13" r="1" /><circle cx="18" cy="11" r="1" />
    <path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.544-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.152A4 4 0 0 0 17.32 5z" />
  </svg>
);

/** The computer's side: the QR code phones scan, and the controllers connected now. */
export const HostPanel: React.FC<HostPanelProps> = ({ qrDataUrl, ipAddress, controllers, onKick, onBlock }) => (
  <div className="jo-host">
    <SessionHostQr qrDataUrl={qrDataUrl} ipAddress={ipAddress} altText={t('tools.joy.qrAlt')} subtitle={t('tools.joy.qrSubtitle')} />
    <div className="jo-divider" />
    <div className="jo-roster">
      <div role="status" className="jo-roster-title">
        {t('tools.joy.controllers', { count: controllers.length, max: MAX_PADS })}
      </div>
      {controllers.length === 0 ? (
        <div className="jo-roster-empty">{t('tools.joy.waiting')}</div>
      ) : (
        <div className="jo-stack jo-stack--8">
          {controllers.map((c) => (
            <AudioListenerRow
              key={c.ip}
              label={t('tools.joy.padLabel', { index: c.padIndex + 1, name: c.name })}
              statusText={t('tools.connected')}
              icon={<PadIcon />}
              onKick={() => onKick(c)}
              onBlock={() => onBlock(c)}
            />
          ))}
        </div>
      )}
    </div>
  </div>
);
