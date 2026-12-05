import React from 'react';

const svgProps = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  width: 16,
  height: 16,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const COMPUTER_TYPES = new Set(['laptop', 'desktop', 'pc', 'computer']);

/** A small outline of a device by its type; anything unknown is drawn as a phone. */
export const DeviceTypeIcon: React.FC<{ deviceType?: string }> = ({ deviceType }) => {
  const type = deviceType?.toLowerCase() || 'phone';
  if (type === 'tablet') {
    return (
      <svg {...svgProps}>
        <rect x="4" y="2" width="16" height="20" rx="2" ry="2" />
        <line x1="12" y1="18" x2="12.01" y2="18" />
      </svg>
    );
  }
  if (COMPUTER_TYPES.has(type)) {
    return (
      <svg {...svgProps}>
        <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
    );
  }
  if (type === 'tv') {
    return (
      <svg {...svgProps}>
        <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
        <line x1="10" y1="21" x2="14" y2="21" />
      </svg>
    );
  }
  return (
    <svg {...svgProps}>
      <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
      <line x1="12" y1="18" x2="12.01" y2="18" />
    </svg>
  );
};
