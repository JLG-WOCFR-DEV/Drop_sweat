// Rapport commun du banc de charge (lot 6.3d) : lit un ou plusieurs CSV d'Unreal (unreal/build.ps1 -Load) ou du Web
// (lot 6.3e), écrit un tableau Markdown et un JSON.
//   node tools/bench/load-report.mjs <a.csv> [b.csv …] [--out <base>] [--seuil plant=1,character=1.5,mixed=1.5]
// Par état (full, nodrops, bare) : moyenne, médiane, p95, p99 et maximum de chaque colonne mesurée. Puis l'écart par
// paire (une paire = un passage de chaque état, alternés dans le même processus) :
//   total   = full − bare      coût entier de l'effet
//   drops   = full − nodrops   coût des gouttes
//   wetness = nodrops − bare   shader d'humidité du support et composants au niveau 2
// Règle de verdict, sur les écarts d₁…dₙ (nets du seuil s'il y en a un) : « indéterminé » si leurs signes diffèrent
// (ou s'ils sont nuls) ou si max(d) − min(d) > |moyenne(d)| ; sinon « mesuré » sans seuil, « réussi » sous le seuil,
// « échoué » au-dessus. Une cellule vide est sans objet : jamais lue comme zéro.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const COLUMNS = [
  'engine', 'scene', 'count', 'pair', 'state', 'frame', 'dt_ms', 'game_ms', 'render_ms', 'gpu_ms', 'eval_ms', 'update_ms',
  'material_ms', 'async_ms', 'push_ms', 'drops', 'written', 'runs', 'visible', 'paused', 'lod0', 'lod1', 'lod2',
  'draw_calls', 'triangles', 'mem_mb',
];
/** colonne ajoutée par le banc Web (lot 6.3e) : octets envoyés par DropField.commit ; vide dans les CSV d'Unreal */
export const OPTIONAL_COLUMNS = ['upload_bytes'];
const TEXT_COLUMNS = new Set(['engine', 'scene', 'state']);
export const STATES = ['full', 'nodrops', 'bare'];
/** Colonnes résumées par état ; component_ms est dérivée (évaluation + instances + matériaux + poussée Niagara). */
export const METRICS = ['dt_ms', 'game_ms', 'render_ms', 'gpu_ms', 'component_ms', 'async_ms', 'drops', 'written', 'visible', 'paused',
  'lod0', 'lod1', 'lod2', 'draw_calls', 'triangles', 'mem_mb', 'upload_bytes'];
/** Seuils provisoires du fil de jeu (ms, p95, écart full − bare) : fiche 6.3d. mixed contient un personnage. */
export const DEFAULT_THRESHOLDS = { plant: 1, character: 1.5, mixed: 1.5 };
/**
 * Budgets du PLAN §11 (ms) : coût du lecteur ou du composant par image (p95 de chaque paire, état full), support
 * statique (plantes) ou animé (personnages, mixed) ; rendu des gouttes en 1440p (écart GPU full − nodrops).
 */
export const BUDGETS = {
  web: { static: 0.5, animated: 2, gpu: 0.5 },
  ue: { static: 0.3, animated: 0.8, gpu: 0.5 },
};

/** CSV du banc → lignes ; nombres, ou null pour une cellule vide. */
export function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  const header = lines[0].split(',').map((h) => h.trim());
  const base = header.slice(0, COLUMNS.length).join(',');
  const extra = header.slice(COLUMNS.length);
  if (base !== COLUMNS.join(',') || extra.some((c, i) => c !== OPTIONAL_COLUMNS[i])) {
    throw new Error(`en-tête inattendu : ${header.join(',')} (attendu : ${COLUMNS.join(',')}[,${OPTIONAL_COLUMNS.join(',')}])`);
  }
  return lines.slice(1).map((l, k) => {
    const cells = l.split(',');
    if (cells.length !== header.length) throw new Error(`ligne ${k + 2} : ${cells.length} cellules, ${header.length} attendues`);
    const row = {};
    for (const c of OPTIONAL_COLUMNS) row[c] = null;
    header.forEach((c, i) => {
      const v = cells[i].trim();
      if (TEXT_COLUMNS.has(c)) row[c] = v;
      else if (v === '') row[c] = null;
      else {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new Error(`ligne ${k + 2}, ${c} : « ${v} » n'est pas un nombre`);
        row[c] = n;
      }
    });
    const parts = ['eval_ms', 'update_ms', 'material_ms', 'push_ms'].map((c) => row[c]).filter((v) => v !== null);
    row.component_ms = parts.length ? parts.reduce((a, b) => a + b, 0) : null;
    return row;
  });
}

