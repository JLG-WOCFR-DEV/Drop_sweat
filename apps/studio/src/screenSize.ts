// Taille des gouttes à l'écran du jeu, avant d'exporter : même mesure que le choix du niveau de détail des deux lecteurs
// (`GetViewScale` du composant Unreal : champ horizontal, distance à la surface du support).
import { lodDefaults, nextLod } from '@drop-sweat/three';

export interface GameView {
  /** caméra → surface du support (m) */
  distance: number;
  /** champ horizontal (degrés), comme dans Unreal */
  fov: number;
  /** largeur de l'écran (px) */
  width: number;
  /** résolution interne (%), 100 sans mise à l'échelle ; DLSS Qualité = 66,7 */
  renderScale: number;
}

/** pixels d'écran par millimètre de support */
export function pxPerMm(v: GameView): number {
  return v.width / (2 * Math.max(1e-3, v.distance) * Math.tan((Math.min(170, Math.max(1, v.fov)) * Math.PI) / 360)) * 1e-3;
}

/** distance (m) d'une caméra de champ vertical `fovY` et de `height` pixels qui montre le support à la même échelle */
export function distanceForScale(px: number, fovY: number, height: number): number {
  return height / (2 * Math.tan((fovY * Math.PI) / 360) * px * 1e3);
}

/** niveau de détail choisi en arrivant de près, aux seuils par défaut */
export const levelAt = (px: number): number => nextLod(0, px, lodDefaults());

/** médiane et plus grand diamètre (mm) des `n` premières instances, `scale` : échelle du support */
export function dropDiameters(posRadius: Float32Array, n: number, scale = 1): { median: number; max: number } | null {
  if (n <= 0) return null;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = posRadius[i * 4 + 3] * 2e3 * scale;
  d.sort();
  return { median: d[n >> 1], max: d[n - 1] };
}

const fr = (v: number, digits = 1) => v.toFixed(digits).replace('.', ',');

/** bilan lisible : taille des gouttes, niveau de détail, et ce qu'on verra */
export function describeView(v: GameView, drops: { median: number; max: number } | null): string {
  const px = pxPerMm(v), level = levelAt(px), internal = v.renderScale / 100;
  const lines = [`1 mm = ${fr(px, 2)} px, niveau ${level}`];
  if (drops) {
    lines.push(`goutte médiane ${fr(drops.median)} mm : ${fr(drops.median * px)} px`, `plus grosse ${fr(drops.max)} mm : ${fr(drops.max * px)} px`);
    const seen = drops.max * px * internal;
    lines.push(level === 2 ? 'gouttes non dessinées, humidité seule'
      : seen < 1.5 ? 'gouttes à peine visibles : régler l\'humidité'
        : drops.median * px * internal < 3 ? 'grosses gouttes visibles, sans leur forme' : 'forme des gouttes visible');
  }
  return lines.join('\n');
}
