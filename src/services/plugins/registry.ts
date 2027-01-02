import { stderr } from 'node:process';
import { appendTool, type ShinobiTool } from '../../server/tools/registry.js';
import {
  deletePluginState,
  getPluginState,
  setPluginState,
  updatePluginState,
} from '../../models/plugin_state.js';
import type { SafePushResult } from '../push/web-push.js';
import { createApi, type ShinobiApi } from './api.js';
import { discoverPlugins, type DiscoverOptions } from './discovery.js';
import { callChecked } from '../../lib/validate-args.js';
import { resolveOwnedTool, type ToolHandler } from './invoke.js';
import {
  runPluginPushAction,
  sendPluginNotification,
  type PluginNotification,
  type PushActionResult,
  type PushSender,
} from './notify.js';
import { findPlugin, recordPlugin } from './state.js';
import { installedAtOf } from './files.js';
import { ensureModulePositions } from '../modules.js';
import { registerPluginPage, type PluginPageDef } from './pages.js';
import { registerPluginSchedule, validateScheduleDef, type PluginScheduleDef } from './schedules.js';
import { registerBriefSection, validateBriefSection, type BriefSectionDef } from '../brief/brief.js';
import { createThemesHandle, hostThemes, registerThemeProvider, type PluginThemes, type ThemeProvider } from './themes.js';
import { cleanTile, registerPluginTile, validateTileDef, type PluginTile, type PluginTileDef } from './tiles.js';
import {
  createSettingsReader,
  declaredSettings,
  registerPluginSettings,
  saveSettings,
  validateSettingDefs,
  type DeclaredSetting,
  type PluginSettingDef,
  type PluginSettingsReader,
} from './settings.js';

const PLUGIN_TOOL_NAME = /^plugin_[a-z][a-z0-9_]*$/;

export interface PluginToolDef {
  name: string;
  description: string;
  inputSchema: object;
  handler: (args: Record<string, unknown>, api: ShinobiApi) => unknown | Promise<unknown>;
}

/**
 * Durable key/value state handed to a plugin, scoped to that plugin's name so
 * one plugin can never touch another's keys. Values are JSON-serializable.
 * `update` is an atomic read-modify-write for the common get→mutate→set pattern.
 */
export interface PluginStateStore {
  get<T>(key: string): T | null;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  update<T>(key: string, mutator: (current: T | null) => T): T;
}

export interface PluginRegistry {
  registerTool(def: PluginToolDef): void;
  /**
   * Add a page to the dashboard (an app in the dock). The page is data: `render`
   * returns blocks the dashboard draws; buttons call this plugin's own tools.
   * Plugins written for older hosts should check `typeof registry.registerPage`.
   */
  registerPage(def: PluginPageDef): void;
  /**
   * Run `def.run` on a cron schedule. Ticks only in the dashboard process; each
   * slot runs at most once. Plugins written for older hosts should check
   * `typeof registry.schedule`.
   */
  schedule(def: PluginScheduleDef): void;
  /**
   * Push a notification to every subscribed device. Up to two buttons, each
   * calling one of this plugin's own tools when pressed. Never throws on
   * delivery failure; invalid input throws.
   */
  notify(notification: PluginNotification): Promise<SafePushResult>;
  /**
   * Add a short section to the daily morning brief (plain text lines, e.g.
   * today's reminders). Return null to stay out of a given day's brief.
   * Plugins written for older hosts should check `typeof registry.brief`.
   */
  brief(def: BriefSectionDef): void;
  /**
   * Declare the settings this plugin needs (an address, an account, a
   * password, an API key). The owner enters them on the dashboard's Plugins
   * page; Shinobi keeps them for this plugin, a secret sealed, and deletes
   * them when the plugin is removed. Call once, while registering. Plugins
   * written for older hosts should check `typeof registry.registerSettings`.
   */
  registerSettings(defs: PluginSettingDef[]): void;
  /** Read the declared settings when a tool runs: a change on the Plugins page applies without a restart. */
  settings: PluginSettingsReader;
  /**
   * Offer colour themes for the dashboard. The provider is asked each time
   * the themes are listed, so a theme the plugin saved a moment ago is
   * offered at once; an invalid theme is left out (see `themes.check`). One
   * provider per plugin: a second call throws. Plugins written for older
   * hosts should check `typeof registry.registerThemes`.
   */
  registerThemes(provider: ThemeProvider): void;
  /** The dashboard's theme: the one chosen, choose one, list all on offer, check a theme as the host will. */
  themes: PluginThemes;
  /**
   * Put a tile on the Today screen: what the plugin has to show right now (a
   * figure, a few lines, a small bar chart, progress). The tile is data; the
   * dashboard draws it in the theme's look. `render` runs each time Today
   * loads, with a 3 s timeout; return null for no tile. One tile per plugin:
   * a second call throws. Plugins written for older hosts should check
   * `typeof registry.tile`.
   */
  tile(def: PluginTileDef): void;
  /** Durable, SQLite-backed state scoped to this plugin. */
  state: PluginStateStore;
}

