import { Mesh, InstancedBufferAttribute } from 'three/webgpu';
import { createDropGeometry, INSTANCE_ATTRS } from './dropGeometry.ts';
import { createDropMaterial, type DropMaterialOptions } from './dropMaterial.ts';

export type DropQuality = 'studio' | 'game';

export interface DropFieldOptions extends DropMaterialOptions {
  maxInstances?: number;
  quality?: DropQuality;
}

/**
 * Ensemble de gouttes instanciées, en un seul appel de dessin (PLAN §5.1).
 * À ajouter comme enfant du maillage support : les positions sont dans son repère.
 *
 * Remplir `posRadius`, `normalStretch`, `dirPend`, `misc` (4 floats par goutte),
 * puis appeler `commit(n)`.
 *
 * `commit` règle aussi `visible` : un champ vide n'est pas dessiné. Les gouttes lisent l'image déjà rendue
 * (une copie par rendu, commune à tous les champs), et sans cela le moteur la copierait même sans aucune goutte.
 * Pour masquer les gouttes, retirer le champ du maillage ou baisser `intensity` du lecteur.
 */
export class DropField extends Mesh {
  readonly maxInstances: number;
  readonly posRadius: Float32Array;
  readonly normalStretch: Float32Array;
  readonly dirPend: Float32Array;
  readonly misc: Float32Array;
  /** identifiant de goutte par instance (rempli par le live et le lecteur ; sert au maintien des gouttes gelées) */
  readonly ids: Uint32Array;
  declare material: ReturnType<typeof createDropMaterial>;

  constructor(opts: DropFieldOptions = {}) {
    const max = opts.maxInstances ?? 8192;
    const q = opts.quality ?? 'studio';
    const geo = q === 'studio' ? createDropGeometry(6, 14, max) : createDropGeometry(3, 8, max);
    super(geo, createDropMaterial(opts));
    this.maxInstances = max;
    this.frustumCulled = false;
    this.renderOrder = 2;
    const arr = (n: string) => (geo.getAttribute(n) as InstancedBufferAttribute).array as Float32Array;
    this.posRadius = arr('iPosRadius');
    this.normalStretch = arr('iNormalStretch');
    this.dirPend = arr('iDirPend');
    this.misc = arr('iMisc');
    this.ids = new Uint32Array(max);
  }

  get instanceCount(): number { return (this.geometry as any).instanceCount; }

  commit(n: number): void {
    const g = this.geometry as any;
    n = Math.min(n, this.maxInstances);
    g.instanceCount = n;
    this.visible = n > 0;
    for (const name of INSTANCE_ATTRS) {
      const a = g.getAttribute(name) as InstancedBufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(4, n * 4));
      a.needsUpdate = true;
    }
  }

  /** Écrit une goutte à l'indice i. */
  set(i: number, px: number, py: number, pz: number, radius: number, nx: number, ny: number, nz: number, stretch: number,
      dx: number, dy: number, dz: number, pend: number, fade: number, falling: number, seed: number, asym: number): void {
    const o = i * 4;
    const pr = this.posRadius, ns = this.normalStretch, dp = this.dirPend, m = this.misc;
    pr[o] = px; pr[o + 1] = py; pr[o + 2] = pz; pr[o + 3] = radius;
    ns[o] = nx; ns[o + 1] = ny; ns[o + 2] = nz; ns[o + 3] = stretch;
    dp[o] = dx; dp[o + 1] = dy; dp[o + 2] = dz; dp[o + 3] = pend;
    m[o] = fade; m[o + 1] = falling; m[o + 2] = seed; m[o + 3] = asym;
  }

  override dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
