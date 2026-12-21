// Test d'abord du lot 6.4a (docs/etape6/6.4-image.md) : lit les pixels d'une goutte posée dans le Studio sans fenêtre
// sous quatre éclairages (off, env, red, ref) + shadow, et compare à un témoin sauvegardé (--save-witness).
// Usage :
//   node tools/shots/light-check.mjs --save-witness        (avant modification : enregistre le témoin ref)
//   node tools/shots/light-check.mjs [--no-fail]           (vérifie les 4 critères + shadow contre le témoin)
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const appRoot = resolve(root, 'apps/studio');
const args = process.argv.slice(2);
const saveWitness = args.includes('--save-witness');
const noFail = args.includes('--no-fail');
const extraIdx = args.indexOf('--extra');
const extraQuery = extraIdx >= 0 ? `&${args[extraIdx + 1]}` : '';
const outDir = resolve(here, saveWitness ? 'out/lum64-witness' : 'out/lum64-check');
const witnessDir = resolve(here, 'out/lum64-witness');
mkdirSync(outDir, { recursive: true });

// Scène de référence : sphère pierre (albédo moyen où le croissant ressort nettement), preset sweat, vue close, t=40 s
const BASE_QUERY = `scene=sphere&mat=stone&preset=sweat&t=40&cam=close&shot=1${extraQuery}`;

/** Décodeur PNG 8 bits (RGB/RGBA) autonome via node:zlib, sans dépendance externe. */
function readPng(buf) {
  let off = 8, width = 0, height = 0, colorType = 6;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const chunk = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4); colorType = chunk[9]; }
    else if (type === 'IDAT') idat.push(chunk);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? recon[dst + x - bpp] : 0;
      const b = y > 0 ? recon[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v = (v + a) & 255;
      else if (f === 2) v = (v + b) & 255;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) v = (v + paeth(a, b, c)) & 255;
      recon[dst + x] = v;
    }
  }
  if (bpp === 4) return { width, height, data: recon };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    data[j] = recon[i]; data[j + 1] = recon[i + 1]; data[j + 2] = recon[i + 2]; data[j + 3] = 255;
  }
  return { width, height, data };
}

function lum(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Échantillonne une goutte (disque, côté opposé au soleil = croissant caustique, côté soleil = opposé). */
function analyzeDrop(png, d) {
  const { width, height, data } = png;
  const x0 = Math.max(0, Math.floor(d.x - d.rPx * 1.1));
  const x1 = Math.min(width - 1, Math.ceil(d.x + d.rPx * 1.1));
  const y0 = Math.max(0, Math.floor(d.y - d.rPx * 1.1));
  const y1 = Math.min(height - 1, Math.ceil(d.y + d.rPx * 1.1));

  let maxL = 0, sumL = 0, count = 0;
  let cresR = 0, cresG = 0, cresB = 0, cresL = 0, cresMaxL = 0, cresN = 0;
  let sunR = 0, sunG = 0, sunB = 0, sunL = 0, sunN = 0;
  let coreL = 0, coreN = 0;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - d.x) / d.rPx;
      const dy = (y - d.y) / d.rPx;
      const r2 = dx * dx + dy * dy;
      if (r2 > 1.0) continue;
      const r = Math.sqrt(r2);
      const o = (y * width + x) * 4;
      const R = data[o], G = data[o + 1], B = data[o + 2];
      const L = lum(R, G, B);
      if (L > maxL) maxL = L;
      sumL += L; count++;
      if (r < 0.4) { coreL += L; coreN++; }
      // projection le long de la direction lumière à l'écran (lx, ly)
      const proj = dx * d.lx + dy * d.ly;
      // zone croissant caustique : près du bord (0.55..0.92), côté opposé au soleil (proj < -0.45)
      if (r >= 0.55 && r <= 0.92 && proj <= -0.45) {
        cresR += R; cresG += G; cresB += B; cresL += L; cresN++;
        if (L > cresMaxL) cresMaxL = L;
      }
      // zone symétrique côté soleil : près du bord (0.55..0.92), côté soleil (proj > 0.45)
      if (r >= 0.55 && r <= 0.92 && proj >= 0.45) {
        sunR += R; sunG += G; sunB += B; sunL += L; sunN++;
      }
    }
  }
  return {
    count, maxL, meanL: count ? sumL / count : 0,
    coreL: coreN ? coreL / coreN : 0,
    cresN, cresL: cresN ? cresL / cresN : 0, cresMaxL,
    cresRGB: cresN ? [cresR / cresN, cresG / cresN, cresB / cresN] : [0, 0, 0],
    sunN, sunL: sunN ? sunL / sunN : 0,
    sunRGB: sunN ? [sunR / sunN, sunG / sunN, sunB / sunN] : [0, 0, 0],
  };
}

