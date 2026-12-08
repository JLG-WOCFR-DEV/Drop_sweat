import * as THREE from 'three/webgpu';
import { boxAtlas } from '@drop-sweat/core';

export type SceneName = 'plane' | 'sphere' | 'torus' | 'ledge' | 'can';
export const SCENES: SceneName[] = ['plane', 'sphere', 'torus', 'ledge', 'can'];

export interface TestScene {
  name: string;
  /** géométrie non indexée avec UV atlas sans chevauchement */
  geometry: THREE.BufferGeometry;
  metersPerUV: number;
  material: 'paint' | 'skin' | 'stone' | 'metal';
  /** rotation de l'objet dans le monde (la gravité est convertie en repère objet) */
  rotation: THREE.Euler;
  target: THREE.Vector3;
  cams: Record<string, [number, number, number]>;
}

function withAtlas(g: THREE.BufferGeometry, res = 1024) {
  const ni = g.index ? g.toNonIndexed() : g;
  ni.deleteAttribute('uv');
  const pos = ni.getAttribute('position').array as Float32Array;
  const at = boxAtlas(pos, res);
  ni.setAttribute('uv', new THREE.BufferAttribute(at.uvs, 2));
  ni.computeVertexNormals();
  return { geometry: ni, metersPerUV: at.metersPerUV };
}

export function buildScene(name: string, opts: { tilt?: number } = {}): TestScene {
  switch (name) {
    case 'plane': {
      const g = new THREE.PlaneGeometry(0.3, 0.3, 60, 60);
      const { geometry, metersPerUV } = withAtlas(g);
      const tilt = ((opts.tilt ?? 75) * Math.PI) / 180; // angle avec l'horizontale
      return { name, geometry, metersPerUV, material: 'paint', rotation: new THREE.Euler(-(Math.PI / 2 - tilt), 0, 0), target: new THREE.Vector3(0, 0, 0),
        cams: { front: [0, 0.05, 0.42], close: [0.02, 0.02, 0.14], side: [0.35, 0.05, 0.2] } };
    }
    case 'sphere': {
      const { geometry, metersPerUV } = withAtlas(new THREE.SphereGeometry(0.08, 128, 96));
      return { name, geometry, metersPerUV, material: 'skin', rotation: new THREE.Euler(), target: new THREE.Vector3(0, 0, 0),
        cams: { front: [0, 0.03, 0.3], close: [0.02, 0.0, 0.14], side: [0.25, -0.05, 0.12], under: [0.12, -0.18, 0.12] } };
    }
    case 'torus': {
      const g = new THREE.TorusGeometry(0.07, 0.025, 48, 128);
      g.rotateX(Math.PI / 2);
      const { geometry, metersPerUV } = withAtlas(g);
      return { name, geometry, metersPerUV, material: 'metal', rotation: new THREE.Euler(), target: new THREE.Vector3(0, 0, 0),
        cams: { front: [0, 0.12, 0.26], close: [0.03, 0.02, 0.15], side: [0.25, -0.02, 0.0], under: [0.0, -0.16, 0.16] } };
    }
    case 'can': {
      const { geometry, metersPerUV } = withAtlas(new THREE.CylinderGeometry(0.033, 0.033, 0.12, 96, 48, false));
      return { name, geometry, metersPerUV, material: 'metal', rotation: new THREE.Euler(), target: new THREE.Vector3(0, 0, 0),
        cams: { front: [0, 0.02, 0.24], close: [0.01, 0.01, 0.11], side: [0.2, 0.06, 0.1] } };
    }
    case 'ledge':
    default: {
      // profil rectiligne (x = avancée hors du mur, y = hauteur) extrudé sur z, maillé sur une grille de 5 mm
      const P: [number, number][] = [[0, 0], [0.13, 0], [0.13, 0.04], [0.03, 0.04], [0.03, 0.14], [0.10, 0.14], [0.10, 0.16], [0.03, 0.16], [0.03, 0.26], [0, 0.26]];
      const g = latticeExtrude(P, 0.16, 0.005);
      g.translate(-0.06, -0.13, -0.08);
      g.rotateY(-Math.PI / 2); // avancée vers +z (vers la caméra)
      const { geometry, metersPerUV } = withAtlas(g);
      return { name: 'ledge', geometry, metersPerUV, material: 'stone', rotation: new THREE.Euler(), target: new THREE.Vector3(0, 0, 0.02),
        cams: { front: [0.18, 0.05, 0.34], close: [0.05, 0.0, 0.16], side: [0.36, 0.0, 0.05], under: [0.12, -0.06, 0.22] } };
    }
  }
}

/**
 * Extrusion d'un profil rectiligne (sens trigonométrique) sur z ∈ [0, depth], maillée sur un treillis
 * de pas h : tous les sommets tombent sur le treillis, donc les faces se raccordent sans jonction en T.
 */
