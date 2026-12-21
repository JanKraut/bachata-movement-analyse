import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Relative Basis, damit die App aus jedem Unterordner (z. B. GitHub Pages) läuft.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    // Zwei Seiten: Analyse (index.html) und Übungsseite (practice.html)
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        practice: resolve(import.meta.dirname, 'practice.html'),
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