function meanAbsDiff(a, b) {
  let sum = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    sum += (Math.abs(a.data[o] - b.data[o]) + Math.abs(a.data[o + 1] - b.data[o + 1]) + Math.abs(a.data[o + 2] - b.data[o + 2])) / 3;
  }
  return sum / n;
}

const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'vite.config.ts'), logLevel: 'error', server: { port: 5181, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

async function capture(mode) {
  await page.goto(`${base}?${BASE_QUERY}&light=${mode}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
  await page.waitForTimeout(150);
  const drops = await page.evaluate(() => window.__studio.getVisibleDrops());
  const buf = await page.screenshot({ path: resolve(outDir, `light_${mode}.png`) });
  return { png: readPng(buf), drops };
}

const modes = ['ref', 'off', 'env', 'red', 'shadow'];
const shots = {};
for (const m of modes) shots[m] = await capture(m);

await browser.close();
await server.close();

// Choisir la plus grosse goutte bien cadrée (identique sur tous les éclairages, même graine/scène/t)
const targetDrop = shots.ref.drops[0];
if (!targetDrop) {
  console.error('Aucune goutte posée détectée dans la vue !');
  process.exit(1);
}
console.log(`Goutte cible : centre (${targetDrop.x.toFixed(1)}, ${targetDrop.y.toFixed(1)}), r=${targetDrop.rPx.toFixed(1)} px (${(targetDrop.rM * 1e3).toFixed(2)} mm), L_screen=(${targetDrop.lx.toFixed(2)}, ${targetDrop.ly.toFixed(2)}), L·N=${targetDrop.ln.toFixed(2)}`);

const stats = {};
for (const m of modes) stats[m] = analyzeDrop(shots[m].png, targetDrop);

if (saveWitness) {
  writeFileSync(resolve(witnessDir, 'witness-stats.json'), JSON.stringify({ targetDrop, stats }, null, 2) + '\n');
  console.log('Témoin enregistré dans', witnessDir);
}

const witnessPngPath = resolve(witnessDir, 'light_ref.png');
const witnessStatsPath = resolve(witnessDir, 'witness-stats.json');
const hasWitness = existsSync(witnessPngPath) && existsSync(witnessStatsPath);
const witnessPng = hasWitness ? readPng(readFileSync(witnessPngPath)) : null;
const witnessStats = hasWitness ? JSON.parse(readFileSync(witnessStatsPath, 'utf8')).stats : null;

const checks = [];
// 1. off : luminance maximale ≤ 1/255 sur toute l'image ET sur la goutte
{
  const png = shots.off.png;
  let imgMaxL = 0;
  for (let i = 0; i < png.width * png.height; i++) {
    const o = i * 4;
    const L = lum(png.data[o], png.data[o + 1], png.data[o + 2]);
    if (L > imgMaxL) imgMaxL = L;
  }
  const pass = stats.off.maxL <= 1.0 && imgMaxL <= 1.0;
  checks.push({ name: 'off (aucune lumière, aucun env)', pass, detail: `dropMaxL=${stats.off.maxL.toFixed(2)}/255, imgMaxL=${imgMaxL.toFixed(2)}/255 (attendu ≤ 1)` });
}
// 2. env : pas de croissant distinct du reste (écart croissant vs côté opposé et vs cœur modéré)
{
  const s = stats.env;
  // Sans soleil, le croissant ne doit pas dépasser le cœur ni le côté soleil de plus de 12/255 (avant 6.4a, le croissant blanc dépassait de +60..+100/255)
  const excessOverCore = s.cresMaxL - s.coreL;
  const excessOverSun = s.cresL - s.sunL;
  const pass = excessOverSun <= 10.0 && excessOverCore <= 20.0;
  checks.push({ name: 'env (environnement seul, sans soleil)', pass, detail: `cresL=${s.cresL.toFixed(1)}, sunL=${s.sunL.toFixed(1)}, coreL=${s.coreL.toFixed(1)}, cresMax=${s.cresMaxL.toFixed(1)} (écart cres-sun=${excessOverSun.toFixed(1)}, max-core=${excessOverCore.toFixed(1)})` });
}
// 3. red : croissant rouge (R nettement dominant, G et B bas par rapport à R)
{
  const [r, g, b] = stats.red.cresRGB;
  const pass = r >= 40 && g <= r * 0.35 && b <= r * 0.35;
  checks.push({ name: 'red (soleil rouge -> croissant rouge)', pass, detail: `cresRGB=(${r.toFixed(1)}, ${g.toFixed(1)}, ${b.toFixed(1)}) (attendu R≥40, G,B ≤ 0.35·R)` });
}
// 4. shadow : pas de croissant lumineux à l'ombre (proche de env, pas de surbrillance directionnelle)
{
  const s = stats.shadow;
  const excessOverSun = s.cresL - s.sunL;
  const excessOverCore = s.cresMaxL - s.coreL;
  const pass = excessOverSun <= 10.0 && excessOverCore <= 20.0 && s.cresL < stats.ref.cresL - 5.0;
  checks.push({ name: 'shadow (soleil occulté -> pas de croissant)', pass, detail: `cresL=${s.cresL.toFixed(1)} vs ref=${stats.ref.cresL.toFixed(1)}, sunL=${s.sunL.toFixed(1)}, max-core=${excessOverCore.toFixed(1)}` });
}
// 5. ref vs témoin : écart moyen ≤ 3/255 sur l'image et luminance moyenne du croissant à ±10 % près
if (hasWitness) {
  const mad = meanAbsDiff(shots.ref.png, witnessPng);
  const wCres = witnessStats.ref.cresL;
  const relCres = wCres > 0 ? Math.abs(stats.ref.cresL - wCres) / wCres : 0;
  const pass = mad <= 3.0 && relCres <= 0.10;
  checks.push({ name: 'ref (écart témoin ≤ 3/255 et croissant ±10 %)', pass, detail: `meanAbsDiff=${mad.toFixed(2)}/255, cresL=${stats.ref.cresL.toFixed(1)} vs témoin=${wCres.toFixed(1)} (${(relCres * 100).toFixed(1)}%)` });
} else {
  checks.push({ name: 'ref (témoin absent)', pass: true, detail: `cresL=${stats.ref.cresL.toFixed(1)}, sunL=${stats.ref.sunL.toFixed(1)}, coreL=${stats.ref.coreL.toFixed(1)}` });
}

console.log('\n=== Contrôle lumière goutte (lot 6.4a) ===');
let failed = 0;
for (const c of checks) {
  console.log(`[${c.pass ? 'PASS' : 'FAIL'}] ${c.name} — ${c.detail}`);
  if (!c.pass) failed++;
}
if (errors.length) { console.error('Erreurs page:', errors); failed++; }
console.log(`Résumé : ${checks.length - failed}/${checks.length} réussis.`);
if (!noFail && !saveWitness && failed > 0) process.exit(1);
