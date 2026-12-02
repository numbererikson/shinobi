-- Dead ends Shinobi suggests on its own (a PR closed without merging, a
-- revert, an approach abandoned in a session) wait for a confirm or dismiss.
-- Until then they show in check_dead_ends with a lower weight, and they
-- expire after 30 days unless confirmed.
ALTER TABLE dead_ends ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'suggested'));
-- manual | github_pr | git_revert | closeout
ALTER TABLE dead_ends ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE dead_ends ADD COLUMN evidence TEXT;
ALTER TABLE dead_ends ADD COLUMN evidence_url TEXT;
-- Identifies what a suggestion came from (e.g. github_pr:owner/repo#72), so
-- a redelivered webhook never suggests the same failure twice.
ALTER TABLE dead_ends ADD COLUMN source_ref TEXT;
CREATE UNIQUE INDEX idx_dead_ends_source_ref ON dead_ends(source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX idx_dead_ends_status ON dead_ends(status);

-- Which project a GitHub repository belongs to, for events without a
-- [SHI-N] tag. Set with update_project(repos: [...]); learned automatically
-- the first time a tagged PR links a repo to a project.
CREATE TABLE project_repos (
  repo        TEXT    PRIMARY KEY,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source      TEXT    NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'learned')),
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_project_repos_project ON project_repos(project_id);
