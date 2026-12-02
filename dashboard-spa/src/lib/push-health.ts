// Is this browser receiving Shinobi's notifications, and if not, why?
//
// The decision is a pure function of what the browser and the server say, so
// it can be checked without a browser (it imports nothing). The hook that
// gathers those facts and acts on the answer is lib/usePushHealth.ts.

export type PushPermission = 'default' | 'granted' | 'denied';

/** What this browser remembers about itself (lib/push.ts keeps it in localStorage). */
export interface PushRecordFacts {
  /** It was subscribed on purpose and has not been unsubscribed since. */
  subscribed: boolean;
  /** "Not on this device" was chosen on the warning bar. */
  dismissed: boolean;
}

export interface PushHealthFacts {
  /** The browser has service workers, PushManager and Notification. */
  supported: boolean;
  /** Shinobi's service worker answered; without it the browser's subscription cannot be read. */
  workerReady: boolean;
  permission: PushPermission;
  /** The endpoint of the subscription this browser holds now; null when it holds none. */
  browserEndpoint: string | null;
  /** The endpoints the server pushes to. */
  serverEndpoints: readonly string[];
  /** Null when this browser has no record (never subscribed here, or its site data was cleared). */
  record: PushRecordFacts | null;
}

export type PushLostReason =
  /** The browser holds a subscription the server does not have. */
  | 'server-dropped'
  /** It was subscribed, and the permission to notify is no longer granted. */
  | 'permission-revoked'
  /**
   * No record and no subscription, yet the permission is granted: the site
   * data was cleared, or the subscription was lost before records were kept.
   */
  | 'data-cleared'
  /** The browser dropped its subscription and subscribing again automatically failed. */
  | 'restore-failed';

export type PushHealthDecision =
  /** Receiving, or never meant to: show nothing. `adopt`: write the record for a subscription made before records existed. */
  | { kind: 'ok'; adopt: boolean }
  /** The browser dropped a subscription it should have, and may subscribe again without asking. */
  | { kind: 'restore' }
  | { kind: 'lost'; reason: Exclude<PushLostReason, 'restore-failed'> };

const OK: PushHealthDecision = { kind: 'ok', adopt: false };

export function decidePushHealth(facts: PushHealthFacts): PushHealthDecision {
  // Nothing can be known or done here: stay silent.
  if (!facts.supported || !facts.workerReady) return OK;
  // "Not on this device" holds until this browser is subscribed again on purpose.
  if (facts.record?.dismissed) return OK;

  if (facts.browserEndpoint !== null) {
    if (!facts.serverEndpoints.includes(facts.browserEndpoint)) return { kind: 'lost', reason: 'server-dropped' };
    // Subscribed on both sides. A subscription older than the record (or one
    // whose record was lost) is written down now, so a later loss is noticed
    // as a loss and repaired.
    return { kind: 'ok', adopt: !facts.record?.subscribed };
  }

  // The browser holds no subscription.
  if (facts.record?.subscribed) {
    // It should have one. While the permission stands, subscribing again needs no prompt.
    return facts.permission === 'granted' ? { kind: 'restore' } : { kind: 'lost', reason: 'permission-revoked' };
  }
  // No record at all, but the permission to notify survived: this browser was
  // subscribed and then lost its site data. (An explicit unsubscribe leaves a
  // record that says so, and is not a loss.)
  if (facts.record === null && facts.permission === 'granted') return { kind: 'lost', reason: 'data-cleared' };
  return OK;
}

/** Why the device is not receiving, in plain words, for the warning bar. */
export function pushLostExplanation(reason: PushLostReason, permission: PushPermission): string {
  switch (reason) {
    case 'server-dropped':
      return 'The server no longer has this browser’s subscription, so nothing is sent here.';
    case 'permission-revoked':
      return permission === 'denied'
        ? 'Notifications are now blocked for this site in the browser’s settings. Allow them there, then subscribe again.'
        : 'The browser has withdrawn the permission to show notifications. Subscribing again asks for it.';
    case 'data-cleared':
      return 'This browser is allowed to show notifications but holds no subscription any more: the browser dropped it, or its site data was cleared.';
    case 'restore-failed':
      return 'The browser dropped its subscription and it could not be switched back on automatically.';
  }
}
