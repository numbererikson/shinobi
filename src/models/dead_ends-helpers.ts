import { parseJsonOrNull } from '../lib/json.js';
import type { DeadEnd, DeadEndDependency, DeadEndRow, StaleChange } from './dead_ends.js';

// The stored vector stays in the database: it is only for semantic search
// and would add hundreds of numbers to every tool result and API response.
// embedding_provider / embedding_dims stay, to show what a row was embedded with.
export function hydrate(row: DeadEndRow): DeadEnd {
  const { embedding: _vector, ...rest } = row;
  return {
    ...rest,
    files_involved: parseJsonOrNull<string[]>(row.files_involved),
    never_retry: row.never_retry === 1,
    dependencies: parseJsonOrNull<DeadEndDependency[]>(row.dependencies),
    stale_changes: parseJsonOrNull<StaleChange[]>(row.stale_changes),
  };
}