/** Build a state handle bound to a single plugin's namespace. */
export function scopedPluginState(pluginName: string): PluginStateStore {
  return {
    get: (key) => getPluginState(pluginName, key),
    set: (key, value) => setPluginState(pluginName, key, value),
    delete: (key) => deletePluginState(pluginName, key),
    update: (key, mutator) => updatePluginState(pluginName, key, mutator),
  };
}

type PluginModule = {
  default?: (registry: PluginRegistry, api: ShinobiApi) => void | Promise<void>;
  register?: (registry: PluginRegistry, api: ShinobiApi) => void | Promise<void>;
};

function buildPluginRegistry(pluginName: string, api: ShinobiApi): PluginRegistry {
  return {
    state: scopedPluginState(pluginName),
    settings: createSettingsReader(pluginName, () => declaredSettings(pluginName)),
    registerSettings(defs) {
      registerPluginSettings(pluginName, defs);
    },
    registerTool(def) {
      if (!PLUGIN_TOOL_NAME.test(def.name)) {
        throw new Error(
          `plugin '${pluginName}': tool name '${def.name}' must match /^plugin_[a-z][a-z0-9_]*$/`,
        );
      }
      const tool: ShinobiTool = {
        name: def.name,
        description: def.description,
        inputSchema: def.inputSchema,
        handler: (args) => def.handler(args, api),
      };
      appendTool(tool);
      const info = findPlugin(pluginName);
      if (info) info.tools_registered.push(def.name);
    },
    registerPage(def) {
      registerPluginPage(pluginName, def);
    },
    schedule(def) {
      registerPluginSchedule(pluginName, def, api);
    },
    notify(notification) {
      return sendPluginNotification(pluginName, notification, (tool) => resolveOwnedTool(pluginName, tool) !== null);
    },
    brief(def) {
      registerBriefSection(pluginName, def, api);
    },
    registerThemes(provider) {
      registerThemeProvider(pluginName, provider);
    },
    themes: hostThemes,
    tile(def) {
      registerPluginTile(pluginName, def, api);
    },
  };
}

export interface InProcessRegistryOptions {
  /** Replaces web push delivery, e.g. to capture payloads in tests. */
  send?: PushSender;
}

/**
 * In-process registry for tests and smoke harnesses. Unlike the discovery path
 * it collects tools, pages and schedules locally (instead of mutating the global
 * registries), validates them the same way, and exposes scoped, real
 * SQLite-backed state and settings. `registry.themes` offers only this
 * plugin's own themes; the selected theme is stored in the database.
 * `runSchedule` fires a schedule on demand, `runPushAction` presses a
 * notification button by its token, and `saveSettings` enters settings as
 * the owner would on the Plugins page.
 */
