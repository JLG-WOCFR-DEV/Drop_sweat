import { describe, it, expect } from 'vitest';
import {
  encodeDsweat, decodeDsweat, createTrackTable, createKeyTable, createArcTable, DsweatError, parseMeta,
  quantRadius, dequantRadius, quantBary, dequantBary, quantStretch, dequantStretch,
  ProxySampler, TrackEvaluator, createInstanceBuffers, type DsweatFile,
} from '../src/index.ts';

/** générateur reproductible (le test ne dépend pas de Math.random) */
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

function sample(seed = 1, opts: { uv?: boolean; wet?: boolean; mask?: boolean; extra?: boolean } = {}): DsweatFile {
  const r = lcg(seed);
  const nV = 37, nT = 50, nTr = 23, nA = 7;
  const positions = new Float32Array(nV * 3).map(() => r() - 0.5);
  const indices = new Uint32Array(nT * 3).map(() => Math.floor(r() * nV));
  const tracks = createTrackTable(nTr);
  let k = 0;
  const counts: number[] = [];
  for (let i = 0; i < nTr; i++) {
    const c = 1 + Math.floor(r() * 9); counts.push(c);
    tracks.t0[i] = Math.floor(r() * 2400); tracks.t1[i] = tracks.t0[i] + 1 + Math.floor(r() * 2000);
    tracks.keyStart[i] = k; tracks.keyCount[i] = c; tracks.id[i] = 1000 + i; tracks.flags[i] = i % 3; tracks.rank0[i] = Math.floor(r() * 256);
    tracks.reserved[i] = i === 5 ? 7 : 0; // octet réservé non nul : doit survivre à l'aller-retour
    k += c;
  }
  const keys = createKeyTable(k);
  for (let i = 0; i < k; i++) {
    keys.radius[i] = Math.floor(r() * 65536); keys.tri[i] = Math.floor(r() * nT);
    keys.u[i] = Math.floor(r() * 65536); keys.v[i] = Math.floor(r() * 65536);
    keys.stretch[i] = Math.floor(r() * 256); keys.state[i] = 1 + Math.floor(r() * 3); keys.rank[i] = Math.floor(r() * 256); keys.pend[i] = Math.floor(r() * 256);
  }
  // ticks de clé : 0 pour la première, croissants, avant t1
  for (let i = 0; i < nTr; i++) {
    if (counts[i] > tracks.t1[i] - tracks.t0[i]) tracks.t1[i] = tracks.t0[i] + counts[i] * 2; // ticks distincts
    for (let j = 0; j < counts[i]; j++) keys.tick[tracks.keyStart[i] + j] = Math.floor((j * (tracks.t1[i] - tracks.t0[i])) / counts[i]);
  }
  const arcs = createArcTable(nA);
  for (let i = 0; i < nA; i++) {
    arcs.t0[i] = Math.floor(r() * 2400); arcs.duration[i] = 1 + Math.floor(r() * 100); arcs.tri[i] = Math.floor(r() * nT);
    arcs.u[i] = r() * 0.5; arcs.v[i] = r() * 0.5;
    for (let c = 0; c < 3; c++) { arcs.offset[i * 3 + c] = (r() - 0.5) * 1e-3; arcs.v0[i * 3 + c] = r() - 0.5; arcs.g[i * 3 + c] = -9.81 * r(); }
    arcs.flags[i] = i % 2; arcs.landTri[i] = i % 2 ? Math.floor(r() * nT) : 0xffffffff; arcs.id[i] = 5000 + i;
    arcs.radius[i] = Math.floor(r() * 65536); arcs.rank[i] = Math.floor(r() * 256);
  }
  const meta = { format: 1, tickRate: 120, loopDuration: 20, loopTicks: 2400, keyRate: 30, note: 'é → ✓' };
  return {
    version: 1, metaJson: JSON.stringify(meta), positions, indices,
    cornerUV: opts.uv ? new Float32Array(nT * 6).map(() => r()) : null,
    tracks, keys, arcs,
    wetMap: opts.wet ? { width: 5, height: 3, data: new Uint8Array(60).map(() => Math.floor(r() * 256)) } : null,
    mask: opts.mask ? { width: 5, height: 3, data: new Uint8Array(15).map(() => Math.floor(r() * 256)) } : null,
    extra: opts.extra ? [{ code: 'ZZZZ', data: new Uint8Array([1, 2, 3, 4, 5]) }] : [],
  };
}

