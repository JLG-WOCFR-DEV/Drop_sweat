// Bilan du 22 décembre 2026 : défauts trouvés à la relecture, un test par défaut (échec constaté avant correction).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { type Box3, BufferGeometry, BufferAttribute, Frustum, Group, Matrix4, Vector3, Mesh, MeshStandardMaterial, MeshPhysicalMaterial, PerspectiveCamera, SphereGeometry, Texture, DoubleSide, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import { DropField, DropSweatLive, DropSweatPlayer, applyWetness, bindProxyToHost, fakeWetTexture, parseDropSweat, releaseDropBackground } from '../src/index.ts';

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

  it('dropMinPixels nul, négatif ou non fini : aucun NaN ni Infinity dans les instances', () => {
    const cam = camAt(1.2);
    const ref = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, renderer, lod: { force: 0 } });
    ref.seek(2); ref.update(0, cam);
    const refFade = fades(ref);
    expect(refFade).toBeGreaterThan(0);

    for (const dropMinPixels of [0, -2, Number.NaN]) {
      const p = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, renderer, lod: { force: 1, dropMinPixels } });
      p.seek(2); p.update(0, cam);
      expect(p.stats.instances).toBe(ref.stats.instances);
      for (let i = 0; i < p.stats.instances; i++) {
        expect(Number.isFinite(p.field.misc[i * 4])).toBe(true);
      }
      expect(fades(p)).toBeCloseTo(refFade, 6);
      p.dispose();
    }

    const inf = new DropSweatPlayer(asset, new Mesh(hostGeometry(), new MeshStandardMaterial()), { wetness: false, renderer, lod: { force: 1, dropMinPixels: Infinity } });
    inf.seek(2); inf.update(0, cam);
    for (let i = 0; i < inf.stats.instances; i++) {
      expect(Number.isFinite(inf.field.misc[i * 4])).toBe(true);
      expect(inf.field.misc[i * 4]).toBe(0);
    }
    inf.dispose();
    ref.dispose();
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

