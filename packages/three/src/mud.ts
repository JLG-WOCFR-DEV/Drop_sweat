import { Color, MeshPhysicalNodeMaterial, NoColorSpace, RepeatWrapping, LinearMipmapLinearFilter, LinearFilter, type Material, type Mesh, type Texture } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { copyMaterial } from './hostMaterial.ts';
// typages TSL désactivés comme dans wetness.ts
const TSL: any = TSLTyped;
const {
  Fn, If, uniform, float, vec2, vec3, uint, uvec2, ivec2, dot, texture, uv, floor, mix, max, pow, saturate, select, smoothstep, varying,
  materialColor, materialRoughness, materialMetalness, materialClearcoat, materialNormal, positionView, positionGeometry, normalGeometry, normalView, faceDirection,
} = TSL;

/** épaisseur pour le vert de la carte à 255, en mètres ; le vert suit la racine de l'épaisseur */
const THICKNESS = 3e-3;
/** épaisseur qui cache les deux tiers du support, en mètres : l'eau sale teinte, une motte cache tout */
const OPAQUE = 1.2e-4;
/** côté de la carte, en texels */
const SIZE = 1024;

export interface MudOptions {
  /** part de la surface salie, 0..1 */
  mud?: number;
  /** séchage, 0 (fraîche) à 1 (sèche et craquelée) */
  dryness?: number;
  /** côté de la carte sur l'objet, en mètres : 0,5 = taille réelle des taches */
  scale?: number;
  /** épaisseur de la couche : 1 = 0,2 mm en moyenne, 3 mm au plus */
  thickness?: number;
  /** couleur de la boue sèche ; fraîche, elle est plus sombre et plus saturée */
  color?: Color | number | string;
  /** hauteur du sol dans le repère du maillage au repos, en mètres (axe Y) */
  ground?: number;
  /** hauteur au-dessus du sol où la boue s'arrête, en mètres : dense en bas, vite rare ; 0 = pas de limite */
  reach?: number;
  /** 'box' (défaut) : projection selon trois axes, sans UV ; 'uv' : UV du maillage, avec `metersPerUV` */
  projection?: 'box' | 'uv';
  uvChannel?: 0 | 1 | 2;
  metersPerUV?: number;
  /** où la boue peut tenir (rouge, UV du canal `uvChannel`) */
  mask?: Texture;
}

/**
 * Salit un maillage avec la carte de boue du paquet (`@drop-sweat/three/mud.png`, chargée par `TextureLoader`). À appeler
 * avant `DropSweatPlayer` ou `applyWetness` : l'eau mouille alors la boue. La projection suit la pose de repos.
 * Renvoie les uniformes à piloter et `restore()`, qui rend au maillage son matériau d'origine.
 */
