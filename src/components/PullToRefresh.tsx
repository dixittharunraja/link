import React, { useEffect, useRef, useState } from 'react';
import { IS_ANDROID, IS_TV } from '../utils/platform';
import './chrome/chrome.css';

/** How far (after the rubber band) the indicator must travel for letting go to refresh. */
const REFRESH_AT = 70;
/** The furthest the indicator travels, however far the finger goes. */
const MAX_TRAVEL = 100;
/** A refresh shows its spinner at least this long (so it reads as done, not as a flicker) and at most the cap. */
const MIN_SPIN_MS = 600;
const MAX_SPIN_MS = 8000;
/** How long the indicator takes to slide back. */
const RETURN_MS = 200;

/** The finger's travel turned into the indicator's: easy at first, stiffer the further it goes. */
export function rubberBand(dy: number): number {
  return MAX_TRAVEL * (1 - Math.exp(-Math.max(0, dy) / 220));
}

type Phase = 'idle' | 'pulling' | 'refreshing' | 'returning';

/**
 * Pull-to-refresh (Android only): dragging down from the top of the page refreshes what the app shows (the device
 * list, and fresh state from every connected device) without reloading the WebView, so nothing open is lost. A
 * ring fills as the pull grows and is full when letting go will refresh. The distance changes on every
 * touchmove, so it is kept here rather than in App, where each change re-rendered every tab.
 */
const PullToRefresh: React.FC<{ disabled?: boolean; onRefresh: () => Promise<unknown> }> = ({ disabled = false, onRefresh }) => {
  const [distance, setDistance] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  // Read through refs so changes don't re-bind the touch listeners.
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const busyRef = useRef(false);

  useEffect(() => {
    if (disabled && !busyRef.current) {
      setDistance(0);
      setPhase('idle');
    }
  }, [disabled]);

  useEffect(() => {
    if (!IS_ANDROID || IS_TV) return;

    let startX = 0;
    let startY = 0;
    let travel = 0;
    let pulling = false;
    let armed = false;
    let returnTimer: ReturnType<typeof setTimeout> | undefined;

    const springBack = () => {
      setPhase('returning');
      setDistance(0);
      clearTimeout(returnTimer);
      returnTimer = setTimeout(() => setPhase('idle'), RETURN_MS);
    };

    const handleTouchStart = (e: TouchEvent) => {
      pulling = false;
      if (disabledRef.current || busyRef.current || e.touches.length !== 1) return;
      // The remote-input surfaces (touchpad, keyboard/D-pad, presenter, joystick) fill the screen and own
      // every drag on it. A stroke on one of them must not refresh the app.
      if ((e.target as HTMLElement | null)?.closest?.('#touchpadSurface, #remoteKeyboardSurface, #presenterSurface, #joystickSurface')) return;
      // Only when the page, and whatever the finger is on, is scrolled to the top.
      for (let el = e.target as HTMLElement | null; el; el = el.parentElement) {
        if (el.scrollTop > 0) return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      travel = 0;
      armed = false;
      pulling = true;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!pulling) return;
      // Disabled mid-pull (a full-screen control opened): the indicator was already removed; it stays gone.
      if (disabledRef.current) {
        pulling = false;
        return;
      }
      const diffX = e.touches[0].clientX - startX;
      const diffY = e.touches[0].clientY - startY;
      // A mostly sideways drag (a system back swipe, a carousel) or an upward one is not a pull.
      if (travel === 0 && (Math.abs(diffX) > Math.abs(diffY) || diffY <= 0)) {
        pulling = false;
        return;
      }
      if (e.cancelable) e.preventDefault();
      travel = rubberBand(diffY);
      // A small tick the moment letting go would refresh, and again if the pull is taken back.
      const nowArmed = travel >= REFRESH_AT;
      if (nowArmed !== armed) {
        armed = nowArmed;
        try {
          navigator.vibrate?.(8);
        } catch {
          // No vibration here; the full ring says the same.
        }
      }
      setPhase('pulling');
      setDistance(travel);
    };

    const handleTouchEnd = () => {
      if (!pulling) return;
      pulling = false;
      if (travel < REFRESH_AT) {
        springBack();
        return;
      }
      busyRef.current = true;
      setPhase('refreshing');
      setDistance(REFRESH_AT);
      const started = Date.now();
      const work = Promise.race([
        Promise.resolve().then(() => onRefreshRef.current()).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, MAX_SPIN_MS)),
      ]);
      void work.then(() => {
        const wait = Math.max(0, MIN_SPIN_MS - (Date.now() - started));
        setTimeout(() => {
          busyRef.current = false;
          springBack();
        }, wait);
      });
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      clearTimeout(returnTimer);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);

  if (phase === 'idle') return null;

  const progress = Math.min(1, distance / REFRESH_AT);
  const ready = phase === 'refreshing' || progress >= 1;
  // A ring of radius 9: its length is 2πr, and the drawn part grows with the pull.
  const circumference = 2 * Math.PI * 9;
  return (
    <div
      className={`pull-refresh-indicator chr-pull${ready ? ' chr-pull-ready' : ''}${phase === 'pulling' ? '' : ' chr-pull-animated'}`}
      aria-hidden="true"
      style={{
        transform: `translateX(-50%) translateY(${distance}px)`,
        opacity: phase === 'returning' ? 0 : Math.min(1, distance / 30),
      }}
    >
      <svg
        viewBox="0 0 24 24"
        width="22"
        height="22"
        className={phase === 'refreshing' ? 'chr-pull-ring chr-pull-ring-spinning' : 'chr-pull-ring'}
        style={phase === 'refreshing' ? undefined : { transform: `rotate(${-90 + progress * 270}deg)` }}
      >
        <circle cx="12" cy="12" r="9" fill="none" className="chr-pull-track" strokeWidth="2.5" />
        <circle
          cx="12"
          cy="12"
          r="9"
          fill="none"
          className="chr-pull-arc"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={phase === 'refreshing' ? circumference * 0.7 : circumference * (1 - progress)}
        />
      </svg>
    </div>
  );
};

export default PullToRefresh;
