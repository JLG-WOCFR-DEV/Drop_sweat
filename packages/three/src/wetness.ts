import { DataTexture, FloatType, UnsignedByteType, RGBAFormat, RedFormat, NearestFilter, LinearFilter, ClampToEdgeWrapping, NoColorSpace, MeshPhysicalNodeMaterial, type Texture, type Mesh, type Material } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
// Les typages TSL de @types/three r187 rejettent des combinaisons valides à l'exécution :
// on les désactive ici, les shaders sont vérifiés par les captures.
const TSL: any = TSLTyped;
const {
  Fn, uniform, float, vec2, vec3, ivec2, texture, uv, floor, fract, mix, clamp, max, min, saturate,
  materialColor, materialRoughness, materialClearcoat, materialClearcoatRoughness, normalView, positionView, faceDirection, hash, smoothstep, length, step,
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

export interface WetnessOptions {
  uvChannel?: 0 | 1;
  /** facteur d'assombrissement de l'albédo mouillé */
  darken?: number;
  /** 0 métal, ~0.3 peau, 1 pierre/tissu */
  porosity?: number;
  wetRoughness?: number;
  /** relief des traînées (unités de hauteur arbitraires du bump) */
  filmHeight?: number;
  dryTime?: number;
  /** mètres par unité d'UV (métadonnées de l'atlas) : convertit les tailles physiques en UV */
  metersPerUV?: number;
  /** micro-condensation procédurale : part des cellules de 1 mm occupées (0 = désactivée) */
  microDensity?: number;
  /** rayon des micro-gouttes, mm (min, max) */
  microRadius?: [number, number];
  /** temps de repousse après le passage d'une goutte, s */
  regrowTime?: number;
}

/**
 * Modifie le matériau d'un maillage pour l'assombrir, le lisser et lui donner un relief selon l'humidité.
 * Renvoie les uniformes à piloter (temps, intensité, séchage…).
 */
export function applyWetness(mesh: Mesh, source: WetSource, opts: WetnessOptions = {}) {
  const base = mesh.material as Material;
  let mat: MeshPhysicalNodeMaterial;
  if ((base as any).isMeshPhysicalNodeMaterial) mat = base as MeshPhysicalNodeMaterial;
  else {
    mat = new MeshPhysicalNodeMaterial();
    // recopie des propriétés communes (MeshStandardMaterial / MeshPhysicalMaterial / NodeMaterial)
    const src = base as any;
    for (const k of ['color', 'map', 'roughness', 'roughnessMap', 'metalness', 'metalnessMap', 'normalMap', 'normalScale', 'aoMap', 'aoMapIntensity', 'emissive', 'emissiveMap', 'emissiveIntensity', 'envMapIntensity', 'side', 'vertexColors', 'clearcoat', 'sheen', 'sheenColor', 'sheenRoughness']) {
      if (src[k] === undefined) continue;
      const v = src[k];
      (mat as any)[k] = v && typeof v.clone === 'function' && !v.isTexture ? v.clone() : v;
    }
    mesh.material = mat;
  }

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
    wetRoughness: uniform(opts.wetRoughness ?? 0.08),
    filmHeight: uniform(opts.filmHeight ?? 1),
    metersPerUV: uniform(opts.metersPerUV ?? 1),
    microDensity: uniform(opts.microDensity ?? 0),
    microRMin: uniform((opts.microRadius?.[0] ?? 0.1) * 1e-3),
    microRMax: uniform((opts.microRadius?.[1] ?? 0.4) * 1e-3),
    /** masque global de la micro-condensation (0..1) */
    microMask: uniform(1),
    regrowTime: uniform(opts.regrowTime ?? 6),
    /** diagnostic : 1 = affiche (humidité, hauteur du film, couverture micro) en RVB à la place du rendu */
    debugView: uniform(0),
    /** humidité constante (≥ 0) à la place de la carte, sans relief : niveau de détail lointain. −1 = carte */
    wetOverride: uniform(-1),
  };
  (u.size as any).value = { x: source.width, y: source.height };
  const wetTex = texture(source.texture);

  const uvNode = uv(opts.uvChannel ?? 0);
  // masque d'émission (bloc MASK, R8 filtré) : là où rien ne transpire, pas de micro-condensation. Blanc = partout.
  const maskTex = texture(whiteMask(), uvNode);

  /** humidité et ancienneté d'un texel */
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
    const since = min(t.b.greaterThan(0).select(age1, 1e6), t.a.greaterThan(0).select(age2, 1e6));
    return vec2(max(w1, w2), since);
  });

  const wetSample = Fn(() => {
    const p = uvNode.mul(u.size).sub(0.5);
    const i0 = floor(p), f = fract(p);
    const maxI = u.size.sub(1);
    const x0 = clamp(i0.x, 0, maxI.x).toInt(), y0 = clamp(i0.y, 0, maxI.y).toInt();
    const x1 = clamp(i0.x.add(1), 0, maxI.x).toInt(), y1 = clamp(i0.y.add(1), 0, maxI.y).toInt();
    const a = texelWet(x0, y0), b = texelWet(x1, y0), c = texelWet(x0, y1), d = texelWet(x1, y1);
    const w = mix(mix(a.x, b.x, f.x), mix(c.x, d.x, f.x), f.y);
    // relief : poids quintiques (dérivée continue d'un texel à l'autre). Avec les poids linéaires, la pente de la
    // hauteur est constante par texel et le reflet du relief apparaît en blocs.
    const g = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10));
    const wh = mix(mix(a.x, b.x, g.x), mix(c.x, d.x, g.x), g.y);
    const since = min(min(a.y, b.y), min(c.y, d.y));
    const k = u.intensity.mul(float(1).sub(u.dryness));
    const ov = u.wetOverride.greaterThanEqual(0);
    return vec3(ov.select(u.wetOverride, w).mul(k), since, ov.select(float(0), wh).mul(k));
  });

  const ws = wetSample().toVar('dsWet');
  const wet = ws.x;
  const wetH = ws.z;

  const baseColor = (mat.colorNode as any) ?? materialColor;
  const baseRough = (mat.roughnessNode as any) ?? materialRoughness;
  mat.colorNode = baseColor.mul(mix(float(1), u.darken, wet.mul(u.porosity)));
  // le film d'eau ajoute un vernis lisse, sans effacer celui du matériau hôte
  const baseCoat = (mat.clearcoatNode as any) ?? materialClearcoat;
  const baseCoatRough = (mat.clearcoatRoughnessNode as any) ?? materialClearcoatRoughness;
  mat.clearcoatNode = max(baseCoat, wet.mul(0.4));
  mat.clearcoatRoughnessNode = mix(baseCoatRough, float(0.05), wet);

  // micro-condensation (PLAN §5.3.4) : une goutte au plus par cellule de 1 mm, cellules hachées en espace UV.
  // Rayon 0,1 à 0,4 mm ; présence = intensité × masque × saturate(sinceWet / regrowTime) : une goutte qui
  // passe les efface, elles repoussent ensuite. Renvoie (hauteur en mètres, couverture 0..1).
  const MICRO_CELL = 1e-3;
  const micro = Fn(() => {
    const q = uvNode.mul(u.metersPerUV.div(MICRO_CELL)); // en cellules de 1 mm
    const cell = floor(q);
    const h0 = hash(cell.x.mul(157.1).add(cell.y.mul(311.7)));
    const h1 = hash(cell.x.mul(91.3).add(cell.y.mul(47.9)).add(7.0));
    const h2 = hash(cell.x.mul(13.7).add(cell.y.mul(171.3)).add(3.3));
    const h3 = hash(cell.x.mul(53.9).add(cell.y.mul(29.1)).add(11.0));
    const rM = mix(u.microRMin, u.microRMax, h2.mul(h2)); // plus de petites que de grosses
    const rC = rM.div(MICRO_CELL); // rayon en cellules (≤ 0,4)
    const center = vec2(h0, h1).mul(float(1).sub(rC.mul(2))).add(rC);
    const d = length(fract(q).sub(center)).div(rC);
    const present = step(h3, u.microDensity)
      .mul(saturate(ws.y.div(u.regrowTime))).mul(u.intensity).mul(float(1).sub(u.dryness)).mul(u.microMask).mul(maskTex.r);
    const dome = saturate(float(1).sub(d.mul(d))).mul(present);
    // calotte d'angle de contact ~60° : hauteur au centre ≈ 0,58 r
    return vec2(dome.mul(rM).mul(0.58), smoothstep(0, 0.15, dome));
  });
  const mc = micro().toVar('dsMicro');
  mat.roughnessNode = mix(mix(baseRough, u.wetRoughness, wet), float(0.03), mc.y);

  const baseNormal = mat.normalNode;
  const height = wetH.mul(u.filmHeight).mul(0.002).add(mc.x);
  const perturbed = Fn(() => {
    const dH = vec2(height.dFdx(), height.dFdy());
    const vSigmaX = positionView.dFdx().normalize();
    const vSigmaY = positionView.dFdy().normalize();
    const vN = (baseNormal as any) ?? normalView;
    const R1 = vSigmaY.cross(vN), R2 = vN.cross(vSigmaX);
    const fDet = vSigmaX.dot(R1).mul(faceDirection);
    const vGrad = fDet.sign().mul(dH.x.mul(R1).add(dH.y.mul(R2)));
    return fDet.abs().mul(vN).sub(vGrad).normalize();
  });
  mat.normalNode = perturbed();
  const dbg = u.debugView.greaterThan(0.5);
  mat.colorNode = dbg.select(vec3(0), mat.colorNode as any);
  mat.emissiveNode = dbg.select(vec3(wet, wetH, mc.y), (mat.emissiveNode as any) ?? vec3(0));
  mat.needsUpdate = true;
  void vec3; void step;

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
