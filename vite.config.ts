import { defineConfig } from 'vite';

// Relative Basis, damit die App aus jedem Unterordner (z. B. GitHub Pages) läuft.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
