/**
 * Mode live en jeu web (étape 4.5) : le solveur `DropSim` tourne dans le jeu et remplit un `DropField`, pour les
 * supports dont la gravité relative change en continu (objet qu'on tourne, véhicule, personnage qui se penche), là
 * où un fichier rejoué ne suit pas.
 *
 * À chaque image :
 * - gravité monde (défaut −9,81 m/s² en y), moins l'accélération de l'hôte si `inertia` > 0, ramenée dans le repère
 *   de l'hôte par sa rotation monde ;
 * - support skinné : pose des sommets du proxy par les os de l'image (`applyBoneTransform`), passée au solveur
 *   (`setPose`, la marche reste faite dans la géométrie de repos) et utilisée pour dessiner les gouttes ;
 * - ticks fixes de 1/120 s, au plus `maxTicksPerFrame` et `maxStepMs` par image (le temps en retard est abandonné) ;
 * - carte d'humidité rastérisée au fil des dépôts, envoyée au GPU au plus toutes les `wetUploadInterval` s.
 *
 * ```ts
 * const live = new DropSweatLive(mesh, { preset: 'condensation', renderer });
 * renderer.setAnimationLoop(() => { live.update(timer.getDelta(), camera); renderer.render(scene, camera); });
 * ```
 */
import { Vector3, Quaternion, Matrix4, AttachedBindMode, type Mesh, type SkinnedMesh, type Camera, type BufferAttribute, type InterleavedBufferAttribute, type Object3D } from 'three/webgpu';
import { DropSim, buildProxy, computeCornerNormals, frostGeometryBase, frostSeedFromBase, computeExposureRange, hash32, baryPos, DEAD, RUNNING, DT, PRESETS, DEFAULT_PARAMS, type DropParams, type Proxy, type FrostBase, type SimListener } from '@drop-sweat/core';
import { WetMapRasterizer, encodeMask, metersPerUVOf, MergeBlend, MERGE_GHOST_STRETCH, type MergeBlendSim } from '@drop-sweat/bake';
import { DropField, type DropQuality } from './DropField.ts';
import { applyWetness, maskTextureFromImage, wetSourceFromFloat, type WetnessOptions } from './wetness.ts';
import { FrostHold, ProxyVertexGrid, objectUp, ensureUniqueFrostGeometry, releaseFrostGeometry, setFrostSeedAttribute, setFrostSeedAttributeFromIndex, type FrostSurface } from './frost.ts';
import { hostPxPerMm, nextLod, lodDefaults, type DropSweatLodOptions, type DropSweatPlayerOptions } from './DropSweatPlayer.ts';

type Attr = BufferAttribute | InterleavedBufferAttribute;

/** Valeurs d'un attribut en flottants (attributs entrelacés et entiers normalisés compris). */
function floats(a: Attr): Float32Array {
  const n = a.count, k = a.itemSize, out = new Float32Array(n * k);
  for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) out[i * k + j] = a.getComponent(i, j);
  return out;
}

/** Interface minimale d'un solveur utilisé par `DropSweatLive` (`DropSim` TypeScript ou `WasmDropSim` Rust/WASM). */
export interface LiveSim extends MergeBlendSim {
  readonly px: Proxy;
  readonly p: DropParams;
  readonly cap: number;
  readonly arcCap: number;
  readonly used: number;
  readonly alive: number;
  readonly arcUsed: number;
  readonly arcCount: number;
  readonly arcAlive: Uint8Array;
  readonly arcVol: Float64Array;
  readonly arcRank: Float64Array;
  readonly arcTri: Int32Array;
  readonly arcId: Uint32Array;
  readonly arcTick0: Int32Array;
  readonly arcP0: Float64Array;
  readonly arcV0: Float64Array;
  readonly vertexNormal: Float64Array;
  readonly gravity: readonly number[];
  listener: SimListener | null;
  setGravity(x: number, y: number, z: number): void;
  setPose(deformed: ArrayLike<number> | null): void;
  poseGravityBuffer?(): Float64Array;
  setPoseGravity?(poseG: Float64Array | null): void;
  setRain?(dir: [number, number, number], exposure: Float64Array): void;
  exposure?: Float64Array | null;
  buildRain?(): void;
  step(): void;
  steps?(n: number): void;
  position(i: number, out: number[] | Float64Array): void;
  arcPosition(a: number, tick: number, out: number[] | Float64Array): void;
  stateHash(withClock?: boolean): number;
  dispose?(): void;
}

/**
 * Pose courante du proxy : le solveur reste dans la géométrie de repos, les gouttes sont dessinées sur la surface
 * déformée (barycentre des sommets déformés, normales de sommet recalculées, direction de glisse portée par le
 * repère déformé du triangle). Même règle que le lecteur.
 *
 * Lot 7.2e : un seul parcours des triangles calcule les normales de sommet, les repères tangents déformés (`e1`, `e2`)
 * et la gravité de pose (`poseG`, identique au bit près à `DropSim.setPose`).
 */
