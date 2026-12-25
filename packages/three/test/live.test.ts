import { describe, it, expect } from 'vitest';
import {
  CylinderGeometry, SphereGeometry, BufferAttribute, Mesh, MeshStandardMaterial, SkinnedMesh, Skeleton, Bone,
  Vector3, Quaternion, Euler, type BufferGeometry,
} from 'three/webgpu';
import { DropSim, DEAD, RUNNING, DT, PRESETS, DEFAULT_PARAMS, computeExposure, type DropParams } from '@drop-sweat/core';
import { DropSweatLive } from '../src/index.ts';

// Sueur rapide : gouttes qui coulent en moins d'une seconde sur un support de 10 cm.
const FAST: Partial<DropParams> = { siteDensity: 60000, growthRate: 4e-9, siteDelayMin: 0, siteDelayMax: 0.3, seed: 7 };

function cylinder(): BufferGeometry { return new CylinderGeometry(0.05, 0.05, 0.12, 32, 12, true); }

/** FNV-1a sur l'état des gouttes vivantes (positions barycentriques, vitesses, volumes). */
function stateHash(sim: DropSim): number {
  let h = 0x811c9dc5;
  const mix = (x: number) => { const b = new Uint8Array(new Float64Array([x]).buffer); for (const c of b) h = Math.imul(h ^ c, 16777619) >>> 0; };
  for (let i = 0; i < sim.used; i++) {
    mix(sim.state[i]);
    if (sim.state[i] === DEAD) continue;
    mix(sim.tri[i]); mix(sim.u[i]); mix(sim.v[i]); mix(sim.vol[i]);
    mix(sim.vel[i * 3]); mix(sim.vel[i * 3 + 1]); mix(sim.vel[i * 3 + 2]);
  }
  return h;
}

/** vitesse moyenne des gouttes qui coulent (repère du solveur) */
function meanRunVel(sim: DropSim): { n: number; v: Vector3 } {
  const v = new Vector3(); let n = 0;
  for (let i = 0; i < sim.used; i++) if (sim.state[i] === RUNNING) { v.x += sim.vel[i * 3]; v.y += sim.vel[i * 3 + 1]; v.z += sim.vel[i * 3 + 2]; n++; }
  return { n, v: n ? v.divideScalar(n) : v };
}

