import { useCallback, useEffect, useState } from 'react';
import { errorMessage, listPushSubscriptions } from './api';
import {
  PUSH_CHANGED,
  adoptThisDevice,
  dismissPushOnThisDevice,
  expectedDeclarativeOrigin,
  getPushState,
  pushPermission,
  readPushRecord,
  subscribeThisDevice,
} from './push';
import { decidePushHealth, pushLostExplanation, type PushLostReason } from './push-health';
import { showToast, toastError } from './toast';

type Health =
  /** Receiving, or never meant to: nothing is shown. */
  | { kind: 'ok' }
  /** The browser had dropped its subscription; it was switched back on without asking. */
  | { kind: 'restored' }
  /** This browser should be receiving and is not. `detail`: what went wrong while repairing it. */
  | { kind: 'lost'; reason: PushLostReason; serverEndpoints: string[]; detail?: string };

const OK: Health = { kind: 'ok' };

/** Compare this browser with the server's list, and repair what can be repaired without asking. */
async function checkPushHealth(): Promise<Health> {
  try {
    const push = await getPushState();
    if (!push.supported || !push.workerReady) return OK;
    const record = readPushRecord();
    // A browser that holds no subscription, has no record and was never given
    // the permission was never subscribed: there is nothing to compare, and
    // the server is not asked.
    if (push.endpoint === null && record === null && push.permission !== 'granted') return OK;
    const rows = await listPushSubscriptions();
    const serverEndpoints = rows.map((row) => row.endpoint);
    const decision = decidePushHealth({
      supported: push.supported,
      workerReady: push.workerReady,
      permission: push.permission,
      browserEndpoint: push.endpoint,
      serverEndpoints,
      record,
    });

    if (decision.kind === 'restore') {
      try {
        await subscribeThisDevice(serverEndpoints);
        showToast('ok', 'Notifications were switched back on for this device: the browser had dropped its subscription.');
        return { kind: 'restored' };
      } catch (e) {
        return { kind: 'lost', reason: 'restore-failed', serverEndpoints, detail: errorMessage(e) };
      }
    }
    if (decision.kind === 'lost') return { kind: 'lost', reason: decision.reason, serverEndpoints };

    // Fine on both sides. Write the record for a subscription older than it,
    // and bring the server's entry up to date: this browser's device id, so
    // that the next re-subscribe replaces that entry instead of adding one,
    // and whether this browser shows a push by itself.
    const ownRow = rows.find((row) => row.endpoint === push.endpoint);
    const serverLacksId = ownRow !== undefined && ownRow.device_id !== undefined && ownRow.device_id !== record?.deviceId;
    const serverSendsOtherwise =
      ownRow !== undefined && ownRow.declarative_origin !== undefined && ownRow.declarative_origin !== expectedDeclarativeOrigin();
    // Not after "Not on this device": that choice stands until the user subscribes again.
    if (!record?.dismissed && (decision.adopt || serverLacksId || serverSendsOtherwise)) void adoptThisDevice().catch(() => undefined);
    return OK;
  } catch {
    // The check is a convenience: it never gets in the way of the page.
    return OK;
  }
}

// Once per page load, whatever mounts or re-mounts the shell.
let checked: Promise<Health> | null = null;

export interface PushHealthView {
  kind: Health['kind'];
  /** Why this device is not receiving, in plain words. Empty unless `kind` is 'lost'. */
  explanation: string;
  /** A subscribe or dismiss started from the bar is in progress. */
  busy: boolean;
  /** "Subscribe again": call it straight from the click (the permission prompt needs the gesture). */
  subscribeAgain: () => void;
  /** "Not on this device": stop expecting notifications here, for good. */
  dismiss: () => void;
}

/**
 * Notices a device that lost its push subscription, wherever in the dashboard
 * it is opened. Used once, in the shell. `enabled` is false until the shell
 * has loaded (which also means the session is signed in); the check then runs
 * once, in the background.
 */
export function usePushHealth(enabled: boolean): PushHealthView {
  const [health, setHealth] = useState<Health>(OK);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    checked ??= checkPushHealth();
    void checked.then((result) => {
      if (!cancelled) setHealth(result);
    });
    // Subscribing or unsubscribing anywhere (the Push page) settles the matter.
    const onChanged = () => setHealth(OK);
    window.addEventListener(PUSH_CHANGED, onChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(PUSH_CHANGED, onChanged);
    };
  }, [enabled]);

  const subscribeAgain = useCallback(() => {
    if (health.kind !== 'lost') return;
    setBusy(true);
    // Called before anything is awaited: see subscribeThisDevice.
    subscribeThisDevice(health.serverEndpoints)
      .then(() => {
        showToast('ok', 'This device is subscribed again.');
        setHealth(OK);
      })
      .catch((e: unknown) => toastError('Could not subscribe this device', e))
      .finally(() => setBusy(false));
  }, [health]);

  const dismiss = useCallback(() => {
    dismissPushOnThisDevice();
    setHealth(OK);
  }, []);

  let explanation = '';
  if (health.kind === 'lost') {
    explanation = pushLostExplanation(health.reason, pushPermission());
    if (health.detail) explanation += ` (${health.detail})`;
  }
  return { kind: health.kind, explanation, busy, subscribeAgain, dismiss };
}
