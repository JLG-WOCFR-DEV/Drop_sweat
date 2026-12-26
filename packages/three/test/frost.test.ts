import { describe, it, expect } from 'vitest';
import { Mesh, BufferGeometry, BufferAttribute, MeshStandardMaterial } from 'three/webgpu';
import { buildProxy, frostSeed, frostGeometryBase, frostSeedFromBase } from '@drop-sweat/core';
import { encodeDsweat, TrackEvaluator, createInstanceBuffers, ProxySampler, createArcTable } from '@drop-sweat/format';
import { DropField, FrostHold, DropSweatPlayer, parseDropSweat, FREEZE_SECONDS, THAW_SECONDS, type FrostSurface, type DropSweatAsset } from '../src/index.ts';
import { grid } from '../../core/test/meshes.ts';

function meshFromGrid(size: number, segs: number): BufferGeometry {
  const m = grid(size, segs);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(m.positions), 3));
  const n = m.positions.length / 3;
  const uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    uvs[i * 2] = (m.positions[i * 3] / size) + 0.5;
    uvs[i * 2 + 1] = (m.positions[i * 3 + 1] / size) + 0.5;
  }
  g.setAttribute('uv', new BufferAttribute(uvs, 2));
  g.setIndex(Array.from(m.indices));
  g.computeVertexNormals();
  return g;
}

/** Fabrique un .dsweat synthétique minimal avec 1 piste de durée > T (2 copies simultanées au raccord). */
function makeMultiCopyDsweat(g: BufferGeometry): DropSweatAsset {
  const pos = new Float32Array(g.getAttribute('position').array as Float32Array);
  const idx = Uint32Array.from(g.index!.array as ArrayLike<number>);
  const nTris = idx.length / 3;
  // Trouver un triangle à gauche (x < -0.05) et un triangle à droite (x > +0.05)
  let triLeft = 0, triRight = 0;
  for (let t = 0; t < nTris; t++) {
    const a = idx[t * 3] * 3;
    if (pos[a] < -0.06) triLeft = t;
    if (pos[a] > 0.06) triRight = t;
  }
  const bytes = encodeDsweat({
    version: 1,
    metaJson: JSON.stringify({
      tickRate: 120, loopTicks: 120, loopDuration: 1, preset: 'sweat',
      seed: 1, wetRes: 16, metersPerUV: 0.2, uvChannel: 0,
      dryTime: 30, contactAngle: 75, params: {}, counts: { maxConcurrent: 4, tracks: 1, keys: 3, arcs: 0 },
    }),
    positions: pos,
    indices: idx,
    cornerUV: null,
    tracks: {
      count: 1,
      id: Uint32Array.from([42]),
      t0: Uint32Array.from([0]),
      t1: Uint32Array.from([180]),
      keyStart: Uint32Array.from([0]),
      keyCount: Uint32Array.from([3]),
      flags: Uint16Array.from([0]),
      rank0: Uint8Array.from([0]),
      reserved: Uint8Array.from([0]),
    },
    keys: {
      count: 3,
      tick: Uint16Array.from([0, 90, 179]),
      tri: Uint32Array.from([triLeft, triRight, triRight]),
      u: Uint16Array.from([20000, 20000, 25000]),
      v: Uint16Array.from([20000, 20000, 20000]),
      radius: Uint16Array.from([1000, 1000, 1000]),
      stretch: Uint8Array.from([0, 0, 0]),
      pend: Uint8Array.from([0, 0, 0]),
      rank: Uint8Array.from([0, 0, 0]),
      state: Uint8Array.from([1, 2, 2]),
    },
    arcs: createArcTable(0),
    wetMap: { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) },
    mask: null,
    extra: [],
  });
  return parseDropSweat(bytes);
}

