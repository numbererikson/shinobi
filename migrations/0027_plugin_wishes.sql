-- What the owner wished for on the Plugins page. A wish waits until an agent
-- proposes a plugin for it (propose_plugin with wish_id) or the owner removes it.
CREATE TABLE plugin_wishes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  wish       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
