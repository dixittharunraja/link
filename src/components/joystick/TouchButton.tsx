import React, { useRef, useState } from 'react';

interface TouchButtonProps {
  children: React.ReactNode;
  onDown: () => void;
  onUp: () => void;
  round?: boolean;
  /** Extra classes: grid placement, face colour. */
  className?: string;
  /** Runtime size only (--jo-w, --jo-h, --jo-fs), from cssVars. */
  style?: React.CSSProperties;
}

/** A digital button (D-pad direction, face button, shoulder, Start/Select). */
export const TouchButton: React.FC<TouchButtonProps> = ({ children, onDown, onUp, round, className, style }) => {
  const pressedRef = useRef(false);
  // pressedRef guards against a duplicate touchstart; this state drives the pressed highlight,
  // without which a registered tap feels like a miss.
  const [isPressed, setIsPressed] = useState(false);

  const down = () => {
    if (pressedRef.current) return;
    pressedRef.current = true;
    setIsPressed(true);
    onDown();
  };
  const up = () => {
    pressedRef.current = false;
    setIsPressed(false);
    onUp();
  };

  const classes = ['jo-btn', round && 'jo-btn--round', isPressed && 'jo-btn--pressed', className].filter(Boolean).join(' ');
  return (
    <div
      className={classes}
      style={style}
      onTouchStart={(e) => { e.preventDefault(); down(); }}
      onTouchEnd={(e) => { e.preventDefault(); up(); }}
      onTouchCancel={up}
    >
      {children}
    </div>
  );
};
