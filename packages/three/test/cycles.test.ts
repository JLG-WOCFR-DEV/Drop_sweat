// Lot 6.3f : cycles de chargement et contrôles fonctionnels du lecteur, sans rendu. La mémoire du GPU et l'image se
// contrôlent dans le navigateur (tools/dist-check/run-cycles.mjs).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { BufferGeometry, BufferAttribute, Mesh, MeshStandardMaterial, MeshPhysicalNodeMaterial } from 'three/webgpu';
import { ARC_LANDED } from '@drop-sweat/format';
import { DropSweatPlayer, parseDropSweat } from '../src/index.ts';

// Fichier de référence (tools/golden) : sphère au-dessus d'un sol, sueur, boucle approchée de 5 s.
const bytes = new Uint8Array(readFileSync(new URL('../../../tools/golden/sphere-sweat.dsweat', import.meta.url)));
const asset = parseDropSweat(bytes);
const f = asset.file;
const LOG = !!process.env.DS_LOG;

function hostGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from(f.positions), 3));
  g.setIndex(new BufferAttribute(Uint32Array.from(f.indices), 1));
  g.setAttribute('uv', new BufferAttribute(new Float32Array((f.positions.length / 3) * 2), 2));
  return g;
}
const internals = (p: DropSweatPlayer) => (p as unknown as { buf: { id: Uint32Array; kind: Uint8Array; time: Float64Array; source: Int32Array } }).buf;
/** gouttes de la trame courante : clé (nature, identifiant, tick de piste) → indice */
function frameKeys(p: DropSweatPlayer): Map<string, number> {
  const b = internals(p), out = new Map<string, number>();
  for (let i = 0; i < p.stats.instances; i++) out.set(`${b.kind[i]}:${b.id[i]}:${Math.round(b.time[i])}`, i);
  return out;
}
/** arcs atterris : identifiant → tick d'atterrissage dans la boucle */
const landTick = new Map<number, number>();
{
  const L = Math.round(asset.meta.loopDuration * 120), A = f.arcs;
  for (let j = 0; j < A.count; j++) if (A.flags[j] & ARC_LANDED) landTick.set(A.id[j], (((A.t0[j] + A.duration[j]) % L) + L) % L);
}

describe('cycles de chargement (lot 6.3f)', () => {
  it('dix lecteurs successifs sur un maillage : matériau, géométrie et enfants d\'origine rendus à chaque fois', () => {
    const base = new MeshStandardMaterial({ color: 0x808080 });
    const geometry = hostGeometry();
    const host = new Mesh(geometry, base);
    let disposedWet = 0, disposedFields = 0, attrs = -1;
    for (let cycle = 0; cycle < 10; cycle++) {
      // chargement complet : fichier relu, lecteur créé, givre préparé, 60 images jouées
      const p = new DropSweatPlayer(parseDropSweat(bytes), host, { lod: { force: 0 } });
      p.prepareFrostSync();
      p.frost = 0.3;
      expect(host.material).not.toBe(base);
      (host.material as unknown as MeshPhysicalNodeMaterial).addEventListener('dispose', () => disposedWet++);
      p.field.geometry.addEventListener('dispose', () => disposedFields++);
      for (let i = 0; i < 60; i++) p.update(1 / 60);
      expect(p.stats.instances).toBeGreaterThan(0);
      p.dispose();
      p.dispose(); // second appel sans effet
      expect(host.material).toBe(base);
      expect(host.geometry).toBe(geometry);
      expect(host.children.length).toBe(0);
      // attribut dsFrost posé au premier cycle, réutilisé ensuite (pas de clone, pas d'attribut de plus)
      const n = Object.keys(geometry.attributes).length;
      if (attrs < 0) attrs = n;
      expect(n).toBe(attrs);
    }
    expect(disposedWet).toBe(10);
    expect(disposedFields).toBe(10);
  });

  it('matériau à nœuds de l\'hôte : nœuds d\'origine remis, rien d\'empilé d\'un lecteur à l\'autre', () => {
    const base = new MeshPhysicalNodeMaterial();
    const host = new Mesh(hostGeometry(), base);
    for (let cycle = 0; cycle < 3; cycle++) {
      const p = new DropSweatPlayer(asset, host, { lod: { force: 0 } });
      expect(host.material).toBe(base);
      expect(base.colorNode).not.toBeNull();
      p.update(0.1);
      p.dispose();
      expect(base.colorNode).toBeNull();
      expect(base.roughnessNode).toBeNull();
      expect(base.normalNode).toBeNull();
      expect(base.emissiveNode).toBeNull();
    }
  });

  it('nouveau lecteur sur le même maillage : aucune goutte ni humidité de l\'ancien', () => {
    const base = new MeshStandardMaterial();
    const host = new Mesh(hostGeometry(), base);
    const a = new DropSweatPlayer(asset, host, { lod: { force: 0 } });
    a.seek(2); a.update(0.1);
    const aMat = host.material as unknown as MeshPhysicalNodeMaterial;
    a.dispose();
    const b = new DropSweatPlayer(parseDropSweat(bytes), host, { lod: { force: 0 } });
    b.intensity = 0.4;
    b.seek(3.3); b.update(0.1);
    expect(host.children).toEqual([b.field]);
    expect(host.material).not.toBe(aMat);
    expect(b.wet!.material).toBe(host.material);
    // le nouveau matériau part de l'original, pas de celui de l'ancien lecteur
    expect((host.material as unknown as MeshPhysicalNodeMaterial).colorNode).not.toBe(aMat.colorNode);
    b.dispose();
    expect(host.material).toBe(base);
  });

  it('libération pendant prepareFrost : ni erreur ni accès tardif au maillage', async () => {
    const geometry = hostGeometry();
    const host = new Mesh(geometry, new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { lod: { force: 0 } });
    const frost = geometry.getAttribute('dsFrost') as BufferAttribute;
    const version = frost.version;
    const pending = p.prepareFrost();
    p.dispose();
    await expect(pending).resolves.toBeUndefined();
    expect(p.isFrostPrepared).toBe(false);
    expect(frost.version).toBe(version);
    // appels après libération : sans effet
    p.frost = 0.5;
    p.update(1 / 60);
    p.syncTime(1, 1 / 60);
    p.refreshFrostOrientation();
    p.prepareFrostSync();
    expect(p.isFrostPrepared).toBe(false);
    expect(frost.version).toBe(version);
    expect(host.geometry).toBe(geometry);
    expect(host.children.length).toBe(0);
  });
});

