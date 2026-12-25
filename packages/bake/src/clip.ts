/**
 * Échantillonnage d'un clip glTF en matrices d'os (étape 4.4), commun au Studio (pistes lues par le GLTFLoader de
 * three) et au bake en ligne de commande (pistes lues par gltf-transform) : mêmes données d'entrée, même calcul,
 * mêmes matrices au bit près, donc le même fichier `.dsweat` pour un support animé dans les deux outils.
 *
 * Interpolations glTF : STEP, LINEAR (slerp des rotations par le plus court chemin) et CUBICSPLINE (Hermite, sorties
 * rangées tangente d'entrée, valeur, tangente de sortie) ; temps borné aux clés extrêmes. Matrice d'un os :
 * `monde(os) · inverse de liaison(os)`, liaison du maillage à l'identité (comme le GLTFLoader de three) ; le monde
 * d'un nœud est le produit des matrices locales TRS de ses ancêtres.
 */
import type { SkinPoseData } from './pose.ts';

export type ClipPath = 'translation' | 'rotation' | 'scale';
export type ClipInterpolation = 'STEP' | 'LINEAR' | 'CUBICSPLINE';

export interface ClipTrack {
  /** indice du nœud animé dans `SkinRig.nodes` */
  node: number;
  path: ClipPath;
  times: ArrayLike<number>;
  values: ArrayLike<number>;
  interpolation: ClipInterpolation;
}

export interface RigNode {
  /** indice du parent dans `SkinRig.nodes`, −1 à la racine de la scène */
  parent: number;
  /** TRS de repos (local) */
  translation: ArrayLike<number>;
  rotation: ArrayLike<number>;
  scale: ArrayLike<number>;
}

export interface SkinRig {
  nodes: RigNode[];
  /** os de la peau, dans l'ordre des indices JOINTS_n */
  joints: number[];
  /** `joints.length × 16`, colonnes ; null = identité */
  inverseBindMatrices: ArrayLike<number> | null;
}

/** Valeur d'une piste à l'instant t (`out` : 3 ou 4 composantes). */
export function evalClipTrack(tr: ClipTrack, t: number, out: number[]): void {
  const T = tr.times, V = tr.values, k = tr.path === 'rotation' ? 4 : 3, n = T.length, cubic = tr.interpolation === 'CUBICSPLINE';
  const stride = cubic ? 3 * k : k, off = cubic ? k : 0;
  const val = (i: number, j: number) => V[i * stride + off + j];
  if (n === 1 || t <= T[0]) { for (let j = 0; j < k; j++) out[j] = val(0, j); }
  else if (t >= T[n - 1]) { for (let j = 0; j < k; j++) out[j] = val(n - 1, j); }
  else {
    // recherche dichotomique de la clé encadrante : T[i] ≤ t < T[i + 1]
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
    const i = lo, dt = T[i + 1] - T[i], f = (t - T[i]) / dt;
    if (tr.interpolation === 'STEP') { for (let j = 0; j < k; j++) out[j] = val(i, j); }
    else if (cubic) {
      const f2 = f * f, f3 = f2 * f;
      const h00 = 2 * f3 - 3 * f2 + 1, h10 = f3 - 2 * f2 + f, h01 = -2 * f3 + 3 * f2, h11 = f3 - f2;
      for (let j = 0; j < k; j++) {
        const m0 = V[i * stride + 2 * k + j] * dt, m1 = V[(i + 1) * stride + j] * dt;
        out[j] = h00 * val(i, j) + h10 * m0 + h01 * val(i + 1, j) + h11 * m1;
      }
    } else if (k === 4) {
      // slerp par le plus court chemin
      let c = val(i, 0) * val(i + 1, 0) + val(i, 1) * val(i + 1, 1) + val(i, 2) * val(i + 1, 2) + val(i, 3) * val(i + 1, 3);
      const dir = c >= 0 ? 1 : -1;
      c *= dir;
      let s0 = 1 - f, s1 = f;
      const sq = 1 - c * c;
      if (sq > Number.EPSILON) { const sn = Math.sqrt(sq), len = Math.atan2(sn, c); s0 = Math.sin(s0 * len) / sn; s1 = Math.sin(s1 * len) / sn; }
      for (let j = 0; j < 4; j++) out[j] = val(i, j) * s0 + val(i + 1, j) * s1 * dir;
    } else {
      for (let j = 0; j < k; j++) out[j] = val(i, j) + (val(i + 1, j) - val(i, j)) * f;
    }
  }
  if (k === 4) { const l = Math.hypot(out[0], out[1], out[2], out[3]) || 1; for (let j = 0; j < 4; j++) out[j] /= l; }
}