export function createInProcessRegistry(
  pluginName: string,
  api: ShinobiApi = createApi(),
  options: InProcessRegistryOptions = {},
): {
  registry: PluginRegistry;
  tools: Map<string, PluginToolDef>;
  pages: Map<string, PluginPageDef>;
  schedules: Map<string, PluginScheduleDef>;
  briefs: Map<string, BriefSectionDef>;
  /** The plugin's tile as the Today screen would show it now (null: no tile, or it returned nothing). */
  renderTile: () => Promise<PluginTile | null>;
  call: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
  runSchedule: (id: string) => Promise<unknown>;
  runPushAction: (token: string) => Promise<PushActionResult>;
  saveSettings: (values: Record<string, unknown>) => void;
} {
  const tools = new Map<string, PluginToolDef>();
  const pages = new Map<string, PluginPageDef>();
  const schedules = new Map<string, PluginScheduleDef>();
  const briefs = new Map<string, BriefSectionDef>();
  let settings: DeclaredSetting[] | null = null;
  let themeProvider: ThemeProvider | null = null;
  let tileDef: PluginTileDef | null = null;
  const registry: PluginRegistry = {
    state: scopedPluginState(pluginName),
    settings: createSettingsReader(pluginName, () => settings),
    registerSettings(defs) {
      if (settings) throw new Error(`plugin '${pluginName}': registerSettings may be called once`);
      settings = validateSettingDefs(pluginName, defs);
    },
    registerTool(def) {
      if (!PLUGIN_TOOL_NAME.test(def.name)) {
        throw new Error(
          `plugin '${pluginName}': tool name '${def.name}' must match /^plugin_[a-z][a-z0-9_]*$/`,
        );
      }
      if (tools.has(def.name)) {
        throw new Error(`plugin '${pluginName}': duplicate tool '${def.name}'`);
      }
      tools.set(def.name, def);
    },
    registerPage(def) {
      if (pages.has(def.id)) throw new Error(`plugin '${pluginName}': duplicate page '${def.id}'`);
      pages.set(def.id, def);
    },
    schedule(def) {
      validateScheduleDef(pluginName, def);
      if (schedules.has(def.id)) throw new Error(`plugin '${pluginName}': duplicate schedule '${def.id}'`);
      schedules.set(def.id, def);
    },
    notify(notification) {
      return sendPluginNotification(pluginName, notification, (tool) => tools.has(tool), options.send);
    },
    brief(def) {
      validateBriefSection(pluginName, def);
      if (briefs.has(def.id)) throw new Error(`plugin '${pluginName}': duplicate brief section '${def.id}'`);
      briefs.set(def.id, def);
    },
    registerThemes(provider) {
      if (typeof provider !== 'function') throw new Error(`plugin '${pluginName}': registerThemes takes a function that returns the plugin's themes`);
      if (themeProvider) throw new Error(`plugin '${pluginName}': registerThemes may be called once`);
      themeProvider = provider;
    },
    // Only this plugin's own themes are on offer; the choice is stored as on a server.
    themes: createThemesHandle(() => (themeProvider ? [{ plugin: pluginName, provider: themeProvider }] : [])),
    tile(def) {
      validateTileDef(pluginName, def);
      if (tileDef) throw new Error(`plugin '${pluginName}': tile may be registered once`);
      tileDef = def;
    },
  };
  // As on a running server: arguments are checked against the tool's inputSchema first.
  const checked =
    (def: PluginToolDef): ToolHandler =>
    (args) =>
      callChecked({ inputSchema: def.inputSchema, handler: (a) => def.handler(a, api) }, args);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const def = tools.get(name);
    if (!def) throw new Error(`no tool '${name}'`);
    return await checked(def)(args);
  };
  const runSchedule = async (id: string): Promise<unknown> => {
    const def = schedules.get(id);
    if (!def) throw new Error(`no schedule '${id}'`);
    return await def.run(api);
  };
  const runPushAction = (token: string): Promise<PushActionResult> =>
    runPluginPushAction(token, (plugin, tool) => {
      const def = plugin === pluginName ? tools.get(tool) : undefined;
      return def ? checked(def) : null;
    });
  const saveOwnerSettings = (values: Record<string, unknown>): void => {
    if (!settings) throw new Error(`plugin '${pluginName}' declared no settings`);
    saveSettings(pluginName, settings, values);
  };
  const renderTile = async (): Promise<PluginTile | null> => (tileDef ? cleanTile(await tileDef.render(api)) : null);
  return { registry, tools, pages, schedules, briefs, renderTile, call, runSchedule, runPushAction, saveSettings: saveOwnerSettings };
}

export async function loadDiscoveredPlugins(options: DiscoverOptions = {}): Promise<void> {
  const api = createApi();
  const found = await discoverPlugins(options);

  for (const candidate of found) {
    recordPlugin({
      name: candidate.name,
      source: candidate.source,
      module_path: candidate.module_path,
      tools_registered: [],
      pages_registered: [],
      schedules_registered: [],
      error: candidate.error ?? null,
    });
    if (candidate.error) {
      stderr.write(`shinobi plugin: ${candidate.name} ${candidate.error}\n`);
      continue;
    }

    let mod: PluginModule;
    try {
      mod = (await import(candidate.module_path)) as PluginModule;
    } catch (err) {
      const info = findPlugin(candidate.name);
      if (info) info.error = `import failed: ${err instanceof Error ? err.message : String(err)}`;
      stderr.write(`shinobi plugin: failed to import ${candidate.name}: ${info?.error}\n`);
      continue;
    }

    const register = mod.default ?? mod.register;
    if (typeof register !== 'function') {
      const info = findPlugin(candidate.name);
      if (info) info.error = 'no default/register export';
      continue;
    }

    try {
      await register(buildPluginRegistry(candidate.name, api), api);
    } catch (err) {
      const info = findPlugin(candidate.name);
      if (info) info.error = `register threw: ${err instanceof Error ? err.message : String(err)}`;
      stderr.write(`shinobi plugin: register failed for ${candidate.name}: ${info?.error}\n`);
    }
  }

  // A plugin seen for the first time takes the next place among the apps, in the order the
  // files were installed (a bundled plugin counts as installed first); one that has a place
  // (from earlier, or from the owner) keeps it.
  ensureModulePositions([...found].sort((a, b) => installedAtOf(a.file, a.source) - installedAtOf(b.file, b.source)).map((c) => c.name));
}
