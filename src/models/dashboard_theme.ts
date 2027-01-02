import { getDb } from '../lib/db.js';

/** The dashboard theme the owner chose; see migrations/0033_dashboard_theme.sql. */
export function getSelectedThemeId(): string | null {
  const row = getDb().prepare<[], { theme_id: string }>('SELECT theme_id FROM dashboard_theme WHERE id = 1').get();
  return row?.theme_id ?? null;
}

/** Store the choice. Callers check first that a plugin offers the theme (services/plugins/themes.ts). */
export function setSelectedThemeId(themeId: string): void {
  getDb()
    .prepare(
      `INSERT INTO dashboard_theme (id, theme_id, updated_at) VALUES (1, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET theme_id = excluded.theme_id, updated_at = CURRENT_TIMESTAMP`,
    )
    .run(themeId);
}