export function applyMud(mesh: Mesh, map: Texture, opts: MudOptions = {}) {
  if (Array.isArray(mesh.material)) throw new Error('applyMud : maillage à plusieurs matériaux, à séparer en un maillage par matériau');
  const base = mesh.material as Material;
  const created = !(base as any).isMeshPhysicalNodeMaterial;
  const mat = created ? new MeshPhysicalNodeMaterial() : base as MeshPhysicalNodeMaterial;
  if (created) { copyMaterial(base, mat); mesh.material = mat; }
  const saved = {
    colorNode: mat.colorNode, roughnessNode: mat.roughnessNode, metalnessNode: mat.metalnessNode, clearcoatNode: mat.clearcoatNode, normalNode: mat.normalNode,
  };
  if (map.wrapS !== RepeatWrapping || map.wrapT !== RepeatWrapping || map.colorSpace !== NoColorSpace) {
    map.wrapS = map.wrapT = RepeatWrapping;
    map.colorSpace = NoColorSpace;
    map.minFilter = LinearMipmapLinearFilter;
    map.magFilter = LinearFilter;
    map.needsUpdate = true;
  }

  const u = {
    mud: uniform(opts.mud ?? 0),
    dryness: uniform(opts.dryness ?? 0),
    scale: uniform(opts.scale ?? 0.5),
    thickness: uniform(opts.thickness ?? 1),
    color: uniform(new Color(opts.color ?? 0x80725f)),
    ground: uniform(opts.ground ?? 0),
    reach: uniform(opts.reach ?? 0),
    metersPerUV: uniform(opts.metersPerUV ?? 1),
  };
  const tex = texture(map);
  const useUV = opts.projection === 'uv';
  const mapUV = uv(opts.uvChannel ?? 0);
  const maskNode = opts.mask ? texture(opts.mask, mapUV).r : null;

  // même hachage entier que la buée (`dsMix32` de wetness.ts, `Mix` d'Unreal) : mêmes taches aux mêmes endroits
  const mix32 = Fn(([p]: [any]) => {
    const v = p.toVar();
    v.assign(v.bitXor(v.shiftRight(uint(16))).mul(uint(0x85ebca6b)));
    v.assign(v.bitXor(v.shiftRight(uint(13))).mul(uint(0xc2b2ae35)));
    return v.bitXor(v.shiftRight(uint(16)));
  }).setLayout({ name: 'dsMudMix', type: 'uint', inputs: [{ name: 'p', type: 'uint' }] });
  const unit = (h: any) => float(h.bitAnd(uint(0xffff))).div(65536);

  // position et normale de repos, avant déformation du squelette
  const restP = varying(positionGeometry, 'dsMudP'), restN = varying(normalGeometry, 'dsMudN');

  // part salie à cette hauteur
  const amount = Fn(() => {
    const f = saturate(float(1).sub(restP.y.sub(u.ground).div(max(u.reach, 1e-6)))).toVar();
    const m = u.mud.mul(select(u.reach.greaterThan(0), f.mul(f), float(1)));
    return maskNode ? m.mul(maskNode) : m;
  })().toVar('dsMudM');
  // 0 de près, 1 quand la carte est réduite : elle ne garde alors que l'ordre moyen
  const away = Fn(() => {
    const P = useUV ? mapUV.mul(u.metersPerUV) : restP, dx = P.dFdx(), dy = P.dFdy();
    return smoothstep(0.5, 3, max(dot(dx, dx), dot(dy, dy)).max(1e-16).sqrt().mul(SIZE).div(u.scale).log2());
  })().toVar('dsMudFar');
  /**
   * (réglage − ordre, épaisseur en m, distance à la fissure, ordre de la tache). Plusieurs lancers indépendants se superposent :
   * un par axe de projection, et deux décalages de la carte qui changent d'une zone à l'autre et cachent sa répétition.
   * Un lancer de poids w reçoit le réglage 1 − (1 − m)^w. La part salie par leur réunion vaut donc toujours m.
   */
  const layers = Fn(() => {
    const P = (useUV ? vec3(mapUV.mul(u.metersPerUV), 0) : restP).div(u.scale).toVar();
    const dx = P.dFdx().toVar(), dy = P.dFdy().toVar();
    const out = TSL.vec4(-1, 0, 1, 0.5).toVar();
    If(u.mud.greaterThan(0), () => {
      const m = amount;
      const clean = max(float(1).sub(m), 1e-6).toVar();
      // là où beaucoup de paquets tombent, la couche s'accumule : semelle encroûtée, éclats minces plus haut
      const thickness = u.thickness.mul(THICKNESS).mul(m.mul(1.6).add(0.6)).toVar();
      const n = restN.abs().toVar(), n2 = n.mul(n), n4 = n2.mul(n2).toVar();
      const w = useUV ? vec3(1, 0, 0) : n4.mul(n4).div(max(dot(n4, n4), 1e-6)).toVar();
      const planes = useUV ? [[w.x, 'xy']] : [[w.x, 'zy'], [w.y, 'xz'], [w.z, 'xy']];
      for (const [i, [weight, axes]] of planes.entries()) {
        If(weight.greaterThan(0.02).and(m.greaterThan(0)), () => {
          const p = P[axes as string].toVar(), gx = dx[axes as string], gy = dy[axes as string];
          // bruit de valeur : zones d'un demi-mètre environ, à l'échelle de la carte
          const q = p.mul(1.7).toVar(), c = floor(q).toVar(), f = q.sub(c).toVar(), s = f.mul(f).mul(vec2(3).sub(f.mul(2))).toVar();
          const id = uvec2(ivec2(c)).toVar();
          const at = (x: number, y: number) => unit(mix32(id.x.add(uint(x)).mul(uint(0x9e3779b1)).add(id.y.add(uint(y)).mul(uint(0x5f356495))).add(uint(i + 1))));
          const k = mix(mix(at(0, 0), at(1, 0), s.x), mix(at(0, 1), at(1, 1), s.x), s.y).mul(8).toVar();
          const zone = floor(k).toVar(), next = smoothstep(0.35, 0.65, k.sub(zone)).toVar();
          for (const step of [0, 1]) {
            const e = weight.mul(step ? next : float(1).sub(next)).toVar();
            If(e.greaterThan(0.02), () => {
              const h = mix32(uint(zone).add(uint(step + 1 + i * 16))).toVar();
              const t = tex.sample(p.add(vec2(unit(h), unit(h.shiftRight(uint(16)))))).grad(gx, gy).toVar();
              // milieu de la case de 1/255 où l'ordre est rangé : sinon les premières taches sont à demi posées dès un réglage nul
              const over = float(1).sub(pow(clean, e)).sub(t.r).sub(0.5 / 255).toVar();
              const thick = t.g.mul(t.g).mul(thickness).mul(max(saturate(over.mul(255).add(0.5)), away)).toVar();
              If(thick.greaterThan(out.y), () => { out.y.assign(thick); out.z.assign(t.b); out.w.assign(t.r); });
              out.x.assign(max(out.x, over));
            });
          }
        });
      }
    });
    return out;
  });
  const ly = layers().toVar('dsMud');

  const surface = Fn(() => {
    // Un saut entre deux taches, ou autour d'une tache pas encore déposée, n'est pas un bord : la pente se mesure sur l'écart borné.
    const sharp = saturate(ly.x.div(max(TSL.clamp(ly.x, -0.06, 0.06).fwidth(), 1 / 255)).add(0.5));
    // Au loin, la part salie vaut le réglage, un peu plus là où l'ordre est bas (calibré sur la carte).
    const cover = mix(sharp, saturate(amount.add(amount.mul(float(1).sub(amount)).mul(3.2).mul(float(0.5).sub(ly.w)))), away).toVar();
    // un film mince laisse voir le support
    const seen = cover.mul(float(1).sub(ly.y.div(-OPAQUE).exp())).toVar();
    // la boue fine sèche avant l'épaisse
    const dry = saturate(u.dryness.mul(1.6).sub(saturate(ly.y.div(1.5e-3)).mul(0.6))).toVar();
    const open = saturate(dry.sub(0.35).div(0.65)).mul(saturate(ly.y.sub(7e-4).div(9e-4))).mul(0.3);
    const crack = saturate(open.sub(ly.z).div(max(ly.z.fwidth(), 0.08)).add(0.5)).mul(select(open.greaterThan(0.01), 1, 0));
    const on = select(u.mud.greaterThan(0), float(1), float(0));
    return TSL.vec4(seen.mul(on), dry, crack.mul(on), ly.y.mul(on));
  });
  const sf = surface().toVar('dsMudS');
  const cover = sf.x, dry = sf.y, crack = sf.z;

  const baseRGBA = TSL.vec4((mat.colorNode as any) ?? materialColor);
  const mudColor = u.color.mul(mix(u.color.mul(0.35).add(0.24), vec3(1), dry)).mul(ly.w.mul(6).fract().mul(2).sub(1).abs().mul(0.3).add(0.85)).mul(float(1).sub(crack.mul(0.6)));
  mat.colorNode = TSL.vec4(mix(baseRGBA.rgb, mudColor, cover), baseRGBA.a);
  mat.roughnessNode = mix((mat.roughnessNode as any) ?? materialRoughness, mix(float(0.28), float(0.95), dry), cover);
  mat.metalnessNode = mix((mat.metalnessNode as any) ?? materialMetalness, float(0), cover);
  mat.clearcoatNode = mix((mat.clearcoatNode as any) ?? materialClearcoat, float(0), cover);

  // relief : pente réelle, en mètres par mètre (Mikkelsen), comme wetness.ts ; une couche épaisse efface la normale de l'hôte
  const hostNormal = (mat.normalNode as any) ?? materialNormal;
  mat.normalNode = Fn(() => {
    const h = sf.w.mul(float(1).sub(crack.mul(0.7))).toVar();
    const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar();
    const lx = positionGeometry.dFdx(), lyy = positionGeometry.dFdy();
    const scale = max(dot(sx, sx), dot(sy, sy)).div(max(dot(lx, lx), dot(lyy, lyy)).max(1e-16)).sqrt();
    // pente calculée par blocs de 2 × 2 pixels : au loin elle scintille, donc le relief s'éteint à trois texels par pixel ;
    // adoucie vers 45° au plus : le bord d'une tache est une marche, qui donnerait un liseré noir
    const slope = vec2(h.dFdx(), h.dFdy()).toVar();
    const size2 = max(dot(lx, lx), dot(lyy, lyy)).max(1e-16).toVar();
    const near = float(1).sub(saturate(size2.sqrt().mul(SIZE / 3).div(u.scale)));
    // nulle à moins d'un pixel du contour, pleine à deux : un bloc à cheval sur la marche donnerait des pixels noirs et blancs
    const inside = saturate(ly.x.div(max(ly.x.fwidth(), 1e-6)).sub(1));
    const dH = slope.div(dot(slope, slope).div(size2).add(1).sqrt()).mul(scale).mul(near.mul(inside));
    const N = mix(hostNormal, normalView, cover.mul(saturate(h.div(5e-4)))).normalize().toVar();
    const R1 = sy.cross(N), R2 = N.cross(sx), det = sx.dot(R1).mul(faceDirection);
    const bent = det.abs().mul(N).sub(det.sign().mul(dH.x.mul(R1).add(dH.y.mul(R2)))).normalize();
    return select(u.mud.greaterThan(0), bent, hostNormal);
  })();
  mat.needsUpdate = true;

  return {
    material: mat,
    uniforms: u,
    /** retire la boue : matériau ou nœuds d'origine */
    restore() {
      if (created) {
        if (mesh.material === mat) mesh.material = base;
        mat.dispose();
      } else {
        Object.assign(mat, saved);
        mat.needsUpdate = true;
      }
    },
  };
}
