// Givre (PLAN §13.4, §14.3) : seuil de gel par sommet porté par le maillage de rendu, maintien des gouttes gelées
// attachées à leur point d'appui barycentrique, identité de copie stable et dégel progressif.
import { BufferAttribute, Matrix4, Vector3, type BufferGeometry, type Mesh, type Object3D } from 'three/webgpu';
import type { Proxy } from '@drop-sweat/core';
import type { DropField } from './DropField.ts';

/** Recherche du sommet du proxy le plus proche (positions de repos), par grille de hachage. */
export class ProxyVertexGrid {
  private readonly cell: number;
  private readonly map = new Map<string, number[]>();
  readonly px: Proxy;
  constructor(px: Proxy) {
    this.px = px;
    let ext = 0;
    for (let a = 0; a < 3; a++) ext = Math.max(ext, px.bboxMax[a] - px.bboxMin[a]);
    this.cell = Math.max(2e-3, ext / 64);
    for (let v = 0; v < px.nVerts; v++) {
      const k = this.key(px.pos[v * 3], px.pos[v * 3 + 1], px.pos[v * 3 + 2]);
      let l = this.map.get(k);
      if (!l) this.map.set(k, (l = []));
      l.push(v);
    }
  }
  private key(x: number, y: number, z: number, dx = 0, dy = 0, dz = 0): string {
    return `${Math.floor(x / this.cell) + dx},${Math.floor(y / this.cell) + dy},${Math.floor(z / this.cell) + dz}`;
  }
  /** sommet le plus proche dans les cellules voisines (jusqu'à 3 couronnes), −1 si aucun */
  nearest(x: number, y: number, z: number): number {
    const P = this.px.pos;
    let best = -1, bd = Infinity;
    for (let r = 1; r <= 3 && best < 0; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
        const l = this.map.get(this.key(x, y, z, dx, dy, dz));
        if (!l) continue;
        for (const v of l) {
          const d = (P[v * 3] - x) ** 2 + (P[v * 3 + 1] - y) ** 2 + (P[v * 3 + 2] - z) ** 2;
          if (d < bd) { bd = d; best = v; }
        }
      }
    }
    return best;
  }
}

const frostGeometryOwner = new WeakMap<BufferGeometry, object>();
/** clone → géométrie d'origine (voir `ensureUniqueFrostGeometry`) */
const frostCloneOrigin = new WeakMap<BufferGeometry, BufferGeometry>();

/**
 * Si plusieurs instances partagent la même `BufferGeometry` avec des orientations différentes (6.1c), clone
 * superficiellement la géométrie pour isoler l'attribut `dsFrost` sans dupliquer les tampons de positions/UV/indices.
 */
export function ensureUniqueFrostGeometry(host: Mesh, ownerToken: object): BufferGeometry {
  const g = host.geometry;
  const existing = frostGeometryOwner.get(g);
  if (existing && existing !== ownerToken) {
    const cloned = g.clone();
    // Partager les attributs géométriques immuables par référence, seul dsFrost est propre à cette instance
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'dsFrost') cloned.setAttribute(name, g.attributes[name]);
    }
    if (g.index) cloned.setIndex(g.index);
    host.geometry = cloned;
    frostGeometryOwner.set(cloned, ownerToken);
    frostCloneOrigin.set(cloned, g);
    return cloned;
  }
  frostGeometryOwner.set(g, ownerToken);
  return g;
}

/**
 * Libération d'un lecteur (lot 6.3f) : il n'est plus propriétaire de la géométrie, qu'un lecteur suivant reprend sans
 * la cloner. Un clone fait pour lui est retiré du maillage, qui retrouve sa géométrie d'origine ; seul l'attribut
 * propre au clone (`dsFrost`) est libéré, les tampons partagés restent à l'origine.
 */
export function releaseFrostGeometry(host: Mesh, ownerToken: object): void {
  const g = host.geometry;
  if (frostGeometryOwner.get(g) !== ownerToken) return;
  frostGeometryOwner.delete(g);
  const origin = frostCloneOrigin.get(g);
  if (!origin) return;
  frostCloneOrigin.delete(g);
  host.geometry = origin;
  for (const name of Object.keys(g.attributes)) if (name !== 'dsFrost') g.deleteAttribute(name);
  g.setIndex(null);
  g.dispose();
}

