// `shinobi plugin check <file>`: try a plugin without installing it.
//
// The plugin is loaded the way a server loads it, into a Shinobi of its own:
// an empty database in a temporary directory, no settings, no devices. What
// it registers and shows is printed, with everything that is wrong, so whoever
// writes it (mostly an agent) sees the same thing the owner would. The plugins
// bundled with Shinobi are not loaded: what is printed is the file's alone.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { env, stdout } from 'node:process';
import { closeDb } from '../lib/db.js';
import { callChecked } from '../lib/validate-args.js';
import { listNotifications } from '../models/notifications.js';
import { initToolRuntime } from '../server/mcp.js';
import { getTool } from '../server/tools/index.js';
import { renderBriefSections } from '../services/brief/brief.js';
import { withTimeout } from '../services/plugins/invoke.js';
import { listPluginPages, renderPluginPage } from '../services/plugins/pages.js';
import { pluginNameOf } from '../services/plugins/discovery.js';
import { listPluginSchedules, runPluginSchedule } from '../services/plugins/schedules.js';
import { declaredSettings, saveSettings } from '../services/plugins/settings.js';
import { findPlugin } from '../services/plugins/state.js';
import { checkTheme, themeProviderOf } from '../services/plugins/themes.js';
import { renderPluginTiles } from '../services/plugins/tiles.js';

const CALL_TIMEOUT_MS = 30_000;
const MAX_SHOWN = 4_000;

/**
 * Something to do with the loaded plugin: enter a setting as the owner would
 * on the Plugins page, run a tool (its values are text: the schema says what
 * they mean), or run a schedule.
 */
export type CheckStep = { set: string; value: string } | { call: string; args: Record<string, string> } | { run: string };

export type ParsedCheck = { ok: true; file: string; steps: CheckStep[] } | { ok: false; error: string };

