import { DataTexture, Vector2, FloatType, UnsignedByteType, RGBAFormat, RedFormat, NearestFilter, LinearFilter, ClampToEdgeWrapping, NoColorSpace, MeshPhysicalNodeMaterial, type Texture, type Mesh, type Material } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { uvStretchOf } from '@drop-sweat/bake';
// Les typages TSL de @types/three r187 rejettent des combinaisons valides à l'exécution :
// on les désactive ici, les shaders sont vérifiés par les captures.
const TSL: any = TSLTyped;
const {
  Fn, If, uniform, float, vec2, vec3, vec4, pow, ivec2, uint, uvec2, uvec4, dot, texture, uv, floor, fract, mix, clamp, max, min, saturate,
  materialColor, materialRoughness, materialClearcoat, materialClearcoatRoughness, materialEmissive, materialNormal, positionView, faceDirection, hash, smoothstep, step,
  attribute, positionLocal, positionWorld, cameraPosition, normalize, mx_noise_float,
} = TSL;

/**
 * Source d'humidité (PLAN §5.4) : par texel, deux passages (instant, force).
 * Texture RGBA : R = t1, G = t2 (instants, en secondes après × timeDecode), B = force1, A = force2.
 * - live : Float32, timeDecode = 1, loop = 0
 * - fichier : RGBA8 normalisé, timeDecode = T, loop = T
 */
export interface WetSource {
  texture: Texture;
  width: number;
  height: number;
  /** multiplie R, G pour obtenir des secondes */
  timeDecode: number;
  /** durée de boucle (s), 0 = pas de boucle */
  loop: number;
}

export function createLiveWetTexture(size: number): { source: WetSource; data: Float32Array; texture: DataTexture } {
  const data = new Float32Array(size * size * 4);
  for (let i = 0; i < size * size; i++) { data[i * 4] = -1e6; data[i * 4 + 1] = -1e6; }
  const tex = new DataTexture(data, size, size, RGBAFormat, FloatType);
  tex.minFilter = tex.magFilter = NearestFilter;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return { source: { texture: tex, width: size, height: size, timeDecode: 1, loop: 0 }, data, texture: tex };
}

/**
 * Réglages des deux horloges de la carte (lot 6.4b). Un passage laisse un film brillant, sec en `dryTime`, et de l'eau
 * absorbée, partie en `dryTime × absorb` : la pierre perd son éclat bien avant de s'éclaircir.
 */
export interface WetClockOptions {
  dryTime: number;
  /** durée de boucle (s), 0 = pas de boucle */
  loop: number;
  /** durée de l'absorption relative à celle du film ; sous 1, traité comme 1 */
  absorb: number;
}

/**
 * Référence du calcul par texel, portée à l'identique dans le shader TSL ci-dessous et dans `Wetness` de
 * DropSweatMaterialCode.h. `texel` : (t1, t2, force1, force2), instants en secondes. L'âge est pris modulo la boucle :
 * au-delà de sa durée, allonger l'absorption ne fait que relever son minimum (pour un support toujours humide,
 * `absorbMin`).
 */
export function wetClocks(texel: ArrayLike<number>, time: number, o: WetClockOptions): { film: number; absorbed: number } {
  const slow = o.dryTime * Math.max(o.absorb, 1);
  let film = 0, absorbed = 0;
  for (let k = 0; k < 2; k++) {
    let age = time - texel[k];
    if (o.loop > 0) age -= o.loop * Math.floor(age / o.loop);
    film = Math.max(film, texel[k + 2] * Math.min(1, Math.max(0, 1 - age / o.dryTime)));
    absorbed = Math.max(absorbed, texel[k + 2] * Math.min(1, Math.max(0, 1 - age / slow)));
  }
  return { film, absorbed };
}

/**
 * Facteur de l'eau absorbée quand le jeu sèche le support (`dryness`) : retardé comme l'absorption elle-même, pour que
 * le film parte d'abord. Vaut 0 à `dryness = 1` ; à `absorb = 1`, c'est le facteur du film, `intensity × (1 − dryness)`.
 */
export function absorbedStrength(intensity: number, dryness: number, absorb: number): number {
  return intensity * Math.min(1, Math.max(0, (1 - dryness) * Math.max(absorb, 1)));
}

/**
 * Eau absorbée moyenne quand la carte est remplacée par l'humidité moyenne `wetMean` (niveau de détail 2) : rapport des
 * moyennes des deux horloges sur la boucle, exact pour un seul passage par texel.
 */
export function absorbedMean(wetMean: number, o: WetClockOptions): number {
  if (!(o.loop > 0)) return wetMean;
  const mean = (d: number) => (d <= 1 ? d / 2 : 1 - 1 / (2 * d));
  const d = o.dryTime / o.loop;
  return Math.min(1, wetMean * (mean(d * Math.max(o.absorb, 1)) / mean(d)));
}

