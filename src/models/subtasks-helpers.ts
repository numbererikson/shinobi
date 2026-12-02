import { parseJsonOrNull } from '../lib/json.js';
import type { Subtask, SubtaskRow } from './subtasks.js';

// The stored vector stays in the database: it is only for semantic search
// and would add hundreds of numbers to every tool result and API response.
// embedding_provider / embedding_dims stay, to show what a row was embedded with.
export function hydrate(row: SubtaskRow): Subtask {
  const { embedding: _vector, ...rest } = row;
  return {
    ...rest,
    depends_on: parseJsonOrNull<number[]>(row.depends_on),
    files_touched: parseJsonOrNull<string[]>(row.files_touched),
  };
}
