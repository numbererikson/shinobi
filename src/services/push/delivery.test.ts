import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The push service is replaced: `answers` says what it replies per endpoint.
const answers = new Map<string, number>();
type Declarative = { web_push: number; notification: { title: string; body: string; navigate: string; tag?: string } };
const sent: Array<{ endpoint: string; options: unknown; payload: { title: string; receipt?: string } & Partial<Declarative> }> = [];

vi.mock('web-push', () => ({
  default: {
    setVapidDetails: () => undefined,
    generateVAPIDKeys: () => ({ publicKey: 'test-public-key', privateKey: 'test-private-key' }),
    sendNotification: async (subscription: { endpoint: string }, payload: string, options: unknown) => {
      sent.push({ endpoint: subscription.endpoint, options, payload: JSON.parse(payload) });
      const status = answers.get(subscription.endpoint) ?? 201;
      if (status >= 400) throw Object.assign(new Error('Received unexpected response code'), { statusCode: status, body: '{"reason":"TestRefusal"}' });
      return { statusCode: status };
    },
  },
}));

import { closeDb, getDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { listNotifications } from '../../models/notifications.js';
import { confirmReceipt } from '../../models/push_receipts.js';
import { deleteSubscription, listSubscriptions, upsertSubscription } from '../../models/push_subscriptions.js';
import { systemStatus } from '../../server/tools/system.js';
import { declarativeMessage, sendPushToAll } from './web-push.js';

const PHONE = 'https://push.example.com/send/phone';
const LAPTOP = 'https://push.example.com/send/laptop';
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-push-delivery-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

beforeEach(() => {
  getDb().exec('DELETE FROM notifications; DELETE FROM push_subscriptions; DELETE FROM push_receipts;');
  answers.clear();
  sent.length = 0;
});

const subscribe = (endpoint: string) => upsertSubscription({ endpoint, p256dh: 'key', auth: 'secret' });
const latest = () => listNotifications(1)[0]!;
type Status = {
  problems: string[];
  push: {
    silent_devices: number;
    last_accepted_at: string | null;
    last_shown_at: string | null;
    recent: Array<{ title: string; devices_accepted: number | null; devices_total: number | null; devices_confirming: number | null; devices_shown: number | null }>;
  };
};

describe('what happened to a push is kept with its inbox entry', () => {
  it('records a push nobody could receive', async () => {
    const result = await sendPushToAll({ title: 'Morning brief', body: 'All good' });
    expect(result).toMatchObject({ total: 0, succeeded: 0 });
    expect(latest()).toMatchObject({ title: 'Morning brief', devices_total: 0, devices_accepted: 0 });
  });

  it('records how many devices accepted it, and asks for prompt delivery', async () => {
    subscribe(PHONE);
    subscribe(LAPTOP);
    answers.set(LAPTOP, 500);
    const result = await sendPushToAll({ title: 'Reminder', body: 'Take a break' });
    expect(result).toMatchObject({ total: 2, succeeded: 1, failed: 1 });
    expect(latest()).toMatchObject({ devices_total: 2, devices_accepted: 1 });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.options).toEqual({ TTL: 6 * 60 * 60, urgency: 'high' });

    const devices = Object.fromEntries(listSubscriptions().map((s) => [s.endpoint, s]));
    expect(devices[PHONE]).toMatchObject({ last_error: null });
    expect(devices[PHONE]!.last_success_at).not.toBeNull();
    expect(devices[LAPTOP]).toMatchObject({ last_error: '500 TestRefusal', last_success_at: null });

    const status = systemStatus() as unknown as Status;
    expect(status.push.recent[0]).toMatchObject({ title: 'Reminder', devices_accepted: 1, devices_total: 2 });
    expect(status.push.last_accepted_at).toBe(devices[PHONE]!.last_success_at);
    expect(status.problems.join(' ')).not.toMatch(/latest push/);
  });

  it('reports a push that no device accepted as a problem', async () => {
    subscribe(PHONE);
    answers.set(PHONE, 403);
    await sendPushToAll({ title: 'Daily quest', body: 'Ready' });
    expect(latest()).toMatchObject({ devices_total: 1, devices_accepted: 0 });
    const status = systemStatus() as unknown as Status;
    expect(status.problems).toContainEqual(expect.stringMatching(/^The latest push \("Daily quest", .* UTC\) was accepted for none of the 1 subscribed device\.$/));
  });

  it('drops a subscription the push service says is gone, and still records the outcome', async () => {
    subscribe(PHONE);
    answers.set(PHONE, 410);
    const result = await sendPushToAll({ title: 'Test', body: 'x' });
    expect(result.pruned_endpoints).toEqual([PHONE]);
    expect(listSubscriptions()).toEqual([]);
    expect(latest()).toMatchObject({ devices_total: 1, devices_accepted: 0 });
  });
});

