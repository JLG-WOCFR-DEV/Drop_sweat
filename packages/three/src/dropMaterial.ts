import { MeshPhysicalNodeMaterial, Color, Vector3 } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { WATER_CAPILLARY_LENGTH } from './dropShape.ts';
// Les typages TSL de @types/three r187 rejettent des combinaisons valides à l'exécution :
// on les désactive ici, les shaders sont vérifiés par les captures.
const TSL: any = TSLTyped;
const {
  Fn, attribute, uniform, float, vec2, vec3, sin, cos, select, min, max, normalize, cross, dot, abs, mix,
  normalLocal, normalView, screenUV, viewportSharedTexture, PI, clamp, pow, positionLocal,
  varyingProperty, modelViewMatrix, modelWorldMatrixInverse, cameraProjectionMatrix, vec4, smoothstep,
} = TSL;

export type DropMaterialVariant = 'transmission' | 'backdrop';

export interface DropMaterialOptions {
  variant?: DropMaterialVariant;
  /** angle de contact moyen, degrés */
  contactAngle?: number;
  /** couleur d'absorption (presets visqueux) */
  tint?: Color | number;
  /** force de la teinte, 0 = eau claire */
  tintStrength?: number;
  /** force de la fausse caustique (croissant lumineux à l'opposé de la lumière principale) */
  caustic?: number;
  /** longueur capillaire, m (2,7 mm pour l'eau) : au-delà, les gouttes s'aplatissent et s'affaissent (PLAN §13.1) */
  capillaryLength?: number;
  /** force de l'affaissement sur pente (1 = eau, 0 = aucun) */
  sag?: number;
}

/**
 * Matériau des gouttes (PLAN §5.1, §5.2). La forme est calculée dans le vertex shader
 * à partir des 4 attributs d'instance ; la normale est l'approximation analytique
 * (normale de sphère corrigée par l'inverse des facteurs d'échelle locaux).
 */
