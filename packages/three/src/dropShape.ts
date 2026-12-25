/**
 * Forme d'une goutte selon sa taille (PLAN §13.1, contrat `docs/SHAPE.md`) : référence CPU du vertex shader des
 * gouttes (`dropMaterial.ts`), reproduite à l'identique en HLSL dans le plugin Unreal. Sans dépendance à three.
 *
 * Repère local de la goutte : x = T (direction du mouvement), y = B = N × T, z = N (normale du support).
 * La gravité est donnée dans ce repère, en unités de g (|g| = 1 sur Terre au repos ; le mode live y ajoute l'inertie).
 */

/** longueur capillaire de l'eau, m (√(γ/ρg) à 20 °C) */
export const WATER_CAPILLARY_LENGTH = 2.7e-3;

export interface DropShapeParams {
  /** angle de contact moyen, radians */
  contactAngle: number;
  /** longueur capillaire, m */
  capillaryLength: number;
  /** force de l'affaissement sur pente (1 = eau) */
  sag: number;
}

export interface DropShapeInstance {
  /** rayon de contact × fondu, m */
  a: number;
  /** graine de forme, 0..1 */
  seed: number;
  /** étirement (≥ 1) */
  stretch: number;
  /** facteur pendant, 0..1 */
  pend: number;
  /** asymétrie avant / arrière des gouttes en glisse */
  asym: number;
  falling: boolean;
  /** gravité dans le repère local (T, B, N), en unités de g */
  gT: number;
  gB: number;
  gN: number;
}

/** Grandeurs par goutte, communes à tous les sommets (le shader les recalcule par sommet). */
export interface DropShapeConsts {
  theta: number;
  R: number;
  /** hauteur de la calotte avant aplatissement */
  h0: number;
  /** hauteur après aplatissement */
  h1: number;
  /** part de hauteur perdue, 0..1 */
  loss: number;
  /** rayon vers lequel le profil est élargi (a, ou l'équateur R si θ > 90°) */
  rhoMax: number;
  /** 1 / hauteur de flaque, pondéré par la gravité qui plaque la goutte (m⁻¹) */
  c: number;
  /** cisaillement d'affaissement (sans dimension) et sa direction dans le plan */
  k: number;
  dx: number;
  dy: number;
  /** allongement pendant le long de la normale (surplomb) et retombée le long de la pente (bord), × hauteur */
  eN: number;
  eT: number;
  /** part de la glisse dessinée, 0..1 : sous un surplomb en pente, seulement si la goutte descend */
  glide: number;
}

const flat = (z: number, c: number) => {
  const q = z * c, q2 = q * q;
  return Math.pow(1 + q2 * q2, -0.25);
};

export function dropShapeConsts(inst: DropShapeInstance, p: DropShapeParams): DropShapeConsts {
  const theta = Math.min(3.0, Math.max(0.05, p.contactAngle * (1 + (inst.seed - 0.5) * 0.25)));
  const a = Math.max(inst.a, 1e-7);
  const sinT = Math.sin(theta), cosT = Math.cos(theta);
  const R = a / sinT;
  const h0 = R * (1 - cosT);
  const gn = Math.max(0, -inst.gN);
  const hp = 2 * p.capillaryLength * Math.sin(theta / 2);
  const c = gn / hp;
  const Fa = flat(h0, c);
  const h1 = h0 * Fa;
  const loss = 1 - Fa;
  const rhoMax = theta <= Math.PI / 2 ? a : R;
  // affaissement : cisaillement le long de la pente, proportionnel au nombre de Bond, apex à 0,35 a au plus
  const st = Math.hypot(inst.gT, inst.gB);
  const bo = (a / p.capillaryLength) ** 2;
  // pendante : l'allongement suit la gravité, pas la normale (sous un plafond, les deux se confondent)
  const gl = Math.max(Math.hypot(st, inst.gN), 1e-9);
  const e = (1.2 * inst.pend) / gl;
  const eN = e * Math.max(0, inst.gN), eT = e * st;
  // retenue au bord d'un surplomb, une goutte oscille en travers de la pente : elle ne traîne pas de queue
  const sat = (v: number) => Math.min(1, Math.max(0, v));
  const hF = h1 * (1 + eN);
  const k = Math.min(0.5 * p.sag * bo * st, (0.35 * a) / Math.max(hF, 1e-9));
  const inv = st > 1e-9 ? 1 / st : 0;
  const glide = 1 - sat((2 * inst.gN) / gl) * sat((3 * st) / gl) * (1 - sat(1.5 * inst.gT * inv));
  return { theta, R, h0, h1, loss, rhoMax, c, k, dx: inst.gT * inv, dy: inst.gB * inv, eN, eT, glide };
}

