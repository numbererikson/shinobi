-- The settings of a plugin (an address, an account, a password, an API key).
-- The plugin declares them, the owner enters them on the dashboard's Plugins
-- page, and the plugin reads them when a tool runs. They belong to the plugin,
-- not to Shinobi's own configuration, and go when the plugin is removed.
-- value is the JSON of the value; a secret's JSON is sealed (sealed = 1) with
-- the key in <config dir>/secret.key, so neither this file nor a sync
-- snapshot of it holds the secret readable.
CREATE TABLE plugin_settings (
  plugin      TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  sealed      INTEGER NOT NULL DEFAULT 0 CHECK (sealed IN (0, 1)),
  updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (plugin, key)
);
