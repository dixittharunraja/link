import React, { useId } from 'react';
import './chrome/chrome.css';

interface ToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

// A setting row: title and description on the left, a switch on the right. Used by the device
// permissions dialog and the settings page. The checkbox is announced as a switch named by the title and
// described by the description; the visible track shows its keyboard focus (index.css). The wrapping
// <label> is what a TV remote focuses and clicks (tvNav).
const ToggleRow: React.FC<ToggleRowProps> = ({ title, description, checked, onChange, disabled }) => {
  const id = useId();
  return (
    <div className="chr-toggle-row">
      <div className="chr-toggle-text">
        <div id={`${id}-title`} className="chr-toggle-title">{title}</div>
        <div id={`${id}-desc`} className="chr-toggle-desc">{description}</div>
      </div>
      <label className="switch-container chr-toggle-switch">
        <span className="switch">
          <input
            type="checkbox"
            role="switch"
            aria-checked={checked}
            aria-labelledby={`${id}-title`}
            aria-describedby={`${id}-desc`}
            checked={checked}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span className="slider" aria-hidden="true"></span>
        </span>
      </label>
    </div>
  );
};

export default ToggleRow;
