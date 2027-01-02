import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configDir } from '../../lib/config.js';

export interface PluginCandidate {
  name: string;
  source: 'user';
  module_path: string;
  /** The file in the plugins directory, e.g. "shinobi-plugin-music.mjs". */
  file: string;
}

/**
 * The one directory plugins are loaded from: `<config dir>/plugins`, or
 * SHINOBI_PLUGINS_DIR. A plugin runs inside the Shinobi process with full
 * access to the database, so nothing is ever loaded from the directory an MCP
 * client happens to start the server in (a project's node_modules is not the
 * owner's choice of what to run). To develop a plugin, point
 * SHINOBI_PLUGINS_DIR at the folder that holds it.
 */
export function userPluginsDir(): string {
  const override = process.env['SHINOBI_PLUGINS_DIR'];
  if (override && override.length > 0) return override;
  return join(configDir(), 'plugins');
}

/** The name a plugin file loads under: "user/adguard" for adguard.mjs. */
export function pluginNameOf(file: string): string {
  return `user/${file.replace(/\.m?js$/, '')}`;
}

export async function discoverPlugins(): Promise<PluginCandidate[]> {
  const dir = userPluginsDir();
  if (!existsSync(dir)) return [];

  const out: PluginCandidate[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (!(entry.endsWith('.js') || entry.endsWith('.mjs'))) continue;
    const full = join(dir, entry);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;
    out.push({
      name: pluginNameOf(entry),
      source: 'user',
      module_path: pathToFileURL(full).href,
      file: entry,
    });
  }
  return out;
}
