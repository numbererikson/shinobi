import { afterEach, describe, expect, it } from 'vitest';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

import { configDir } from './config.js';
import { closeDb, getDb } from './db.js';

// A test that forgets its own SHINOBI_CONFIG_DIR / SHINOBI_DB_PATH must never
// open the owner's database or read their settings (src/__tests__/isolated-home.ts).

const saved = { config: process.env['SHINOBI_CONFIG_DIR'], db: process.env['SHINOBI_DB_PATH'] };

afterEach(() => {
  closeDb();
  for (const [key, value] of [['SHINOBI_CONFIG_DIR', saved.config], ['SHINOBI_DB_PATH', saved.db]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('a test never reaches the owner\'s ~/.shinobi', () => {
  it('runs with a home folder of its own', () => {
    expect(resolve(homedir())).not.toBe(resolve(userInfo().homedir));
  });

  it('without a config dir of its own, the default is not the owner\'s, and the database does not open', () => {
    delete process.env['SHINOBI_CONFIG_DIR'];
    delete process.env['SHINOBI_DB_PATH'];
    expect(configDir().startsWith(join(resolve(userInfo().homedir), '.shinobi'))).toBe(false);
    expect(() => getDb()).toThrow();
  });
});
