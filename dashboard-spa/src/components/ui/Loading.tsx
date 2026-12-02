import { clsx } from 'clsx';

/** The one loading line, wherever something is being fetched. */
export function Loading({ className }: { className?: string }) {
  return (
    <div role="status" className={clsx('text-text-muted text-sm', className)}>
      Loading…
    </div>
  );
}
