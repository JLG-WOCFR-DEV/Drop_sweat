import { Box3, type DataTexture, Frustum, Matrix4, Vector2, Vector3, Vector4, Quaternion, Sphere, type Mesh, type SkinnedMesh, type Camera, type BufferAttribute, type InterleavedBufferAttribute, type Object3D } from 'three/webgpu';
import {
  decodeDsweat, unpackDsweat, parseMeta, TrackEvaluator, ProxySampler, poseClockOf, clipTimeAt, loopTimeFromClip, type PoseClock,
  type DsweatFile, type ImageBlock, type DsweatMeta, type SurfaceSampler, type InstanceBuffers, type ImpactEvent,
} from '@drop-sweat/format';
import { DropField, type DropQuality } from './DropField.ts';
import { applyWetness, wetSourceFromImage, maskTextureFromImage, type WetnessOptions } from './wetness.ts';
import { PinchRelease, pinchLinks } from './pinch.ts';
import { FrostHold, ProxyVertexGrid, ensureUniqueFrostGeometry, releaseFrostGeometry, objectUp, setFrostSeedAttribute, setFrostSeedAttributeFromIndex, type FrostSurface } from './frost.ts';
import { buildProxy, frostGeometryBase, frostSeedFromBase, type FrostBase, type Proxy } from '@drop-sweat/core';

interface SharedFrostCache {
  fpx: Proxy;
  base: FrostBase;
  /** correspondance sommet de file.positions -> sommet du proxy soudé */
  fileToProxy: Uint32Array;
  grid: ProxyVertexGrid;
}

const sharedFrostCache = new WeakMap<DsweatFile, SharedFrostCache>();

function getSharedFrostCache(file: DsweatFile): SharedFrostCache {
  let cached = sharedFrostCache.get(file);
  if (cached) return cached;
  const fpx = buildProxy({ positions: file.positions, indices: file.indices });
  const base = frostGeometryBase(fpx);
  const grid = new ProxyVertexGrid(fpx);
  const nSrc = file.positions.length / 3;
  const fileToProxy = new Uint32Array(nSrc);
  for (let i = 0; i < nSrc; i++) {
    const v = grid.nearest(file.positions[i * 3], file.positions[i * 3 + 1], file.positions[i * 3 + 2]);
    fileToProxy[i] = v >= 0 ? v : 0;
  }
  cached = { fpx, base, fileToProxy, grid };
  sharedFrostCache.set(file, cached);
  return cached;
}

/** Fichier `.dsweat` décodé, prêt pour un ou plusieurs lecteurs. */
export interface DropSweatAsset {
  file: DsweatFile;
  meta: DsweatMeta;
}

