import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The renderer reads the product's browser-safe Desktop entry (src/surfaces/desktop.ts) from the repository source, never a build
// in dist/. Only that entry and the one package alias it imports resolve; any other `#…` import fails the build.
const source = fileURLToPath(new URL('../../src/', import.meta.url));
export default defineConfig({
  clearScreen: false,
  // React's automatic JSX runtime through Vite's own Oxc transform (no extra plugin).
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: [
    { find: /^@deckent\/desktop$/, replacement: `${source}surfaces/desktop.ts` },
    { find: /^#platform\/core\/i18n\/desktop\/index\.js$/, replacement: `${source}platform/core/i18n/desktop/index.ts` },
  ] },
  server: { port: 5173, strictPort: true, fs: { allow: ['.', source] } },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