/** Centile p (0 à 1) par interpolation entre rangs (type 7 de Hyndman et Fan, défaut de numpy). */
export function percentile(values, p) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const h = p * (v.length - 1);
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, v.length - 1);
  return v[lo] + (h - lo) * (v[hi] - v[lo]);
}

/** Moyenne, médiane, p95, p99, maximum d'une colonne ; cellules vides ignorées ; null si aucune valeur. */
export function summarize(rows, column) {
  const v = rows.map((r) => r[column]).filter((x) => x !== null && x !== undefined);
  if (!v.length) return null;
  return {
    n: v.length,
    mean: v.reduce((a, b) => a + b, 0) / v.length,
    median: percentile(v, 0.5),
    p95: percentile(v, 0.95),
    p99: percentile(v, 0.99),
    max: Math.max(...v),
  };
}

/** Verdict sur les écarts par paire, nets du seuil s'il est donné (règle de la fiche 6.3d). */
export function judge(diffs, threshold) {
  const d = diffs.filter((x) => x !== null && Number.isFinite(x));
  if (!d.length) return { diffs, threshold, verdict: 'sans objet', mean: null, min: null, max: null };
  const mean = d.reduce((a, b) => a + b, 0) / d.length;
  const min = Math.min(...d);
  const max = Math.max(...d);
  const e = d.map((x) => x - (threshold ?? 0));
  const eMean = e.reduce((a, b) => a + b, 0) / e.length;
  const signs = new Set(e.map(Math.sign));
  const undetermined = signs.size > 1 || signs.has(0) || Math.max(...e) - Math.min(...e) > Math.abs(eMean);
  const verdict = undetermined ? 'indéterminé' : threshold === undefined ? 'mesuré' : eMean < 0 ? 'réussi' : 'échoué';
  return { diffs: d, threshold, verdict, mean, min, max };
}

/**
 * Passages perturbés : plus de `share` des images au-dessus de `factor` fois la médiane GPU du passage (une autre
 * charge GPU sur le poste, par blocs). Les écarts restent calculés ; la liste dit quoi relancer.
 */
export function disturbedPasses(rows, factor = 1.5, share = 0.05) {
  const passes = new Map();
  for (const r of rows) {
    if (r.gpu_ms === null) continue;
    const k = `${r.pair}|${r.state}`;
    if (!passes.has(k)) passes.set(k, []);
    passes.get(k).push(r.gpu_ms);
  }
  const out = [];
  for (const [k, g] of passes) {
    const m = percentile(g, 0.5);
    const hi = g.filter((x) => x > factor * m).length / g.length;
    if (hi > share) {
      const [pair, state] = k.split('|');
      out.push({ pair: Number(pair), state, median: m, share: hi });
    }
  }
  return out.sort((a, b) => a.pair - b.pair || STATES.indexOf(a.state) - STATES.indexOf(b.state));
}

const PAIRS = { total: ['full', 'bare'], drops: ['full', 'nodrops'], wetness: ['nodrops', 'bare'] };

