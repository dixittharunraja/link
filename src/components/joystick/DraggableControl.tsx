import React, { useRef } from 'react';
import type { Placement } from '../../types/joystick';
import { clampScale, cssVars, movePlacement, rawDeltaToVisual } from './geometry';

interface DraggableControlProps {
  placement: Placement;
  editing: boolean;
  /** When true this control resizes on width and height independently (the rectangular
   *  shoulder/trigger buttons); when false it scales uniformly and stays square/round. */
  freeResize: boolean;
  onChange: (p: Placement) => void;
  children: React.ReactNode;
}

const centerOf = (rect: DOMRect) => ({ cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 });

/** Calls `fn` for each changed touch with the tracked identifier. */
function forTouch(e: React.TouchEvent, id: number | null, fn: (touch: React.Touch) => void) {
  for (let i = 0; i < e.changedTouches.length; i++) {
    const touch = e.changedTouches[i];
    if (touch.identifier === id) fn(touch);
  }
}

/**
 * Positions one control in a custom layout. While editing it can be dragged to move and resized
 * with a corner handle; otherwise it is a plain positioned div with no touch handling of its own.
 */
export const DraggableControl: React.FC<DraggableControlProps> = ({ placement, editing, freeResize, onChange, children }) => {
  const dragTouch = useRef<number | null>(null);
  const dragStart = useRef({ rawX: 0, rawY: 0, x: 0, y: 0 });
  const resizeTouch = useRef<number | null>(null);
  const resizeStart = useRef({ dist: 0, rawX: 0, rawY: 0, halfW: 1, halfH: 1, sx: 1, sy: 1 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const position = cssVars({ '--jo-x': `${placement.x}%`, '--jo-y': `${placement.y}%` });

  if (!editing) return <div className="jo-place" style={position}>{children}</div>;

  const onDragMove = (e: React.TouchEvent) => {
    e.preventDefault();
    forTouch(e, dragTouch.current, (touch) => {
      const st = dragStart.current;
      const vis = rawDeltaToVisual(touch.clientX - st.rawX, touch.clientY - st.rawY);
      onChange(movePlacement({ ...placement, x: st.x, y: st.y }, vis.x, vis.y));
    });
  };

  const onResizeStart = (e: React.TouchEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const touch = e.changedTouches[0];
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const { cx, cy } = centerOf(rect);
    resizeTouch.current = touch.identifier;
    resizeStart.current = {
      dist: Math.max(1, Math.hypot(touch.clientX - cx, touch.clientY - cy)),
      rawX: touch.clientX,
      rawY: touch.clientY,
      // The element is rotated, so the bounding box's height is the visual width.
      halfW: Math.max(1, rect.height / 2),
      halfH: Math.max(1, rect.width / 2),
      sx: placement.sx,
      sy: placement.sy,
    };
  };

  // Uniform controls scale by the finger's distance from the center, which needs no rotation
  // correction; free-resize controls split the drag into visual X and Y.
  const onResizeMove = (e: React.TouchEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const { cx, cy } = centerOf(rect);
    forTouch(e, resizeTouch.current, (touch) => {
      const st = resizeStart.current;
      if (!freeResize) {
        const next = clampScale(st.sx * (Math.hypot(touch.clientX - cx, touch.clientY - cy) / st.dist));
        onChange({ ...placement, sx: next, sy: next });
        return;
      }
      // Each visual delta is taken relative to the control's half-extent, so the edge tracks the finger.
      const vis = rawDeltaToVisual(touch.clientX - st.rawX, touch.clientY - st.rawY);
      onChange({ ...placement, sx: clampScale(st.sx * (1 + vis.x / st.halfW)), sy: clampScale(st.sy * (1 + vis.y / st.halfH)) });
    });
  };

  const endResize = (e: React.TouchEvent) => {
    e.stopPropagation();
    resizeTouch.current = null;
  };

  return (
    <div
      ref={wrapRef}
      className="jo-place jo-place--editing"
      style={position}
      onTouchStart={(e) => {
        e.preventDefault();
        if (dragTouch.current !== null) return;
        const touch = e.changedTouches[0];
        dragTouch.current = touch.identifier;
        dragStart.current = { rawX: touch.clientX, rawY: touch.clientY, x: placement.x, y: placement.y };
      }}
      onTouchMove={onDragMove}
      onTouchEnd={(e) => forTouch(e, dragTouch.current, () => { dragTouch.current = null; })}
      onTouchCancel={() => { dragTouch.current = null; }}
    >
      <div className="jo-place-inner">{children}</div>
      <div
        className="jo-resize"
        aria-hidden="true"
        onTouchStart={onResizeStart}
        onTouchMove={onResizeMove}
        onTouchEnd={endResize}
        onTouchCancel={endResize}
      >
        ⤢
      </div>
    </div>
  );
};