describe('format .dsweat', () => {
  for (const [name, o] of [['minimal', {}], ['complet', { uv: true, wet: true, mask: true, extra: true }]] as const) {
    it(`aller-retour octet pour octet (${name})`, () => {
      const f = sample(3, o);
      const a = encodeDsweat(f);
      expect(a.length % 4).toBe(0);
      const d = decodeDsweat(a);
      const b = encodeDsweat(d);
      expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
      // contenu décodé identique à l'original
      expect(d.metaJson).toBe(f.metaJson);
      expect(Array.from(d.positions)).toEqual(Array.from(f.positions));
      expect(Array.from(d.indices)).toEqual(Array.from(f.indices));
      for (const key of Object.keys(f.tracks) as (keyof typeof f.tracks)[]) {
        if (key === 'count') expect(d.tracks.count).toBe(f.tracks.count); else expect(Array.from(d.tracks[key] as ArrayLike<number>)).toEqual(Array.from(f.tracks[key] as ArrayLike<number>));
      }
      for (const key of Object.keys(f.keys) as (keyof typeof f.keys)[]) {
        if (key === 'count') expect(d.keys.count).toBe(f.keys.count); else expect(Array.from(d.keys[key] as ArrayLike<number>)).toEqual(Array.from(f.keys[key] as ArrayLike<number>));
      }
      for (const key of Object.keys(f.arcs) as (keyof typeof f.arcs)[]) {
        if (key === 'count') expect(d.arcs.count).toBe(f.arcs.count); else expect(Array.from(d.arcs[key] as ArrayLike<number>)).toEqual(Array.from(f.arcs[key] as ArrayLike<number>));
      }
      expect(d.cornerUV ? Array.from(d.cornerUV) : null).toEqual(f.cornerUV ? Array.from(f.cornerUV) : null);
      expect(d.wetMap ? Array.from(d.wetMap.data) : null).toEqual(f.wetMap ? Array.from(f.wetMap.data) : null);
      expect(d.mask ? Array.from(d.mask.data) : null).toEqual(f.mask ? Array.from(f.mask.data) : null);
      expect(d.extra.map((e) => [e.code, Array.from(e.data)])).toEqual(f.extra.map((e) => [e.code, Array.from(e.data)]));
      expect(parseMeta(d).note).toBe('é → ✓');
    });
  }

  it('en-tête et disposition conformes à FORMAT.md', () => {
    const a = encodeDsweat(sample(4));
    const dv = new DataView(a.buffer);
    expect(String.fromCharCode(...a.subarray(0, 4))).toBe('DSWT');
    expect(dv.getUint32(4, true)).toBe(1);
    expect(dv.getUint32(8, true)).toBe(6); // META PXPS PXIX TRKS KEYS ARCS
    expect(String.fromCharCode(...a.subarray(12, 16))).toBe('META');
    // premier bloc : longueur sans bourrage, bloc suivant aligné sur 4
    const n = dv.getUint32(16, true);
    const next = 20 + ((n + 3) & ~3);
    expect(String.fromCharCode(...a.subarray(next, next + 4))).toBe('PXPS');
    for (let i = 20 + n; i < next; i++) expect(a[i]).toBe(0);
  });

  it('erreurs : signature, version, troncature, octets en trop, bloc manquant, indices', () => {
    const a = encodeDsweat(sample(5));
    const bad = (mut: (b: Uint8Array) => Uint8Array) => () => decodeDsweat(mut(a.slice()));
    expect(bad((b) => { b[0] = 0x58; return b; })).toThrow(DsweatError);
    expect(bad((b) => { new DataView(b.buffer).setUint32(4, 2, true); return b; })).toThrow(/version/);
    expect(bad((b) => b.subarray(0, b.length - 4))).toThrow(DsweatError);
    expect(bad((b) => { const c = new Uint8Array(b.length + 4); c.set(b); return c; })).toThrow(/trop/);
    const f = sample(6); f.indices[0] = 9999;
    expect(() => decodeDsweat(encodeDsweat(f))).toThrow(/hors bornes/);
    // clés d'une piste : première à t0, croissantes, avant t1
    const h = sample(8); const k0 = h.tracks.keyStart[0];
    h.keys.tick[k0] = 1;
    expect(() => decodeDsweat(encodeDsweat(h))).toThrow(/première clé/);
    const h2 = sample(8); h2.tracks.keyCount[0] = 2; h2.keys.tick[h2.tracks.keyStart[0] + 1] = 0;
    expect(() => decodeDsweat(encodeDsweat(h2))).toThrow(/non croissantes/);
    // bloc obligatoire manquant : on retire ARCS (dernier bloc)
    const g = encodeDsweat(sample(7));
    const dv = new DataView(g.buffer);
    let o = 12, last = 0;
    for (let b = 0; b < 6; b++) { last = o; o += 8 + ((dv.getUint32(o + 4, true) + 3) & ~3); }
    const cut = g.slice(0, last); new DataView(cut.buffer).setUint32(8, 5, true);
    expect(() => decodeDsweat(cut)).toThrow(/ARCS manquant/);
  });

  it('quantification : bornes et précision', () => {
    expect(quantRadius(0.0012345)).toBe(1235);
    expect(Math.abs(dequantRadius(quantRadius(0.0021)) - 0.0021)).toBeLessThanOrEqual(0.5e-6);
    expect(quantRadius(1)).toBe(65535);
    expect(quantBary(-0.1)).toBe(0);
    expect(Math.abs(dequantBary(quantBary(0.3333)) - 0.3333)).toBeLessThanOrEqual(0.5 / 65535);
    expect(dequantStretch(quantStretch(1.5))).toBe(1.5);
    expect(quantStretch(0.5)).toBe(0);
  });

  it('7.1b piste 4 : ProxySampler ne lisse pas la normale à travers les deux faces d\'une feuille mince', () => {
    // deux triangles partageant une arête vive à 180° (dessus +Y et dessous -Y)
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0]);
    // même sommets partagés (0, 1, 2) sur les deux faces : normale dessus (0, 1, 0), dessous (0, -1, 0)
    const p2 = new Float32Array([0, 0.001, 0, 1, 0, 0, 0, 0, 1, 0, -0.001, 0]);
    const indices = new Uint32Array([0, 2, 1, 3, 1, 2]);
    const s = new ProxySampler(p2, indices);
    const nTop = new Float64Array(3), nBot = new Float64Array(3);
    s.normal(0, 0.49, 0.49, nTop); // au bord partagé (sommets 1 et 2)
    s.normal(1, 0.49, 0.49, nBot);
    expect(nTop[1]).toBeGreaterThan(0.95);
    expect(nBot[1]).toBeLessThan(-0.95);
    void positions;
  });

  it('7.1b piste 6c : direction conservée au raccord de boucle (stableCopySlot)', () => {
    // une piste de 200 ticks sur une boucle de 120 ticks : glisse en +X de 0 à 115, puis s'arrête de 115 à 200
    // (traverse le raccord 119 -> 0 en étant arrêtée : la copie c passe de 0 à 1)
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    const tracks = createTrackTable(1);
    tracks.t0[0] = 0; tracks.t1[0] = 200; tracks.keyStart[0] = 0; tracks.keyCount[0] = 3;
    tracks.id[0] = 1; tracks.flags[0] = 0; tracks.rank0[0] = 0;
    const keys = createKeyTable(3);
    keys.tick.set([0, 115, 199]);
    keys.radius.set([1000, 1000, 1000]);
    keys.tri.set([0, 0, 0]);
    keys.u.set([quantBary(0.1), quantBary(0.6), quantBary(0.6)]);
    keys.v.set([quantBary(0.1), quantBary(0.1), quantBary(0.1)]);
    keys.stretch.set([quantStretch(1.5), quantStretch(1.5), quantStretch(1.5)]);
    keys.state.set([2, 1, 1]); keys.rank.set([0, 0, 0]); keys.pend.set([0, 0, 0]);
    const file: DsweatFile = {
      version: 1, metaJson: JSON.stringify({ format: 1, tickRate: 120, loopDuration: 1, loopTicks: 120, keyRate: 30 }),
      positions, indices, cornerUV: null, tracks, keys, arcs: createArcTable(0), wetMap: null, mask: null, extra: [],
    };
    const ev = new TrackEvaluator(file);
    const sampler = ProxySampler.fromFile(file);
    const out = createInstanceBuffers(8);
    // passe sur le segment en glisse (+X) puis juste avant et juste après le raccord (τ = 119/120 -> 0)
    ev.evaluate(0.5, 1, sampler, out);
    expect(out.dirPend[0]).toBeGreaterThan(0.99);
    ev.evaluate(119 / 120, 1, sampler, out);
    expect(out.dirPend[0]).toBeGreaterThan(0.99);
    const n = ev.evaluate(0, 1, sampler, out);
    // deux copies visibles à τ = 0 (c = 0 neuve et c = 1 qui vient de passer le raccord) : c = 1 garde +X !
    expect(n).toBe(2);
    const c1 = out.time[0] >= 120 ? 0 : 1;
    expect(out.dirPend[c1 * 4]).toBeGreaterThan(0.99);
  });

  it('6.4d.3 : une goutte qui lâche une part garde son rayon jusqu\'au départ de l\'arc', () => {
    // clés du bake : goutte entière au tick 50, reliquat au tick 51, premier instant de l'arc
    const tracks = createTrackTable(1);
    tracks.t1[0] = 100; tracks.keyCount[0] = 4; tracks.id[0] = 1;
    const keys = createKeyTable(4);
    keys.tick.set([0, 50, 51, 99]);
    keys.radius.set([1900, 2000, 1160, 1200]);
    for (let k = 0; k < 4; k++) { keys.u[k] = keys.v[k] = quantBary(0.3); keys.state[k] = 3; keys.stretch[k] = quantStretch(1); }
    keys.pend.set([200, 210, 70, 75]);
    const file: DsweatFile = {
      version: 1, metaJson: JSON.stringify({ format: 1, tickRate: 120, loopDuration: 1, loopTicks: 120, keyRate: 30 }),
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), cornerUV: null,
      tracks, keys, arcs: createArcTable(0), wetMap: null, mask: null, extra: [],
    };
    const ev = new TrackEvaluator(file), sampler = ProxySampler.fromFile(file), out = createInstanceBuffers(4);
    const at = (tick: number) => { ev.evaluate(tick / 120, 1, sampler, out); return [out.posRadius[3] * 1e3, out.dirPend[3] * 255]; };
    expect(at(25)[0]).toBeCloseTo(1.95, 4); // ailleurs : interpolé
    expect(at(50.9)[0]).toBeCloseTo(2, 4);
    expect(at(50.9)[1]).toBeCloseTo(210, 2);
    expect(at(51)[0]).toBeCloseTo(1.16, 4);
  });
});
