/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: '#F3F0E8',
        card: '#FBF9F2',
        text: '#173D32',
        muted: '#68766D',
        accent: '#B99647',
        darkbg: '#0F1A14',
        darkcard: '#15221A',
        darktext: '#F1EEE5',
        darkmuted: '#ABB3A9',
        darkaccent: '#D9BC69'
      },
      fontFamily: {
        sans: ['Montserrat', 'sans-serif'],
        display: ['Montserrat', 'sans-serif'],
        arabic: ['Amiri', 'serif'],
        script: ['Caveat', 'cursive']
      }
    }
  },
  plugins: []
};