/** Matières du support : points de départ à passer dans `wetness` (`{ ...HOST_MATERIALS.limestone }`). */
export const HOST_MATERIALS = {
  /** pierre calcaire : boit, reste sombre longtemps, brille peu */
  limestone: { porosity: 0.85, darken: 0.55, absorb: 4, filmCoat: 0.15 },
  /** enduit : boit encore plus, presque pas de film */
  plaster: { porosity: 0.9, darken: 0.6, absorb: 6, filmCoat: 0.05 },
  /** peau : n'absorbe presque rien, le film fait l'effet */
  skin: { porosity: 0.1, darken: 0.8, absorb: 1, filmCoat: 0.6 },
  /** feuille cireuse : film seul, l'eau reste en gouttes */
  waxyLeaf: { porosity: 0.12, darken: 0.6, absorb: 1, filmCoat: 0.4 },
} as const satisfies Record<string, WetnessOptions>;
export type HostMaterialName = keyof typeof HOST_MATERIALS;

export interface WetnessOptions {
  uvChannel?: 0 | 1;
  /** facteur d'assombrissement de l'albédo mouillé */
  darken?: number;
  /** 0 métal, ~0.3 peau, 1 pierre/tissu */
  porosity?: number;
  /** durée de l'eau absorbée (assombrissement) relative à celle du film : 1 = même durée, 4 = pierre calcaire */
  absorb?: number;
  /** plancher de l'eau absorbée, 0..1 : support constamment humide */
  absorbMin?: number;
  /** vernis ajouté par le film à pleine humidité, 0..1 */
  filmCoat?: number;
  wetRoughness?: number;
  /** relief des traînées : 1 = film de 0,2 mm au plus mouillé */
  filmHeight?: number;
  dryTime?: number;
  /** mètres par unité d'UV (métadonnées de l'atlas) : convertit les tailles physiques en UV */
  metersPerUV?: number;
  /** étirement des UV selon U et V, en multiples de `metersPerUV` (défaut : calculé sur le maillage ; [1, 1] = UV carrées) */
  uvStretch?: [number, number];
  /** buée : part des cellules occupées par une gouttelette (0 = aucune ; au-delà de 0,3, voile entre les gouttelettes) */
  microDensity?: number;
  /** temps de repousse après le passage d'une goutte, s */
  regrowTime?: number;
  /** quantité de buée (0..1), multiplie `microDensity` */
  condensation?: number;
  /** échelle des gouttelettes de buée */
  fogScale?: number;
  /** force du voile */
  fogVeil?: number;
}

/** étirement des UV du maillage dans le canal de la carte ; [1, 1] sans UV */
function meshUVStretch(mesh: Mesh, channel: number, metersPerUV: number): [number, number] {
  const g = mesh.geometry, p = g.getAttribute('position'), t = g.getAttribute(channel ? `uv${channel}` : 'uv');
  if (!p || !t) return [1, 1];
  const P = new Float32Array(p.count * 3), U = new Float32Array(t.count * 2);
  for (let i = 0; i < p.count; i++) { P[i * 3] = p.getX(i); P[i * 3 + 1] = p.getY(i); P[i * 3 + 2] = p.getZ(i); }
  for (let i = 0; i < t.count; i++) { U[i * 2] = t.getX(i); U[i * 2 + 1] = t.getY(i); }
  return uvStretchOf(P, g.index?.array, U, metersPerUV);
}

/** propriétés d'identité, jamais recopiées ; `reflectivity` : sens différent selon le matériau source (indice optique ici) */
const NOT_COPIED = new Set(['uuid', 'name', 'type', 'version', 'userData', 'defines', 'reflectivity']);

/**
 * Recopie dans un matériau à nœuds tout ce que les deux matériaux ont en commun (transparence, découpe, relief, vernis,
 * nœuds…) : l'humidité ne doit rien changer d'autre à l'aspect de l'hôte. Les textures restent partagées.
 */
function copyMaterial(from: any, to: any): void {
  for (const own of Object.keys(from)) {
    // champs privés à accesseur public (`_alphaTest`, `_transmission`…) : passer par l'accesseur
    const k = own.startsWith('_') ? own.slice(1) : own;
    if (NOT_COPIED.has(k) || /^is[A-Z]/.test(k) || !(k in to)) continue;
    const v = from[k];
    if (v === undefined || typeof v === 'function') continue;
    to[k] = Array.isArray(v) ? v.slice() : v && typeof v.clone === 'function' && !v.isTexture && !v.isNode ? v.clone() : v;
  }
}

/**
 * Modifie le matériau d'un maillage pour l'assombrir, le lisser et lui donner un relief selon l'humidité.
 * Renvoie les uniformes à piloter (temps, intensité, séchage…), et `restore()` qui rend au maillage son matériau
 * d'origine (ou, pour un matériau à nœuds modifié sur place, ses nœuds d'origine).
 */
