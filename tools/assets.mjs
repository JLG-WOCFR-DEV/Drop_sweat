// Ressources de démonstration absentes de Git (jalon 6.7) : à lancer une fois après un clone, avant unreal/build.ps1 -Content,
// les contrôles de tools/dist-check et la scène glb du Studio. Sorties déterministes, 5 à 8 min.
//   pnpm assets
import { spawn } from 'node:child_process';

const run = (cmd) => new Promise((done, fail) => {
  const t0 = Date.now();
  let text = '';
  const p = spawn(cmd, { cwd: import.meta.dirname, shell: true });
  p.stdout.on('data', (d) => { text += d; });
  p.stderr.on('data', (d) => { text += d; });
  p.on('exit', (code) => {
    if (code) { fail(new Error(`${cmd} : code ${code}\n${text}`)); return; }
    console.log(`${cmd} : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    done();
  });
});

await Promise.all(['pnpm --filter example-minimal assets', 'pnpm -w plant', 'pnpm -w envmap', 'pnpm -w character', 'pnpm -w film:assets'].map(run));
await Promise.all(['pnpm -w character --anim', 'pnpm -w character --uv', 'pnpm -w character --mask'].map(run)); // variantes du même personnage
