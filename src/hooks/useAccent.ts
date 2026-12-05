import { useState } from 'react';

// The accent colour: the blue by default, or any hue. A hue fixes only the shade; index.css fixes how light
// and how vivid it is in each theme (oklch), at values chosen so that every hue keeps the blue's contrast:
// near-black text on it at 5:1 or better, its focus ring at 3:1 on the page.
export type Accent = 'blue' | number;

/** Where the slider rests while the blue is chosen: the blue's own hue. */
export const BLUE_HUE = 235;

const KEY = 'link-accent';

/** A whole hue in 0..359 from any number (wrapping round the circle), or null for anything else. */
function toHue(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? ((Math.round(n) % 360) + 360) % 360 : null;
}

function readAccent(): Accent {
  try {
    return toHue(localStorage.getItem(KEY)) ?? 'blue';
  } catch {
    return 'blue';
  }
}

/** The blue is the stylesheet's default, so it needs no attribute. */
function applyAccent(accent: Accent): void {
  const root = document.documentElement;
  if (accent === 'blue') {
    root.removeAttribute('data-accent');
    root.style.removeProperty('--accent-hue');
  } else {
    root.style.setProperty('--accent-hue', String(accent));
    root.setAttribute('data-accent', 'hue');
  }
}

/** Applies the saved accent; main.tsx calls it before the first paint, so the app never flashes blue. */
export function initAccent(): void {
  applyAccent(readAccent());
}

/** The saved accent and the handler that changes it (applied at once, so dragging the slider is live). */
export function useAccent(): { accent: Accent; setAccent: (accent: Accent) => void } {
  const [accent, setState] = useState<Accent>(readAccent);
  const setAccent = (next: Accent) => {
    const value = next === 'blue' ? 'blue' : toHue(next) ?? 'blue';
    setState(value);
    applyAccent(value);
    try {
      localStorage.setItem(KEY, String(value));
    } catch {
      // Not saved (storage blocked): the choice still holds until Link restarts.
    }
  };
  return { accent, setAccent };
}
