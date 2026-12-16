// Lot 6.3c : dépouille les CSV de `csvprofile` de l'essai (essai-<phase>-<vue>.csv), mêmes colonnes que
// Audit/performance_analysis.md de Raider : image, GPU, fil de jeu, fil de rendu ; plus GPU/Translucency.
// Usage : node tools/raider-trial/profil.mjs [dossier CSV] [--json sortie.json]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ici = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const iJson = args.indexOf('--json');
const sortie = iJson >= 0 ? args.splice(iJson, 2)[1] : null;
const dossier = resolve(args[0] ?? join(ici, '../../unreal/target/Raider/UserDataQA/Saved/Profiling/CSV'));
const COLONNES = { image: 'FrameTime', gpu: 'GPUTime', jeu: 'GameThreadTime', rendu: 'RenderThreadTime', translucide: 'GPU/Translucency' };

const pc = (t, p) => { const s = [...t].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const moy = (t) => t.reduce((a, b) => a + b, 0) / t.length;

function lire(f) {
  // [HasHeaderRowAtEnd] : les colonnes s'ajoutent pendant la capture, l'en-tête complet est l'avant-dernière ligne
  const lignes = readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
  const fin = lignes.findIndex((l, i) => i > 0 && l.startsWith('EVENTS,'));
  const tete = (fin > 0 ? lignes[fin] : lignes[0]).split(',');
  const donnees = lignes.slice(1, fin > 0 ? fin : undefined);
  const idx = Object.fromEntries(Object.entries(COLONNES).map(([k, c]) => [k, tete.indexOf(c)]));
  const v = Object.fromEntries(Object.keys(COLONNES).map((k) => [k, []]));
  for (const l of donnees) {
    const c = l.split(',');
    if (!(idx.image < c.length) || c[idx.image] === '' || !Number.isFinite(Number(c[idx.image]))) continue;
    for (const k of Object.keys(COLONNES)) if (idx[k] >= 0 && idx[k] < c.length) v[k].push(Number(c[idx[k]]));
  }
  const n = v.image.length;
  return {
    images: n, image_moy: moy(v.image), image_p95: pc(v.image, 0.95), image_p99: pc(v.image, 0.99), image_max: Math.max(...v.image),
    sup_1667: v.image.filter((x) => x > 16.67).length, gpu_moy: moy(v.gpu), gpu_p95: pc(v.gpu, 0.95), jeu_moy: moy(v.jeu), rendu_moy: moy(v.rendu),
    translucide_moy: v.translucide.length ? moy(v.translucide) : null,
  };
}

const res = {};
for (const f of readdirSync(dossier).filter((x) => /^essai-(sans|avec)-.+\.csv$/.test(x))) {
  const [, phase, vue] = f.match(/^essai-(sans|avec)-(.+)\.csv$/);
  (res[vue] ??= {})[phase] = lire(join(dossier, f));
}
const f2 = (x) => (x == null ? '—' : x.toFixed(2).replace('.', ','));
const d2 = (x) => (x == null ? '—' : (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(2).replace('.', ','));
console.log('| Vue | Phase | Images | Image moy. | p95 | p99 | Max | > 16,67 | GPU moy. | GPU p95 | Jeu moy. | Rendu moy. | GPU translucide |');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const [vue, p] of Object.entries(res)) {
  for (const phase of ['sans', 'avec']) {
    const r = p[phase]; if (!r) continue;
    console.log(`| ${vue} | ${phase} | ${r.images} | ${f2(r.image_moy)} | ${f2(r.image_p95)} | ${f2(r.image_p99)} | ${f2(r.image_max)} | ${r.sup_1667} | ${f2(r.gpu_moy)} | ${f2(r.gpu_p95)} | ${f2(r.jeu_moy)} | ${f2(r.rendu_moy)} | ${f2(r.translucide_moy)} |`);
  }
  if (p.sans && p.avec) {
    const d = (k) => p.avec[k] - p.sans[k];
    console.log(`| ${vue} | écart | | ${d2(d('image_moy'))} | ${d2(d('image_p95'))} | | | | ${d2(d('gpu_moy'))} | ${d2(d('gpu_p95'))} | ${d2(d('jeu_moy'))} | ${d2(d('rendu_moy'))} | ${p.sans.translucide_moy == null ? '—' : d2(d('translucide_moy'))} |`);
  }
}
if (sortie) writeFileSync(resolve(sortie), JSON.stringify(res, null, 1));
