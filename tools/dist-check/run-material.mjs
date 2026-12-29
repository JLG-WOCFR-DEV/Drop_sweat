// Invariant « humidité nulle = image d'origine » pour dix matériaux d'hôte (cartes de normales, de relief, émissif,
// découpe, transparence, vernis, facettes, nœuds), en WebGPU puis WebGL2, Chrome sans fenêtre.
//   node tools/dist-check/run-material.mjs [--skip-build]
// Construit le paquet @drop-sweat/three et le consommateur isolé, comme run-cycles.mjs. Sort en erreur si un cas échoue.
import { execSync } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../..');
const consumerDir = join(here, 'web-consumer'), distDir = join(consumerDir, 'dist');
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
if (!process.argv.includes('--skip-build')) {
  run('pnpm --filter @drop-sweat/three build', root);
  run(`pnpm --filter @drop-sweat/three pack --pack-destination "${consumerDir}"`, root);
  run('pnpm install --ignore-workspace --force', consumerDir);
  run('pnpm run typecheck', consumerDir);
  run('pnpm run build', consumerDir);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
const server = createServer((req, res) => {
  const file = resolve(distDir, (req.url || '/').split('?')[0].slice(1));
  if (!file.startsWith(distDir) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
let failed = 0;
try {
  await Promise.all(['webgpu', 'webgl2'].map(async (mode) => {
    const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/material.html${mode === 'webgl2' ? '?webgl=1' : ''}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 60e3 });
    const r = await page.evaluate(async () => ({ backend: window.__material.backend, cases: await window.__material.run(), clocks: await window.__material.clocks(), reads: await window.__material.mapReads(), drops: await window.__material.drops(), fog: await window.__material.fog() }));
    if (r.backend !== mode) throw new Error(`${mode} demandé, ${r.backend} obtenu`);
    const lines = Object.entries(r.cases).map(([name, c]) => {
      // écarts en 1/255 (linéaire) ; `wetMax` prouve que l'humidité agit bien quand elle n'est pas nulle
      const ok = c.max <= 2 && c.restored <= 0.01 && c.wetMax > 2;
      if (!ok) failed++;
      return `  ${ok ? 'ok    ' : 'ÉCHEC '} ${name.padEnd(30)} humidité 0 : max ${c.max.toFixed(2)} (${c.over2} valeurs > 2) ; humidité 1 : max ${c.wetMax.toFixed(1)} ; rendu : ${c.restored.toFixed(2)}`;
    });
    // lot 6.4b : formule du shader = référence wetClocks, à la précision des demi-flottants
    const ck = r.clocks, clocksOk = ck.checks > 100 && ck.max < 2e-3;
    if (!clocksOk) failed++;
    lines.push(`  ${clocksOk ? 'ok    ' : 'ÉCHEC '} film et eau absorbée = référence : ${ck.checks} valeurs, écart max ${ck.max.toExponential(1)}${clocksOk ? '' : ` (${ck.worst})`}`);
    // lot 6.5e : le calcul de l'humidité n'est présent qu'une fois dans le shader
    if (r.reads !== 13) failed++;
    lines.push(`  ${r.reads === 13 ? 'ok    ' : 'ÉCHEC '} lectures de la carte par pixel : ${r.reads} (13 attendues : 4 pour le film, 9 pour son relief)`);
    // lot 6.9d : la loupe suit l'échelle du support ; les gouttes restent dessinées sans gravité
    const d = r.drops, scaleOk = d.drops > 1000 && d.scaled < d.drops * 0.01, floatOk = d.finite && d.weightless > d.drops * 0.7;
    if (!scaleOk) failed++;
    if (!floatOk) failed++;
    lines.push(`  ${scaleOk ? 'ok    ' : 'ÉCHEC '} support × 10 vu 10 fois plus loin : ${d.scaled} pixels changés sur ${d.drops}`);
    lines.push(`  ${floatOk ? 'ok    ' : 'ÉCHEC '} gravité nulle : ${d.weightless} pixels de gouttes`);
    // lot 6.4e : gouttelettes de buée sans trame visible (31, 223 et 883 fois le bruit avant ce lot)
    const g = r.fog, gridOk = g.lines.every((x) => x < 6);
    if (!gridOk) failed++;
    lines.push(`  ${gridOk ? 'ok    ' : 'ÉCHEC '} buée sans trame : ${g.lines.map((x) => x.toFixed(1)).join(', ')} fois le bruit (6 au plus) ; scintillement ${(g.shimmer * 100).toFixed(2)} %, moyenne ${g.mean.toFixed(4)}, ${g.ms.toFixed(3)} ms`);
    if (errors.length) failed++;
    console.log(`${mode}\n${lines.join('\n')}${errors.length ? `\n  erreurs : ${errors.slice(0, 3).join(' | ')}` : ''}`);
  }));
} finally { await browser.close(); server.close(); }
console.log(failed ? `${failed} échec(s)` : 'humidité nulle = image d\'origine : réussi');
process.exitCode = failed ? 1 : 0;