describe('a device confirms what it showed', () => {
  const byTitle = (title: string) => listNotifications(10).find((n) => n.title === title)!;
  const receiptOf = (title: string, endpoint = PHONE) => sent.find((s) => s.payload.title === title && s.endpoint === endpoint)!.payload.receipt!;
  const device = (endpoint = PHONE) => listSubscriptions().find((s) => s.endpoint === endpoint)!;

  it('counts an accepted push as unconfirmed until the device presents its token', async () => {
    subscribe(PHONE);
    await sendPushToAll({ title: 'One', body: 'x' });
    await sendPushToAll({ title: 'Two', body: 'x' });
    expect(device()).toMatchObject({ unconfirmed_count: 2, last_shown_at: null });
    expect(device().unconfirmed_since).not.toBeNull();
    expect(receiptOf('One')).not.toBe(receiptOf('Two'));

    expect(confirmReceipt(receiptOf('Two'))).toBe(true);
    // A device that showed the second one is receiving: the first no longer counts against it.
    expect(device()).toMatchObject({ unconfirmed_count: 0, unconfirmed_since: null });
    expect(device().last_shown_at).not.toBeNull();
    expect(byTitle('Two')).toMatchObject({ devices_total: 1, devices_accepted: 1, devices_shown: 1 });
    expect(byTitle('One').devices_shown).toBeNull();

    // Once only, and never for a token nobody was given.
    expect(confirmReceipt(receiptOf('Two'))).toBe(false);
    expect(confirmReceipt(receiptOf('One'))).toBe(false);
    expect(confirmReceipt('x'.repeat(32))).toBe(false);
    for (const junk of [undefined, null, '', 'short', 42, 'x'.repeat(500)]) expect(confirmReceipt(junk)).toBe(false);
    expect(byTitle('Two').devices_shown).toBe(1);
  });

  it('gives each device its own token and stores none of them', async () => {
    subscribe(PHONE);
    subscribe(LAPTOP);
    await sendPushToAll({ title: 'Both', body: 'x' });
    const phone = receiptOf('Both', PHONE);
    const laptop = receiptOf('Both', LAPTOP);
    expect(phone).not.toBe(laptop);
    expect(phone.length).toBeGreaterThanOrEqual(32);
    const stored = JSON.stringify(getDb().prepare('SELECT * FROM push_receipts').all());
    expect(stored).not.toContain(phone);
    expect(stored).not.toContain(laptop);

    expect(confirmReceipt(phone)).toBe(true);
    expect(device(PHONE).unconfirmed_count).toBe(0);
    expect(device(LAPTOP).unconfirmed_count).toBe(1);
    expect(byTitle('Both').devices_shown).toBe(1);
    expect(confirmReceipt(laptop)).toBe(true);
    expect(byTitle('Both').devices_shown).toBe(2);
  });

  it('owes no confirmation for a push the push service refused', async () => {
    subscribe(PHONE);
    answers.set(PHONE, 500);
    await sendPushToAll({ title: 'Refused', body: 'x' });
    expect(device()).toMatchObject({ unconfirmed_count: 0, last_error: '500 TestRefusal' });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM push_receipts').get()).toEqual({ n: 0 });
  });

  it('does not count a confirmation that arrives before the send returns', async () => {
    // The device can be faster than the push service's own answer.
    const phone = subscribe(PHONE);
    const early = getDb().prepare('SELECT COUNT(*) AS n FROM push_receipts WHERE subscription_id = ?');
    answers.set(PHONE, 201);
    const sending = sendPushToAll({ title: 'Fast', body: 'x' });
    expect(early.get(phone.id)).toEqual({ n: 1 });
    expect(confirmReceipt(receiptOf('Fast'))).toBe(true);
    await sending;
    expect(device()).toMatchObject({ unconfirmed_count: 0 });
    expect(device().last_shown_at).not.toBeNull();
  });

  it('reports a device whose push service keeps accepting while the device confirms nothing', async () => {
    subscribe(PHONE);
    getDb().prepare("UPDATE push_subscriptions SET device_label = 'Phone'").run();
    const silentProblems = () => (systemStatus() as unknown as Status).problems.filter((p) => p.startsWith('Device '));

    await sendPushToAll({ title: 'One', body: 'x' });
    await sendPushToAll({ title: 'Two', body: 'x' });
    getDb().prepare("UPDATE push_receipts SET created_at = datetime('now', '-9 hours')").run();
    expect(silentProblems()).toEqual([]); // two is not a pattern yet

    await sendPushToAll({ title: 'Three', body: 'x' });
    const status = systemStatus() as unknown as Status;
    expect(status.push.silent_devices).toBe(1);
    expect(status.push.last_shown_at).toBeNull();
    expect(status.push.recent[0]).toMatchObject({ title: 'Three', devices_accepted: 1, devices_shown: 0 });
    expect(silentProblems()).toEqual([expect.stringMatching(/^Device "Phone" was sent 3 notifications since .* UTC and confirmed showing none of them\. It has never confirmed one: open Shinobi on that device once/)]);

    // The same three pushes within the time a push service keeps them for an offline phone: no alarm.
    getDb().prepare("UPDATE push_receipts SET created_at = datetime('now', '-1 hours')").run();
    expect(silentProblems()).toEqual([]);

    // And one confirmation ends it.
    getDb().prepare("UPDATE push_receipts SET created_at = datetime('now', '-9 hours')").run();
    expect(confirmReceipt(receiptOf('Three'))).toBe(true);
    expect(silentProblems()).toEqual([]);
    expect((systemStatus() as unknown as Status).push.silent_devices).toBe(0);

    // A device that used to confirm and stopped is told apart from one that never did.
    for (const title of ['Four', 'Five', 'Six']) await sendPushToAll({ title, body: 'x' });
    getDb().prepare("UPDATE push_receipts SET created_at = datetime('now', '-9 hours')").run();
    expect(silentProblems()).toEqual([expect.stringMatching(/confirmed showing none of them\. It last confirmed one on .* UTC: open Shinobi on that device/)]);
  });

  it('forgets the open receipts of a removed device', async () => {
    const phone = subscribe(PHONE);
    await sendPushToAll({ title: 'One', body: 'x' });
    expect(deleteSubscription(phone.id)).toBe(true);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM push_receipts').get()).toEqual({ n: 0 });
    expect(confirmReceipt(receiptOf('One'))).toBe(false);
  });
});

