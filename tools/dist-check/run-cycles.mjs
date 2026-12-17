// Cycles de chargement et contrôles fonctionnels Web (lot 6.3f) : consommateur isolé (paquet @drop-sweat/three
// empaqueté), servi sous /sub/drop-sweat/, Chrome sans fenêtre, WebGPU puis WebGL2. Page cycles.html, window.__cycles.
//   node tools/dist-check/run-cycles.mjs [--cycles 10] [--backends webgpu,webgl2] [--skip-build]
// Sortie : tools/bench/out/cycles-web-<date>.json et .md, verdicts au terminal. Le poste peut être occupé : rien n'est
// chronométré ici, seuls les compteurs de mémoire et l'image comptent.
import { execSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const consumerDir = join(here, 'web-consumer');
const publicDir = join(consumerDir, 'public');
const distDir = join(consumerDir, 'dist');
const outDir = join(root, 'tools', 'bench', 'out');
mkdirSync(outDir, { recursive: true });

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const nCycles = Number(opt('cycles', '10'));
const backends = opt('backends', 'webgpu,webgl2').split(',');

const run = (cmd, cwd) => {
  console.log(`\n> [${cwd}] ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
};
if (!args.includes('--skip-build')) {
  run('pnpm --filter @drop-sweat/three build', root);
  run(`pnpm --filter @drop-sweat/three pack --pack-destination "${consumerDir}"`, root);
  mkdirSync(publicDir, { recursive: true });
  for (const [src, dst] of [
    ['examples/minimal/public/ledge.glb', 'ledge.glb'],
    ['examples/minimal/public/ledge-storm.dsweat', 'ledge-storm.dsweat'],
    ['tools/plant/out/plant.glb', 'plant.glb'],
    ['tools/plant/out/plant-leafrain.dsweat', 'plant-leafrain.dsweat'],
    ['tools/character/out/character.glb', 'character.glb'],
    ['tools/character/out/character-sweat.dsweat', 'character-sweat.dsweat'],
    ['tools/character/out/character-sweat-mask.dsweat', 'character-sweat-mask.dsweat'],
  ]) copyFileSync(join(root, src), join(publicDir, dst));
  // même numéro de version, même nom d'archive : réinstallation forcée
  run('pnpm install --ignore-workspace --force', consumerDir);
  run('pnpm run typecheck', consumerDir);
  run('pnpm run build', consumerDir);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary', '.dsweat': 'application/octet-stream', '.json': 'application/json', '.png': 'image/png' };
const SUBPATH = '/sub/drop-sweat/';
const server = createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (!urlPath.startsWith(SUBPATH)) { res.writeHead(404); res.end('404 outside subpath'); return; }
  const filePath = resolve(distDir, urlPath.slice(SUBPATH.length) || 'index.html');
  if (!filePath.startsWith(distDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) { res.writeHead(404); res.end('404 not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}${SUBPATH}`;

// ramasse-miettes appelable (window.gc) et tas JS non arrondi (performance.memory)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--js-flags=--expose-gc', '--enable-precise-memory-info'],
});
/**
 * Tas JS d'après un instantané (CDP) : objets du programme d'un côté, code compilé et entrées internes du navigateur
 * (mesures de chargement des fichiers, etc.) de l'autre. Le tas brut grandit au fil des optimisations du compilateur.
 */
async function heapSplit(cdp) {
  const chunks = [];
  const onChunk = (e) => chunks.push(e.chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  const h = JSON.parse(chunks.join(''));
  const f = h.snapshot.meta.node_fields, types = h.snapshot.meta.node_types[0];
  const nf = f.length, iT = f.indexOf('type'), iS = f.indexOf('self_size');
  let objects = 0, code = 0, native = 0;
  for (let i = 0; i < h.nodes.length; i += nf) {
    const t = types[h.nodes[i + iT]], sz = h.nodes[i + iS];
    if (t === 'code') code += sz; else if (t === 'native') native += sz; else objects += sz;
  }
  const mb = (x) => x / (1024 * 1024);
  return { objectsMb: mb(objects), codeMb: mb(code), nativeMb: mb(native) };
}
const COUNTERS = ['geometries', 'textures', 'attributes', 'indexAttributes', 'storageAttributes', 'indirectStorageAttributes', 'uniformBuffers', 'programs', 'renderTargets', 'readbackBuffers', 'total'];
const verdict = (ok) => (ok ? 'réussi' : 'échoué');
const results = {};
try {
  for (const backend of backends) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const errors = [], warnings = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
      else if (m.type() === 'warning' && /webgpu|validation|webgl|destroyed|disposed/i.test(m.text())) warnings.push(m.text());
    });
    await page.goto(`${baseUrl}cycles.html${backend === 'webgl2' ? '?webgl=1' : ''}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180e3 });
    const got = await page.evaluate(() => ({ backend: window.__cycles.backend, gc: window.__cycles.gcAvailable }));
    if (got.backend !== backend) throw new Error(`${backend} demandé, ${got.backend} obtenu`);
    const t0 = Date.now();
    // erreurs de la page attribuées au contrôle en cours
    const errorsOf = {};
    const check = async (name, fn, arg) => { const e0 = errors.length, w0 = warnings.length; const r = await page.evaluate(fn, arg); errorsOf[name] = [...errors.slice(e0), ...warnings.slice(w0)]; return r; };
    const cdp = await page.context().newCDPSession(page);
    const base = await check('cycles', () => window.__cycles.baseline());
    const cyc = { ...base, cycles: [] };
    const split = {};
    for (let c = 1; c <= nCycles; c++) {
      const r = await check(`cycle${c}`, () => window.__cycles.cycle(60));
      cyc.cycles.push({ cycle: c, ...r });
      if (c === 3 || c === nCycles) split[c] = await heapSplit(cdp);
    }
    errorsOf.cycles = Object.entries(errorsOf).filter(([k]) => k === 'cycles' || k.startsWith('cycle')).flatMap(([, v]) => v);
    for (const k of Object.keys(errorsOf)) if (k.startsWith('cycle') && k !== 'cycles') delete errorsOf[k];
    const prep = await check('disposeDuringPrepare', () => window.__cycles.disposeDuringPrepare());
    const swap = await check('swapAsset', () => window.__cycles.swapAsset());
    const dry = await check('dryness', () => window.__cycles.dryness());
    await page.close();

    // 1. cycles : compteurs du moteur identiques d'un cycle à l'autre (ce que le premier chargement laisse est nommé),
    // objets JS stables du 3e au dernier cycle à 2 % près (instantanés du tas), aucun champ ni objet de scène restant
    const ref = cyc.cycles[0].memory;
    const drift = [];
    for (const c of cyc.cycles) for (const k of COUNTERS) if (c.memory[k] !== ref[k]) drift.push(`cycle ${c.cycle} : ${k} ${ref[k]} → ${c.memory[k]}`);
    const kept = (a, b) => { const m = new Map(); for (const x of a) m.set(x, (m.get(x) ?? 0) - 1); for (const x of b) m.set(x, (m.get(x) ?? 0) + 1); return [...m].filter(([, v]) => v > 0).map(([k, v]) => (v > 1 ? `${v} × ${k}` : k)); };
    const firstLoad = { counters: COUNTERS.filter((k) => ref[k] !== cyc.start.memory[k]).map((k) => `${k} ${cyc.start.memory[k]} → ${ref[k]}`), textures: kept(cyc.start.textures, cyc.cycles[0].textures) };
    const supportsOnly = COUNTERS.filter((k) => cyc.start.memory[k] !== cyc.cold.memory[k]).map((k) => `${k} ${cyc.cold.memory[k]} → ${cyc.start.memory[k]}`);
    const objSpread = split[3] && split[nCycles] ? (split[nCycles].objectsMb - split[3].objectsMb) / split[3].objectsMb : NaN;
    const late = cyc.cycles.filter((c) => c.cycle >= 3).map((c) => c.heapMb);
    const heapSpread = late.length ? (Math.max(...late) - Math.min(...late)) / Math.min(...late) : NaN;
    const leftovers = cyc.cycles.filter((c) => c.fieldsAfter !== 0 || c.children !== cyc.start.children).length;
    const cycOk = drift.length === 0 && Math.abs(objSpread) <= 0.02 && leftovers === 0 && cyc.cycles.every((c) => c.drops > 0) && errorsOf.cycles.length === 0;
    // 2. libération pendant prepareFrost et juste après un rendu soumis
    const prepOk = !prep.prepared && prep.geometryKept && prep.materialKept && prep.fields === 0 && errorsOf.disposeDuringPrepare.length === 0;
    // 3. changement d'asset : un seul champ, celui du nouveau lecteur, matériau neuf
    const swapOk = swap.fields === 1 && !swap.oldField && !swap.sameMaterialAsOld && swap.materialIsNew && swap.bDrops > 0 && swap.fieldDraws >= 1 && errorsOf.swapAsset.length === 0;
    // 4. séchage 1 : aucune goutte, image du support égale à celle du matériau d'origine (1 niveau sur 255 toléré)
    const dryOk = dry.dropsAtDry1 === 0 && dry.dry1VsOriginal.max <= 1 && errorsOf.dryness.length === 0;
    results[backend] = {
      seconds: Math.round((Date.now() - t0) / 1000), gcAvailable: got.gc, errors, warnings, errorsOf,
      cycles: { verdict: verdict(cycOk), cold: cyc.cold, start: cyc.start, supportsOnly, firstLoad, heapSplit: split, objSpread, heapSpread, cycles: cyc.cycles, drift, leftovers },
      disposeDuringPrepare: { verdict: verdict(prepOk && errors.length === 0), ...prep },
      swapAsset: { verdict: verdict(swapOk), ...swap },
      dryness: { verdict: verdict(dryOk), ...dry },
    };
    const r = results[backend];
    console.log(`\n${backend} (${r.seconds} s, gc ${got.gc ? 'oui' : 'non'}) :`);
    console.log(`  ${nCycles} cycles            ${r.cycles.verdict} : objets JS ${split[3]?.objectsMb.toFixed(3)} → ${split[nCycles]?.objectsMb.toFixed(3)} Mo (${(objSpread * 100).toFixed(2)} %), code compilé ${split[3]?.codeMb.toFixed(2)} → ${split[nCycles]?.codeMb.toFixed(2)} Mo ; tas brut ${(heapSpread * 100).toFixed(2)} % du 3e au dernier ; compteurs ${drift.length ? drift.slice(0, 4).join(' ; ') : 'identiques d\'un cycle à l\'autre'} ; restes ${leftovers}`);
    console.log(`                       premier chargement : ${firstLoad.counters.join(', ') || 'rien'} (${firstLoad.textures.join(', ') || 'aucune texture'}) ; supports seuls : ${supportsOnly.join(', ') || 'rien'}`);
    console.log(`  libération en cours  ${r.disposeDuringPrepare.verdict} : ${JSON.stringify(prep)}`);
    console.log(`  changement d'asset   ${r.swapAsset.verdict} : ${JSON.stringify(swap)}`);
    console.log(`  séchage 1            ${r.dryness.verdict} : ${dry.dropsAtDry1} gouttes ; contre l'original max ${dry.dry1VsOriginal.max} moy ${dry.dry1VsOriginal.mean.toFixed(4)} (${dry.dry1VsOriginal.over1} px > 1) ; contre la copie sèche max ${dry.dry1VsPhysicalCopy.max} ; mouillé contre original max ${dry.wetVsOriginal.max}`);
    for (const [k, v] of Object.entries(errorsOf)) if (v.length) console.log(`  erreurs pendant ${k} : ${v.slice(0, 3).join(' | ')}`);
  }
} finally {
  await browser.close();
  server.close();
}

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const base = join(outDir, `cycles-web-${stamp}`);
writeFileSync(`${base}.json`, JSON.stringify(results, null, 2) + '\n');
const md = ['| Contrôle | ' + backends.join(' | ') + ' |', '|---|' + backends.map(() => '---').join('|') + '|'];
for (const [key, label] of [['cycles', `${nCycles} chargements et libérations`], ['disposeDuringPrepare', 'Libération pendant prepareFrost'], ['swapAsset', 'Nouveau lecteur sur le même maillage'], ['dryness', 'Séchage 1 contre support sec']]) {
  md.push(`| ${label} | ${backends.map((b) => results[b]?.[key]?.verdict ?? 'non mesuré').join(' | ')} |`);
}
writeFileSync(`${base}.md`, md.join('\n') + '\n');
console.log(`\nrapport : ${base}.md`);