/** Regroupe par moteur, scène et effectif ; résume chaque état ; écarts par paire et verdicts. */
export function buildReport(tables, thresholds = DEFAULT_THRESHOLDS) {
  const byKey = new Map();
  for (const rows of tables) {
    for (const r of rows) {
      const key = `${r.engine}|${r.scene}|${r.count}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(r);
    }
  }
  const groups = [];
  for (const rows of byKey.values()) {
    const { engine, scene, count } = rows[0];
    const states = {};
    for (const s of STATES) {
      const sr = rows.filter((r) => r.state === s);
      states[s] = { frames: sr.length };
      for (const m of METRICS) states[s][m] = summarize(sr, m);
    }
    const pairIds = [...new Set(rows.map((r) => r.pair))].sort((a, b) => a - b);
    const stat = (s, p, m, k) => summarize(rows.filter((r) => r.state === s && r.pair === p), m)?.[k] ?? null;
    const diff = (a, b, m, k) => pairIds.map((p) => {
      const x = stat(a, p, m, k);
      const y = stat(b, p, m, k);
      return x === null || y === null ? null : x - y;
    });
    const pairs = {};
    for (const [name, [a, b]] of Object.entries(PAIRS)) {
      const seuil = name === 'total' ? thresholds[scene] : undefined;
      pairs[name] = {
        game_p95: judge(diff(a, b, 'game_ms', 'p95'), seuil),
        game_mean: judge(diff(a, b, 'game_ms', 'mean')),
        render_mean: judge(diff(a, b, 'render_ms', 'mean')),
        gpu_mean: judge(diff(a, b, 'gpu_ms', 'mean')),
        gpu_median: judge(diff(a, b, 'gpu_ms', 'median')),
        dt_mean: judge(diff(a, b, 'dt_ms', 'mean')),
      };
    }
    const b = engine.startsWith('web') ? BUDGETS.web : BUDGETS.ue;
    const budgets = {
      cpu: judge(pairIds.map((p) => stat('full', p, 'component_ms', 'p95')), scene === 'plant' ? b.static : b.animated),
      gpu: judge(diff('full', 'nodrops', 'gpu_ms', 'mean'), b.gpu),
    };
    groups.push({ engine, scene, count, pairIds, states, pairs, budgets, disturbed: disturbedPasses(rows) });
  }
  const order = { plant: 0, character: 1, mixed: 2 };
  groups.sort((a, b) => a.engine.localeCompare(b.engine) || (order[a.scene] ?? 9) - (order[b.scene] ?? 9) || a.count - b.count);
  return { thresholds, groups };
}

const f = (x, d = 2) => (x === null || x === undefined ? '—' : x.toFixed(d).replace('.', ','));
const fd = (j, d = 2) => (j.mean === null ? '—' : `${j.mean >= 0 ? '+' : ''}${f(j.mean, d)} [${f(j.min, d)} ; ${f(j.max, d)}]`);

/** Tableau de synthèse, puis le détail par état. */
export function toMarkdown(report) {
  const out = [];
  out.push('| Moteur | Scène | Effectif | Gouttes (full) | Composant p95 (full) | Δ fil de jeu p95, full − bare | Seuil | Verdict | Δ GPU gouttes | Δ GPU humidité | Image moy. full / bare | Passages perturbés |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const g of report.groups) {
    const t = g.pairs.total.game_p95;
    const full = g.states.full;
    out.push(`| ${g.engine} | ${g.scene} | ${g.count} | ${f(full.drops?.mean, 0)} | ${f(full.component_ms?.p95, 3)} | ${fd(t, 3)} | ${t.threshold === undefined ? '—' : f(t.threshold, 1)} | ${t.verdict} | ${fd(g.pairs.drops.gpu_mean, 3)} (${g.pairs.drops.gpu_mean.verdict}) | ${fd(g.pairs.wetness.gpu_mean, 3)} (${g.pairs.wetness.gpu_mean.verdict}) | ${f(full.dt_ms?.mean)} / ${f(g.states.bare.dt_ms?.mean)} | ${g.disturbed.length} / ${g.pairIds.length * 3} |`);
  }
  out.push('');
  out.push('Écarts : moyenne des paires [min ; max], en ms. Verdict : règle de la fiche 6.3d (signes, étendue, seuil).');
  out.push('');
  out.push('Budgets du §11 : lecteur ou composant au p95 de chaque paire (état full), rendu des gouttes en écart GPU full − nodrops.');
  out.push('');
  out.push('| Moteur | Scène | Effectif | Gouttes (full) | Lecteur p95 | Budget CPU | Verdict CPU | GPU des gouttes | Budget GPU | Verdict GPU |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const g of report.groups) {
    const c = g.budgets.cpu, q = g.budgets.gpu;
    out.push(`| ${g.engine} | ${g.scene} | ${g.count} | ${f(g.states.full.drops?.mean, 0)} | ${fd(c, 3)} | ${f(c.threshold, 1)} | ${c.verdict} | ${fd(q, 3)} | ${f(q.threshold, 1)} | ${q.verdict} |`);
  }
  for (const g of report.groups) {
    out.push('');
    out.push(`### ${g.engine} ${g.scene} ${g.count}`);
    out.push('');
    out.push('| État | Images | Image moy. / p95 | Fil de jeu moy. / p95 / p99 / max | Fil de rendu moy. | GPU moy. / médiane / p95 | Composant moy. / p95 | Tâche de fond moy. | Gouttes | Visibles / en pause | Niveaux 0 / 1 / 2 | Appels / triangles | Mémoire (Mo) |');
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const s of STATES) {
      const x = g.states[s];
      if (!x.frames) continue;
      out.push(`| ${s} | ${x.frames} | ${f(x.dt_ms?.mean)} / ${f(x.dt_ms?.p95)} | ${f(x.game_ms?.mean)} / ${f(x.game_ms?.p95)} / ${f(x.game_ms?.p99)} / ${f(x.game_ms?.max)} | ${f(x.render_ms?.mean)} | ${f(x.gpu_ms?.mean)} / ${f(x.gpu_ms?.median)} / ${f(x.gpu_ms?.p95)} | ${f(x.component_ms?.mean, 3)} / ${f(x.component_ms?.p95, 3)} | ${f(x.async_ms?.mean, 3)} | ${f(x.drops?.mean, 0)} | ${f(x.visible?.mean, 1)} / ${f(x.paused?.mean, 1)} | ${f(x.lod0?.mean, 1)} / ${f(x.lod1?.mean, 1)} / ${f(x.lod2?.mean, 1)} | ${f(x.draw_calls?.mean, 0)} / ${f(x.triangles?.mean, 0)} | ${f(x.mem_mb?.mean, 0)} |`);
    }
    out.push('');
    out.push('| Écart par paire | Fil de jeu p95 | Fil de jeu moy. | Fil de rendu moy. | GPU moy. | GPU médiane | Image moy. |');
    out.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const [name, label] of [['total', 'full − bare'], ['drops', 'full − nodrops'], ['wetness', 'nodrops − bare']]) {
      const p = g.pairs[name];
      const c = (j) => `${fd(j, 3)} ${j.verdict}`;
      out.push(`| ${label} | ${c(p.game_p95)} | ${c(p.game_mean)} | ${c(p.render_mean)} | ${c(p.gpu_mean)} | ${c(p.gpu_median)} | ${c(p.dt_mean)} |`);
    }
    out.push('');
    out.push(g.disturbed.length
      ? `Passages perturbés (GPU > 1,5 × médiane sur plus de 5 % des images) : ${g.disturbed.map((d) => `paire ${d.pair} ${d.state} (${f(d.share * 100, 0)} %)`).join(', ')}.`
      : 'Aucun passage perturbé (GPU > 1,5 × médiane sur plus de 5 % des images).');
  }
  return out.join('\n') + '\n';
}

function main(argv) {
  const files = [];
  let outBase = '';
  const thresholds = { ...DEFAULT_THRESHOLDS };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') outBase = argv[++i];
    else if (argv[i] === '--seuil') {
      for (const kv of argv[++i].split(',')) {
        const [k, v] = kv.split('=');
        thresholds[k] = Number(v);
      }
    } else files.push(argv[i]);
  }
  if (!files.length) {
    console.error('usage : node tools/bench/load-report.mjs <a.csv> [b.csv …] [--out <base>] [--seuil plant=1,character=1.5]');
    process.exit(2);
  }
  const report = buildReport(files.map((p) => parseCsv(readFileSync(p, 'utf8'))), thresholds);
  report.sources = files;
  const md = toMarkdown(report);
  if (outBase) {
    writeFileSync(`${outBase}.md`, md);
    writeFileSync(`${outBase}.json`, JSON.stringify(report, null, 2) + '\n');
    console.log(`rapport : ${outBase}.md, ${outBase}.json`);
  }
  process.stdout.write(md);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
