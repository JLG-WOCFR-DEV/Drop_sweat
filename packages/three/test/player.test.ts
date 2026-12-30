import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  BufferGeometry, BufferAttribute, BoxGeometry, Mesh, MeshStandardMaterial, SkinnedMesh, Skeleton, Bone, PerspectiveCamera,
  Vector3, Matrix4, Quaternion, DataTexture,
} from 'three/webgpu';
import { TRACK_CUT, TRACK_FADE_IN, ARC_LANDED, packDsweat } from '@drop-sweat/format';
import { DropSweatPlayer, hostPxPerMm, nextLod, lodDefaults, loadDropSweat, parseDropSweat } from '../src/index.ts';

// Fichier de référence (tools/golden) : sphère au-dessus d'un sol, sueur, boucle approchée de 5 s.
const bytes = new Uint8Array(readFileSync(new URL('../../../tools/golden/sphere-sweat.dsweat', import.meta.url)));
const asset = parseDropSweat(bytes);
const f = asset.file;

function hostGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from(f.positions), 3));
  g.setIndex(new BufferAttribute(Uint32Array.from(f.indices), 1));
  // canal d'UV de la carte (valeurs sans objet ici : le lecteur vérifie seulement sa présence)
  g.setAttribute('uv', new BufferAttribute(new Float32Array((f.positions.length / 3) * 2), 2));
  return g;
}
const internals = (p: DropSweatPlayer) => (p as unknown as { buf: { id: Uint32Array; kind: Uint8Array; time: Float64Array } }).buf;

