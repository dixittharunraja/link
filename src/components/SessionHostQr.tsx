import React from 'react';
import { t } from '../i18n';
import { HostQrImage } from './remoteView/HostQrImage';
import '../i18n/en/remote';
import './remoteView/guest.css';

interface SessionHostQrProps {
  qrDataUrl: string | null;
  ipAddress: string | null | undefined;
  altText: string;
  subtitle: string;
}

/** A hosting tool's QR code with this device's address under it, for guests to scan or type. */
export const SessionHostQr: React.FC<SessionHostQrProps> = ({
  qrDataUrl,
  ipAddress,
  altText,
  subtitle,
}) => (
  <div className="qr-session">
    {qrDataUrl ? (
      <div className="qr-session-body">
        <HostQrImage dataUrl={qrDataUrl} alt={altText} large />
        <div className="qr-session-address">{ipAddress || t('remote.addressUnknown')}</div>
        <div className="qr-session-subtitle">{subtitle}</div>
      </div>
    ) : (
      <HostQrImage dataUrl={null} alt={altText} large />
    )}
  </div>
);
