import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSecret, sealSecret, secretKeyPath } from './secret-box.js';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'shinobi-secret-box-'));
  process.env.SHINOBI_CONFIG_DIR = join(dir, 'config');
});

afterAll(() => {
  delete process.env.SHINOBI_CONFIG_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe('secret box', () => {
  it('has no key until the first seal, then creates one and keeps using it', () => {
    expect(existsSync(secretKeyPath())).toBe(false);
    expect(openSecret('v1.a.b.c', 'ctx')).toBeNull();

    const sealed = sealSecret('hunter2-example', 'plugin-setting\u0000user/gate\u0000password');
    expect(Buffer.from(readFileSync(secretKeyPath(), 'utf-8').trim(), 'base64')).toHaveLength(32);
    expect(sealed).not.toContain('hunter2');
    expect(sealSecret('hunter2-example', 'x')).not.toBe(sealSecret('hunter2-example', 'x')); // a fresh IV each time
    expect(openSecret(sealed, 'plugin-setting\u0000user/gate\u0000password')).toBe('hunter2-example');
  });

  it('does not open a value sealed for another context, a changed value, or one sealed with another key', () => {
    const sealed = sealSecret('s3cret', 'user/a:password');
    expect(openSecret(sealed, 'user/b:password')).toBeNull();

    const [version, iv, tag, body] = sealed.split('.');
    const flipped = Buffer.from(body!, 'base64');
    flipped[0] = flipped[0]! ^ 1;
    expect(openSecret([version, iv, tag, flipped.toString('base64')].join('.'), 'user/a:password')).toBeNull();
    expect(openSecret('not sealed at all', 'user/a:password')).toBeNull();

    writeFileSync(secretKeyPath(), `${randomBytes(32).toString('base64')}\n`);
    expect(openSecret(sealed, 'user/a:password')).toBeNull();
  });

  it('refuses a key file that does not hold 32 bytes', () => {
    writeFileSync(secretKeyPath(), 'c2hvcnQ=\n');
    expect(() => sealSecret('x', 'y')).toThrow(/32-byte key/);
  });
});
