import { BellOff } from 'lucide-react';
import { Button } from './ui/Button';
import type { PushHealthView } from '../lib/usePushHealth';

/**
 * A slim bar across the top of the main area while this device should be
 * receiving notifications and is not. It stays until the device is subscribed
 * again or "Not on this device" is chosen: a notification that silently stops
 * arriving is otherwise noticed only when something important was missed.
 */
export function PushHealthBar({ health }: { health: PushHealthView }) {
  if (health.kind !== 'lost') return null;
  return (
    <div
      role="alert"
      className="border-b border-warning/50 bg-warning/10 text-sm py-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] md:px-8 flex flex-wrap items-center gap-x-3 gap-y-2"
    >
      <BellOff className="w-4 h-4 text-warning flex-shrink-0" />
      <span className="flex-1 min-w-[12rem] break-words">
        <strong className="text-text">This device is not receiving Shinobi’s notifications.</strong>{' '}
        <span className="text-text-muted">{health.explanation}</span>
      </span>
      <span className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={health.busy} onClick={health.subscribeAgain}>
          {health.busy ? 'Subscribing…' : 'Subscribe again'}
        </Button>
        <Button size="sm" variant="default" disabled={health.busy} onClick={health.dismiss}>
          Not on this device
        </Button>
      </span>
    </div>
  );
}
