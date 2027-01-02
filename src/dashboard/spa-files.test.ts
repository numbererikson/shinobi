import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iconUrl, SPA_DIR } from './spa-files.js';

describe('iconUrl', () => {
  it('carries a hash of the built icon, so a replaced icon gets a new URL', () => {
    const file = resolve(SPA_DIR, 'icon-192.svg');
    // Without a built dashboard there is nothing to hash: the plain URL.
    const expected = existsSync(file)
      ? `/icon-192.svg?v=${createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10)}`
      : '/icon-192.svg';
    expect(iconUrl()).toBe(expected);
    expect(iconUrl()).toBe(expected);
  });

  it('is what the sign-in and consent pages link, never the bare icon path', () => {
    for (const page of ['auth.ts', 'oauth.ts']) {
      const code = readFileSync(resolve(__dirname, page), 'utf8');
      expect(code, page).not.toMatch(/(?:href|src)="\/icon-192\.svg"/);
      expect(code, page).toContain('${iconUrl()}');
    }
  });
});
