// Finding past failures before repeating them: the core of Shinobi.
//
// Every candidate gets a set of signals, each 0..1, and its score is their
// weighted sum. Adding a signal later (say, "the dependency this failed on
// has since changed") means one more entry in SIGNALS and WEIGHTS; nothing
// else is rewritten.

import { hydrate } from '../../models/dead_ends-helpers.js';
import { deadEndsForText, fileDeadEnds, fulltextDeadEnds, SUGGESTION_TTL_DAYS, type CheckDeadEndsInput, type DeadEnd, type DeadEndRow } from '../../models/dead_ends.js';
import { resolveEmbeddingProvider } from '../embedding/factory.js';
import { semanticSearch } from '../embedding/store.js';
import { scoresOf, type EmbeddingProvider } from '../embedding/types.js';

export interface DeadEndSignals {
  /** How far above the model's match cut-off the meaning is (0 = at the cut-off, 1 = identical). */
  semantic?: number;
  /** Fulltext rank: 1 for the best word match, down to 0.5 for the last. */
  fulltext?: number;
  /** 1 when it touched one of the files being worked on. */
  files?: number;
  /** Newer failures weigh a little more: 1 today, ~0.37 after a year. */
  recency: number;
}

export const WEIGHTS: Record<keyof DeadEndSignals, number> = {
  semantic: 0.6,
  fulltext: 0.25,
  files: 0.3,
  recency: 0.05,
};

/**
 * Matches below this share of the best score are dropped. Measured on the
 * real brain: a Croatian query scored its English dead end 0.36, while six
 * long entries on the same general topic scored 0.03–0.13.
 */
export const RELATIVE_CUT = 0.35;

export interface RankedDeadEnd extends DeadEnd {
  score: number;
  signals: DeadEndSignals;
}

export interface FindDeadEndsInput extends CheckDeadEndsInput {
  /** Minimum cosine for a semantic match; defaults to the model's own cut-off. */
  scoreThreshold?: number;
  /** The embedding provider; defaults to the configured one (null = words and files only). */
  provider?: EmbeddingProvider | null;
}

export interface FindDeadEndsResult {
  matches: RankedDeadEnd[];
  /** 'hybrid' when meaning was searched too, 'fulltext' when no embedding provider is set. */
  mode: 'hybrid' | 'fulltext';
  /** The embedding model used (`<provider>:<model>`), or null. */
  provider: string | null;
}

/**
 * A suggestion nobody has confirmed yet counts half: it still warns before
 * the same approach is tried again, but a confirmed dead end ranks above it.
 */
export const SUGGESTED_WEIGHT = 0.5;

/**
 * A dead end whose recorded dependency changed (or whose file was deleted)
 * may no longer apply: it still warns, marked, a little below the others.
 */
export const STALE_WEIGHT = 0.7;

const DAY_MS = 86_400_000;
const round = (n: number): number => Math.round(n * 1000) / 1000;

const parseDbTime = (s: string): number => Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
const suggestionLive = (createdAt: string, now: number): boolean => now - parseDbTime(createdAt) < SUGGESTION_TTL_DAYS * DAY_MS;

function recencyOf(createdAt: string, now: number): number {
  const t = parseDbTime(createdAt);
  if (!Number.isFinite(t)) return 0;
  return Math.exp(-Math.max(0, now - t) / (365 * DAY_MS));
}

/**
 * Confirmed dead ends to bring up unasked, when the user typed `text`. A
 * prompt is mostly chat, and any of it shares some words with some dead end:
 * so a warning goes by meaning, with the model's stricter `warn` cut-off.
 * Without an embedding model it goes by words (deadEndsForText).
 */
