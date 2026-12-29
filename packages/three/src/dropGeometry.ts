import { InstancedBufferGeometry, InstancedBufferAttribute, BufferAttribute, DynamicDrawUsage, Sphere, Vector3 } from 'three/webgpu';

/** Noms des 4 attributs d'instance (PLAN §5.1). Même ordre et même sens dans le lecteur UE. */
export const INSTANCE_ATTRS = ['iPosRadius', 'iNormalStretch', 'iDirPend', 'iMisc'] as const;
export type InstanceAttrName = (typeof INSTANCE_ATTRS)[number];

const RINGS = 6, SECTORS = 24;
/** premier indice et nombre d'indices de chaque liste de triangles */
export const COARSE_RANGE = { start: 0, count: 2 * RINGS * SECTORS } as const; // (2 × 6 / 2) × (24 / 3) × 6
export const FINE_RANGE = { start: COARSE_RANGE.count, count: 12 * RINGS * SECTORS } as const;

/**
 * Dôme unité paramétré : attribut `aDome = (cos az, sin az, s)`.
 * s ∈ [0, 1] : calotte, de l'apex (0) au bord (1) ; s ∈ ]1, 2] : disque de base (posée)
 * ou hémisphère inférieure (goutte en vol). La forme réelle est calculée dans le shader.
 *
 * Deux listes de triangles sur les mêmes sommets (lot 7.3c), choisies par `drawRange` : `COARSE_RANGE` (3 anneaux,
 * 8 secteurs) puis `FINE_RANGE` (6 anneaux, 24 secteurs), pour les gouttes assez grosses à l'écran.
 */
export function createDropGeometry(maxInstances: number): InstancedBufferGeometry {
  const rings = RINGS, sectors = SECTORS;
  const rowsTop = rings; // anneaux de 0 à 1
  const rowsBottom = rings; // anneaux de 1 à 2
  const rows = rowsTop + rowsBottom + 1;
  const cols = sectors + 1;
  const dome = new Float32Array(rows * cols * 3);
  const dummy = new Float32Array(rows * cols * 3);
  let k = 0;
  for (let r = 0; r < rows; r++) {
    const s = r <= rowsTop ? r / rowsTop : 1 + (r - rowsTop) / rowsBottom;
    for (let c = 0; c < cols; c++) {
      const az = (c / sectors) * Math.PI * 2;
      dome[k] = Math.cos(az);
      dome[k + 1] = Math.sin(az);
      dome[k + 2] = s;
      dummy[k + 2] = 1;
      k += 3;
    }
  }
  const idx: number[] = [];
  for (const [dr, dc] of [[2, 3], [1, 1]]) for (let r = 0; r < rows - 1; r += dr) {
    for (let c = 0; c < sectors; c += dc) {
      const a = r * cols + c, b = a + dc, d = a + dr * cols, e = d + dc;
      // orientation : face extérieure vers +z au sommet (sens trigonométrique vu de l'extérieur)
      idx.push(a, d, b, b, d, e);
    }
  }
  const g = new InstancedBufferGeometry();
  g.setIndex(idx);
  g.setAttribute('position', new BufferAttribute(dummy, 3));
  g.setAttribute('normal', new BufferAttribute(dummy.slice(), 3));
  g.setAttribute('aDome', new BufferAttribute(dome, 3));
  for (const name of INSTANCE_ATTRS) {
    const attr = new InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
    attr.setUsage(DynamicDrawUsage);
    g.setAttribute(name, attr);
  }
  g.instanceCount = 0;
  g.boundingSphere = new Sphere(new Vector3(), 1e6);
  return g;
}
