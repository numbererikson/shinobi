// The Today screen: one tile per plugin with what it has to say today.
//
// The tiles are the plugins' morning brief sections (registry.brief), drawn
// as they are right now instead of once a day: in the places of their
// modules, without switched-off modules, without a section that fails, takes
// longer than 3 s or has nothing to say. A tile links to its plugin's first page.

import { moduleName } from '../modules.js';
import { firstPageOf } from '../plugins/pages.js';
import { renderBriefSections } from './brief.js';

const TILE_TIMEOUT_MS = 3_000;

export interface TodayTile {
  plugin: string;
  /** The module's name, as the dock and Settings → Modules show it. */
  module: string;
  /** The plugin's first page (`/apps/<page>`), or null when it has none. */
  page: string | null;
  /** That page's icon, or null when the plugin has no page. */
  icon: string | null;
  /** The lines of the plugin's brief sections, in the order it registered them. */
  lines: string[];
}

export async function todayTiles(): Promise<TodayTile[]> {
  const tiles = new Map<string, TodayTile>();
  for (const section of await renderBriefSections({ timeoutMs: TILE_TIMEOUT_MS })) {
    if (section.error !== null || section.lines.length === 0) continue;
    const tile = tiles.get(section.plugin);
    if (tile) {
      tile.lines.push(...section.lines);
      continue;
    }
    const page = firstPageOf(section.plugin);
    tiles.set(section.plugin, {
      plugin: section.plugin,
      module: moduleName(section.plugin),
      page: page?.id ?? null,
      icon: page?.icon ?? null,
      lines: [...section.lines],
    });
  }
  return [...tiles.values()];
}
