import { useCallback, useReducer, useRef } from 'react';
import type React from 'react';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';

/** The bubble keeps this far from the container's edges (its size plus a margin on the far side). */
const EDGE = 12;
const FAR_EDGE = 54;
/** A press that moves further than this (squared, in pixels) is a drag, not a tap. */
const DRAG_DIST_SQ = 36;

interface Point {
  x: number;
  y: number;
}

export interface BubbleState {
  /** Where the user dragged the bubble; null keeps its default corner. */
  pos: Point | null;
  menuOpen: boolean;
  dragging: boolean;
}

export type BubbleAction =
  | { type: 'toggleMenu' }
  | { type: 'closeMenu' }
  | { type: 'drag'; pos: Point }
  | { type: 'release' };

export const initialBubbleState: BubbleState = { pos: null, menuOpen: false, dragging: false };

export function bubbleReducer(state: BubbleState, action: BubbleAction): BubbleState {
  switch (action.type) {
    case 'toggleMenu':
      return { ...state, menuOpen: !state.menuOpen };
    case 'closeMenu':
      return state.menuOpen ? { ...state, menuOpen: false } : state;
    case 'drag':
      return { ...state, pos: action.pos, dragging: true };
    case 'release':
      return state.dragging ? { ...state, dragging: false } : state;
  }
}

const clamp = (v: number, max: number) => Math.min(Math.max(EDGE, v), max - FAR_EDGE);

/** Where the bubble sits in a container of this size: where it was dragged, or the top-right corner. */
export function bubblePosition(pos: Point | null, containerW: number, containerH: number): Point {
  return pos ? { x: clamp(pos.x, containerW), y: clamp(pos.y, containerH) } : { x: containerW - 56, y: 16 };
}

/** Where the menu opens next to a bubble at `bubble`: below and right of it, or flipped when that would not fit. */
export function menuPosition(bubble: Point, containerW: number, containerH: number): Point {
  return {
    x: bubble.x > containerW - 250 ? Math.max(EDGE, bubble.x - 200) : bubble.x,
    y: bubble.y > containerH - 220 ? Math.max(EDGE, bubble.y - 200) : bubble.y + 50,
  };
}

interface Options {
  containerW: number;
  containerH: number;
  /** Converts a screen-space drag into the (possibly rotated) container's space. */
  toLocalDelta: (dx: number, dy: number) => { dx: number; dy: number };
}

/**
 * The draggable session bubble: a drag moves it, a tap (or Enter/Space, and a TV remote's OK) opens its menu,
 * and Escape or Back closes the menu.
 */
export function useSessionBubble({ containerW, containerH, toLocalDelta }: Options) {
  const [state, dispatch] = useReducer(bubbleReducer, initialBubbleState);
  const position = bubblePosition(state.pos, containerW, containerH);
  const dragStartRef = useRef<{ clientX: number; clientY: number; start: Point; moved: boolean } | null>(null);

  const closeMenu = useCallback(() => dispatch({ type: 'closeMenu' }), []);
  const toggleMenu = useCallback(() => dispatch({ type: 'toggleMenu' }), []);
  useEscapeAndBack(closeMenu, state.menuOpen);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { clientX: e.clientX, clientY: e.clientY, start: position, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    const rawDx = e.clientX - drag.clientX;
    const rawDy = e.clientY - drag.clientY;
    if (!drag.moved && rawDx * rawDx + rawDy * rawDy <= DRAG_DIST_SQ) return;
    drag.moved = true;
    const { dx, dy } = toLocalDelta(rawDx, rawDy);
    dispatch({ type: 'drag', pos: { x: clamp(drag.start.x + dx, containerW), y: clamp(drag.start.y + dy, containerH) } });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Capture was already released.
    }
    dragStartRef.current = null;
    if (drag.moved) dispatch({ type: 'release' });
    else toggleMenu();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    toggleMenu();
  };

  return {
    menuOpen: state.menuOpen,
    dragging: state.dragging,
    position,
    menuPosition: menuPosition(position, containerW, containerH),
    closeMenu,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onKeyDown },
  };
}
