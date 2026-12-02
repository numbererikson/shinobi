import { listSilentSubscriptions, type PushSubscriptionRow } from '../../models/push_subscriptions.js';

/**
 * Devices that are sent notifications and show none of them.
 *
 * A push service goes on accepting pushes for a subscription the browser
 * dropped, so nothing fails and nothing arrives. The device cannot be told by
 * a push, which is the thing that does not reach it: the sentence below goes
 * wherever else the owner looks (system_status, the morning brief on other
 * devices, the start of a Claude Code session).
 */
export function describeSilentDevice(s: PushSubscriptionRow): string {
  const name = s.device_label ? `"${s.device_label}"` : `#${s.id}`;
  const what = `Device ${name} was sent ${s.unconfirmed_count} notifications since ${s.unconfirmed_since} UTC and confirmed showing none of them.`;
  // A device confirms through the dashboard's own service worker, which a
  // browser replaces only after the dashboard was opened (or some time after
  // an upgrade). One that never confirmed may simply not have it yet.
  return s.last_shown_at === null
    ? `${what} It has never confirmed one: open Shinobi on that device once (a device starts confirming after that), or remove the entry on the Push page if it is an old install.`
    : `${what} It last confirmed one on ${s.last_shown_at} UTC: open Shinobi on that device (it repairs or reports its subscription), or remove the entry on the Push page if it is no longer in use.`;
}

export function silentDevices(now: Date = new Date()): PushSubscriptionRow[] {
  return listSilentSubscriptions(now);
}
