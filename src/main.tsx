import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { installBridge } from './utils/bridge';
import { IS_ANDROID, IS_TV } from './utils/platform';
import { initAccent } from './hooks/useAccent';

initAccent();

// The global stylesheet is in place from the first paint (no unstyled flash while the app loads).
const globalStyles = [...document.head.querySelectorAll('link[rel="stylesheet"], style')];

// The bridge for this platform loads first: the app's modules read link when they are imported.
void installBridge()
  .then(() => import('./App'))
  .then(({ default: App }) => {
    // The app's own styles were just appended after the global ones; move those back to the end so they keep
    // winning ties in the cascade, as they did when the app was part of this bundle.
    globalStyles.forEach((node) => document.head.appendChild(node));
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });

// Platform-only helpers load on the platform that needs them, keeping them out of the shared startup bundle.
if (IS_TV) void import('./utils/tvNav').then((m) => m.initTvNav());
if (IS_ANDROID) void import('./utils/remoteText').then((m) => m.initRemoteText());
