// Masque d'émission peint (PLAN étape 4.1) : un poids 0..1 par sommet du proxy soudé (les coins d'un même point
// partagent la valeur, pas de couture), recopié sur les sommets de rendu pour l'affichage et rendu dans l'atlas pour
// le bloc MASK et la micro-condensation.
import * as THREE from 'three/webgpu';
import type { Proxy } from '@drop-sweat/core';
import type { WetMapRasterizer } from '@drop-sweat/bake';
import { maskTextureFromImage } from '@drop-sweat/three';
import { hashArrays } from './bakeState.ts';

export const proxyHash = (px: Proxy): string => hashArrays(px.pos, px.tri, px.cornerUV);

export class MaskPainter {
  readonly proxy: Proxy;
  /** sommet de rendu → sommet du proxy (−1 : sommet d'un triangle dégénéré écarté) */
  private srcToProxy: Int32Array;
  /** attribut `dsMask` de la géométrie de rendu (affichage) */
  readonly attribute: THREE.BufferAttribute;
  /** masque rendu dans l'atlas (R8), pour la micro-condensation de l'aperçu */
  texture: THREE.DataTexture | null = null;
  private texData: Uint8Array | null = null;
  /** empreinte du maillage du solveur, ordre des sommets compris : le masque n'a de sens que sur lui */
  readonly hash: string;

  constructor(geometry: THREE.BufferGeometry, proxy: Proxy) {
    this.proxy = proxy;
    this.hash = proxyHash(proxy);
    const nSrc = geometry.getAttribute('position').count;
    this.srcToProxy = new Int32Array(nSrc).fill(-1);
    for (let c = 0; c < proxy.nTris * 3; c++) this.srcToProxy[proxy.cornerSource[c]] = proxy.tri[c];
    for (let v = 0; v < proxy.nVerts; v++) this.srcToProxy[proxy.proxyToSource[v]] = v;
    this.attribute = new THREE.BufferAttribute(new Float32Array(nSrc), 1);
    geometry.setAttribute('dsMask', this.attribute);
    this.syncAttribute();
  }

  get values(): Float32Array { return this.proxy.mask; }

  /** vrai si le masque vaut 1 partout (le bake n'écrit alors pas de bloc MASK) */
  isFull(): boolean {
    const m = this.proxy.mask;
    for (let v = 0; v < m.length; v++) if (m[v] < 1) return false;
    return true;
  }

  /** part de la surface qui émet (moyenne pondérée par l'aire) */
  coverage(): number {
    const px = this.proxy, m = px.mask;
    let s = 0;
    for (let t = 0; t < px.nTris; t++) s += px.area[t] * (m[px.tri[t * 3]] + m[px.tri[t * 3 + 1]] + m[px.tri[t * 3 + 2]]) / 3;
    return px.totalArea > 0 ? s / px.totalArea : 0;
  }

