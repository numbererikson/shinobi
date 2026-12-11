-- Plugins an agent wrote and proposed (propose_plugin). Nothing here has run:
-- the owner reads the code on the Plugins page and installs or dismisses it,
-- which removes the row. A later proposal under the same file name takes the
-- place of the one that waits.
CREATE TABLE plugin_proposals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  file        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL,
  code        TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
