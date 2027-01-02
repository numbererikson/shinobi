-- subtasks.scope_warning_at came with the initial schema and nothing ever
-- wrote or read it. SQLite refuses to drop a column a trigger names, so the
-- updated_at trigger is recreated without it, on the same columns otherwise.
DROP TRIGGER trg_subtasks_updated_at;

ALTER TABLE subtasks DROP COLUMN scope_warning_at;

CREATE TRIGGER trg_subtasks_updated_at
AFTER UPDATE OF project_id, title, description, depends_on, sort_order, status, priority, due_date, claude_session_id, last_claimed_at, files_touched
ON subtasks FOR EACH ROW
BEGIN
  UPDATE subtasks SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;
