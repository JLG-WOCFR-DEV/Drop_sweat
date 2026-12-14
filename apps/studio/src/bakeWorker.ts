// Bake de boucle hors du fil principal (PLAN §6.1) : le proxy est reconstruit ici depuis le maillage brut.
import { buildProxy, type DropParams } from '@drop-sweat/core';
import { bakeLoop, SkinPose, type SkinPoseData } from '@drop-sweat/bake';
import { initSimWasm, WasmDropSim } from '@drop-sweat/sim-wasm';

export interface BakeRequest {
  /** identifiant de révision (6.1a) : permet d'ignorer une réponse tardive après annulation ou changement d'entrées */
  id: number;
  positions: Float32Array; indices: Uint32Array | null; uvs: Float32Array | null;
  /** masque d'émission par sommet (étape 4.1) ; null = partout */
  mask: Float32Array | null;
  params: DropParams; wetRes: number; metersPerUV: number;
  /** support animé (étape 4.2) : matrices d'os du clip et poids par sommet source ; null = support statique */
  pose: SkinPoseData | null;
  /** canal d'UV du maillage de rendu qui porte `uvs` (étape 4.3) */
  uvChannel: 0 | 1;
  /** force une erreur contrôlée (recette Playwright 6.1a) */
  forceError?: string;
}

/** solveur Rust compilé en WebAssembly (étape 4.6, même fichier au bit près) ; repli sur TypeScript s'il ne charge pas */
let wasm: Promise<string | null> | null = null;

self.onmessage = async (e: MessageEvent<BakeRequest>) => {
  const r = e.data;
  try {
    if (r.forceError) throw new Error(r.forceError);
    wasm ??= initSimWasm().then(() => null, (err) => String((err as Error)?.message ?? err));
    const wasmError = await wasm;
    self.postMessage({ id: r.id, kind: 'progress', msg: wasmError ? `solveur TypeScript (WebAssembly indisponible : ${wasmError})` : 'solveur Rust (WebAssembly)' });
    const px = buildProxy({ positions: r.positions, indices: r.indices ?? undefined, uvs: r.uvs ?? undefined, mask: r.mask ?? undefined });
    const { bytes, report } = bakeLoop(px, r.params, {
      wetRes: r.wetRes, metersPerUV: r.metersPerUV, uvChannel: r.uvChannel,
      ...(r.pose ? { pose: new SkinPose(r.pose, px) } : {}),
      ...(wasmError ? {} : { createSim: (p, q) => new WasmDropSim(p, q) }),
      onProgress: (msg) => self.postMessage({ id: r.id, kind: 'progress', msg }),
    });
    self.postMessage({ id: r.id, kind: 'done', report, bytes, engine: wasmError ? 'ts' : 'wasm' }, { transfer: [bytes.buffer] });
  } catch (err) {
    self.postMessage({ id: r.id, kind: 'error', msg: String((err as Error)?.stack ?? err) });
  }
};
