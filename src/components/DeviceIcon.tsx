import React from 'react';

interface DeviceIconProps {
  deviceType?: string;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const DeviceIcon: React.FC<DeviceIconProps> = ({
  deviceType,
  size = 16,
  strokeWidth = 2.5,
  className,
  style
}) => {
  // Unknown (a device not connected since it joined through another one): a neutral screen-and-phone mark,
  // so it is never shown as the wrong kind of device.
  const type = deviceType?.toLowerCase() || 'unknown';

  const renderPaths = () => {
    if (type === 'unknown') {
      return (
        <>
          <path d="M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8" />
          <path d="M10 19v-3.96 3.15" />
          <path d="M7 19h5" />
          <rect x="16" y="12" width="6" height="10" rx="2" />
        </>
      );
    }
    if (type === 'tablet') {
      return (
        <>
          <rect x="4" y="2" width="16" height="20" rx="2" ry="2" />
          <line x1="12" y1="18" x2="12.01" y2="18" />
        </>
      );
    }
    if (type === 'laptop' || type === 'desktop' || type === 'pc' || type === 'computer') {
      return (
        <>
          <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
          <line x1="8" y1="21" x2="16" y2="21" />
          <line x1="12" y1="17" x2="12" y2="21" />
        </>
      );
    }
    if (type === 'tv') {
      // Unlike the PC's monitor on a neck: a wide screen with a V antenna and two angled feet.
      return (
        <>
          <rect x="2" y="7" width="20" height="12" rx="2.5" ry="2.5" />
          <polyline points="8 2.5 12 7 16 2.5" />
          <line x1="6" y1="22" x2="7.5" y2="19" />
          <line x1="18" y1="22" x2="16.5" y2="19" />
        </>
      );
    }
    return (
      <>
        <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
        <line x1="12" y1="18" x2="12.01" y2="18" />
      </>
    );
  };

  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
      focusable="false"
    >
      {renderPaths()}
    </svg>
  );
};