describe('a device that shows notifications by itself', () => {
  const ORIGIN = 'https://shinobi.example.com';
  const subscribeIphone = () => upsertSubscription({ endpoint: PHONE, p256dh: 'key', auth: 'secret', declarative_origin: ORIGIN });
  const device = (endpoint = PHONE) => listSubscriptions().find((s) => s.endpoint === endpoint)!;
  const to = (endpoint: string) => sent.find((s) => s.endpoint === endpoint)!.payload;
  const receipts = () => (getDb().prepare('SELECT COUNT(*) AS n FROM push_receipts').get() as { n: number }).n;

  it('gets a declarative message that opens its inbox entry, with nothing to confirm', async () => {
    subscribeIphone();
    await sendPushToAll({ title: 'Morning brief', body: 'All good', tag: 'morning-brief', url: '/projects', actions: [{ action: 'x', title: 'X' }] });
    // Nothing besides: a member Safari does not accept would make it a classic push again.
    expect(to(PHONE)).toEqual({
      web_push: 8030,
      notification: { title: 'Morning brief', body: 'All good', navigate: `${ORIGIN}/inbox#n${latest().id}`, tag: 'morning-brief' },
    });
    expect(sent[0]!.options).toEqual({ TTL: 6 * 60 * 60, urgency: 'high' });
    expect(receipts()).toBe(0);
    expect(device()).toMatchObject({ unconfirmed_count: 0, last_error: null });
  });

  it('leaves the other devices as they are, and counts only those that can confirm', async () => {
    subscribeIphone();
    subscribe(LAPTOP);
    await sendPushToAll({ title: 'Both', body: 'x' });
    expect(to(LAPTOP)).toMatchObject({ title: 'Both', url: `/inbox#n${latest().id}` });
    expect(to(LAPTOP)).not.toHaveProperty('web_push');
    expect(latest()).toMatchObject({ devices_total: 2, devices_accepted: 2, devices_confirming: 1, devices_shown: null });
    expect(confirmReceipt(to(LAPTOP).receipt!)).toBe(true);
    expect(latest()).toMatchObject({ devices_confirming: 1, devices_shown: 1 });
  });

  it('is never reported as silent, and "shown" is unknown instead of zero', async () => {
    subscribeIphone();
    for (const title of ['One', 'Two', 'Three', 'Four']) await sendPushToAll({ title, body: 'x' });
    const status = systemStatus() as unknown as Status;
    expect(status.push.silent_devices).toBe(0);
    expect(status.problems.filter((p) => p.startsWith('Device '))).toEqual([]);
    expect(status.push.recent[0]).toMatchObject({ title: 'Four', devices_accepted: 1, devices_confirming: 0, devices_shown: null });

    // Refused is refused, whoever shows it.
    answers.set(PHONE, 403);
    await sendPushToAll({ title: 'Refused', body: 'x' });
    expect(latest()).toMatchObject({ devices_accepted: 0, devices_confirming: 0 });
    expect(device()).toMatchObject({ last_error: '403 TestRefusal' });
  });

  it('stops owing what it had not confirmed when it starts to show them by itself', async () => {
    subscribe(PHONE);
    await sendPushToAll({ title: 'Classic', body: 'x' });
    expect(device()).toMatchObject({ unconfirmed_count: 1, declarative_origin: null });
    subscribeIphone();
    expect(device()).toMatchObject({ unconfirmed_count: 0, declarative_origin: ORIGIN });
    expect(receipts()).toBe(0);
  });

  it('stays one until its dashboard says otherwise', () => {
    subscribeIphone();
    // The service worker renews a subscription without knowing: same device, new address.
    expect(upsertSubscription({ endpoint: LAPTOP, p256dh: 'k', auth: 'a', replaces: PHONE })).toMatchObject({ declarative_origin: ORIGIN });
    expect(upsertSubscription({ endpoint: LAPTOP, p256dh: 'k', auth: 'a' })).toMatchObject({ declarative_origin: ORIGIN });
    expect(upsertSubscription({ endpoint: LAPTOP, p256dh: 'k', auth: 'a', declarative_origin: null })).toMatchObject({ declarative_origin: null });
  });

  it('only ever opens the dashboard', () => {
    const opens = (url?: string) => (declarativeMessage({ title: 't', body: 'b', ...(url === undefined ? {} : { url }) }, ORIGIN) as unknown as Declarative).notification.navigate;
    expect(opens('/inbox#n7')).toBe(`${ORIGIN}/inbox#n7`);
    for (const url of [undefined, 'https://elsewhere.example.com/x', '//elsewhere.example.com', '/\\elsewhere.example.com', 'javascript:alert(1)', 'http://[']) {
      expect(opens(url), String(url)).toBe(`${ORIGIN}/inbox`);
    }
  });
});

