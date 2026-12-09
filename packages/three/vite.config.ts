// Build de bibliothèque de @drop-sweat/three (jalon 2.6) : un module ES, `three` reste externe (dépendance pair),
// `@drop-sweat/format`, `@drop-sweat/core` et `@drop-sweat/bake` (privés) sont inclus dans le paquet (mode live, étape 4.5).
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'drop-sweat-three.js' },
    rolldownOptions: { external: [/^three(\/.*)?$/] },
  },
});
