-- Shinobi no longer calls a language model of its own: the agent in the
-- session is the one that reads, decides and summarises. What only that
-- model wrote goes: the model and the text hash of an extracted decision
-- draft, and which model compressed a project's summary (the summary is now
-- always the one the agent wrote at session_closeout). SQLite refuses to drop
-- an indexed column, so the index on the hash goes first.
DROP INDEX idx_decision_drafts_source_hash;

ALTER TABLE decision_drafts DROP COLUMN source_text_hash;

ALTER TABLE decision_drafts DROP COLUMN extractor_model;

ALTER TABLE projects DROP COLUMN recent_summary_provider;
