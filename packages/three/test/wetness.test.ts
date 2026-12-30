// Lot 6.4b : film et absorption séparés, référence de la formule portée en TSL (wetness.ts) et en HLSL
// (DropSweatMaterialCode.h), comparée à des valeurs calculées à la main.
import { describe, it, expect } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { HOST_MATERIALS, WETNESS_OCTAVES, absorbedMean, absorbedStrength, applyWetness, fakeWetTexture, wetClocks } from '../src/index.ts';

const TSL = TSLTyped as unknown as {
  stack(): unknown;
  getCurrentStack(): unknown;
  setCurrentStack(s: unknown): void;
};

const L = 20, D = 8;

describe('film et absorption (lot 6.4b)', () => {
  it('un passage : le film sèche en dryTime, l\'absorption en dryTime × absorb', () => {
    // passage à t = 2 s, force 0,5 ; à t = 6 s, âge 4 s
    const c = wetClocks([2, 0, 0.5, 0], 6, { dryTime: D, loop: L, absorb: 4 });
    expect(c.film).toBeCloseTo(0.5 * (1 - 4 / 8), 12);
    expect(c.absorbed).toBeCloseTo(0.5 * (1 - 4 / 32), 12);
    // à t = 12 s, âge 10 s : plus de film, support encore sombre
    const d = wetClocks([2, 0, 0.5, 0], 12, { dryTime: D, loop: L, absorb: 4 });
    expect(d.film).toBe(0);
    expect(d.absorbed).toBeCloseTo(0.5 * (1 - 10 / 32), 12);
  });

  it('deux passages : maximum de chaque horloge, pas forcément le même passage', () => {
    // âges 9 s (force 1) et 1 s (force 0,3) : film = 0,3 × 7/8 (second), absorbé = 1 × 23/32 (premier)
    const c = wetClocks([1, 9, 1, 0.3], 10, { dryTime: D, loop: L, absorb: 4 });
    expect(c.film).toBeCloseTo(0.2625, 12);
    expect(c.absorbed).toBeCloseTo(0.71875, 12);
  });

  it('raccord de boucle : mêmes valeurs à t = 0 et t = durée, âge compté par-dessus le raccord', () => {
    const o = { dryTime: D, loop: L, absorb: 4 }, t = [18, 0, 1, 0] as const;
    // passage à 18 s, vu à 1 s de la boucle suivante : âge 3 s
    expect(wetClocks(t, 1, o)).toEqual({ film: 0.625, absorbed: 0.90625 });
    expect(wetClocks(t, 0, o)).toEqual(wetClocks(t, L, o));
    const before = wetClocks(t, L - 1e-6, o), after = wetClocks(t, 1e-6, o);
    expect(after.film).toBeCloseTo(before.film, 5);
    expect(after.absorbed).toBeCloseTo(before.absorbed, 5);
    // séchage plus long que la boucle : jamais sec, minimum juste avant le passage suivant
    expect(wetClocks(t, 18 - 1e-9, o).absorbed).toBeCloseTo(1 - 20 / 32, 6);
  });

  it('absorb = 1 : une seule horloge, comme avant le lot ; jamais plus courte que le film', () => {
    for (let i = 0; i < 200; i++) {
      const t = [(i * 7.3) % L, (i * 3.1) % L, (i % 11) / 10, (i % 5) / 4] as const, time = (i * 1.7) % L;
      const a = wetClocks(t, time, { dryTime: D, loop: L, absorb: 1 });
      expect(a.absorbed).toBe(a.film);
      expect(wetClocks(t, time, { dryTime: D, loop: L, absorb: 0.2 }).absorbed).toBe(a.film);
    }
  });

  it('support jamais mouillé : zéro, quelle que soit l\'absorption', () => {
    expect(wetClocks([0, 0, 0, 0], 3, { dryTime: D, loop: L, absorb: 6 })).toEqual({ film: 0, absorbed: 0 });
  });

  it('séchage par le jeu : la teinte reste quand le film part, tout est sec à dryness = 1', () => {
    expect(absorbedStrength(1, 0.3, 1)).toBeCloseTo(0.7, 12); // absorb = 1 : le facteur du film
    expect(absorbedStrength(1, 0.5, 4)).toBe(1); // moitié du film parti, pierre aussi sombre
    expect(absorbedStrength(1, 0.9, 4)).toBeCloseTo(0.4, 12);
    expect(absorbedStrength(1, 1, 6)).toBe(0);
    expect(absorbedStrength(0, 0, 6)).toBe(0); // intensité nulle : matériau d'origine
    expect(absorbedStrength(0.5, 0, 6)).toBe(0.5);
  });

  it('humidité moyenne de loin : exacte pour un passage par boucle', () => {
    // moyenne numérique des deux horloges sur la boucle, pour un passage de force 0,8
    for (const [dry, absorb] of [[8, 1], [8, 2], [8, 4], [30, 4]] as const) {
      let f = 0, a = 0; const n = 20000;
      for (let i = 0; i < n; i++) { const c = wetClocks([5, 0, 0.8, 0], ((i + 0.5) / n) * L, { dryTime: dry, loop: L, absorb }); f += c.film / n; a += c.absorbed / n; }
      expect(absorbedMean(f, { dryTime: dry, loop: L, absorb })).toBeCloseTo(a, 4);
    }
    expect(absorbedMean(0.37, { dryTime: 8, loop: L, absorb: 1 })).toBe(0.37);
    expect(absorbedMean(0.9, { dryTime: 1, loop: L, absorb: 6 })).toBe(1);
  });

  it('valeurs par défaut : l\'image d\'avant le lot ; matières du support', () => {
    const u = applyWetness(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), fakeWetTexture(8)).uniforms;
    expect([u.absorb.value, u.absorbMin.value, u.filmCoat.value]).toEqual([1, 0, 0.4]);
    const v = applyWetness(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), fakeWetTexture(8), HOST_MATERIALS.limestone).uniforms;
    expect([v.porosity.value, v.darken.value, v.absorb.value, v.filmCoat.value]).toEqual([0.85, 0.55, 4, 0.15]);
    expect(Object.keys(HOST_MATERIALS)).toEqual(['limestone', 'plaster', 'skin', 'waxyLeaf']);
  });

  it('mode shader lite : saute la pente B-spline 9 lectures et réduit les octaves de buée', () => {
    const inspect = (root: unknown) => {
      const seen = new Set<unknown>();
      let zeroArgCalls = 0;
      const walk = (v: unknown) => {
        if (!v || typeof v !== 'object' || seen.has(v)) return;
        seen.add(v);
        const node = v as {
          isShaderCallNodeInternal?: boolean;
          isNode?: boolean;
          shaderNode?: { jsFunc?: (...args: unknown[]) => unknown };
        };
        if (node.isShaderCallNodeInternal && node.shaderNode?.jsFunc && node.shaderNode.jsFunc.length === 0) {
          zeroArgCalls++;
          const s = TSL.stack();
          const prev = TSL.getCurrentStack();
          TSL.setCurrentStack(s);
          try { walk(node.shaderNode.jsFunc()); } finally { TSL.setCurrentStack(prev); }
          walk(s);
        }
        if (Array.isArray(v)) for (const item of v) walk(item);
        else if (node.isNode || Object.getPrototypeOf(v) === Object.prototype) {
          for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
            if (k !== 'parents' && k !== 'parent' && k !== 'value' && k !== 'shaderNode') walk(child);
          }
        }
      };
      walk(root);
      return { nodes: seen.size, zeroArgCalls };
    };
    const full = applyWetness(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), fakeWetTexture(8), { wetnessQuality: 'full' });
    const lite = applyWetness(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), fakeWetTexture(8), { wetnessQuality: 'lite' });
    expect(full.quality).toBe('full');
    expect(lite.quality).toBe('lite');
    expect(WETNESS_OCTAVES.full).toHaveLength(3);
    expect(WETNESS_OCTAVES.lite).toHaveLength(1);
    const a = inspect(full.material.normalNode);
    const b = inspect(lite.material.normalNode);
    // filmSlope (pente B-spline 9 lectures) est absente en mode lite
    expect(b.zeroArgCalls).toBe(a.zeroArgCalls - 1);
    expect(b.nodes).toBeLessThan(a.nodes);
    full.restore();
    lite.restore();
  });
});