export class PosedProxy {
  readonly pos: Float32Array;
  readonly vn: Float32Array;
  readonly e1: Float32Array;
  readonly e2: Float32Array;
  readonly poseG: Float64Array;
  readonly px: Proxy;
  constructor(px: Proxy) {
    this.px = px;
    this.pos = Float32Array.from(px.pos);
    this.vn = new Float32Array(px.nVerts * 3);
    this.e1 = new Float32Array(px.nTris * 3);
    this.e2 = new Float32Array(px.nTris * 3);
    this.poseG = new Float64Array(px.nTris * 3);
  }
  /** à appeler après chaque écriture de `pos` ; si `(gx, gy, gz)` est donné, remplit aussi `outPoseG` (défaut `poseG`) en une seule passe */
  update(gx?: number, gy?: number, gz?: number, outPoseG?: Float64Array): void {
    const px = this.px, P = this.pos, N = this.vn, tri = px.tri, nT = px.nTris;
    const E1 = this.e1, E2 = this.e2, PG = outPoseG ?? this.poseG, pxE1 = px.e1, pxE2 = px.e2, pxN = px.n;
    const hasG = gx !== undefined;
    const g0 = gx ?? 0, g1 = gy ?? 0, g2 = gz ?? 0;
    N.fill(0);
    for (let t = 0; t < nT; t++) {
      const o = t * 3;
      const a = tri[o] * 3, b = tri[o + 1] * 3, c = tri[o + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // pondérée par l'aire
      N[a] += nx; N[a + 1] += ny; N[a + 2] += nz; N[b] += nx; N[b + 1] += ny; N[b + 2] += nz; N[c] += nx; N[c + 1] += ny; N[c + 2] += nz;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= l; ny /= l; nz /= l;
      const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
      const e1x = ux / ul, e1y = uy / ul, e1z = uz / ul;
      const e2x = ny * e1z - nz * e1y, e2y = nz * e1x - nx * e1z, e2z = nx * e1y - ny * e1x;
      E1[o] = e1x; E1[o + 1] = e1y; E1[o + 2] = e1z;
      E2[o] = e2x; E2[o + 1] = e2y; E2[o + 2] = e2z;
      if (hasG) {
        const ga = g0 * e1x + g1 * e1y + g2 * e1z, gb = g0 * e2x + g1 * e2y + g2 * e2z, gc = g0 * nx + g1 * ny + g2 * nz;
        PG[o] = ga * pxE1[o] + gb * pxE2[o] + gc * pxN[o];
        PG[o + 1] = ga * pxE1[o + 1] + gb * pxE2[o + 1] + gc * pxN[o + 1];
        PG[o + 2] = ga * pxE1[o + 2] + gb * pxE2[o + 2] + gc * pxN[o + 2];
      }
    }
    for (let v = 0; v < px.nVerts; v++) {
      const vo = v * 3;
      const x = N[vo], y = N[vo + 1], z = N[vo + 2];
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      N[vo] = x / l; N[vo + 1] = y / l; N[vo + 2] = z / l;
    }
  }
  /** vecteur tangent du repère de repos du triangle `t` → repère déformé (repères précalculés dans `update`) */
  tangent(t: number, x: number, y: number, z: number, out: number[]): void {
    const px = this.px, o = t * 3;
    const ca = x * px.e1[o] + y * px.e1[o + 1] + z * px.e1[o + 2], cb = x * px.e2[o] + y * px.e2[o + 1] + z * px.e2[o + 2];
    const E1 = this.e1, E2 = this.e2;
    out[0] = ca * E1[o] + cb * E2[o];
    out[1] = ca * E1[o + 1] + cb * E2[o + 1];
    out[2] = ca * E1[o + 2] + cb * E2[o + 2];
  }
  /** déplacement (déformé − repos) du point (t, u, v) */
  offset(t: number, u: number, v: number, out: number[]): void {
    const px = this.px, P = this.pos, R = px.pos, w = 1 - u - v;
    const a = px.tri[t * 3] * 3, b = px.tri[t * 3 + 1] * 3, c = px.tri[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) out[k] = w * (P[a + k] - R[a + k]) + u * (P[b + k] - R[b + k]) + v * (P[c + k] - R[c + k]);
  }
  /** position déformée du point (t, u, v) (interface `FrostSurface`) */
  position(t: number, u: number, v: number, out: Float64Array): void {
    const P = this.pos, tri = this.px.tri, w = 1 - u - v;
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    out[0] = w * P[a] + u * P[b] + v * P[c];
    out[1] = w * P[a + 1] + u * P[b + 1] + v * P[c + 1];
    out[2] = w * P[a + 2] + u * P[b + 2] + v * P[c + 2];
  }
  /** normale déformée unitaire du point (t, u, v) (interface `FrostSurface`) */
  normal(t: number, u: number, v: number, out: Float64Array): void {
    const N = this.vn, tri = this.px.tri, w = 1 - u - v;
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const x = w * N[a] + u * N[b] + v * N[c], y = w * N[a + 1] + u * N[b + 1] + v * N[c + 1], z = w * N[a + 2] + u * N[b + 2] + v * N[c + 2];
    const l = Math.hypot(x, y, z) || 1;
    out[0] = x / l; out[1] = y / l; out[2] = z / l;
  }
}

const cornerNormalCache = new WeakMap<Proxy, Float64Array>();
function cornerNormalsOf(px: Proxy): Float64Array {
  let cn = cornerNormalCache.get(px);
  if (!cn) cornerNormalCache.set(px, cn = computeCornerNormals(px));
  return cn;
}

/** normale unitaire interpolée au point (t, u, v) : par coin au repos (pliure 60°, lot 7.1b), par sommet en pose */
function normalAt(px: Proxy, N: ArrayLike<number>, byCorner: boolean, t: number, u: number, v: number, out: number[]): void {
  const w = 1 - u - v;
  const a = byCorner ? t * 9 : px.tri[t * 3] * 3;
  const b = byCorner ? a + 3 : px.tri[t * 3 + 1] * 3;
  const c = byCorner ? a + 6 : px.tri[t * 3 + 2] * 3;
  const x = w * N[a] + u * N[b] + v * N[c], y = w * N[a + 1] + u * N[b + 1] + v * N[c + 1], z = w * N[a + 2] + u * N[b + 2] + v * N[c + 2];
  const l = Math.hypot(x, y, z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
}

const P_ = [0, 0, 0], A_ = [0, 0, 0], D_ = [0, 0, 0], Q_ = [0, 0, 0];

/**
 * Gouttes absorbées en transition (`MergeBlend` de @drop-sweat/bake, mêmes lois que les clés du bake) : de leur point
 * de fusion vers la survivante, rayon décroissant jusqu'à zéro, normale interpolée entre les deux points.
 */
export interface LiveAnchorBuffers {
  tri: Int32Array;
  uv: Float32Array;
}

function fillGhosts(sim: LiveSim, blend: MergeBlend, field: DropField, n: number, intensity: number, posed: PosedProxy | null, N: ArrayLike<number>, byCorner: boolean, anchors?: LiveAnchorBuffers): number {
  const px = sim.px, max = field.maxInstances;
  for (const g of blend.ghosts) {
    const f = Math.max(0, blend.progress(g));
    const r = g.r * (1 - f);
    if (g.rank >= intensity || r <= 0 || n >= max) continue;
    baryPos(px, g.tri, g.u, g.v, P_); baryPos(px, g.tt, g.tu, g.tv, Q_);
    if (posed) {
      posed.offset(g.tri, g.u, g.v, D_); P_[0] += D_[0]; P_[1] += D_[1]; P_[2] += D_[2];
      posed.offset(g.tt, g.tu, g.tv, D_); Q_[0] += D_[0]; Q_[1] += D_[1]; Q_[2] += D_[2];
    }
    normalAt(px, N, byCorner, g.tri, g.u, g.v, A_); normalAt(px, N, byCorner, g.tt, g.tu, g.tv, D_);
    let nx = A_[0] + (D_[0] - A_[0]) * f, ny = A_[1] + (D_[1] - A_[1]) * f, nz = A_[2] + (D_[2] - A_[2]) * f;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    let dx = Q_[0] - P_[0], dy = Q_[1] - P_[1], dz = Q_[2] - P_[2];
    const dn = dx * nx + dy * ny + dz * nz; dx -= dn * nx; dy -= dn * ny; dz -= dn * nz;
    if (dx * dx + dy * dy + dz * dz < 1e-18) { dx = 0; dy = -1; dz = 0; }
    const fade = Math.min(1, (intensity - g.rank) / 0.05);
    const str = g.str + (MERGE_GHOST_STRETCH - g.str) * f;
    if (anchors) { anchors.tri[n] = -1; anchors.uv[n * 2] = 0; anchors.uv[n * 2 + 1] = 0; }
    field.ids[n] = g.id;
    field.set(n++, P_[0] + (Q_[0] - P_[0]) * f, P_[1] + (Q_[1] - P_[1]) * f, P_[2] + (Q_[2] - P_[2]) * f, r, nx, ny, nz, str, dx, dy, dz, g.pend, fade, 0, (hash32(g.id) & 0xffff) / 65535, g.run ? Math.min(0.45, 0.24 * (str - 1)) : 0);
  }
  return n;
}

/**
 * Remplit le `DropField` à partir de l'état du solveur (sur la pose courante si `posed`) : gouttes de rang inférieur
 * à `intensity`, puis gouttes absorbées en transition (`blend`, branché sur `onMerge` du solveur), puis arcs en vol.
 * Renvoie le nombre d'instances.
 */
export function fillFromSim(sim: LiveSim, field: DropField, intensity: number, posed: PosedProxy | null = null, blend: MergeBlend | null = null, anchors?: LiveAnchorBuffers): number {
  const px = sim.px, byCorner = !posed, N = posed ? posed.vn : cornerNormalsOf(px);
  const posP: ArrayLike<number> = posed ? posed.pos : px.pos;
  const pxTri = px.tri, pxE1 = px.e1, pxE2 = px.e2;
  const pE1 = posed ? posed.e1 : null, pE2 = posed ? posed.e2 : null;
  blend?.update();
  const hasRamps = blend ? blend.hasRamps : false;
  // vues lues une seule fois par image (évite les accesseurs WASM dans la boucle)
  const used = sim.used, state = sim.state, rankA = sim.rank, triA = sim.tri, uA = sim.u, vA = sim.v;
  const velA = sim.vel, idA = sim.id, pendA = sim.pend, radA = sim.rad;
  const gx = sim.gravity[0], gy = sim.gravity[1], gz = sim.gravity[2];
  const pr = field.posRadius, ns = field.normalStretch, dp = field.dirPend, ms = field.misc, fids = field.ids;
  const aTri = anchors ? anchors.tri : null, aUV = anchors ? anchors.uv : null;
  let n = 0;
  const max = field.maxInstances;
  for (let i = 0; i < used && n < max; i++) {
    const st = state[i];
    if (st === DEAD) continue;
    const rank = rankA[i];
    if (rank >= intensity) continue;
    const fade = Math.min(1, (intensity - rank) / 0.05);
    const t = triA[i], t3 = t * 3, u = uA[i], v = vA[i], w = 1 - u - v;
    const a3 = pxTri[t3] * 3, b3 = pxTri[t3 + 1] * 3, c3 = pxTri[t3 + 2] * 3;
    const px0 = w * posP[a3] + u * posP[b3] + v * posP[c3];
    const py0 = w * posP[a3 + 1] + u * posP[b3 + 1] + v * posP[c3 + 1];
    const pz0 = w * posP[a3 + 2] + u * posP[b3 + 2] + v * posP[c3 + 2];
    const na = byCorner ? t * 9 : a3, nb = byCorner ? na + 3 : b3, nc = byCorner ? na + 6 : c3;
    let nx = w * N[na] + u * N[nb] + v * N[nc], ny = w * N[na + 1] + u * N[nb + 1] + v * N[nc + 1], nz = w * N[na + 2] + u * N[nb + 2] + v * N[nc + 2];
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const i3 = i * 3;
    let vx = velA[i3], vy = velA[i3 + 1], vz = velA[i3 + 2];
    if (pE1) {
      const ca = vx * pxE1[t3] + vy * pxE1[t3 + 1] + vz * pxE1[t3 + 2];
      const cb = vx * pxE2[t3] + vy * pxE2[t3 + 1] + vz * pxE2[t3 + 2];
      vx = ca * pE1[t3] + cb * pE2![t3];
      vy = ca * pE1[t3 + 1] + cb * pE2![t3 + 1];
      vz = ca * pE1[t3 + 2] + cb * pE2![t3 + 2];
    }
    const sp2 = vx * vx + vy * vy + vz * vz;
    const sp = Math.sqrt(sp2);
    let dx = vx, dy = vy, dz = vz;
    if (sp < 1e-6) {
      // goutte immobile : pointe vers la gravité projetée sur la surface (repère d'affichage), sinon −y
      const gn = gx * nx + gy * ny + gz * nz;
      dx = gx - gn * nx; dy = gy - gn * ny; dz = gz - gn * nz;
      if (dx * dx + dy * dy + dz * dz < 1e-12) { dx = 0; dy = -1; dz = 0; }
    }
    const running = st === RUNNING;
    const a = hasRamps ? blend!.displayRadius(i) : radA[i];
    const dropId = idA[i];
    const seed = (hash32(dropId) & 0xffff) / 65535;
    if (aTri) { aTri[n] = t; aUV![n * 2] = u; aUV![n * 2 + 1] = v; }
    fids[n] = dropId;
    const o = n * 4;
    pr[o] = px0; pr[o + 1] = py0; pr[o + 2] = pz0; pr[o + 3] = a;
    ns[o] = nx; ns[o + 1] = ny; ns[o + 2] = nz; ns[o + 3] = running ? 1 + Math.min(2.2, sp / 0.08) : 1;
    dp[o] = dx; dp[o + 1] = dy; dp[o + 2] = dz; dp[o + 3] = pendA[i];
    ms[o] = fade; ms[o + 1] = 0; ms[o + 2] = seed; ms[o + 3] = running ? Math.min(0.45, sp * 3) : 0;
    n++;
  }
  if (blend && blend.ghosts.length) n = fillGhosts(sim, blend, field, n, intensity, posed, N, byCorner, anchors);
  const arcUsed = sim.arcUsed;
  if (arcUsed > 0) {
    const arcAlive = sim.arcAlive, arcRank = sim.arcRank, arcVol = sim.arcVol, arcTri = sim.arcTri, arcId = sim.arcId, tick = sim.tick;
    for (let k = 0; k < arcUsed && n < max; k++) {
      if (!arcAlive[k]) continue;
      if (arcRank[k] >= intensity) continue;
      sim.arcPosition(k, tick + 1, P_);
      sim.arcPosition(k, tick, A_);
      const vx = (P_[0] - A_[0]) * 120, vy = (P_[1] - A_[1]) * 120, vz = (P_[2] - A_[2]) * 120;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      const r = Math.cbrt((3 * arcVol[k]) / (4 * Math.PI));
      // arc : suit le déplacement de son triangle de départ (comme l'ancre d'un arc du fichier)
      if (posed) { posed.offset(arcTri[k], 1 / 3, 1 / 3, D_); A_[0] += D_[0]; A_[1] += D_[1]; A_[2] += D_[2]; }
      if (aTri) { aTri[n] = -1; aUV![n * 2] = 0; aUV![n * 2 + 1] = 0; }
      const aid = arcId[k];
      fids[n] = aid;
      const o = n * 4;
      pr[o] = A_[0]; pr[o + 1] = A_[1]; pr[o + 2] = A_[2]; pr[o + 3] = r;
      ns[o] = vx / sp; ns[o + 1] = vy / sp; ns[o + 2] = vz / sp; ns[o + 3] = 1 + Math.min(1.5, sp * 0.4);
      dp[o] = 1; dp[o + 1] = 0; dp[o + 2] = 0; dp[o + 3] = 0;
      ms[o] = 1; ms[o + 1] = 1; ms[o + 2] = (hash32(aid) & 0xffff) / 65535; ms[o + 3] = 0;
      n++;
    }
  }
  field.commit(n);
  return n;
}

export interface DropSweatLiveOptions<S extends LiveSim = DropSim> {
  /** preset de départ (défaut : sweat) */
  preset?: string;
  /** paramètres du solveur par-dessus le preset (repère, mètres, secondes ; la gravité est gérée à part) */
  params?: Partial<DropParams>;
  /** fabrique de solveur en option (lot 7.2e : ex. `(px, p) => new WasmDropSim(px, p)` après `initSimWasm()`) ; défaut : `DropSim` */
  createSim?: (px: Proxy, params: Partial<DropParams>) => S;
  /** gravité monde (m/s²) ; défaut (0, −9,81, 0) */
  worldGravity?: Vector3;
  /**
   * 0..1 : part de l'accélération de l'hôte retranchée à la gravité (un objet qu'on secoue ou qui freine). L'accélération
   * est dérivée de la position monde, lissée sur `inertiaSmoothing` s et bornée à 3 g ; un saut de plus d'un mètre en
   * une image (téléportation) la remet à zéro. Défaut 0.
   */
  inertia?: number;
  inertiaSmoothing?: number;
  /**
   * Pluie (presets `lightRain`, `storm`) : direction de chute dans le repère monde ; défaut : `rainDir` des paramètres,
   * lu comme direction monde. Quand l'hôte a tourné de plus de `rainUpdateAngle` degrés (défaut 8) par rapport à la
   * direction en service, l'exposition (4 rayons par triangle, environ 100 ms sur 17 700 triangles) est recalculée par
   * tranches de `rainBudgetMs` (défaut 2 ms) par image, puis la nouvelle direction remplace l'ancienne d'un coup.
   */
  worldRainDirection?: Vector3;
  rainUpdateAngle?: number;
  rainBudgetMs?: number;
  /** ticks de 1/120 s au plus par image (défaut 4 : temps réel jusqu'à 30 images/s) */
  maxTicksPerFrame?: number;
  /**
   * Temps au plus pour les ticks d'une image (ms, défaut 4) : au-delà, aucun nouveau tick ne démarre et les restants sont
   * abandonnés (la simulation ralentit). Le tick en cours va au bout. La pose d'un support skinné et la pluie
   * (`rainBudgetMs`) s'ajoutent : voir `stats.poseMs` et `stats.rainMs`.
   */
  maxStepMs?: number;
  /** masque d'émission par sommet de l'hôte (0..1), pour les gouttes et la buée ; défaut : partout */
  mask?: Float32Array;
  /** humidité du support : résolution de la carte live (défaut 512), options du matériau ; `false` = sans humidité */
  wetness?: WetnessOptions | false;
  wetRes?: number;
  /** intervalle d'envoi de la carte au GPU (s, défaut 0,05) */
  wetUploadInterval?: number;
  /** force de l'humidité relative à l'intensité : uniforme = min(1, intensity × wetGain) */
  wetGain?: number;
  /** canal d'UV de la carte ; défaut : 0 si l'hôte a `uv`, sinon 1 */
  uvChannel?: 0 | 1;
  /** mètres par unité d'UV ; défaut : mesuré sur le canal */
  metersPerUV?: number;
  quality?: DropQuality;
  maxInstances?: number;
  renderer?: DropSweatPlayerOptions['renderer'];
  /** niveaux de détail : 1 = sans micro-condensation, 2 = solveur gelé et gouttes masquées (défaut : comme le lecteur) */
  lod?: DropSweatLodOptions;
  /** reprend un champ de gouttes et un matériau mouillé existants */
  field?: DropField;
  wet?: ReturnType<typeof applyWetness>;
  onWarning?: (msg: string) => void;
  /** direction du ciel en repère objet pour le front de givre (défaut : haut du monde, +Y, lu à la construction) */
  frostUp?: [number, number, number];
}

/** micro-condensation par défaut selon le preset (mêmes valeurs que le Studio) */
const MICRO_DENSITY: Record<string, number> = { sweat: 0.12, condensation: 0.6, dew: 0.35 };

const _q = new Quaternion(), _g = new Vector3(), _p = new Vector3(), _v = new Vector3(), _m = new Matrix4();

export class DropSweatLive<S extends LiveSim = DropSim> {
  readonly host: Mesh;
  readonly proxy: Proxy;
  /** solveur courant (remplacé par `reset()`) */
  get sim(): S { return this._sim; }
  private _sim: S;
  readonly field: DropField;
  readonly wet: ReturnType<typeof applyWetness> | null;
  readonly raster: WetMapRasterizer | null;
  /** pose courante (support skinné), null pour un support rigide */
  readonly posed: PosedProxy | null;
  readonly worldGravity: Vector3;
  /** 0..1 : part des gouttes visibles (rang) et force de l'humidité */
  intensity = 1;
  timeScale = 1;
  /** 0..1 : séchage forcé, gouttes et humidité (abri) */
  dryness = 0;
  inertia: number;
  paused = false;
  /** maintien des gouttes gelées (givre) */
  readonly frostHold: FrostHold;
  /** givre 0..1 (PLAN §13.4) : gèle les gouttes au passage du front et fait pousser le givre ; à 1, le solveur s'arrête */
  get frost(): number { return this.frostHold.frost; }
  set frost(v: number) {
    this.frostHold.frost = Math.min(1, Math.max(0, v));
    if (this.wet) this.wet.uniforms.frost.value = this.frostHold.frost;
  }
  /**
   * Dernière image : ticks simulés et abandonnés, durées (ms) de la pose, de la pluie, des ticks et du remplissage,
   * instances, gouttes vivantes, arcs, niveau de détail ; `rainRebuilds` compte les recalculs d'exposition aboutis.
   */
  readonly stats = { ticks: 0, dropped: 0, stepMs: 0, poseMs: 0, rainMs: 0, fillMs: 0, instances: 0, alive: 0, arcs: 0, lod: 0, pxPerMm: 0, rainRebuilds: 0 };
  /** direction de la pluie (repère monde), pour les modes pluie */
  readonly worldRainDirection: Vector3;

  private acc = 0;
  private sinceUpload = 0;
  /** transition d'absorption des fusions (rendu seul ; remplacée avec le solveur par `reset()`) */
  get mergeBlend(): MergeBlend { return this.blend; }
  private blend!: MergeBlend;
  private lod = 0;
  private readonly opts: DropSweatLiveOptions<S>;
  private readonly lodOpts: ReturnType<typeof lodDefaults>;
  private frostBase: FrostBase | null = null;
  private frostSeeds: Float32Array | null = null;
  private frostGrid: ProxyVertexGrid | null = null;
  private frostHostMap: Uint32Array | null = null;
  private frostReady = false;
  private frostPrepPromise: Promise<void> | null = null;
  private readonly anchors: LiveAnchorBuffers;
  private readonly seedAtAnchorFn: (tri: number, u: number, v: number) => number;
  private readonly ownsField: boolean;
  private readonly ownsWet: boolean;
  private disposed = false;
  private readonly wetTexture: { needsUpdate: boolean; dispose(): void } | null = null;
  private readonly maskTexture: { dispose(): void } | null = null;
  private readonly ownsSeedAttr: boolean;
  private readonly restPos: Float32Array;
  private readonly rootBones: Object3D[] = [];
  // skinning du proxy : influences par sommet proxy (4) et matrices d'os de l'image (12 par os, repère de l'hôte)
  private skinIdx: Uint16Array | null = null;
  private skinW: Float32Array | null = null;
  private boneM: Float64Array | null = null;
  /** recalcul de l'exposition à la pluie en cours (par tranches) */
  private rainJob: { dir: [number, number, number]; ex: Float64Array; next: number } | null = null;
  // inertie : position, vitesse et accélération monde lissées
  private lastPos: Vector3 | null = null;
  private readonly vel = new Vector3();
  private readonly accel = new Vector3();

  constructor(host: Mesh, opts: DropSweatLiveOptions<S> = {}) {
    this.host = host;
    this.opts = opts;
    const warn = opts.onWarning ?? console.warn;
    const g = host.geometry;
    const pos = floats(g.getAttribute('position') as Attr);
    this.restPos = pos;
    const indices = g.index ? (g.index.array as ArrayLike<number>) : undefined;
    const ch: 0 | 1 = opts.uvChannel ?? (g.getAttribute('uv') ? 0 : 1);
    const uvAttr = g.getAttribute(ch ? 'uv1' : 'uv') as Attr | undefined;
    const uvs = uvAttr ? floats(uvAttr) : undefined;
    this.proxy = buildProxy({ positions: pos, indices, uvs, mask: opts.mask });
    const params: DropParams = { ...DEFAULT_PARAMS, ...PRESETS[opts.preset ?? 'sweat'], ...opts.params };
    // pluie : direction monde, ramenée dans le repère de l'hôte tel qu'il est posé à la création
    const rd = params.rainDir;
    this.worldRainDirection = opts.worldRainDirection?.clone().normalize() ?? new Vector3(rd[0], rd[1], rd[2]).normalize();
    _v.copy(this.worldRainDirection).applyQuaternion(host.getWorldQuaternion(_q).invert());
    params.rainDir = [_v.x, _v.y, _v.z];
    this._sim = this.makeSim(params);
    this.worldGravity = opts.worldGravity?.clone() ?? new Vector3(0, -9.81, 0);
    this.inertia = opts.inertia ?? 0;
    this.lodOpts = lodDefaults(opts.lod);

    const sk = host as SkinnedMesh;
    if (sk.isSkinnedMesh) {
      this.posed = new PosedProxy(this.proxy);
      this.rootBones = sk.skeleton.bones.filter((b) => !(b.parent as { isBone?: boolean } | null)?.isBone);
      const si = floats(g.getAttribute('skinIndex') as Attr), sw = floats(g.getAttribute('skinWeight') as Attr);
      const nv = this.proxy.nVerts, p2s = this.proxy.proxyToSource;
      this.skinIdx = new Uint16Array(nv * 4); this.skinW = new Float32Array(nv * 4);
      for (let v = 0; v < nv; v++) for (let j = 0; j < 4; j++) { this.skinIdx[v * 4 + j] = si[p2s[v] * 4 + j]; this.skinW[v * 4 + j] = sw[p2s[v] * 4 + j]; }
      this.boneM = new Float64Array(sk.skeleton.bones.length * 12);
    } else this.posed = null;

    // gouttes
    this.ownsField = !opts.field;
    this.field = opts.field ?? new DropField({ maxInstances: opts.maxInstances ?? Math.min(this.sim.cap + this.sim.arcCap, 16384), quality: opts.quality ?? 'game', contactAngle: this.sim.p.contactAngle, renderer: opts.renderer });
    if (this.ownsField) host.add(this.field);
    this.anchors = { tri: new Int32Array(this.field.maxInstances), uv: new Float32Array(this.field.maxInstances * 2) };

    // givre (PLAN §13.4, §14.3) : attribut d'attente avant applyWetness ; géométrie isolée si partagée (6.1c)
    const multi = !opts.wet && opts.wetness !== false && Array.isArray(host.material);
    if (multi) warn('DropSweatLive : hôte à plusieurs matériaux, humidité du support désactivée (séparer le maillage par matériau)');
    this.ownsSeedAttr = !opts.wet && opts.wetness !== false && !multi;
    if (this.ownsSeedAttr) {
      const uniqueGeo = ensureUniqueFrostGeometry(host, this);
      if (!uniqueGeo.getAttribute('dsFrost')) setFrostSeedAttribute(uniqueGeo, null, null);
    }
    this.frostHold = new FrostHold((x, y, z) => {
      if (!this.frostGrid || !this.frostSeeds) return 0.5;
      const v = this.frostGrid.nearest(x, y, z);
      return v >= 0 ? this.frostSeeds[v] : 0.5;
    });
    this.seedAtAnchorFn = (tri: number, u: number, v: number) => {
      const seeds = this.frostSeeds;
      if (!seeds || tri < 0 || tri >= this.proxy.nTris) return 0.5;
      const t3 = tri * 3, w = 1 - u - v;
      return w * seeds[this.proxy.tri[t3]] + u * seeds[this.proxy.tri[t3 + 1]] + v * seeds[this.proxy.tri[t3 + 2]];
    };

    // humidité : carte rastérisée au fil des dépôts du solveur
    if (opts.wet) { this.wet = opts.wet; this.raster = null; this.ownsWet = false; }
    else if (opts.wetness !== false && uvs && !multi) {
      const res = opts.wetRes ?? 512;
      const raster = new WetMapRasterizer(this.proxy, res, res, 0.002);
      this.raster = raster;
      const { source, texture } = wetSourceFromFloat(raster.data, res, res);
      this.wetTexture = texture;
      const mpu = opts.metersPerUV ?? metersPerUVOf(pos, indices, uvs);
      const microDensity = MICRO_DENSITY[opts.preset ?? 'sweat'] ?? 0;
      this.wet = applyWetness(host, source, { dryTime: this.sim.p.dryTime, metersPerUV: mpu, microDensity, ...opts.wetness, uvChannel: ch });
      this.ownsWet = true;
      // la buée ne pousse que là où le support transpire, comme avec le bloc MASK d'un fichier
      const mask = encodeMask(this.proxy, raster)?.image;
      if (mask) {
        const mt = maskTextureFromImage(mask.data, mask.width, mask.height);
        this.wet.setMask(mt);
        this.maskTexture = mt;
      }
    } else {
      if (opts.wetness !== false && !multi) warn(`DropSweatLive : pas d'UV dans le canal ${ch} (${ch ? 'uv1' : 'uv'}) : humidité du support désactivée`);
      this.wet = null; this.raster = null; this.ownsWet = false;
    }
    this.listen();
  }

  /**
   * Prépare le givre (base géométrique + seuils par sommet + attribut `dsFrost`) avant son activation (6.1c).
   */
  prepareFrostSync(): void {
    if (this.frostReady || this.disposed) return;
    if (!this.frostBase) this.frostBase = frostGeometryBase(this.proxy);
    if (!this.frostGrid) this.frostGrid = new ProxyVertexGrid(this.proxy);
    const up = this.opts.frostUp ?? objectUp(this.host);
    this.frostSeeds = frostSeedFromBase(this.frostBase, up, this.frostSeeds ?? undefined);
    if (this.ownsSeedAttr) {
      const g = ensureUniqueFrostGeometry(this.host, this);
      if (!this.frostHostMap || this.frostHostMap.length !== g.getAttribute('position').count) {
        const pos = g.getAttribute('position');
        const map = new Uint32Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
          const v = this.frostGrid.nearest(pos.getX(i), pos.getY(i), pos.getZ(i));
          map[i] = v >= 0 ? v : 0;
        }
        this.frostHostMap = map;
      }
      setFrostSeedAttributeFromIndex(g, this.frostHostMap, this.frostSeeds);
    }
    this.frostReady = true;
  }

  /** Variante asynchrone de `prepareFrostSync` (6.1c), découpée sur une micro-tâche / tâche pour le chargement. */
  prepareFrost(): Promise<void> {
    if (this.frostReady) return Promise.resolve();
    if (this.frostPrepPromise) return this.frostPrepPromise;
    this.frostPrepPromise = new Promise<void>((resolve) => {
      const run = () => { this.prepareFrostSync(); this.frostPrepPromise = null; resolve(); };
      if (typeof setTimeout === 'function') setTimeout(run, 0);
      else run();
    });
    return this.frostPrepPromise;
  }

  /** Met à jour les seuils de givre pour une nouvelle orientation sans recalculer la géométrie de base (6.1c). */
  refreshFrostOrientation(up?: [number, number, number]): void {
    if (this.disposed) return;
    if (!this.frostReady) { this.prepareFrostSync(); return; }
    const u = up ?? this.opts.frostUp ?? objectUp(this.host);
    this.frostSeeds = frostSeedFromBase(this.frostBase!, u, this.frostSeeds ?? undefined);
    if (this.ownsSeedAttr && this.frostHostMap) {
      setFrostSeedAttributeFromIndex(this.host.geometry, this.frostHostMap, this.frostSeeds);
    }
  }

  /** fabrique un solveur (TS par défaut, ou `opts.createSim` pour WASM) */
  private makeSim(params: Partial<DropParams>): S {
    return this.opts.createSim ? this.opts.createSim(this.proxy, params) : (new DropSim(this.proxy, params) as unknown as S);
  }

  /** écouteur du solveur courant : transition des fusions et dépôts d'humidité */
  private listen(): void {
    const sim = this._sim, r = this.raster, blend = (this.blend = new MergeBlend(sim, sim.p.mergeBlend));
    sim.listener = blend.listener(r ? { onDeposit: (x, y, z, rr, tick) => r.deposit(x, y, z, rr, tick * DT) } : {});
  }

  /** Direction de la lumière principale (repère monde) pour la fausse caustique des gouttes. */
  setLightDirection(worldDir: Vector3): void {
    this.host.getWorldQuaternion(_q).invert();
    this.field.material.dropUniforms.lightDir.value.copy(worldDir).normalize().applyQuaternion(_q);
  }

  /** Présence de lumière directe non masquée (0..1, défaut 1 ; lot 6.4a). */
  get directLight(): number { return this.field.material.dropUniforms.directLight.value; }
  set directLight(v: number) { this.field.material.dropUniforms.directLight.value = Math.min(1, Math.max(0, v)); }

  /** Temps simulé (s). */
  get time(): number { return this.sim.tick * DT; }

  /** Avance la simulation de `deltaSeconds` (ticks fixes, bornés) et met à jour gouttes et humidité. */
  update(deltaSeconds: number, camera?: Camera): void {
    if (this.disposed) return;
    const st = this.stats;
    const o = this.lodOpts;
    if (camera) {
      st.pxPerMm = hostPxPerMm(this.host, camera, this.opts.renderer);
      this.field.pxPerM = st.pxPerMm * 1e3 * this.host.matrixWorld.getMaxScaleOnAxis();
    }
    if (o.force !== undefined) this.lod = o.force;
    else if (camera) this.lod = nextLod(this.lod, st.pxPerMm, o);
    st.lod = this.lod;
    const dt = Number.isFinite(deltaSeconds) ? Math.max(0, deltaSeconds) : 0;
    this.trackInertia(dt);
    st.ticks = 0; st.dropped = 0; st.stepMs = 0; st.poseMs = 0; st.rainMs = 0; st.fillMs = 0;

    const intensity = Math.min(1, Math.max(0, this.intensity)), dry = Math.min(1, Math.max(0, this.dryness));
    if (this.wet) {
      const u = this.wet.uniforms;
      u.intensity.value = Math.min(1, intensity * (this.opts.wetGain ?? 1.5));
      u.dryness.value = dry;
      u.microMask.value = this.lod === 0 ? 1 : 0;
      u.wetOverride.value = -1;
    }
    if (this.lod === 2 || this.paused) {
      // loin ou en pause : solveur gelé (le temps en retard n'est pas rattrapé)
      this.acc = 0;
      if (this.lod === 2) { this.field.commit(0); st.instances = 0; }
      if (this.wet) this.wet.uniforms.time.value = this.time;
      return;
    }

    // gravité et pose de l'image, dans le repère de l'hôte
    const t0 = performance.now();
    this.host.getWorldQuaternion(_q).invert();
    _g.copy(this.worldGravity).addScaledVector(this.accel, -this.inertia);
    // forme des gouttes (PLAN §13.1) : gravité apparente du monde en unités de g, inertie comprise
    this.field.material.dropUniforms.gravity.value.copy(_g).divideScalar(9.81);
    _g.applyQuaternion(_q);
    this.sim.setGravity(_g.x, _g.y, _g.z);
    if (this.posed) {
      const outG = this.sim.poseGravityBuffer ? this.sim.poseGravityBuffer() : this.posed.poseG;
      this.poseProxy(_g.x, _g.y, _g.z, outG);
      if (this.sim.setPoseGravity) this.sim.setPoseGravity(outG);
      else this.sim.setPose(this.posed.pos);
    }
    let t1 = performance.now();
    st.poseMs = t1 - t0;
    if (this.sim.p.mode !== 'sweat') { this.followRain(t1); const t = performance.now(); st.rainMs = t - t1; t1 = t; }

    // ticks fixes
    this.acc += dt * this.timeScale;
    const maxTicks = this.opts.maxTicksPerFrame ?? 4, budget = this.opts.maxStepMs ?? 4;
    let want = Math.floor(this.acc / DT + 1e-9);
    if (this.frostHold.frost >= 0.999) { want = 0; this.acc = 0; } // tout est gelé : plus rien ne bouge
    while (want > 0 && st.ticks < maxTicks && performance.now() - t1 < budget) {
      this.sim.step();
      st.ticks++; want--;
      this.acc -= DT;
    }
    if (want > 0) { st.dropped = want; this.acc -= want * DT; }
    const t2 = performance.now();
    st.stepMs = t2 - t1;

    // gouttes
    st.instances = fillFromSim(this.sim, this.field, intensity * (1 - dry), this.posed, this.blend, this.anchors);
    if (this.frostHold.frost > 0 || this.frostHold.activeCount > 0) {
      if (!this.frostReady) this.prepareFrostSync();
      st.instances = this.frostHold.apply(this.field, st.instances, this.field.ids, dt, {
        anchorTri: this.anchors.tri,
        anchorUV: this.anchors.uv,
        surface: this.posed as FrostSurface | null,
        seedAtAnchor: this.seedAtAnchorFn,
      });
      this.field.commit(st.instances);
    }
    st.alive = this.sim.alive; st.arcs = this.sim.arcCount;

    // humidité
    if (this.wet) this.wet.uniforms.time.value = this.time;
    this.sinceUpload += dt;
    if (this.raster && this.wetTexture && this.raster.dirty && this.sinceUpload >= (this.opts.wetUploadInterval ?? 0.05)) {
      this.raster.applyDilation();
      this.wetTexture.needsUpdate = true;
      this.raster.dirty = false;
      this.sinceUpload = 0;
    }
    st.fillMs = performance.now() - t2;
  }

  /**
   * Pluie : direction de chute dans le repère de l'hôte (`_q` = inverse de sa rotation monde). Au-delà du seuil, un
   * recalcul de l'exposition démarre ; il avance de `rainBudgetMs` par image et n'est pas relancé tant qu'il n'a pas
   * abouti (sinon un hôte qui tourne sans cesse ne verrait jamais la nouvelle direction).
   */
  private followRain(t0: number): void {
    const px = this.proxy, sim = this.sim;
    if (!this.rainJob) {
      // vecteur modifiable par l'hôte : unitaire ou non, seule sa direction compte ; nul, la pluie garde la sienne
      _v.copy(this.worldRainDirection).normalize().applyQuaternion(_q);
      if (_v.lengthSq() === 0) return;
      const rd = sim.p.rainDir, rl = Math.hypot(rd[0], rd[1], rd[2]) || 1;
      if ((_v.x * rd[0] + _v.y * rd[1] + _v.z * rd[2]) / rl >= Math.cos(((this.opts.rainUpdateAngle ?? 8) * Math.PI) / 180)) return;
      this.rainJob = { dir: [_v.x, _v.y, _v.z], ex: new Float64Array(px.nTris), next: 0 };
    }
    const job = this.rainJob, budget = this.opts.rainBudgetMs ?? 2, CHUNK = 256;
    const [dx, dy, dz] = job.dir;
    do { // au moins une tranche par image
      const end = Math.min(px.nTris, job.next + CHUNK);
      computeExposureRange(px, dx, dy, dz, job.ex, job.next, end);
      job.next = end;
    } while (job.next < px.nTris && performance.now() - t0 < budget);
    if (job.next < px.nTris) return;
    if (sim.setRain) sim.setRain(job.dir, job.ex);
    else { sim.p.rainDir = job.dir; sim.exposure = job.ex; sim.buildRain?.(); }
    this.rainJob = null;
    this.stats.rainRebuilds++;
  }

  /**
   * Sommets du proxy posés par les os de l'image (repère local de l'hôte). Même résultat que
   * `SkinnedMesh.applyBoneTransform` (bindMatrixInverse · Σ wᵢ · os.matrixWorld · boneInverse · bindMatrix · v), avec la
   * matrice de chaque os composée une fois par image au lieu d'une fois par sommet et par influence.
   */
  private poseProxy(gx: number, gy: number, gz: number, outPoseG?: Float64Array): void {
    const sk = this.host as SkinnedMesh, posed = this.posed!, px = this.proxy, R = this.restPos, P = posed.pos;
    // matrices de l'image (après l'AnimationMixer) : os, puis inverse de liaison de l'hôte en mode attaché
    // (ce que fait SkinnedMesh.updateMatrixWorld au rendu)
    for (const b of this.rootBones) b.updateWorldMatrix(true, true);
    sk.updateWorldMatrix(true, false);
    if (sk.bindMode === AttachedBindMode) sk.bindMatrixInverse.copy(sk.matrixWorld).invert();
    const bones = sk.skeleton.bones, inv = sk.skeleton.boneInverses, M = this.boneM!;
    for (let b = 0; b < bones.length; b++) {
      _m.multiplyMatrices(sk.bindMatrixInverse, bones[b].matrixWorld).multiply(inv[b]).multiply(sk.bindMatrix);
      const e = _m.elements, o = b * 12; // colonnes : e[0..2], e[4..6], e[8..10], translation e[12..14]
      M[o] = e[0]; M[o + 1] = e[1]; M[o + 2] = e[2]; M[o + 3] = e[4]; M[o + 4] = e[5]; M[o + 5] = e[6];
      M[o + 6] = e[8]; M[o + 7] = e[9]; M[o + 8] = e[10]; M[o + 9] = e[12]; M[o + 10] = e[13]; M[o + 11] = e[14];
    }
    const I = this.skinIdx!, W = this.skinW!, p2s = px.proxyToSource;
    const nVerts = px.nVerts;
    for (let v = 0; v < nVerts; v++) {
      const s = p2s[v] * 3, x = R[s], y = R[s + 1], z = R[s + 2];
      const v4 = v * 4;
      let ox = 0, oy = 0, oz = 0;
      const w0 = W[v4];
      if (w0 !== 0) { const o = I[v4] * 12; ox += w0 * (M[o] * x + M[o + 3] * y + M[o + 6] * z + M[o + 9]); oy += w0 * (M[o + 1] * x + M[o + 4] * y + M[o + 7] * z + M[o + 10]); oz += w0 * (M[o + 2] * x + M[o + 5] * y + M[o + 8] * z + M[o + 11]); }
      const w1 = W[v4 + 1];
      if (w1 !== 0) { const o = I[v4 + 1] * 12; ox += w1 * (M[o] * x + M[o + 3] * y + M[o + 6] * z + M[o + 9]); oy += w1 * (M[o + 1] * x + M[o + 4] * y + M[o + 7] * z + M[o + 10]); oz += w1 * (M[o + 2] * x + M[o + 5] * y + M[o + 8] * z + M[o + 11]); }
      const w2 = W[v4 + 2];
      if (w2 !== 0) { const o = I[v4 + 2] * 12; ox += w2 * (M[o] * x + M[o + 3] * y + M[o + 6] * z + M[o + 9]); oy += w2 * (M[o + 1] * x + M[o + 4] * y + M[o + 7] * z + M[o + 10]); oz += w2 * (M[o + 2] * x + M[o + 5] * y + M[o + 8] * z + M[o + 11]); }
      const w3 = W[v4 + 3];
      if (w3 !== 0) { const o = I[v4 + 3] * 12; ox += w3 * (M[o] * x + M[o + 3] * y + M[o + 6] * z + M[o + 9]); oy += w3 * (M[o + 1] * x + M[o + 4] * y + M[o + 7] * z + M[o + 10]); oz += w3 * (M[o + 2] * x + M[o + 5] * y + M[o + 8] * z + M[o + 11]); }
      const v3 = v * 3;
      P[v3] = ox; P[v3 + 1] = oy; P[v3 + 2] = oz;
    }
    posed.update(gx, gy, gz, outPoseG);
  }

  private trackInertia(dt: number): void {
    if (this.inertia <= 0 || dt <= 0) return;
    this.host.getWorldPosition(_p);
    if (!this.lastPos || _p.distanceTo(this.lastPos) > 1) {
      this.lastPos = _p.clone(); this.vel.set(0, 0, 0); this.accel.set(0, 0, 0);
      return;
    }
    const k = Math.min(1, dt / Math.max(dt, this.opts.inertiaSmoothing ?? 0.08));
    _v.copy(_p).sub(this.lastPos).divideScalar(dt);
    const ax = (_v.x - this.vel.x) / dt, ay = (_v.y - this.vel.y) / dt, az = (_v.z - this.vel.z) / dt;
    this.vel.copy(_v);
    this.lastPos.copy(_p);
    this.accel.x += (ax - this.accel.x) * k; this.accel.y += (ay - this.accel.y) * k; this.accel.z += (az - this.accel.z) * k;
    const lim = 3 * this.worldGravity.length();
    if (this.accel.length() > lim) this.accel.setLength(lim);
  }

  /** Accélération monde lissée de l'hôte (m/s²), utilisée si `inertia` > 0. */
  get acceleration(): Vector3 { return this.accel; }

  /** Repart de zéro : plus de gouttes, carte sèche, temps 0 (mêmes paramètres et même graine). */
  reset(): void {
    const g = this._sim.gravity;
    const nextParams = { ...this._sim.p, gravity: [g[0], g[1], g[2]] as [number, number, number] };
    this._sim.dispose?.();
    this._sim = this.makeSim(nextParams);
    this.raster?.clear();
    this.listen();
    this.acc = 0;
    this.rainJob = null;
    this.lastPos = null; this.vel.set(0, 0, 0); this.accel.set(0, 0, 0);
    this.frostHold.reset();
    this.field.commit(0);
    this.stats.instances = 0;
  }

  /** Libère le mode live : champ de gouttes retiré, matériau et géométrie d'origine rendus. Un second appel ne fait rien. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this._sim.dispose?.();
    if (this.ownsField) { this.host.remove(this.field); this.field.dispose(); }
    if (this.ownsWet) { this.wet?.restore(); this.wetTexture?.dispose(); this.maskTexture?.dispose(); }
    releaseFrostGeometry(this.host, this);
  }
}
