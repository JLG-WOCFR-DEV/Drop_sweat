import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    // load.html : banc de charge (lot 6.3e, tools/dist-check/run-load.mjs) ; cycles.html : cycles et contrôles (lot 6.3f,
    // tools/dist-check/run-cycles.mjs) ; material.html : aspect de l'hôte à humidité nulle (run-material.mjs) ;
    // film.html : films côte à côte avec Unreal (jalon 6.7, tools/film/film.mjs)
    rolldownOptions: { input: { index: 'index.html', load: 'load.html', cycles: 'cycles.html', material: 'material.html', film: 'film.html' } },
  },
});
