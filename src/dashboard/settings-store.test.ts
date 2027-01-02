import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { backupsDir, envPath, listRedactedSettings, readEnvFile, writeEnvPatch } from './settings-store.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-settings-'));
  process.env.SHINOBI_CONFIG_DIR = tmp;
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

beforeEach(() => {
  rmSync(envPath(), { force: true });
  rmSync(backupsDir(), { recursive: true, force: true });
});

describe('settings file', () => {
  it('sets, updates and clears keys and keeps comments', () => {
    writeFileSync(envPath(), '# my notes\nSHINOBI_OLLAMA_URL=http://old:11434\n', 'utf-8');
    const result = writeEnvPatch({ SHINOBI_OLLAMA_URL: 'http://localhost:11434', SHINOBI_GITHUB_TOKEN: 'ghx-test-0123456789' });
    expect(result).toMatchObject({ written: 2, cleared: 0 });
    expect(readFileSync(envPath(), 'utf-8')).toBe('# my notes\nSHINOBI_OLLAMA_URL=http://localhost:11434\n\n# Added via dashboard Settings\nSHINOBI_GITHUB_TOKEN=ghx-test-0123456789\n');
    expect(writeEnvPatch({ SHINOBI_GITHUB_TOKEN: null })).toMatchObject({ written: 0, cleared: 1 });
    expect(readEnvFile().values).toEqual({ SHINOBI_OLLAMA_URL: 'http://localhost:11434' });
    expect(existsSync(`${envPath()}.tmp`)).toBe(false);
  });

  it('a value is one line: a line break cannot add settings under other names', () => {
    for (const value of ['http://x\nNODE_OPTIONS=--inspect=0.0.0.0:9229', 'http://x\r\nSHINOBI_WORKER_CMD=echo', 'a\0b']) {
      expect(() => writeEnvPatch({ SHINOBI_OLLAMA_URL: value })).toThrow(/single line/);
    }
    expect(existsSync(envPath())).toBe(false);
  });

  it('refuses the mask of a secret as its new value, so editing never destroys the real key', () => {
    writeEnvPatch({ SHINOBI_GITHUB_TOKEN: 'ghx-real-key-abcd' });
    const shown = listRedactedSettings().find((s) => s.key === 'SHINOBI_GITHUB_TOKEN')!;
    expect(shown).toMatchObject({ value: '***abcd', is_set: true, is_secret: true });
    expect(() => writeEnvPatch({ SHINOBI_GITHUB_TOKEN: '***abcd' })).toThrow(/masked value/);
    expect(() => writeEnvPatch({ SHINOBI_GITHUB_TOKEN: '***abcdghx-new' })).toThrow(/masked value/);
    expect(readEnvFile().values['SHINOBI_GITHUB_TOKEN']).toBe('ghx-real-key-abcd');
    // A setting that is not secret may start with anything.
    expect(() => writeEnvPatch({ SHINOBI_EMBED_MODEL: '***' })).not.toThrow();
  });

  it('checks enumerated settings and unknown or non-text values', () => {
    expect(() => writeEnvPatch({ SHINOBI_DASHBOARD_AUTH: 'maybe' })).toThrow(/must be one of auto, on, off/);
    expect(() => writeEnvPatch({ SHINOBI_DASHBOARD_AUTH: 'on' })).not.toThrow();
    expect(() => writeEnvPatch({ NODE_OPTIONS: '--inspect' })).toThrow(/unknown setting key/);
    expect(() => writeEnvPatch({ SHINOBI_DASHBOARD_PORT: 8765 as unknown as string })).toThrow(/must be text/);
  });

  it('keeps only the latest backups', () => {
    writeEnvPatch({ SHINOBI_OLLAMA_URL: 'http://a:1' });
    mkdirSync(backupsDir(), { recursive: true });
    for (let i = 0; i < 14; i++) {
      // Backups are named by timestamp: give each its own.
      writeFileSync(join(backupsDir(), `.env-2026-01-01T00-00-${String(i).padStart(2, '0')}-000Z.bak`), 'OLD=1\n', 'utf-8');
    }
    writeEnvPatch({ SHINOBI_OLLAMA_URL: 'http://b:1' });
    expect(readdirSync(backupsDir())).toHaveLength(10);
  });
});
