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
const outDir = join(here, 'out', 'web');

mkdirSync(publicDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

const run = (cmd, cwd) => {
  console.log(`\n> [${cwd}] ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
};

// 1. Build + pack @drop-sweat/three
run('pnpm --filter @drop-sweat/three build', root);
run(`pnpm --filter @drop-sweat/three pack --pack-destination "${consumerDir}"`, root);

// 2. Copy witness assets
const assetSources = [
  ['examples/minimal/public/ledge.glb', 'ledge.glb'],
  ['examples/minimal/public/ledge-storm.dsweat', 'ledge-storm.dsweat'],
  ['tools/plant/out/plant.glb', 'plant.glb'],
  ['tools/plant/out/plant-leafrain.dsweat', 'plant-leafrain.dsweat'],
  ['tools/character/out/character.glb', 'character.glb'],
  ['tools/character/out/character-sweat.dsweat', 'character-sweat.dsweat'],
];
const assetManifest = [];
for (const [srcRel, dstName] of assetSources) {
  const src = join(root, srcRel);
  const dst = join(publicDir, dstName);
  copyFileSync(src, dst);
  assetManifest.push({ name: dstName, source: srcRel, bytes: statSync(dst).size });
}

// 3. Install isolated consumer via pnpm --ignore-workspace (unpacked from tarball, zero workspace symlinks), typecheck & build with --base ./
run('pnpm install --ignore-workspace --force', consumerDir);
run('pnpm run typecheck', consumerDir);
run('pnpm run build', consumerDir);

// 4. Serve dist/ strictly under subpath /sub/drop-sweat/
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.dsweat': 'application/octet-stream',
  '.json': 'application/json',
  '.png': 'image/png',
};
const SUBPATH = '/sub/drop-sweat/';
const server = createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (!urlPath.startsWith(SUBPATH)) {
    res.writeHead(404);
    res.end('404 outside subpath');
    return;
  }
  const rel = urlPath.slice(SUBPATH.length) || 'index.html';
  const filePath = resolve(distDir, rel);
  if (!filePath.startsWith(distDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('404 not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}${SUBPATH}`;
console.log(`\nServing isolated consumer at ${baseUrl}`);

// 5. Run Playwright in WebGPU and forced WebGL2
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});

const results = {};
for (const mode of ['webgpu', 'webgl2']) {
  const modeDir = join(outDir, mode);
  mkdirSync(modeDir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('requestfailed', (r) => failedRequests.push({ url: r.url(), reason: r.failure()?.errorText }));
  page.on('response', (r) => { if (r.status() >= 400) failedRequests.push({ url: r.url(), status: r.status() }); });

  const url = `${baseUrl}index.html?witness=1${mode === 'webgl2' ? '&webgl=1' : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window).__ready === true, null, { timeout: 60000 });

  const info = await page.evaluate(() => ({
    backend: (window).__witness.backend,
    prepareFrostMs: (window).__witness.prepareFrostMs,
    meta: (window).__witness.meta,
  }));

  const snapshots = [];
  const snap = async (tag) => {
    const s = await page.evaluate((t) => (window).__witness.snapshot(t), tag);
    snapshots.push(s);
    await page.screenshot({ path: join(modeDir, `${tag}.png`) });
    console.log(`  [${mode}:${info.backend}] ${tag}  t=${s.simClock}s  plant=${s.supports.plant.instances} ledge=${s.supports.ledge.instances} char=${s.supports.character.instances} frost=${s.supports.plant.frost}`);
  };

  // 01: Dry overview (intensity = 0)
  await snap('01_dry_overview');

  // 02: Active wet overview (t = 4s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    w.setAllIntensity(1);
    await w.advance(4.0, 20);
  });
  await snap('02_wet_overview');

  // 03: Close plant (t = 7s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    w.setCamera('plant');
    await w.advance(3.0, 20);
  });
  await snap('03_close_plant');

  // 04: Close ledge (t = 10s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    w.setCamera('ledge');
    await w.advance(3.0, 20);
  });
  await snap('04_close_ledge');

  // 05: Close character animated (t = 13s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    w.setCamera('character');
    await w.advance(3.0, 20);
  });
  await snap('05_close_character');

  // 06: Frost ramp 0 -> 0.85 (t = 17s)
  const firstFrostMs = await page.evaluate(async () => {
    const w = (window).__witness;
    w.setCamera('overview');
    return await w.rampFrost(0, 0.85, 4.0, 20);
  });
  await snap('06_frost_overview');

  // 07: Thaw 0.85 -> 0 + settle past 20s wrap (t = 21.5s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    await w.rampFrost(0.85, 0, 3.0, 20);
    await w.advance(1.5, 20);
  });
  await snap('07_thaw_overview');

  // 08: Offscreen 2s + return 2s (t = 25.5s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    w.setCamera('offscreen');
    await w.advance(2.0, 20);
    w.setCamera('overview');
    await w.advance(2.0, 20);
  });
  await snap('08_offscreen_return');

  // 09: Character 60s loop wrap check (seek to 59.4s -> advance 1.2s to 0.6s)
  await page.evaluate(async () => {
    const w = (window).__witness;
    w.setCamera('character');
    await w.seekAll(59.4);
    await w.advance(1.2, 20);
  });
  await snap('09_wrap_char_60s');

  results[mode] = {
    requested: mode,
    actualBackend: info.backend,
    prepareFrostMs: info.prepareFrostMs,
    firstFrostMs,
    meta: info.meta,
    consoleErrors,
    pageErrors,
    failedRequests,
    snapshots,
  };
  await page.close();
}

await browser.close();
server.close();

const reportPath = join(outDir, 'report.json');
writeFileSync(reportPath, JSON.stringify({
  createdAt: new Date().toISOString(),
  subpath: SUBPATH,
  assets: assetManifest,
  results,
}, null, 2) + '\n', 'utf8');
console.log(`\nWeb report written to ${reportPath}`);
for (const [k, r] of Object.entries(results)) {
  console.log(`Summary [${k}]: actual=${r.actualBackend}, prepareFrostMs=${r.prepareFrostMs}, firstFrostMs=${r.firstFrostMs}, consoleErr=${r.consoleErrors.length}, pageErr=${r.pageErrors.length}, netErr=${r.failedRequests.length}`);
}
