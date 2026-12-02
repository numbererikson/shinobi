-- Working rules that hold in every project (how to commit, when to ask, what
-- never to do), as opposed to context.conventions, which belong to one
-- project. agent_bootstrap returns them with every project's context, and the
-- Claude Code SessionStart hook adds them to every session. One row.
CREATE TABLE global_context (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  conventions  TEXT,
  updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