describe('a browser that subscribes again replaces its earlier entry', () => {
  const endpoints = () => listSubscriptions().map((s) => s.endpoint).sort();

  it('by the id the browser profile keeps', () => {
    upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a', device_label: 'Phone', device_id: 'device-0001' });
    upsertSubscription({ endpoint: LAPTOP, p256dh: 'k', auth: 'a', device_label: 'Laptop', device_id: 'device-0002' });
    const renewed = upsertSubscription({ endpoint: 'https://push.example.com/send/phone-2', p256dh: 'k2', auth: 'a2', device_id: 'device-0001' });
    expect(endpoints()).toEqual([LAPTOP, 'https://push.example.com/send/phone-2']);
    expect(renewed).toMatchObject({ device_label: null, device_id: 'device-0001', unconfirmed_count: 0 });
  });

  it('by the address the service worker says it replaces, keeping the label and the id', async () => {
    upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a', device_label: 'Phone', device_id: 'device-0001' });
    await sendPushToAll({ title: 'To the old address', body: 'x' });
    const renewed = upsertSubscription({ endpoint: 'https://push.example.com/send/phone-2', p256dh: 'k2', auth: 'a2', replaces: PHONE });
    expect(endpoints()).toEqual(['https://push.example.com/send/phone-2']);
    expect(renewed).toMatchObject({ device_label: 'Phone', device_id: 'device-0001', unconfirmed_count: 0 });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM push_receipts').get()).toEqual({ n: 0 });
  });

  it('keeps the entry of a browser that only reports its id for the address it already has', async () => {
    // A subscription made before ids existed: the dashboard sends the id later.
    const before = upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a', device_label: 'Phone' });
    await sendPushToAll({ title: 'Before the id', body: 'x' });
    const after = upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a', device_id: 'device-0001' });
    expect(after).toMatchObject({ id: before.id, device_label: 'Phone', device_id: 'device-0001', unconfirmed_count: 1 });
    expect(endpoints()).toEqual([PHONE]);
  });

  it('leaves other devices alone when nothing links the new entry to an old one', () => {
    upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a' });
    upsertSubscription({ endpoint: LAPTOP, p256dh: 'k', auth: 'a', replaces: 'https://push.example.com/send/unknown' });
    upsertSubscription({ endpoint: PHONE, p256dh: 'k9', auth: 'a9', replaces: PHONE });
    expect(endpoints()).toEqual([LAPTOP, PHONE]);
  });
});
