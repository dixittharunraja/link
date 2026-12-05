import React from 'react';
import './guest.css';

/** A host's QR code on a white card (so it scans in the dark theme), or a grey square until it is drawn. */
export const HostQrImage: React.FC<{ dataUrl: string | null; alt: string; large?: boolean }> = ({ dataUrl, alt, large = false }) => {
  const size = large ? ' qr--large' : '';
  return dataUrl ? (
    <div className="qr-frame">
      <img src={dataUrl} alt={alt} className={`qr-img${size}`} />
    </div>
  ) : (
    <div className={`qr-placeholder${size}`} />
  );
};
