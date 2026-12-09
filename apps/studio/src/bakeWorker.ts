// Bake de boucle hors du fil principal (PLAN §6.1) : le proxy est reconstruit ici depuis le maillage brut.
import { buildProxy, type DropParams } from '@drop-sweat/core';
import { bakeLoop, SkinPose, type SkinPoseData } from '@drop-sweat/bake';

export interface BakeRequest {
  positions: Float32Array; indices: Uint32Array | null; uvs: Float32Array | null;
  /** masque d'émission par sommet (étape 4.1) ; null = partout */
  mask: Float32Array | null;
  params: DropParams; wetRes: number; metersPerUV: number;
  /** support animé (étape 4.2) : matrices d'os du clip et poids par sommet source ; null = support statique */
  pose: SkinPoseData | null;
  /** canal d'UV du maillage de rendu qui porte `uvs` (étape 4.3) */
  uvChannel: 0 | 1;
}

self.onmessage = (e: MessageEvent<BakeRequest>) => {
  const r = e.data;
  try {
    const px = buildProxy({ positions: r.positions, indices: r.indices ?? undefined, uvs: r.uvs ?? undefined, mask: r.mask ?? undefined });
    const { bytes, report } = bakeLoop(px, r.params, {
      wetRes: r.wetRes, metersPerUV: r.metersPerUV, uvChannel: r.uvChannel,
      ...(r.pose ? { pose: new SkinPose(r.pose, px) } : {}),
      onProgress: (msg) => self.postMessage({ kind: 'progress', msg }),
    });
    self.postMessage({ kind: 'done', report, bytes }, { transfer: [bytes.buffer] });
  } catch (err) {
    self.postMessage({ kind: 'error', msg: String((err as Error)?.stack ?? err) });
  }
};
