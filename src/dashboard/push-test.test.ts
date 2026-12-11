import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIRM_SECONDS, waitForDevices } from '../../dashboard-spa/src/lib/push-test.js';
import { expectedDeclarativeOrigin } from '../../dashboard-spa/src/lib/push.js';
import type { PushSubscriptionRow } from '../../dashboard-spa/src/lib/api.js';

// The Push notifications page after a test push: the push service has answered,
// the device confirms a few seconds later.

const row = (id: number, unconfirmed: number, more: Partial<PushSubscriptionRow> = {}): PushSubscriptionRow => ({
  id, endpoint: `https://push.example.com/${id}`, device_label: null, user_agent: null, created_at: '', last_sent_at: null, last_error: null, unconfirmed_count: unconfirmed, ...more,
});
/** A device that shows notifications by itself and never confirms one. */
const iphone = (id: number) => row(id, 0, { declarative_origin: 'https://shinobi.example.com' });

async function wait(reads: Array<PushSubscriptionRow[] | 'fails'>, isCurrent: () => boolean = () => true) {
  let read = 0;
  let slept = 0;
  const seen: PushSubscriptionRow[][] = [];
  const outcome = await waitForDevices({
    list: async () => {
      const rows = reads[Math.min(read++, reads.length - 1)]!;
      if (rows === 'fails') throw new Error('offline');
      return rows;
    },
    onRows: (rows) => void seen.push(rows),
    isCurrent,
    sleep: async (ms) => void (slept += ms),
  });
  return { outcome, seen, seconds: slept / 1000 };
}

describe('waiting for the devices after a test push', () => {
  it('ends as soon as every device has confirmed, and shows each state on the way', async () => {
    const result = await wait([[row(1, 1), row(2, 1)], [row(1, 0), row(2, 1)], [row(1, 0), row(2, 0)]]);
    expect(result).toMatchObject({ outcome: { shown: 2, missing: 0, unreported: 0 }, seconds: 3 });
    expect(result.seen).toHaveLength(3);
  });

  it('gives up after a while and says how many are missing', async () => {
    expect(await wait([[row(1, 0), row(2, 4)]])).toMatchObject({ outcome: { shown: 1, missing: 1 }, seconds: CONFIRM_SECONDS });
  });

  it('does not wait for a device that the push service refused', async () => {
    expect(await wait([[row(1, 0), row(2, 3, { last_error: '403 BadJwtToken' })]])).toMatchObject({ outcome: { shown: 1, missing: 0 }, seconds: 1 });
  });

  it('neither waits for a device that cannot confirm nor claims that it showed the test', async () => {
    expect(await wait([[iphone(1)]])).toMatchObject({ outcome: { shown: 0, missing: 0, unreported: 1 }, seconds: 1 });
    expect(await wait([[iphone(1), row(2, 1)], [iphone(1), row(2, 0)]])).toMatchObject({ outcome: { shown: 1, missing: 0, unreported: 1 }, seconds: 2 });
  });

  it('reads again when the list could not be read', async () => {
    expect(await wait(['fails', [row(1, 0)]])).toMatchObject({ outcome: { shown: 1, missing: 0 }, seconds: 2 });
    expect(await wait(['fails'])).toMatchObject({ outcome: null, seconds: CONFIRM_SECONDS });
  });

  it('stops when the page was left', async () => {
    const result = await wait([[row(1, 1)]], () => false);
    expect(result).toEqual({ outcome: null, seen: [], seconds: 1 });
  });
});

describe('which browser shows a push by itself', () => {
  afterEach(() => vi.unstubAllGlobals());
  const inBrowser = (window: object) => vi.stubGlobal('window', { location: { origin: 'https://shinobi.example.com' }, ...window });

  it('one with window.pushManager and no notification buttons', () => {
    inBrowser({ pushManager: {}, Notification: {} }); // Safari
    expect(expectedDeclarativeOrigin()).toBe('https://shinobi.example.com');
    inBrowser({ Notification: {} }); // an older Safari
    expect(expectedDeclarativeOrigin()).toBeNull();
    inBrowser({ Notification: { maxActions: 2 } }); // Chrome
    expect(expectedDeclarativeOrigin()).toBeNull();
    inBrowser({ pushManager: {}, Notification: { maxActions: 2 } }); // its buttons need the service worker
    expect(expectedDeclarativeOrigin()).toBeNull();
  });
});