export function latticeExtrude(P: [number, number][], depth: number, h: number): THREE.BufferGeometry {
  const out: number[] = [];
  const tri = (a: number[], b: number[], c: number[], nx: number, ny: number, nz: number) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * nx + cy * ny + cz * nz < 0) out.push(...a, ...c, ...b); else out.push(...a, ...b, ...c);
  };
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[]) => { tri(a, b, c, n[0], n[1], n[2]); tri(a, c, d, n[0], n[1], n[2]); };
  const nz = Math.round(depth / h);
  // flancs
  for (let i = 0; i < P.length; i++) {
    const A = P[i], B = P[(i + 1) % P.length];
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const ns = Math.max(1, Math.round(len / h));
    const n = [(B[1] - A[1]) / len, -(B[0] - A[0]) / len, 0];
    for (let s = 0; s < ns; s++) for (let k = 0; k < nz; k++) {
      const p = (t: number, z: number) => [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, z];
      quad(p(s / ns, k * h), p((s + 1) / ns, k * h), p((s + 1) / ns, (k + 1) * h), p(s / ns, (k + 1) * h), n);
    }
  }
  // faces avant et arrière : cases du treillis dont le centre est dans le profil
  const inside = (x: number, y: number) => {
    let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
    }
    return c;
  };
  let xMax = 0, yMax = 0;
  for (const [x, y] of P) { xMax = Math.max(xMax, x); yMax = Math.max(yMax, y); }
  for (let i = 0; i * h < xMax - 1e-9; i++) for (let j = 0; j * h < yMax - 1e-9; j++) {
    if (!inside((i + 0.5) * h, (j + 0.5) * h)) continue;
    const x0 = i * h, x1 = (i + 1) * h, y0 = j * h, y1 = (j + 1) * h;
    quad([x0, y0, depth], [x1, y0, depth], [x1, y1, depth], [x0, y1, depth], [0, 0, 1]);
    quad([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [0, 0, -1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
  return g;
}

/** Subdivise chaque triangle (milieu des arêtes) jusqu'à ce que toutes les arêtes soient < maxEdge. */
export function subdivideToEdge(g: THREE.BufferGeometry, maxEdge: number): THREE.BufferGeometry {
  const src = (g.index ? g.toNonIndexed() : g).getAttribute('position').array as Float32Array;
  let tris: number[][] = [];
  for (let i = 0; i < src.length; i += 9) tris.push(Array.from(src.subarray(i, i + 9)));
  const len = (t: number[], a: number, b: number) => Math.hypot(t[a * 3] - t[b * 3], t[a * 3 + 1] - t[b * 3 + 1], t[a * 3 + 2] - t[b * 3 + 2]);
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    const out: number[][] = [];
    for (const t of tris) {
      const m = Math.max(len(t, 0, 1), len(t, 1, 2), len(t, 2, 0));
      if (m <= maxEdge) { out.push(t); continue; }
      changed = true;
      const p = (i: number) => [t[i * 3], t[i * 3 + 1], t[i * 3 + 2]];
      const mid = (i: number, j: number) => [(t[i * 3] + t[j * 3]) / 2, (t[i * 3 + 1] + t[j * 3 + 1]) / 2, (t[i * 3 + 2] + t[j * 3 + 2]) / 2];
      const a = p(0), b = p(1), c = p(2), ab = mid(0, 1), bc = mid(1, 2), ca = mid(2, 0);
      out.push([...a, ...ab, ...ca], [...ab, ...b, ...bc], [...ca, ...bc, ...c], [...ab, ...bc, ...ca]);
    }
    tris = out;
    if (!changed) break;
  }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris.flat()), 3));
  return ng;
}

/** Matériaux de support avec un peu de détail pour que la réfraction des gouttes se voie. */
export function supportMaterial(kind: TestScene['material']): THREE.MeshPhysicalNodeMaterial {
  const m = new THREE.MeshPhysicalNodeMaterial();
  switch (kind) {
    case 'paint': m.color.set(0x8a1414); m.roughness = 0.35; m.clearcoat = 0.6; m.clearcoatRoughness = 0.15; break;
    case 'skin': m.color.set(0xc08a6c); m.roughness = 0.5; m.sheen = 0.3; m.sheenColor.set(0xffd0b0); break;
    case 'stone': m.color.set(0x8c8a84); m.roughness = 0.85; break;
    case 'metal': m.color.set(0xb8c0c8); m.roughness = 0.3; m.metalness = 1; break;
  }
  return m;
}

/** Petite texture de grain (albédo) pour donner du détail aux supports. */
export function grainTexture(kind: TestScene['material'], size = 512): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  let s = 12345 + kind.length * 77;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const base = new Float32Array(size * size);
  for (let i = 0; i < base.length; i++) base[i] = rnd();
  // flou en boîte (2 passes) pour un grain plus doux
  const blur = (src: Float32Array, r: number) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let acc = 0, n = 0;
      for (let d = -r; d <= r; d++) { acc += src[y * size + ((x + d + size) % size)]; n++; }
      out[y * size + x] = acc / n;
    }
    const out2 = new Float32Array(src.length);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let acc = 0, n = 0;
      for (let d = -r; d <= r; d++) { acc += out[((y + d + size) % size) * size + x]; n++; }
      out2[y * size + x] = acc / n;
    }
    return out2;
  };
  const coarse = blur(base, 6), fine = blur(base, 1);
  const amp = kind === 'stone' ? 0.9 : kind === 'skin' ? 0.35 : kind === 'paint' ? 0.25 : 0.2;
  for (let i = 0; i < base.length; i++) {
    const v = 1 + amp * ((coarse[i] - 0.5) * 3 + (fine[i] - 0.5) * 1.2);
    const c = Math.max(0, Math.min(255, Math.round(200 * v)));
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = c; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 6);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