/**
 * Point du dôme unité (`aDome = (cos az, sin az, s)`, voir `createDropGeometry`) déformé, et sa normale, dans le
 * repère local (T, B, N). Renvoie aussi `rim` (0 à l'apex, 1 à l'angle de contact) pour le bord sombre.
 */
export function dropShapePoint(ca: number, sa: number, s: number, inst: DropShapeInstance, p: DropShapeParams,
  outPos: number[], outNormal: number[], k_: DropShapeConsts = dropShapeConsts(inst, p)): number {
  const a = Math.max(inst.a, 1e-7);
  const ey = 1 + (inst.seed - 0.5) * 0.12;
  let x: number, y: number, z: number, nx: number, ny: number, nz: number, rim: number;
  if (inst.falling) {
    // en vol : sphère de même rayon, étirée le long de z (direction de la vitesse)
    const phi = s * Math.PI * 0.5;
    const rho = a * Math.sin(phi);
    x = rho * ca; y = rho * sa * ey; z = a * Math.cos(phi) * inst.stretch;
    nx = Math.sin(phi) * ca; ny = (Math.sin(phi) * sa) / ey; nz = Math.cos(phi) / inst.stretch;
    rim = 0.5;
  } else {
    const { theta, R, h1, loss, rhoMax, c } = k_;
    const cosT = Math.cos(theta);
    let rho: number, zz: number, nr: number, nzp: number;
    if (s <= 1) {
      // calotte de rayon R, aplatie : z → z·F(z), anneaux tirés vers rhoMax (sommet plat de flaque)
      const phi = s * theta;
      const rho0 = R * Math.sin(phi), z0 = R * (Math.cos(phi) - cosT);
      const drho0 = R * Math.cos(phi) * theta, dz0 = -R * Math.sin(phi) * theta;
      const F = flat(z0, c);
      const m = Math.sin(Math.PI * s), dm = Math.PI * Math.cos(Math.PI * s);
      rho = rho0 + (rhoMax - rho0) * loss * m;
      zz = z0 * F;
      const drho = drho0 * (1 - loss * m) + (rhoMax - rho0) * loss * dm;
      const dz = F ** 5 * dz0;
      const l = Math.hypot(drho, dz) || 1;
      nr = -dz / l; nzp = drho / l;
    } else {
      // disque de base
      rho = a * (2 - s); zz = 0; nr = 0; nzp = -1;
    }
    rim = s <= 1 ? Math.min(1, Math.max(0, 1 - (nzp - cosT) / Math.max(1 - cosT, 1e-4))) : 1;
    x = rho * ca; y = rho * sa * ey;
    nx = nr * ca; ny = (nr * sa) / ey; nz = nzp;
    // glisse : arrière allongé et resserré en coin au-delà d'un étirement de 1,3
    const back = x < 0;
    const { k, dx, dy, eN, eT, glide } = k_;
    const stretch = 1 + (inst.stretch - 1) * glide;
    const sx = back ? stretch : 1;
    const corner = back ? Math.min(0.7, Math.max(0, (stretch - 1.3) / 0.9)) * Math.pow(Math.min(1, -x / a), 1.5) : 0;
    x *= sx; y *= 1 - corner;
    nx /= sx; ny /= Math.max(1 - corner, 0.05);
    // hauteur basculée vers l'avant, pendante : allongement et col
    const tilt = Math.max(0.2, 1 + (inst.asym * glide * (x / sx)) / a);
    const sz = (1 + eN) * tilt;
    const neck = 1 - (0.25 * inst.pend * zz) / Math.max(h1, 1e-9);
    x *= neck; y *= neck; z = zz * sz;
    nx /= neck; ny /= neck; nz /= sz;
    // affaissement et retombée : x_d += k·z + eT·zz²/h1 le long de la pente (normale : n_z −= dérivée × (d·n))
    const q = (eT * zz) / Math.max(h1, 1e-9);
    const shift = k * z + q * zz, slope = k + (2 * q) / sz;
    x += dx * shift; y += dy * shift;
    nz -= slope * (dx * nx + dy * ny);
  }
  const l = Math.hypot(nx, ny, nz) || 1;
  outPos[0] = x; outPos[1] = y; outPos[2] = z;
  outNormal[0] = nx / l; outNormal[1] = ny / l; outNormal[2] = nz / l;
  return rim;
}
