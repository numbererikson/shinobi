import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The built dashboard: dist/dashboard-spa, two levels above this module both in src/ (tsx) and in dist/. */
export const SPA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'dashboard-spa');

let cachedIconUrl: string | null = null;

/**
 * The app icon's URL for the pages the server writes itself (sign-in, OAuth
 * consent). It carries a hash of the icon file: browsers keep a page icon for
 * long, and a replaced icon under the same URL is not fetched again. The
 * dashboard's own page gets the same treatment at build time
 * (dashboard-spa/vite.config.ts).
 */
export function iconUrl(): string {
  if (cachedIconUrl) return cachedIconUrl;
  const file = resolve(SPA_DIR, 'icon-192.svg');
  cachedIconUrl = existsSync(file)
    ? `/icon-192.svg?v=${createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10)}`
    : '/icon-192.svg';
  return cachedIconUrl;
}
