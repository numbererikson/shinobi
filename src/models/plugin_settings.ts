import { getDb } from '../lib/db.js';
import { parseJsonOrNull } from '../lib/json.js';
import { openSecret, sealSecret } from '../lib/secret-box.js';

/**
 * The stored settings of plugins, by plugin name. A secret is sealed before it
 * is written (lib/secret-box.ts); what cannot be opened reads as missing.
 * services/plugins/settings.ts checks values against what the plugin declared.
 */

export type PluginSettingValue = string | number | boolean;

interface Row {
  key: string;
  value: string;
  sealed: number;
}

const context = (plugin: string, key: string): string => `plugin-setting\u0000${plugin}\u0000${key}`;

function decode(plugin: string, row: Row): PluginSettingValue | null {
  const json = row.sealed === 1 ? openSecret(row.value, context(plugin, row.key)) : row.value;
  return json === null ? null : parseJsonOrNull<PluginSettingValue>(json);
}

export function getPluginSetting(plugin: string, key: string): PluginSettingValue | null {
  const row = getDb()
    .prepare<[string, string], Row>('SELECT key, value, sealed FROM plugin_settings WHERE plugin = ? AND key = ?')
    .get(plugin, key);
  return row ? decode(plugin, row) : null;
}

/** Every readable stored value of one plugin, in one query. */
export function getPluginSettings(plugin: string): Map<string, PluginSettingValue> {
  const rows = getDb()
    .prepare<[string], Row>('SELECT key, value, sealed FROM plugin_settings WHERE plugin = ?')
    .all(plugin);
  const out = new Map<string, PluginSettingValue>();
  for (const row of rows) {
    const value = decode(plugin, row);
    if (value !== null) out.set(row.key, value);
  }
  return out;
}

/** The keys of one plugin that have a stored value, readable or not. */
export function listStoredSettingKeys(plugin: string): string[] {
  return getDb()
    .prepare<[string], { key: string }>('SELECT key FROM plugin_settings WHERE plugin = ?')
    .all(plugin)
    .map((r) => r.key);
}

/** Write these values of one plugin in one transaction: null deletes a value, a secret is sealed. */
export function writePluginSettings(plugin: string, changes: { key: string; value: PluginSettingValue | null; secret: boolean }[]): void {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO plugin_settings (plugin, key, value, sealed, updated_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(plugin, key)
       DO UPDATE SET value = excluded.value, sealed = excluded.sealed, updated_at = excluded.updated_at`,
  );
  const remove = db.prepare('DELETE FROM plugin_settings WHERE plugin = ? AND key = ?');
  db.transaction(() => {
    for (const { key, value, secret } of changes) {
      if (value === null) {
        remove.run(plugin, key);
        continue;
      }
      const json = JSON.stringify(value);
      upsert.run(plugin, key, secret ? sealSecret(json, context(plugin, key)) : json, secret ? 1 : 0);
    }
  })();
}

/** Forget every setting of a plugin: it was removed. */
export function deletePluginSettings(plugin: string): number {
  return getDb().prepare('DELETE FROM plugin_settings WHERE plugin = ?').run(plugin).changes;
}
