import React from 'react';

// Icons for the TV remote's keys. Purely decorative: every key that shows one also has a title and an
// aria-label naming it.
const iconProps = {
  viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', 'aria-hidden': true,
  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
};

export const BackIcon: React.FC = () => (
  <svg {...iconProps}><line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" /></svg>
);

export const HomeIcon: React.FC = () => (
  <svg {...iconProps}><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg>
);

export const VolumeDownIcon: React.FC = () => (
  <svg {...iconProps}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07" /></svg>
);

export const VolumeUpIcon: React.FC = () => (
  <svg {...iconProps}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07" /><path d="M19.07 4.93a10 10 0 0 1 0 14.14" /></svg>
);

export const MenuIcon: React.FC = () => (
  <svg {...iconProps}><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
);

export const BackspaceIcon: React.FC = () => (
  <svg {...iconProps} width={18} height={18}><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" /><line x1="18" y1="9" x2="12" y2="15" /><line x1="12" y1="9" x2="18" y2="15" /></svg>
);

export const PlayPauseIcon: React.FC = () => (
  <svg {...iconProps}><polygon points="5 3 19 12 5 21 5 3" /></svg>
);
