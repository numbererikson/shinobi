import { getDb } from '../lib/db.js';

export interface NotificationRow {
  id: number;
  title: string;
  body: string;
  tag: string | null;
  url: string | null;
  created_at: string;
  read_at: string | null;
  /** Devices subscribed when it was sent, and how many push services accepted it; null when not recorded. */
  devices_total: number | null;
  devices_accepted: number | null;
  /** Devices that confirmed showing it (push_receipts); null until the first one does. */
  devices_shown: number | null;
  /** How many of the accepted devices can confirm at all; null when not recorded (then all of them). */
  devices_confirming: number | null;
}

const KEEP = 500;

/** Store a sent notification and prune the oldest beyond the last 500. */
export function recordNotification(input: { title: string; body: string; tag?: string | null; url?: string | null }): number {
  const db = getDb();
  const id = Number(
    db
      .prepare('INSERT INTO notifications (title, body, tag, url) VALUES (?, ?, ?, ?)')
      .run(input.title, input.body, input.tag ?? null, input.url ?? null).lastInsertRowid,
  );
  db.prepare('DELETE FROM notifications WHERE id <= ?').run(id - KEEP);
  return id;
}

/** What the push services answered for a recorded notification; `confirming` of the accepted devices can confirm showing it. */
export function recordNotificationDelivery(id: number, total: number, accepted: number, confirming: number): void {
  getDb().prepare('UPDATE notifications SET devices_total = ?, devices_accepted = ?, devices_confirming = ? WHERE id = ?').run(total, accepted, confirming, id);
}

export function listNotifications(limit = 100): NotificationRow[] {
  const n = Math.min(Math.max(Math.trunc(limit) || 100, 1), KEEP);
  return getDb().prepare<[number], NotificationRow>('SELECT * FROM notifications ORDER BY id DESC LIMIT ?').all(n);
}

export function unreadNotificationCount(): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get() as { n: number }).n;
}

export function deleteNotification(id: number): boolean {
  return getDb().prepare('DELETE FROM notifications WHERE id = ?').run(id).changes > 0;
}

export function deleteAllNotifications(): number {
  return getDb().prepare('DELETE FROM notifications').run().changes;
}

export function markAllNotificationsRead(): number {
  return getDb().prepare("UPDATE notifications SET read_at = datetime('now') WHERE read_at IS NULL").run().changes;
}