export function applyWetness(mesh: Mesh, source: WetSource, opts: WetnessOptions = {}) {
  if (Array.isArray(mesh.material)) throw new Error('applyWetness : maillage à plusieurs matériaux, à séparer en un maillage par matériau');
  const base = mesh.material as Material;
  let mat: MeshPhysicalNodeMaterial;
  if ((base as any).isMeshPhysicalNodeMaterial) mat = base as MeshPhysicalNodeMaterial;
  else {
    mat = new MeshPhysicalNodeMaterial();
    copyMaterial(base, mat);
    mesh.material = mat;
  }
  // nœuds d'origine : un matériau à nœuds modifié sur place les retrouve à `restore()`
  const created = mat !== base;
  const savedNodes = {
    colorNode: mat.colorNode, roughnessNode: mat.roughnessNode, clearcoatNode: mat.clearcoatNode,
    clearcoatRoughnessNode: mat.clearcoatRoughnessNode, normalNode: mat.normalNode, emissiveNode: mat.emissiveNode,
  };

  const u = {
    time: uniform(0),
    intensity: uniform(1),
    dryness: uniform(0),
    dryTime: uniform(opts.dryTime ?? 8),
    loop: uniform(source.loop),
    timeDecode: uniform(source.timeDecode),
    size: uniform(vec2(source.width, source.height) as any),
    darken: uniform(opts.darken ?? 0.6),
    porosity: uniform(opts.porosity ?? 0.5),
    /** durée de l'absorption relative à celle du film (≥ 1) */
    absorb: uniform(opts.absorb ?? 1),
    /** plancher de l'eau absorbée 0..1, pilotable par le jeu (pierre qui ne sèche pas entre deux averses) */
    absorbMin: uniform(opts.absorbMin ?? 0),
    /** vernis du film à pleine humidité */
    filmCoat: uniform(opts.filmCoat ?? 0.4),
    wetRoughness: uniform(opts.wetRoughness ?? 0.08),
    filmHeight: uniform(opts.filmHeight ?? 1),
    metersPerUV: uniform(opts.metersPerUV ?? 1),
    /** étirement des UV par axe : garde rondes les gouttelettes de buée */
    uvStretch: uniform(new Vector2(...(opts.uvStretch ?? meshUVStretch(mesh, opts.uvChannel ?? 0, opts.metersPerUV ?? 1)))),
    microDensity: uniform(opts.microDensity ?? 0),
    /** niveau de détail : 0 retire les gouttelettes de buée (le voile reste) */
    microMask: uniform(1),
    /** temps de formation de la buée (gouttelettes à pleine taille), s */
    regrowTime: uniform(opts.regrowTime ?? 6),
    /** quantité de buée 0..1, pilotable par le jeu (canette sortie du frigo : 0 → 1) */
    condensation: uniform(opts.condensation ?? 1),
    /** âge de la buée sur tout le support, s (remettre à 0 à son apparition ; grand = établie) */
    fogAge: uniform(1e6),
    /** échelle des gouttelettes de buée (1 = 0,25 / 0,6 / 1,4 mm) */
    fogScale: uniform(opts.fogScale ?? 1),
    /** givre 0..1, pilotable par le jeu (PLAN §13.4) */
    frost: uniform(0),
    /** force du voile entre les gouttelettes */
    fogVeil: uniform(opts.fogVeil ?? 1),
    /** diagnostic, en RVB à la place du rendu : 1 = (humidité, voile de buée, givre) ; 2 = (film, eau absorbée, 0) */
    debugView: uniform(0),
    /** humidité constante (≥ 0) à la place de la carte, sans relief : niveau de détail lointain. −1 = carte */
    wetOverride: uniform(-1),
  };
  (u.size as any).value = { x: source.width, y: source.height };
  const wetTex = texture(source.texture);

  const uvNode = uv(opts.uvChannel ?? 0);
  // masque d'émission (bloc MASK, R8 filtré) : là où rien ne transpire, pas de micro-condensation. Blanc = partout.
  const maskTex = texture(whiteMask(), uvNode);

  // jamais plus courte que le film ; mêmes formules que wetClocks, absorbedStrength et absorbedMean
  const absorb = max(u.absorb, 1);

  /** film, ancienneté et eau absorbée d'un texel */
  const texelWet = Fn(([ix, iy]: any[]) => {
    const t = wetTex.load(ivec2(ix, iy));
    const t1 = t.r.mul(u.timeDecode), t2 = t.g.mul(u.timeDecode);
    const age1 = u.time.sub(t1).toVar(), age2 = u.time.sub(t2).toVar();
    // en boucle : âge modulo T (toujours ≥ 0)
    const looped = u.loop.greaterThan(0);
    age1.assign(looped.select(age1.sub(u.loop.mul(floor(age1.div(u.loop)))), age1));
    age2.assign(looped.select(age2.sub(u.loop.mul(floor(age2.div(u.loop)))), age2));
    const w1 = t.b.mul(saturate(float(1).sub(age1.div(u.dryTime))));
    const w2 = t.a.mul(saturate(float(1).sub(age2.div(u.dryTime))));
    const slow = u.dryTime.mul(absorb);
    const a1 = t.b.mul(saturate(float(1).sub(age1.div(slow))));
    const a2 = t.a.mul(saturate(float(1).sub(age2.div(slow))));
    const since = min(t.b.greaterThan(0).select(age1, 1e6), t.a.greaterThan(0).select(age2, 1e6));
    return vec3(max(w1, w2), since, max(a1, a2));
  });

  // Sorties anticipées (lot 6.5e) : humidité, buée et givre ne sont calculés que s'ils servent. Les conditions ne
  // dépendent que d'uniformes, donc tous les pixels prennent la même branche et les dérivées restent valides.
  const wetOn = u.intensity.mul(float(1).sub(u.dryness)).greaterThan(0);
  const fogOn = u.microDensity.mul(u.condensation).mul(u.intensity).mul(float(1).sub(u.dryness)).greaterThan(0);
  const frostOn = u.frost.greaterThan(0);

  const wetSample = Fn(() => {
    const out = vec3(0).toVar();
    If(wetOn, () => {
      const p = uvNode.mul(u.size).sub(0.5);
      const i0 = floor(p), f = fract(p);
      const maxI = u.size.sub(1);
      const x0 = clamp(i0.x, 0, maxI.x).toInt(), y0 = clamp(i0.y, 0, maxI.y).toInt();
      const x1 = clamp(i0.x.add(1), 0, maxI.x).toInt(), y1 = clamp(i0.y.add(1), 0, maxI.y).toInt();
      // variables, pas expressions : `select` plus bas construit ses choix dans un bloc et recalculerait les quatre lectures
      const a = texelWet(x0, y0).toVar(), b = texelWet(x1, y0).toVar(), c = texelWet(x0, y1).toVar(), d = texelWet(x1, y1).toVar();
      const w = mix(mix(a.x, b.x, f.x), mix(c.x, d.x, f.x), f.y);
      const wa = mix(mix(a.z, b.z, f.x), mix(c.z, d.z, f.x), f.y);
      const g = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10));
      // ancienneté : bornée à quelques temps de repousse puis interpolée (bords de traînée lisses pour la buée) ;
      // au-delà de la borne, la buée est de toute façon établie
      const cap = u.regrowTime.mul(4);
      const since = mix(mix(min(a.y, cap), min(b.y, cap), g.x), mix(min(c.y, cap), min(d.y, cap), g.x), g.y);
      const k = u.intensity.mul(float(1).sub(u.dryness));
      const ov = u.wetOverride.greaterThanEqual(0);
      const mean = (x: any) => x.lessThanEqual(1).select(x.mul(0.5), float(1).sub(float(0.5).div(x)));
      const dl = u.dryTime.div(max(u.loop, 1e-3));
      const far = u.loop.greaterThan(0).select(min(u.wetOverride.mul(mean(dl.mul(absorb)).div(mean(dl))), 1), u.wetOverride);
      const kAbs = u.intensity.mul(saturate(float(1).sub(u.dryness).mul(absorb)));
      out.assign(vec3(ov.select(u.wetOverride, w).mul(k), since, max(ov.select(far, wa), u.absorbMin).mul(kAbs)));
    });
    return out;
  });

  const ws = wetSample().toVar('dsWet');
  const wet = ws.x;
  const absorbed = ws.z;

  // Pente du film (lot 7.3a), en mètres par pixel selon x et y : B-spline quadratique sur 9 texels, dérivée exacte. Une
  // interpolation sur 4 texels laissait voir la carte : bords en escalier. Sous un texel par pixel, la pente est moyennée.
  const filmSlope = Fn(() => {
    const out = vec2(0).toVar();
    const p = uvNode.mul(u.size).toVar();
    const px = p.dFdx().toVar(), py = p.dFdy().toVar();
    If(wetOn.and(u.wetOverride.lessThan(0)).and(u.filmHeight.greaterThan(0)), () => {
      const c = floor(p).toVar(), f = p.sub(c).sub(0.5).toVar(), maxI = u.size.sub(1);
      const lo = float(0.5).sub(f).toVar(), hi = float(0.5).add(f).toVar();
      const w = [lo.mul(lo).mul(0.5).toVar(), float(0.75).sub(f.mul(f)).toVar(), hi.mul(hi).mul(0.5).toVar()], dw = [lo.negate(), f.mul(-2), hi];
      const g = vec2(0).toVar();
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
        const i = clamp(c.add(vec2(x - 1, y - 1)), vec2(0), maxI);
        g.addAssign(vec2(dw[x].x.mul(w[y].y), w[x].x.mul(dw[y].y)).mul(texelWet(i.x.toInt(), i.y.toInt()).x));
      }
      const fade = max(dot(px, px), dot(py, py)).sqrt().max(1);
      out.assign(vec2(dot(g, px), dot(g, py)).mul(u.filmHeight.mul(2e-4).mul(u.intensity).mul(float(1).sub(u.dryness))).div(fade));
    });
    return out;
  });

  // l'alpha de la couleur (texture à découpe : feuillage, grillage) est remis à la fin, le reste du calcul est en RVB
  const baseRGBA = vec4((mat.colorNode as any) ?? materialColor);
  const baseColor = baseRGBA.rgb;
  const baseRough = (mat.roughnessNode as any) ?? materialRoughness;
  mat.colorNode = baseColor.mul(mix(float(1), u.darken, absorbed.mul(u.porosity)));
  // le film d'eau ajoute un vernis lisse, sans effacer celui du matériau hôte
  const baseCoat = (mat.clearcoatNode as any) ?? materialClearcoat;
  const baseCoatRough = (mat.clearcoatRoughnessNode as any) ?? materialClearcoatRoughness;
  mat.clearcoatNode = max(baseCoat, wet.mul(u.filmCoat));
  mat.clearcoatRoughnessNode = mix(baseCoatRough, float(0.05), wet);

  // Condensation (PLAN §13.3, remplace la micro-condensation du §5.3.4) : buée de figures de souffle en trois octaves de
  // cellules hachées en espace UV (0,25, 0,6 et 1,4 mm × fogScale), une gouttelette au plus par cellule, placée n'importe où
  // dans la cellule : un centre tenu loin des bords laissait voir la grille (lot 6.4e). Âge de la buée
  // = min(fogAge, temps depuis le dernier passage) : une goutte qui passe balaie la buée, qui se reforme d'abord en voile
  // puis en gouttelettes qui grossissent (∝ √ de l'âge, puis les octaves plus grosses apparaissent, comme les fusions),
  // sur `regrowTime`. Les grosses gouttelettes chassent les petites autour d'elles (zone sèche). Sous ~2 pixels par
  // cellule, l'octave fond dans le voile (niveau de détail). Renvoie (hauteur en m, couverture, bord, voile).
  const OCT = [
    { cell: 1.4e-3, dens: 0.45, r: 0.34, t0: 0.55, t1: 1.0 },
    { cell: 0.6e-3, dens: 0.75, r: 0.36, t0: 0.2, t1: 0.75 },
    { cell: 0.25e-3, dens: 0.8, r: 0.38, t0: 0.0, t1: 0.4 },
  ];
  // finalisation de MurmurHash3 (domaine public), comme `Mix` d'Unreal : hachage entier, donc mêmes gouttelettes partout
  const mix32 = Fn(([p]: [any]) => {
    const v = p.toVar();
    v.assign(v.bitXor(v.shiftRight(uint(16))).mul(uint(0x85ebca6b)));
    v.assign(v.bitXor(v.shiftRight(uint(13))).mul(uint(0xc2b2ae35)));
    return v.bitXor(v.shiftRight(uint(16)));
  }).setLayout({ name: 'dsMix32', type: 'uint', inputs: [{ name: 'p', type: 'uint' }] });
  const KX = 0x9e3779b1, KY = 0x5f356495; // impairs : une graine par cellule
  const micro = Fn(() => {
    const wetAge = ws.y.toVar(); // lu avant la condition : construit dedans, `ws` serait recalculé après
    const out = vec4(0).toVar();
    If(fogOn, () => {
      const age = min(u.fogAge, wetAge);
      const T = u.regrowTime.max(1e-3);
      const pres = u.condensation.mul(u.intensity).mul(float(1).sub(u.dryness)).mul(maskTex.r).toVar();
      const height = float(0).toVar(), cover = float(0).toVar(), rim = float(0).toVar(), unresolved = float(0).toVar();
      const free = float(1).toVar(); // part non chassée par une gouttelette plus grosse
      // position en mètres ÷ fogScale, et taille du pixel dans la même unité
      const m = uvNode.mul(u.metersPerUV.div(u.fogScale)).mul(u.uvStretch).toVar();
      const mx = m.dFdx().toVar(), my = m.dFdy().toVar(), pixel = max(dot(mx, mx), dot(my, my)).sqrt().toVar();
      for (const [i, o] of OCT.entries()) {
        const q = m.div(o.cell).toVar();
        const g = saturate(age.sub(T.mul(o.t0)).div(T.mul(o.t1 - o.t0))).sqrt().toVar();
        // les 4 cellules les plus proches suffisent : 1,3 r reste sous une demi-cellule
        const corner = floor(q.sub(0.5)).toVar();
        const local = q.sub(corner).toVar(), dens = u.microDensity.mul(o.dens).toVar();
        // par ivec2 : u32(f32 < 0) sature à 0 en WGSL/GLSL, rendant la buée périodique sur UV < 0 (lot 7.2a)
        const id = uvec2(ivec2(corner)).toVar();
        const seed = id.x.mul(uint(KX)).add(id.y.mul(uint(KY))).add(uint(i + 1)).toVar();
        const d2 = float(1e6).toVar(), dome = float(0).toVar(), area = float(0).toVar(); // d2 : (distance / rayon)²
        for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          // un octet chacun : centre x et y, rayon, présence
          const h = mix32(seed.add(uint((x * KX + y * KY) >>> 0))).toVar();
          const b = vec4(uvec4(h, h.shiftRight(uint(8)), h.shiftRight(uint(16)), h.shiftRight(uint(24))).bitAnd(uvec4(255))).add(0.5).div(256).toVar();
          const rC = b.z.mul(o.r * 0.55).add(o.r * 0.45).mul(g).toVar(); // rayon en cellules
          const r2 = rC.mul(rC).mul(step(b.w, dens)).toVar(); // 0 : pas de gouttelette
          const v = local.sub(vec2(x, y)).sub(b.xy).toVar();
          const e2 = dot(v, v).div(r2.max(1e-8)).toVar();
          d2.assign(min(d2, e2));
          dome.assign(max(dome, saturate(float(1).sub(e2)).mul(rC)));
          area.addAssign(r2.mul(3.14 / 4));
        }
        const d = d2.sqrt().toVar();
        const present = pres.mul(free).toVar();
        // cellules par pixel : sous ~2 pixels par cellule, la gouttelette n'est plus résolue
        const vis = float(1).sub(smoothstep(0.12, 0.3, pixel.div(o.cell))).mul(u.microMask);
        const inside = step(d, 1).mul(present);
        // calotte d'angle de contact ~70° : hauteur ≈ 0,7 r. Sous ~10 pixels par cellule, pas de relief : il scintillerait
        const bump = float(1).sub(smoothstep(0.04, 0.1, pixel.div(o.cell))).mul(vis);
        height.assign(max(height, dome.mul(present).mul(bump).mul(u.fogScale.mul(o.cell)).mul(0.7)));
        cover.assign(max(cover, inside.mul(vis)));
        rim.assign(max(rim, inside.mul(vis).mul(smoothstep(0.5, 1.0, d))));
        unresolved.assign(unresolved.add(present.mul(float(1).sub(vis)).mul(area)));
        // zone sèche autour de la gouttelette : les octaves plus petites n'y naissent pas
        free.assign(free.mul(float(1).sub(present.mul(step(d, 1.3)))));
      }
      // voile : gouttelettes sous le pixel ; se forme en ~0,15 T après le passage d'une goutte
      // (buée dense seulement : la sueur, clairsemée, n'a pas de voile)
      const veil = pres.mul(smoothstep(0.2, 0.5, u.microDensity)).mul(saturate(age.div(T.mul(0.15)))).mul(float(0.55).add(unresolved.mul(0.6)).min(1)).mul(float(1).sub(cover)).mul(u.fogVeil);
      out.assign(vec4(height, cover, rim, veil));
    });
    return out;
  });
  const mc = micro().toVar('dsMicro');
  const veil = mc.w;
  mat.roughnessNode = mix(mix(mix(baseRough, u.wetRoughness, wet), float(0.55), veil), float(0.03), mc.y);
  // voile : albédo éclairci (diffusion des gouttelettes), vernis éteint ; gouttelettes : bord sombre, cœur clair
  mat.colorNode = mix(mat.colorNode as any, vec3(0.62, 0.64, 0.66), veil.mul(0.32)).mul(mix(float(1), mix(float(1.18), float(0.5), mc.z), mc.y));
  mat.clearcoatNode = (mat.clearcoatNode as any).mul(float(1).sub(veil.mul(0.85)));

  // Givre (PLAN §13.4) : une zone gèle quand `frost` dépasse son seuil (attribut `dsFrost`, voir frostSeed ; 0,5 sans
  // attribut). Bord du front et cristaux en plumes par bruit « en crête » multi-échelle en espace objet ; épaisseur
  // croissante après le passage du front ; la buée gèle en grains blancs ; les traînées mouillées gèlent en verglas
  // (lisse et clair) ; scintillement de facettes selon la direction de vue.
  const seedNode = mesh.geometry.getAttribute('dsFrost') ? attribute('dsFrost', 'float') : float(0.5);
  const fr = Fn(() => {
    const film = wet.toVar(); // lu avant la condition, comme dans `micro`
    const out = vec4(0).toVar();
    If(frostOn, () => {
      const p = positionLocal;
      const r1 = float(1).sub(mx_noise_float(p.mul(520)).abs());
      const r2 = float(1).sub(mx_noise_float(p.mul(1500).add(7.1)).abs());
      const plume = pow(r1, 3).mul(0.6).add(pow(r2, 4).mul(0.4));
      const low = mx_noise_float(p.mul(160).add(3.3));
      const q = u.frost.sub(seedNode).add(low.mul(0.03)).add(plume.sub(0.5).mul(0.05));
      const cov = smoothstep(0, 0.04, q);
      const thick = saturate(u.frost.sub(seedNode).div(0.35));
      // couverture partielle en plumes : les crêtes du bruit d'abord, puis un voile texturé quand le givre épaissit ;
      // épais, il reste ajouré (20 à 80 % selon les plumes et des plaques centimétriques, le support transparaît) ;
      // franges plus blanches près des arêtes (seuil bas)
      const patch = smoothstep(-0.4, 0.5, low);
      const full = smoothstep(0.15, 0.75, plume).mul(0.55).add(patch.mul(0.3)).add(smoothstep(0.35, 0.1, seedNode).mul(0.25));
      const density = cov.mul(mix(smoothstep(0.35, 0.8, plume.add(thick.mul(0.45))).mul(thick.mul(0.6).add(0.4)), saturate(full), smoothstep(0.6, 1, thick)));
      out.assign(vec4(density.mul(float(1).sub(film.mul(0.6))), cov, plume, cov.mul(film)));
    });
    return out;
  });
  const fz = fr().toVar('dsFrostV');
  const frostAmt = fz.x, frozen = fz.y, glaze = fz.w;
  // scintillement : une facette sur ~70 par cellule de 0,3 mm s'allume pour une direction de vue donnée
  const sparkCell = floor(positionLocal.mul(3000));
  const viewQ = floor(normalize(positionWorld.sub(cameraPosition)).mul(7));
  const sparkle = step(0.986, hash(sparkCell.x.mul(12.9).add(sparkCell.y.mul(78.2)).add(sparkCell.z.mul(37.7)).add(viewQ.x.mul(3.1)).add(viewQ.y.mul(5.7)).add(viewQ.z.mul(9.3)).toInt()));
  mat.colorNode = mix(mix(mat.colorNode as any, vec3(0.9, 0.93, 0.97), frozen.mul(mc.y).mul(0.3).mul(float(1).sub(frostAmt))), vec3(0.84, 0.88, 0.93), frostAmt.mul(0.7)).add(glaze.mul(0.06));
  mat.roughnessNode = mix(mix(mat.roughnessNode as any, float(0.75), frostAmt), float(0.06), glaze.mul(0.8));
  mat.clearcoatNode = max((mat.clearcoatNode as any).mul(float(1).sub(frostAmt)), glaze);
  const frostGlow = vec3(1.4, 1.45, 1.6).mul(sparkle).mul(frostAmt).mul(u.intensity);

  const baseNormal = mat.normalNode;
  // Relief (lot 7.3a) : pente réelle, hauteur et position en mètres (Mikkelsen, « Bump Mapping Unparametrized Surfaces on
  // the GPU »). `size` : pixel sur la surface, en mètres du maillage ; `scale` : échelle du support dans la scène.
  const perturbed = Fn(() => {
    const vSigmaX = positionView.dFdx().toVar(), vSigmaY = positionView.dFdy().toVar();
    const lx = positionLocal.dFdx(), ly = positionLocal.dFdy();
    const size2 = max(dot(lx, lx), dot(ly, ly)).max(1e-16).toVar();
    const scale = max(dot(vSigmaX, vSigmaX), dot(vSigmaY, vSigmaY)).div(size2).sqrt();
    // plumes du givre : relief en très gros plan seulement, au-delà il donne des blocs de 2 × 2 pixels qui scintillent
    const plumes = float(1).sub(smoothstep(3e-5, 8e-5, size2.sqrt()));
    const height = mc.x.add(frostAmt.mul(fz.z).mul(2.5e-4).mul(plumes)).toVar();
    // sous la buée revenue, plus de film
    const dH = vec2(height.dFdx(), height.dFdy()).add(filmSlope().mul(float(1).sub(max(mc.y, saturate(veil.mul(2)))))).mul(scale);
    // sans nœud de normale, celle du matériau, cartes de normales et de relief comprises
    const vN = (baseNormal as any) ?? materialNormal;
    const R1 = vSigmaY.cross(vN), R2 = vN.cross(vSigmaX);
    const fDet = vSigmaX.dot(R1).mul(faceDirection);
    const vGrad = fDet.sign().mul(dH.x.mul(R1).add(dH.y.mul(R2)));
    return fDet.abs().mul(vN).sub(vGrad).normalize();
  });
  mat.normalNode = perturbed();
  const dbg = u.debugView.greaterThan(0.5);
  // un facteur, pas un choix entre deux couleurs : `select` construit la couleur dans un bloc, et tout ce qu'elle calcule
  // (humidité, buée, givre) serait calculé une seconde fois pour la rugosité et la normale
  mat.colorNode = vec4((mat.colorNode as any).mul(dbg.select(float(0), float(1))), baseRGBA.a);
  mat.emissiveNode = dbg.select(u.debugView.greaterThan(1.5).select(vec3(wet, absorbed, 0), vec3(wet, mc.w, frostAmt)), ((mat.emissiveNode as any) ?? materialEmissive).add(frostGlow));
  mat.needsUpdate = true;

  return {
    material: mat,
    uniforms: u,
    setSource(s: WetSource) {
      wetTex.value = s.texture;
      u.timeDecode.value = s.timeDecode;
      u.loop.value = s.loop;
      (u.size as any).value = { x: s.width, y: s.height };
      mat.needsUpdate = true;
    },
    /** masque d'émission (texture R, voir `maskTextureFromImage`) ; `null` = partout */
    setMask(t: Texture | null) {
      maskTex.value = t ?? whiteMask();
    },
    /**
     * Retire l'humidité : matériau d'origine remis sur le maillage (la copie est libérée), ou nœuds d'origine remis
     * sur un matériau à nœuds. Sans cela, un nouveau lecteur sur le même maillage empilerait son humidité sur
     * l'ancienne, qui lirait encore une texture libérée.
     */
    restore() {
      if (created) {
        if (mesh.material === mat) mesh.material = base;
        mat.dispose();
      } else {
        Object.assign(mat, savedNodes);
        mat.needsUpdate = true;
      }
    },
  };
}

