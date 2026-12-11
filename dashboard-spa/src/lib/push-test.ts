// After a test push: wait until the devices confirm that they showed it.
//
// The push service answers at once, the device a few seconds later. Reading
// the device list straight after the send would show every device as one that
// has not confirmed. Imports types only, so it runs without a browser.

import type { PushSubscriptionRow } from './api';

/** How long a device gets to confirm. A locked phone takes a few seconds. */
export const CONFIRM_SECONDS = 15;

/** How a test push went on the devices whose push service took it. */
export interface TestOutcome {
  /** Devices that confirmed showing it. */
  shown: number;
  /** Devices that can confirm and have not. */
  missing: number;
  /** Devices that show it by themselves, which the server is never told about. */
  unreported: number;
}

function outcomeOf(rows: readonly PushSubscriptionRow[]): TestOutcome {
  const accepted = rows.filter((row) => !row.last_error);
  const unreported = accepted.filter((row) => row.declarative_origin).length;
  const missing = accepted.filter((row) => !row.declarative_origin && (row.unconfirmed_count ?? 0) > 0).length;
  return { shown: accepted.length - unreported - missing, missing, unreported };
}

export interface WaitForDevices {
  /** The server's device list. A read that fails is tried again a second later. */
  list: () => Promise<PushSubscriptionRow[]>;
  /** Called with every list read, so the page shows what is known so far. */
  onRows: (rows: PushSubscriptionRow[]) => void;
  /** False stops the waiting (the page was left). */
  isCurrent: () => boolean;
  /** Waits that many milliseconds. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Reads the device list every second until every device that can confirm has,
 * for at most CONFIRM_SECONDS. Null when the list could not be read or the
 * waiting was stopped.
 */
export async function waitForDevices({ list, onRows, isCurrent, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) }: WaitForDevices): Promise<TestOutcome | null> {
  let outcome: TestOutcome | null = null;
  for (let second = 0; second < CONFIRM_SECONDS; second++) {
    await sleep(1000);
    if (!isCurrent()) return null;
    try {
      const rows = await list();
      if (!isCurrent()) return null;
      onRows(rows);
      outcome = outcomeOf(rows);
    } catch {
      continue;
    }
    if (outcome.missing === 0) return outcome;
  }
  return outcome;
}
