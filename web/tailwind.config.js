import higPreset from './tokens/hig-tailwind.preset.js';

/** @type {import('tailwindcss').Config} */
export default {
  presets: [higPreset],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      keyframes: {
        radarPulse: {
          '0%': { transform: 'scale(0.35)', opacity: '0.45' },
          '70%': { opacity: '0.14' },
          '100%': { transform: 'scale(1)', opacity: '0' },
        },
        floatIn: {
          '0%': { opacity: '0', transform: 'translateY(6px) scale(0.99)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
      },
      animation: {
        'radar-1': 'radarPulse 4.5s var(--hig-ease-spring) infinite',
        'radar-2': 'radarPulse 4.5s var(--hig-ease-spring) 1.5s infinite',
        'radar-3': 'radarPulse 4.5s var(--hig-ease-spring) 3s infinite',
        'float-in': 'floatIn var(--hig-duration-base) var(--hig-ease-spring) forwards',
      },
    },
  },
  plugins: [],
};
