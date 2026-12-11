import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { ArrowRight, Inbox as InboxIcon, Trash2 } from 'lucide-react';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Loading } from '../components/ui/Loading';
import { clearNotifications, deleteNotification, errorMessage, listNotifications, markNotificationsRead, type InboxNotification } from '../lib/api';
import { formatDateTime, parseServerTime, sameOriginPath, timeSince } from '../lib/format';
import { toastError } from '../lib/toast';

/** How long an accepted notification may go unconfirmed by every device before the Inbox says so. */
const UNSHOWN_AFTER_MS = 10 * 60 * 1000;

/**
 * "Open" is offered only for a link that stays inside this dashboard. The URL
 * was written by whoever sent the notification (an agent, a plugin), so one
 * that points anywhere else ("//host", "https://…") gets no link at all.
 */
function OpenLink({ url }: { url: string | null }) {
  const target = sameOriginPath(url);
  if (!target || target === '/') return null;
  return (
    <Link to={target} className="text-accent inline-flex items-center gap-1 hover:underline">
      Open <ArrowRight className="w-3 h-3" />
    </Link>
  );
}

/**
 * How far a push got. The server knows only whether each device's push
 * service accepted it, so a push that went nowhere is the one worth marking:
 * that is the entry behind "nothing arrived on my phone".
 */
function Delivery({ notification }: { notification: InboxNotification }) {
  const { devices_total: total, devices_accepted: accepted, devices_shown: shown } = notification;
  if (total === null || total === undefined || accepted === null || accepted === undefined) return null;
  if (total === 0) {
    return (
      <span className="text-warning">
        Not pushed: no device was subscribed (<Link to="/push" className="underline">Push</Link>)
      </span>
    );
  }
  if (accepted === 0) {
    return (
      <span className="text-danger">
        Not accepted for any of {total} device{total === 1 ? '' : 's'} (<Link to="/push" className="underline">Push</Link>)
      </span>
    );
  }
  const sent = `Sent to ${accepted} of ${total} device${total === 1 ? '' : 's'}`;
  // What the devices themselves reported. A server that does not record it
  // leaves the field out, and then only the push services' answer is shown.
  if (shown === undefined) return <span>{sent}</span>;
  // A device that shows notifications by itself (an iPhone) never reports it.
  const unreported = accepted - (notification.devices_confirming ?? accepted);
  if (typeof shown === 'number' && shown > 0) {
    return (
      <span>
        {sent} · shown on {shown}
        {unreported > 0 && ` (${unreported} more do${unreported === 1 ? 'es' : ''} not report it)`}
      </span>
    );
  }
  if (unreported === accepted) return <span>{sent}</span>;
  // Accepted, and no device has confirmed showing it. A device needs a moment
  // (it may be asleep), so a fresh notification is not yet a warning.
  const sentAt = parseServerTime(notification.created_at);
  if (sentAt !== null && Date.now() - sentAt.getTime() > UNSHOWN_AFTER_MS) {
    return <span className="text-warning">{sent} · no device has confirmed showing it</span>;
  }
  return <span>{sent}</span>;
}

/**
 * Every push the server sent (morning brief, backup alerts, reminders, …), so
 * a notification that vanished from the phone can still be read. Tapping a
 * push opens /inbox#n<id>, which scrolls to that entry and marks it.
 */
export function Inbox() {
  const location = useLocation();
  const [items, setItems] = useState<InboxNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const focusId = /^#n(\d+)$/.exec(location.hash)?.[1];
  const scrolledFor = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listNotifications()
      .then((r) => {
        if (cancelled) return;
        setItems(r.notifications);
        setError(null);
        if (r.unread > 0) {
          markNotificationsRead()
            .then(() => window.dispatchEvent(new Event('shinobi:inbox-read')))
            .catch((e: unknown) => toastError('Could not mark the notifications as read', e));
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
    // The hash too: a tapped notification may move an open inbox from one entry
    // to the next without a new location key, and that entry is newer than the list.
  }, [location.key, location.hash]);

  // A notification leaves the list only once the server has deleted it.
  async function remove(id: number) {
    try {
      await deleteNotification(id);
      setItems((cur) => (cur ?? []).filter((n) => n.id !== id));
    } catch (e) {
      toastError('Could not delete the notification', e);
    }
  }

  async function clearAll() {
    if (!window.confirm('Delete every notification in the inbox?')) return;
    setBusy(true);
    try {
      await clearNotifications();
      setItems([]);
      window.dispatchEvent(new Event('shinobi:inbox-read'));
    } catch (e) {
      toastError('Could not clear the inbox', e);
    } finally {
      setBusy(false);
    }
  }

  // Scroll to the notification a push led here for: once per visit, as soon as
  // it is in the list, and not again each time the list changes.
  useEffect(() => {
    if (!items || !focusId) return;
    const visit = `${location.key}:${focusId}`;
    if (scrolledFor.current === visit) return;
    const entry = document.getElementById(`n${focusId}`);
    if (!entry) return;
    scrolledFor.current = visit;
    entry.scrollIntoView({ block: 'center' });
  }, [items, focusId, location.key]);

  return (
    <div className="max-w-3xl">
      <div className="flex items-center gap-2 mb-1">
        <h1 className="text-2xl flex items-center gap-2 flex-1">
          <InboxIcon className="w-6 h-6" /> Inbox
        </h1>
        {items && items.length > 0 && (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void clearAll()}>
            Clear all
          </Button>
        )}
      </div>
      <p className="text-sm text-text-muted mb-6">Every notification Shinobi sent to your devices, newest first.</p>

      {error && <div className="text-danger text-sm break-words" role="alert">Could not load the inbox: {error}</div>}
      {!items && !error && <Loading />}
      {items && items.length === 0 && <div className="text-text-muted text-sm">No notifications yet.</div>}

      <ul className="space-y-3">
        {(items ?? []).map((n) => (
          <li
            key={n.id}
            id={`n${n.id}`}
            className={clsx(
              'bg-panel border rounded-md p-4',
              String(n.id) === focusId ? 'border-accent ring-2 ring-accent' : 'border-border',
            )}
          >
            {String(n.id) === focusId && <Badge className="mb-2">You tapped this notification</Badge>}
            <div className="flex items-baseline gap-2 mb-1">
              <div className="text-sm text-text font-medium flex-1 min-w-0 break-words">
                {n.read_at === null && <span className="inline-block w-2 h-2 rounded-full bg-accent mr-2 align-middle" aria-label="Unread" role="img" />}
                {n.title}
              </div>
              <div className="text-xs text-text-muted flex-shrink-0">
                {timeSince(n.created_at)}
              </div>
              <button
                type="button"
                aria-label="Delete this notification"
                title="Delete"
                onClick={() => void remove(n.id)}
                className="text-text-muted hover:text-danger flex-shrink-0 p-1 -m-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-sm text-text whitespace-pre-wrap break-words">{n.body}</div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-text-muted">
              <span>{formatDateTime(n.created_at)}</span>
              <Delivery notification={n} />
              <OpenLink url={n.url} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