describe('DropSweatLive', () => {
  it('hôte tourné : gravité ramenée dans son repère, état identique au bit près à un DropSim direct', () => {
    const host = new Mesh(cylinder(), new MeshStandardMaterial());
    host.quaternion.setFromEuler(new Euler(0.7, 0.2, -0.4));
    const live = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 0 }, maxStepMs: 1e9 });
    for (let k = 0; k < 240; k++) live.update(DT);
    expect(live.sim.tick).toBe(240);
    expect(live.stats.instances).toBeGreaterThan(50);

    // même chemin que le mode live : rotation monde de l'hôte (décomposée de matrixWorld)
    const g = new Vector3(0, -9.81, 0).applyQuaternion(host.getWorldQuaternion(new Quaternion()).invert());
    expect(live.sim.gravity[0]).toBe(g.x);
    const ref = new DropSim(live.proxy, { ...DEFAULT_PARAMS, ...PRESETS.sweat, ...FAST, gravity: [g.x, g.y, g.z] });
    for (let k = 0; k < 240; k++) ref.step();
    expect(ref.alive).toBe(live.sim.alive);
    expect(stateHash(live.sim)).toBe(stateHash(ref));
    // les gouttes qui coulent descendent dans le monde
    const m = meanRunVel(live.sim);
    expect(m.n).toBeGreaterThan(5);
    expect(m.v.applyQuaternion(host.quaternion).normalize().y).toBeLessThan(-0.8);
    live.dispose();
  });

  it('gravité suivie à chaque image quand l\'hôte tourne en continu', () => {
    const host = new Mesh(cylinder(), new MeshStandardMaterial());
    const live = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 0 }, maxStepMs: 1e9 });
    const q = new Quaternion(), g = new Vector3();
    let maxErr = 0;
    for (let k = 0; k < 360; k++) {
      host.rotation.set(Math.sin(k / 60) * 1.2, 0, k / 90); // bascule et roulis continus
      live.update(1 / 60);
      g.set(0, -9.81, 0).applyQuaternion(host.getWorldQuaternion(q).invert());
      maxErr = Math.max(maxErr, Math.abs(live.sim.gravity[0] - g.x), Math.abs(live.sim.gravity[1] - g.y), Math.abs(live.sim.gravity[2] - g.z));
    }
    expect(maxErr).toBe(0);
    expect(live.sim.tick).toBe(720);
    expect(live.stats.ticks).toBe(2);
  });

  it("fusions : transition d'absorption au rendu (fantômes, rampe de rayon), solveur inchangé ; mergeBlend 0 = instantané", () => {
    const mk = (mergeBlend: number) => new DropSweatLive(new Mesh(cylinder(), new MeshStandardMaterial()), { params: { ...FAST, mergeBlend }, wetness: false, lod: { force: 0 }, maxStepMs: 1e9 });
    const a = mk(0.1), b = mk(0);
    let ghostFrames = 0, ramped = 0;
    for (let k = 0; k < 480; k++) {
      a.update(DT); b.update(DT);
      expect(stateHash(a.sim)).toBe(stateHash(b.sim)); // le solveur ne voit pas la transition
      const blend = a.mergeBlend, sim = a.sim;
      expect(b.mergeBlend.ghosts.length).toBe(0);
      // instances = gouttes vivantes + fantômes de rayon non nul + arcs, tous visibles à l'intensité 1
      let drops = 0;
      for (let i = 0; i < sim.used; i++) if (sim.state[i] !== DEAD && sim.rank[i] < 1) {
        drops++;
        const r = blend.displayRadius(i), rt = sim.radiusOf(sim.vol[i]);
        expect(r).toBeLessThanOrEqual(rt);
        if (r < rt) ramped++;
      }
      const ghosts = blend.ghosts.filter((g) => g.rank < 1 && blend.progress(g) < 1).length;
      let arcs = 0;
      for (let j = 0; j < sim.arcUsed; j++) if (sim.arcAlive[j] && sim.arcRank[j] < 1) arcs++;
      expect(a.stats.instances).toBe(drops + ghosts + arcs);
      if (ghosts) ghostFrames++;
      for (const g of blend.ghosts) expect(g.n).toBeLessThanOrEqual(12);
    }
    expect(ghostFrames).toBeGreaterThan(20);
    expect(ramped).toBeGreaterThan(20);
    a.dispose(); b.dispose();
  });

  it('support skinné : solveur sur la pose (gravité retournée), gouttes dessinées sur la surface déformée', () => {
    const geo = cylinder();
    const n = geo.getAttribute('position').count;
    geo.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(n * 4), 4));
    const w = new Float32Array(n * 4); for (let i = 0; i < n; i++) w[i * 4] = 1;
    geo.setAttribute('skinWeight', new BufferAttribute(w, 4));
    const bone = new Bone();
    const host = new SkinnedMesh(geo, new MeshStandardMaterial());
    host.add(bone);
    host.bind(new Skeleton([bone]));
    // os retourné (180° autour de z) et décalé : la surface de repos est tête en bas
    bone.position.set(0.02, 0.3, 0);
    bone.rotation.set(0, 0, Math.PI);

    const live = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 0 }, maxStepMs: 1e9 });
    expect(live.posed).not.toBeNull();
    for (let k = 0; k < 240; k++) live.update(DT);

    // proxy posé = transformation de l'os appliquée au repos
    const px = live.proxy, P = live.posed!.pos;
    const M = bone.matrixWorld.clone();
    const v = new Vector3();
    let maxPose = 0;
    for (let i = 0; i < px.nVerts; i++) {
      v.set(px.pos[i * 3], px.pos[i * 3 + 1], px.pos[i * 3 + 2]).applyMatrix4(M);
      maxPose = Math.max(maxPose, Math.abs(v.x - P[i * 3]), Math.abs(v.y - P[i * 3 + 1]), Math.abs(v.z - P[i * 3 + 2]));
    }
    expect(maxPose).toBeLessThan(1e-6);

    // dans le repère de repos, les gouttes coulent vers +y (gravité vue par la surface retournée)
    const m = meanRunVel(live.sim);
    expect(m.n).toBeGreaterThan(5);
    expect(m.v.normalize().y).toBeGreaterThan(0.8);

    // chaque goutte posée est l'image de sa position de repos par l'os
    const pr = live.field.posRadius, out = [0, 0, 0];
    let k = 0, maxDraw = 0;
    for (let i = 0; i < live.sim.used && k < live.stats.instances; i++) {
      if (live.sim.state[i] === DEAD) continue;
      live.sim.position(i, out);
      v.set(out[0], out[1], out[2]).applyMatrix4(M);
      maxDraw = Math.max(maxDraw, Math.abs(v.x - pr[k * 4]), Math.abs(v.y - pr[k * 4 + 1]), Math.abs(v.z - pr[k * 4 + 2]));
      k++;
    }
    expect(k).toBeGreaterThan(50);
    expect(maxDraw).toBeLessThan(1e-6);
  });

  it('pose du proxy identique à SkinnedMesh.applyBoneTransform (deux os, poids mélangés, hôte déplacé)', () => {
    const geo = cylinder(), pos = geo.getAttribute('position'), n = pos.count;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { const w = Math.min(1, Math.max(0, pos.getY(i) / 0.12 + 0.5)); si[i * 4 + 1] = 1; sw[i * 4] = 1 - w; sw[i * 4 + 1] = w; }
    geo.setAttribute('skinIndex', new BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));
    const b0 = new Bone(), b1 = new Bone(); b0.add(b1); b1.position.y = 0.06;
    const host = new SkinnedMesh(geo, new MeshStandardMaterial());
    host.add(b0); host.bind(new Skeleton([b0, b1]));
    const live = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 0 }, maxStepMs: 1e9 });
    host.position.set(1, 2, 3); host.rotation.set(0.3, 0.5, 0.1);
    b0.rotation.set(0.2, 0, 0.1); b1.rotation.set(0.6, 0.3, -0.4);
    live.update(DT);
    const v = new Vector3(), P = live.posed!.pos, px = live.proxy;
    let max = 0;
    for (let i = 0; i < px.nVerts; i++) {
      const s = px.proxyToSource[i];
      v.fromBufferAttribute(pos, s);
      host.applyBoneTransform(s, v);
      max = Math.max(max, Math.abs(v.x - P[i * 3]), Math.abs(v.y - P[i * 3 + 1]), Math.abs(v.z - P[i * 3 + 2]));
    }
    expect(max).toBeLessThan(1e-7); // pos est en Float32
  });

  it('plafond de ticks par image, temps en retard abandonné, pause et niveau 2 gelés', () => {
    const host = new Mesh(new SphereGeometry(0.05, 24, 16), new MeshStandardMaterial());
    const live = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 0 }, maxStepMs: 1e9 });
    live.update(1);
    expect(live.stats.ticks).toBe(4);
    expect(live.stats.dropped).toBe(116);
    expect(live.sim.tick).toBe(4);
    live.update(1 / 240);
    expect(live.sim.tick).toBe(4); // demi-tick en réserve
    live.update(1 / 240);
    expect(live.sim.tick).toBe(5);
    live.paused = true;
    live.update(0.1);
    expect(live.sim.tick).toBe(5);
    live.paused = false;

    const far = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 2 } });
    far.update(0.1);
    expect(far.sim.tick).toBe(0);
    expect(far.stats.instances).toBe(0);
  });

  it('inertie : accélération de l\'hôte retranchée à la gravité, téléportation sans à-coup', () => {
    const host = new Mesh(cylinder(), new MeshStandardMaterial());
    const live = new DropSweatLive(host, { params: FAST, wetness: false, lod: { force: 0 }, inertia: 1, inertiaSmoothing: 0.05, maxStepMs: 1e9 });
    const dt = 1 / 60;
    let t = 0;
    for (let k = 0; k < 60; k++) { t += dt; host.position.x = 2.5 * t * t; host.updateMatrixWorld(); live.update(dt); } // a = 5 m/s²
    expect(live.acceleration.x).toBeCloseTo(5, 1);
    expect(live.sim.gravity[0]).toBeCloseTo(-5, 1);
    expect(live.sim.gravity[1]).toBeCloseTo(-9.81, 6);
    host.position.x += 10; host.updateMatrixWorld(); live.update(dt);
    expect(live.acceleration.length()).toBe(0);
    expect(live.sim.gravity[0]).toBe(0);
  });

  it("pluie : direction monde dans le repère de l'hôte, exposition recalculée par tranches au-delà du seuil", () => {
    const host = new Mesh(new SphereGeometry(0.05, 48, 32), new MeshStandardMaterial());
    host.rotation.x = 0.3; host.updateMatrixWorld();
    const live = new DropSweatLive(host, { preset: 'lightRain', wetness: false, lod: { force: 0 }, worldRainDirection: new Vector3(0, -1, 0), rainBudgetMs: 0 });
    const objDir = () => new Vector3(0, -1, 0).applyQuaternion(host.getWorldQuaternion(new Quaternion()).invert());
    // à la création : direction monde ramenée dans le repère de l'hôte déjà tourné
    expect(live.sim.p.rainDir[1]).toBeCloseTo(objDir().y, 12);
    live.update(DT);
    expect(live.stats.rainRebuilds).toBe(0);
    host.rotation.x = 0.3 + (5 * Math.PI) / 180; host.updateMatrixWorld();
    live.update(DT);
    expect(live.stats.rainRebuilds).toBe(0); // sous le seuil de 8°
    host.rotation.set(0, 0, Math.PI / 2); host.updateMatrixWorld();
    const d = objDir(), before = live.sim.p.rainDir.slice();
    let frames = 0;
    while (live.stats.rainRebuilds === 0 && frames < 100) { live.update(DT); frames++; }
    // budget nul : une tranche de 256 triangles par image (3 008 triangles → 12 images)
    expect(frames).toBe(Math.ceil(live.proxy.nTris / 256));
    expect(before[0]).not.toBeCloseTo(d.x, 3);
    expect(live.sim.p.rainDir[0]).toBeCloseTo(d.x, 12);
    expect(live.sim.p.rainDir[1]).toBeCloseTo(d.y, 12);
    // même exposition que le calcul d'un bloc, et seuls les triangles qui font face à la pluie sont tirés
    const ref = computeExposure(live.proxy, live.sim.p.rainDir[0], live.sim.p.rainDir[1], live.sim.p.rainDir[2]);
    expect(Array.from(live.sim.exposure!)).toEqual(Array.from(ref));
    const px = live.proxy, alias = live.sim.rainAlias!;
    let facing = 0;
    for (const t of alias.tris) if (px.n[t * 3] * d.x + px.n[t * 3 + 1] * d.y + px.n[t * 3 + 2] * d.z < 0) facing++;
    expect(alias.tris.length).toBeGreaterThan(500);
    expect(facing).toBe(alias.tris.length);
  });

  it('pluie : une direction modifiée sans être unitaire garde le même seuil ; nulle, elle est ignorée', () => {
    const host = new Mesh(cylinder(), new MeshStandardMaterial());
    const live = new DropSweatLive(host, { preset: 'lightRain', wetness: false, lod: { force: 0 }, worldRainDirection: new Vector3(0, -1, 0), rainBudgetMs: 1e9, maxStepMs: 1e9 });
    live.worldRainDirection.set(0, -0.2, 0); // même direction, cinq fois plus courte
    live.update(DT);
    live.worldRainDirection.set(0, 0, 0);
    live.update(DT);
    expect(live.stats.rainRebuilds).toBe(0);
    live.worldRainDirection.set(3, -3, 0); // 45°
    live.update(DT);
    expect(live.stats.rainRebuilds).toBe(1);
    expect(live.sim.p.rainDir[0]).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it('gravité nulle : gouttes finies, sans poids', () => {
    const live = new DropSweatLive(new Mesh(cylinder(), new MeshStandardMaterial()), { params: FAST, wetness: false, lod: { force: 0 }, worldGravity: new Vector3(), maxStepMs: 1e9 });
    for (let k = 0; k < 120; k++) live.update(DT);
    const n = live.stats.instances;
    expect(n).toBeGreaterThan(50);
    expect(live.field.posRadius.subarray(0, n * 4).every(Number.isFinite)).toBe(true);
    expect(live.field.dirPend.subarray(0, n * 4).every(Number.isFinite)).toBe(true);
  });

  it('séchage et masque : mêmes effets que le lecteur de boucle', () => {
    const geo = cylinder(), pos = geo.getAttribute('position');
    const mask = Float32Array.from({ length: pos.count }, (_, i) => (pos.getY(i) > 0 ? 1 : 0));
    const live = new DropSweatLive(new Mesh(geo, new MeshStandardMaterial()), { params: FAST, mask, lod: { force: 0 }, wetRes: 64, maxStepMs: 1e9 });
    for (let k = 0; k < 120; k++) live.update(DT);
    const all = live.stats.instances;
    live.dryness = 0.5; live.update(0);
    expect(live.stats.instances).toBeLessThan(all * 0.8);
    live.dryness = 1; live.update(0);
    expect(live.stats.instances).toBe(0);
    // la buée lit le masque : image pleine en haut du cylindre (v = 1), vide en bas
    const m = (live as unknown as { maskTexture: { image: { data: Uint8Array } } }).maskTexture.image;
    expect(m.data[62 * 64 + 32]).toBe(255);
    expect(m.data[1 * 64 + 32]).toBe(0);
  });

  it('humidité : carte rastérisée au fil des dépôts, envoyée au plus toutes les 50 ms ; reset', () => {
    const host = new Mesh(cylinder(), new MeshStandardMaterial());
    const live = new DropSweatLive(host, { params: FAST, lod: { force: 0 }, wetRes: 128, maxStepMs: 1e9 });
    expect(live.wet).not.toBeNull();
    expect(live.raster).not.toBeNull();
    for (let k = 0; k < 240; k++) live.update(DT);
    let wet = 0; for (const x of live.raster!.data) if (x > 0) wet++;
    expect(wet).toBeGreaterThan(20);
    expect(live.wet!.uniforms.time.value).toBeCloseTo(2, 9);
    live.reset();
    expect(live.sim.tick).toBe(0);
    expect(live.stats.instances).toBe(0);
    expect(live.raster!.data.every((x) => x <= 0)).toBe(true);
  });
});
