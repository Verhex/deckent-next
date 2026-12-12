import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The renderer reads the product's shared EN/TR catalogs from the repository source; nothing else outside this app.
const catalogs = fileURLToPath(new URL('../../src/platform/core/i18n/locales/', import.meta.url));
export default defineConfig({
  clearScreen: false,
  // React's automatic JSX runtime through Vite's own Oxc transform (no extra plugin).
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@catalogs': catalogs } },
  server: { port: 5173, strictPort: true, fs: { allow: ['.', catalogs] } },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
