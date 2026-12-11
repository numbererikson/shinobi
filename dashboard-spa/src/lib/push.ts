// The one place that talks to the browser's PushManager, and that keeps what
// this browser remembers about its own subscription.

import { deletePushSubscription, getVapidPublicKey, listPushSubscriptions, postPushSubscription, type PushSubscriptionRow } from './api';
import { thisDeviceLabel } from './device';

/** Sent on `window` after this browser subscribed or unsubscribed, so the shell's health check follows. */
export const PUSH_CHANGED = 'shinobi:push-changed';

// ---- What this browser remembers (localStorage, one key) ----

const RECORD_KEY = 'shinobi.push.device';

export interface PushRecord {
  /** A random id of this browser profile, stable across re-subscribes. Sent to the server with each subscription. */
  deviceId: string;
  /** This browser was subscribed on purpose and has not been unsubscribed since. */
  subscribed: boolean;
  /** "Not on this device" was chosen on the warning bar: do not warn here again. */
  dismissed: boolean;
}

function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value);
}

/** The record, or null when there is none (never subscribed here, site data cleared, storage switched off). */
export function readPushRecord(): PushRecord | null {
  try {
    const raw = window.localStorage.getItem(RECORD_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Partial<PushRecord>;
    if (!isDeviceId(record.deviceId)) return null;
    return { deviceId: record.deviceId, subscribed: record.subscribed === true, dismissed: record.dismissed === true };
  } catch {
    return null;
  }
}

/** True when the record was stored; false when the browser keeps no storage. */
function writePushRecord(record: PushRecord): boolean {
  try {
    window.localStorage.setItem(RECORD_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function newDeviceId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID needs a secure context; the same amount of randomness by hand.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Change the record, creating it (with a new device id) when there is none. Null when it cannot be stored. */
function updatePushRecord(change: Partial<Omit<PushRecord, 'deviceId'>>): PushRecord | null {
  const current = readPushRecord() ?? { deviceId: newDeviceId(), subscribed: false, dismissed: false };
  const next: PushRecord = { ...current, ...change };
  return writePushRecord(next) ? next : null;
}

/** "Not on this device": stop expecting notifications here and stop warning about it. Subscribing again undoes it. */
export function dismissPushOnThisDevice(): void {
  updatePushRecord({ subscribed: false, dismissed: true });
}

// ---- The browser's side ----

export interface PushState {
  /** The browser has service workers, PushManager and Notification. */
  supported: boolean;
  /** 'default' also where notifications are not supported at all. */
  permission: NotificationPermission;
  /** Shinobi's service worker answered within a few seconds. */
  workerReady: boolean;
  /** The endpoint of this browser's subscription; null when it holds none (or the worker did not answer). */
  endpoint: string | null;
}

export function isPushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function pushPermission(): NotificationPermission {
  return 'Notification' in window ? Notification.permission : 'default';
}

/**
 * Whether this browser shows a push by itself, without the service worker
 * (Declarative Web Push: such a browser has `window.pushManager`). One that
 * puts buttons on notifications keeps the worker, which handles them.
 */
export function showsPushByItself(): boolean {
  const maxActions = (window as { Notification?: { maxActions?: number } }).Notification?.maxActions ?? 0;
  return 'pushManager' in window && maxActions === 0;
}

/** What the server should hold as `declarative_origin` for this browser. */
export function expectedDeclarativeOrigin(): string | null {
  return showsPushByItself() ? window.location.origin : null;
}

/** `serviceWorker.ready` never settles when the worker failed to register: stop waiting after a few seconds. */
function readyRegistration(): Promise<ServiceWorkerRegistration | null> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
}

export async function getPushState(): Promise<PushState> {
  if (!isPushSupported()) return { supported: false, permission: pushPermission(), workerReady: false, endpoint: null };
  const registration = await readyRegistration();
  if (!registration) return { supported: true, permission: pushPermission(), workerReady: false, endpoint: null };
  const subscription = await registration.pushManager.getSubscription();
  return { supported: true, permission: pushPermission(), workerReady: true, endpoint: subscription?.endpoint ?? null };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Registers a browser subscription with the server under this browser's device id, and records it here. */
async function registerWithServer(subscription: PushSubscription): Promise<string> {
  const json = subscription.toJSON();
  const p256dh = json.keys?.['p256dh'];
  const auth = json.keys?.['auth'];
  if (!json.endpoint || !p256dh || !auth) throw new Error('The browser returned an incomplete subscription.');
  // The id is sent only when it can be kept: one that changes on every visit ties nothing together.
  const record = updatePushRecord({});
  await postPushSubscription({
    endpoint: json.endpoint,
    keys: { p256dh, auth },
    device_label: thisDeviceLabel(),
    ...(record ? { device_id: record.deviceId } : {}),
    declarative: showsPushByItself(),
  });
  updatePushRecord({ subscribed: true, dismissed: false });
  return json.endpoint;
}

/**
 * Subscribes this browser and tells the server. `serverEndpoints` is the
 * server's current list: a subscription the browser still holds that the
 * server does not have (removed there, or dropped after a failed delivery) may
 * belong to an old key, so it is ended first and a fresh one made.
 *
 * Call it straight from the click handler when the permission may still have
 * to be asked for: the prompt is requested before anything is awaited.
 * Returns the new endpoint.
 */
export async function subscribeThisDevice(serverEndpoints: readonly string[]): Promise<string> {
  if (!isPushSupported()) throw new Error('This browser does not support push notifications.');
  if (Notification.permission === 'default') {
    const answer = await Notification.requestPermission();
    if (answer !== 'granted') throw new Error('Notifications were not allowed for this site.');
  }
  if (Notification.permission === 'denied') {
    throw new Error('Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.');
  }
  const { public_key } = await getVapidPublicKey();
  const registration = await readyRegistration();
  if (!registration) throw new Error('Shinobi’s background worker is not running in this browser. Reload the page and try again.');
  const leftover = await registration.pushManager.getSubscription();
  if (leftover && !serverEndpoints.includes(leftover.endpoint)) await leftover.unsubscribe();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(public_key),
  });
  const endpoint = await registerWithServer(subscription);
  window.dispatchEvent(new Event(PUSH_CHANGED));
  return endpoint;
}

/**
 * For a subscription that is fine on both sides but older than the record:
 * write the record, and give the server what it lacks about this browser (its
 * device id, how it shows a push) for the entry it already has: the same
 * endpoint is updated, nothing is re-subscribed.
 */
export async function adoptThisDevice(): Promise<void> {
  const registration = await readyRegistration();
  const subscription = registration ? await registration.pushManager.getSubscription() : null;
  if (subscription) await registerWithServer(subscription);
}

/**
 * Ends this browser's subscription, removes its entry on the server and
 * records that this was on purpose. `serverRows` saves asking for the list
 * again when the caller already has it.
 */
export async function unsubscribeThisDevice(serverRows?: readonly Pick<PushSubscriptionRow, 'id' | 'endpoint'>[]): Promise<void> {
  const registration = isPushSupported() ? await readyRegistration() : null;
  const existing = registration ? await registration.pushManager.getSubscription() : null;
  const endpoint = existing?.endpoint ?? null;
  if (existing) await existing.unsubscribe();
  if (endpoint) {
    const rows = serverRows ?? (await listPushSubscriptions());
    const match = rows.find((row) => row.endpoint === endpoint);
    if (match) await deletePushSubscription(match.id);
  }
  updatePushRecord({ subscribed: false });
  window.dispatchEvent(new Event(PUSH_CHANGED));
}
