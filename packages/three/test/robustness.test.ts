// Bilan du 22 décembre 2026 : défauts trouvés à la relecture, un test par défaut (échec constaté avant correction).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { BufferGeometry, BufferAttribute, Mesh, MeshStandardMaterial, MeshPhysicalMaterial, PerspectiveCamera, SphereGeometry, Texture, DoubleSide, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import { DropSweatLive, DropSweatPlayer, applyWetness, bindProxyToHost, fakeWetTexture, parseDropSweat } from '../src/index.ts';

const bytes = new Uint8Array(readFileSync(new URL('../../../tools/golden/sphere-sweat.dsweat', import.meta.url)));
const asset = parseDropSweat(bytes);
const f = asset.file;

function hostGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from(f.positions), 3));
  g.setIndex(new BufferAttribute(Uint32Array.from(f.indices), 1));
  g.setAttribute('uv', new BufferAttribute(new Float32Array((f.positions.length / 3) * 2), 2));
  return g;
}
const renderer = { getDrawingBufferSize: (v: { set(x: number, y: number): unknown }) => { v.set(1280, 800); return v; } } as never;
const camAt = (d: number) => { const c = new PerspectiveCamera(35, 1.6, 0.01, 1000); c.position.set(0, 0, d); c.updateMatrixWorld(); return c; };
const fades = (p: DropSweatPlayer) => { let s = 0; for (let i = 0; i < p.stats.instances; i++) s += p.field.misc[i * 4]; return s; };

describe('niveau de détail 1', () => {
  it('imposé dès le départ : mêmes gouttes que le niveau 1 choisi par la caméra', () => {
    const cam = camAt(1.2);
    const auto = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, renderer });
    auto.seek(2); auto.update(0, cam);
    expect(auto.stats.lod).toBe(1);
    const forced = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, renderer, lod: { force: 1 } });
    forced.seek(2); forced.update(0, cam);
    expect(forced.stats.pxPerMm).toBeCloseTo(auto.stats.pxPerMm, 9);
    expect(fades(auto)).toBeGreaterThan(0);
    expect(fades(forced)).toBeCloseTo(fades(auto), 6);
  });

  it('imposé sans caméra : pas de taille à l\'écran connue, donc aucun fondu par taille', () => {
    const at = (force: 0 | 1) => {
      const p = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force } });
      p.seek(2); p.update(0);
      return fades(p);
    };
    expect(at(1)).toBeCloseTo(at(0), 6);
  });

  it('hôte agrandi : le fondu suit la taille réelle des gouttes à l\'écran', () => {
    const p = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, renderer, lod: { force: 1 } });
    p.seek(2); p.update(0, camAt(1.2));
    // hôte × 10 à une distance × 10 : l'image est la même, le fondu doit l'être aussi
    const big = new Mesh(hostGeometry(), new MeshStandardMaterial());
    big.scale.setScalar(10); big.updateMatrixWorld();
    const q = new DropSweatPlayer(asset, big, { wetness: false, renderer, lod: { force: 1 } });
    q.seek(2); q.update(0, camAt(12));
    expect(fades(p)).toBeGreaterThan(0);
    expect(fades(q)).toBeCloseTo(fades(p), 3);
  });
});

describe('horloge', () => {
  it('un pas de temps ou un instant de clip non fini n\'empoisonne pas la lecture', () => {
    const p = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, lod: { force: 0 } });
    p.update(0.5);
    p.update(NaN);
    expect(p.time).toBeCloseTo(0.5, 9);
    p.seek(NaN);
    p.update(0.25);
    expect(Number.isFinite(p.time)).toBe(true);
    expect(p.stats.instances).toBeGreaterThan(0);
  });
});

