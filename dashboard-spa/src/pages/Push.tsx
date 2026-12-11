import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { Bell, BellOff, AlertCircle, CheckCircle2, Send, Trash2 } from 'lucide-react';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Loading } from '../components/ui/Loading';
import { deletePushSubscription, errorMessage, listPushSubscriptions, sendTestPush, type PushSubscriptionRow } from '../lib/api';
import { subscriptionLabel } from '../lib/device';
import { formatDateTime, parseServerTime, timeSince, truncate } from '../lib/format';
import { PUSH_CHANGED, getPushState, isPushSupported, pushPermission, subscribeThisDevice, unsubscribeThisDevice } from '../lib/push';
import { CONFIRM_SECONDS, waitForDevices } from '../lib/push-test';
import { showToast, toastError } from '../lib/toast';

/** A device that took this many pushes without confirming one, for this long, is probably not showing them. */
const UNCONFIRMED_COUNT = 3;
const UNCONFIRMED_MS = 6 * 60 * 60 * 1000;

type State =
  | { kind: 'loading' }
  | {
      kind: 'ready';
      subscriptions: PushSubscriptionRow[];
      selfEndpoint: string | null;
      permission: NotificationPermission;
      supported: boolean;
      /** False when the browser supports push but Shinobi's service worker is not running. */
      workerReady: boolean;
      /** The server's list is shown; what this browser holds is still being asked. */
      checking: boolean;
    }
  | { kind: 'error'; message: string };

