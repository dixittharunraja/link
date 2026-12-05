import React, { useState, useRef, useEffect, useId } from 'react';
import { DeviceIcon } from './DeviceIcon';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { t } from '../i18n';
import './select/customSelect.css';

interface SelectOption {
  value: string;
  label: string;
  deviceType?: string;
  sublabel?: string;
  icon?: React.ReactNode;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  dropdownStyle?: React.CSSProperties;
  /** What the select chooses, for screen readers ("Device", "Microphone"). */
  ariaLabel?: string;
}

/** An option's own icon, else its device's icon, else nothing. Its colour follows the selection (CSS). */
const OptionIcon: React.FC<{ option?: SelectOption }> = ({ option }) => {
  if (option?.icon) return <>{option.icon}</>;
  if (option?.deviceType) return <DeviceIcon deviceType={option.deviceType} size={15} className="sel-icon" />;
  return null;
};

/**
 * A dropdown that can show device icons. It follows the listbox pattern: the button says it opens a list
 * and whether it is open; the options are role="option" with aria-selected; arrow keys, Home/End, Enter
 * and Space work, Escape (or Back) closes and returns focus to the button. On a TV, tvNav moves focus
 * inside the list (it is a data-tv-layer) and clicks the focused option; those keys arrive already
 * handled, so the handlers here step aside.
 */
export const CustomSelect: React.FC<CustomSelectProps> = ({
  value,
  onChange,
  options,
  placeholder = t('common.selectPlaceholder'),
  disabled = false,
  className = '',
  style,
  dropdownStyle,
  ariaLabel,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const selectedOption = options.find((o) => o.value === value);

  const close = (refocus: boolean) => {
    setIsOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  // Escape and the remote's Back close the list instead of leaving the screen.
  useEscapeAndBack(() => close(true), isOpen);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    // Focus starts on the chosen option, so the arrow keys move from there.
    const list = listRef.current;
    const start = list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>('[role="option"]');
    start?.focus({ preventScroll: false });
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const choose = (next: string) => {
    onChange(next);
    close(true);
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setIsOpen(true);
    }
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = Math.min(items.length - 1, index + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const opt = options[index];
      if (opt) choose(opt.value);
      return;
    } else if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      items[next]?.focus();
    }
  };

  return (
    <div ref={containerRef} className={`sel-root custom-select-container ${className}`} style={style}>
      <button
        ref={triggerRef}
        type="button"
        className={isOpen ? 'sel-trigger sel-open' : 'sel-trigger'}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-label={ariaLabel ? `${ariaLabel}: ${selectedOption ? selectedOption.label : placeholder}` : undefined}
        title={selectedOption?.label}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="sel-value">
          <OptionIcon option={selectedOption} />
          <span className="truncate">{selectedOption ? selectedOption.label : placeholder}</span>
        </span>
        <svg
          aria-hidden="true"
          focusable="false"
          className="sel-chevron"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {isOpen && (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={onListKeyDown}
          style={dropdownStyle}
          className="sel-list custom-scrollbar"
          data-tv-layer
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <div
                key={opt.value}
                role="option"
                className="sel-option"
                // Every option stays focusable: tvNav treats tabindex="-1" as disabled, so a roving tabindex would
                // hide the other options from the D-pad. Tab closes the list instead.
                tabIndex={0}
                aria-selected={isSelected}
                title={opt.label}
                onClick={() => choose(opt.value)}
              >
                <div className="sel-value">
                  <OptionIcon option={opt} />
                  <div className="sel-option-text">
                    <span className="truncate">{opt.label}</span>
                    {opt.sublabel && <span className="truncate sel-sublabel">{opt.sublabel}</span>}
                  </div>
                </div>
                {isSelected && (
                  <svg
                    aria-hidden="true"
                    focusable="false"
                    className="sel-check"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--accent-color, #009bd5)"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