export async function deadEndsToWarnOf(text: string, options: { limit?: number; provider?: EmbeddingProvider | null } = {}): Promise<DeadEnd[]> {
  const limit = options.limit ?? 3;
  const provider = options.provider === undefined ? await resolveEmbeddingProvider() : options.provider;
  if (!provider) return deadEndsForText(text, limit);
  const { warn } = scoresOf(provider);
  // Wider than the limit: obsolete and unconfirmed rows are dropped after the search.
  const hits = await semanticSearch<DeadEndRow>('dead_ends', text, { provider, limit: 50 });
  return hits
    .filter((hit) => hit.score >= warn && hit.row.obsolete_at === null && hit.row.status === 'confirmed')
    .slice(0, limit)
    .map((hit) => hydrate(hit.row));
}

/**
 * Past failures relevant to an approach (and the files it touches), best
 * first. Meaning, words and files each nominate candidates; a candidate found
 * by several signals ranks higher. Without an embedding provider this is the
 * fulltext + file lookup, ranked the same way.
 */
export async function findDeadEnds(input: FindDeadEndsInput, now: number = Date.now()): Promise<FindDeadEndsResult> {
  const limit = input.limit ?? 10;
  // Each signal looks wider than the final list, so overlaps can lift a row.
  const { provider: _provider, scoreThreshold: _threshold, ...lookup } = input;
  const wide: CheckDeadEndsInput = { ...lookup, limit: Math.max(limit * 3, 20) };
  const found = new Map<number, { dead: DeadEnd; signals: DeadEndSignals }>();
  const entry = (dead: DeadEnd): { dead: DeadEnd; signals: DeadEndSignals } => {
    let e = found.get(dead.id);
    if (!e) {
      e = { dead, signals: { recency: recencyOf(dead.created_at, now) } };
      found.set(dead.id, e);
    }
    return e;
  };

  const configured = input.provider === undefined ? await resolveEmbeddingProvider() : input.provider;
  const provider = input.approach.trim() ? configured : null;
  if (provider) {
    const threshold = input.scoreThreshold ?? scoresOf(provider).match;
    const opts: { limit: number; provider: typeof provider; projectId?: number } = { limit: wide.limit!, provider };
    if (input.projectId !== undefined) opts.projectId = input.projectId;
    for (const hit of await semanticSearch<DeadEndRow>('dead_ends', input.approach, opts)) {
      if (hit.score < threshold) continue;
      if (!input.includeObsolete && hit.row.obsolete_at !== null) continue;
      if (hit.row.status === 'suggested' && (input.confirmedOnly || !suggestionLive(hit.row.created_at, now))) continue;
      entry(hydrate(hit.row)).signals.semantic = threshold < 1 ? Math.min(1, (hit.score - threshold) / (1 - threshold)) : 1;
    }
  }

  const words = fulltextDeadEnds(wide);
  words.forEach((dead, i) => {
    entry(dead).signals.fulltext = 1 - (0.5 * i) / Math.max(1, words.length);
  });
  for (const dead of fileDeadEnds(wide)) entry(dead).signals.files = 1;

  const matches = [...found.values()]
    .map(({ dead, signals }) => {
      const sum = (Object.keys(signals) as (keyof DeadEndSignals)[]).reduce((s, k) => s + WEIGHTS[k] * (signals[k] ?? 0), 0);
      const score = sum * (dead.status === 'suggested' ? SUGGESTED_WEIGHT : 1) * (dead.stale_at ? STALE_WEIGHT : 1);
      const rounded = Object.fromEntries(Object.entries(signals).map(([k, v]) => [k, round(v)])) as unknown as DeadEndSignals;
      return { ...dead, score: round(score), signals: rounded };
    })
    // Recency alone never makes a match.
    .filter((m) => m.signals.semantic !== undefined || m.signals.fulltext !== undefined || m.signals.files !== undefined)
    .sort((a, b) => b.score - a.score || b.id - a.id);
  // Long, detailed entries all sit a little above the cut-off for any query
  // on the same topic; next to a strong match they are noise. Keep what
  // scores at least RELATIVE_CUT of the best one.
  const best = matches[0]?.score ?? 0;
  const kept = matches.filter((m) => m.score >= best * RELATIVE_CUT).slice(0, limit);

  return { matches: kept, mode: provider ? 'hybrid' : 'fulltext', provider: provider?.id ?? null };
}
