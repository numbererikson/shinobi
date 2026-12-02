import { createHash, randomBytes } from 'node:crypto';
import { getDb } from '../lib/db.js';

/**
 * Receipts: proof that a device showed a notification.
 *
 * A push service answering "accepted" only says the message was taken. The
 * subscription may belong to a browser that dropped it weeks ago, and nothing
 * comes back to say so. So each push carries a one-time token, and the
 * dashboard's service worker presents it once the notification is on screen.
 * The push is encrypted for that one device, so nobody else can know the
 * token: presenting it needs no other credential. Only its hash is stored.
 *
 * A row lives from the send until the device presents its token. The rows of
 * a device that are `accepted` are therefore the pushes it has not confirmed.
 */

const KEEP_DAYS = 7;

function hash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A token to put into the push for one device. Created before the send, so it can travel in it. */
export function createReceipt(notificationId: number | null, subscriptionId: number): string {
  const db = getDb();
  const token = randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO push_receipts (token_hash, notification_id, subscription_id) VALUES (?, ?, ?)').run(hash(token), notificationId, subscriptionId);
  db.prepare("DELETE FROM push_receipts WHERE created_at < datetime('now', ?)").run(`-${KEEP_DAYS} days`);
  return token;
}

/**
 * The push service took the push: from now on the device owes a confirmation.
 * Nothing changes when the device was faster and has already confirmed.
 */
export function markReceiptAccepted(token: string): void {
  getDb().prepare('UPDATE push_receipts SET accepted = 1 WHERE token_hash = ?').run(hash(token));
}

/** The push was refused: there is nothing to confirm. */
export function discardReceipt(token: string): void {
  getDb().prepare('DELETE FROM push_receipts WHERE token_hash = ?').run(hash(token));
}

/**
 * The device presents the token of a notification it showed. Single use:
 * false for a token that is unknown, already used or older than a week.
 * A device that shows a notification is receiving, so its earlier pushes stop
 * counting as unconfirmed too (one may have expired while the phone was off).
 */
export function confirmReceipt(token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 16 || token.length > 128) return false;
  const db = getDb();
  return db.transaction((): boolean => {
    const row = db
      .prepare<[string], { rowid: number; notification_id: number | null; subscription_id: number }>(
        'SELECT rowid, notification_id, subscription_id FROM push_receipts WHERE token_hash = ?',
      )
      .get(hash(token));
    if (!row) return false;
    db.prepare('DELETE FROM push_receipts WHERE subscription_id = ? AND rowid <= ?').run(row.subscription_id, row.rowid);
    db.prepare('UPDATE push_subscriptions SET last_shown_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.subscription_id);
    if (row.notification_id !== null) {
      db.prepare('UPDATE notifications SET devices_shown = COALESCE(devices_shown, 0) + 1 WHERE id = ?').run(row.notification_id);
    }
    return true;
  })();
}
