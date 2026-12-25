import { describe, it, expect } from 'vitest';
import { buildProxy, boxAtlas, atlasChannel, fingerprint } from '@drop-sweat/core';
import { grid, icosphere, uvSphere } from '../../core/test/meshes.ts';
import { auditUVs, uvStretchOf } from '../src/index.ts';

// Supports sans UV propres (étape 4.3) : contrôle des UV et atlas dédié dans un second canal.
describe('auditUVs', () => {
  it('UV propres acceptées, UV repliées, répétées ou absentes refusées', () => {
    const g = grid(0.2, 30);
    const ok = auditUVs(buildProxy(g));
    expect(ok.ok).toBe(true);
    expect(ok.overlap).toBeLessThan(0.01);
    expect(ok.seams).toBe(0);
    expect(ok.densitySpread).toBeCloseTo(1, 4);
    expect(ok.metersPerUV).toBeCloseTo(0.2, 6);
    // symétrie repliée : la moitié droite reprend les UV de la gauche
    const fold = g.uvs!.map((x, i) => (i % 2 === 0 ? 0.5 - Math.abs(x - 0.5) : x));
    const f = auditUVs(buildProxy({ ...g, uvs: fold }));
    expect(f.ok).toBe(false);
    expect(f.overlap).toBeGreaterThan(0.9);
    expect(f.reasons[0]).toMatch(/superposées/);
    // motif répété
    const t = auditUVs(buildProxy({ ...g, uvs: g.uvs!.map((x) => x * 3) }));
    expect(t.ok).toBe(false);
    expect(t.outOfRange).toBeGreaterThan(0.8);
    // sans UV
    const m = auditUVs(buildProxy({ positions: g.positions, indices: g.indices }));
    expect(m.missing).toBe(true);
    expect(m.ok).toBe(false);
  });

  it('coutures : sphère UV (couture du méridien) et atlas par boîte', () => {
    const s = uvSphere(0.1, 32, 16);
    const a = auditUVs(buildProxy(s));
    expect(a.seams).toBeGreaterThan(0);
    expect(a.seams).toBeLessThan(0.1); // méridien et éventails des pôles
  });
});

describe('uvStretchOf', () => {
  it('étirement des UV : exactement 1 sur un plan carré, un facteur par axe ailleurs, le même par sommet et par coin', () => {
    const g = grid(0.2, 6);
    expect(uvStretchOf(g.positions, g.indices, g.uvs!, 0.2)).toEqual([1, 1]);
    // V couvre un quart de l'image : 0,2 m par unité de U, 0,8 m par unité de V
    const uvs = g.uvs!.map((x, i) => (i % 2 ? x / 4 : x));
    const s = uvStretchOf(g.positions, g.indices, uvs, 0.4);
    expect(Math.abs(s[0] / 0.5 - 1)).toBeLessThan(0.01);
    expect(Math.abs(s[1] / 2 - 1)).toBeLessThan(0.01);
    const corners = Array.from(g.indices).flatMap((v) => [uvs[v * 2], uvs[v * 2 + 1]]);
    expect(uvStretchOf(g.positions, g.indices, corners, 0.4, true)).toEqual(s);
    // UV réduites à un point : pas de valeur infinie
    expect(uvStretchOf(g.positions, g.indices, uvs.map(() => 0.5), 0.4)).toEqual([1, 1]);
  });
});

describe('atlasChannel', () => {
  it('UV par sommet égales à celles de boxAtlas par coin, sommets dédoublés aux seules coutures, déterministe', () => {
    const m = icosphere(0.1, 3);
    const nv = m.positions.length / 3;
    const at = atlasChannel(m.positions, m.indices, 1024);
    expect(at.indices.length).toBe(m.indices.length);
    // chaque coin garde son sommet source et reçoit l'UV que boxAtlas donne à ce coin
    const flat = new Float32Array(m.indices.length * 3);
    for (let c = 0; c < m.indices.length; c++) for (let k = 0; k < 3; k++) flat[c * 3 + k] = m.positions[m.indices[c] * 3 + k];
    const ref = boxAtlas(flat, 1024);
    for (let c = 0; c < m.indices.length; c++) {
      const v = at.indices[c];
      expect(at.remap[v]).toBe(m.indices[c]);
      expect(at.uvs[v * 2]).toBe(ref.uvs[c * 2]);
      expect(at.uvs[v * 2 + 1]).toBe(ref.uvs[c * 2 + 1]);
    }
    // dédoublement borné : seuls les sommets sur les bords de cartes (6 cartes au plus pour une sphère convexe)
    expect(at.charts).toBe(6);
    expect(at.remap.length).toBeGreaterThan(nv);
    expect(at.remap.length).toBeLessThan(nv * 1.3);
    // atlas utilisable, proxy soudé identique (le dédoublement ne touche pas la simulation)
    const pos2 = new Float32Array(at.remap.length * 3);
    for (let v = 0; v < at.remap.length; v++) for (let k = 0; k < 3; k++) pos2[v * 3 + k] = m.positions[at.remap[v] * 3 + k];
    const px = buildProxy({ positions: pos2, indices: at.indices, uvs: at.uvs });
    const a = auditUVs(px);
    expect(a.ok).toBe(true);
    expect(a.densitySpread).toBeLessThan(1.5);
    const px0 = buildProxy(m);
    expect(px.nVerts).toBe(px0.nVerts);
    expect(px.nTris).toBe(px0.nTris);
    expect(fingerprint(px)).toEqual(fingerprint(px0)); // numérotation des sommets soudés seule différente
    // déterminisme
    const again = atlasChannel(m.positions, m.indices, 1024);
    expect(Array.from(again.uvs)).toEqual(Array.from(at.uvs));
    expect(Array.from(again.remap)).toEqual(Array.from(at.remap));
  });
});