  /**
   * Touche de pinceau en `p` (repère du support, m) : poids (1 − (d/r)²)² × force, vers 1 (peindre) ou vers 0
   * (effacer). Renvoie le nombre de sommets touchés.
   */
  dab(p: THREE.Vector3, radius: number, strength: number, erase: boolean): number {
    const px = this.proxy, P = px.pos, m = px.mask, r2 = radius * radius;
    let n = 0;
    for (let v = 0; v < px.nVerts; v++) {
      const dx = P[v * 3] - p.x, dy = P[v * 3 + 1] - p.y, dz = P[v * 3 + 2] - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r2) continue;
      const f = 1 - d2 / r2, w = f * f * strength;
      m[v] = erase ? m[v] * (1 - w) : m[v] + (1 - m[v]) * w;
      n++;
    }
    if (n) this.syncAttribute();
    return n;
  }

  /** masque d'un projet, valeurs reprises telles quelles */
  set(values: Float32Array): void { this.proxy.mask.set(values); this.syncAttribute(); }
  /** remet le poids de quelques sommets (annuler, rétablir) */
  put(at: Uint32Array, values: Float32Array): void { const m = this.proxy.mask; for (let i = 0; i < at.length; i++) m[at[i]] = values[i]; this.syncAttribute(); }
  fill(value: number): void { this.proxy.mask.fill(value); this.syncAttribute(); }
  invert(): void { const m = this.proxy.mask; for (let v = 0; v < m.length; v++) m[v] = 1 - m[v]; this.syncAttribute(); }

  /**
   * Masque procédural pour les captures (`?mask=y+`, `x-`, …) : rampe le long d'un axe du repère du support, centrée
   * sur la boîte englobante, de largeur 10 % de son étendue. Axe inconnu, ou support sans épaisseur sur cet axe :
   * renvoie faux, le masque ne change pas.
   */
  procedural(spec: string): boolean {
    if (spec === 'sky') return this.sky();
    const m = /^([xyz])([+-])$/.exec(spec);
    if (!m) return false;
    const a = 'xyz'.indexOf(m[1]), sign = m[2] === '+' ? 1 : -1, px = this.proxy;
    const lo = px.bboxMin[a], hi = px.bboxMax[a], mid = (lo + hi) / 2, w = 0.1 * (hi - lo);
    const diagonal = Math.hypot(...[0, 1, 2].map((k) => px.bboxMax[k] - px.bboxMin[k]));
    if (!(w > 1e-7 * diagonal)) return false;
    for (let v = 0; v < px.nVerts; v++) px.mask[v] = Math.min(1, Math.max(0, 0.5 + (sign * (px.pos[v * 3 + a] - mid)) / w));
    this.syncAttribute();
    return true;
  }

  /**
   * Exposition au ciel (rosée, PLAN §13.2) : les faces tournées vers le haut rayonnent vers le ciel et se refroidissent,
   * la rosée s'y forme d'abord ; les faces tournées vers le bas en reçoivent peu. Normale de sommet = moyenne des
   * normales des triangles pondérées par l'aire.
   */
  private sky(): boolean {
    const px = this.proxy, ny = new Float64Array(px.nVerts), nl = new Float64Array(px.nVerts);
    for (let t = 0; t < px.nTris; t++) {
      const a = px.tri[t * 3], b = px.tri[t * 3 + 1], c = px.tri[t * 3 + 2], P = px.pos;
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
      const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const l = Math.hypot(cx, cy, cz);
      for (const v of [a, b, c]) { ny[v] += cy; nl[v] += l; }
    }
    for (let v = 0; v < px.nVerts; v++) {
      const up = nl[v] > 0 ? ny[v] / nl[v] : 0;
      px.mask[v] = Math.min(1, Math.max(0, (up + 0.15) / 0.75));
    }
    this.syncAttribute();
    return true;
  }

  /** valeurs par sommet de rendu (entrée `mask` de buildProxy pour le bake) */
  toSource(): Float32Array {
    const out = new Float32Array(this.srcToProxy.length).fill(1), m = this.proxy.mask;
    for (let s = 0; s < out.length; s++) { const v = this.srcToProxy[s]; if (v >= 0) out[s] = m[v]; }
    return out;
  }

  syncAttribute(): void {
    const a = this.attribute.array as Float32Array, m = this.proxy.mask;
    for (let s = 0; s < a.length; s++) { const v = this.srcToProxy[s]; a[s] = v >= 0 ? m[v] : 1; }
    this.attribute.needsUpdate = true;
  }

  /** rend le masque dans l'atlas aux dimensions du rasteriseur (mêmes texels et marge que la carte d'humidité) */
  updateTexture(raster: WetMapRasterizer): THREE.DataTexture {
    const f = raster.sampleVertexField(this.proxy, this.proxy.mask, 0);
    if (!this.texture || this.texture.image.width !== raster.width || this.texture.image.height !== raster.height) {
      this.texture?.dispose();
      this.texData = new Uint8Array(raster.width * raster.height);
      this.texture = maskTextureFromImage(this.texData, raster.width, raster.height);
    }
    const d = this.texData!;
    for (let i = 0; i < f.length; i++) d[i] = Math.max(0, Math.min(255, Math.floor(f[i] * 255 + 0.5)));
    this.texture.needsUpdate = true;
    return this.texture;
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
  }

  // ---------------------------------------------------------------- mémoire du navigateur (confort, facultatif)
  private key(scene: string): string { return `dropsweat.mask.${scene}.${this.hash}`; }
  /** clé d'avant le lot 6.6a, partagée par deux modèles homonymes : relue une fois, puis remplacée */
  private oldKey(scene: string): string { return `dropsweat.mask.${scene}.${this.proxy.nVerts}`; }

  save(scene: string): void {
    try {
      const k = this.key(scene);
      if (this.isFull()) { localStorage.removeItem(k); return; }
      const m = this.proxy.mask, b = new Uint8Array(m.length);
      for (let v = 0; v < m.length; v++) b[v] = Math.round(m[v] * 255);
      let s = '';
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      localStorage.setItem(k, btoa(s));
    } catch { /* stockage indisponible : le masque reste en mémoire */ }
  }

  load(scene: string): boolean {
    try {
      const old = this.oldKey(scene), s = localStorage.getItem(this.key(scene)) ?? localStorage.getItem(old);
      if (!s) return false;
      const bin = atob(s), m = this.proxy.mask;
      if (bin.length !== m.length) return false;
      for (let v = 0; v < m.length; v++) m[v] = bin.charCodeAt(v) / 255;
      this.syncAttribute();
      if (localStorage.getItem(old)) { localStorage.setItem(this.key(scene), s); localStorage.removeItem(old); }
      return true;
    } catch { return false; }
  }
}
