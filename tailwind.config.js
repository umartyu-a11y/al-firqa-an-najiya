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
        sans: ['Montserrat', 'Manrope', 'Inter', 'sans-serif'],
        display: ['Montserrat', 'Manrope', 'Gilroy ExtraBold', 'TT Hoves Pro Bold', 'sans-serif'],
        arabic: ['IBM Plex Sans Arabic', 'Cairo', 'Noto Naskh Arabic', 'Amiri', 'serif'],
        naskh: ['Noto Naskh Arabic', 'Amiri', 'Aref Ruqaa', 'serif'],
        script: ['Great Vibes', 'Pinyon Script', 'Monotype Corsiva', 'Bickham Script Pro', 'Caveat', 'cursive']
      }
    }
  },
  plugins: []
};
