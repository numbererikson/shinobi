-- Agent tokens: a credential for one device or agent, accepted on the MCP
-- endpoints and the Claude Code hook only. It cannot reach the dashboard API
-- (settings, plugin installs, restart), so a token that leaks from an agent's
-- environment cannot be used to administer the server, and each one can be
-- revoked without touching the others. Only the SHA-256 hash is stored.
CREATE TABLE agent_tokens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at  TEXT
);

-- Refresh tokens that were exchanged for a new pair. A spent token presented
-- a second time means it was copied: every token of that client is revoked.
CREATE TABLE oauth_spent_refresh (
  token_hash  TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  spent_at    INTEGER NOT NULL            -- unix ms
);
