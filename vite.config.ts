import { defineConfig } from 'vite';

// Bundles the app, three.js included, into one classic script, dist/main.js, which index.html
// loads with a plain <script> tag, so the page also runs when opened straight from disk.
export default defineConfig({
  build: {
    lib: {
      entry: 'src/main.ts',
      name: 'orbitHunter',
      formats: ['iife'],
      fileName: () => 'main.js',
    },
  },
});
