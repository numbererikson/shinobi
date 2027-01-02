import { useId } from 'react';

/** 忍 drawn as strokes in a 100×100 box (刃 over 心), the same as the app icon (public/icon-192.svg). */
const GLYPH = [
  'M27 15 H71 V43 L63 39',
  'M51 21 Q47 39 25 49',
  'M31 27 L38 34',
  'M20 64 L13 79',
  'M33 58 L35 82 Q36 90 46 90 H66 L73 80',
  'M49 59 L56 70',
  'M73 59 L84 73',
];

/**
 * The Shinobi mark: the hexagon with 忍, in the colours of the theme in use
 * (the app icon is the same drawing in the Shinobi theme's green).
 */
export function Logo({ className }: { className?: string }) {
  const id = `logo-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="rgb(var(--c-text))" />
          <stop offset=".45" stopColor="rgb(var(--c-accent))" />
          <stop offset="1" stopColor="rgb(var(--c-accent-2))" />
        </linearGradient>
      </defs>
      <polygon points="50,2 92,26 92,74 50,98 8,74 8,26" fill={`url(#${id})`} />
      <g transform="translate(19 18) scale(0.62)" fill="none" stroke="rgb(var(--c-bg))" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
        {GLYPH.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}