export function parseDropSweat(bytes: Uint8Array | ArrayBuffer): DropSweatAsset {
  const file = decodeDsweat(unpackDsweat(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
  return { file, meta: parseMeta(file) };
}

/**
 * Télécharge un `.dsweat`, ou sa version Web `.dsweatz` (4 à 19 fois plus légère, même contenu) ; un simple `.dsweat.gz` marche aussi.
 * Le contenu décide, pas le nom : un serveur qui décompresse lui-même le gzip ne gêne pas.
 */
export async function loadDropSweat(url: string, init?: RequestInit): Promise<DropSweatAsset> {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`loadDropSweat : ${url} → ${r.status}`);
  const data = await r.arrayBuffer(), head = new Uint8Array(data, 0, Math.min(2, data.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return parseDropSweat(data);
  return parseDropSweat(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/** Textures d'un fichier, partagées par ses lecteurs : une seule copie en mémoire vidéo, libérée avec le dernier. */
const sharedImages = new WeakMap<ImageBlock, { texture: DataTexture; users: number }>();
function shareImage(image: ImageBlock, make: () => DataTexture): { texture: DataTexture; release: () => void } {
  let e = sharedImages.get(image);
  if (!e) sharedImages.set(image, e = { texture: make(), users: 0 });
  const entry = e;
  entry.users++;
  return { texture: entry.texture, release: () => { if (--entry.users === 0) { sharedImages.delete(image); entry.texture.dispose(); } } };
}

type PosAttr = BufferAttribute | InterleavedBufferAttribute;

/**
 * Rattachement (PLAN §5.5) : chaque sommet du proxy reçoit le sommet de l'hôte le plus proche en position de repos
 * (grille de hachage). `maxGap` (m) mesure l'écart entre le maillage baké et l'hôte.
 */
export function bindProxyToHost(proxyPos: Float32Array, host: PosAttr): { map: Uint32Array; maxGap: number } {
  const nH = host.count, nP = proxyPos.length / 3;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  const H = new Float64Array(nH * 3);
  for (let i = 0; i < nH; i++) {
    const x = host.getX(i), y = host.getY(i), z = host.getZ(i);
    H[i * 3] = x; H[i * 3 + 1] = y; H[i * 3 + 2] = z;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z); x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
  }
  const diag = Math.hypot(x1 - x0, y1 - y0, z1 - z0) || 1;
  const cell = Math.max(1e-5, diag / Math.max(1, Math.cbrt(nH)) / 2);
  const key = (ix: number, iy: number, iz: number) => ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) | 0;
  const grid = new Map<number, number[]>();
  for (let i = 0; i < nH; i++) {
    const k = key(Math.floor(H[i * 3] / cell), Math.floor(H[i * 3 + 1] / cell), Math.floor(H[i * 3 + 2] / cell));
    let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(i);
  }
  // sommets loin de l'hôte (échelle ou unité différente, maillage remplacé) : au-delà de `NEAR` anneaux, le nombre de
  // cases visitées explose. On parcourt alors les seules cases occupées, écartées par la distance à leur boîte.
  const NEAR = 4;
  let boxes: { l: number[]; b: Float64Array }[] | null = null;
  const farBoxes = () => boxes ??= Array.from(grid.values(), (l) => {
    const b = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (const i of l) for (let a = 0; a < 3; a++) { b[a] = Math.min(b[a], H[i * 3 + a]); b[3 + a] = Math.max(b[3 + a], H[i * 3 + a]); }
    return { l, b };
  });
  const map = new Uint32Array(nP);
  let maxGap = 0;
  for (let v = 0; v < nP; v++) {
    const px = proxyPos[v * 3], py = proxyPos[v * 3 + 1], pz = proxyPos[v * 3 + 2];
    const cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
    let best = Infinity, bi = 0, settled = false;
    // anneaux croissants ; au-delà de l'anneau r, tout sommet est à plus de r·cell
    for (let r = 0; r <= NEAR; r++) {
      for (let ix = cx - r; ix <= cx + r; ix++) for (let iy = cy - r; iy <= cy + r; iy++) for (let iz = cz - r; iz <= cz + r; iz++) {
        if (Math.max(Math.abs(ix - cx), Math.abs(iy - cy), Math.abs(iz - cz)) !== r) continue;
        const l = grid.get(key(ix, iy, iz));
        if (!l) continue;
        for (const i of l) {
          const d = (H[i * 3] - px) ** 2 + (H[i * 3 + 1] - py) ** 2 + (H[i * 3 + 2] - pz) ** 2;
          if (d < best) { best = d; bi = i; }
        }
      }
      if (best <= (r * cell) ** 2) { settled = true; break; }
    }
    if (!settled) {
      for (const { l, b } of farBoxes()) {
        const ex = Math.max(0, b[0] - px, px - b[3]), ey = Math.max(0, b[1] - py, py - b[4]), ez = Math.max(0, b[2] - pz, pz - b[5]);
        if (ex * ex + ey * ey + ez * ez >= best) continue;
        for (const i of l) {
          const d = (H[i * 3] - px) ** 2 + (H[i * 3 + 1] - py) ** 2 + (H[i * 3 + 2] - pz) ** 2;
          if (d < best) { best = d; bi = i; }
        }
      }
    }
    map[v] = bi;
    maxGap = Math.max(maxGap, Math.sqrt(best));
  }
  return { map, maxGap };
}

/**
 * Échantillonneur sur un `SkinnedMesh` : chaque sommet du proxy suit les os du sommet de l'hôte associé
 * (`applyBoneTransform` de three.js sur la position de repos du proxy), avec un cache par sommet et par image.
 */
export class SkinnedSampler implements SurfaceSampler {
  private frame = 1;
  private readonly stamp: Int32Array;
  private readonly P: Float64Array;
  private readonly N: Float64Array;
  private readonly v3 = new Vector3();
  private readonly v4 = new Vector4();
  readonly host: SkinnedMesh;
  readonly rest: ProxySampler;
  readonly map: Uint32Array;
  constructor(host: SkinnedMesh, rest: ProxySampler, map: Uint32Array) {
    this.host = host; this.rest = rest; this.map = map;
    const n = rest.pos.length / 3;
    this.stamp = new Int32Array(n);
    this.P = new Float64Array(n * 3);
    this.N = new Float64Array(n * 3);
  }
  /** À appeler une fois par image, après la mise à jour des os. */
  beginFrame(): void { this.frame++; }
  private vert(v: number): void {
    if (this.stamp[v] === this.frame) return;
    this.stamp[v] = this.frame;
    const R = this.rest.pos, RN = this.rest.vn, o = v * 3, hv = this.map[v];
    this.v3.set(R[o], R[o + 1], R[o + 2]);
    this.host.applyBoneTransform(hv, this.v3);
    this.P[o] = this.v3.x; this.P[o + 1] = this.v3.y; this.P[o + 2] = this.v3.z;
    // direction (w = 0) : la normale suit la rotation des os, sans translation
    this.v4.set(RN[o], RN[o + 1], RN[o + 2], 0);
    (this.host.applyBoneTransform as (i: number, t: Vector4) => Vector4)(hv, this.v4);
    const l = Math.hypot(this.v4.x, this.v4.y, this.v4.z) || 1;
    this.N[o] = this.v4.x / l; this.N[o + 1] = this.v4.y / l; this.N[o + 2] = this.v4.z / l;
  }
  position(tri: number, u: number, v: number, out: Float64Array): void {
    const I = this.rest.idx, a = I[tri * 3], b = I[tri * 3 + 1], c = I[tri * 3 + 2];
    this.vert(a); this.vert(b); this.vert(c);
    const P = this.P, w = 1 - u - v;
    out[0] = w * P[a * 3] + u * P[b * 3] + v * P[c * 3];
    out[1] = w * P[a * 3 + 1] + u * P[b * 3 + 1] + v * P[c * 3 + 1];
    out[2] = w * P[a * 3 + 2] + u * P[b * 3 + 2] + v * P[c * 3 + 2];
  }
  normal(tri: number, u: number, v: number, out: Float64Array): void {
    const I = this.rest.idx, a = I[tri * 3], b = I[tri * 3 + 1], c = I[tri * 3 + 2];
    this.vert(a); this.vert(b); this.vert(c);
    const N = this.N, w = 1 - u - v;
    const x = w * N[a * 3] + u * N[b * 3] + v * N[c * 3];
    const y = w * N[a * 3 + 1] + u * N[b * 3 + 1] + v * N[c * 3 + 1];
    const z = w * N[a * 3 + 2] + u * N[b * 3 + 2] + v * N[c * 3 + 2];
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    out[0] = x / l; out[1] = y / l; out[2] = z / l;
  }
}

/**
 * Niveaux de détail (PLAN §5.5), en pixels d'écran par millimètre au point de l'hôte le plus proche de la caméra :
 * - 0 : gouttes + humidité + micro-condensation ;
 * - 1 (sous `lod1PxPerMm`) : sans micro-condensation, les gouttes dont le diamètre à l'écran passe sous
 *   `dropMinPixels` fondent (les plus petites d'abord) ;
 * - 2 (sous `lod2PxPerMm`) : plus aucune évaluation de piste, humidité constante (`META.wetMean`), ou carte toujours lue
 *   avec `wetMapAtLod2`.
 */
export interface DropSweatLodOptions {
  lod1PxPerMm?: number;
  lod2PxPerMm?: number;
  dropMinPixels?: number;
  /** marge relative entre l'entrée et la sortie d'un niveau (évite le battement) */
  hysteresis?: number;
  /** niveau imposé (0, 1, 2) ; indéfini = calculé */
  force?: 0 | 1 | 2;
}

export interface DropSweatPlayerOptions {
  /** pour la hauteur de l'image (niveaux de détail) ; à défaut 1080 px */
  renderer?: { getDrawingBufferSize(target: Vector2): Vector2 };
  /** canal d'UV de la carte d'humidité ; défaut : celui du fichier (META.uvChannel, étape 4.3), sinon 0 */
  uvChannel?: 'uv' | 'uv1' | 0 | 1;
  quality?: DropQuality;
  maxInstances?: number;
  /** options d'humidité du support ; `false` = ne pas toucher au matériau de l'hôte */
  wetness?: WetnessOptions | false;
  /** force de l'humidité relative à l'intensité des gouttes : uniforme = min(1, intensity × wetGain) */
  wetGain?: number;
  lod?: DropSweatLodOptions;
  /** voir `DropSweatPlayer.pinchTime` */
  pinchTime?: number;
  /** voir `DropSweatPlayer.wetMapAtLod2` */
  wetMapAtLod2?: boolean;
  /** reprend un champ de gouttes et un matériau mouillé existants (Studio : bascule live / fichier) */
  field?: DropField;
  wet?: ReturnType<typeof applyWetness>;
  /** avertissement de rattachement (écart maillage baké / hôte au-delà de 0,5 mm) */
  onWarning?: (msg: string) => void;
  /** pas de temps maximal (s) au-delà duquel `update()` avance l'horloge sans émettre de rafale d'impacts (défaut 0,25 s ; Infinity pour tout émettre) */
  maxImpactStepSeconds?: number;
  /**
   * Support que la caméra d'`update()` ne voit pas (hors du tronc de vue, ou caché) : horloge et humidité avancent,
   * les gouttes ne sont ni évaluées ni envoyées et `impacts` reste vide (défaut `true`, comme `bPauseWhenNotRendered`
   * du composant Unreal). Mettre `false` si une seconde caméra (miroir, écran partagé) voit ce support, ou si ses
   * impacts servent hors champ (son).
   */
  pauseOffscreen?: boolean;
}

const _v2 = new Vector2(), _c = new Vector3(), _local = new Vector3(), _q = new Quaternion();
const _frustum = new Frustum(), _pv = new Matrix4(), _inv = new Matrix4(), _box = new Box3(), _part = new Box3();

/**
 * Bornes des gouttes pendant toute la boucle (repère de l'hôte), agrandies de la plus grosse goutte étirée. Avec `rest`
 * (support immobile) : la surface bakée et les chutes depuis leur vrai point d'accroche. Sans lui (support animé) : le
 * seul déplacement en vol, à ajouter aux bornes de la pose. Une chute est une parabole : elle tient dans l'enveloppe
 * de ses trois points de contrôle de Bézier.
 */
function dropBounds(file: DropSweatAsset['file'], tickRate: number, rest: SurfaceSampler | null): Box3 {
  const A = file.arcs, box = new Box3(), p = new Float64Array(3);
  if (rest) box.setFromArray(file.positions as unknown as number[]);
  else box.expandByPoint(_c.set(0, 0, 0));
  for (let j = 0; j < A.count; j++) {
    const s = A.duration[j] / tickRate, o = j * 3;
    rest?.position(A.tri[j], A.u[j], A.v[j], p);
    const x = p[0] + A.offset[o], y = p[1] + A.offset[o + 1], z = p[2] + A.offset[o + 2], vx = A.v0[o], vy = A.v0[o + 1], vz = A.v0[o + 2];
    box.expandByPoint(_c.set(x, y, z));
    box.expandByPoint(_c.set(x + vx * s / 2, y + vy * s / 2, z + vz * s / 2));
    box.expandByPoint(_c.set(x + vx * s + A.g[o] * s * s / 2, y + vy * s + A.g[o + 1] * s * s / 2, z + vz * s + A.g[o + 2] * s * s / 2));
  }
  let r = 0;
  for (let k = 0; k < file.keys.radius.length; k++) r = Math.max(r, file.keys.radius[k]);
  for (let j = 0; j < A.count; j++) r = Math.max(r, A.radius[j]);
  // étirement codé sur 8 bits, au plus 1 + 255/64 ≈ 5
  return box.expandByScalar(r * 5e-6);
}

/**
 * La boîte `box` (repère de `matrix`) touche-t-elle le tronc de vue ? Les gouttes qui tombent dans le vide font des
 * colonnes de 12 m : d'un bloc, une colonne derrière la caméra n'est écartée par aucun plan seul. Elle est testée par
 * tronçons à peu près cubiques (16 au plus), sans jamais écarter ce qui est visible.
 */
function boxInFrustum(frustum: Frustum, box: Box3, matrix: Matrix4): boolean {
  if (!frustum.intersectsBox(_part.copy(box).applyMatrix4(matrix))) return false;
  const s = box.getSize(_c);
  const axis = s.y >= s.x && s.y >= s.z ? 'y' : s.x >= s.z ? 'x' : 'z';
  const side = Math.max(axis === 'x' ? 0 : s.x, axis === 'y' ? 0 : s.y, axis === 'z' ? 0 : s.z);
  const len = s[axis], n = Math.min(16, Math.ceil(len / Math.max(side, 1e-6))), lo = box.min[axis];
  if (n < 2) return true;
  for (let i = 0; i < n; i++) {
    _part.copy(box);
    _part.min[axis] = lo + (len * i) / n; _part.max[axis] = lo + (len * (i + 1)) / n;
    if (frustum.intersectsBox(_part.applyMatrix4(matrix))) return true;
  }
  return false;
}

/** Pixels d'écran par millimètre au point de l'hôte le plus proche de la caméra (boîte englobante). */
export function hostPxPerMm(host: Mesh, camera: Camera, renderer?: DropSweatPlayerOptions['renderer']): number {
  const sk = (host as SkinnedMesh).isSkinnedMesh ? (host as SkinnedMesh) : null;
  let localBox = sk?.boundingBox ?? null;
  if (!localBox) {
    const g = host.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    localBox = g.boundingBox!;
  }
  camera.getWorldPosition(_c);
  let dist: number;
  if (localBox.isEmpty()) {
    dist = _c.distanceTo(_local.setFromMatrixPosition(host.matrixWorld));
  } else if (Math.abs(host.matrixWorld.determinant()) > 1e-12) {
    _inv.copy(host.matrixWorld).invert();
    _local.copy(_c).applyMatrix4(_inv);
    localBox.clampPoint(_local, _local);
    _local.applyMatrix4(host.matrixWorld);
    dist = _c.distanceTo(_local);
  } else {
    _box.copy(localBox).applyMatrix4(host.matrixWorld);
    dist = _box.distanceToPoint(_c);
  }
  dist = Math.max(1e-3, dist);
  const h = renderer ? renderer.getDrawingBufferSize(_v2).y : 1080;
  const cam = camera as Camera & { isPerspectiveCamera?: boolean; fov?: number; zoom?: number; top?: number; bottom?: number };
  let pxPerM: number;
  if (cam.isPerspectiveCamera) pxPerM = h / (2 * dist * Math.tan(((cam.fov! * Math.PI) / 180) / 2)) * (cam.zoom ?? 1);
  else pxPerM = (h * (cam.zoom ?? 1)) / Math.max(1e-6, (cam.top ?? 1) - (cam.bottom ?? -1));
  return pxPerM * 1e-3;
}

/** Niveau suivant : entrée dans un niveau plus grossier sous le seuil, retour au-dessus du seuil × (1 + marge). */
export function nextLod(lod: number, pxPerMm: number, o: Required<Omit<DropSweatLodOptions, 'force'>>): number {
  const k = 1 + o.hysteresis;
  if (lod === 0 && pxPerMm < o.lod1PxPerMm) lod = 1;
  if (lod === 1 && pxPerMm >= o.lod1PxPerMm * k) lod = 0;
  if (lod === 1 && pxPerMm < o.lod2PxPerMm) lod = 2;
  if (lod === 2 && pxPerMm >= o.lod2PxPerMm * k) lod = pxPerMm >= o.lod1PxPerMm * k ? 0 : 1;
  return lod;
}

/** Réglages des niveaux de détail, valeurs par défaut comprises (lecteur et mode live). */
export function lodDefaults(L: DropSweatLodOptions = {}): Required<Omit<DropSweatLodOptions, 'force'>> & { force?: 0 | 1 | 2 } {
  return { lod1PxPerMm: L.lod1PxPerMm ?? 4, lod2PxPerMm: L.lod2PxPerMm ?? 0.5, dropMinPixels: L.dropMinPixels ?? 1.5, hysteresis: L.hysteresis ?? 0.15, force: L.force };
}

/**
 * Lecteur d'une boucle bakée (PLAN §5.5). Les gouttes sont un `DropField` enfant de l'hôte (repère local) ; le
 * matériau de l'hôte reçoit l'humidité de la carte du fichier.
 *
 * ```ts
 * const player = new DropSweatPlayer(await loadDropSweat(url), mesh, { renderer });
 * player.intensity = 0.6; player.dryness = 0; player.timeScale = 1;
 * renderer.setAnimationLoop(() => { player.update(timer.getDelta(), camera); renderer.render(scene, camera); });
 * ```
 */
export class DropSweatPlayer {
  readonly asset: DropSweatAsset;
  readonly host: Mesh;
  readonly field: DropField;
  readonly wet: ReturnType<typeof applyWetness> | null;
  readonly evaluator: TrackEvaluator;
  readonly sampler: SurfaceSampler;
  /** durée de la boucle (s) */
  readonly loopSeconds: number;
  /** écart maximal proxy / hôte au rattachement (m) */
  readonly bindGap: number;
  /** support animé pendant le bake (META.pose) : calage du clip sur la boucle ; null pour un support immobile */
  readonly poseClock: PoseClock | null;
  /**
   * Horloge d'animation à suivre (support animé) : si définie, `update()` place la boucle à l'instant qui montre
   * l'instant du clip renvoyé (copie la plus proche), au lieu d'avancer de `deltaSeconds`. Exemple :
   * `player.followClip = () => action.time`.
   */
  followClip: (() => number) | null = null;

  /** 0..1 : part des gouttes visibles (rang ; les gouttes fusionnées gardent le plus petit rang, les coulures principales restent donc prioritaires) et force de l'humidité */
  intensity = 1;
  /** vitesse de lecture */
  timeScale = 1;
  /** 0..1 : séchage forcé (abri) ; réduit l'humidité et la part des gouttes visibles */
  dryness = 0;
  /**
   * Durée (s) du col quand une goutte se détache (lot 6.4d.3) : 0,04 par défaut, 0 = aucun. Effet artistique, plus
   * lent que la physique ; suspendu tant que du givre tient des gouttes.
   */
  get pinchTime(): number { return this.pinch.seconds; }
  set pinchTime(v: number) { this.pinch.seconds = Number.isFinite(v) ? Math.max(0, v) : 0; }
  private readonly pinch: PinchRelease;
  /** pas maximal (s) qui émet des impacts ; au-delà (retour d'onglet, pause), l'horloge avance sans rafale */
  maxImpactStepSeconds: number;
  /**
   * Niveau de détail imposé (0, 1 ou 2), comme `ForcedLod` du composant Unreal ; `undefined` : `lod.force` du
   * constructeur, sinon choisi par la caméra. Au niveau 2, aucune goutte, humidité moyenne du fichier (ou carte,
   * voir `wetMapAtLod2`).
   */
  forceLod: 0 | 1 | 2 | undefined = undefined;
  /**
   * Au niveau 2, garder la carte d'humidité au lieu de sa moyenne (défaut `false`, comme `bWetMapAtLod2` du composant
   * Unreal) : les traînées restent visibles de loin, sans saute au changement de niveau. Toujours aucune goutte évaluée.
   */
  wetMapAtLod2 = false;
  /** instant dans la boucle (s), dans [0, loopSeconds) */
  time = 0;
  /** impacts de la dernière mise à jour (arcs atterris), repère local de l'hôte */
  readonly impacts: ImpactEvent[] = [];
  /** dernière mesure : niveau, instances, durée de l'évaluation (ms), support sauté car hors champ */
  readonly stats = { lod: 0, instances: 0, evalMs: 0, pxPerMm: 0, offscreen: false };

  private readonly buf: InstanceBuffers;
  private readonly ownsField: boolean;
  private readonly ownsWet: boolean;
  private readonly wetGain: number;
  private readonly lodOpts: Required<Omit<DropSweatLodOptions, 'force'>> & { force?: 0 | 1 | 2 };
  private readonly renderer?: DropSweatPlayerOptions['renderer'];
  private readonly pauseOffscreen: boolean;
  private readonly bounds: Box3;
  private evaluatedOnce = false;
  private lod = 0;
  private skinned: SkinnedSampler | null = null;
  private rootBones: Object3D[] = [];
  private disposeWetTexture: (() => void) | null = null;
  private disposeMask: (() => void) | null = null;
  private frostSeeds: Float32Array | null = null;
  private frostCache: SharedFrostCache | null = null;
  private frostHostMap: Uint32Array | null = null;
  private frostPrepared = false;
  private disposed = false;
  private ownsSeedAttr = false;

  constructor(asset: DropSweatAsset, host: Mesh, opts: DropSweatPlayerOptions = {}) {
    this.asset = asset;
    this.host = host;
    const { file, meta } = asset;
    this.evaluator = new TrackEvaluator(file);
    this.loopSeconds = this.evaluator.loopTicks / this.evaluator.tickRate;
    this.poseClock = poseClockOf(meta);
    this.renderer = opts.renderer;
    this.maxImpactStepSeconds = opts.maxImpactStepSeconds ?? 0.25;
    this.wetGain = opts.wetGain ?? 1.5;
    this.wetMapAtLod2 = opts.wetMapAtLod2 ?? false;
    // champ de gouttes fourni par l'hôte (Studio) : partagé avec le direct, jamais laissé sur une image ancienne
    this.pauseOffscreen = (opts.pauseOffscreen ?? true) && !opts.field;
    this.lodOpts = lodDefaults(opts.lod);

    // rattachement
    const rest = ProxySampler.fromFile(file);
    const bind = bindProxyToHost(file.positions, host.geometry.getAttribute('position') as PosAttr);
    this.bindGap = bind.maxGap;
    if (bind.maxGap > 0.5e-3) {
      (opts.onWarning ?? console.warn)(`DropSweatPlayer : le maillage baké s'écarte de l'hôte de ${(bind.maxGap * 1e3).toFixed(2)} mm (> 0,5 mm)`);
    }
    if ((host as SkinnedMesh).isSkinnedMesh) {
      const sk = host as SkinnedMesh;
      this.skinned = new SkinnedSampler(sk, rest, bind.map);
      this.sampler = this.skinned;
      this.rootBones = sk.skeleton.bones.filter((b) => !(b.parent as any)?.isBone);
    } else {
      // support statique : le proxy du fichier est l'hôte au repos (positions et normales exactes du bake)
      this.sampler = rest;
    }
    this.bounds = dropBounds(file, this.evaluator.tickRate, this.skinned ? null : rest);

    // gouttes
    this.ownsField = !opts.field;
    const params = meta.params as { contactAngle?: number; dryTime?: number };
    this.field = opts.field ?? new DropField({ maxInstances: opts.maxInstances ?? Math.max(1024, Math.ceil(meta.counts.maxConcurrent * 1.25)), quality: opts.quality ?? 'game', contactAngle: params.contactAngle, renderer: opts.renderer });
    if (this.ownsField) host.add(this.field);
    const f = this.field;
    const du = f.material.dropUniforms;
    this.pinch = new PinchRelease(this.evaluator, {
      get contactAngle() { return du.contactAngle.value; }, get capillaryLength() { return du.capillaryLength.value; }, get sag() { return du.sag.value; },
    });
    this.pinchTime = opts.pinchTime ?? 0.04;
    // dès le chargement, une fois par fichier : jusqu'à 30 ms, qui se verraient à la première image
    if (this.pinchTime > 0) pinchLinks(file, this.evaluator.loopTicks);
    // l'évaluateur écrit directement dans les tampons d'instances du champ
    this.buf = {
      capacity: f.maxInstances, posRadius: f.posRadius, normalStretch: f.normalStretch, dirPend: f.dirPend, misc: f.misc,
      id: f.ids, kind: new Uint8Array(f.maxInstances), time: new Float64Array(f.maxInstances),
      source: new Int32Array(f.maxInstances), anchorTri: new Int32Array(f.maxInstances).fill(-1), anchorUV: new Float32Array(f.maxInstances * 2),
    };

    // givre (PLAN §13.4, §14.3 6.1b/6.1c) :
    // - base géométrique (Dijkstra + bruit) partagée par DsweatFile ; contribution du ciel `up` évaluée par instance ;
    // - attribut `dsFrost` isolé sur une géométrie dédiée si deux instances d'orientations différentes partagent le maillage ;
    // - `prepareFrost()` prépare tout hors activation (≤ 2 ms à l'activation).
    const wantsWet = !opts.wet && opts.wetness !== false && !!file.wetMap;
    const multi = wantsWet && Array.isArray(host.material);
    if (multi) (opts.onWarning ?? console.warn)('DropSweatPlayer : hôte à plusieurs matériaux, humidité du support désactivée (séparer le maillage par matériau)');
    this.ownsSeedAttr = wantsWet && !multi;
    this.initFrost = () => {
      // lecteur libéré : le maillage ne lui appartient plus
      if (this.frostPrepared || this.disposed) return;
      const cache = getSharedFrostCache(file);
      this.frostCache = cache;
      this.frostSeeds = frostSeedFromBase(cache.base, objectUp(host));
      if (this.ownsSeedAttr) {
        const g = ensureUniqueFrostGeometry(host, this);
        if (!this.frostHostMap) {
          const pos = g.getAttribute('position') as PosAttr;
          const map = new Uint32Array(pos.count);
          for (let i = 0; i < pos.count; i++) {
            const v = cache.grid.nearest(pos.getX(i), pos.getY(i), pos.getZ(i));
            map[i] = v >= 0 ? v : 0;
          }
          this.frostHostMap = map;
        }
        setFrostSeedAttributeFromIndex(g, this.frostHostMap, this.frostSeeds);
      }
      this.frostPrepared = true;
    };
    this.frostHold = new FrostHold((x, y, z) => {
      this.initFrost();
      const v = this.frostCache!.grid.nearest(x, y, z);
      return v >= 0 ? this.frostSeeds![v] : 0.5;
    });
    if (this.ownsSeedAttr) {
      const g = ensureUniqueFrostGeometry(host, this);
      if (!g.getAttribute('dsFrost')) setFrostSeedAttribute(g, null, null);
    }

    // humidité
    this.ownsWet = wantsWet && !multi;
    if (opts.wet) this.wet = opts.wet;
    else if (opts.wetness !== false && file.wetMap && !multi) {
      const { data, width, height } = file.wetMap;
      const shared = shareImage(file.wetMap, () => wetSourceFromImage(data, width, height, meta.loopDuration).texture);
      const source = { texture: shared.texture, width, height, timeDecode: meta.loopDuration, loop: meta.loopDuration };
      this.disposeWetTexture = shared.release;
      const ch = opts.uvChannel === undefined ? (opts.wetness?.uvChannel ?? meta.uvChannel ?? 0) : opts.uvChannel === 'uv1' || opts.uvChannel === 1 ? 1 : 0;
      if (!host.geometry.getAttribute(ch ? 'uv1' : 'uv')) {
        (opts.onWarning ?? console.warn)(`DropSweatPlayer : la carte d'humidité est bakée dans le canal d'UV ${ch} (${ch ? 'uv1' : 'uv'}), absent de l'hôte : exporter le maillage avec l'atlas du bake`);
      }
      this.wet = applyWetness(host, source, { dryTime: params.dryTime, metersPerUV: meta.metersPerUV || undefined, ...opts.wetness, uvChannel: ch });
    } else this.wet = null;
    // masque d'émission (bloc MASK) : borne la micro-condensation aux zones qui transpirent
    if (this.wet && file.mask) {
      const { data, width, height } = file.mask;
      const shared = shareImage(file.mask, () => maskTextureFromImage(data, width, height));
      this.wet.setMask(shared.texture);
      this.disposeMask = shared.release;
    }
  }

  /** Direction de la lumière principale (repère monde) pour la fausse caustique des gouttes. */
  setLightDirection(worldDir: Vector3): void {
    this.host.getWorldQuaternion(_q).invert();
    this.field.material.dropUniforms.lightDir.value.copy(worldDir).normalize().applyQuaternion(_q);
  }

  /** Présence de lumière directe non masquée (0..1, défaut 1 ; lot 6.4a). */
  get directLight(): number { return this.field.material.dropUniforms.directLight.value; }
  set directLight(v: number) { this.field.material.dropUniforms.directLight.value = Math.min(1, Math.max(0, v)); }

  /**
   * Instant du clip que le bake a joué à l'instant de boucle courant (support animé), pour animer l'hôte depuis les
   * gouttes : `mixer.setTime(player.clipTime)`. Null pour un support immobile.
   */
  get clipTime(): number | null { return this.poseClock ? clipTimeAt(this.time, this.poseClock) : null; }

  /** Place la lecture à l'instant `t` (s) : véritable saut temporel, réinitialise le givre et n'émet pas d'impacts. */
  seek(t: number): void {
    if (!Number.isFinite(t)) return;
    const L = this.loopSeconds;
    this.time = ((t % L) + L) % L;
    this.evaluator.resetPlayback();
    this.frostHold.reset();
  }

  /**
   * Synchronise la lecture sur un instant `t` (s) piloté de l'extérieur (ex. Studio en mode fichier synchronisé au
   * live), sans réinitialiser le givre à chaque image. `dt` est le temps réel écoulé pour le gel/dégel.
   */
  syncTime(t: number, dt: number, camera?: Camera): void {
    if (this.disposed || !Number.isFinite(t)) return;
    const L = this.loopSeconds;
    const target = ((t % L) + L) % L;
    this.time = target;
    this.evaluateAndCommit(dt, 0, target, camera);
  }

  /** Préparation explicite du givre (PLAN §14.3, 6.1c) : calcule et met en cache les seuils avant la première activation. */
  prepareFrostSync(): void {
    if (this.disposed) return;
    this.initFrost();
  }

  /** Préparation asynchrone du givre pendant le chargement : cède un tour de boucle avant de préparer le cache. */
  async prepareFrost(): Promise<void> {
    if (this.frostPrepared || this.disposed) return;
    await new Promise<void>((r) => setTimeout(r, 0));
    if (this.disposed) return;
    this.initFrost();
  }

  /** vrai si les données de givre sont déjà préparées */
  get isFrostPrepared(): boolean { return this.frostPrepared; }

  /** Met à jour la contribution du ciel `up` (ex. si l'hôte a pivoté) sans recalculer la géométrie (< 0,2 ms). */
  refreshFrostOrientation(): void {
    if (this.disposed || !this.frostPrepared || !this.frostCache || !this.frostSeeds) return;
    frostSeedFromBase(this.frostCache.base, objectUp(this.host), this.frostSeeds);
    if (this.ownsSeedAttr && this.frostHostMap) {
      setFrostSeedAttributeFromIndex(this.host.geometry, this.frostHostMap, this.frostSeeds);
    }
  }

  /** Niveau de détail pour la caméra (pixels par millimètre au point de l'hôte le plus proche). */
  private computeLod(camera?: Camera): number {
    const o = this.lodOpts;
    const force = this.forceLod ?? o.force;
    // mesurée même si le niveau est imposé : le fondu par taille du niveau 1 s'en sert (0 = inconnue, sans fondu)
    const pxPerMm = camera ? hostPxPerMm(this.host, camera, this.renderer) : 0;
    this.stats.pxPerMm = pxPerMm;
    if (force !== undefined) return force;
    return camera ? nextLod(this.lod, pxPerMm, o) : 0;
  }

  /**
   * Vrai si aucune goutte de ce support ne peut être dans l'image de `camera` : mêmes règles que Three.js pour l'hôte
   * (visibilité, `frustumCulled`), avec les bornes des gouttes, chutes comprises.
   */
  private isOffscreen(camera: Camera): boolean {
    const host = this.host;
    let o: Object3D | null = host;
    while (o) { if (!o.visible) return true; o = o.parent; }
    // le champ de gouttes suit l'hôte : écarté caméra par caméra (ombres et reflets compris), jamais plus tôt que ses gouttes
    this.field.frustumCulled = false;
    if (!host.frustumCulled) return false;
    _box.copy(this.bounds);
    if (this.skinned) {
      // support animé : la sphère que Three.js utilise lui-même pour écarter l'hôte
      const sk = host as SkinnedMesh;
      // pas encore calculée (premier rendu à venir) : os peut-être pas à jour, et Three.js garderait une sphère fausse
      if (!sk.boundingSphere) return false;
      const { center, radius } = sk.boundingSphere;
      _box.min.add(center).subScalar(radius); _box.max.add(center).addScalar(radius);
    }
    const g = this.field.geometry;
    _box.getBoundingSphere(g.boundingSphere ??= new Sphere());
    this.field.frustumCulled = true;
    // matrices du moment : hôte ou caméra déplacés juste avant l'appel
    host.updateWorldMatrix(true, false);
    camera.updateWorldMatrix(true, false);
    _frustum.setFromProjectionMatrix(_pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    return !boxInFrustum(_frustum, _box, host.matrixWorld);
  }

  /** maintien des gouttes gelées (givre) */
  readonly frostHold: FrostHold;
  private readonly initFrost: () => void;
  /** givre 0..1 (PLAN §13.4) : gèle les gouttes au passage du front et fait pousser le givre */
  get frost(): number { return this.frostHold.frost; }
  set frost(v: number) {
    if (this.disposed) return;
    if (v > 0) this.initFrost();
    this.frostHold.frost = Math.min(1, Math.max(0, v));
    if (this.wet) this.wet.uniforms.frost.value = this.frostHold.frost;
  }

  private readonly seedAtAnchor = (tri: number, u: number, v: number): number => {
    this.initFrost();
    const seeds = this.frostSeeds!, idx = this.asset.file.indices, map = this.frostCache!.fileToProxy;
    const o = tri * 3;
    if (o + 2 >= idx.length) return 0.5;
    const w = 1 - u - v;
    return w * seeds[map[idx[o]]] + u * seeds[map[idx[o + 1]]] + v * seeds[map[idx[o + 2]]];
  };

  /** À chaque image : avance le temps, choisit le niveau de détail, évalue les pistes et met à jour l'humidité. */
  update(deltaSeconds: number, camera?: Camera): void {
    // lecteur libéré : plus rien n'est évalué ni écrit (champ et matériau rendus)
    if (this.disposed) return;
    // un pas non fini rendrait l'horloge inutilisable pour toutes les images suivantes : compté comme nul
    if (!Number.isFinite(deltaSeconds)) deltaSeconds = 0;
    const L = this.loopSeconds;
    const prev = this.time;
    let adv = Number.isFinite(this.timeScale) ? deltaSeconds * this.timeScale : 0;
    const clip = this.followClip && this.poseClock ? this.followClip() : NaN;
    if (Number.isFinite(clip)) {
      // les gouttes suivent l'horloge de l'animation ; avance signée la plus courte (impacts remontés si positive)
      this.time = loopTimeFromClip(clip, prev, this.poseClock!);
      adv = ((((this.time - prev) % L) + 1.5 * L) % L) - 0.5 * L;
    } else this.time = (((prev + adv) % L) + L) % L;
    this.evaluateAndCommit(deltaSeconds, adv, prev, camera);
  }

  private evaluateAndCommit(deltaSeconds: number, adv: number, prev: number, camera?: Camera): void {
    const L = this.loopSeconds;
    this.impacts.length = 0;
    this.lod = this.computeLod(camera);
    this.stats.lod = this.lod;
    const intensity = Math.min(1, Math.max(0, this.intensity));
    const dry = Math.min(1, Math.max(0, this.dryness));

    if (this.wet) {
      const u = this.wet.uniforms;
      u.time.value = this.time;
      u.intensity.value = Math.min(1, intensity * this.wetGain);
      u.dryness.value = dry;
      u.microMask.value = this.lod === 0 ? 1 : 0;
      u.wetOverride.value = this.lod === 2 && !this.wetMapAtLod2 ? this.asset.meta.wetMean : -1;
    }
    if (this.lod === 2) {
      this.field.commit(0);
      this.stats.instances = 0; this.stats.evalMs = 0; this.stats.offscreen = false;
      return;
    }

    // givre présent : les gouttes se figent au passage du front, image après image ; le support reste évalué
    this.stats.offscreen = this.pauseOffscreen && !!camera && this.frostHold.frost <= 0 && this.frostHold.activeCount === 0 && this.isOffscreen(camera);
    if (this.stats.offscreen) {
      if (!this.evaluatedOnce) this.field.commit(0);
      this.stats.instances = 0; this.stats.evalMs = 0;
      return;
    }

    const t0 = performance.now();
    this.evaluatedOnce = true;
    if (this.skinned) {
      // os à jour avant l'échantillonnage : les gouttes suivent la pose de cette image, sans retard
      for (const b of this.rootBones) b.updateWorldMatrix(true, true);
      this.skinned.beginFrame();
    }
    const withImpacts = adv > 0 && adv <= this.maxImpactStepSeconds && adv < L;
    const visible = intensity * (1 - dry), frozen = this.frostHold.frost > 0 || this.frostHold.activeCount > 0;
    let n = this.evaluator.evaluate(this.time, visible, this.sampler, this.buf, withImpacts ? prev : undefined, withImpacts ? this.impacts : undefined);
    if (!frozen) n = this.pinch.apply(this.buf, n, visible, this.sampler);
    const pxPerM = this.field.pxPerM = this.stats.pxPerMm * 1e3 * this.host.matrixWorld.getMaxScaleOnAxis();
    if (this.lod === 1 && pxPerM > 0) {
      // fondu par taille à l'écran : rayon × smoothstep(min, 2·min, diamètre en pixels) ; rayon à l'échelle de l'hôte
      const pr = this.buf.posRadius, m = this.buf.misc, lo = this.lodOpts.dropMinPixels;
      if (lo > 0) {
        if (Number.isFinite(lo)) {
          for (let i = 0; i < n; i++) {
            const x = Math.min(1, Math.max(0, (2 * pr[i * 4 + 3] * pxPerM - lo) / lo));
            m[i * 4] *= x * x * (3 - 2 * x);
          }
        } else {
          for (let i = 0; i < n; i++) m[i * 4] = 0;
        }
      }
    }
    let nn = n;
    if (frozen) {
      nn = this.frostHold.apply(this.field, n, this.field.ids, deltaSeconds, {
        keys: this.buf.source,
        anchorTri: this.buf.anchorTri,
        anchorUV: this.buf.anchorUV,
        surface: this.sampler as FrostSurface,
        seedAtAnchor: this.seedAtAnchor,
      });
    }
    this.field.commit(nn);
    this.stats.instances = nn;
    this.stats.evalMs = performance.now() - t0;
  }

  /**
   * Libère le lecteur (lot 6.3f) : champ de gouttes retiré, matériau et géométrie d'origine rendus au maillage, textures
   * libérées. Un nouveau lecteur peut ensuite prendre le même maillage sans rien hériter de celui-ci. Une préparation
   * du givre en cours (`prepareFrost`) s'arrête sans toucher au maillage. Un second appel ne fait rien.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.ownsField) { this.host.remove(this.field); this.field.dispose(); }
    if (this.ownsWet) { this.wet?.restore(); this.disposeWetTexture?.(); }
    else if (this.disposeMask) this.wet?.setMask(null);
    this.disposeMask?.();
    releaseFrostGeometry(this.host, this);
  }
}
