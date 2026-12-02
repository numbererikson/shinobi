import { stderr } from 'node:process';
import { getDb } from '../../lib/db.js';
import { resolveEmbeddingProvider } from './factory.js';
import { pack, unpack, cosineSim } from './vector-math.js';
import type { EmbeddingProvider } from './types.js';

export const EMBEDDABLE_TABLES = ['decisions', 'dead_ends', 'notes', 'subtasks'] as const;
export type EmbeddableTable = (typeof EMBEDDABLE_TABLES)[number];

type Text = string | null | undefined;
const joinText = (parts: Text[]): string => parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join('\n');

/**
 * The text each kind of row is embedded from. Every write path and the
 * backfill use these, so a re-embedded row gets exactly the vector a fresh
 * write would.
 */
export const embedText = {
  decisions: (r: { summary: string; rationale: string; alternatives_considered?: Text }): string => joinText([r.summary, r.rationale, r.alternatives_considered]),
  // The approach alone: check_dead_ends compares a planned approach with tried ones, and a long
  // failure reason dilutes the vector until it resembles everything (measured on the real brain:
  // related 0.51-0.71, unrelated up to 0.45, against 0.37-0.68 / 0.47 with the reason). The reason
  // stays searchable by words.
  dead_ends: (r: { attempted_approach: string }): string => r.attempted_approach,
  notes: (r: { body: string }): string => r.body,
  subtasks: (r: { title: string; description?: Text }): string => joinText([r.title, r.description]),
};

/**
 * Version of each table's recipe in `embedText`. Bump it when the recipe changes: vectors made
 * the old way no longer carry the current key, so the backfill redoes them on the next start.
 */
const RECIPE_VERSION: Record<EmbeddableTable, number> = { decisions: 1, dead_ends: 2, notes: 1, subtasks: 1 };

/** What a stored vector is tagged with: the model, plus the table's recipe version once past 1. */
export function embeddingKey(provider: EmbeddingProvider, table: EmbeddableTable): string {
  const v = RECIPE_VERSION[table];
  return v > 1 ? `${provider.id}#v${v}` : provider.id;
}