describe('DropSweatPlayer', () => {
  it('rattachement exact sur l\'hôte d\'origine, humidité branchée', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { lod: { force: 0 } });
    expect(p.bindGap).toBe(0);
    expect(p.wet).not.toBeNull();
    expect(host.children).toContain(p.field);
    p.update(0.5);
    expect(p.stats.instances).toBeGreaterThan(100);
    expect(p.wet!.uniforms.time.value).toBeCloseTo(0.5, 9);
    p.dispose();
    expect(host.children).not.toContain(p.field);
  });

  it('raccord de boucle : aucune instance n\'apparaît ni ne disparaît en cours de piste sur 3 tours', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
    const L = p.evaluator.loopTicks, T = f.tracks, A = f.arcs;
    const trackOf = new Map<number, number>(), arcOf = new Map<number, number>();
    for (let j = 0; j < T.count; j++) trackOf.set(T.id[j], j);
    for (let j = 0; j < A.count; j++) arcOf.set(A.id[j], j);
    const buf = internals(p);
    let prev = new Map<string, [number, number, number, number]>();
    let pops = 0, seamsChecked = 0, maxJump = 0, maxJumpSeam = 0, maxRadJump = 0, impacts = 0;
    for (let k = 1; k <= 3 * L + 1; k++) {
      p.update(1 / 120);
      if (k <= 3 * L) impacts += p.impacts.length;
      const n = p.stats.instances, cur = new Map<string, [number, number, number, number]>();
      for (let i = 0; i < n; i++) {
        const o = i * 4, pr = p.field.posRadius;
        cur.set(`${buf.kind[i]}:${buf.id[i]}:${Math.round(buf.time[i])}`, [pr[o], pr[o + 1], pr[o + 2], pr[o + 3]]);
      }
      const seam = k % L === 0;
      if (seam) seamsChecked++;
      if (k > 1) {
        // apparitions : uniquement au premier instant d'une piste ou d'un arc
        for (const [key] of cur) {
          const [kind, id, t] = key.split(':').map(Number);
          if (prev.has(`${kind}:${id}:${t - 1}`)) continue;
          const t0 = kind === 0 ? T.t0[trackOf.get(id)!] : A.t0[arcOf.get(id)!];
          if (t !== t0 && !(t0 === 0 && t === L)) pops++;
        }
        // disparitions : uniquement au dernier instant (mort, atterrissage, fin de coupe)
        for (const [key, a] of prev) {
          const [kind, id, t] = key.split(':').map(Number);
          const b = cur.get(`${kind}:${id}:${t + 1}`);
          if (b) {
            const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
            maxJump = Math.max(maxJump, d); if (seam) maxJumpSeam = Math.max(maxJumpSeam, d);
            if (kind === 0) maxRadJump = Math.max(maxRadJump, Math.abs(b[3] - a[3]) / Math.max(a[3], 1e-4));
            continue;
          }
          const end = kind === 0 ? T.t1[trackOf.get(id)!] : A.t0[arcOf.get(id)!] + A.duration[arcOf.get(id)!];
          if (t + 1 !== end) pops++;
        }
      }
      prev = cur;
    }
    const landed = Array.from(A.flags).filter((x) => x & ARC_LANDED).length;
    if (process.env.DS_LOG) console.log(`raccords ${seamsChecked}, sauts max ${(maxJump * 1e3).toFixed(3)} mm (raccord ${(maxJumpSeam * 1e3).toFixed(3)} mm), rayon ${(maxRadJump * 100).toFixed(2)} %, impacts ${impacts}`);
    expect(seamsChecked).toBe(3);
    expect(pops).toBe(0);
    expect(maxJumpSeam).toBeLessThanOrEqual(maxJump);
    expect(impacts).toBe(3 * landed);
  });

  it('fondus : une fenêtre de fin de vie entre à 1/36 de son rayon, une piste coupée en sort à 1/36', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
    const buf = internals(p), L = p.evaluator.loopTicks, T = f.tracks, K = f.keys;
    const ratioAt = (j: number, tk: number, key: number) => {
      p.seek((tk % L) / 120);
      p.update(0);
      for (let i = 0; i < p.stats.instances; i++) {
        if (buf.kind[i] === 0 && buf.id[i] === T.id[j] && Math.round(buf.time[i]) === tk) return p.field.posRadius[i * 4 + 3] / (K.radius[key] * 1e-6);
      }
      return NaN;
    };
    let fadeIn = 0, cut = 0, worst = 0;
    for (let j = 0; j < T.count && fadeIn + cut < 80; j++) {
      const k0 = T.keyStart[j], k1 = k0 + T.keyCount[j] - 1;
      if (T.flags[j] & TRACK_FADE_IN && fadeIn < 40) { worst = Math.max(worst, ratioAt(j, T.t0[j], k0)); fadeIn++; }
      if (T.flags[j] & TRACK_CUT && cut < 40) { worst = Math.max(worst, ratioAt(j, T.t1[j] - 1, k1)); cut++; }
    }
    expect(fadeIn).toBeGreaterThan(0);
    // 0,3 s de fondu : 1/36 du rayon au premier ou au dernier tick (à l'interpolation près)
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(0.04);
  });

  it("canal d'UV de la carte (META.uvChannel) : défaut du fichier, hôte sans ce canal signalé", () => {
    const uv1Asset = { ...asset, meta: { ...asset.meta, uvChannel: 1 as const } };
    const warnings: string[] = [];
    const bare = new DropSweatPlayer(uv1Asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { lod: { force: 0 }, onWarning: (w) => warnings.push(w) });
    expect(warnings.some((w) => /canal d'UV 1/.test(w))).toBe(true);
    bare.dispose();
    // hôte exporté avec l'atlas du bake dans uv1 : aucun avertissement ; option explicite prioritaire sur le fichier
    const g = hostGeometry();
    g.setAttribute('uv1', new BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    warnings.length = 0;
    new DropSweatPlayer(uv1Asset, new Mesh(g, new MeshStandardMaterial()), { lod: { force: 0 }, onWarning: (w) => warnings.push(w) }).dispose();
    new DropSweatPlayer(uv1Asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { lod: { force: 0 }, uvChannel: 'uv', onWarning: (w) => warnings.push(w) }).dispose();
    expect(warnings).toEqual([]);
  });

  it("support animé (META.pose) : instant du clip et suivi de l'horloge d'animation", () => {
    // boucle de 5 s, clip de 1 s joué 5 fois par période : un même instant du clip revient toutes les secondes
    const posedAsset = { ...asset, meta: { ...asset.meta, pose: { clip: 'sway', duration: 1, cycles: 5 } } };
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(posedAsset, host, { wetness: false, lod: { force: 0 } });
    expect(p.poseClock).toEqual({ duration: 1, cycles: 5, forcing: 5, loop: 5 });
    p.seek(2.25);
    expect(p.clipTime).toBeCloseTo(0.25, 12);
    // l'horloge d'animation commande : copie la plus proche du temps précédent, retour de boucle compris
    let clip = 0.1;
    p.followClip = () => clip;
    p.seek(2.9); p.update(0.016);
    expect(p.time).toBeCloseTo(3.1, 12);
    clip = 0.95; p.update(0.016);
    expect(p.time).toBeCloseTo(2.95, 12);
    p.seek(4.95); clip = 0.05; p.update(0.016);
    expect(p.time).toBeCloseTo(0.05, 12);
    expect(p.clipTime).toBeCloseTo(0.05, 12);
    // support immobile : pas d'horloge de clip, followClip sans effet
    const still = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force: 0 } });
    expect(still.clipTime).toBeNull();
    still.followClip = () => 0.5; still.update(0.25);
    expect(still.time).toBeCloseTo(0.25, 12);
  });

  it('SkinnedMesh : les gouttes suivent l\'os sans retard', () => {
    const g = hostGeometry();
    const nV = g.getAttribute('position').count;
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(nV * 4), 4));
    const w = new Float32Array(nV * 4); for (let i = 0; i < nV; i++) w[i * 4] = 1;
    g.setAttribute('skinWeight', new BufferAttribute(w, 4));
    const bone = new Bone();
    const sk = new SkinnedMesh(g, new MeshStandardMaterial());
    sk.add(bone);
    sk.bind(new Skeleton([bone]));
    const ref = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force: 0 } });
    const p = new DropSweatPlayer(asset, sk, { wetness: false, lod: { force: 0 } });
    // pose : rotation de 40° autour de z et translation, appliquées à l'os seulement (le maillage ne bouge pas)
    bone.position.set(0.02, -0.01, 0.03);
    bone.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), (40 * Math.PI) / 180);
    const M = new Matrix4().compose(bone.position, bone.quaternion, new Vector3(1, 1, 1));
    const R = new Quaternion().copy(bone.quaternion);
    ref.update(1.7); p.update(1.7); // os mis à jour par le lecteur dans update()
    expect(p.stats.instances).toBe(ref.stats.instances);
    let worstP = 0, worstN = 0;
    const v = new Vector3(), nn = new Vector3();
    for (let i = 0; i < ref.stats.instances; i++) {
      if (ref.field.misc[i * 4 + 1] > 0) continue; // arcs : trajectoire monde, ne suivent pas l'os (PLAN)
      const o = i * 4, a = ref.field.posRadius, b = p.field.posRadius;
      v.set(a[o], a[o + 1], a[o + 2]).applyMatrix4(M);
      worstP = Math.max(worstP, Math.hypot(b[o] - v.x, b[o + 1] - v.y, b[o + 2] - v.z));
      const an = ref.field.normalStretch, bn = p.field.normalStretch;
      nn.set(an[o], an[o + 1], an[o + 2]).applyQuaternion(R);
      worstN = Math.max(worstN, Math.hypot(bn[o] - nn.x, bn[o + 1] - nn.y, bn[o + 2] - nn.z));
    }
    expect(worstP).toBeLessThan(1e-6);
    expect(worstN).toBeLessThan(1e-5);
  });

  it('SkinnedMesh hors champ : la sphère de Three.js décide, jamais calculée à sa place avant la mise à jour des os', () => {
    const g = hostGeometry(), nV = g.getAttribute('position').count;
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(nV * 4), 4));
    const w = new Float32Array(nV * 4); for (let i = 0; i < nV; i++) w[i * 4] = 1;
    g.setAttribute('skinWeight', new BufferAttribute(w, 4));
    const bone = new Bone(), sk = new SkinnedMesh(g, new MeshStandardMaterial());
    sk.add(bone); sk.bind(new Skeleton([bone]));
    const p = new DropSweatPlayer(asset, sk, { wetness: false, lod: { force: 0 } });
    // pose décalée de 2 m par l'os, pas encore reportée dans ses matrices (première image)
    bone.position.set(2, 0, 0);
    const cam = new PerspectiveCamera(35, 1.6, 0.01, 100); cam.position.set(2, 0, 1.2);
    p.update(1 / 60, cam);
    expect(p.stats.offscreen).toBe(false);
    expect(sk.boundingSphere).toBeNull();
    // premier rendu de Three.js : sphère de la pose
    sk.updateMatrixWorld(true); sk.computeBoundingSphere();
    expect(sk.boundingSphere!.center.x).toBeCloseTo(2, 2);
    p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(false);
    cam.lookAt(2, 0, 10);
    p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(true);
  });

  it('niveaux de détail : seuils, hystérésis, humidité constante au loin', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    host.updateMatrixWorld();
    const renderer = { getDrawingBufferSize: (v: { x: number; y: number; set(x: number, y: number): unknown }) => { v.set(1280, 800); return v; } };
    const p = new DropSweatPlayer(asset, host, { renderer: renderer as never });
    const cam = new PerspectiveCamera(35, 1.6, 0.01, 100);
    const at = (d: number) => { cam.position.set(0, 0, d); cam.updateMatrixWorld(); p.update(1 / 60, cam); return p.stats.lod; };
    // 800 px / (2·d·tan 17,5°) : 4 px/mm vers 0,32 m de la boîte, 4,6 px/mm vers 0,28 m, 0,5 px/mm vers 2,54 m (face z = 0,22 m)
    expect(at(0.5)).toBe(0);
    expect(p.wet!.uniforms.microMask.value).toBe(1);
    expect(at(1.2)).toBe(1);
    expect(p.wet!.uniforms.microMask.value).toBe(0);
    const n1 = p.stats.instances;
    expect(at(0.5)).toBe(1); // hystérésis : 4,53 px/mm, il faut repasser 15 % au-dessus du seuil (4,60)
    expect(at(0.45)).toBe(0);
    expect(at(8)).toBe(2);
    expect(p.stats.instances).toBe(0);
    expect(p.wet!.uniforms.wetOverride.value).toBe(asset.meta.wetMean);
    expect(at(1.2)).toBe(1);
    expect(p.wet!.uniforms.wetOverride.value).toBe(-1);
    expect(n1).toBeGreaterThan(0);
    // niveau imposé (banc de charge, lot 6.3d) : prime sur la caméra, puis rend la main
    p.forceLod = 2;
    expect(at(0.45)).toBe(2);
    expect(p.stats.instances).toBe(0);
    expect(p.wet!.uniforms.wetOverride.value).toBe(asset.meta.wetMean);
    // champ vide masqué : sinon la copie de l'image pour la réfraction des gouttes se paie quand même (lot 6.3e)
    expect(p.field.visible).toBe(false);
    p.forceLod = undefined;
    expect(at(0.45)).toBe(0);
    expect(p.stats.instances).toBeGreaterThan(0);
    expect(p.field.visible).toBe(true);
    // lot 6.4b : carte gardée de loin, sans aucune goutte évaluée ; réglable en cours de lecture
    p.wetMapAtLod2 = true;
    p.forceLod = 2;
    at(0.5);
    expect(p.wet!.uniforms.wetOverride.value).toBe(-1);
    expect(p.wet!.uniforms.time.value).toBe(p.time);
    expect(p.stats.instances).toBe(0);
    expect(p.field.visible).toBe(false);
  });

  it('intensité et sécheresse : part des gouttes et force de l\'humidité', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { lod: { force: 0 } });
    p.seek(2); p.update(0);
    const all = p.stats.instances;
    p.intensity = 0.5; p.update(0);
    const half = p.stats.instances;
    p.intensity = 0.25; p.update(0);
    const quarter = p.stats.instances;
    p.intensity = 1; p.dryness = 0.5; p.update(0);
    expect(p.stats.instances).toBe(half);
    expect(p.wet!.uniforms.dryness.value).toBe(0.5);
    p.dryness = 1; p.update(0);
    expect(p.stats.instances).toBe(0);
    // rangs des gouttes vivantes biaisés vers le bas (la fusion garde le plus petit) : part non proportionnelle
    expect(quarter).toBeGreaterThan(0);
    expect(quarter).toBeLessThan(half);
    expect(half).toBeLessThan(all);
  });

  it('lumière sur la goutte (lot 6.4a) : directLight borné et paramètres de bord/caustique', () => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    const p = new DropSweatPlayer(asset, host, { wetness: false, lod: { force: 0 } });
    const du = p.field.material.dropUniforms;
    expect(p.directLight).toBe(1);
    expect(du.causticGain.value).toBeGreaterThan(0);
    expect(du.rimSide.value).toBe(1);
    expect(du.rimView.value).toBeGreaterThan(0);
    p.directLight = 0.35;
    expect(du.directLight.value).toBeCloseTo(0.35, 6);
    p.directLight = -2;
    expect(p.directLight).toBe(0);
    p.directLight = 5;
    expect(p.directLight).toBe(1);
    p.dispose();
  });

  it('distance à la boîte englobante (lot 7.2d) : support plat, tourné ou retourné, sans blocage dans la sphère', () => {
    // appui de fenêtre de Raider (1,77 × 0,09 × 0,20 m) : rayon de sphère ≈ 0,89 m ; caméra à 0,60 m devant la face
    const renderer = { getDrawingBufferSize: (v: { set(x: number, y: number): unknown }) => { v.set(1280, 800); return v; } } as never;
    const cam = new PerspectiveCamera(35, 1.6, 0.01, 100);
    const expected = (800 / (2 * 0.6 * Math.tan((35 * Math.PI) / 360))) * 1e-3;
    const opts = lodDefaults();

    const sill = new Mesh(new BoxGeometry(1.77, 0.09, 0.20), new MeshStandardMaterial());
    sill.updateMatrixWorld();
    cam.position.set(0, 0, 0.70); // 0,60 m devant z = +0,10, mais à 0,70 m < 0,89 m du centre (dans la sphère)
    cam.updateMatrixWorld();
    const pxAligned = hostPxPerMm(sill, cam, renderer);
    expect(pxAligned).toBeCloseTo(expected, 3);
    expect(nextLod(0, pxAligned, opts)).toBe(1);

    // même appui tourné de 45° autour de Y : la boîte locale orientée reste juste, pas de gonflement AABB monde
    sill.rotation.y = Math.PI / 4;
    sill.updateMatrixWorld();
    cam.position.set(0.70 * Math.SQRT1_2, 0, 0.70 * Math.SQRT1_2);
    cam.updateMatrixWorld();
    const pxRotated = hostPxPerMm(sill, cam, renderer);
    expect(pxRotated).toBeCloseTo(expected, 3);
    expect(nextLod(0, pxRotated, opts)).toBe(1);

    // même appui retourné (échelle négative comme la vitre de Raider)
    sill.rotation.y = 0;
    sill.scale.set(1, 1, -1);
    sill.updateMatrixWorld();
    cam.position.set(0, 0, 0.70);
    cam.updateMatrixWorld();
    expect(hostPxPerMm(sill, cam, renderer)).toBeCloseTo(expected, 3);

    // caméra dans la boîte : plancher 1 mm, valeur finie ; géométrie vide : finie aussi
    cam.position.set(0, 0, 0);
    cam.updateMatrixWorld();
    const inside = hostPxPerMm(sill, cam, renderer);
    expect(Number.isFinite(inside)).toBe(true);
    expect(inside).toBeGreaterThan(1000);
    const empty = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
    empty.updateMatrixWorld();
    cam.position.set(0, 0, 1);
    cam.updateMatrixWorld();
    expect(Number.isFinite(hostPxPerMm(empty, cam, renderer))).toBe(true);
  });
});

describe('poids Web (lot 7.4)', () => {
  it('un .dsweatz ou un simple gzip se lit comme le fichier brut', async () => {
    const url = (b: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(b).toString('base64')}`;
    const [raw, zipped, web] = await Promise.all([bytes, gzipSync(bytes), gzipSync(packDsweat(bytes))].map((b) => loadDropSweat(url(b))));
    expect(zipped.file).toEqual(raw.file);
    expect(web.file).toEqual(raw.file);
  });

  it("deux lecteurs du même fichier partagent la carte d'humidité, libérée avec le dernier", () => {
    const own = parseDropSweat(bytes); // sans les lecteurs des autres essais
    const make = () => new DropSweatPlayer(own, new Mesh(hostGeometry(), new MeshStandardMaterial()), { lod: { force: 0 } });
    const freed = vi.spyOn(DataTexture.prototype, 'dispose');
    const maps = () => freed.mock.contexts.filter((t) => (t as DataTexture).image.data === own.file.wetMap!.data).length;
    const a = make(), b = make();
    a.dispose(); a.dispose();
    expect(maps()).toBe(0);
    b.dispose();
    expect(maps()).toBe(1);
    make().dispose();
    expect(maps()).toBe(2);
    freed.mockRestore();
  });
});
