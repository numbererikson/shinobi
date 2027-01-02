import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configDir } from '../../lib/config.js';

/** Where a plugin comes from: the owner's plugins directory, or the Shinobi package itself. */
export type PluginSource = 'user' | 'bundled';

export interface PluginCandidate {
  name: string;
  source: PluginSource;
  module_path: string;
  /** The file, e.g. "shinobi-plugin-music.mjs" (in the plugins directory, or in bundled-plugins/). */
  file: string;
  /** Set when the file is not loaded, with the reason (a user file named like a bundled plugin). */
  error?: string;
}

export interface DiscoverOptions {
  /** Load the plugins bundled with Shinobi too (default). `shinobi plugin check` leaves them out. */
  bundled?: boolean;
}

const PLUGIN_FILE = /\.m?js$/;
const stemOf = (file: string): string => file.replace(/\.m?js$/i, '');

/**
 * The one directory the owner's plugins are loaded from: `<config dir>/plugins`, or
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

/**
 * The plugins shipped inside the Shinobi package (`bundled-plugins/` next to
 * `dist/` and `migrations/`). They are part of Shinobi, so they are trusted
 * like its own code: installed with it, updated with it, never removed from
 * the Plugins page; the owner can switch each off in Settings → Modules.
 */
export function bundledPluginsDir(): string {
  // src/services/plugins (tsx) and dist/services/plugins (built) are both three levels below the package root.
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'bundled-plugins');
}

/** The name a plugin file loads under: "user/adguard" for adguard.mjs. */
export function pluginNameOf(file: string): string {
  return `user/${stemOf(file)}`;
}

/** The name a bundled plugin loads under: "bundled/shinobi-plugin-themes". */
export function bundledPluginNameOf(file: string): string {
  return `bundled/${stemOf(file)}`;
}

function pluginFilesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .filter((entry) => {
      if (!PLUGIN_FILE.test(entry)) return false;
      try {
        return statSync(join(dir, entry)).isFile();
      } catch {
        return false;
      }
    });
}

/** The bundled plugin a file name stands for (the same name, .js or .mjs, any letter case), or null. */
export function bundledPluginFileFor(file: string): string | null {
  const stem = stemOf(file).toLowerCase();
  return pluginFilesIn(bundledPluginsDir()).find((f) => stemOf(f).toLowerCase() === stem) ?? null;
}

/**
 * Every plugin to load: the bundled ones first, then the owner's. A file of
 * the owner's with the name of a bundled plugin is not loaded (the bundled one
 * is); it is listed with the reason, so the Plugins page shows it.
 */
export async function discoverPlugins(options: DiscoverOptions = {}): Promise<PluginCandidate[]> {
  const bundledDir = bundledPluginsDir();
  const bundled = options.bundled === false ? [] : pluginFilesIn(bundledDir);
  const out: PluginCandidate[] = bundled.map((file) => ({
    name: bundledPluginNameOf(file),
    source: 'bundled',
    module_path: pathToFileURL(join(bundledDir, file)).href,
    file,
  }));
  const taken = new Set(bundled.map((file) => stemOf(file).toLowerCase()));

  const dir = userPluginsDir();
  for (const file of pluginFilesIn(dir)) {
    const candidate: PluginCandidate = { name: pluginNameOf(file), source: 'user', module_path: pathToFileURL(join(dir, file)).href, file };
    if (taken.has(stemOf(file).toLowerCase())) {
      candidate.error = `not loaded: a plugin bundled with Shinobi has the name "${stemOf(file)}" and is loaded instead; rename or remove this file`;
    }
    out.push(candidate);
  }
  return out;
}
