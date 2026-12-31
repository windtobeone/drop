/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#eef6ff',
          100: '#d9ebff',
          200: '#bcdbff',
          300: '#8ec5ff',
          400: '#59a5ff',
          500: '#2b7de9',
          600: '#1c64d8',
          700: '#1850b2',
        },
      },
      keyframes: {
        radarPulse: {
          '0%': { transform: 'scale(0.35)', opacity: '0.55' },
          '70%': { opacity: '0.18' },
          '100%': { transform: 'scale(1)', opacity: '0' },
        },
        floatIn: {
          '0%': { opacity: '0', transform: 'translateY(8px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
      },
      animation: {
        'radar-1': 'radarPulse 4.5s cubic-bezier(0.22, 1, 0.36, 1) infinite',
        'radar-2': 'radarPulse 4.5s cubic-bezier(0.22, 1, 0.36, 1) 1.5s infinite',
        'radar-3': 'radarPulse 4.5s cubic-bezier(0.22, 1, 0.36, 1) 3s infinite',
        'float-in': 'floatIn 0.25s ease-out forwards',
      },
    },
  },
  plugins: [],
};

