// Plugin tiles for the Today screen (registry.tile).
//
// A tile is data, never UI: a figure, a unit, a caption, a few lines, a small
// bar chart, a progress. The dashboard draws it in the theme's look. render()
// runs each time Today loads, every tile at once with a timeout, in the places
// of the modules; a switched-off module, a tile that throws or runs late, or
// one that returns nothing shows no tile.

import { isModuleEnabled, modulePositions, placeOf } from '../modules.js';
import type { ShinobiApi } from './api.js';
import { withTimeout } from './invoke.js';

export type TileTone = 'default' | 'ok' | 'warn' | 'danger';

export interface PluginTile {
  /** The big figure, e.g. "1,284" or "3/5" (at most 24 characters). */
  value?: string;
  /** Small text after the figure, e.g. "blocked" (at most 40). */
  unit?: string;
  /** Small text at the top right, e.g. "last 24 h" (at most 40). */
  caption?: string;
  /** At most 4 lines of at most 120 characters. */
  lines?: string[];
  /** At most 48 non-negative numbers, drawn as a bar chart; the last bar is highlighted. */
  bars?: number[];
  /** Drawn as ten segments. */
  progress?: { value: number; max: number };
  /** Colours the figure. */
  tone?: TileTone;
}

export interface PluginTileDef {
  /** What the tile shows right now; null for no tile (e.g. the plugin is not configured). */
  render: (api: ShinobiApi) => PluginTile | null | undefined | Promise<PluginTile | null | undefined>;
}

export interface RenderedTile {
  plugin: string;
  tile: PluginTile | null;
  error: string | null;
}

const MAX_VALUE = 24;
const MAX_LABEL = 40;
const MAX_LINE = 120;
const MAX_LINES = 4;
const MAX_BARS = 48;
const TONES = new Set<TileTone>(['ok', 'warn', 'danger']);

const tiles = new Map<string, { def: PluginTileDef; api: ShinobiApi }>();

export function validateTileDef(plugin: string, def: PluginTileDef): void {
  if (!def || typeof def !== 'object' || typeof def.render !== 'function') {
    throw new Error(`plugin '${plugin}': tile needs a render function`);
  }
}

export function registerPluginTile(plugin: string, def: PluginTileDef, api: ShinobiApi): void {
  validateTileDef(plugin, def);
  if (tiles.has(plugin)) throw new Error(`plugin '${plugin}': tile may be registered once`);
  tiles.set(plugin, { def, api });
}

export function resetPluginTiles(): void {
  tiles.clear();
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const s = String(value).replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** What a render returned → a tile the dashboard can draw: fields cut to size, anything else dropped; null when nothing is left. */
export function cleanTile(value: unknown): PluginTile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const tile: PluginTile = {};
  const figure = text(v.value, MAX_VALUE);
  if (figure) tile.value = figure;
  const unit = text(v.unit, MAX_LABEL);
  if (unit) tile.unit = unit;
  const caption = text(v.caption, MAX_LABEL);
  if (caption) tile.caption = caption;
  if (Array.isArray(v.lines)) {
    const lines = v.lines.map((l) => text(l, MAX_LINE)).filter((l): l is string => l !== undefined).slice(0, MAX_LINES);
    if (lines.length) tile.lines = lines;
  }
  if (Array.isArray(v.bars)) {
    const bars = v.bars.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0).slice(-MAX_BARS);
    if (bars.length) tile.bars = bars;
  }
  const p = v.progress as { value?: unknown; max?: unknown } | undefined;
  if (p && typeof p === 'object' && typeof p.value === 'number' && typeof p.max === 'number' && Number.isFinite(p.value) && Number.isFinite(p.max) && p.max > 0 && p.value >= 0) {
    tile.progress = { value: Math.min(p.value, p.max), max: p.max };
  }
  // A tone alone colours nothing: a tile needs something to draw.
  if (Object.keys(tile).length === 0) return null;
  if (typeof v.tone === 'string' && TONES.has(v.tone as TileTone)) tile.tone = v.tone as TileTone;
  return tile;
}

/** Every switched-on plugin's tile, rendered at once, in the places of the modules. */
export async function renderPluginTiles(timeoutMs: number): Promise<RenderedTile[]> {
  const positions = modulePositions();
  const ordered = [...tiles.entries()]
    .filter(([plugin]) => isModuleEnabled(plugin))
    .sort((a, b) => placeOf(positions, a[0]) - placeOf(positions, b[0]));
  return Promise.all(
    ordered.map(async ([plugin, t]): Promise<RenderedTile> => {
      try {
        const value = await withTimeout(Promise.resolve().then(() => t.def.render(t.api)), timeoutMs, `tile of ${plugin}`);
        return { plugin, tile: cleanTile(value), error: null };
      } catch (err) {
        return { plugin, tile: null, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}