describe('rattachement du proxy', () => {
  it('hôte à une autre échelle : plus proche sommet exact, sans figer la page', () => {
    const host = new SphereGeometry(8, 128, 96).getAttribute('position') as BufferAttribute; // centimètres pris pour des mètres
    const src = new SphereGeometry(0.08, 12, 8).getAttribute('position').array as Float32Array;
    const proxy = src.slice(0, 60 * 3);
    const t0 = performance.now();
    const { map, maxGap } = bindProxyToHost(proxy, host);
    const ms = performance.now() - t0;
    let worst = 0;
    for (let v = 0; v < proxy.length / 3; v++) {
      let best = Infinity;
      for (let i = 0; i < host.count; i++) best = Math.min(best, Math.hypot(host.getX(i) - proxy[v * 3], host.getY(i) - proxy[v * 3 + 1], host.getZ(i) - proxy[v * 3 + 2]));
      const i = map[v], d = Math.hypot(host.getX(i) - proxy[v * 3], host.getY(i) - proxy[v * 3 + 1], host.getZ(i) - proxy[v * 3 + 2]);
      expect(d).toBeCloseTo(best, 9);
      worst = Math.max(worst, best);
    }
    expect(maxGap).toBeCloseTo(worst, 9);
    expect(ms).toBeLessThan(500);
  });

  it('proxy bien plus grand que l\'hôte, ou loin de lui : écart fini et mesuré, en temps borné', () => {
    const host = new SphereGeometry(0.08, 128, 96).getAttribute('position') as BufferAttribute;
    const proxy = Float32Array.from(new SphereGeometry(8, 24, 16).getAttribute('position').array);
    const t0 = performance.now();
    const { maxGap } = bindProxyToHost(proxy, host);
    expect(maxGap).toBeCloseTo(7.92, 2);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('DropSweatLive : libération', () => {
  it('rend au maillage son matériau, sa géométrie et ses enfants, sur plusieurs cycles', () => {
    const base = new MeshStandardMaterial();
    const geometry = new SphereGeometry(0.05, 32, 24);
    const host = new Mesh(geometry, base);
    for (let k = 0; k < 3; k++) {
      const live = new DropSweatLive(host, { preset: 'sweat', wetRes: 64 });
      live.update(1 / 60);
      expect(host.material).not.toBe(base);
      live.dispose();
      live.dispose();
      expect(host.material).toBe(base);
      expect(host.geometry).toBe(geometry);
      expect(host.children.length).toBe(0);
      const t = live.time;
      live.update(1 / 60); // appel tardif : sans effet
      expect(live.time).toBe(t);
    }
  });
});

describe('matériau de l\'hôte sous l\'humidité', () => {
  it('propriétés du matériau conservées (transparence, découpe, relief, vernis)', () => {
    const map = new Texture(), alphaMap = new Texture(), bumpMap = new Texture();
    const base = new MeshPhysicalMaterial({
      map, alphaMap, bumpMap, bumpScale: 0.4, transparent: true, opacity: 0.7, alphaTest: 0.5, depthWrite: false, side: DoubleSide,
      clearcoat: 0.8, clearcoatRoughness: 0.35, transmission: 0.25, ior: 1.33, flatShading: true,
    });
    const host = new Mesh(new SphereGeometry(0.05, 8, 6), base);
    const m = applyWetness(host, fakeWetTexture(16)).material as unknown as Record<string, unknown> & MeshPhysicalNodeMaterial;
    for (const k of ['map', 'alphaMap', 'bumpMap', 'bumpScale', 'transparent', 'opacity', 'alphaTest', 'depthWrite', 'side', 'clearcoat', 'clearcoatRoughness', 'transmission', 'ior', 'flatShading'] as const) {
      expect(m[k], k).toBe((base as unknown as Record<string, unknown>)[k]);
    }
  });

  it('tableau de matériaux : refusé avec un message clair, au lieu d\'un support blanc', () => {
    const host = new Mesh(new SphereGeometry(0.05, 8, 6), [new MeshStandardMaterial(), new MeshStandardMaterial()]);
    expect(() => applyWetness(host, fakeWetTexture(16))).toThrow(/matériaux/);
  });
});