/** `<file> [--set <setting>=<value>]... [--call <tool> [name=value ...]]... [--run <schedule>]...` */
export function parsePluginCheck(argv: readonly string[]): ParsedCheck {
  const [file, ...rest] = argv;
  if (!file || file.startsWith('-')) return { ok: false, error: 'missing the plugin file' };
  const steps: CheckStep[] = [];
  for (let i = 0; i < rest.length; i++) {
    const option = rest[i]!;
    const value = rest[i + 1];
    if ((option !== '--call' && option !== '--run' && option !== '--set') || value === undefined) return { ok: false, error: `unexpected "${option}"` };
    i++;
    if (option === '--set') {
      const eq = value.indexOf('=');
      if (eq < 1) return { ok: false, error: `--set "${value}" is not setting=value` };
      steps.push({ set: value.slice(0, eq), value: value.slice(eq + 1) });
      continue;
    }
    if (option === '--run') {
      steps.push({ run: value });
      continue;
    }
    const args: Record<string, string> = {};
    for (let next = rest[i + 1]; next !== undefined && !next.startsWith('--'); next = rest[i + 1]) {
      const eq = next.indexOf('=');
      if (eq < 1) return { ok: false, error: `"${next}" is not name=value` };
      args[next.slice(0, eq)] = next.slice(eq + 1);
      i++;
    }
    steps.push({ call: value, args });
  }
  return { ok: true, file, steps };
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function shown(value: unknown): string {
  const text = value === undefined ? '(nothing)' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}\n… (${text.length - MAX_SHOWN} more characters)` : text;
}

const indent = (text: string): string => text.replace(/^/gm, '    ');

/** The arguments of a tool as its schema states them: "text (string, required)". */
function argumentsOf(schema: unknown): string {
  const s = (schema ?? {}) as { properties?: Record<string, { type?: unknown }>; required?: string[] };
  const names = Object.keys(s.properties ?? {});
  if (names.length === 0) return 'none';
  return names.map((n) => `${n} (${[s.properties![n]?.type ?? 'any', ...(s.required?.includes(n) ? ['required'] : [])].join(', ')})`).join(', ');
}

/** Load the plugin, take the steps in order and print what it does. False when something is wrong with it. */
export async function pluginCheck(file: string, steps: readonly CheckStep[] = [], print = (text: string): void => void stdout.write(`${text}\n`)): Promise<boolean> {
  if (!existsSync(file)) {
    print(`No such file: ${file}`);
    return false;
  }
  const name = basename(file);
  if (!/\.m?js$/.test(name)) {
    print(`${name} is not a .mjs or .js file`);
    return false;
  }

  const dir = mkdtempSync(join(tmpdir(), 'shinobi-plugin-check-'));
  // None of the owner's settings: no database, no tokens, no embedding model.
  for (const key of Object.keys(env)) if (key.startsWith('SHINOBI_')) delete env[key];
  env['SHINOBI_DB_PATH'] = join(dir, 'check.db');
  env['SHINOBI_CONFIG_DIR'] = dir;
  env['SHINOBI_PLUGINS_DIR'] = join(dir, 'plugins');
  env['SHINOBI_EMBED_PROVIDER'] = 'none';
  mkdirSync(env['SHINOBI_PLUGINS_DIR']);
  copyFileSync(file, join(env['SHINOBI_PLUGINS_DIR'], name));

  const problems: string[] = [];
  try {
    await initToolRuntime({ bundled: false });
    const plugin = findPlugin(pluginNameOf(name));
    if (!plugin || plugin.error) {
      print(`${name} does not load: ${plugin?.error ?? 'it was not found'}`);
      return false;
    }
    print(`${name} loads.`);

    print(`\nTools (${plugin.tools_registered.length})`);
    for (const tool of plugin.tools_registered) {
      const def = getTool(tool)!;
      print(`  ${tool}: ${def.description || '(no description)'}`);
      print(`    arguments: ${argumentsOf(def.inputSchema)}`);
      if (!def.description) problems.push(`${tool} has no description: an agent cannot tell when to use it`);
      const schema = def.inputSchema as { type?: unknown; additionalProperties?: unknown };
      if (schema?.type !== 'object') problems.push(`${tool}: inputSchema needs type: 'object'`);
      else if (schema.additionalProperties !== false) problems.push(`${tool}: set additionalProperties: false in inputSchema, so a misspelled argument is refused`);
    }

    const settings = declaredSettings(plugin.name);
    if (settings) {
      print(`\nSettings (${settings.length}), entered on the Plugins page`);
      for (const s of settings) {
        const traits = [s.kind, ...(s.secret ? ['secret'] : []), ...(s.required ? ['required'] : []), ...(s.default !== undefined ? [`default ${JSON.stringify(s.default)}`] : [])];
        print(`  ${s.key}: ${s.label} (${traits.join(', ')})`);
      }
    }

    const themes = themeProviderOf(plugin.name);
    if (themes) {
      let offered: unknown[] = [];
      try {
        const answer = await withTimeout(Promise.resolve().then(() => themes()), CALL_TIMEOUT_MS, 'registerThemes provider');
        if (!Array.isArray(answer)) throw new Error('it must return a list of themes');
        offered = answer;
      } catch (err) {
        problems.push(`themes: ${errorText(err)}`);
      }
      print(`\nThemes (${offered.length})`);
      const ids = new Set<string>();
      offered.forEach((raw, i) => {
        try {
          const theme = checkTheme(raw);
          if (ids.has(theme.id)) throw new Error(`theme '${theme.id}' is offered twice`);
          ids.add(theme.id);
          print(`  ${theme.id}: ${theme.name}${theme.description ? ` (${theme.description})` : ''}`);
        } catch (err) {
          print(`  theme ${i + 1}: left out`);
          problems.push(`theme ${i + 1}: ${errorText(err)}`);
        }
      });
    }

    // A page has to work before there is anything to show, which is how the owner sees it first.
    const pages = listPluginPages();
    for (const page of pages) {
      const first = await renderPluginPage(page.id);
      if (first?.error) problems.push(`page /apps/${page.id}, with no data yet: ${first.error}`);
    }

    const schedules = listPluginSchedules();
    if (schedules.length > 0) {
      print(`\nSchedules (${schedules.length})`);
      for (const s of schedules) print(`  ${s.id}: ${s.cron}${s.timezone ? ` (${s.timezone})` : ''}`);
    }

    for (const step of steps) {
      if ('set' in step) {
        try {
          if (!settings) throw new Error('the plugin declares no settings');
          saveSettings(plugin.name, settings, { [step.set]: step.value });
          const shownValue = settings.find((s) => s.key === step.set)?.secret ? '(secret)' : JSON.stringify(step.value);
          print(`\nSet ${step.set} = ${shownValue}`);
        } catch (err) {
          problems.push(`--set ${step.set}: ${errorText(err)}`);
        }
        continue;
      }
      if ('run' in step) {
        try {
          print(`\nRan schedule ${step.run}\n${indent(shown(await runPluginSchedule(plugin.name, step.run)))}`);
        } catch (err) {
          problems.push(`schedule ${step.run}: ${errorText(err)}`);
        }
        continue;
      }
      const { call: tool, args } = step;
      const def = plugin.tools_registered.includes(tool) ? getTool(tool) : undefined;
      if (!def) {
        problems.push(`--call ${tool}: the plugin has no such tool`);
        continue;
      }
      try {
        const result = await withTimeout(Promise.resolve().then(() => callChecked(def, args)), CALL_TIMEOUT_MS, tool);
        print(`\nCalled ${tool} ${JSON.stringify(args)}\n${indent(shown(result))}`);
      } catch (err) {
        problems.push(`${tool} ${JSON.stringify(args)}: ${errorText(err)}`);
      }
    }

    if (pages.length > 0) print(`\nPages (${pages.length})`);
    for (const page of pages) {
      const rendered = (await renderPluginPage(page.id))!;
      print(`  /apps/${page.id} "${page.title}"`);
      if (rendered.error) {
        const problem = `page /apps/${page.id}: ${rendered.error}`;
        if (!problems.some((p) => p.endsWith(rendered.error!))) problems.push(problem);
      } else print(indent(shown(rendered.blocks)));
      if (rendered.dropped > 0) problems.push(`page /apps/${page.id}: ${rendered.dropped} block(s) left out, because the dashboard does not know them or a field is missing`);
    }

    for (const section of await renderBriefSections()) {
      if (section.error !== null) problems.push(`morning brief '${section.id}': ${section.error}`);
      else print(`\nMorning brief, ${section.id}\n${indent(section.lines.join('\n') || '(nothing today)')}`);
    }

    // As the Today screen draws it: cut to size, 3 s.
    for (const rendered of await renderPluginTiles(3_000)) {
      if (rendered.error !== null) problems.push(`Today tile: ${rendered.error}`);
      else print(`\nToday tile\n${indent(rendered.tile ? shown(rendered.tile) : '(no tile now)')}`);
    }

    const sent = listNotifications().reverse();
    if (sent.length > 0) print(`\nNotifications sent (${sent.length})\n${indent(sent.map((n) => `${n.title}: ${n.body}`).join('\n'))}`);
  } finally {
    closeDb();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  if (problems.length === 0) {
    print('\nNo problems found.');
    return true;
  }
  print(`\nProblems (${problems.length})`);
  for (const p of problems) print(`  - ${p}`);
  return false;
}
