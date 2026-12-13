import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const commit = execSync('git rev-parse --short HEAD', { cwd: root, encoding: 'utf8' }).trim();
const outDir = join(root, 'tools', 'archive', commit);
mkdirSync(outDir, { recursive: true });

const files = [
  'tools/golden/hashes.json',
  'tools/golden/sphere-sweat.dsweat',
  'tools/golden/sphere-sweat-mask.dsweat',
  'tools/golden/sphere-sweat.eval.json',
  'examples/minimal/public/ledge.glb',
  'examples/minimal/public/ledge-storm.dsweat',
  'tools/plant/out/plant.glb',
  'tools/plant/out/plant-leafrain.dsweat',
  'tools/character/out/character.glb',
  'tools/character/out/character-uv.glb',
  'tools/character/out/character-sweat.dsweat',
  'tools/character/out/character-sweat-anim.dsweat',
  'tools/character/out/character-sweat-mask.dsweat',
  'tools/character/out/character-sweat-uv.dsweat',
];

const entries = [];
for (const rel of files) {
  const src = join(root, rel);
  const dstRel = rel.replace(/\//g, '__');
  const dst = join(outDir, dstRel);
  const buf = readFileSync(src);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  copyFileSync(src, dst);
  entries.push({ source: rel, archived: dstRel, bytes: statSync(src).size, sha256 });
}

const pkgThree = JSON.parse(readFileSync(join(root, 'packages/three/package.json'), 'utf8'));
const manifest = {
  createdAt: new Date().toISOString(),
  gitCommit: commit,
  versions: {
    node: process.version,
    pnpm: execSync('pnpm -v', { cwd: root, encoding: 'utf8' }).trim(),
    cargo: execSync('cargo --version', { cwd: root, encoding: 'utf8' }).trim(),
    dropSweatThree: pkgThree.version,
    threePeer: pkgThree.peerDependencies.three,
    unrealEngine: 'UE 5.9 (H:\\Unreal_Engine_5.8\\UE_5.9)',
  },
  commands: {
    golden: 'pnpm golden',
    plant: 'pnpm plant',
    character: 'pnpm character',
    exampleAssets: 'pnpm --filter example-minimal assets',
    unrealContent: 'powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Build -Content -Test',
  },
  files: entries,
};

const manifestPath = join(outDir, 'MANIFEST.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`Archived ${entries.length} files to ${outDir}`);
for (const e of entries) console.log(`  ${e.sha256.slice(0, 12)}  ${String(e.bytes).padStart(9)}  ${e.source}`);
