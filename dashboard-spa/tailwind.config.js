/** @type {import('tailwindcss').Config} */

// Palette colours are CSS variables (space-separated RGB channels, defined in
// src/index.css) so a plugin page can switch to a named theme preset by
// redefining them on its own subtree. `<alpha-value>` keeps `bg-bg/95` etc.
const v = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: v('bg'),
        panel: v('panel'),
        'panel-2': v('panel-2'),
        border: v('border'),
        'border-2': v('border-2'),
        text: v('text'),
        'text-muted': v('text-muted'),
        // Small informative text: at least 4.5:1 on bg, panel and panel-2.
        'text-subtle': v('text-subtle'),
        // Placeholders and disabled controls only: too faint for content.
        'text-dim': v('text-dim'),
        accent: v('accent'),
        'accent-2': v('accent-2'),
        'accent-3': v('accent-3'),
        'success': v('success'),
        'warning': v('warning'),
        'danger': v('danger'),
        'orange': v('orange'),
        // Workspace badges: picked by a hash of the workspace name
        // (src/lib/format.ts). Every colour carries the dark `text-bg` label
        // at 6.6:1 or better.
        ws: {
          1: '#81a1c1',
          2: '#88c0d0',
          3: '#a3be8c',
          4: '#ebcb8b',
          5: '#d08770',
          6: '#b48ead',
        },
      },
      fontFamily: {
        mono: ['Consolas', 'Monaco', 'monospace'],
      },
    },
  },
  plugins: [],
};
