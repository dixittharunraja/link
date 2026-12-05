import React from 'react';

// The remote viewer's icons. All decorative: the buttons that hold them carry the names.

const stroke = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const Cross: React.FC<{ size: number; strokeWidth?: number }> = ({ size, strokeWidth = 2 }) => (
  <svg {...stroke} width={size} height={size} strokeWidth={strokeWidth}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

export const CloseMenuIcon: React.FC = () => <Cross size={16} strokeWidth={2.5} />;
export const MinimizeIcon: React.FC = () => <Cross size={15} />;

export const MonitorIcon: React.FC = () => (
  <svg {...stroke} width="20" height="20">
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <line x1="8" y1="21" x2="16" y2="21" />
    <line x1="12" y1="17" x2="12" y2="21" />
  </svg>
);

export const KeyboardIcon: React.FC = () => (
  <svg {...stroke} width="18" height="18">
    <rect x="2" y="5" width="20" height="14" rx="2" />
    <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h12" />
  </svg>
);

/** The layout a press switches to: a tall phone for portrait, a wide one for landscape. */
export const OrientationIcon: React.FC<{ toPortrait: boolean }> = ({ toPortrait }) => (
  <svg {...stroke} width="15" height="15">
    {toPortrait ? <rect x="7" y="3" width="10" height="18" rx="2" /> : <rect x="3" y="7" width="18" height="10" rx="2" />}
  </svg>
);

export const FullscreenIcon: React.FC<{ exit: boolean }> = ({ exit }) => (
  <svg {...stroke} width="15" height="15">
    {exit ? (
      <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
    ) : (
      <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
    )}
  </svg>
);

export const EndIcon: React.FC = () => (
  <svg {...stroke} width="15" height="15">
    <circle cx="12" cy="12" r="10" />
    <line x1="15" y1="9" x2="9" y2="15" />
    <line x1="9" y1="9" x2="15" y2="15" />
  </svg>
);

// A phone host's navigation keys.
export const BackKeyIcon: React.FC = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
    <path d="M17.5 4.5a1 1 0 0 1 1.5.866v13.268a1 1 0 0 1-1.5.866L6.01 12.866a1 1 0 0 1 0-1.732L17.5 4.5z" />
  </svg>
);

export const HomeKeyIcon: React.FC = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2">
    <path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V9.5z" />
  </svg>
);

export const RecentsKeyIcon: React.FC = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
    <rect x="5" y="5" width="14" height="14" rx="2.5" />
  </svg>
);

export const LockKeyIcon: React.FC = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);