export function fakeWetTexture(size = 256): WetSource {
  const { source, data, texture } = createLiveWetTexture(size);
  // quelques traînées verticales factices (jalon 1.1)
  for (let k = 0; k < 40; k++) {
    const x0 = Math.floor(Math.random() * size);
    const len = Math.floor(size * (0.2 + Math.random() * 0.5));
    const y0 = Math.floor(Math.random() * (size - len));
    const born = -Math.random() * 6;
    for (let y = y0; y < y0 + len; y++) {
      const x = Math.round(x0 + Math.sin(y * 0.05 + k) * 3);
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx; if (xx < 0 || xx >= size) continue;
        const o = (y * size + xx) * 4;
        data[o] = born + (y - y0) * 0.01; data[o + 2] = 1;
      }
    }
  }
  texture.needsUpdate = true;
  return source;
}

/** Source live à partir d'un tableau RGBA float (rasteriseur) : R, G instants en secondes. */
export function wetSourceFromFloat(data: Float32Array, width: number, height: number): { source: WetSource; texture: DataTexture } {
  const tex = new DataTexture(data, width, height, RGBAFormat, FloatType);
  tex.minFilter = tex.magFilter = NearestFilter;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { source: { texture: tex, width, height, timeDecode: 1, loop: 0 }, texture: tex };
}

