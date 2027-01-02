-- The dashboard theme the owner chose (the Themes plugin, PUT /api/themes/selected).
-- One row. theme_id names a theme a plugin offers (registry.registerThemes);
-- while no loaded plugin offers it, the dashboard shows the theme 'shinobi'.
-- In the database, not in a file, so the dashboard process and every MCP
-- process read and change the same choice.
CREATE TABLE dashboard_theme (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  theme_id    TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
