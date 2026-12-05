// Shared test setup. jest-dom's matchers (toBeInTheDocument, toBeDisabled, ...) are registered for every
// file; Testing Library's automatic cleanup needs Vitest globals, which are off, so it is done here for
// the files that run with a DOM.
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { fakeLink } from './fakeLink';

// No test may reach the network; one that needs fetch stubs it (vi.stubGlobal) and gets this back afterwards.
globalThis.fetch = () => Promise.reject(new Error('network access is disabled in tests'));

if (typeof window !== 'undefined') {
  // Many modules read window.link once at import time, so the fake must be in place before the test file's
  // own imports run. Tests reach it through `fakeLink` (src/test/fakeLink.ts).
  window.link = fakeLink.api;

  // jsdom lacks these browser APIs; components only need them to exist.
  if (!window.matchMedia) {
    window.matchMedia = (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }
  class NoopObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  if (!('ResizeObserver' in window)) {
    Object.defineProperty(window, 'ResizeObserver', { value: NoopObserver, writable: true, configurable: true });
  }
  if (!('IntersectionObserver' in window)) {
    Object.defineProperty(window, 'IntersectionObserver', { value: NoopObserver, writable: true, configurable: true });
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
}

afterEach(async () => {
  if (typeof document === 'undefined') return;
  const { cleanup } = await import('@testing-library/react');
  cleanup();
  fakeLink.reset();
  window.link = fakeLink.api;
  localStorage.clear();
});
