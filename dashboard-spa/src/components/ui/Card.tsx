import { clsx } from 'clsx';
import type { HTMLAttributes } from 'react';

export function Card({ children, className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={clsx('bg-panel border border-border rounded-md', className)}
      {...rest}
    >
      {children}
    </div>
  );
}
