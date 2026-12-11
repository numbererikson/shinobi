import { getDb } from '../lib/db.js';
import { escapeFtsQuery, ftsAnyQuery, significantTokens } from '../lib/fts.js';
import { stringifyOrNull } from '../lib/json.js';
import { filePathsMatch, normalizeFilePath, normalizeFilesTouched } from '../lib/paths.js';
import { hydrate } from './dead_ends-helpers.js';

/** `confirmed`: a known failure. `suggested`: Shinobi noticed a likely one; waits for confirm or dismiss. */
export type DeadEndStatus = 'confirmed' | 'suggested';
/** Where a dead end came from. */
export type DeadEndSource = 'manual' | 'github_pr' | 'git_revert' | 'closeout' | 'git_history';

export interface DeadEndRow {
  id: number;
  project_id: number;
  attempted_approach: string;
  failure_reason: string;
  files_involved: string | null;
  never_retry: number;
  claude_session_id: string | null;
  created_at: string;
  embedding: Buffer | null;
  embedding_provider: string | null;
  embedding_dims: number | null;
  obsolete_at: string | null;
  obsolete_reason: string | null;
  status: DeadEndStatus;
  source: DeadEndSource;
  evidence: string | null;
  evidence_url: string | null;
  source_ref: string | null;
  /** JSON DeadEndDependency[] */
  dependencies: string | null;
  /** Set when a recorded dependency changed: it may no longer apply. */
  stale_at: string | null;
  stale_reason: string | null;
  /** JSON StaleChange[] */
  stale_changes: string | null;
  /** Pushes to the default branch that changed one of files_involved since it was recorded. */
  files_changed: number;
}

/** What a dead end depends on: `better-sqlite3` at `^11.0.0`. spec null = taken from the next manifest seen. */
export interface DeadEndDependency {
  name: string;
  spec: string | null;
}

/** A recorded dependency that changed: from the recorded version to what the manifests declare now. */
export interface StaleChange {
  name: string;
  from: string;
  to: string[];
}

export interface DeadEnd extends Omit<DeadEndRow, 'files_involved' | 'never_retry' | 'embedding' | 'dependencies' | 'stale_changes'> {
  files_involved: string[] | null;
  never_retry: boolean;
  dependencies: DeadEndDependency[] | null;
  stale_changes: StaleChange[] | null;
}

/** A suggestion nobody confirmed within this many days stops showing and is purged. */
export const SUGGESTION_TTL_DAYS = 30;

/** SQL: confirmed, or a suggestion still within its lifetime. `a` is the table alias with its dot. */
const live = (a = ''): string => `(${a}status = 'confirmed' OR ${a}created_at >= datetime('now', '-${SUGGESTION_TTL_DAYS} days'))`;

export interface LogDeadEndInput {
  project_id: number;
  attempted_approach: string;
  failure_reason: string;
  files_involved?: string[] | null;
  never_retry?: boolean;
  claude_session_id?: string | null;
  /** What it depends on; a change of one of these flags it as possibly no longer applying. */
  dependencies?: DeadEndDependency[] | null;
}

const depsJson = (deps: DeadEndDependency[] | null | undefined): string | null => (deps && deps.length ? JSON.stringify(deps) : null);

