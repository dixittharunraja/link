import { useEffect, useState } from 'react';

export interface ViewportSize {
  w: number;
  h: number;
}

/**
 * The window's inner size, kept current on resize. Measured in JS rather than with CSS 100vh/100vw, which
 * can differ slightly from window.innerWidth/innerHeight in mobile WebViews: one value for both the rotated
 * box's size and the hit-test math keeps edges from being clipped.
 */
export function useViewportSize(): ViewportSize {
  const [size, setSize] = useState<ViewportSize>(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}
