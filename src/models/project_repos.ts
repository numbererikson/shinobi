// Which project a GitHub repository belongs to. GitHub events carry only the
// repository name; this turns it into a project so a PR closed without merging
// or a revert can become a dead-end suggestion on the right project.

import { getDb } from '../lib/db.js';

/** `owner/name`, lower-case; accepts a full URL or a `.git` suffix. */
export function normalizeRepo(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
}

const REPO_RE = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

export function isValidRepo(repo: string): boolean {
  return REPO_RE.test(repo);
}

export function projectForRepo(repo: string): number | null {
  const row = getDb().prepare<[string], { project_id: number }>('SELECT project_id FROM project_repos WHERE repo = ?').get(normalizeRepo(repo));
  return row?.project_id ?? null;
}

export function reposForProject(projectId: number): string[] {
  return getDb()
    .prepare<[number], { repo: string }>('SELECT repo FROM project_repos WHERE project_id = ? ORDER BY repo')
    .all(projectId)
    .map((r) => r.repo);
}

/**
 * Set the repositories of a project (replaces its list). A repository belongs
 * to one project: listing it here moves it from any other.
 */
export function setProjectRepos(projectId: number, repos: string[]): string[] {
  const normalized = [...new Set(repos.map(normalizeRepo))];
  const bad = normalized.filter((r) => !isValidRepo(r));
  if (bad.length) throw new Error(`not a GitHub repository (owner/name): ${bad.join(', ')}`);
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM project_repos WHERE project_id = ?').run(projectId);
    const insert = db.prepare(
      `INSERT INTO project_repos (repo, project_id, source) VALUES (?, ?, 'manual')
       ON CONFLICT(repo) DO UPDATE SET project_id = excluded.project_id, source = 'manual'`,
    );
    for (const repo of normalized) insert.run(repo, projectId);
  })();
  return reposForProject(projectId);
}

/** Remember a repository for a project when nothing maps it yet (a tagged PR linked them). */
export function learnProjectRepo(repo: string, projectId: number): void {
  const normalized = normalizeRepo(repo);
  if (!isValidRepo(normalized)) return;
  getDb().prepare("INSERT OR IGNORE INTO project_repos (repo, project_id, source) VALUES (?, ?, 'learned')").run(normalized, projectId);
}
