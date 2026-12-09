import { describe, it, expect } from 'vitest';
import { buildProxy, DropSim, PRESETS, type DropParams } from '@drop-sweat/core';
import { decodeDsweat, validateDsweat, parseMeta } from '@drop-sweat/format';
import { grid, uvSphere } from '../../core/test/meshes.ts';
import { bakeLoop, WetMapRasterizer } from '../src/index.ts';

// Masque d'émission peint (étape 4.1) : par sommet, rendu dans l'atlas en R8 (bloc MASK).
const SIZE = 0.2, N = 40;
/** masque : 1 sur la moitié x > 0, 0 ailleurs (rampe sur la colonne de triangles du milieu) */
function halfMask(m: { positions: Float32Array }): Float32Array {
  const n = m.positions.length / 3, out = new Float32Array(n);
  for (let v = 0; v < n; v++) out[v] = m.positions[v * 3] > 1e-9 ? 1 : 0;
  return out;
}
const sweat: Partial<DropParams> = { ...PRESETS.sweat, seed: 3, gravity: [0, -9.81, 0], loopDuration: 2, dryTime: 1 };

describe("masque d'émission", () => {
  it('rendu dans l\'atlas : interpolation barycentrique exacte, marge recopiée', () => {
    const m = uvSphere(0.08, 64, 48);
    const px = buildProxy(m);
    // champ affine de la position : son interpolation barycentrique est exacte en tout point d'un triangle
    const field = new Float32Array(px.nVerts);
    for (let v = 0; v < px.nVerts; v++) field[v] = 0.5 + 3 * px.pos[v * 3 + 1];
    const r = new WetMapRasterizer(px, 256, 256);
    const f = r.sampleVertexField(px, field, -1);
    let maxErr = 0;
    for (let k = 0; k < r.texIndex.length; k++) {
      const expect_ = 0.5 + 3 * r.texPos[k * 3 + 1];
      maxErr = Math.max(maxErr, Math.abs(f[r.texIndex[k]] - expect_));
    }
    expect(maxErr).toBeLessThan(1e-5);
    // les texels de marge (dilatation de la carte d'humidité) portent une valeur du champ, pas `outside`
    let margin = 0, outside = 0;
    const covered = new Uint8Array(256 * 256);
    for (const i of r.texIndex) covered[i] = 1;
    for (let i = 0; i < f.length; i++) if (!covered[i]) { if (f[i] === -1) outside++; else margin++; }
    expect(margin).toBeGreaterThan(0);
    expect(margin + outside).toBe(256 * 256 - r.texIndex.length);
  });

  it('sites de sueur : aucun site là où le masque est nul', () => {
    const m = grid(SIZE, N);
    const px = buildProxy({ ...m, mask: halfMask(m) });
    const sim = new DropSim(px, sweat);
    expect(sim.siteCount).toBeGreaterThan(50);
    const cell = SIZE / N;
    for (let s = 0; s < sim.siteCount; s++) {
      const t = sim.siteTri[s], u = sim.siteU[s], v = sim.siteV[s], w = 1 - u - v;
      const x = w * px.pos[px.tri[t * 3] * 3] + u * px.pos[px.tri[t * 3 + 1] * 3] + v * px.pos[px.tri[t * 3 + 2] * 3];
      expect(x).toBeGreaterThan(-cell); // au plus la colonne de transition
      expect(sim.siteMask[s]).toBeGreaterThan(0);
    }
    // sans masque, environ deux fois plus de sites
    const all = new DropSim(buildProxy(m), sweat);
    expect(all.siteCount / sim.siteCount).toBeGreaterThan(1.7);
  });

  it('bake : bloc MASK aux dimensions de WETM, valeurs quantifiées, moyenne en métadonnée', () => {
    const m = grid(SIZE, N);
    const mask = halfMask(m);
    const { bytes, file } = bakeLoop(buildProxy({ ...m, mask }), sweat, { wetRes: 64, metersPerUV: SIZE });
    const f = decodeDsweat(bytes);
    validateDsweat(f);
    expect(f.mask).not.toBeNull();
    expect(f.mask!.width).toBe(f.wetMap!.width);
    expect(f.mask!.height).toBe(f.wetMap!.height);
    expect(Array.from(f.mask!.data)).toEqual(Array.from(file.mask!.data));
    // texel (x, y) : u = (x + 0,5) / 64 ; position x = (u − 0,5) × SIZE ; valeur attendue hors colonne de transition
    const W = 64;
    for (let y = 0; y < W; y += 7) for (let x = 0; x < W; x++) {
      const px_ = ((x + 0.5) / W - 0.5) * SIZE;
      const v = f.mask!.data[y * W + x];
      if (px_ < -SIZE / N) expect(v).toBe(0);
      else if (px_ > SIZE / N) expect(v).toBe(255);
    }
    const meta = parseMeta(f);
    expect(meta.maskMean!).toBeGreaterThan(0.45);
    expect(meta.maskMean!).toBeLessThan(0.55);
  });

  it('bake : masque plein = pas de bloc MASK, fichier identique au bit près à un bake sans masque', () => {
    const m = grid(SIZE, N);
    const ones = new Float32Array(m.positions.length / 3).fill(1);
    const a = bakeLoop(buildProxy(m), sweat, { wetRes: 64, metersPerUV: SIZE }).bytes;
    const b = bakeLoop(buildProxy({ ...m, mask: ones }), sweat, { wetRes: 64, metersPerUV: SIZE }).bytes;
    expect(decodeDsweat(b).mask).toBeNull();
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