export async function updateRowEmbedding(
  table: EmbeddableTable,
  id: number,
  text: string,
  provider?: EmbeddingProvider | null,
): Promise<{ provider: string; dimensions: number } | null> {
  const p = provider === undefined ? await resolveEmbeddingProvider() : provider;
  if (!p) return null;
  if (text.trim() === '') return null;

  let vec: Float32Array;
  try {
    vec = await p.embed(text);
  } catch (err) {
    stderr.write(
      `shinobi embed: ${p.id} failed for ${table}#${id}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return null;
  }

  getDb()
    .prepare(
      `UPDATE ${table}
       SET embedding = ?, embedding_provider = ?, embedding_dims = ?
       WHERE id = ?`,
    )
    .run(pack(vec), embeddingKey(p, table), vec.length, id);

  return { provider: embeddingKey(p, table), dimensions: vec.length };
}

export interface SemanticHit<T> {
  row: T;
  score: number;
}

interface EmbeddedRow {
  id: number;
  embedding: Buffer | null;
  embedding_provider: string | null;
  embedding_dims: number | null;
}

export async function semanticSearch<T extends EmbeddedRow>(
  table: EmbeddableTable,
  query: string,
  options: { projectId?: number; limit?: number; provider?: EmbeddingProvider } = {},
): Promise<SemanticHit<T>[]> {
  const provider = options.provider ?? (await resolveEmbeddingProvider());
  if (!provider) return [];

  let queryVec: Float32Array;
  try {
    queryVec = await provider.embed(query);
  } catch (err) {
    stderr.write(
      `shinobi embed: semantic search failed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return [];
  }

  // Only vectors from the same model and recipe are comparable.
  const params: unknown[] = [embeddingKey(provider, table)];
  let projectFilter = '';
  if (options.projectId !== undefined) {
    projectFilter = 'AND project_id = ?';
    params.push(options.projectId);
  }

  const rows = getDb()
    .prepare<unknown[], T>(
      `SELECT * FROM ${table}
       WHERE embedding IS NOT NULL
         AND embedding_provider = ?
         ${projectFilter}`,
    )
    .all(...params);

  const scored: SemanticHit<T>[] = rows.map((row) => {
    const buf = row.embedding;
    if (!buf) return { row, score: -Infinity };
    const vec = unpack(buf);
    if (vec.length !== queryVec.length) return { row, score: -Infinity };
    return { row, score: cosineSim(queryVec, vec) };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, options.limit ?? 10);
}

// ---- coverage + backfill --------------------------------------------------------

/** Rows not yet embedded with this model and recipe: never embedded, or by another provider, model or recipe. */
const STALE = '(embedding IS NULL OR embedding_provider IS NOT ?)';

export interface EmbeddingCoverage {
  table: EmbeddableTable;
  total: number;
  current: number;
  missing: number;
}

export function embeddingCoverage(provider: EmbeddingProvider): EmbeddingCoverage[] {
  return EMBEDDABLE_TABLES.map((table) => {
    const row = getDb()
      .prepare<[string], { total: number; missing: number }>(
        `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN ${STALE} THEN 1 ELSE 0 END), 0) AS missing FROM ${table}`,
      )
      .get(embeddingKey(provider, table))!;
    return { table, total: row.total, current: row.total - row.missing, missing: row.missing };
  });
}

export interface BackfillResult {
  provider: string;
  embedded: number;
  failed: number;
  skipped: number;
  tables: Record<EmbeddableTable, { embedded: number; failed: number }>;
  /** Set when the run gave up: the provider failed on every row it tried (model missing, server down). */
  stopped?: string;
}

const BATCH = 50;
/** Consecutive failures after which the provider counts as unavailable for this run. */
const GIVE_UP_AFTER = 5;

/**
 * Embed every row the current model has not embedded yet: rows written while
 * semantic search was off, and rows embedded by a previous provider or model.
 * Newest first, in small batches. A failing row is counted and left for the
 * next run; after several failures in a row the run stops, since the provider
 * itself is down and every further row would fail the same way. Safe while the
 * server is writing: new rows are embedded on write.
 */
export async function backfillEmbeddings(
  options: {
    provider?: EmbeddingProvider | null;
    tables?: readonly EmbeddableTable[];
    onProgress?: (table: EmbeddableTable, done: number, total: number) => void;
  } = {},
): Promise<BackfillResult | null> {
  const provider = options.provider === undefined ? await resolveEmbeddingProvider() : options.provider;
  if (!provider) return null;
  const result: BackfillResult = {
    provider: provider.id,
    embedded: 0,
    failed: 0,
    skipped: 0,
    tables: { decisions: { embedded: 0, failed: 0 }, dead_ends: { embedded: 0, failed: 0 }, notes: { embedded: 0, failed: 0 }, subtasks: { embedded: 0, failed: 0 } },
  };
  let streak = 0;
  for (const table of options.tables ?? EMBEDDABLE_TABLES) {
    const total = getDb().prepare<[string], { n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${STALE}`).get(embeddingKey(provider, table))!.n;
    const toText = embedText[table] as (row: unknown) => string;
    let below = Number.MAX_SAFE_INTEGER;
    let done = 0;
    for (;;) {
      // Walk down the ids, so a row that failed is not picked up again in this run.
      const rows = getDb()
        .prepare<[string, number, number], Record<string, unknown> & { id: number }>(
          `SELECT * FROM ${table} WHERE ${STALE} AND id < ? ORDER BY id DESC LIMIT ?`,
        )
        .all(embeddingKey(provider, table), below, BATCH);
      if (rows.length === 0) break;
      for (const row of rows) {
        below = row.id;
        const text = toText(row);
        if (text.trim() === '') {
          result.skipped++;
        } else if (await updateRowEmbedding(table, row.id, text, provider)) {
          result.tables[table].embedded++;
          result.embedded++;
          streak = 0;
        } else {
          result.tables[table].failed++;
          result.failed++;
          if (++streak >= GIVE_UP_AFTER) {
            result.stopped = `${provider.id} failed ${streak} rows in a row; the rest waits for the next run`;
            return result;
          }
        }
        done++;
      }
      options.onProgress?.(table, done, total);
    }
  }
  return result;
}
