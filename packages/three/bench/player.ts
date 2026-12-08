// Coût CPU du lecteur (PLAN §5.5, jalon 2.5) : DropSweatPlayer.update sur une boucle bakée.
// Usage : pnpm bench:player [fichier.dsweat]  (défaut : bake sueur 20 s sur la sphère, refait si absent)
import { readFileSync, existsSync } from 'node:fs';
import { BufferGeometry, BufferAttribute, Mesh, MeshStandardMaterial, SkinnedMesh, Skeleton, Bone, Vector3 } from 'three/webgpu';
import { buildProxy, PRESETS } from '../../core/src/index.ts';
import { uvSphere } from '../../core/test/meshes.ts';
import { bakeLoop } from '../../bake/src/index.ts';
import { DropSweatPlayer, parseDropSweat } from '../src/index.ts';

const path = process.argv[2];
const bytes = path && existsSync(path)
  ? new Uint8Array(readFileSync(path))
  : bakeLoop(buildProxy(uvSphere(0.08, 48, 32)), { ...PRESETS.sweat, seed: 7 }, { wetRes: 256 }).bytes;
const asset = parseDropSweat(bytes);
const f = asset.file;
const geo = () => {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from(f.positions), 3));
  g.setIndex(new BufferAttribute(Uint32Array.from(f.indices), 1));
  return g;
};
function bench(name: string, p: DropSweatPlayer, frames = 1200, dt = 1 / 60) {
  for (let i = 0; i < 120; i++) p.update(dt);
  const ms: number[] = [];
  let inst = 0;
  for (let i = 0; i < frames; i++) { const t = performance.now(); p.update(dt); ms.push(performance.now() - t); inst += p.stats.instances; }
  ms.sort((a, b) => a - b);
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  console.log(`${name.padEnd(28)} ${(inst / frames).toFixed(0).padStart(5)} instances  moyenne ${mean.toFixed(3)} ms  médiane ${ms[ms.length >> 1].toFixed(3)} ms  p99 ${ms[Math.floor(ms.length * 0.99)].toFixed(3)} ms`);
}
console.log(`${f.tracks.count} pistes, ${f.keys.count} clés, ${f.arcs.count} arcs, boucle ${asset.meta.loopDuration} s (${asset.meta.loop.kind})`);
for (const [lbl, intensity] of [['statique, intensité 1', 1], ['statique, intensité 0,5', 0.5]] as const) {
  const p = new DropSweatPlayer(asset, new Mesh(geo(), new MeshStandardMaterial()), { lod: { force: 0 } });
  p.intensity = intensity;
  bench(lbl, p);
}
{
  const p = new DropSweatPlayer(asset, new Mesh(geo(), new MeshStandardMaterial()), { lod: { force: 1 } });
  bench('statique, niveau 1', p);
  const q = new DropSweatPlayer(asset, new Mesh(geo(), new MeshStandardMaterial()), { lod: { force: 2 } });
  bench('statique, niveau 2', q);
}
{
  const g = geo(), nV = g.getAttribute('position').count;
  const si = new Uint16Array(nV * 4), sw = new Float32Array(nV * 4);
  const pos = g.getAttribute('position');
  for (let i = 0; i < nV; i++) { const y = pos.getY(i); const w = Math.min(1, Math.max(0, y / 0.16 + 0.5)); si[i * 4] = 0; si[i * 4 + 1] = 1; sw[i * 4] = 1 - w; sw[i * 4 + 1] = w; }
  g.setAttribute('skinIndex', new BufferAttribute(si, 4)); g.setAttribute('skinWeight', new BufferAttribute(sw, 4));
  const b0 = new Bone(), b1 = new Bone(); b0.add(b1); b1.position.y = 0.05;
  const sk = new SkinnedMesh(g, new MeshStandardMaterial()); sk.add(b0); sk.bind(new Skeleton([b0, b1]));
  const p = new DropSweatPlayer(asset, sk, { lod: { force: 0 } });
  let a = 0;
  const upd = p.update.bind(p);
  p.update = (dt: number) => { a += dt; b1.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.sin(a) * 0.4); upd(dt); };
  bench('squelettique (2 os animés)', p);
}