export function logDeadEnd(input: LogDeadEndInput): DeadEnd {
  const result = getDb()
    .prepare(
      `INSERT INTO dead_ends
        (project_id, attempted_approach, failure_reason, files_involved, never_retry, claude_session_id, dependencies)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.project_id,
      input.attempted_approach,
      input.failure_reason,
      stringifyOrNull(normalizeFilesTouched(input.files_involved)),
      input.never_retry ? 1 : 0,
      input.claude_session_id ?? null,
      depsJson(input.dependencies),
    );
  const created = getDeadEnd(Number(result.lastInsertRowid));
  if (!created) throw new Error('logDeadEnd: lookup after insert returned null');
  return created;
}

export interface SuggestDeadEndInput extends LogDeadEndInput {
  source: Exclude<DeadEndSource, 'manual'>;
  /** What the failure was seen in: a PR body, a commit message, the agent's note. */
  evidence?: string | null;
  evidence_url?: string | null;
  /** Identifies the event, e.g. `github_pr:owner/repo#72`; the same ref never suggests twice. */
  source_ref?: string | null;
}

const MAX_EVIDENCE = 2000;

/**
 * Record a likely dead end for review. Returns the existing row (created:
 * false) when the same `source_ref` was suggested before, also if it has
 * been confirmed since.
 */
export function suggestDeadEnd(input: SuggestDeadEndInput): { dead: DeadEnd; created: boolean } {
  if (input.source_ref) {
    const existing = getDb().prepare<[string], DeadEndRow>('SELECT * FROM dead_ends WHERE source_ref = ?').get(input.source_ref);
    if (existing) return { dead: hydrate(existing), created: false };
  }
  const evidence = input.evidence ? input.evidence.slice(0, MAX_EVIDENCE) : null;
  const result = getDb()
    .prepare(
      `INSERT INTO dead_ends
        (project_id, attempted_approach, failure_reason, files_involved, never_retry, claude_session_id,
         dependencies, status, source, evidence, evidence_url, source_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'suggested', ?, ?, ?, ?)`,
    )
    .run(
      input.project_id,
      input.attempted_approach,
      input.failure_reason,
      stringifyOrNull(normalizeFilesTouched(input.files_involved)),
      input.never_retry ? 1 : 0,
      input.claude_session_id ?? null,
      depsJson(input.dependencies),
      input.source,
      evidence,
      input.evidence_url ?? null,
      input.source_ref ?? null,
    );
  const created = getDeadEnd(Number(result.lastInsertRowid));
  if (!created) throw new Error('suggestDeadEnd: lookup after insert returned null');
  return { dead: created, created: true };
}

export interface ConfirmDeadEndPatch {
  attempted_approach?: string;
  failure_reason?: string;
  never_retry?: boolean;
  dependencies?: DeadEndDependency[];
}

/** A commit hash in lower case, or null when it is not one (7 to 40 hex characters). */
export function normalizeCommit(value: string): string | null {
  const hash = value.trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(hash) ? hash : null;
}

/**
 * The dead end of a project that came from this commit: from its git history,
 * or from the GitHub webhook when the commit was pushed. The same commit may
 * have been named by a shorter or a longer hash.
 */
export function deadEndFromCommit(projectId: number, commit: string): DeadEnd | null {
  const rows = getDb()
    .prepare<[number, string], DeadEndRow>("SELECT * FROM dead_ends WHERE project_id = ? AND source IN ('git_history', 'git_revert') AND source_ref LIKE ?")
    .all(projectId, `%@${commit.slice(0, 7)}%`);
  const row = rows.find((r) => {
    const known = r.source_ref!.slice(r.source_ref!.lastIndexOf('@') + 1);
    return known.startsWith(commit) || commit.startsWith(known);
  });
  return row ? hydrate(row) : null;
}

/** Accept a suggestion as a dead end, optionally rewording it. Confirming a confirmed one only applies the patch. */
export function confirmDeadEnd(id: number, patch: ConfirmDeadEndPatch = {}): DeadEnd | null {
  const sets = ["status = 'confirmed'"];
  const params: unknown[] = [];
  if (patch.attempted_approach !== undefined) {
    sets.push('attempted_approach = ?');
    params.push(patch.attempted_approach);
  }
  if (patch.failure_reason !== undefined) {
    sets.push('failure_reason = ?');
    params.push(patch.failure_reason);
  }
  if (patch.never_retry !== undefined) {
    sets.push('never_retry = ?');
    params.push(patch.never_retry ? 1 : 0);
  }
  if (patch.dependencies !== undefined) {
    sets.push('dependencies = ?');
    params.push(depsJson(patch.dependencies));
  }
  params.push(id);
  getDb().prepare(`UPDATE dead_ends SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return getDeadEnd(id);
}

/**
 * Drop a suggestion that is not a dead end. Only suggestions can be
 * dismissed: a confirmed dead end that stopped applying is marked obsolete
 * instead, so its history stays.
 */
export function dismissDeadEnd(id: number): DeadEnd | null {
  const dead = getDeadEnd(id);
  if (!dead) return null;
  if (dead.status !== 'suggested') throw new Error(`dead end #${id} is confirmed; mark it obsolete with update_dead_end instead`);
  getDb().prepare('DELETE FROM dead_ends WHERE id = ?').run(id);
  return dead;
}

/** Remove a pending suggestion when its cause went away (the PR was reopened). */
export function withdrawSuggestion(sourceRef: string): boolean {
  return getDb().prepare("DELETE FROM dead_ends WHERE source_ref = ? AND status = 'suggested'").run(sourceRef).changes > 0;
}

/** Delete suggestions nobody confirmed within SUGGESTION_TTL_DAYS. */
export function purgeExpiredSuggestions(): number {
  return getDb().prepare(`DELETE FROM dead_ends WHERE NOT ${live()}`).run().changes;
}

/** Suggestions waiting for review, newest first. */
export function listSuggestedDeadEnds(options: { projectId?: number; limit?: number } = {}): DeadEnd[] {
  const params: unknown[] = [];
  let projectFilter = '';
  if (options.projectId !== undefined) {
    projectFilter = 'AND project_id = ?';
    params.push(options.projectId);
  }
  params.push(options.limit ?? 50);
  return getDb()
    .prepare<unknown[], DeadEndRow>(
      `SELECT * FROM dead_ends WHERE status = 'suggested' AND ${live()} ${projectFilter} ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(...params)
    .map(hydrate);
}

export function countSuggestedDeadEnds(projectId?: number): number {
  const filter = projectId !== undefined ? 'AND project_id = ?' : '';
  const params = projectId !== undefined ? [projectId] : [];
  return getDb()
    .prepare<unknown[], { n: number }>(`SELECT COUNT(*) AS n FROM dead_ends WHERE status = 'suggested' AND ${live()} ${filter}`)
    .get(...params)!.n;
}

export function getDeadEnd(id: number): DeadEnd | null {
  const row = getDb()
    .prepare<[number], DeadEndRow>('SELECT * FROM dead_ends WHERE id = ?')
    .get(id);
  return row ? hydrate(row) : null;
}

export interface ListDeadEndsOptions {
  projectId?: number;
  sessionId?: string;
  limit?: number;
}

/** Dead ends, newest first: confirmed ones and suggestions still waiting for review. */
export function listDeadEnds(options: ListDeadEndsOptions = {}): DeadEnd[] {
  const params: unknown[] = [];
  const filters: string[] = [live()];
  if (options.projectId !== undefined) {
    filters.push('project_id = ?');
    params.push(options.projectId);
  }
  if (options.sessionId) {
    filters.push('claude_session_id = ?');
    params.push(options.sessionId);
  }
  params.push(options.limit ?? 50);
  const rows = getDb()
    .prepare<unknown[], DeadEndRow>(
      `SELECT * FROM dead_ends WHERE ${filters.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(...params);
  return rows.map(hydrate);
}

/** How many dead ends listDeadEnds would return for the project without its limit. */
export function countDeadEnds(projectId: number): number {
  return getDb()
    .prepare<[number], { n: number }>(`SELECT COUNT(*) AS n FROM dead_ends WHERE ${live()} AND project_id = ?`)
    .get(projectId)!.n;
}

export interface CheckDeadEndsInput {
  approach: string;
  files?: string[];
  projectId?: number;
  limit?: number;
  /** Include dead ends marked obsolete (default false). */
  includeObsolete?: boolean;
  /** Leave out suggestions that are not confirmed yet (default false: they are included). */
  confirmedOnly?: boolean;
}

/** SQL conditions shared by the lookups: not obsolete, and confirmed or a live suggestion. */
function lookupFilter(input: Pick<CheckDeadEndsInput, 'includeObsolete' | 'confirmedOnly'>, a = ''): string {
  const parts: string[] = [];
  if (!input.includeObsolete) parts.push(`${a}obsolete_at IS NULL`);
  parts.push(input.confirmedOnly ? `${a}status = 'confirmed'` : live(a));
  return parts.map((p) => `AND ${p}`).join(' ');
}

/** Mark a dead end as no longer applying (with the reason), or make it active again. */
export function setDeadEndObsolete(id: number, obsolete: boolean, reason?: string | null): DeadEnd | null {
  getDb()
    .prepare(
      obsolete
        ? "UPDATE dead_ends SET obsolete_at = COALESCE(obsolete_at, datetime('now')), obsolete_reason = ? WHERE id = ?"
        : 'UPDATE dead_ends SET obsolete_at = NULL, obsolete_reason = ? WHERE id = ?',
    )
    .run(obsolete ? (reason ?? null) : null, id);
  return getDeadEnd(id);
}

/** Fulltext matches on approach + failure reason, best first. */
export function fulltextDeadEnds(input: CheckDeadEndsInput): DeadEnd[] {
  const ftsQ = escapeFtsQuery(input.approach);
  if (!ftsQ) return [];
  const params: unknown[] = [ftsQ];
  let projectFilter = '';
  if (input.projectId !== undefined) {
    projectFilter = 'AND de.project_id = ?';
    params.push(input.projectId);
  }
  params.push(input.limit ?? 10);
  return getDb()
    .prepare<unknown[], DeadEndRow>(
      `SELECT de.* FROM dead_ends de
       JOIN dead_ends_fts f ON de.id = f.rowid
       WHERE dead_ends_fts MATCH ? ${projectFilter} ${lookupFilter(input, 'de.')}
       ORDER BY rank
       LIMIT ?`,
    )
    .all(...params)
    .map(hydrate);
}

/** Dead ends that touched any of `files`, newest first. */
export function fileDeadEnds(input: CheckDeadEndsInput): DeadEnd[] {
  const normalizedQuery = (input.files ?? []).map(normalizeFilePath).filter((f) => f.length > 0);
  if (normalizedQuery.length === 0) return [];
  // Narrow with basenames so rows stored either repo-relative or with a
  // legacy absolute root still surface; filePathsMatch is authoritative
  // (mirrors decisionsForFile, so dead-end file matching works cross-device).
  const basenames = normalizedQuery.map((f) => f.split('/').pop() ?? f);
  const placeholders = basenames.map(() => 'files_involved LIKE ?').join(' OR ');
  const params: unknown[] = basenames.map((b) => `%${b}%`);
  let projectFilter = '';
  if (input.projectId !== undefined) {
    projectFilter = 'AND project_id = ?';
    params.push(input.projectId);
  }
  params.push(Math.max((input.limit ?? 10) * 5, 200));
  const rows = getDb()
    .prepare<unknown[], DeadEndRow>(
      `SELECT * FROM dead_ends
       WHERE files_involved IS NOT NULL
         ${lookupFilter(input)}
         AND (${placeholders})
         ${projectFilter}
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(...params);
  return rows
    .map(hydrate)
    .filter((d) => d.files_involved?.some((stored) => normalizedQuery.some((q) => filePathsMatch(stored, q))));
}

/**
 * Fulltext + file-overlap matches (no embeddings), fulltext first. The
 * synchronous lookup for hooks and plugins; tools use `findDeadEnds`, which
 * adds semantic matches and ranks them.
 */
export function checkDeadEnds(input: CheckDeadEndsInput): DeadEnd[] {
  const matches = new Map<number, DeadEnd>();
  for (const d of [...fulltextDeadEnds(input), ...fileDeadEnds(input)]) if (!matches.has(d.id)) matches.set(d.id, d);
  return [...matches.values()].slice(0, input.limit ?? 10);
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Whether a prompt word appears as a word of the dead end: the same word, or
 * the same 5+ letter stem with a short ending (`serveru` ~ `server`), so
 * Croatian inflections still count but a short word inside a longer one
 * (`rade` in `upgrade`) does not.
 */
function wordMatches(token: string, words: Set<string>): boolean {
  if (words.has(token)) return true;
  if (token.length < 5) return false;
  const stem = token.slice(0, 5);
  for (const w of words) if (w.length >= 5 && w.startsWith(stem) && Math.abs(w.length - token.length) <= 3) return true;
  return false;
}

/** Words a text has to share with a dead end before it counts as related. */
const MIN_SHARED_WORDS = 2;

/**
 * Confirmed, active dead ends that share words with a free text (the user's
 * prompt): what a warning goes by when there is no embedding model to compare
 * meanings. Full-text ranks ANY significant word, then keeps only rows whose
 * approach shares enough distinct words with the text: at least
 * MIN_SHARED_WORDS, and one in four of the significant words of a longer
 * text. The failure reason does not count: it is long, and chat shares a few
 * words with any long text.
 */
export function deadEndsForText(text: string, limit = 3): DeadEnd[] {
  const tokens = significantTokens(text);
  if (tokens.length < MIN_SHARED_WORDS) return [];
  const rows = getDb()
    .prepare<[string], DeadEndRow>(
      `SELECT de.* FROM dead_ends de
       JOIN dead_ends_fts f ON de.id = f.rowid
       WHERE dead_ends_fts MATCH ? ${lookupFilter({ confirmedOnly: true }, 'de.')}
       ORDER BY rank
       LIMIT 50`,
    )
    .all(ftsAnyQuery(tokens));
  const folded = tokens.map(fold);
  const needed = Math.max(MIN_SHARED_WORDS, Math.ceil(folded.length / 4));
  return rows
    .filter((row) => {
      const words = new Set(fold(row.attempted_approach).split(/[^\p{L}\p{N}_]+/u).filter(Boolean));
      return folded.filter((t) => wordMatches(t, words)).length >= needed;
    })
    .slice(0, limit)
    .map(hydrate);
}

/** Days of warnings that deadEndWarnings counts. */
export const WARNINGS_DAYS = 30;

export interface DeadEndWarnings {
  /** Warnings the Claude Code hook gave an agent. */
  given: number;
  /** Warnings the agent then called useful, or not (update_dead_end, helped). */
  helped: number;
  unhelpful: number;
}

/** What the hook's warnings about a project's dead ends came to in the last WARNINGS_DAYS. */
export function deadEndWarnings(projectId: number): DeadEndWarnings {
  const rows = getDb()
    .prepare<[number, string], { action_type: string; n: number }>(
      `SELECT action_type, COUNT(*) AS n FROM activity
       WHERE project_id = ? AND created_at >= datetime('now', ?)
         AND action_type IN ('dead_end_hook', 'dead_end_helped', 'dead_end_unhelpful')
       GROUP BY action_type`,
    )
    .all(projectId, `-${WARNINGS_DAYS} days`);
  const count = (type: string): number => rows.find((r) => r.action_type === type)?.n ?? 0;
  return { given: count('dead_end_hook'), helped: count('dead_end_helped'), unhelpful: count('dead_end_unhelpful') };
}

// ---- staleness: a recorded dependency changed -------------------------------------

/** Active dead ends of a project that record dependencies or files, for checking a push against. */
export function deadEndsToWatch(projectId: number): DeadEnd[] {
  return getDb()
    .prepare<[number], DeadEndRow>(
      `SELECT * FROM dead_ends
       WHERE project_id = ? AND obsolete_at IS NULL AND ${live()}
         AND (dependencies IS NOT NULL OR files_involved IS NOT NULL)`,
    )
    .all(projectId)
    .map(hydrate);
}

export function setDeadEndDependencies(id: number, deps: DeadEndDependency[]): void {
  getDb().prepare('UPDATE dead_ends SET dependencies = ? WHERE id = ?').run(depsJson(deps), id);
}

/** Flag a dead end as possibly no longer applying. A second flag replaces the reason and changes. */
export function markDeadEndStale(id: number, reason: string, changes: StaleChange[]): DeadEnd | null {
  getDb()
    .prepare("UPDATE dead_ends SET stale_at = COALESCE(stale_at, datetime('now')), stale_reason = ?, stale_changes = ? WHERE id = ?")
    .run(reason, changes.length ? JSON.stringify(changes) : null, id);
  return getDeadEnd(id);
}

/**
 * It still applies: clear the flag and move the recorded versions to what
 * the manifests declare now (a dependency declared in several places with
 * different versions is re-read from the next manifest).
 */
export function clearDeadEndStale(id: number): DeadEnd | null {
  const dead = getDeadEnd(id);
  if (!dead) return null;
  const moved = (dead.dependencies ?? []).map((d) => {
    const change = dead.stale_changes?.find((c) => c.name === d.name);
    if (!change) return d;
    return { name: d.name, spec: change.to.length === 1 ? change.to[0]! : null };
  });
  getDb()
    .prepare('UPDATE dead_ends SET stale_at = NULL, stale_reason = NULL, stale_changes = NULL, dependencies = ? WHERE id = ?')
    .run(depsJson(moved), id);
  return getDeadEnd(id);
}

export function bumpFilesChanged(ids: number[]): void {
  const stmt = getDb().prepare('UPDATE dead_ends SET files_changed = files_changed + 1 WHERE id = ?');
  for (const id of ids) stmt.run(id);
}

/** Dead ends flagged as possibly no longer applying, newest flag first. */
export function listStaleDeadEnds(options: { projectId?: number; limit?: number } = {}): DeadEnd[] {
  const params: unknown[] = [];
  let projectFilter = '';
  if (options.projectId !== undefined) {
    projectFilter = 'AND project_id = ?';
    params.push(options.projectId);
  }
  params.push(options.limit ?? 50);
  return getDb()
    .prepare<unknown[], DeadEndRow>(
      `SELECT * FROM dead_ends WHERE stale_at IS NOT NULL AND obsolete_at IS NULL AND ${live()} ${projectFilter} ORDER BY stale_at DESC, id DESC LIMIT ?`,
    )
    .all(...params)
    .map(hydrate);
}

export function countStaleDeadEnds(projectId?: number): number {
  const filter = projectId !== undefined ? 'AND project_id = ?' : '';
  const params = projectId !== undefined ? [projectId] : [];
  return getDb()
    .prepare<unknown[], { n: number }>(`SELECT COUNT(*) AS n FROM dead_ends WHERE stale_at IS NOT NULL AND obsolete_at IS NULL AND ${live()} ${filter}`)
    .get(...params)!.n;
}