/** matrice (colonnes) translation · rotation · échelle */
function compose(t: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>, o: Float64Array): void {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2, sx = s[0], sy = s[1], sz = s[2];
  o[0] = (1 - (yy + zz)) * sx; o[1] = (xy + wz) * sx; o[2] = (xz - wy) * sx; o[3] = 0;
  o[4] = (xy - wz) * sy; o[5] = (1 - (xx + zz)) * sy; o[6] = (yz + wx) * sy; o[7] = 0;
  o[8] = (xz + wy) * sz; o[9] = (yz - wx) * sz; o[10] = (1 - (xx + yy)) * sz; o[11] = 0;
  o[12] = t[0]; o[13] = t[1]; o[14] = t[2]; o[15] = 1;
}

/** o = a · b (colonnes) ; `o` distinct de `a` et `b` */
function mul(a: ArrayLike<number>, b: ArrayLike<number>, o: Float64Array): void {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
}

export interface ClipSampling {
  name: string;
  /** durée du clip (s) : dernière clé de toutes ses pistes, poids de morphose compris */
  duration: number;
  /** par sommet source : 4 indices d'os et 4 poids */
  joints: SkinPoseData['joints'];
  weights: Float32Array;
  /** cadence minimale (Hz) ; défaut 60 */
  rate?: number;
}

/**
 * Matrices d'os du clip : S = ⌈durée × rate⌉ + 1 échantillons régulièrement espacés de 0 à la fin du clip (le dernier
 * à 10 µs de la fin, comme le Studio l'a toujours fait avec l'AnimationMixer qui reboucle à la durée exacte).
 */
export function sampleClipPose(rig: SkinRig, tracks: ClipTrack[], c: ClipSampling): SkinPoseData | null {
  const dur = c.duration, rate = c.rate ?? 60, B = rig.joints.length, N = rig.nodes.length;
  if (!(dur > 0) || B === 0) return null;
  const S = Math.max(1, Math.ceil(dur * rate)) + 1;
  const mats = new Float32Array(S * B * 16);
  // TRS courant de chaque nœud (repos, remplacé par les pistes)
  const T = rig.nodes.map((n) => Array.from(n.translation)), R = rig.nodes.map((n) => Array.from(n.rotation)), Sc = rig.nodes.map((n) => Array.from(n.scale));
  const local = new Float64Array(16), world = Array.from({ length: N }, () => new Float64Array(16)), done = new Uint8Array(N);
  const m = new Float64Array(16), tmp = [0, 0, 0, 0];
  const worldOf = (i: number): Float64Array => {
    if (done[i]) return world[i];
    const p = rig.nodes[i].parent, up = p < 0 ? null : worldOf(p); // avant `compose` : le calcul du parent écrit aussi dans `local`
    compose(T[i], R[i], Sc[i], local);
    if (up) mul(up, local, world[i]); else world[i].set(local);
    done[i] = 1;
    return world[i];
  };
  const ibm = rig.inverseBindMatrices;
  for (let k = 0; k < S; k++) {
    const t = Math.min((k * dur) / (S - 1), dur - 1e-5);
    for (const tr of tracks) {
      evalClipTrack(tr, t, tmp);
      const dst = tr.path === 'translation' ? T[tr.node] : tr.path === 'rotation' ? R[tr.node] : Sc[tr.node];
      for (let j = 0; j < dst.length; j++) dst[j] = tmp[j];
    }
    done.fill(0);
    for (let j = 0; j < B; j++) {
      const w = worldOf(rig.joints[j]);
      if (ibm) mul(w, Array.prototype.slice.call(ibm, j * 16, j * 16 + 16), m); else m.set(w);
      mats.set(m, (k * B + j) * 16);
    }
  }
  return { name: c.name, duration: dur, sampleRate: (S - 1) / dur, boneCount: B, matrices: mats, joints: c.joints, weights: c.weights };
}
