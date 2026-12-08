import { MeshPhysicalNodeMaterial, Color, Vector3 } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
// Les typages TSL de @types/three r187 rejettent des combinaisons valides à l'exécution :
// on les désactive ici, les shaders sont vérifiés par les captures.
const TSL: any = TSLTyped;
const {
  Fn, attribute, uniform, float, vec2, vec3, sin, cos, select, min, max, normalize, cross, dot, abs, mix,
  normalLocal, normalView, screenUV, viewportSharedTexture, PI, clamp, pow, positionLocal,
  varyingProperty, modelViewMatrix, cameraProjectionMatrix, vec4, smoothstep,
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

  const height = Fn(() => {
    const misc = attribute('iMisc', 'vec4');
    const theta = uContact.mul(float(1).add(misc.z.sub(0.5).mul(0.25)));
    const a = attribute('iPosRadius', 'vec4').w.mul(misc.x);
    return a.mul(sin(theta).reciprocal()).mul(float(1).sub(cos(theta)));
  });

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

    // --- goutte posée : calotte sphérique (angle de contact légèrement varié par goutte)
    const theta = uContact.mul(float(1).add(seed.sub(0.5).mul(0.25)));
    const sinT = sin(theta), cosT = cos(theta);
    const R = a.div(sinT);
    const sCap = min(s, 1);
    const phi = sCap.mul(theta);
    const onCap = s.lessThanEqual(1.0001);
    const rhoP = select(onCap, R.mul(sin(phi)), a.mul(float(2).sub(s)));
    const zP = select(onCap, R.mul(cos(phi).sub(cosT)), float(0));
    const nrP = select(onCap, sin(phi), float(0));
    const nzP = select(onCap, cos(phi), float(-1));

    // --- goutte en vol : sphère de même rayon, étirée le long de la vitesse (axe z local)
    const phiF = s.mul(PI.mul(0.5));
    const rhoF = a.mul(sin(phiF));
    const zF = a.mul(cos(phiF));
    const nrF = sin(phiF);
    const nzF = cos(phiF);

    const rho = select(isFalling, rhoF, rhoP).toVar();
    const z = select(isFalling, zF, zP).toVar();
    const nr = select(isFalling, nrF, nrP);
    const nz = select(isFalling, nzF, nzP);

    const x = rho.mul(ca).toVar();
    const y = rho.mul(sa).mul(float(1).add(seed.sub(0.5).mul(0.12))).toVar();
    // glisse : arrière allongé, hauteur basculée vers l'avant
    const back = x.lessThan(0).and(isFalling.not());
    const sx = select(back, stretch, float(1));
    const tilt = select(isFalling, float(1), float(1).add(asym.mul(x).div(a)).max(0.2));
    // pendante : allongement vertical ; en vol : étirement le long de z
    const sz = select(isFalling, stretch, float(1).add(pend.mul(1.2))).mul(tilt);
    const neck = select(isFalling, float(1), float(1).sub(pend.mul(0.25).mul(z.div(a.mul(sinT.reciprocal()).mul(float(1).sub(cosT)).max(1e-9)))));
    const X = x.mul(sx).mul(neck);
    const Y = y.mul(neck);
    const Z = z.mul(sz);

    // repère local : N = normale du support (ou direction de vol), T = direction du mouvement
    const N = normalize(ns.xyz);
    const D = dp.xyz;
    const Tp = D.sub(N.mul(dot(D, N)));
    const alt = select(abs(N.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0));
    const T = normalize(select(dot(Tp, Tp).greaterThan(1e-12), Tp, cross(N, alt)));
    const B = cross(N, T);

    // bord : 0 à l'apex, 1 au contact ; échelle écran de la goutte pour la loupe
    vRim.assign(select(isFalling, float(0.5), clamp(float(1).sub(nzP.sub(cosT).div(float(1).sub(cosT).max(1e-4))), 0, 1)));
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
    const nl = vec3(nr.mul(ca).div(sx), nr.mul(sa), nz.div(sz));
    normalLocal.assign(normalize(T.mul(nl.x).add(B.mul(nl.y)).add(N.mul(nl.z))));
    return pr.xyz.add(T.mul(X)).add(B.mul(Y)).add(N.mul(Z));
  })();

  if (variant === 'transmission') {
    mat.transmission = 1;
    mat.thicknessNode = height().mul(1.5);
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
  return Object.assign(mat, { dropUniforms: { contactAngle: uContact, tint: uTint, tintStrength: uTintStrength, refract: uRefract, rimDark: uRimDark, lightDir: uLightDir, caustic: uCaustic } });
}
