/**
 * Supports animés pendant le bake (étape 4.2). Une source de pose donne, pour un instant du clip, les positions
 * déformées des sommets du proxy (repère objet, mètres). `bakeLoop` la lit avant chaque tick et la passe à
 * `DropSim.setPose` : la marche reste faite dans la géométrie de repos, seule la gravité est projetée dans le repère
 * déformé de chaque triangle (PLAN §4.2).
 *
 * Calage sur la boucle : le clip est joué `cycles` fois par période de forçage, `cycles = max(1, round(T / durée))`.
 * L'instant du clip est tiré de la phase du tick dans la période, `((tick mod P) / P · cycles) mod 1 · durée` : la
 * pose est ainsi exactement périodique de période P ticks (la boucle peut converger), même quand la durée du clip
 * ne tombe pas sur un nombre entier de ticks. Le léger étirement du temps du clip (T / (cycles · durée)) est écrit
 * dans le rapport ; il est nul quand la durée de boucle est un multiple de la durée du clip.
 */
import type { Proxy } from '@drop-sweat/core';

export interface PoseSource {
  /** nom du clip (métadonnée) */
  readonly name: string;
  /** durée du clip (s) */
  readonly duration: number;
  /** positions déformées des sommets du proxy à l'instant `t` du clip (0 ≤ t < durée), 3 par sommet */
  sample(t: number, out: Float32Array): void;
}

/** Calage d'un clip sur une période de forçage de `P` ticks. */
export interface PoseTiming { cycles: number; stretch: number }

export function poseTiming(duration: number, loopDuration: number): PoseTiming {
  const cycles = Math.max(1, Math.round(loopDuration / duration));
  return { cycles, stretch: loopDuration / (cycles * duration) };
}

/** Instant du clip au tick `tick` (début du pas `tick → tick + 1`). */
export function poseTimeAt(tick: number, P: number, cycles: number, duration: number): number {
  const ph = ((tick % P) / P) * cycles;
  return (ph - Math.floor(ph)) * duration;
}

/**
 * Skinning linéaire (LBS, quatre influences au plus) des sommets du proxy, échantillonné sur le clip.
 *
 * Les matrices sont exprimées dans le repère objet du support : pour l'os `j` à l'échantillon `s`,
 * `M = bindMatrixInverse · monde(os) · inverse de liaison(os) · bindMatrix` (même composition que
 * `SkinnedMesh.applyBoneTransform` de three, et que le skinning d'un moteur). Entre deux échantillons, les matrices
 * sont interpolées linéairement : à 60 Hz ou plus, l'écart à une interpolation de rotations est sous le dixième de
 * millimètre pour les mouvements d'un personnage.
 */
export interface SkinPoseData {
  name: string;
  duration: number;
  /** cadence des échantillons (Hz) ; échantillon k à l'instant k / sampleRate, le dernier à la durée du clip */
  sampleRate: number;
  boneCount: number;
  /** `samples × boneCount × 16`, colonnes (convention three / glTF) */
  matrices: Float32Array;
  /** par sommet SOURCE : 4 indices d'os et 4 poids */
  joints: Uint16Array | Uint8Array | Uint32Array;
  weights: Float32Array;
}

export class SkinPose implements PoseSource {
  readonly name: string;
  readonly duration: number;
  readonly samples: number;
  private readonly d: SkinPoseData;
  private readonly rest: Float32Array;
  private readonly j: Uint32Array;
  private readonly w: Float32Array;
  private readonly m: Float64Array;

  /** `px` : proxy construit à partir des mêmes sommets source (repos = `px.pos`). */
  constructor(data: SkinPoseData, px: Proxy) {
    this.d = data;
    this.name = data.name;
    this.duration = data.duration;
    this.samples = Math.floor(data.matrices.length / (16 * data.boneCount));
    if (this.samples < 1) throw new Error('SkinPose : aucun échantillon de matrices');
    const n = px.nVerts;
    this.rest = Float32Array.from(px.pos);
    this.j = new Uint32Array(n * 4);
    this.w = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      const s = px.proxyToSource[v];
      let sum = 0;
      for (let k = 0; k < 4; k++) { this.j[v * 4 + k] = data.joints[s * 4 + k]; sum += data.weights[s * 4 + k]; }
      // poids normalisés (glTF les veut de somme 1 ; un export imprécis ne doit pas déformer le support)
      for (let k = 0; k < 4; k++) this.w[v * 4 + k] = sum > 0 ? data.weights[s * 4 + k] / sum : k === 0 ? 1 : 0;
      for (let k = 0; k < 4; k++) if (this.j[v * 4 + k] >= data.boneCount && this.w[v * 4 + k] !== 0) throw new Error(`SkinPose : os ${this.j[v * 4 + k]} hors du squelette (${data.boneCount})`);
    }
    this.m = new Float64Array(data.boneCount * 16);
  }

  sample(t: number, out: Float32Array): void {
    const d = this.d, B = d.boneCount, M = this.m, src = d.matrices;
    // échantillons encadrants (temps borné au clip)
    let x = Math.min(Math.max(t, 0), d.duration) * d.sampleRate;
    if (x > this.samples - 1) x = this.samples - 1;
    const k0 = Math.floor(x), k1 = Math.min(this.samples - 1, k0 + 1), f = x - k0;
    const o0 = k0 * B * 16, o1 = k1 * B * 16;
    for (let i = 0; i < B * 16; i++) M[i] = src[o0 + i] + (src[o1 + i] - src[o0 + i]) * f;
    const R = this.rest, J = this.j, W = this.w, n = R.length / 3;
    for (let v = 0; v < n; v++) {
      const px = R[v * 3], py = R[v * 3 + 1], pz = R[v * 3 + 2];
      let x0 = 0, y0 = 0, z0 = 0;
      for (let k = 0; k < 4; k++) {
        const w = W[v * 4 + k];
        if (w === 0) continue;
        const b = J[v * 4 + k] * 16;
        x0 += w * (M[b] * px + M[b + 4] * py + M[b + 8] * pz + M[b + 12]);
        y0 += w * (M[b + 1] * px + M[b + 5] * py + M[b + 9] * pz + M[b + 13]);
        z0 += w * (M[b + 2] * px + M[b + 6] * py + M[b + 10] * pz + M[b + 14]);
      }
      out[v * 3] = x0; out[v * 3 + 1] = y0; out[v * 3 + 2] = z0;
    }
  }
}