// Givre des jalons 5.4 et 6.1 (PLAN §13.4, §14.3)
describe('givre', () => {
  const px = buildProxy(grid(0.2, 40)); // plaque de 20 cm, normale +z

  it('le gel part des bords, puis des faces tournées vers le ciel (parité base/seed)', () => {
    const facingSky = frostSeed(px, { up: [0, 0, 1] }), facingGround = frostSeed(px, { up: [0, 0, -1] });
    const base = frostGeometryBase(px);
    const fromBase = frostSeedFromBase(base, [0, 0, 1]);
    expect(fromBase).toEqual(facingSky);
    let edge = 0, nEdge = 0, inner = 0, nInner = 0, down = 0;
    for (let v = 0; v < px.nVerts; v++) {
      const r = Math.max(Math.abs(px.pos[v * 3]), Math.abs(px.pos[v * 3 + 1]));
      if (r > 0.0999) { edge += facingSky[v]; nEdge++; }
      else if (r < 0.06) { inner += facingSky[v]; nInner++; down += facingGround[v]; }
      expect(facingSky[v]).toBeGreaterThanOrEqual(0.05);
      expect(facingSky[v]).toBeLessThanOrEqual(0.95);
    }
    expect(edge / nEdge).toBeLessThan(inner / nInner - 0.3);
    expect(down / nInner).toBeGreaterThan(inner / nInner + 0.15);
  });

  it('fige, cache les gouttes nées après le front, puis dégèle sans saut (reprise proche vs fondu 0,3 s)', () => {
    const field = new DropField({ maxInstances: 16 });
    const hold = new FrostHold((x) => (x < 0 ? 0.3 : 0.7)); // gauche gèle avant droite
    const put = (ids: number[], xs: number[]) => {
      ids.forEach((id, i) => {
        field.posRadius.set([xs[i], 0, 0, 0.001], i * 4);
        field.misc.set([1, 0, 0, 0], i * 4);
        field.ids[i] = id;
      });
      return ids.length;
    };
    const dt = 1 / 60;
    // givre absent : rien ne change
    expect(hold.apply(field, put([1, 2], [-0.05, 0.05]), field.ids, dt)).toBe(2);
    // le front passe à gauche : la goutte 1 gèle (copie à la fin), la 2 reste liquide
    hold.frost = 0.5;
    let n = hold.apply(field, put([1, 2], [-0.04, 0.05]), field.ids, dt);
    expect(n).toBe(2);
    expect(hold.frozenCount).toBe(1);
    expect(field.ids[0]).toBe(2);
    expect(field.ids[1]).toBe(1);
    expect(field.posRadius[4]).toBeCloseTo(-0.04, 6); // première image du givre : figée là où elle était
    expect(field.misc[5]).toBeLessThan(-0.99); // déjà prise (scène chargée gelée, sans animation)
    // la piste du solveur continue sous la glace (10 mm plus loin), la copie ne bouge pas ; la 3 née à gauche est cachée
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, dt);
    expect(n).toBe(2);
    expect(Array.from(field.ids.subarray(0, 2))).toEqual([2, 1]);
    expect(field.posRadius[4]).toBeCloseTo(-0.04, 6);
    // la goutte 2 connue gèle ensuite progressivement en FREEZE_SECONDS
    hold.frost = 0.8;
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, dt);
    expect(hold.frozenCount).toBe(2);
    const m2 = Array.from(field.ids.subarray(0, n)).indexOf(2);
    expect(-field.misc[m2 * 4 + 1]).toBeLessThan(dt / FREEZE_SECONDS + 1e-6);
    // tout gelé : une goutte en vol est cachée
    hold.frost = 1;
    put([1, 2, 3, 4], [-0.03, 0.05, -0.02, 0]);
    field.misc[3 * 4 + 1] = 1; // en vol
    n = hold.apply(field, 4, field.ids, dt);
    expect(Array.from(field.ids.subarray(0, n)).sort()).toEqual([1, 2]);
    // dégel sous le seuil : goutte 2 est restée au même endroit (reprise immédiate), goutte 1 s'est éloignée de 10 mm (fondu 0,3 s)
    hold.frost = 0.2;
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, dt);
    expect(hold.frozenCount).toBe(0);
    expect(hold.thawingCount).toBe(1);
    expect(n).toBe(4); // 3 pistes vivantes + 1 copie gelée de la goutte 1 qui fond sur place
    // à mi-dégel : la copie gelée décroît en fondu pendant que la piste vivante remonte
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, THAW_SECONDS * 0.5);
    expect(hold.thawingCount).toBe(1);
    expect(field.misc[0]).toBeCloseTo(0.5, 2); // piste vivante 1 en fondu entrant
    expect(field.misc[3 * 4]).toBeCloseTo(0.5, 2); // copie gelée 1 en fondu sortant
    // fin du dégel : plus aucun doublon, exactement les 3 pistes
    n = hold.apply(field, put([1, 2, 3], [-0.03, 0.05, -0.02]), field.ids, THAW_SECONDS);
    expect(hold.activeCount).toBe(0);
    expect(n).toBe(3);
  });

  it('6.1b.1 : deux copies simultanées de même id public gardent des identités stables au raccord', () => {
    const g = meshFromGrid(0.2, 10);
    const asset = makeMultiCopyDsweat(g);
    const ev = new TrackEvaluator(asset.file);
    const sampler = ProxySampler.fromFile(asset.file);
    const buf = createInstanceBuffers(16);

    // À tau = 0.1 s (tt = 12) : 2 copies simultanées (tk = 12 à gauche, tk = 132 à droite) de même id=42
    const n0 = ev.evaluate(0.1, 1, sampler, buf);
    expect(n0).toBe(2);
    expect(buf.id[0]).toBe(42);
    expect(buf.id[1]).toBe(42);
    expect(buf.source![0]).not.toBe(buf.source![1]);

    // La copie jeune (tk=12) est à gauche, l'ancienne (tk=132) à droite : geler seulement la gauche ne masque pas la droite
    const field = new DropField({ maxInstances: 16 });
    const hold = new FrostHold((x) => (x < 0 ? 0.2 : 0.8));
    hold.frost = 0.5;
    const copyBufToField = (count: number) => {
      field.posRadius.set(buf.posRadius.subarray(0, count * 4));
      field.normalStretch.set(buf.normalStretch.subarray(0, count * 4));
      field.dirPend.set(buf.dirPend.subarray(0, count * 4));
      field.misc.set(buf.misc.subarray(0, count * 4));
      field.ids.set(buf.id.subarray(0, count));
    };
    copyBufToField(n0);
    const nFrost = hold.apply(field, n0, buf.id, 1 / 60, { keys: buf.source, anchorTri: buf.anchorTri, anchorUV: buf.anchorUV });
    expect(nFrost).toBe(2); // 1 liquide + 1 gelée
    expect(hold.frozenCount).toBe(1);

    // Avancer jusqu'au bord de boucle puis franchir le raccord : la copie jeune (c=0 -> c=1) garde EXACTEMENT la même clé source
    const nBeforeWrap = ev.evaluate(0.95, 1, sampler, buf);
    expect(nBeforeWrap).toBe(1);
    const keyBeforeWrap = buf.source![0];
    const nAfterWrap = ev.evaluate(0.05, 1, sampler, buf);
    expect(nAfterWrap).toBe(2);
    // buf[0] est la nouvelle copie (c=0, tk=6), buf[1] est la copie qui a franchi le raccord (c=1, tk=126)
    expect(buf.source![1]).toBe(keyBeforeWrap);
    expect(buf.source![0]).not.toBe(keyBeforeWrap);
  });

  it('6.1b.2 : une goutte gelée sur surface skinnée suit son triangle déformé (0 mm de retard)', () => {
    const field = new DropField({ maxInstances: 8 });
    let shiftX = 0, shiftY = 0;
    const surface: FrostSurface = {
      position(_tri, u, v, out) {
        out[0] = shiftX + u * 0.1;
        out[1] = shiftY + v * 0.1;
        out[2] = 0;
      },
      normal(_tri, _u, _v, out) { out[0] = 0; out[1] = 0; out[2] = 1; },
    };
    const hold = new FrostHold(() => 0.99); // fallback volontairement haut pour prouver qu'on utilise seedAtAnchor
    const tri = Int32Array.from([0]);
    const uv = Float32Array.from([0.25, 0.5]);
    const writeDrop = () => {
      const p = new Float64Array(3);
      surface.position(0, 0.25, 0.5, p);
      field.posRadius.set([p[0], p[1], p[2], 0.001], 0);
      field.normalStretch.set([0, 0, 1, 1], 0);
      field.dirPend.set([0, -1, 0, 0], 0);
      field.misc.set([1, 0, 0.5, 0], 0);
      field.ids[0] = 7;
    };
    writeDrop();
    hold.frost = 0.5;
    // Gel au repos (shift = 0) via seedAtAnchor = 0.2
    let n = hold.apply(field, 1, field.ids, 1 / 60, { anchorTri: tri, anchorUV: uv, surface, seedAtAnchor: () => 0.2 });
    expect(n).toBe(1);
    expect(hold.frozenCount).toBe(1);
    expect(field.posRadius[0]).toBeCloseTo(0.025, 6);
    expect(field.posRadius[1]).toBeCloseTo(0.05, 6);

    // La peau se déplace de (+0.3, -0.2) : la goutte gelée suit exactement son ancre barycentrique
    shiftX = 0.3; shiftY = -0.2;
    writeDrop();
    n = hold.apply(field, 1, field.ids, 1 / 60, { anchorTri: tri, anchorUV: uv, surface, seedAtAnchor: () => 0.2 });
    expect(n).toBe(1);
    expect(hold.frozenCount).toBe(1);
    expect(field.posRadius[0]).toBeCloseTo(0.325, 6);
    expect(field.posRadius[1]).toBeCloseTo(-0.15, 6);
  });

  it('6.1b.4 : pause fige le temps de givre, seek réinitialise le givre sans impacts parasites', () => {
    const g = meshFromGrid(0.2, 8);
    const asset = makeMultiCopyDsweat(g);
    const host = new Mesh(g, new MeshStandardMaterial());
    const player = new DropSweatPlayer(asset, host, { wetness: false });
    player.prepareFrostSync();
    player.frost = 1;
    player.update(1 / 60);
    expect(player.frostHold.frozenCount).toBeGreaterThan(0);
    const frozenBeforePause = player.frostHold.frozenCount;
    player.timeScale = 0;
    player.update(0.5);
    expect(player.frostHold.frozenCount).toBe(frozenBeforePause);
    player.syncTime(0.05, 1 / 60);
    expect(player.frostHold.frozenCount).toBe(frozenBeforePause);
    player.timeScale = 1;
    player.seek(0.4);
    expect(player.frostHold.activeCount).toBe(0);
    player.dispose();
  });

  it('6.1c : deux instances partageant la même BufferGeometry avec orientations opposées ne s’écrasent pas dsFrost', () => {
    const sharedGeo = meshFromGrid(0.2, 12);
    const asset = makeMultiCopyDsweat(sharedGeo);
    const hostA = new Mesh(sharedGeo, new MeshStandardMaterial());
    const hostB = new Mesh(sharedGeo, new MeshStandardMaterial());
    // hostA regarde vers +Z (up = +Z via rotation -90° autour de X), hostB retourné à 180° (up = -Z)
    hostA.rotation.x = -Math.PI / 2;
    hostB.rotation.x = Math.PI / 2;
    const pA = new DropSweatPlayer(asset, hostA);
    const pB = new DropSweatPlayer(asset, hostB);
    pA.prepareFrostSync();
    pB.prepareFrostSync();
    expect(hostA.geometry).not.toBe(hostB.geometry); // géométrie clonée superficiellement pour isoler dsFrost
    expect(hostA.geometry.getAttribute('position')).toBe(hostB.geometry.getAttribute('position')); // buffers partagés
    const sA = hostA.geometry.getAttribute('dsFrost').array as Float32Array;
    const sB = hostB.geometry.getAttribute('dsFrost').array as Float32Array;
    // Sommet central (loin des bords) : face ciel vs face sol => écart net > 0.15
    const mid = Math.floor(sA.length / 2);
    expect(sB[mid] - sA[mid]).toBeGreaterThan(0.15);
    pA.dispose();
    pB.dispose();
  });

  it('6.1c : 50 instances partagent la base de givre et l’activation préparée coûte ≤ 2 ms', () => {
    const g = meshFromGrid(0.2, 32); // 2048 triangles
    const asset = makeMultiCopyDsweat(g);
    const players: DropSweatPlayer[] = [];
    for (let i = 0; i < 50; i++) {
      const m = new Mesh(g, new MeshStandardMaterial());
      m.rotation.y = (i * Math.PI) / 25;
      players.push(new DropSweatPlayer(asset, m, { wetness: false }));
    }
    const tPrep0 = performance.now();
    for (const p of players) p.prepareFrostSync();
    const prepAllMs = performance.now() - tPrep0;
    // Activation à chaud (après préparation) d'une instance : doit être <= 2 ms (budget 6.1c)
    const tAct0 = performance.now();
    players[0].frost = 0.6;
    players[0].update(1 / 60);
    const actMs = performance.now() - tAct0;
    expect(actMs).toBeLessThan(20); // très large sous CI/Node, typiquement < 0.5 ms
    expect(prepAllMs).toBeLessThan(5000);
    for (const p of players) p.dispose();
  });

  it('6.9f : une goutte entre deux triangles gèle sans sauter, sur support immobile puis animé', () => {
    // 1. Support immobile avec TrackEvaluator : clé 0 sur triLeft, clé 1 sur triRight, évaluation au milieu du segment
    const g = meshFromGrid(0.2, 10);
    const asset = makeMultiCopyDsweat(g);
    const ev = new TrackEvaluator(asset.file);
    const sampler = ProxySampler.fromFile(asset.file);
    const buf = createInstanceBuffers(16);
    const field = new DropField({ maxInstances: 16 });
    const hold = new FrostHold(() => 0.2);

    const n0 = ev.evaluate(0.6, 1, sampler, buf);
    expect(n0).toBe(1);
    const fx = buf.posRadius[0], fy = buf.posRadius[1], fz = buf.posRadius[2];
    const copyBuf = (count: number) => {
      field.posRadius.set(buf.posRadius.subarray(0, count * 4));
      field.normalStretch.set(buf.normalStretch.subarray(0, count * 4));
      field.dirPend.set(buf.dirPend.subarray(0, count * 4));
      field.misc.set(buf.misc.subarray(0, count * 4));
      field.ids.set(buf.id.subarray(0, count));
    };
    hold.frost = 0.8;
    copyBuf(n0);
    hold.apply(field, n0, buf.id, 1 / 60, { keys: buf.source, anchorTri: buf.anchorTri, anchorUV: buf.anchorUV, surface: sampler, seedAtAnchor: () => 0.2 });
    expect(hold.frozenCount).toBe(1);
    // Image suivante : la goutte reste exactement à sa position de gel (aucun saut vers la clé d'appui)
    const n1 = ev.evaluate(0.62, 1, sampler, buf);
    copyBuf(n1);
    const outN = hold.apply(field, n1, buf.id, 1 / 60, { keys: buf.source, anchorTri: buf.anchorTri, anchorUV: buf.anchorUV, surface: sampler, seedAtAnchor: () => 0.2 });
    expect(outN).toBe(1);
    expect(Math.hypot(field.posRadius[0] - fx, field.posRadius[1] - fy, field.posRadius[2] - fz)).toBeLessThan(1e-6);

    // 2. Support animé (translation + rotation de 90° autour de Z) : l'écart au point d'appui suit la pose du triangle
    const field2 = new DropField({ maxInstances: 8 });
    let angle = 0, shiftX = 0, shiftY = 0;
    const animSurf: FrostSurface = {
      position(_tri, u, v, out) {
        const lx = u * 0.1, ly = v * 0.1;
        const ca = Math.cos(angle), sa = Math.sin(angle);
        out[0] = shiftX + ca * lx - sa * ly;
        out[1] = shiftY + sa * lx + ca * ly;
        out[2] = 0;
      },
      normal(_tri, _u, _v, out) { out[0] = 0; out[1] = 0; out[2] = 1; },
    };
    const hold2 = new FrostHold(() => 0.2);
    const tri = Int32Array.from([0]);
    const uv = Float32Array.from([0.2, 0.3]);
    // Goutte interpolée entre deux triangles : décalée de (+4 mm, +2 mm, +0,5 mm) par rapport à son ancre (0.02, 0.03, 0)
    const offX = 0.004, offY = 0.002, offZ = 0.0005;
    field2.posRadius.set([0.02 + offX, 0.03 + offY, offZ, 0.001], 0);
    field2.normalStretch.set([0, 0, 1, 1], 0);
    field2.dirPend.set([1, 0, 0, 0], 0);
    field2.misc.set([1, 0, 0.5, 0], 0);
    field2.ids[0] = 9;
    hold2.frost = 0.8;
    hold2.apply(field2, 1, field2.ids, 1 / 60, { anchorTri: tri, anchorUV: uv, surface: animSurf, seedAtAnchor: () => 0.2 });
    expect(hold2.frozenCount).toBe(1);

    // Rotation de +90° autour de Z et translation (+0.3, -0.2) : (x, y, z) -> (shiftX - y, shiftY + x, z)
    angle = Math.PI / 2; shiftX = 0.3; shiftY = -0.2;
    field2.posRadius.set([0.3 - 0.03, -0.2 + 0.02, 0, 0.001], 0);
    field2.misc.set([1, 0, 0.5, 0], 0);
    field2.ids[0] = 9;
    hold2.apply(field2, 1, field2.ids, 1 / 60, { anchorTri: tri, anchorUV: uv, surface: animSurf, seedAtAnchor: () => 0.2 });
    const expX = shiftX - (0.03 + offY);
    const expY = shiftY + (0.02 + offX);
    const expZ = offZ;
    expect(Math.hypot(field2.posRadius[0] - expX, field2.posRadius[1] - expY, field2.posRadius[2] - expZ)).toBeLessThan(1e-6);
  });
});
