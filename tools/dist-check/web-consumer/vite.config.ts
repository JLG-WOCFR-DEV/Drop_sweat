import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    // load.html : banc de charge (lot 6.3e, tools/dist-check/run-load.mjs)
    rolldownOptions: { input: { index: 'index.html', load: 'load.html' } },
  },
});
