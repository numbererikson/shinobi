// Keeps embeddings complete without anyone running a command: on start-up the
// server warms the model and embeds whatever the current model has not seen
// yet (rows from before semantic search was on, or from a previous model).
// A lock file keeps parallel processes (several stdio sessions plus the
// dashboard) from doing the same work twice.

import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { stderr } from 'node:process';
import { configDir } from '../../lib/config.js';
import { resolveEmbeddingProvider } from './factory.js';
import { backfillEmbeddings, embeddingCoverage, type BackfillResult } from './store.js';

/** A lock older than this belongs to a process that died mid-run. */
const STALE_LOCK_MS = 30 * 60_000;

export const backfillLockPath = (): string => join(configDir(), 'embed-backfill.lock');

function acquireLock(): boolean {
  const path = backfillLockPath();
  mkdirSync(configDir(), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
      closeSync(fd);
      return true;
    } catch {
      try {
        if (Date.now() - statSync(path).mtimeMs < STALE_LOCK_MS) return false;
        stderr.write(`shinobi embed: removing a stale backfill lock (${readFileSync(path, 'utf-8').trim()})\n`);
        rmSync(path, { force: true });
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** How long a server waits before trying maintenance again after it failed or stopped early. */
export const MAINTENANCE_RETRY_MS = 15 * 60_000;

export interface MaintenanceOutcome {
  /** What the backfill did, or null when it did not run (no provider, nothing missing, another process on it). */
  result: BackfillResult | null;
  /** True when the model could not be loaded or rows are still missing after the run: try again later. */
  retry: boolean;
}

/**
 * Backfill missing embeddings, and with `warm` load the model even when
 * nothing is missing so the first search is fast. Never throws: a failure is
 * logged and reported as `retry`.
 */
export async function runEmbeddingMaintenance(options: { warm?: boolean } = {}): Promise<MaintenanceOutcome> {
  try {
    const provider = await resolveEmbeddingProvider();
    if (!provider) return { result: null, retry: false };
    const missing = embeddingCoverage(provider).some((c) => c.missing > 0);
    const locked = missing && acquireLock();
    if (!locked) {
      // Loads (and on first use downloads) the model, so the first search is fast.
      if (options.warm) await provider.embed('warm-up');
      return { result: null, retry: false };
    }
    try {
      const result = await backfillEmbeddings({ provider });
      if (result && (result.embedded > 0 || result.failed > 0)) {
        stderr.write(`shinobi embed: backfill with ${result.provider}: ${result.embedded} embedded, ${result.failed} failed\n`);
      }
      if (result?.stopped) stderr.write(`shinobi embed: backfill stopped: ${result.stopped}\n`);
      return { result, retry: result !== null && (result.stopped !== undefined || result.failed > 0) };
    } finally {
      rmSync(backfillLockPath(), { force: true });
    }
  } catch (err) {
    stderr.write(`shinobi embed: maintenance failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return { result: null, retry: true };
  }
}

/**
 * Start maintenance in the background, after start-up has finished, and run
 * it again every `retryMs` while it fails or stops early (a model download
 * that broke off, a provider that was down), so the brain becomes fully
 * searchable without a restart. Long-running servers pass `warm`; stdio
 * sessions (one process per agent session) load the model only when there is
 * something to backfill or to search.
 */
export function scheduleEmbeddingMaintenance(options: { warm?: boolean } = {}, delayMs = 2_000, retryMs = MAINTENANCE_RETRY_MS): void {
  setTimeout(() => {
    void runEmbeddingMaintenance(options).then((outcome) => {
      if (outcome.retry) {
        stderr.write(`shinobi embed: trying again in ${Math.round(retryMs / 60_000)} min\n`);
        scheduleEmbeddingMaintenance(options, retryMs, retryMs);
      }
    });
  }, delayMs).unref();
}
