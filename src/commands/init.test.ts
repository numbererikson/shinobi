import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig, patchConfig } from '../lib/config.js';
import { closeDb } from '../lib/db.js';
import { runInit } from './init.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-init-'));
  process.env.SHINOBI_CONFIG_DIR = join(tmp, 'config');
  process.env.SHINOBI_DB_PATH = join(tmp, 'config', 'test.db');
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

describe('shinobi init', () => {
  it('a second init, in another project, keeps the sync set-up and the settings file', () => {
    const first = runInit({ cwd: join(tmp, 'project-a') });
    expect(first.envCreated).toBe(true);
    expect(first.mcpJsonPath).toBe(join(tmp, 'project-a', '.mcp.json'));

    // What `shinobi sync init` and the dashboard Settings page write.
    patchConfig({ sync: { repo_path: '/backups/shinobi-sync', branch: 'main', last_push_at: '2026-01-01T03:17:00.000Z' } });
    const envPath = join(tmp, 'config', '.env');
    writeFileSync(envPath, 'SHINOBI_TIMEZONE=Europe/Berlin\n', 'utf-8');

    const second = runInit({ cwd: join(tmp, 'project-b') });
    expect(second.envCreated).toBe(false);
    expect(loadConfig().sync).toMatchObject({ repo_path: '/backups/shinobi-sync', branch: 'main', last_push_at: '2026-01-01T03:17:00.000Z' });
    expect(readFileSync(envPath, 'utf-8')).toBe('SHINOBI_TIMEZONE=Europe/Berlin\n');
  });

  it('--force rewrites the MCP client files but never the settings file or the sync set-up', () => {
    const project = join(tmp, 'project-a');
    writeFileSync(join(project, '.mcp.json'), '{"stale":true}\n', 'utf-8');
    const forced = runInit({ cwd: project, force: true });
    expect(forced.mcpJsonPath).toBe(join(project, '.mcp.json'));
    expect(JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf-8'))).toHaveProperty('mcpServers.shinobi');
    expect(forced.envCreated).toBe(false);
    expect(readFileSync(join(tmp, 'config', '.env'), 'utf-8')).toBe('SHINOBI_TIMEZONE=Europe/Berlin\n');
    expect(loadConfig().sync?.repo_path).toBe('/backups/shinobi-sync');
  });
});