// lot 6.5a : un support que la caméra ne voit pas n'est pas évalué
describe('support hors champ (lot 6.5a)', () => {
  /** même boucle, chutes de `ticks` (120 par seconde) dans le vide */
  const falling = (ticks: number) => { const a = parseDropSweat(bytes); a.file.arcs.duration.fill(ticks); return a; };
  const make = (opts = {}, a = asset) => {
    const host = new Mesh(hostGeometry(), new MeshStandardMaterial());
    host.updateMatrixWorld();
    return { host, p: new DropSweatPlayer(a, host, { wetness: false, renderer, lod: { force: 0 }, ...opts }) };
  };
  const away = () => { const c = camAt(1.2); c.lookAt(0, 0, 10); c.updateMatrixWorld(); return c; };

  it('caméra détournée : évaluation sautée, horloge continue, aucun impact ; au retour, la même image sans rafale', () => {
    const a = make().p, ref = make({ pauseOffscreen: false }).p;
    const front = camAt(1.2), back = away();
    let seenOff = 0, seenRef = 0;
    for (let i = 0; i < 400; i++) {
      const off = i >= 100 && i < 300;
      a.update(1 / 60, off ? back : front); ref.update(1 / 60, off ? back : front);
      expect(a.stats.offscreen).toBe(off);
      expect(a.time).toBe(ref.time);
      if (off) { expect(a.impacts).toHaveLength(0); expect(a.stats.instances).toBe(0); seenOff++; continue; }
      seenRef += ref.impacts.length;
      expect(a.impacts.map((e) => e.id)).toEqual(ref.impacts.map((e) => e.id));
      expect(a.stats.instances).toBe(ref.stats.instances);
      const n = a.stats.instances * 4;
      expect(Buffer.compare(Buffer.from(a.field.posRadius.slice(0, n).buffer), Buffer.from(ref.field.posRadius.slice(0, n).buffer))).toBe(0);
    }
    expect(seenOff).toBe(200);
    expect(seenRef).toBeGreaterThan(0);
  });

  it('aucune goutte visible n\'est perdue : tant qu\'une goutte est dans le champ, le support est évalué', () => {
    const { p } = make(), ref = make({ pauseOffscreen: false }).p;
    const frustum = new Frustum(), m = new Matrix4(), v = new Vector3();
    let near = 0, skipped = 0;
    // la caméra tourne sur elle-même, dans les deux axes, à plusieurs instants de la boucle
    for (let i = 0; i < 1500; i++) {
      const c = camAt(0.6);
      c.rotation.set(Math.sin(i * 0.37) * 1.4, i * 0.11, 0); c.updateMatrixWorld();
      p.update(1 / 30, c); ref.update(1 / 30, c);
      frustum.setFromProjectionMatrix(m.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
      let inView = 0;
      for (let k = 0; k < ref.stats.instances; k++) if (frustum.containsPoint(v.fromArray(ref.field.posRadius, k * 4))) inView++;
      if (inView > 0) { near++; expect(p.stats.offscreen).toBe(false); }
      if (p.stats.offscreen) skipped++;
    }
    expect(near).toBeGreaterThan(50);
    expect(skipped).toBeGreaterThan(500);
  });

  it('gouttes en chute sous le support, lui-même hors champ : encore à l\'image, donc évaluées', () => {
    const { p } = make({}, falling(40)), ref = make({ pauseOffscreen: false }, falling(40)).p;
    // la goutte la plus basse de la boucle, visée de près par une caméra étroite
    let low = new Vector3(0, 1, 0), at = 0;
    for (let t = 0; t < ref.loopSeconds; t += 1 / 60) {
      ref.seek(t); ref.update(0);
      for (let k = 0; k < ref.stats.instances; k++) if (ref.field.posRadius[k * 4 + 1] < low.y) { low = new Vector3().fromArray(ref.field.posRadius, k * 4); at = t; }
    }
    const c = new PerspectiveCamera(2, 1, 0.01, 100); c.position.set(low.x, low.y - 0.01, low.z + 1); c.updateMatrixWorld();
    p.host.geometry.computeBoundingSphere();
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
    expect(frustum.intersectsSphere(p.host.geometry.boundingSphere!)).toBe(false);
    expect(frustum.containsPoint(low)).toBe(true);
    expect(low.y).toBeLessThan(-0.4);
    p.seek(at); p.update(0, c);
    expect(p.stats.offscreen).toBe(false);
  });

  it('longue chute derrière une caméra inclinée : sautée même quand la boîte entière touche encore le tronc', () => {
    const { host, p } = make({}, falling(240)), ref = make({ pauseOffscreen: false }, falling(240));
    ref.p.seek(2); ref.p.update(0);
    const frustum = new Frustum(), m = new Matrix4(), v = new Vector3();
    let finer = 0, lost = 0;
    for (let tilt = -30; tilt <= 30; tilt += 10) for (let yaw = 0; yaw < 360; yaw += 15) for (const d of [0.8, 1.7]) {
      const c = new PerspectiveCamera(50, 1.6, 0.01, 100); c.rotation.x = (tilt * Math.PI) / 180; c.updateMatrixWorld();
      host.position.set(d * Math.sin((yaw * Math.PI) / 180), -0.3, d * Math.cos((yaw * Math.PI) / 180)); host.updateMatrixWorld();
      p.seek(2); p.update(0, c);
      if (!p.stats.offscreen) continue;
      frustum.setFromProjectionMatrix(m.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
      if (frustum.intersectsBox((p as unknown as { bounds: Box3 }).bounds.clone().applyMatrix4(host.matrixWorld))) finer++;
      for (let k = 0; k < ref.p.stats.instances; k++) if (frustum.containsPoint(v.fromArray(ref.p.field.posRadius, k * 4).applyMatrix4(host.matrixWorld))) lost++;
    }
    expect(lost).toBe(0);
    expect(finer).toBeGreaterThan(0);
  });

  it('support caché (visible = false, ou un parent caché) : sauté ; hôte jamais écarté par Three.js : toujours évalué', () => {
    const { host, p } = make(), g = new Group(), cam = camAt(1.2);
    g.add(host); g.visible = false;
    p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(true);
    g.visible = true;
    p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(false);
    host.frustumCulled = false;
    p.update(1 / 60, away()); expect(p.stats.offscreen).toBe(false);
  });

  it('hôte déplacé avant update : sa position du moment décide, pas celle de l\'image d\'avant', () => {
    const { host, p } = make(), cam = camAt(1.2);
    p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(false);
    host.position.x = 50; p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(true);
    host.position.x = 0; p.update(1 / 60, cam); expect(p.stats.offscreen).toBe(false);
  });

  it('givre présent : le front continue d\'avancer hors champ, le support reste évalué', () => {
    const { p } = make();
    p.update(1 / 60, camAt(1.2)); p.frost = 0.6;
    p.update(1 / 60, away()); expect(p.stats.offscreen).toBe(false);
  });

  it('sans caméra, ou hors champ dès la première image : rien d\'affiché par erreur', () => {
    const a = make().p; a.update(1 / 60); expect(a.stats.offscreen).toBe(false); expect(a.stats.instances).toBeGreaterThan(0);
    const b = make().p; b.update(1 / 60, away()); expect(b.stats.offscreen).toBe(true); expect(b.field.visible).toBe(false);
  });
});

describe('fond lu par les gouttes (6.5f)', () => {
  it('plusieurs champs : une seule copie de l\'image par rendu', () => {
    // Three.js copie l'image une fois par rendu et par référence rendue par `updateReference` (NodeFrame.updateBeforeNode)
    const frame = { renderer: { getRenderTarget: () => null, getCanvasTarget: () => canvasTarget } }, canvasTarget = {};
    const readers = new Set<unknown>(), references = new Set<unknown>();
    for (const field of [new DropField({ maxInstances: 1 }), new DropField({ maxInstances: 1 })]) {
      const backdrop = (field.material as unknown as { backdropNode: { traverse(f: (n: { isOutputTextureNode?: boolean; updateReference(f: unknown): unknown }) => void): void } }).backdropNode;
      backdrop.traverse((n) => { if (n.isOutputTextureNode) { readers.add(n); references.add(n.updateReference(frame)); } });
    }
    expect(readers.size).toBeGreaterThanOrEqual(2);
    expect(references.size).toBe(1);
  });

  it('isolation par renderer et libération après perte de contexte', () => {
    const canvasTarget = {};
    const frame = { renderer: { getRenderTarget: () => null, getCanvasTarget: () => canvasTarget } };
    const collectRefs = (fields: DropField[]) => {
      const refs = new Set<unknown>();
      for (const field of fields) {
        const backdrop = (field.material as unknown as { backdropNode: { traverse(f: (n: { isOutputTextureNode?: boolean; updateReference(f: unknown): unknown }) => void): void } }).backdropNode;
        backdrop.traverse((n) => { if (n.isOutputTextureNode) refs.add(n.updateReference(frame)); });
      }
      return refs;
    };
    const r1 = { id: 1 }, r2 = { id: 2 };
    const a = new DropField({ maxInstances: 1, renderer: r1 });
    const b = new DropField({ maxInstances: 1, renderer: r1 });
    const c = new DropField({ maxInstances: 1, renderer: r2 });
    const refsR1 = collectRefs([a, b]);
    const refsBoth = collectRefs([a, c]);
    expect(refsR1.size).toBe(1);
    expect(refsBoth.size).toBe(2);

    const beforeRelease = [...refsR1][0];
    releaseDropBackground(r1);
    const d = new DropField({ maxInstances: 1, renderer: r1 });
    const afterRelease = [...collectRefs([d])][0];
    expect(afterRelease).not.toBe(beforeRelease);

    releaseDropBackground(r1);
    releaseDropBackground(r2);
    for (const field of [a, b, c, d]) field.dispose();
  });
});

describe('finesse des gouttes (lot 7.3c)', () => {
  it('maillage fin seulement pour de grosses gouttes à l’écran, sans aller-retour au seuil', () => {
    const f = new DropField({ maxInstances: 2, quality: 'game' }), g = f.geometry;
    f.set(0, 0, 0, 0, 0.002, 0, 0, 1, 1, 0, -1, 0, 0, 1, 0, 0, 0);
    const triangles = (pxPerM: number) => { f.pxPerM = pxPerM; f.commit(1); return g.drawRange.count / 3; };
    expect(triangles(0)).toBe(96);
    expect(triangles(2900)).toBe(96); // 5,8 pixels de rayon
    expect(triangles(3100)).toBe(576);
    expect(triangles(2900)).toBe(576);
    expect(triangles(2500)).toBe(96);
    const index = g.index!, n = g.getAttribute('aDome').count;
    expect(index.count / 3).toBe(96 + 576);
    expect(Math.max(...(index.array as Uint16Array))).toBe(n - 1);
    f.dispose();
  });
});
