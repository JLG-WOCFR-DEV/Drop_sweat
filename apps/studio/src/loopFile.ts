// Fichier .dsweat ouvert dans le Studio : nature du fichier déposé, et accord avec le support affiché.
import type { DsweatMeta } from '@drop-sweat/format';

export type DroppedKind = 'project' | 'model' | 'loop' | 'unknown';

export function kindOfFile(name: string): DroppedKind {
  if (/\.(glb|gltf)$/i.test(name)) return 'model';
  // Chrome numérote les doubles avant la dernière extension : « corniche.dsproj (1).json »
  if (/\.dsproj(\s*\(\d+\))?(\.json)?$/i.test(name)) return 'project';
  if (/\.dsweat$/i.test(name)) return 'loop';
  return 'unknown';
}

const cm = (v: number) => (v * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 });

/**
 * Une boucle suit le proxy sur lequel elle a été bakée. Renvoie une phrase si le support affiché n'a pas la même boîte
 * englobante (5 % de sa diagonale près), null si elles s'accordent. Positions en mètres, repère du maillage.
 */
export function supportMismatch(mesh: DsweatMeta['mesh'], min: ArrayLike<number>, max: ArrayLike<number>): string | null {
  const size = [0, 1, 2].map((k) => max[k] - min[k]), want = [0, 1, 2].map((k) => mesh.bboxMax[k] - mesh.bboxMin[k]);
  const tol = 0.05 * Math.max(Math.hypot(size[0], size[1], size[2]), Math.hypot(want[0], want[1], want[2]));
  let off = 0;
  for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(min[k] - mesh.bboxMin[k]), Math.abs(max[k] - mesh.bboxMax[k]));
  if (!(off > tol)) return null;
  const dims = (s: number[]) => s.map(cm).join(' × ') + ' cm';
  return dims(size) === dims(want)
    ? `la boucle a été calculée sur un support placé autrement (écart de ${cm(off)} cm)`
    : `la boucle a été calculée sur un support de ${dims(want)}, celui-ci mesure ${dims(size)}`;
}
