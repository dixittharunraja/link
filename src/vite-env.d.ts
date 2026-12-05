/// <reference types="vite/client" />

declare module '*.png' {
  const src: string;
  export default src;
}
declare module '*.svg' {
  const src: string;
  export default src;
}
declare module '*.jpg' {
  const src: string;
  export default src;
}
declare module '*.jpeg' {
  const src: string;
  export default src;
}

import type { LinkApi } from './types/link';

declare global {
  /** The app version from package.json, injected at build time (vite.config.mts). */
  const __APP_VERSION__: string;

  interface Window {
    /** The native bridge, installed by utils/bridge.ts before React mounts (src/main.tsx), so it is always present. */
    link: LinkApi;
    webkitAudioContext?: typeof AudioContext;
  }
}


