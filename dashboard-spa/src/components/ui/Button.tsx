import { clsx } from 'clsx';
import { forwardRef, type ButtonHTMLAttributes } from 'react';

type ButtonVariant = 'default' | 'primary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variantClass: Record<ButtonVariant, string> = {
  default: 'text-accent bg-accent/10 shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.45)] hover:bg-accent/20',
  primary: 'text-bg font-bold bg-gradient-to-b from-text to-accent shadow-[0_0_18px_rgb(var(--c-accent)/0.45)] hover:brightness-110',
  ghost: 'bg-transparent text-text-muted hover:text-accent hover:bg-accent/5',
  danger: 'text-danger bg-danger/10 shadow-[inset_0_0_0_1px_rgb(var(--c-danger)/0.55)] hover:bg-danger/20',
};

const sizeClass: Record<ButtonSize, string> = {
  sm: 'text-[11px] px-2.5 py-1',
  md: 'text-xs px-3.5 py-2',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'default', size = 'md', className, ...rest }, ref) => (
    <button
      ref={ref}
      className={clsx(
        'hud-cut font-label uppercase tracking-[0.16em] font-semibold transition-[filter,background-color,color] cursor-pointer disabled:opacity-50 disabled:cursor-wait',
        variantClass[variant],
        sizeClass[size],
        className,
      )}
      {...rest}
    />
  ),
);

Button.displayName = 'Button';
