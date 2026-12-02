import type { DecisionStatus, Status } from './types';

/** How a task or project status is written for people (never the raw "in_progress"). */
export const STATUS_LABEL: Record<Status, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

export const DECISION_STATUS_LABEL: Record<DecisionStatus, string> = {
  open: 'Open',
  fix_now: 'Fix now',
  fix_later: 'Fix later',
  wontfix: "Won't fix",
  fixed: 'Fixed',
  false_positive: 'False positive',
};
