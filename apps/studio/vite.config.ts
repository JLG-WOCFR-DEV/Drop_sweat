import { defineConfig, type Plugin } from 'vite';
import { createReadStream, statSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

/** `/repo/<chemin>` : fichiers du dépôt en lecture (serveur de développement ; scène glb du Studio, captures) */
function repoFiles(): Plugin {
  const repo = resolve(__dirname, '../..');
  return {
    name: 'drop-sweat-repo-files',
    configureServer(server) {
      server.middlewares.use('/repo', (req, res, next) => {
        const path = resolve(repo, decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, ''));
        const rel = relative(repo, path);
        if (rel.startsWith('..') || isAbsolute(rel) || !/\.(glb|gltf|bin|dsweat|png|jpg)$/i.test(path)) return next();
        try {
          const st = statSync(path);
          res.setHeader('Content-Length', st.size);
          res.setHeader('Content-Type', path.endsWith('.glb') ? 'model/gltf-binary' : 'application/octet-stream');
          createReadStream(path).pipe(res);
        } catch { res.statusCode = 404; res.end(); }
      });
    },
  };
}

export default defineConfig({
  plugins: [repoFiles()],
  server: { fs: { allow: ['../..'] } },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
