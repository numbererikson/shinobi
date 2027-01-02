import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { listModules } from '../modules.js';
import { removePluginFile } from './files.js';
import { listPluginPages } from './pages.js';
import { loadDiscoveredPlugins } from './registry.js';

// The apps come in the order their plugins were installed: the time the
// dashboard recorded (.sources.json), else the file's own. Not by name, and
// not by a number a plugin picks for itself.

let tmp: string;
let plugins: string;
const file = (name: string, minutesAgo: number, extra = '') => {
  const path = join(plugins, `${name}.mjs`);
  writeFileSync(path, `export default function register(registry) { registry.registerPage({ id: '${name}', title: '${name}', ${extra} render: () => [] }); }\n`);
  const at = new Date(Date.now() - minutesAgo * 60_000);
  utimesSync(path, at, at);
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-install-order-'));
  plugins = join(tmp, 'plugins');
  mkdirSync(plugins);
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_PLUGINS_DIR = plugins;
  applyPendingMigrations();
  file('alpha', 10); // installed last, first by name
  file('zeta', 30, 'order: 1,'); // asks to be first: no place of its own
  file('beta', 5); // its file is new, but the dashboard recorded the install first
  writeFileSync(join(plugins, '.sources.json'), JSON.stringify({ 'beta.mjs': { url: null, sha256: 'x', installed_at: new Date(Date.now() - 60 * 60_000).toISOString() } }));
  await loadDiscoveredPlugins();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_PLUGINS_DIR;
});

describe('install order', () => {
  it('orders the sidebar and the module list by when each plugin was installed', () => {
    expect(listPluginPages().map((p) => p.id)).toEqual(['beta', 'zeta', 'alpha']);
    expect(listModules(0).slice(1).map((m) => m.id)).toEqual(['user/beta', 'user/zeta', 'user/alpha']);
    expect(getDb().prepare('SELECT id, position FROM modules ORDER BY position').all()).toEqual([
      { id: 'user/beta', position: 1 },
      { id: 'user/zeta', position: 2 },
      { id: 'user/alpha', position: 3 },
    ]);
  });

  it('forgets a removed plugin\'s place', () => {
    expect(removePluginFile('zeta.mjs')).toBe(true);
    expect(getDb().prepare('SELECT id FROM modules ORDER BY position').all()).toEqual([{ id: 'user/beta' }, { id: 'user/alpha' }]);
  });
});
