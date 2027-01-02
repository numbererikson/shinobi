// The Today screen: one tile per plugin that registered one (registry.tile),
// drawn as it is right now, in the places of the modules, without switched-off
// modules and without a tile that fails, takes longer than 3 s or has nothing
// to show. A tile links to its plugin's first page.

import { stderr } from 'node:process';
import { moduleName } from '../modules.js';
import { firstPageOf } from '../plugins/pages.js';
import { renderPluginTiles, type PluginTile } from '../plugins/tiles.js';

const TILE_TIMEOUT_MS = 3_000;

export interface TodayTile {
  plugin: string;
  /** The module's name, as the dock and Settings → Modules show it. */
  module: string;
  /** The plugin's first page (`/apps/<page>`), or null when it has none. */
  page: string | null;
  /** That page's icon, or null when the plugin has no page. */
  icon: string | null;
  tile: PluginTile;
}

// A failing tile is reported once per process, not on every visit to Today.
const reported = new Set<string>();

export async function todayTiles(): Promise<TodayTile[]> {
  const out: TodayTile[] = [];
  for (const rendered of await renderPluginTiles(TILE_TIMEOUT_MS)) {
    if (rendered.error !== null) {
      if (!reported.has(rendered.plugin)) {
        reported.add(rendered.plugin);
        stderr.write(`today: the tile of ${rendered.plugin} failed: ${rendered.error}\n`);
      }
      continue;
    }
    if (!rendered.tile) continue;
    const page = firstPageOf(rendered.plugin);
    out.push({
      plugin: rendered.plugin,
      module: moduleName(rendered.plugin),
      page: page?.id ?? null,
      icon: page?.icon ?? null,
      tile: rendered.tile,
    });
  }
  return out;
}
