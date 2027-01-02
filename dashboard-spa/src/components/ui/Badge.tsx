import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { STATUS_LABEL } from '../../lib/labels';

interface BadgeProps {
  children: ReactNode;
  variant?: 'default' | 'status-todo' | 'status-in_progress' | 'status-done' | 'priority-urgent' | 'priority-high' | 'priority-medium' | 'priority-low';
  className?: string;
}

const variantClass: Record<NonNullable<BadgeProps['variant']>, string> = {
  default: 'text-text-muted bg-text-muted/10 shadow-[inset_0_0_0_1px_rgb(var(--c-text-muted)/0.45)]',
  'status-todo': 'text-text-muted bg-text-muted/10 shadow-[inset_0_0_0_1px_rgb(var(--c-text-muted)/0.45)]',
  'status-in_progress': 'text-accent bg-accent/10 shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.5)]',
  'status-done': 'text-success bg-success/10 shadow-[inset_0_0_0_1px_rgb(var(--c-success)/0.45)]',
  'priority-urgent': 'text-danger bg-danger/10 shadow-[inset_0_0_0_1px_rgb(var(--c-danger)/0.55)]',
  'priority-high': 'text-warning bg-warning/10 shadow-[inset_0_0_0_1px_rgb(var(--c-warning)/0.5)]',
  'priority-medium': 'text-orange bg-orange/10 shadow-[inset_0_0_0_1px_rgb(var(--c-orange)/0.45)]',
  'priority-low': 'text-text-muted bg-text-muted/10 shadow-[inset_0_0_0_1px_rgb(var(--c-text-muted)/0.4)]',
};

/**
 * A className with its own background (`bg-…`) brings its own colours and the
 * variant's are left out: two Tailwind colour classes on one element do not
 * win by their order in the attribute but by their order in the stylesheet,
 * so `bg-warning text-bg` next to the default colours showed grey or
 * unreadable. A className without a background (`mb-2`) keeps the variant's.
 */
export function Badge({ children, variant = 'default', className }: BadgeProps) {
  const ownColours = className !== undefined && /(?:^|\s)bg-/.test(className);
  return (
    <span
      className={clsx(
        'inline-block font-label text-[10px] font-semibold uppercase tracking-[0.18em] px-1.5 py-0.5',
        ownColours ? null : variantClass[variant],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: 'urgent' | 'high' | 'medium' | 'low' }) {
  return <Badge variant={`priority-${priority}`}>{priority}</Badge>;
}

export function StatusBadge({ status }: { status: 'todo' | 'in_progress' | 'done' }) {
  return <Badge variant={`status-${status}`}>{STATUS_LABEL[status] ?? status}</Badge>;
}
