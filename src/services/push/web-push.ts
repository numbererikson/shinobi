// Web push service: VAPID key bootstrap (auto-generates on first use, persists
// to <config dir>/.env via settings store) + sendPushToAll helper.

import { recordNotification, recordNotificationDelivery } from '../../models/notifications.js';
import webpush from 'web-push';
import { stderr } from 'node:process';
import { createReceipt, discardReceipt, markReceiptAccepted } from '../../models/push_receipts.js';
import { listSubscriptions, recordSendResult, deleteSubscriptionByEndpoint } from '../../models/push_subscriptions.js';
import { envPath, writeEnvPatch, readEnvFile } from '../../dashboard/settings-store.js';

/**
 * The VAPID subject is the contact the push service sees. Apple's push service
 * rejects a subject it does not accept with 403 BadJwtToken, and the old
 * default (a mailto: on the reserved .local domain) is exactly that — so the
 * old value, which earlier versions wrote into .env, is ignored.
 */
const LEGACY_SUBJECT = 'mailto:operator@shinobi.local';
/** How long the push service keeps a push for a device that is offline. */
const PUSH_TTL_SECONDS = 6 * 60 * 60;
const SUBJECT_FALLBACK = 'https://github.com/numbererikson/shinobi';

let configured = false;

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/**
 * First usable of: .env value, process env, the public https URL of this
 * Shinobi (SHINOBI_PUBLIC_URL), the project URL.
 */
export function resolveVapidSubject(
  fileValue: string | undefined,
  envValue: string | undefined,
  publicUrl: string | undefined,
): string {
  for (const v of [fileValue, envValue]) {
    const s = v?.trim();
    if (s && s !== LEGACY_SUBJECT) return s;
  }
  const url = (publicUrl ?? '').trim().replace(/\/+$/, '');
  return url.startsWith('https://') ? url : SUBJECT_FALLBACK;
}

function readVapidFromEnv(): { publicKey: string | null; privateKey: string | null; subject: string } {
  const env = readEnvFile().values;
  return {
    publicKey: env['SHINOBI_VAPID_PUBLIC_KEY'] ?? process.env['SHINOBI_VAPID_PUBLIC_KEY'] ?? null,
    privateKey: env['SHINOBI_VAPID_PRIVATE_KEY'] ?? process.env['SHINOBI_VAPID_PRIVATE_KEY'] ?? null,
    subject: resolveVapidSubject(env['SHINOBI_VAPID_SUBJECT'], process.env['SHINOBI_VAPID_SUBJECT'], process.env['SHINOBI_PUBLIC_URL']),
  };
}

export function ensureVapidConfigured(): VapidConfig {
  const existing = readVapidFromEnv();
  if (existing.publicKey && existing.privateKey) {
    if (!configured) {
      webpush.setVapidDetails(existing.subject, existing.publicKey, existing.privateKey);
      configured = true;
    }
    return {
      publicKey: existing.publicKey,
      privateKey: existing.privateKey,
      subject: existing.subject,
    };
  }
  // Generate fresh pair, persist to .env so they survive restart. The subject is
  // not persisted: it is resolved on every start, so a better default applies.
  const generated = webpush.generateVAPIDKeys();
  writeEnvPatch({
    SHINOBI_VAPID_PUBLIC_KEY: generated.publicKey,
    SHINOBI_VAPID_PRIVATE_KEY: generated.privateKey,
  });
  webpush.setVapidDetails(existing.subject, generated.publicKey, generated.privateKey);
  configured = true;
  stderr.write(`web-push: generated and persisted new VAPID keypair to ${envPath()}\n`);
  return {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject: existing.subject,
  };
}

export interface PushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  approval_id?: number;
  actions?: Array<{ action: string; title: string }>;
  data?: Record<string, unknown>;
}

export interface PushDeliveryResult {
  total: number;
  succeeded: number;
  failed: number;
  pruned_endpoints: string[];
}

export interface SafePushResult extends PushDeliveryResult {
  error: string | null;
}

