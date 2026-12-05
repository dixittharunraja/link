import { useEffect, useState } from 'react';

/**
 * The app's desktop title bar sits above every full-screen panel, so anything pinned to a panel's top edge
 * would hide behind it. Returns how far down the bar reaches (0 on the phone, which has none), measured
 * again whenever the window is resized.
 */
export function useTitleBarInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const measure = () => {
      const bar = document.querySelector<HTMLElement>('.desktop-titlebar');
      setInset(bar ? Math.round(bar.getBoundingClientRect().bottom) : 0);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return inset;
}
