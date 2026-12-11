import { getDb } from '../lib/db.js';

export interface PushSubscriptionRow {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label: string | null;
  user_agent: string | null;
  created_at: string;
  /** The latest try, whether or not the push service took it. */
  last_sent_at: string | null;
  /** Why the latest try failed; null when the push service accepted it. */
  last_error: string | null;
  /** The latest try the push service accepted. Acceptance says nothing about the device. */
  last_success_at: string | null;
  /** The latest notification the device confirmed it showed. */
  last_shown_at: string | null;
  /** The random id the browser profile keeps, when it sent one. */
  device_id: string | null;
  /** Pushes the push service accepted that the device has not confirmed (see push_receipts). */
  unconfirmed_count: number;
  /** When the oldest of those was sent. */
  unconfirmed_since: string | null;
  /**
   * Set when the browser shows a push by itself, without the dashboard's
   * service worker (Declarative Web Push): the origin the device uses the
   * dashboard under. Such a device confirms nothing.
   */
  declarative_origin: string | null;
}

export interface UpsertSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label?: string | null;
  user_agent?: string | null;
  device_id?: string | null;
  /** The endpoint this one takes the place of (the browser replaced its subscription). */
  replaces?: string | null;
  /** See PushSubscriptionRow. Left out: not known, what is stored stays (the service worker cannot tell). */
  declarative_origin?: string | null;
}

const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

/** An http(s) origin as a browser sends it, e.g. "https://shinobi.example.com". */
export function isWebOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 300) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

// The unconfirmed pushes of a device are its receipt rows that the push
// service accepted and the device has not presented. Counted, not kept in a
// column: a confirmation can arrive before the send that caused it returns.
const SELECT = `
  SELECT s.*,
         (SELECT COUNT(*) FROM push_receipts r WHERE r.subscription_id = s.id AND r.accepted = 1) AS unconfirmed_count,
         (SELECT MIN(r.created_at) FROM push_receipts r WHERE r.subscription_id = s.id AND r.accepted = 1) AS unconfirmed_since
    FROM push_subscriptions s`;

function byEndpoint(endpoint: string): PushSubscriptionRow | undefined {
  return getDb().prepare<[string], PushSubscriptionRow>(`${SELECT} WHERE s.endpoint = ?`).get(endpoint);
}

function remove(where: string, ...params: unknown[]): number {
  const db = getDb();
  return db.transaction((): number => {
    db.prepare(`DELETE FROM push_receipts WHERE subscription_id IN (SELECT id FROM push_subscriptions WHERE ${where})`).run(...params);
    return db.prepare(`DELETE FROM push_subscriptions WHERE ${where}`).run(...params).changes;
  })();
}

/**
 * Store a browser's subscription. A browser that subscribes again gets a new
 * endpoint, and the old one can stay acceptable to the push service for a long
 * time while reaching nobody: so the entry it replaces (named by the service
 * worker) and every other entry of the same browser profile (same device_id)
 * are removed, and the new entry inherits their label.
 */
export function upsertSubscription(input: UpsertSubscriptionInput): PushSubscriptionRow {
  const db = getDb();
  return db.transaction((): PushSubscriptionRow => {
    const replaced = input.replaces && input.replaces !== input.endpoint ? byEndpoint(input.replaces) : undefined;
    const deviceId = input.device_id ?? replaced?.device_id ?? null;
    const known = byEndpoint(input.endpoint);
    const declarativeOrigin = input.declarative_origin !== undefined ? input.declarative_origin : ((known ?? replaced)?.declarative_origin ?? null);
    db.prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, device_label, user_agent, device_id, declarative_origin)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         device_label = COALESCE(excluded.device_label, device_label),
         user_agent = COALESCE(excluded.user_agent, user_agent),
         device_id = COALESCE(excluded.device_id, device_id),
         declarative_origin = excluded.declarative_origin`,
    ).run(
      input.endpoint,
      input.p256dh,
      input.auth,
      input.device_label ?? replaced?.device_label ?? null,
      input.user_agent ?? replaced?.user_agent ?? null,
      deviceId,
      declarativeOrigin,
    );
    // From now on this device confirms nothing: what it still owes is not a sign of trouble.
    if (declarativeOrigin !== null) {
      db.prepare('DELETE FROM push_receipts WHERE subscription_id = (SELECT id FROM push_subscriptions WHERE endpoint = ?)').run(input.endpoint);
    }
    if (replaced) remove('id = ?', replaced.id);
    if (deviceId) remove('device_id = ? AND endpoint <> ?', deviceId, input.endpoint);
    const row = byEndpoint(input.endpoint);
    if (!row) throw new Error('upsertSubscription: lookup after insert returned null');
    return row;
  })();
}

export function listSubscriptions(): PushSubscriptionRow[] {
  return getDb().prepare<[], PushSubscriptionRow>(`${SELECT} ORDER BY s.created_at DESC, s.id DESC`).all();
}

export function deleteSubscription(id: number): boolean {
  return remove('id = ?', id) > 0;
}

export function deleteSubscriptionByEndpoint(endpoint: string): boolean {
  return remove('endpoint = ?', endpoint) > 0;
}

/** The outcome of one try: `error` is null when the push service accepted the push. */
export function recordSendResult(id: number, error: string | null): void {
  getDb()
    .prepare(
      `UPDATE push_subscriptions
       SET last_sent_at = CURRENT_TIMESTAMP,
           last_error = @error,
           last_success_at = CASE WHEN @error IS NULL THEN CURRENT_TIMESTAMP ELSE last_success_at END
       WHERE id = @id`,
    )
    .run({ error, id });
}

/** Accepted pushes in a row without a confirmation before a device counts as not receiving. */
export const UNCONFIRMED_PUSHES = 3;
/** The push service keeps a push this long for a device that is offline: only older silence counts. */
export const UNCONFIRMED_HOURS = 6;

/** Devices whose push service keeps accepting while the device itself confirms nothing. */
export function listSilentSubscriptions(now: Date = new Date()): PushSubscriptionRow[] {
  const before = new Date(now.getTime() - UNCONFIRMED_HOURS * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
  return listSubscriptions().filter((s) => s.unconfirmed_count >= UNCONFIRMED_PUSHES && s.unconfirmed_since !== null && s.unconfirmed_since <= before);
}
