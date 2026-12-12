import { getDb } from '../lib/db.js';

/** Plugins the owner wished for on the Plugins page, until an agent proposes one. */
export interface PluginWish {
  id: number;
  wish: string;
  created_at: string;
}

export const MAX_WISH = 1000;

export function addPluginWish(text: string): PluginWish {
  const wish = text.trim();
  if (!wish || wish.length > MAX_WISH) throw new Error(`a wish must be 1 to ${MAX_WISH} characters`);
  const { lastInsertRowid } = getDb().prepare('INSERT INTO plugin_wishes (wish) VALUES (?)').run(wish);
  return getDb().prepare<[number], PluginWish>('SELECT * FROM plugin_wishes WHERE id = ?').get(Number(lastInsertRowid))!;
}

export function listPluginWishes(): PluginWish[] {
  return getDb().prepare<[], PluginWish>('SELECT * FROM plugin_wishes ORDER BY id').all();
}

/** False when there is no such wish (any more). */
export function removePluginWish(id: number): boolean {
  return getDb().prepare('DELETE FROM plugin_wishes WHERE id = ?').run(id).changes > 0;
}
