import { getDb } from '../lib/db.js';
import { pageTitleOf } from './plugins/pages.js';
import { listLoadedPlugins } from './plugins/state.js';

/**
 * Modules = the built-in Development module (projects, tasks, decisions, dead
 * ends, notes, plans, recall, approvals …) plus every loaded plugin. Each can
 * be switched off on its own: its MCP tools leave tools/list and refuse
 * calls, and its dashboard pages disappear. Everything is on by default.
 * Plugin modules (the apps in the dock) come in the order they were
 * installed (a plugin bundled with Shinobi counts as installed first) until
 * the owner sets another on Settings → Modules; a plugin does not choose its
 * place. Development always comes first.
 */

export const DEVELOPMENT = 'development';
/**
 * Always-on core tools every client needs, also on /mcp/home: push
 * notifications and the server health report. Not a switchable module.
 */
export const SYSTEM = 'system';
const SYSTEM_TOOLS = new Set(['notify', 'system_status', 'morning_brief']);

export interface ModuleInfo {
  id: string;
  name: string;
  kind: 'builtin' | 'plugin';
  enabled: boolean;
  tools: number;
  pages: string[];
  error: string | null;
}

/** "user/shinobi-plugin-music" → "Music", "bundled/shinobi-plugin-themes" → "Themes", "@shinobi/plugin-fitness" → "Fitness". */
export function moduleDisplayName(pluginName: string): string {
  const base = pluginName.replace(/^(?:user|bundled)\//, '').replace(/^@[^/]+\//, '').replace(/^shinobi-plugin-/, '').replace(/^plugin-/, '');
  const words = base.split(/[-_]+/).filter(Boolean);
  return words.length ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') : pluginName;
}

/** What the owner sees a plugin module called: the dock's name (its first page's title), else one made from the file name. */
export function moduleName(pluginName: string): string {
  return pageTitleOf(pluginName) ?? moduleDisplayName(pluginName);
}

export function disabledModules(): Set<string> {
  try {
    const rows = getDb().prepare('SELECT id FROM modules WHERE enabled = 0').all() as { id: string }[];
    return new Set(rows.map((r) => r.id));
  } catch {
    // Database not migrated yet (tests, first boot): everything is enabled.
    return new Set();
  }
}

export function isModuleEnabled(id: string): boolean {
  return !disabledModules().has(id);
}

export function setModuleEnabled(id: string, enabled: boolean): void {
  getDb()
    .prepare(
      `INSERT INTO modules (id, enabled, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
    )
    .run(id, enabled ? 1 : 0);
}

/** The owner's place for each placed module (1 = first); a module with no place is absent. */
export function modulePositions(): Map<string, number> {
  try {
    const rows = getDb().prepare('SELECT id, position FROM modules WHERE position IS NOT NULL').all() as { id: string; position: number }[];
    return new Map(rows.map((r) => [r.id, r.position]));
  } catch {
    // Database not migrated yet (tests, first boot): nothing is placed.
    return new Map();
  }
}

/**
 * Give a place to each module that has none, after the placed ones, in the
 * order given (the order the plugins were installed). Runs when the plugins
 * load, so a new plugin comes last and an old one keeps its place.
 */
export function ensureModulePositions(installOrder: string[]): void {
  const db = getDb();
  const positions = modulePositions();
  let next = Math.max(0, ...positions.values()) + 1;
  const place = db.prepare(
    `INSERT INTO modules (id, position, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`,
  );
  db.transaction(() => {
    for (const id of installOrder) if (!positions.has(id)) place.run(id, next++);
  })();
}

/** A removed plugin loses its place and its switch: installed again, it comes last and is on. */
export function forgetModule(id: string): void {
  getDb().prepare('DELETE FROM modules WHERE id = ?').run(id);
}

/**
 * The owner's order of the plugin modules (Settings → Modules); a plugin left
 * out loses its place and follows the placed ones. Switching a module on or
 * off is kept.
 */
export function setModuleOrder(ids: string[]): void {
  const db = getDb();
  const place = db.prepare(
    `INSERT INTO modules (id, position, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at`,
  );
  db.transaction(() => {
    db.prepare('UPDATE modules SET position = NULL WHERE position IS NOT NULL').run();
    ids.forEach((id, i) => place.run(id, i + 1));
  })();
}

/** Sort key for a plugin module: its place, or after every placed one. */
export function placeOf(positions: Map<string, number>, id: string): number {
  return positions.get(id) ?? Number.MAX_SAFE_INTEGER;
}

/** The module a tool belongs to: System, the plugin that registered it, else Development. */
export function moduleOfTool(toolName: string): string {
  if (SYSTEM_TOOLS.has(toolName)) return SYSTEM;
  if (toolName.startsWith('plugin_')) {
    const owner = listLoadedPlugins().find((p) => p.tools_registered.includes(toolName));
    if (owner) return owner.name;
  }
  return DEVELOPMENT;
}

export function isToolEnabled(toolName: string, disabled: Set<string> = disabledModules()): boolean {
  return !disabled.has(moduleOfTool(toolName));
}

export function knownModuleIds(): string[] {
  return [DEVELOPMENT, ...listLoadedPlugins().map((p) => p.name)];
}

/** Development first, then the plugins in their places, as the dock shows their apps. */
export function listModules(builtinToolCount: number): ModuleInfo[] {
  const disabled = disabledModules();
  const positions = modulePositions();
  const plugins = listLoadedPlugins()
    .map((p) => ({ p, place: placeOf(positions, p.name), name: moduleName(p.name) }))
    .sort((a, b) => a.place - b.place);
  return [
    { id: DEVELOPMENT, name: 'Development', kind: 'builtin', enabled: !disabled.has(DEVELOPMENT), tools: builtinToolCount, pages: [], error: null },
    ...plugins.map(({ p, name }) => ({
      id: p.name,
      name,
      kind: 'plugin' as const,
      enabled: !disabled.has(p.name),
      tools: p.tools_registered.length,
      pages: p.pages_registered,
      error: p.error,
    })),
  ];
}
