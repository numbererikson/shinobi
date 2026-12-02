import { parseJsonOrNull } from '../lib/json.js';
import type { Decision, DecisionRow } from './decisions.js';

// The stored vector stays in the database: it is only for semantic search
// and would add hundreds of numbers to every tool result and API response.
// embedding_provider / embedding_dims stay, to show what a row was embedded with.
export function hydrate(row: DecisionRow): Decision {
  const { embedding: _vector, ...rest } = row;
  return {
    ...rest,
    files_touched: parseJsonOrNull<string[]>(row.files_touched),
    tags: parseJsonOrNull<string[]>(row.tags),
  };
}