/**
 * Attribut `dsFrost` (seuil de gel, voir `frostSeed` de @drop-sweat/core) sur la géométrie de rendu : chaque sommet
 * reçoit le seuil du sommet du proxy le plus proche. À poser avant `applyWetness`, qui le lit s'il existe ; un
 * attribut déjà présent (de même taille) est réécrit sur place, ce qui permet de poser d'abord une valeur d'attente
 * (`grid` absent : 0,5 partout) et de calculer les seuils plus tard.
 */
export function setFrostSeedAttribute(geometry: BufferGeometry, grid: ProxyVertexGrid | null, seeds: Float32Array | null): void {
  const pos = geometry.getAttribute('position');
  const prev = geometry.getAttribute('dsFrost');
  const reuse = prev instanceof BufferAttribute && prev.count === pos.count && prev.itemSize === 1 && prev.array instanceof Float32Array;
  const out = reuse ? (prev.array as Float32Array) : new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const v = grid ? grid.nearest(pos.getX(i), pos.getY(i), pos.getZ(i)) : -1;
    out[i] = v >= 0 && seeds ? seeds[v] : 0.5;
  }
  if (reuse) prev.needsUpdate = true;
  else geometry.setAttribute('dsFrost', new BufferAttribute(out, 1));
}

/** Variante rapide (6.1c) : écrit `dsFrost` directement depuis une table `hostVert -> seedVert` pré-calculée. */
export function setFrostSeedAttributeFromIndex(geometry: BufferGeometry, vertexMap: Uint32Array | Int32Array, seeds: Float32Array): void {
  const pos = geometry.getAttribute('position');
  const prev = geometry.getAttribute('dsFrost');
  const reuse = prev instanceof BufferAttribute && prev.count === pos.count && prev.itemSize === 1 && prev.array instanceof Float32Array;
  const out = reuse ? (prev.array as Float32Array) : new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const v = vertexMap[i];
    out[i] = v >= 0 && v < seeds.length ? seeds[v] : 0.5;
  }
  if (reuse) prev.needsUpdate = true;
  else geometry.setAttribute('dsFrost', new BufferAttribute(out, 1));
}

/** Surface déformable sur laquelle réévaluer les gouttes gelées à leur point d'appui barycentrique (6.1b). */
export interface FrostSurface {
  position(tri: number, u: number, v: number, out: Float64Array): void;
  normal(tri: number, u: number, v: number, out: Float64Array): void;
}

export interface FrostApplyOptions {
  /** identité de lecture interne stable au raccord (par défaut : `ids`) */
  keys?: ArrayLike<number>;
  /** triangle d'appui barycentrique de chaque instance (−1 en vol ou inconnu) */
  anchorTri?: ArrayLike<number>;
  /** coordonnées barycentriques (u, v) de chaque instance (2 flottants par instance) */
  anchorUV?: ArrayLike<number>;
  /** surface courante (pose skinnée ou repos) pour maintenir les gouttes gelées attachées à la peau */
  surface?: FrostSurface | null;
  /** échantillonnage direct du seuil au point d'appui barycentrique (évite le plus proche voisin sur pose animée) */
  seedAtAnchor?: (tri: number, u: number, v: number) => number;
}

interface Frozen {
  data: Float32Array;
  publicId: number;
  t0: number;
  seed: number;
  frame: number;
  tri: number;
  u: number;
  v: number;
  dirA: number;
  dirB: number;
  offA: number;
  offB: number;
  offN: number;
  thawStart: number;
}

/** direction du ciel (haut du monde, +Y) dans le repère objet de `obj`, pour `frostSeed({ up })` ; matrice monde à jour */
export function objectUp(obj: Object3D): [number, number, number] {
  obj.updateWorldMatrix(true, false);
  const v = new Vector3(0, 1, 0).transformDirection(new Matrix4().copy(obj.matrixWorld).invert());
  return [v.x, v.y, v.z];
}