export function createDropMaterial(opts: DropMaterialOptions = {}) {
  const variant = opts.variant ?? 'backdrop';
  const uContact = uniform(((opts.contactAngle ?? 60) * Math.PI) / 180);
  const uTint = uniform(new Color(opts.tint ?? 0xffffff));
  const uTintStrength = uniform(opts.tintStrength ?? 0);
  const uRefract = uniform(1.0);
  const uRimDark = uniform(0.7);
  const vRim = varyingProperty('float', 'vDropRim');
  const vScale = varyingProperty('float', 'vDropScale');
  const vCaustic = varyingProperty('float', 'vDropCaustic');
  /** direction vers la lumière principale, dans l'espace local du champ de gouttes (à mettre à jour par l'hôte) */
  const uLightDir = uniform(new Vector3(0.4, 0.8, 0.5));
  const uCaustic = uniform(opts.caustic ?? 0.8);

  const mat = new MeshPhysicalNodeMaterial();
  mat.roughness = 0.03;
  mat.metalness = 0;
  mat.ior = 1.333;
  mat.specularIntensity = 1;
  mat.envMapIntensity = 1;

  /** gravité dans le repère monde, en unités de g (le mode live y ajoute l'accélération de l'hôte) */
  const uGravity = uniform(new Vector3(0, -1, 0));
  const uCapillary = uniform(opts.capillaryLength ?? WATER_CAPILLARY_LENGTH);
  const uSag = uniform(opts.sag ?? 1);
  const vHeight = varyingProperty('float', 'vDropHeight');

  // Forme selon la taille (PLAN §13.1, docs/SHAPE.md) : copie conforme de `dropShapePoint` (dropShape.ts).
  mat.positionNode = Fn(() => {
    const dome = attribute('aDome', 'vec3');
    const pr = attribute('iPosRadius', 'vec4');
    const ns = attribute('iNormalStretch', 'vec4');
    const dp = attribute('iDirPend', 'vec4');
    const misc = attribute('iMisc', 'vec4');
    const ca = dome.x, sa = dome.y, s = dome.z;
    const fade = misc.x;
    const isFalling = misc.y.greaterThan(0.5);
    const seed = misc.z;
    const asym = misc.w;
    const a = pr.w.mul(fade).max(1e-7);
    const stretch = ns.w.max(1);
    const pend = dp.w;
    const ey = float(1).add(seed.sub(0.5).mul(0.12));

    // repère local : N = normale du support (ou direction de vol), T = direction du mouvement
    const N = normalize(ns.xyz);
    const D = dp.xyz;
    const Tp = D.sub(N.mul(dot(D, N)));
    const alt = select(abs(N.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0));
    const T = normalize(select(dot(Tp, Tp).greaterThan(1e-12), Tp, cross(N, alt)));
    const B = cross(N, T);
    // gravité ramenée dans le repère du champ (celui de l'hôte), puis dans (T, B, N)
    const gDir = normalize(modelWorldMatrixInverse.mul(vec4(uGravity, 0)).xyz);
    const gL = gDir.mul(uGravity.length());
    const gT = dot(gL, T), gB = dot(gL, B), gN = dot(gL, N);

    // --- grandeurs par goutte (dropShapeConsts)
    const theta = clamp(uContact.mul(float(1).add(seed.sub(0.5).mul(0.25))), 0.05, 3.0);
    const sinT = sin(theta), cosT = cos(theta);
    const R = a.div(sinT);
    const h0 = R.mul(float(1).sub(cosT));
    const hp = uCapillary.mul(2).mul(sin(theta.mul(0.5)));
    const c = max(gN.negate(), 0).div(hp);
    const flat = (zv: any) => { const q = zv.mul(c); const q2 = q.mul(q); return pow(float(1).add(q2.mul(q2)), -0.25); };
    const Fa = flat(h0);
    const h1 = h0.mul(Fa);
    const loss = float(1).sub(Fa);
    const rhoMax = select(theta.lessThanEqual(Math.PI / 2), a, R);
    const st = vec2(gT, gB).length();
    const bo = a.div(uCapillary).mul(a.div(uCapillary));
    const hF = h1.mul(float(1).add(pend.mul(1.2)));
    const kS = min(uSag.mul(0.5).mul(bo).mul(st), a.mul(0.35).div(hF.max(1e-9)));
    const inv = select(st.greaterThan(1e-9), st.max(1e-9).reciprocal(), float(0));
    const sdx = gT.mul(inv), sdy = gB.mul(inv);

    // --- profil posé : calotte aplatie, anneaux tirés vers rhoMax ; disque de base pour s > 1
    const onCap = s.lessThanEqual(1.0001);
    const sc = min(s, 1);
    const phi = sc.mul(theta);
    const rho0 = R.mul(sin(phi)), z0 = R.mul(cos(phi).sub(cosT));
    const drho0 = R.mul(cos(phi)).mul(theta), dz0 = R.mul(sin(phi)).mul(theta).negate();
    const F = flat(z0);
    const m = sin(sc.mul(PI)), dm = cos(sc.mul(PI)).mul(PI);
    const rhoC = rho0.add(rhoMax.sub(rho0).mul(loss).mul(m));
    const zC = z0.mul(F);
    const drho = drho0.mul(float(1).sub(loss.mul(m))).add(rhoMax.sub(rho0).mul(loss).mul(dm));
    const F2 = F.mul(F);
    const dz = F2.mul(F2).mul(F).mul(dz0);
    const nl2 = vec2(drho, dz).length().max(1e-12);
    const rhoP = select(onCap, rhoC, a.mul(float(2).sub(s)));
    const zP = select(onCap, zC, float(0));
    const nrP = select(onCap, dz.negate().div(nl2), float(0));
    const nzP = select(onCap, drho.div(nl2), float(-1));

    // --- en vol : sphère de même rayon, étirée le long de z
    const phiF = s.mul(PI.mul(0.5));
    const rhoF = a.mul(sin(phiF));

    // --- déformations des gouttes posées (glisse, coin, bascule, pendante)
    const x0 = rhoP.mul(ca);
    const back = x0.lessThan(0);
    const sx = select(back, stretch, float(1));
    const corner = select(back, clamp(stretch.sub(1.3).div(0.9), 0, 0.7).mul(pow(clamp(x0.negate().div(a), 0, 1), 1.5)), float(0));
    const tilt = float(1).add(asym.mul(x0).div(a)).max(0.2);
    const sz = float(1).add(pend.mul(1.2)).mul(tilt);
    const neck = float(1).sub(pend.mul(0.25).mul(zP).div(h1.max(1e-9)));
    const Xp = x0.mul(sx).mul(neck);
    const Yp = rhoP.mul(sa).mul(ey).mul(float(1).sub(corner)).mul(neck);
    const Zp = zP.mul(sz);
    const nxP = nrP.mul(ca).div(sx).div(neck);
    const nyP = nrP.mul(sa).div(ey).div(float(1).sub(corner).max(0.05)).div(neck);
    const nzP2 = nzP.div(sz);

    const X = select(isFalling, rhoF.mul(ca), Xp.add(kS.mul(sdx).mul(Zp)));
    const Y = select(isFalling, rhoF.mul(sa).mul(ey), Yp.add(kS.mul(sdy).mul(Zp)));
    const Z = select(isFalling, a.mul(cos(phiF)).mul(stretch), Zp);
    const nX = select(isFalling, sin(phiF).mul(ca), nxP);
    const nY = select(isFalling, sin(phiF).mul(sa).div(ey), nyP);
    const nZ = select(isFalling, cos(phiF).div(stretch), nzP2.sub(kS.mul(sdx.mul(nxP).add(sdy.mul(nyP)))));

    // bord : 0 à l'apex, 1 à l'angle de contact ; échelle écran de la goutte pour la loupe
    vRim.assign(select(isFalling, float(0.5), select(onCap, clamp(float(1).sub(nzP.sub(cosT).div(float(1).sub(cosT).max(1e-4))), 0, 1), float(1))));
    vHeight.assign(select(isFalling, a.mul(2), h1));
    const centerView = modelViewMatrix.mul(vec4(pr.xyz, 1));
    vScale.assign(a.div(centerView.z.negate().max(1e-4)));
    // fausse caustique : la goutte concentre la lumière sur le support du côté opposé à la lumière ;
    // on l'approche par un croissant près du bord, du côté opposé à la projection de L dans le plan
    const L = normalize(uLightDir);
    const Ln = dot(L, N);
    const Lt = L.sub(N.mul(Ln));
    const ltLen = Lt.length().max(1e-6);
    const side = T.mul(ca).add(B.mul(sa));
    const away = clamp(dot(side, Lt).div(ltLen).negate(), 0, 1);
    vCaustic.assign(select(isFalling, float(0), away.mul(away).mul(clamp(Ln, 0, 1)).mul(smoothstep(0.02, 0.3, ltLen))));
    normalLocal.assign(normalize(T.mul(nX).add(B.mul(nY)).add(N.mul(nZ))));
    return pr.xyz.add(T.mul(X)).add(B.mul(Y)).add(N.mul(Z));
  })();

  if (variant === 'transmission') {
    mat.transmission = 1;
    mat.thicknessNode = vHeight.mul(1.5);
    mat.attenuationColor = new Color(opts.tint ?? 0xffffff);
    mat.attenuationDistance = opts.tintStrength ? 0.004 / opts.tintStrength : 1e9;
  } else {
    // fond réfracté : décalage d'écran proportionnel à la normale vue, plus un Fresnel
    // loupe : on lit le fond plus près du centre de la goutte (grossissement),
    // proportionnellement à l'inclinaison de la normale et à la taille de la goutte à l'écran
    const nv = normalView;
    const P00 = cameraProjectionMatrix.element(0).x, P11 = cameraProjectionMatrix.element(1).y;
    const offset = vec2(nv.x.mul(P00), nv.y.mul(P11).negate()).mul(vScale).mul(0.5).mul(uRefract);
    const bg = viewportSharedTexture(screenUV.sub(offset)).rgb;
    const rimDark = mix(float(1), float(1).sub(uRimDark), smoothstep(0.55, 1.0, vRim));
    const tinted = mix(bg, bg.mul(uTint), uTintStrength).mul(rimDark);
    mat.color.set(0xffffff);
    mat.backdropNode = tinted;
    mat.backdropAlphaNode = float(1);
    mat.transparent = true;
    void pow;
  }
  // commun aux deux variantes
  mat.emissiveNode = vec3(1, 0.98, 0.94).mul(uCaustic).mul(vCaustic).mul(smoothstep(0.45, 0.9, vRim));
  void vec2; void max; void positionLocal;
  return Object.assign(mat, { dropUniforms: { contactAngle: uContact, tint: uTint, tintStrength: uTintStrength, refract: uRefract, rimDark: uRimDark, lightDir: uLightDir, caustic: uCaustic, gravity: uGravity, capillaryLength: uCapillary, sag: uSag } });
}