/**
 * Source « fichier » : bloc WETM d'un `.dsweat` (RGBA8, lignes de bas en haut, instants normalisés par la durée de
 * boucle, FORMAT.md). `loopSeconds` = META.loopDuration.
 */
export function wetSourceFromImage(data: Uint8Array, width: number, height: number, loopSeconds: number): { source: WetSource; texture: DataTexture } {
  const tex = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType);
  tex.colorSpace = NoColorSpace;
  tex.minFilter = tex.magFilter = NearestFilter;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { source: { texture: tex, width, height, timeDecode: loopSeconds, loop: loopSeconds }, texture: tex };
}

let white: DataTexture | null = null;
/** masque 1 × 1 plein : défaut quand le fichier n'a pas de bloc MASK */
function whiteMask(): DataTexture {
  if (!white) white = maskTextureFromImage(new Uint8Array([255]), 1, 1);
  return white;
}

/**
 * Masque d'émission d'un `.dsweat` (bloc MASK : R8, lignes de bas en haut, FORMAT.md), filtré bilinéairement comme
 * une carte de matériau. Sert aussi à l'aperçu live du Studio (données mises à jour en place, `needsUpdate`).
 */
export function maskTextureFromImage(data: Uint8Array, width: number, height: number): DataTexture {
  const tex = new DataTexture(data, width, height, RedFormat, UnsignedByteType);
  tex.colorSpace = NoColorSpace;
  tex.minFilter = tex.magFilter = LinearFilter;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}
