import { getPluginState, setPluginState } from '../../models/plugin_state.js';

/**
 * What happened to the latest scheduled brief. Kept in the database, not in
 * memory: a restart at the scheduled minute, or a push that reached no device,
 * must not mean "no brief today". Its own module so the health report
 * (system_status, which the brief itself reads) can show it.
 */
export interface BriefRun {
  /** The scheduled minute this run belongs to (UTC, `YYYY-MM-DDTHH:MM`). */
  slot: string;
  delivered: boolean;
  attempts: number;
  last_try_at: string | null;
}

const RUN_STATE = { plugin: 'core/brief', key: 'run' } as const;

export function readBriefRun(): BriefRun | null {
  return getPluginState<BriefRun>(RUN_STATE.plugin, RUN_STATE.key) ?? null;
}

export function writeBriefRun(run: BriefRun): void {
  setPluginState(RUN_STATE.plugin, RUN_STATE.key, run);
}
