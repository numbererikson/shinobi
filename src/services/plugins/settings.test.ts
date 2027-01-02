import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../../lib/migrations.js';
import { closeDb, getDb } from '../../lib/db.js';
import { createInProcessRegistry } from './registry.js';
import { validateSettingDefs, type PluginSettingDef } from './settings.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-plugin-settings-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  delete process.env.SHINOBI_CONFIG_DIR;
  rmSync(tmp, { recursive: true, force: true });
});

const DEFS: PluginSettingDef[] = [
  { key: 'url', label: 'Address', kind: 'url', required: true },
  { key: 'user', label: 'User', default: 'admin' },
  { key: 'password', label: 'Password', secret: true, required: true },
  { key: 'port', label: 'Port', kind: 'number', default: 80 },
  { key: 'mode', label: 'Mode', kind: 'select', options: [{ value: 'fast', label: 'Fast' }, { value: 'safe', label: 'Safe' }] },
  { key: 'verbose', label: 'Verbose', kind: 'boolean', default: false },
];

describe('what a plugin may declare', () => {
  it('accepts the kinds and fills in text as the default kind', () => {
    const defs = validateSettingDefs('user/gate', DEFS);
    expect(defs.map((d) => d.kind)).toEqual(['url', 'text', 'text', 'number', 'select', 'boolean']);
  });

  it.each([
    [[], /1 to 40 settings/],
    [[{ key: 'Bad-Key', label: 'x' }], /must match/],
    [[{ key: 'a', label: 'A' }, { key: 'a', label: 'A again' }], /declared twice/],
    [[{ key: 'a', label: '' }], /label must be a non-empty string/],
    [[{ key: 'a', label: 'A', kind: 'colour' }], /kind must be one of/],
    [[{ key: 'a', label: 'A', kind: 'number', secret: true }], /only a text or url setting can be secret/],
    [[{ key: 'a', label: 'A', secret: true, default: 'x' }], /a secret has no default/],
    [[{ key: 'a', label: 'A', kind: 'select' }], /a select needs 1 to 50 options/],
    [[{ key: 'a', label: 'A', options: [{ value: 'x', label: 'X' }] }], /only a select has options/],
    [[{ key: 'a', label: 'A', kind: 'number', default: 'ten' }], /the default must be a number/],
  ])('refuses %j', (defs, error) => {
    expect(() => validateSettingDefs('user/gate', defs)).toThrow(error);
  });
});

describe('settings of a plugin', () => {
  it('reads defaults, then what the owner entered, converted to the declared kind', () => {
    const { registry, saveSettings } = createInProcessRegistry('user/gate-a');
    registry.registerSettings(DEFS);
    expect(registry.settings.get('user')).toBe('admin');
    expect(registry.settings.get('port')).toBe(80);
    expect(registry.settings.get('url')).toBeNull();
    expect(() => registry.settings.require('url')).toThrow('The gate-a plugin needs "Address": enter it on the Plugins page of the Shinobi dashboard (/plugins).');
    expect(() => registry.settings.get('nope')).toThrow(/setting 'nope' is not declared/);

    saveSettings({ url: ' http://192.0.2.10:3000 ', port: '8080', verbose: 'true', mode: 'safe', password: 'pa ss word' });
    expect(registry.settings.require('url')).toBe('http://192.0.2.10:3000');
    expect(registry.settings.get('port')).toBe(8080);
    expect(registry.settings.get('verbose')).toBe(true);
    expect(registry.settings.get('mode')).toBe('safe');
    expect(registry.settings.require('password')).toBe('pa ss word');

    saveSettings({ port: null, user: '' });
    expect(registry.settings.get('port')).toBe(80);
    expect(registry.settings.get('user')).toBe('admin');
  });

  it('stores a secret sealed and the rest as JSON', () => {
    const { registry, saveSettings } = createInProcessRegistry('user/gate-b');
    registry.registerSettings(DEFS);
    saveSettings({ password: 'correct-horse-example', user: 'ops' });
    const rows = getDb().prepare("SELECT key, value, sealed FROM plugin_settings WHERE plugin = 'user/gate-b' ORDER BY key").all();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual({ key: 'user', value: '"ops"', sealed: 0 });
    expect(rows[0]).toMatchObject({ key: 'password', sealed: 1 });
    expect(JSON.stringify(rows[0])).not.toContain('correct-horse');
  });

  it('saves every value or none, and names the setting a wrong value belongs to', () => {
    const { registry, saveSettings } = createInProcessRegistry('user/gate-c');
    registry.registerSettings(DEFS);
    expect(() => saveSettings({ user: 'ops', url: 'ftp://192.0.2.10' })).toThrow('Address: must start with http:// or https://');
    expect(registry.settings.get('user')).toBe('admin');
    expect(() => saveSettings({ url: 'not an address' })).toThrow(/Address: must be an address/);
    expect(() => saveSettings({ port: 'ten' })).toThrow('Port: must be a number');
    expect(() => saveSettings({ mode: 'slow' })).toThrow('Mode: must be one of fast, safe');
    expect(() => saveSettings({ verbose: 'yes' })).toThrow('Verbose: must be true or false');
    expect(() => saveSettings({ user: 'two\nlines' })).toThrow('User: must be one line without control characters');
    expect(() => saveSettings({ colour: 'red' })).toThrow("gate-c has no setting 'colour'");
  });

  it('keeps one plugin from reading another plugin\'s values', () => {
    const a = createInProcessRegistry('user/gate-d');
    const b = createInProcessRegistry('user/gate-e');
    a.registry.registerSettings(DEFS);
    b.registry.registerSettings(DEFS);
    a.saveSettings({ password: 'only-for-d' });
    expect(b.registry.settings.get('password')).toBeNull();
    expect(() => a.registry.registerSettings(DEFS)).toThrow(/may be called once/);
  });
});
