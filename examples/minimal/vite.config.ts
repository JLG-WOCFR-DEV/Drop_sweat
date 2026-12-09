// L'exemple consomme le paquet construit (packages/three/dist), pas ses sources : c'est le test du build (jalon 2.6).
import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../../packages/three/dist/drop-sweat-three.js', import.meta.url));
if (!existsSync(dist)) throw new Error('paquet non construit : lancer « pnpm --filter @drop-sweat/three build »');

export default defineConfig({
  resolve: { alias: { '@drop-sweat/three': dist }, dedupe: ['three'] },
  // three/webgpu pèse à lui seul environ 1 Mo minifié
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    // trois pages : le lecteur de boucle (jalon 2.6), le mode live (étape 4.5) et son banc d'essai
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        live: fileURLToPath(new URL('live.html', import.meta.url)),
        demo: fileURLToPath(new URL('demo.html', import.meta.url)),
      },
    },
  },
});
