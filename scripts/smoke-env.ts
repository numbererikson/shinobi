// Imported first by every smoke script, before anything reads the environment.
//
// A smoke run works in its own throwaway directory: the developer's real
// Shinobi database, settings and plugins (~/.shinobi, or wherever
// SHINOBI_CONFIG_DIR points) are never opened, whatever the shell exports.
// Search stays on fulltext: no embedding model download in CI.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'shinobi-smoke-'));
process.env['SHINOBI_CONFIG_DIR'] = dir;
process.env['SHINOBI_DB_PATH'] = join(dir, 'shinobi.db');
process.env['SHINOBI_PLUGINS_DIR'] = join(dir, 'plugins');
process.env['SHINOBI_EMBED_PROVIDER'] ??= 'none';

process.on('exit', () => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows keeps an open database file locked: the OS temp cleanup takes it later.
  }
});

export const SMOKE_DIR = dir;
