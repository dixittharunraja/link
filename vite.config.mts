/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { readFileSync } from 'fs';

// package.json is the one place the version is written (tauri.conf.json reads it too).
const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };

// One build serves both the desktop webview and the Android WebView (frontendDist in
// src-tauri/tauri.conf.json); src/utils/bridge.ts maps each platform onto a single window.link API.
// `tauri android dev` runs the app on a phone, so the dev server listens on the LAN address the
// Tauri CLI exports as TAURI_DEV_HOST.
const devHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  root: resolve(import.meta.dirname, 'src'),
  // Beside the root node_modules, not under src/ (the root), where it would land next to the sources.
  cacheDir: resolve(import.meta.dirname, 'node_modules/.vite'),
  base: './', // relative asset paths; the bundle is served from the app's own asset origin
  build: {
    outDir: resolve(import.meta.dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'es2022',
    // No chunkSizeWarningLimit override: heavy tabs, overlays and libraries (qrcode, jsqr) are loaded with
    // dynamic import(), so a chunk over the default 500 kB warning means something heavy became eager again.
    rollupOptions: {
      output: {
        manualChunks: (id) => (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id) ? 'vendor' : undefined),
      },
    },
  },
  server: {
    port: 5173,
    host: devHost || false,
    hmr: devHost ? { protocol: 'ws', host: devHost, port: 5174 } : undefined,
  },
  test: {
    // Pure modules run in Node; a test that needs a DOM opts in with a `// @vitest-environment jsdom` docblock.
    environment: 'node',
    setupFiles: [resolve(import.meta.dirname, 'src/test/setup.ts')],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      // `root` is src/, so the report would otherwise land inside the sources ESLint and knip scan.
      reportsDirectory: resolve(import.meta.dirname, 'coverage'),
      include: ['**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', 'test/**', 'types/link.ts', 'vite-env.d.ts', 'main.tsx'],
      reporter: ['text-summary', 'text'],
      // Only glue with no logic of its own is left out: main.tsx (mounts App), the bridge's type declarations
      // (types/link.ts) and vite-env.d.ts. The thresholds are a floor a little under what the suite reaches, so CI
      // fails when coverage drops. Run it from a shell whose path spells the drive letter in upper case (D: rather than
      // d:): with a lower-case drive Vitest counts each source file twice and the numbers halve.
      thresholds: { statements: 96, lines: 96, functions: 91, branches: 88 },
    },
  },
});
