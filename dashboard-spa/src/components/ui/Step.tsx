import type { ReactNode } from 'react';

/** One numbered step of a "How it works" list (an <ol>). */
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="w-6 h-6 flex-shrink-0 rounded-full bg-accent/20 text-accent text-xs font-medium flex items-center justify-center" aria-hidden="true">
        {n}
      </span>
      <div className="min-w-0">
        <div className="text-sm text-text font-medium">{title}</div>
        <div className="text-sm text-text-muted mt-0.5">{children}</div>
      </div>
    </li>
  );
}
