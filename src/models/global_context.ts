import { getDb } from '../lib/db.js';

/** Working rules that hold in every project; see migrations/0022_global_conventions.sql. */
export interface GlobalConventions {
  conventions: string | null;
  updated_at: string | null;
}

export function getGlobalConventions(): GlobalConventions {
  const row = getDb()
    .prepare<[], { conventions: string | null; updated_at: string }>('SELECT conventions, updated_at FROM global_context WHERE id = 1')
    .get();
  return { conventions: row?.conventions ?? null, updated_at: row?.updated_at ?? null };
}

/** Replaces the rules; empty or whitespace-only text clears them. */
export function setGlobalConventions(conventions: string | null): GlobalConventions {
  const text = conventions?.trim() ? conventions : null;
  getDb()
    .prepare(
      `INSERT INTO global_context (id, conventions, updated_at) VALUES (1, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET conventions = excluded.conventions, updated_at = CURRENT_TIMESTAMP`,
    )
    .run(text);
  return getGlobalConventions();
}