export function Push() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  /** A test push was sent and the devices have not all confirmed it yet. */
  const [waiting, setWaiting] = useState(false);

  const load = useCallback(async () => {
    try {
      const subs = await listPushSubscriptions();
      if (isPushSupported()) {
        // The server's devices are known now; the worker can take seconds to
        // answer (or never does), and the list must not wait for it.
        const permission = pushPermission();
        setState((cur) =>
          cur.kind === 'ready'
            ? { ...cur, subscriptions: subs, permission }
            : { kind: 'ready', subscriptions: subs, selfEndpoint: null, permission, supported: true, workerReady: false, checking: true },
        );
      }
      const push = await getPushState();
      setState({
        kind: 'ready',
        subscriptions: subs,
        selfEndpoint: push.endpoint,
        permission: push.permission,
        supported: push.supported,
        workerReady: push.workerReady,
        checking: false,
      });
    } catch (e) {
      setState({ kind: 'error', message: errorMessage(e) });
    }
  }, []);

  // False once the page was left: a test push that is still waiting stops there.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // True while this page itself subscribes or unsubscribes: it reloads the list when it is done.
  const ownChange = useRef(false);

  useEffect(() => {
    void load();
    // Reload when the subscription changed elsewhere: the shell's health check
    // switched this device back on by itself.
    const onChanged = () => {
      if (!ownChange.current) void load();
    };
    window.addEventListener(PUSH_CHANGED, onChanged);
    return () => window.removeEventListener(PUSH_CHANGED, onChanged);
  }, [load]);

  async function subscribe() {
    if (state.kind !== 'ready') return;
    setBusy(true);
    ownChange.current = true;
    try {
      // The first thing awaited: the permission prompt needs to come straight from the click.
      await subscribeThisDevice(state.subscriptions.map((s) => s.endpoint));
      showToast('ok', 'This device is subscribed. Use “Test push” to try it.');
      await load();
    } catch (e) {
      toastError('Could not subscribe this device', e);
    } finally {
      ownChange.current = false;
      setBusy(false);
    }
  }

  async function unsubscribe() {
    setBusy(true);
    ownChange.current = true;
    try {
      await unsubscribeThisDevice(state.kind === 'ready' ? state.subscriptions : undefined);
      showToast('ok', 'This device is unsubscribed.');
      await load();
    } catch (e) {
      toastError('Could not unsubscribe this device', e);
    } finally {
      ownChange.current = false;
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    try {
      const result = await sendTestPush();
      const dropped = result.pruned_endpoints.length;
      // "Accepted", not "shown": the push service took the message. The device
      // confirms a few seconds later that it showed it.
      showToast(
        result.failed === 0 ? 'ok' : 'err',
        `The push service accepted the test for ${result.succeeded} of ${result.total} device${result.total === 1 ? '' : 's'}.` +
          (result.failed > 0 ? ` ${result.failed} failed.` : '') +
          (dropped > 0 ? ` ${dropped} expired subscription${dropped === 1 ? ' was' : 's were'} removed.` : ''),
      );
      await load();
      if (result.succeeded > 0) void confirmTest();
    } catch (e) {
      toastError('Could not send the test push', e);
    } finally {
      setBusy(false);
    }
  }

  /** Follow a sent test until the devices have confirmed it, and say how it went. */
  async function confirmTest() {
    setWaiting(true);
    const outcome = await waitForDevices({
      list: listPushSubscriptions,
      onRows: (rows) => setState((cur) => (cur.kind === 'ready' ? { ...cur, subscriptions: rows } : cur)),
      isCurrent: () => mounted.current,
    });
    setWaiting(false);
    if (outcome === null) return;
    const { shown, missing, unreported } = outcome;
    const confirming = shown + missing;
    // No device can confirm: "accepted" above is all there is to say.
    if (confirming === 0) return;
    showToast(
      missing === 0 ? 'ok' : 'err',
      `The test was shown on ${shown} of ${confirming} device${confirming === 1 ? '' : 's'}.` +
        (missing > 0 ? ` ${missing} did not confirm it within ${CONFIRM_SECONDS} seconds: it may still arrive.` : '') +
        (unreported > 0 ? ` ${unreported} more show${unreported === 1 ? 's' : ''} it without confirming.` : ''),
    );
  }

  async function removeSubscription(sub: PushSubscriptionRow, label: string, isThisDevice: boolean) {
    if (!window.confirm(`Remove ${label}? It stops receiving notifications until it subscribes again.`)) return;
    if (isThisDevice) {
      // Also ends the browser's own subscription, not just the server's copy.
      await unsubscribe();
      return;
    }
    setBusy(true);
    try {
      await deletePushSubscription(sub.id);
      showToast('ok', `${label} removed.`);
      await load();
    } catch (e) {
      toastError('Could not remove the device', e);
    } finally {
      setBusy(false);
    }
  }

  if (state.kind === 'loading') return <Loading />;
  if (state.kind === 'error') {
    return (
      <div className="max-w-3xl">
        <div className="text-danger text-sm mb-3 break-words" role="alert">Could not load the push settings: {state.message}</div>
        <Button variant="primary" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }

  const { subscriptions, selfEndpoint, permission, supported, workerReady, checking } = state;
  // Subscribed means the server holds this browser's endpoint. The browser
  // alone saying so is not enough: the server may have dropped it, and then
  // no push arrives.
  const selfSubscribed = selfEndpoint !== null && subscriptions.some((s) => s.endpoint === selfEndpoint);
  const lostOnServer = selfEndpoint !== null && !selfSubscribed;

  return (
    <div className="max-w-3xl">
      <header className="border-b border-border pb-3 mb-6">
        <h1 className="text-2xl text-text flex items-center gap-2"><Bell className="w-6 h-6 text-accent" /> Push notifications</h1>
        <p className="text-text-muted text-xs mt-1">
          Subscribe this device to get what Shinobi sends: approval requests from agents (answer with the buttons on the
          notification), “task done” and “agent blocked” signals, the morning brief, backup alerts, reminders and anything
          your plugins send. Every notification is also kept in the <Link to="/inbox" className="text-accent hover:underline">Inbox</Link>.
        </p>
      </header>

      <section className="bg-panel border border-border rounded-lg p-5 mb-6">
        <h2 className="text-sm text-text mb-3">This device</h2>
        {!supported ? (
          <div className="text-warning text-sm flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span>This browser does not support push notifications. Try Chrome, Firefox or Edge on a computer, or Safari 16.4+ with Shinobi added to the Home Screen on iOS.</span>
          </div>
        ) : checking ? (
          <div role="status" className="text-text-muted text-sm">Checking this browser…</div>
        ) : !workerReady ? (
          <div className="text-warning text-sm flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span>
              Shinobi’s background worker is not running in this browser, so this device cannot receive notifications. Reload the
              page and open this screen again. If it stays this way, the browser is not letting the app keep its files: a private
              window, storage that is full, or site data that is blocked.
            </span>
          </div>
        ) : permission === 'denied' ? (
          <div className="text-danger text-sm flex items-start gap-2">
            <BellOff className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span>Notifications are blocked for this site. Allow them in the browser’s site settings, then reload.</span>
          </div>
        ) : (
          <>
            {selfSubscribed ? (
              <div className="text-sm text-success flex items-start gap-2 mb-3">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>This device is subscribed: it is in the list below, marked “this device”.</span>
              </div>
            ) : (
              // Said loudly: a device missing from the server's list receives
              // nothing, however many other devices the list shows.
              <div className="mb-3 px-3 py-2 rounded border border-warning/50 bg-warning/10 text-sm flex items-start gap-2" role="alert">
                <AlertCircle className="w-4 h-4 mt-0.5 text-warning flex-shrink-0" />
                <span className="min-w-0">
                  <strong className="text-text">This device is not in the server’s list, so it receives no notifications.</strong>{' '}
                  {lostOnServer
                    ? 'The browser still holds an old subscription that the server no longer has. Subscribe again to replace it.'
                    : subscriptions.length > 0
                      ? 'The devices listed below are other browsers or earlier installs of the app. Subscribe this one.'
                      : 'Subscribe it to start receiving them.'}
                </span>
              </div>
            )}
            <div className="flex flex-wrap gap-2 items-center">
              {selfSubscribed ? (
                <Button variant="default" onClick={() => void unsubscribe()} disabled={busy}>
                  <BellOff className="w-4 h-4 mr-1 inline" /> Unsubscribe
                </Button>
              ) : (
                <Button variant="primary" onClick={() => void subscribe()} disabled={busy}>
                  <Bell className="w-4 h-4 mr-1 inline" /> Subscribe this device
                </Button>
              )}
            </div>
            <p className="text-xs text-text-muted mt-3">
              Notification permission in this browser: {permission === 'granted' ? 'granted' : 'not asked yet (subscribing asks for it)'}.
            </p>
          </>
        )}
      </section>

      <section>
        <div className="flex flex-wrap items-center gap-2 mb-1">
          <h2 className="text-sm text-text flex-1">All subscribed devices ({subscriptions.length})</h2>
          <Button
            size="sm"
            variant="default"
            onClick={() => void test()}
            disabled={busy || waiting || subscriptions.length === 0}
            title={subscriptions.length === 0 ? 'No device is subscribed yet' : 'Send a test notification to every subscribed device'}
          >
            <Send className="w-3.5 h-3.5 mr-1 inline" /> {waiting ? 'Waiting for the device…' : 'Test push'}
          </Button>
        </div>
        <p className="text-xs text-text-muted mb-1">
          “Accepted” means the push service took the notification from Shinobi. That is not yet delivery: the push service
          never reports whether the device showed it. A device running this version of the app confirms each notification
          it shows, which is the “Last shown on the device” time below. An iPhone or iPad shows notifications by itself and
          confirms none.
        </p>
        <p className="text-xs text-text-muted mb-3">
          A test that is accepted but does not appear on a device means the device is holding it back (notification permission,
          focus or battery mode), or the entry belongs to an old install of the app: remove that entry and subscribe again on
          the device.
        </p>
        {subscriptions.length === 0 ? (
          <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
            No devices subscribed yet.
          </div>
        ) : (
          <div className="space-y-2">
            {subscriptions.map((s) => {
              const label = subscriptionLabel(s.device_label, s.user_agent);
              const isThisDevice = s.endpoint === selfEndpoint;
              // The latest try the push service accepted. A server that does
              // not record it leaves the field out: the latest try then stands
              // in for it when that try was accepted, and when it failed the
              // time of the last accepted one is simply not known (undefined).
              const lastAccepted = s.last_success_at !== undefined ? s.last_success_at : s.last_error ? undefined : s.last_sent_at;
              // Several pushes accepted, none confirmed, for hours: the device
              // is very likely not showing them (an old install, or a browser
              // that dropped its subscription).
              const unconfirmedSince = parseServerTime(s.unconfirmed_since);
              const unconfirmed =
                typeof s.unconfirmed_count === 'number' &&
                s.unconfirmed_count >= UNCONFIRMED_COUNT &&
                unconfirmedSince !== null &&
                Date.now() - unconfirmedSince.getTime() > UNCONFIRMED_MS
                  ? s.unconfirmed_count
                  : null;
              return (
                <div
                  key={s.id}
                  className={clsx(
                    'bg-panel border rounded p-3 flex items-start justify-between gap-3',
                    isThisDevice ? 'border-success/60' : 'border-border',
                  )}
                >
                  <div className="text-xs flex-1 min-w-0">
                    <div className="text-sm text-text font-medium flex flex-wrap items-center gap-x-2">
                      <span className="min-w-0 break-words">{label}</span>
                      {isThisDevice && <Badge className="bg-success text-bg">this device</Badge>}
                    </div>
                    <div className="mt-2 space-y-1 break-words">
                      <div>
                        <span className="text-text-muted">Subscribed:</span>{' '}
                        <span className="text-text">{formatDateTime(s.created_at)}</span>{' '}
                        <span className="text-text-muted">({timeSince(s.created_at)})</span>
                      </div>
                      {lastAccepted !== undefined && (
                        <div>
                          <span className="text-text-muted">Last accepted by the push service:</span>{' '}
                          {lastAccepted ? (
                            <>
                              <span className="text-text">{formatDateTime(lastAccepted)}</span>{' '}
                              <span className="text-text-muted">({timeSince(lastAccepted)})</span>
                            </>
                          ) : (
                            <span className="text-text">never</span>
                          )}
                        </div>
                      )}
                      {s.last_error && (
                        <div className="text-danger">
                          Latest try failed{s.last_sent_at ? ` ${formatDateTime(s.last_sent_at)}` : ''}: {truncate(s.last_error, 300)}
                        </div>
                      )}
                      {s.declarative_origin && (
                        <div className="text-text-muted">Shows notifications by itself, so it does not confirm them.</div>
                      )}
                      {/* Left out on a server that does not record what devices confirm. */}
                      {s.last_shown_at !== undefined && !s.declarative_origin && (
                        <div>
                          <span className="text-text-muted">Last shown on the device:</span>{' '}
                          {s.last_shown_at ? (
                            <>
                              <span className="text-text">{formatDateTime(s.last_shown_at)}</span>{' '}
                              <span className="text-text-muted">({timeSince(s.last_shown_at)})</span>
                            </>
                          ) : (
                            <span className="text-text">not confirmed yet</span>
                          )}
                        </div>
                      )}
                      {unconfirmed !== null && (
                        <div className="text-warning">
                          Accepted the last {unconfirmed.toLocaleString()} notifications but did not confirm showing any (since{' '}
                          {formatDateTime(s.unconfirmed_since)}). If this is an old install, remove it; otherwise open Shinobi on that
                          device.
                        </div>
                      )}
                      <div className="text-text-subtle font-mono break-all">{truncate(s.endpoint, 80)}</div>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    onClick={() => void removeSubscription(s, label, isThisDevice)}
                    disabled={busy}
                    aria-label={`Remove ${label}`}
                    title="Remove this device"
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
