-- What happened to a push after it was sent, so "nothing arrived" can be
-- answered from the dashboard instead of the server log, and a device that
-- stopped receiving is noticed without anyone having to look.

-- When the push service last accepted a push for a device. last_sent_at is
-- written on every try, so after a failure it no longer tells when a push last
-- went through.
ALTER TABLE push_subscriptions ADD COLUMN last_success_at TEXT;

UPDATE push_subscriptions
   SET last_success_at = last_sent_at
 WHERE last_error IS NULL AND last_sent_at IS NOT NULL;

-- "Accepted" is the push service taking the message; it says nothing about
-- the device. A subscription can stay acceptable long after the browser that
-- made it dropped it. So the dashboard's service worker confirms every
-- notification it really showed (push_receipts below); last_shown_at is the
-- latest confirmation of a device.
ALTER TABLE push_subscriptions ADD COLUMN last_shown_at TEXT;

-- A random id the browser profile keeps: when the same browser subscribes
-- again, its earlier entry is replaced instead of left behind.
ALTER TABLE push_subscriptions ADD COLUMN device_id TEXT;

-- For each notification: how many devices were subscribed when it was sent,
-- how many of their push services accepted it, and how many devices confirmed
-- showing it. NULL = sent by a version that did not record it.
ALTER TABLE notifications ADD COLUMN devices_total INTEGER;
ALTER TABLE notifications ADD COLUMN devices_accepted INTEGER;
ALTER TABLE notifications ADD COLUMN devices_shown INTEGER;

-- One row per push per device, until the device confirms it. The token
-- travels inside the encrypted push, so only that device can present it;
-- stored as a SHA-256 hash, removed on use, pruned after a week. The rows
-- still here for a device with accepted = 1 are the pushes its push service
-- took and the device has not confirmed.
CREATE TABLE push_receipts (
  token_hash       TEXT PRIMARY KEY,
  notification_id  INTEGER,
  subscription_id  INTEGER NOT NULL,
  accepted         INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_push_receipts_subscription ON push_receipts (subscription_id, accepted);
CREATE INDEX idx_push_receipts_created ON push_receipts (created_at);