describe('contrôles fonctionnels (lot 6.3f)', () => {
  it('intensité 0, 0,3 et 1 : sous-ensemble par rang, fondu des gouttes posées', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
    const ratios: number[] = [];
    for (const t of [0.7, 2, 3.9]) {
      p.seek(t);
      p.intensity = 1; p.update(0);
      const all = frameKeys(p);
      p.intensity = 0.3; p.update(0);
      const part = frameKeys(p);
      p.intensity = 0; p.update(0);
      expect(p.stats.instances).toBe(0);
      expect(all.size).toBeGreaterThan(0);
      for (const k of part.keys()) expect(all.has(k)).toBe(true);
      ratios.push(part.size / all.size);
    }
    // rampe de 0 à 1 par pas de 0,01 : une goutte posée entre avec un fondu d'au plus 0,01 / RANK_FADE = 0,2
    p.seek(2);
    let prev = new Map<string, number>(), maxTrackFade = 0, arcsFull = 0, trackEntries = 0;
    const misc = p.field.misc, kind = internals(p).kind;
    for (let s = 0; s <= 100; s++) {
      p.intensity = s / 100; p.update(0);
      const cur = frameKeys(p);
      for (const [k, i] of cur) {
        if (prev.has(k)) continue;
        if (kind[i] === 0) { trackEntries++; maxTrackFade = Math.max(maxTrackFade, misc[i * 4]); }
        else if (misc[i * 4] >= 1) arcsFull++;
      }
      prev = cur;
    }
    if (LOG) console.log(`part à 0,3 : ${ratios.map((r) => (r * 100).toFixed(1) + ' %').join(', ')} ; entrées de pistes ${trackEntries}, fondu max ${maxTrackFade.toFixed(3)} ; arcs entrés sans fondu ${arcsFull}`);
    expect(trackEntries).toBeGreaterThan(0);
    expect(maxTrackFade).toBeLessThanOrEqual(0.2 + 1e-6);
  });

  it('séchage 1 : aucune goutte, humidité et buée nulles', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { lod: { force: 0 } });
    p.seek(2); p.update(0);
    expect(p.stats.instances).toBeGreaterThan(0);
    p.dryness = 1; p.update(1 / 60);
    expect(p.stats.instances).toBe(0);
    expect(p.field.visible).toBe(false);
    // le shader multiplie l'humidité et la buée par intensité × (1 − séchage) : 0 (l'image se compare dans le navigateur)
    expect(p.wet!.uniforms.dryness.value).toBe(1);
  });

  it('saut temporel : aucun impact de l\'intervalle sauté', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
    const L = p.evaluator.loopTicks;
    let played = 0;
    for (let i = 0; i < 300; i++) { p.update(1 / 60); played += p.impacts.length; }
    expect(played).toBeGreaterThan(0);
    for (const target of [0.2, 4.1, 1.3]) {
      const before = Math.round(p.time * 120);
      p.seek(target);
      p.update(1 / 60);
      // seuls les arcs qui atterrissent dans (cible, cible + 1/60] : rien entre l'ancien instant et la cible
      const pt = Math.round(target * 120), span = 2;
      for (const e of p.impacts) {
        const d = (((landTick.get(e.id)! - pt) % L) + L) % L;
        expect(d > 0 && d <= span, `impact ${e.id} hors de la fenêtre après le saut depuis le tick ${before}`).toBe(true);
      }
    }
  });

  it('trois tours de boucle : chaque arc atterri une fois par tour, à pas régulier et irrégulier', () => {
    const landed = landTick.size;
    expect(landed).toBeGreaterThan(0);
    for (const steps of [[1 / 60], [1 / 50, 1 / 70, 1 / 61, 1 / 90]]) {
      const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
      const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
      const L = p.evaluator.loopTicks;
      // tour k : ticks de boucle (kL, (k+1)L], compté par les retours à zéro du lecteur lui-même
      const perLap = [0, 0, 0, 0];
      let lap = 0, k = 0;
      while (lap < 3) {
        const prevTime = p.time, prevTick = prevTime * 120; // ticks fractionnaires, comme l'évaluateur
        p.update(steps[k++ % steps.length]);
        const wrapped = p.time < prevTime;
        if (wrapped) lap++;
        for (const e of p.impacts) {
          // arc atterri avant le raccord ou sur lui : tour précédent
          const te = landTick.get(e.id)!;
          perLap[wrapped && (te > prevTick || te === 0) ? lap - 1 : lap]++;
        }
      }
      perLap.length = 3;
      if (LOG) console.log(`pas ${steps.map((s) => (1 / s).toFixed(0)).join('/')} Hz : impacts par tour ${perLap.join(', ')} (arcs atterris ${landed})`);
      expect(perLap).toEqual([landed, landed, landed]);
    }
  });

  it('caméra détournée 5 s : pas de rafale au retour, trame identique à une évaluation neuve', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
    let maxSteady = 0;
    for (let i = 0; i < 120; i++) { p.update(1 / 60); maxSteady = Math.max(maxSteady, p.impacts.length); }
    // le lecteur Web ne se suspend pas hors champ : il évalue chaque image, quelle que soit la caméra
    let maxAway = 0;
    for (let i = 0; i < 300; i++) { p.update(1 / 60); maxAway = Math.max(maxAway, p.impacts.length); }
    p.update(1 / 60);
    const back = p.impacts.length;
    const ref = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force: 0 } });
    ref.seek(p.time); ref.update(0);
    expect(ref.stats.instances).toBe(p.stats.instances);
    const n = p.stats.instances * 4;
    expect(Array.from(p.field.posRadius.subarray(0, n))).toEqual(Array.from(ref.field.posRadius.subarray(0, n)));
    // une application qui cesse d'appeler update() puis passe tout le temps écoulé d'un coup (ici 4,5 s, au-delà de
    // maxImpactStepSeconds = 0,25 s) avance l'horloge sans émettre de rafale d'impacts ; Infinity restaure la collecte complète
    const q = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force: 0 } });
    q.update(1 / 60);
    q.update(4.5);
    const burstDefault = q.impacts.length;
    const qAll = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force: 0 }, maxImpactStepSeconds: Infinity });
    qAll.update(1 / 60);
    qAll.update(4.5);
    if (LOG) console.log(`impacts par image : max ${maxSteady} en régime, ${maxAway} caméra détournée, ${back} au retour ; update(4,5 s) : ${burstDefault} (défaut) / ${qAll.impacts.length} (Infinity)`);
    expect(maxAway).toBeLessThanOrEqual(Math.max(maxSteady, 2) * 2);
    expect(back).toBeLessThanOrEqual(Math.max(maxSteady, 2) * 2);
    expect(burstDefault).toBe(0);
    expect(qAll.impacts.length).toBeGreaterThan(0);
  });
});
