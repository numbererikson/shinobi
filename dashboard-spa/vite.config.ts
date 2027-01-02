import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The icons and the web app manifest keep their names (the server and the
 * auth layer know them), so their URLs carry a hash of their contents:
 * browsers keep a page icon for long and fetch a replaced one only from a new
 * URL. Applied to index.html and to the icons listed inside the manifest.
 */
const VERSIONED = ['icon-192.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'manifest.webmanifest'];
function versionIcons(): Plugin {
  const hash = createHash('sha256');
  for (const f of VERSIONED) hash.update(readFileSync(resolve(__dirname, 'public', f)));
  const v = hash.digest('hex').slice(0, 10);
  const names = VERSIONED.map((f) => f.replace(/\./g, '\\.')).join('|');
  const tag = (text: string) => text.replace(new RegExp(`"/(${names})"`, 'g'), `"/$1?v=${v}"`);
  return {
    name: 'shinobi-version-icons',
    transformIndexHtml: (html) => tag(html),
    writeBundle(options) {
      const manifest = resolve(options.dir ?? '', 'manifest.webmanifest');
      if (existsSync(manifest)) writeFileSync(manifest, tag(readFileSync(manifest, 'utf8')));
    },
  };
}

export default defineConfig({
  plugins: [react(), versionIcons()],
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