/** durée du gel d'une goutte (opacification, pointe), s */
export const FREEZE_SECONDS = 0.4;
/** durée du fondu local au dégel quand la piste sous-jacente s'est éloignée ou terminée (PLAN §14.3, 6.1b), s */
export const THAW_SECONDS = 0.3;

const _p0 = new Float64Array(3), _p1 = new Float64Array(3), _p = new Float64Array(3), _n = new Float64Array(3);

function triBasis(surface: FrostSurface, tri: number, n: Float64Array, t1: Float64Array, t2: Float64Array): boolean {
  surface.position(tri, 0, 0, _p0);
  surface.position(tri, 1, 0, _p1);
  let ex = _p1[0] - _p0[0], ey = _p1[1] - _p0[1], ez = _p1[2] - _p0[2];
  const dn = ex * n[0] + ey * n[1] + ez * n[2];
  ex -= dn * n[0]; ey -= dn * n[1]; ez -= dn * n[2];
  const l = Math.hypot(ex, ey, ez);
  if (l < 1e-12) return false;
  t1[0] = ex / l; t1[1] = ey / l; t1[2] = ez / l;
  t2[0] = n[1] * t1[2] - n[2] * t1[1];
  t2[1] = n[2] * t1[0] - n[0] * t1[2];
  t2[2] = n[0] * t1[1] - n[1] * t1[0];
  return true;
}

const _t1 = new Float64Array(3), _t2 = new Float64Array(3);

