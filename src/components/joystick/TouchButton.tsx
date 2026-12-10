import React, { createContext, useContext, useRef, useState } from 'react';

/** The button bits set to turbo, so their buttons can show it. */
export const TurboBits = createContext(0);

interface TouchButtonProps {
  children: React.ReactNode;
  /** The button bit this sends; a turbo one gets a small "T". */
  bit?: number;
  onDown: () => void;
  onUp: () => void;
  round?: boolean;
  /** Extra classes: grid placement, face colour. */
  className?: string;
  /** Runtime size only (--jo-w, --jo-h, --jo-fs), from cssVars. */
  style?: React.CSSProperties;
}

/** A digital button (D-pad direction, face button, shoulder, Start/Select). */
export const TouchButton: React.FC<TouchButtonProps> = ({ children, bit = 0, onDown, onUp, round, className, style }) => {
  const turbo = (useContext(TurboBits) & bit) !== 0;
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
      {turbo && <span className="jo-turbo-badge" aria-hidden="true">T</span>}
    </div>
  );
};