/**
 * Best-effort variant of sendPushToAll: never throws. A failure to deliver a
 * notification must never break the caller's primary flow (e.g. completing a
 * task or signalling that an agent is blocked). Per-subscription errors are
 * already absorbed inside sendPushToAll; this also guards VAPID bootstrap.
 */
export async function sendPushSafe(payload: PushPayload): Promise<SafePushResult> {
  try {
    const result = await sendPushToAll(payload);
    return { ...result, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stderr.write(`web-push: sendPushSafe swallowed error: ${msg.slice(0, 160)}\n`);
    return { total: 0, succeeded: 0, failed: 0, pruned_endpoints: [], error: msg.slice(0, 500) };
  }
}

/** Where tapping a pushed notification leads: its own inbox entry. */
export function inboxUrl(id: number): string {
  return `/inbox#n${id}`;
}

export async function sendPushToAll(input: PushPayload): Promise<PushDeliveryResult> {
  // Keep a copy in the inbox first, so it is readable even when delivery
  // fails or the phone drops the banner. Inbox trouble never blocks the push.
  let payload = input;
  let inboxId: number | null = null;
  try {
    inboxId = recordNotification({ title: input.title, body: input.body, tag: input.tag ?? null, url: input.url ?? null });
    payload = { ...input, url: inboxUrl(inboxId) };
  } catch (err) {
    stderr.write(`web-push: inbox record failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
  ensureVapidConfigured();
  const subscriptions = listSubscriptions();
  const out: PushDeliveryResult = {
    total: subscriptions.length,
    succeeded: 0,
    failed: 0,
    pruned_endpoints: [],
  };
  // The inbox entry says how far the push got, also when it got nowhere.
  const recordOutcome = (): void => {
    if (inboxId === null) return;
    try {
      recordNotificationDelivery(inboxId, out.total, out.succeeded);
    } catch (err) {
      stderr.write(`web-push: delivery record failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  };
  if (subscriptions.length === 0) {
    recordOutcome();
    return out;
  }

  await Promise.all(
    subscriptions.map(async (sub) => {
      // "Accepted" below is all a push service ever answers. The token lets
      // the device itself say that the notification was shown (push_receipts).
      let receipt: string | null = null;
      try {
        receipt = createReceipt(inboxId, sub.id);
      } catch (err) {
        stderr.write(`web-push: receipt record failed: ${err instanceof Error ? err.message : String(err)}\n`);
      }
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          JSON.stringify(receipt ? { ...payload, receipt } : payload),
          // Every push here is a notification the owner is meant to see now.
          // At the default urgency a phone that is idle (Android Doze) holds
          // the message back until it next wakes for other reasons.
          { TTL: PUSH_TTL_SECONDS, urgency: 'high' },
        );
        recordSendResult(sub.id, null);
        if (receipt) markReceiptAccepted(receipt);
        out.succeeded++;
      } catch (err) {
        if (receipt) discardReceipt(receipt);
        const statusCode = (err as { statusCode?: number } | undefined)?.statusCode;
        const errMsg = describePushError(err);
        if (statusCode === 404 || statusCode === 410) {
          // Subscription expired/gone — drop it.
          deleteSubscriptionByEndpoint(sub.endpoint);
          out.pruned_endpoints.push(sub.endpoint);
        } else {
          recordSendResult(sub.id, errMsg.slice(0, 500));
        }
        out.failed++;
        stderr.write(`web-push: send failed for sub#${sub.id}: ${errMsg.slice(0, 200)}\n`);
      }
    }),
  );
  recordOutcome();
  return out;
}

/**
 * "403 BadJwtToken" instead of web-push's bare "Received unexpected response
 * code": the status and the push service's response body carry the reason.
 */
export function describePushError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const { statusCode, body } = (err ?? {}) as { statusCode?: number; body?: unknown };
  let reason = typeof body === 'string' ? body.trim() : '';
  try {
    const parsed = JSON.parse(reason) as { reason?: unknown };
    if (typeof parsed.reason === 'string') reason = parsed.reason;
  } catch {
    // not JSON: keep the raw text
  }
  const parts = [statusCode !== undefined ? String(statusCode) : null, reason || message].filter(Boolean);
  return parts.join(' ');
}