function evalFrozenOnSurface(f: Frozen, surface: FrostSurface): void {
  surface.position(f.tri, f.u, f.v, _p);
  surface.normal(f.tri, f.u, f.v, _n);
  f.data[4] = _n[0]; f.data[5] = _n[1]; f.data[6] = _n[2];
  if (triBasis(surface, f.tri, _n, _t1, _t2)) {
    f.data[0] = _p[0] + f.offA * _t1[0] + f.offB * _t2[0] + f.offN * _n[0];
    f.data[1] = _p[1] + f.offA * _t1[1] + f.offB * _t2[1] + f.offN * _n[1];
    f.data[2] = _p[2] + f.offA * _t1[2] + f.offB * _t2[2] + f.offN * _n[2];
    const dx = f.dirA * _t1[0] + f.dirB * _t2[0];
    const dy = f.dirA * _t1[1] + f.dirB * _t2[1];
    const dz = f.dirA * _t1[2] + f.dirB * _t2[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    f.data[8] = dx / dl; f.data[9] = dy / dl; f.data[10] = dz / dl;
  } else {
    f.data[0] = _p[0]; f.data[1] = _p[1]; f.data[2] = _p[2];
  }
}

/**
 * Maintien des gouttes gelées (PLAN §13.4 et §14.3, 6.1b). Après le remplissage du `DropField` (live ou lecteur), `apply` :
 * - indexe par identité de copie stable (`opts.keys`, distincte pour deux copies simultanées de même `id` public) ;
 * - échantillonne le seuil au point d'appui barycentrique (`opts.seedAtAnchor`) quand disponible ;
 * - fige la goutte avec son ancre `(tri, u, v)` et la réévalue sur la surface déformée (`opts.surface`) à chaque image ;
 * - cache les gouttes apparues après le passage du front ;
 * - au dégel : reprend la piste immédiatement si elle est encore voisine, sinon fond la copie localement en `thawSeconds`
 *   (0,3 s) pendant que la piste réapparaît progressivement (ou fond seule si la piste est terminée).
 */
export class FrostHold {
  frost = 0;
  /** durée du fondu local au dégel quand la piste s'est éloignée ou terminée (s) */
  thawSeconds = THAW_SECONDS;
  private time = 0;
  private frame = 0;
  private readonly frozen = new Map<number, Frozen>();
  private readonly lastSeen = new Map<number, number>();
  private readonly seedCache = new Map<number, number>();
  private readonly liveIndex = new Map<number, number>();
  private wasActive = false;

  private readonly seedAt: (x: number, y: number, z: number) => number;
  constructor(seedAt: (x: number, y: number, z: number) => number) { this.seedAt = seedAt; }

  static fromProxy(px: Proxy, seeds: Float32Array): FrostHold {
    const grid = new ProxyVertexGrid(px);
    return new FrostHold((x, y, z) => { const v = grid.nearest(x, y, z); return v >= 0 ? seeds[v] : 0.5; });
  }

  /** nombre de gouttes actuellement prises dans la glace (hors copies en cours de fondu de dégel) */
  get frozenCount(): number {
    let c = 0;
    for (const f of this.frozen.values()) if (f.thawStart !== f.thawStart) c++;
    return c;
  }

  /** nombre de copies en cours de fondu de dégel */
  get thawingCount(): number {
    let c = 0;
    for (const f of this.frozen.values()) if (f.thawStart === f.thawStart) c++;
    return c;
  }

  /** vrai tant que des copies gelées ou en cours de dégel doivent être maintenues */
  get activeCount(): number { return this.frozen.size; }

  reset(): void { this.frozen.clear(); this.lastSeen.clear(); this.seedCache.clear(); this.liveIndex.clear(); this.wasActive = false; }

  /** `n` instances écrites dans `field`, identifiants publics dans `ids` ; renvoie le nouveau nombre (sans `commit`). */
  apply(field: DropField, n: number, ids: ArrayLike<number>, dt: number, opts?: FrostApplyOptions): number {
    this.time += Math.max(0, dt);
    const frost = this.frost;
    if (frost <= 0 && this.frozen.size === 0) { this.wasActive = false; return n; }
    const first = !this.wasActive;
    this.wasActive = true;
    const frame = ++this.frame;
    const pr = field.posRadius, ns = field.normalStretch, dp = field.dirPend, m = field.misc, fid = field.ids;
    const keys = opts?.keys ?? ids;
    const anchorTri = opts?.anchorTri;
    const anchorUV = opts?.anchorUV;
    const surface = opts?.surface ?? null;
    const seedAtAnchor = opts?.seedAtAnchor;

    // Index des gouttes posées présentes dans cette trame (pour décider reprise immédiate vs fondu au dégel)
    this.liveIndex.clear();
    for (let i = 0; i < n; i++) {
      if (m[i * 4 + 1] <= 0.5) this.liveIndex.set(keys[i], i);
    }

    // 1. Mise à jour de la surface des copies existantes + dégel (hystérésis 0,02)
    for (const [key, f] of this.frozen) {
      if (f.tri >= 0 && surface) evalFrozenOnSurface(f, surface);
      if (f.thawStart !== f.thawStart) {
        if (frost < f.seed - 0.02) {
          const li = this.liveIndex.get(key);
          if (li !== undefined) {
            const lo = li * 4;
            const d = Math.hypot(pr[lo] - f.data[0], pr[lo + 1] - f.data[1], pr[lo + 2] - f.data[2]);
            const near = Math.max(4 * f.data[3], 4e-3);
            if (d <= near || this.thawSeconds <= 0) {
              this.frozen.delete(key);
              continue;
            }
          } else if (this.thawSeconds <= 0) {
            this.frozen.delete(key);
            continue;
          }
          f.thawStart = this.time;
        }
      } else {
        if (frost > f.seed) {
          f.thawStart = NaN;
          f.t0 = this.time;
        } else if (this.time - f.thawStart >= this.thawSeconds) {
          this.frozen.delete(key);
        }
      }
    }

    // 2. Filtrage des gouttes vivantes : figer, cacher si nées derrière le front, ou faire réapparaître au dégel
    let w = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4, pubId = ids[i], key = keys[i];
      if (m[o + 1] > 0.5) { // en vol ; à frost = 1 le live s'arrête : une goutte resterait suspendue en l'air
        if (frost < 0.999) { copy(field, i, w); fid[w++] = pubId; }
        continue;
      }
      const known = first || this.lastSeen.has(key);
      this.lastSeen.set(key, frame);
      const existing = this.frozen.get(key);
      if (existing) {
        existing.frame = frame;
        if (existing.thawStart !== existing.thawStart) continue; // gelée : la piste reste cachée dessous
        // dégel progressif d'une piste éloignée : réapparition sans saut à travers le support
        const thawFrac = Math.min(1, Math.max(0, (this.time - existing.thawStart) / Math.max(1e-6, this.thawSeconds)));
        if (w !== i) copy(field, i, w);
        m[w * 4] *= thawFrac;
        fid[w++] = pubId;
        continue;
      }
      const tri = anchorTri ? anchorTri[i] : -1;
      const u = anchorUV ? anchorUV[i * 2] : 0;
      const v = anchorUV ? anchorUV[i * 2 + 1] : 0;
      let seed: number;
      if (tri >= 0 && seedAtAnchor) {
        seed = seedAtAnchor(tri, u, v);
      } else {
        const cached = this.seedCache.get(key);
        seed = cached !== undefined ? cached : this.seedAt(pr[o], pr[o + 1], pr[o + 2]);
        if (cached === undefined) this.seedCache.set(key, seed);
      }
      if (frost > seed) {
        if (known) {
          const data = new Float32Array(16);
          data.set(pr.subarray(o, o + 4), 0); data.set(ns.subarray(o, o + 4), 4); data.set(dp.subarray(o, o + 4), 8); data.set(m.subarray(o, o + 4), 12);
          data[15] = 0; // plus d'asymétrie de glisse
          let dirA = 1, dirB = 0, offA = 0, offB = 0, offN = 0;
          if (tri >= 0 && surface) {
            surface.position(tri, u, v, _p);
            surface.normal(tri, u, v, _n);
            if (triBasis(surface, tri, _n, _t1, _t2)) {
              dirA = dp[o] * _t1[0] + dp[o + 1] * _t1[1] + dp[o + 2] * _t1[2];
              dirB = dp[o] * _t2[0] + dp[o + 1] * _t2[1] + dp[o + 2] * _t2[2];
              const ox = pr[o] - _p[0], oy = pr[o + 1] - _p[1], oz = pr[o + 2] - _p[2];
              offA = ox * _t1[0] + oy * _t1[1] + oz * _t1[2];
              offB = ox * _t2[0] + oy * _t2[1] + oz * _t2[2];
              offN = ox * _n[0] + oy * _n[1] + oz * _n[2];
            }
          }
          this.frozen.set(key, {
            data, publicId: pubId, t0: first ? this.time - FREEZE_SECONDS : this.time,
            seed, frame, tri, u, v, dirA, dirB, offA, offB, offN, thawStart: NaN,
          });
        } else this.lastSeen.delete(key); // née après le front : reste inconnue, donc cachée tant que la zone est gelée
        continue;
      }
      if (w !== i) copy(field, i, w);
      fid[w++] = pubId;
    }

    // 3. Copies gelées et en cours de dégel (respect strict de field.maxInstances)
    for (const f of this.frozen.values()) {
      if (w >= field.maxInstances) break;
      const o = w * 4, d = f.data;
      pr.set(d.subarray(0, 4), o); ns.set(d.subarray(4, 8), o); dp.set(d.subarray(8, 12), o); m.set(d.subarray(12, 16), o);
      let prog = Math.min(1, (this.time - f.t0) / FREEZE_SECONDS) + Math.min(1, Math.max(0, (frost - f.seed - 0.15) / 0.35));
      if (f.thawStart === f.thawStart) {
        const keep = Math.max(0, 1 - (this.time - f.thawStart) / Math.max(1e-6, this.thawSeconds));
        m[o] *= keep;
        prog *= keep;
      }
      m[o + 1] = -Math.max(1e-3, prog);
      fid[w++] = f.publicId;
    }
    if ((frame & 63) === 0) {
      for (const [k, fr] of this.lastSeen) if (fr < frame - 2) this.lastSeen.delete(k);
      if (this.seedCache.size > 65536) this.seedCache.clear();
    }
    return w;
  }
}

function copy(field: DropField, from: number, to: number): void {
  if (from === to) return;
  const a = from * 4, b = to * 4;
  for (const arr of [field.posRadius, field.normalStretch, field.dirPend, field.misc]) {
    arr[b] = arr[a]; arr[b + 1] = arr[a + 1]; arr[b + 2] = arr[a + 2]; arr[b + 3] = arr[a + 3];
  }
}
