// Runs before every test file (vitest.config.ts, setupFiles).
//
// Each test file gets a home folder of its own, so a test that does not set
// SHINOBI_CONFIG_DIR or SHINOBI_DB_PATH never reaches the owner's ~/.shinobi:
// their database, their settings file, their dashboard token, their plugins.
// In that home, .shinobi is a file and not a folder: opening the database or
// writing a setting under it fails, so the test that forgot shows up.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'shinobi-test-home-'));
writeFileSync(join(home, '.shinobi'), 'A test reached the default config dir: give it SHINOBI_CONFIG_DIR and SHINOBI_DB_PATH of its own.\n');
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;

afterAll(() => {
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
