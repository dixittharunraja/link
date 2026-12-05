import React from 'react';
import { t } from '../i18n';
import '../i18n/en/tools';
import './remoteView/remoteIcons.css';

const iconProps = {
  viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none',
  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
};

export const PenIcon: React.FC = () => (
  <svg {...iconProps}>
    <rect x="2" y="4" width="20" height="16" rx="3" />
    <rect x="5" y="7" width="10" height="10" rx="1" strokeDasharray="1.5 1.5" opacity="0.6" />
    <path d="M19 7l-4 4 1.5 1.5 4-4L19 7z" fill="var(--accent-color, #009bd5)" stroke="var(--accent-color, #009bd5)" strokeWidth="1" />
    <path d="M15 11l-2 3.5 3.5-2" fill="var(--accent-color, #009bd5)" stroke="var(--accent-color, #009bd5)" strokeWidth="1" />
  </svg>
);

export const MouseIcon: React.FC = () => (
  <svg {...iconProps}><path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z" /></svg>
);

export const KeyboardIcon: React.FC = () => (
  <svg {...iconProps}><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h12" /></svg>
);

export const UndoIcon: React.FC = () => (
  <svg {...iconProps}><polyline points="9 14 4 9 9 4" /><path d="M20 20v-7a4 4 0 0 0-4-4H4" /></svg>
);

export const RedoIcon: React.FC = () => (
  <svg {...iconProps}><polyline points="15 14 20 9 15 4" /><path d="M4 20v-7a4 4 0 0 1 4-4h12" /></svg>
);

const MouseBase: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <svg {...iconProps}>
    <rect x="5" y="2" width="14" height="20" rx="7" />
    <line x1="12" y1="2" x2="12" y2="10" />
    <line x1="5" y1="10" x2="19" y2="10" />
    {children}
  </svg>
);

export const LeftClickIcon: React.FC = () => (
  <MouseBase>
    <path d="M5 9V9a7 7 0 0 1 7-7v8H5z" fill="var(--accent-color, #009bd5)" stroke="var(--accent-color, #009bd5)" strokeWidth={1.5} />
  </MouseBase>
);

export const MiddleClickIcon: React.FC = () => (
  <MouseBase>
    <rect x="10.5" y="4" width="3" height="6" rx="1.5" fill="var(--accent-color, #009bd5)" stroke="var(--accent-color, #009bd5)" strokeWidth={1} />
  </MouseBase>
);

export const RightClickIcon: React.FC = () => (
  <MouseBase>
    <path d="M12 2a7 7 0 0 1 7 7v1h-7V2z" fill="var(--accent-color, #009bd5)" stroke="var(--accent-color, #009bd5)" strokeWidth={1.5} />
  </MouseBase>
);

// keepFocus stops the press from taking focus, so a focused text field (and its soft keyboard)
// is still focused when onClick runs. A toolbar sizes and places the button with `className` or `style`.
export const IconButton: React.FC<{
  title: string;
  onClick: () => void;
  active?: boolean;
  keepFocus?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ title, onClick, active, keepFocus, className, style, children }) => (
  <button
    onClick={onClick}
    onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
    onPointerDown={keepFocus ? (e) => e.preventDefault() : undefined}
    type="button"
    title={title}
    aria-label={title}
    aria-pressed={active === undefined ? undefined : active}
    className={['ri-icon-btn', active && 'ri-icon-btn--active', className].filter(Boolean).join(' ')}
    style={style}
  >
    {children}
  </button>
);

// Switches a full-screen remote surface between portrait and landscape by hand. Shows the layout
// it will switch to.
const ViewModeButton: React.FC<{ landscape: boolean; onToggle: () => void }> = ({ landscape, onToggle }) => (
  <button
    onClick={onToggle}
    type="button"
    title={landscape ? t('tools.switchPortrait') : t('tools.switchLandscape')}
    aria-label={landscape ? t('tools.switchPortrait') : t('tools.switchLandscape')}
    className="ri-header-btn ri-view-btn"
  >
    {/* Icon only: the labelled version pushed the header row off narrow screens. The title and
        aria-label above still name it. */}
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {landscape ? <rect x="7" y="3" width="10" height="18" rx="2" /> : <rect x="3" y="7" width="18" height="10" rx="2" />}
    </svg>
  </button>
);

// Exit as an icon for an overlay's top-right corner.
const OverlayCloseButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    onClick={onClick}
    type="button"
    title={t('tools.joy.exit')}
    aria-label={t('tools.joy.exit')}
    className="ri-header-btn ri-close-btn"
  >
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  </button>
);

// An overlay header's right-hand buttons: the portrait/landscape switch (phones only) and Exit.
export const OverlayHeaderActions: React.FC<{
  showViewMode: boolean;
  landscape: boolean;
  onToggleView: () => void;
  onClose: () => void;
}> = ({ showViewMode, landscape, onToggleView, onClose }) => (
  <div className="ri-header-actions">
    {showViewMode && <ViewModeButton landscape={landscape} onToggle={onToggleView} />}
    <OverlayCloseButton onClick={onClose} />
  </div>
);

// Receives the phone's soft keyboard. Invisible: a Keyboard button opens it (see useSoftKeyboard).
export const SoftKeyboardInput: React.FC<{
  inputRef: React.Ref<HTMLInputElement>;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onActiveChange: (active: boolean) => void;
}> = ({ inputRef, value, onChange, onKeyDown, onActiveChange }) => (
  <input
    ref={inputRef}
    type="text"
    value={value}
    onChange={onChange}
    onKeyDown={onKeyDown}
    onFocus={() => onActiveChange(true)}
    onBlur={() => onActiveChange(false)}
    aria-label={t('tools.kbd.typeHere')}
    tabIndex={-1}
    className="ri-soft-input"
    autoComplete="off"
    autoCorrect="off"
    autoCapitalize="off"
    spellCheck={false}
  />
);
