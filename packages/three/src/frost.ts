// Givre (PLAN §13.4) : seuil de gel par sommet porté par le maillage de rendu, et maintien des gouttes gelées.
import { BufferAttribute, Matrix4, Vector3, type BufferGeometry, type Object3D } from 'three/webgpu';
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

interface Frozen { data: Float32Array; t0: number; seed: number; frame: number }

/** direction du ciel (haut du monde, +Y) dans le repère objet de `obj`, pour `frostSeed({ up })` ; matrice monde à jour */
export function objectUp(obj: Object3D): [number, number, number] {
  obj.updateWorldMatrix(true, false);
  const v = new Vector3(0, 1, 0).transformDirection(new Matrix4().copy(obj.matrixWorld).invert());
  return [v.x, v.y, v.z];
}

/** durée du gel d'une goutte (opacification, pointe), s */
export const FREEZE_SECONDS = 0.4;

/**
 * Maintien des gouttes gelées. Après le remplissage du `DropField` (live ou lecteur), `apply` :
 * - fige une goutte quand `frost` dépasse le seuil de gel sous elle : son instance est copiée et redessinée telle
 *   quelle, la piste ou la goutte du solveur continue mais n'est plus dessinée ;
 * - cache les gouttes apparues après le passage du front (dans une zone gelée, la vapeur se dépose en givre) ;
 * - dégèle (retire la copie) quand `frost` repasse sous le seuil.
 * Les gouttes en vol ne gèlent pas ; elles sont cachées à `frost` ≥ 0,999 (le live ne fait plus de pas). Encodage : `misc.y = −avancement` (0..1 gel en `FREEZE_SECONDS`, 1..2 givre sur
 * la goutte), voir dropMaterial.
 */
export class FrostHold {
  frost = 0;
  private time = 0;
  private frame = 0;
  private readonly frozen = new Map<number, Frozen>();
  private readonly lastSeen = new Map<number, number>();
  private readonly seedCache = new Map<number, number>();
  private wasActive = false;

  private readonly seedAt: (x: number, y: number, z: number) => number;
  constructor(seedAt: (x: number, y: number, z: number) => number) { this.seedAt = seedAt; }

  static fromProxy(px: Proxy, seeds: Float32Array): FrostHold {
    const grid = new ProxyVertexGrid(px);
    return new FrostHold((x, y, z) => { const v = grid.nearest(x, y, z); return v >= 0 ? seeds[v] : 0.5; });
  }

  get frozenCount(): number { return this.frozen.size; }

  reset(): void { this.frozen.clear(); this.lastSeen.clear(); this.seedCache.clear(); this.wasActive = false; }

  /** `n` instances écrites dans `field`, identifiants dans `ids` ; renvoie le nouveau nombre (sans `commit`). */
  apply(field: DropField, n: number, ids: ArrayLike<number>, dt: number): number {
    this.time += dt;
    const frost = this.frost;
    if (frost <= 0 && this.frozen.size === 0) { this.wasActive = false; return n; }
    const first = !this.wasActive;
    this.wasActive = true;
    const frame = ++this.frame;
    // dégel d'abord (avec hystérésis), pour que la goutte du solveur reparaisse dès cette image
    for (const [id, f] of this.frozen) if (frost < f.seed - 0.02) this.frozen.delete(id);
    const pr = field.posRadius, ns = field.normalStretch, dp = field.dirPend, m = field.misc, fid = field.ids;
    let w = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4, id = ids[i];
      if (m[o + 1] > 0.5) { // en vol ; à frost = 1 le live s'arrête : une goutte resterait suspendue en l'air
        if (frost < 0.999) { copy(field, i, w); fid[w++] = id; }
        continue;
      }
      const known = first || this.lastSeen.has(id);
      this.lastSeen.set(id, frame);
      if (this.frozen.has(id)) { this.frozen.get(id)!.frame = frame; continue; }
      let seed = this.seedCache.get(id);
      if (seed === undefined) { seed = this.seedAt(pr[o], pr[o + 1], pr[o + 2]); this.seedCache.set(id, seed); }
      if (frost > seed) {
        if (known) {
          const data = new Float32Array(16);
          data.set(pr.subarray(o, o + 4), 0); data.set(ns.subarray(o, o + 4), 4); data.set(dp.subarray(o, o + 4), 8); data.set(m.subarray(o, o + 4), 12);
          data[15] = 0; // plus d'asymétrie de glisse
          // première image du givre (scène chargée déjà gelée) : gouttes déjà prises, sans animation
          this.frozen.set(id, { data, t0: first ? this.time - FREEZE_SECONDS : this.time, seed, frame });
        } else this.lastSeen.delete(id); // née après le front : reste inconnue, donc cachée tant que la zone est gelée
        continue; // gelée (copie ajoutée plus bas) ou née après le front (cachée)
      }
      if (w !== i) copy(field, i, w);
      fid[w++] = id;
    }
    // copies gelées
    for (const [id, f] of this.frozen) {
      if (w >= field.maxInstances) continue;
      const o = w * 4, d = f.data;
      pr.set(d.subarray(0, 4), o); ns.set(d.subarray(4, 8), o); dp.set(d.subarray(8, 12), o); m.set(d.subarray(12, 16), o);
      const prog = Math.min(1, (this.time - f.t0) / FREEZE_SECONDS) + Math.min(1, Math.max(0, (frost - f.seed - 0.15) / 0.35));
      m[o + 1] = -Math.max(1e-3, prog);
      fid[w++] = id;
    }
    if ((frame & 63) === 0) {
      for (const [id, fr] of this.lastSeen) if (fr < frame - 2) this.lastSeen.delete(id);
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
