import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, '..', 'dist', 'dashboard-spa'),
    emptyOutDir: true,
    sourcemap: true,
    // Fonts stay files: an inlined data: font would be refused by the
    // content policy (font-src falls back to 'self').
    assetsInlineLimit: (file) => (/\.(woff2?|ttf)$/.test(file) ? false : undefined),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8765',
    },
  },
});
