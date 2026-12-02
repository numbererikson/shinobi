-- A dead end holds for some state of the world ("no prebuilt binary in
-- better-sqlite3 11"). It records what it depends on, and a push that changes
-- one of those versions (package.json / composer.json) flags it as possibly
-- no longer applying, until someone says it still applies or marks it
-- obsolete.
-- JSON [{"name":"better-sqlite3","spec":"^11.0.0"}]; spec null = take it from the next manifest seen.
ALTER TABLE dead_ends ADD COLUMN dependencies TEXT;
ALTER TABLE dead_ends ADD COLUMN stale_at TEXT;
ALTER TABLE dead_ends ADD COLUMN stale_reason TEXT;
-- JSON [{"name","from","to":[...]}]: what changed, so "still applies" can move the recorded versions forward.
ALTER TABLE dead_ends ADD COLUMN stale_changes TEXT;
-- How many pushes to the default branch changed one of files_involved since it was recorded (information only).
ALTER TABLE dead_ends ADD COLUMN files_changed INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_dead_ends_stale ON dead_ends(stale_at);
