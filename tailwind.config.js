/** @type {import('tailwindcss').Config} */
const rgb = (name) => `rgb(var(${name}) / <alpha-value>)`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // ---- Optical Porcelain surfaces --------------------------------
        canvas: rgb('--c-canvas'),
        surface: {
          DEFAULT: rgb('--c-surface'),
          2: rgb('--c-surface-2'),
          3: rgb('--c-surface-3'),
        },
        // ---- Ink (text) --------------------------------------------------
        ink: {
          1: rgb('--c-ink-1'),
          2: rgb('--c-ink-2'),
          3: rgb('--c-ink-3'),
          4: rgb('--c-ink-4'),
        },
        // ---- Hairlines ---------------------------------------------------
        line: {
          DEFAULT: rgb('--c-line'),
          soft: rgb('--c-line-soft'),
          strong: rgb('--c-line-strong'),
        },
        // ---- Brand + semantics -------------------------------------------
        accent: {
          DEFAULT: rgb('--c-accent'),
          hover: rgb('--c-accent-hover'),
          soft: rgb('--c-accent-soft'),
          ink: rgb('--c-accent-ink'),
        },
        positive: {
          DEFAULT: rgb('--c-positive'),
          soft: rgb('--c-positive-soft'),
        },
        warn: {
          DEFAULT: rgb('--c-warn'),
          soft: rgb('--c-warn-soft'),
        },
        danger: {
          DEFAULT: rgb('--c-danger'),
          soft: rgb('--c-danger-soft'),
        },
        info: {
          DEFAULT: rgb('--c-info'),
          soft: rgb('--c-info-soft'),
        },
      },
      fontFamily: {
        sans: [
          'Segoe UI Variable Text',
          'Segoe UI',
          'system-ui',
          '-apple-system',
          'Microsoft YaHei UI',
          'Microsoft YaHei',
          'sans-serif',
        ],
        mono: ['Cascadia Code', 'Consolas', 'ui-monospace', 'monospace'],
      },
      borderRadius: {
        ctl: 'var(--r-ctl)',
        card: 'var(--r-card)',
        panel: 'var(--r-panel)',
        island: 'var(--r-island)',
      },
      boxShadow: {
        e1: 'var(--sh-1)',
        e2: 'var(--sh-2)',
        e3: 'var(--sh-3)',
        glass: 'var(--sh-glass)',
        pop: 'var(--sh-pop)',
        pill: 'var(--sh-pill)',
        inset: 'var(--sh-inset)',
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.22, 1, 0.36, 1)',
        spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        inout: 'cubic-bezier(0.65, 0, 0.35, 1)',
      },
      transitionDuration: {
        120: '120ms',
        200: '200ms',
        320: '320ms',
        520: '520ms',
      },
      keyframes: {
        'pop-in': {
          from: { opacity: '0', transform: 'translate3d(0, 8px, 0) scale(0.96)' },
          to: { opacity: '1', transform: 'translate3d(0, 0, 0) scale(1)' },
        },
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'rise-in': {
          from: { opacity: '0', transform: 'translate3d(0, 14px, 0)' },
          to: { opacity: '1', transform: 'translate3d(0, 0, 0)' },
        },
        breathe: {
          '0%, 100%': { opacity: '0.5', transform: 'scale(1)' },
          '50%': { opacity: '1', transform: 'scale(1.08)' },
        },
      },
      animation: {
        'pop-in': 'pop-in 220ms cubic-bezier(0.22, 1, 0.36, 1) both',
        'fade-in': 'fade-in 180ms cubic-bezier(0.22, 1, 0.36, 1) both',
        'rise-in': 'rise-in 420ms cubic-bezier(0.22, 1, 0.36, 1) both',
        breathe: 'breathe 2.6s cubic-bezier(0.65, 0, 0.35, 1) infinite',
      },
    },
  },
  plugins: [],
};
