import { MeshPhysicalNodeMaterial, Color, FramebufferTexture, Vector3 } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { WATER_CAPILLARY_LENGTH } from './dropShape.ts';
// Les typages TSL de @types/three r187 rejettent des combinaisons valides à l'exécution :
// on les désactive ici, les shaders sont vérifiés par les captures.
const TSL: any = TSLTyped;
const {
  Fn, attribute, uniform, float, vec2, vec3, sin, cos, select, min, max, normalize, cross, dot, abs, mix,
  normalLocal, normalView, screenUV, viewportTexture, PI, clamp, pow, positionLocal, saturate,
  varyingProperty, modelViewMatrix, modelWorldMatrixInverse, cameraProjectionMatrix, vec4, smoothstep,
} = TSL;

/**
 * Image du fond lue par les gouttes. Un seul nœud par moteur de rendu pour tous ses champs : Three.js copie alors
 * l'image une fois par rendu et par cible. Avec un nœud par matériau (`viewportSharedTexture` compris), il la copiait
 * une fois par champ. Une goutte ne voit donc pas celles d'un autre support à travers elle, comme dans Unreal
 * (`SceneColor`). La table par renderer évite qu'un moteur recréé ne réutilise une texture liée à un contexte mort.
 */
interface BackgroundEntry {
  node: any;
  texture: FramebufferTexture;
}
const rendererBackgrounds = new WeakMap<object, BackgroundEntry>();
let defaultBackground: BackgroundEntry | null = null;

function createBackgroundEntry(): BackgroundEntry {
  const texture = new FramebufferTexture(1, 1);
  return { node: viewportTexture(screenUV, null, texture), texture };
}

function backgroundFor(renderer?: object): any {
  if (renderer) {
    let entry = rendererBackgrounds.get(renderer);
    if (!entry) {
      entry = createBackgroundEntry();
      rendererBackgrounds.set(renderer, entry);
    }
    return entry.node;
  }
  defaultBackground ??= createBackgroundEntry();
  return defaultBackground.node;
}

/**
 * Libère la `FramebufferTexture` partagée par les gouttes (celle de `renderer`, ou celle par défaut sans argument).
 * À appeler lors d'une destruction du renderer ou d'une perte de contexte GPU (`device.lost` / `webglcontextlost`).
 */
export function releaseDropBackground(renderer?: object): void {
  if (renderer) {
    const entry = rendererBackgrounds.get(renderer);
    if (!entry) return;
    entry.texture.dispose();
    rendererBackgrounds.delete(renderer);
    return;
  }
  if (defaultBackground) {
    defaultBackground.texture.dispose();
    defaultBackground = null;
  }
}

export type DropMaterialVariant = 'transmission' | 'backdrop';

export interface DropMaterialOptions {
  variant?: DropMaterialVariant;
  /** moteur de rendu associé : isole la copie du fond par renderer */
  renderer?: object;
  /** angle de contact moyen, degrés */
  contactAngle?: number;
  /** couleur d'absorption (presets visqueux) */
  tint?: Color | number;
  /** force de la teinte, 0 = eau claire */
  tintStrength?: number;
  /** force de la fausse caustique (croissant lumineux à l'opposé de la lumière principale) */
  caustic?: number;
  /** présence de lumière directe non masquée (0..1, défaut 1 ; lot 6.4a) */
  directLight?: number;
  /** gain de la caustique liée au fond, calé sur la luminance du témoin sous l'éclairage de référence (lot 6.4a) */
  causticGain?: number;
  /** modulation directionnelle et angulaire du bord sombre (0 = anneau uniforme témoin, 1 = formule complète ; lot 6.4a) */
  rimSide?: number;
  /** facteur du bord sombre vu de face (N·V = 1 ; 1 = pas d'atténuation de face ; lot 6.4a) */
  rimView?: number;
  /** lentille des gouttes pendantes et en vol : facteur de la loupe ; 1 = aucune, au-delà l'image du fond s'inverse (lot 6.4d.4) */
  lens?: number;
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
  const uLens = uniform(opts.lens ?? 5);
  const uRimDark = uniform(0.7);
  const vRim = varyingProperty('float', 'vDropRim');
  const vScale = varyingProperty('float', 'vDropScale');
  const vCaustic = varyingProperty('float', 'vDropCaustic');
  /** (côté lumière −1..+1, N_support·V 0..1) pour la modulation du bord (lot 6.4a) ; part de lentille 0..1, s du dôme, 0 en vol (6.4d.4) */
  const vLight = varyingProperty('vec4', 'vDropLight');
  /** direction vers la lumière principale, dans l'espace local du champ de gouttes (à mettre à jour par l'hôte) */
  const uLightDir = uniform(new Vector3(0.4, 0.8, 0.5));
  const uCaustic = uniform(opts.caustic ?? 0.8);
  const uDirect = uniform(opts.directLight ?? 1.0);
  const uCausticGain = uniform(opts.causticGain ?? 2.5);
  const uRimSide = uniform(opts.rimSide ?? 1.0);
  const uRimView = uniform(opts.rimView ?? 0.7);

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
  /** 0 liquide, 0..1 gel (opacification, pointe), 1..2 givre sur la goutte */
  const vFrozen = varyingProperty('float', 'vDropFrozen');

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
    const gH = modelWorldMatrixInverse.mul(vec4(uGravity, 0)).xyz;
    const gDir = select(dot(gH, gH).greaterThan(0), normalize(gH), vec3(0)); // gravité nulle : forme sans poids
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
    // pendante : l'allongement suit la gravité, pas la normale (sous un plafond, les deux se confondent)
    const gl = vec2(st, gN).length().max(1e-9);
    const ePend = pend.mul(1.2).div(gl);
    const eN = ePend.mul(max(gN, 0)), eT = ePend.mul(st);
    const hF = h1.mul(float(1).add(eN));
    const kS = min(uSag.mul(0.5).mul(bo).mul(st), a.mul(0.35).div(hF.max(1e-9)));
    const inv = select(st.greaterThan(1e-9), st.max(1e-9).reciprocal(), float(0));
    const sdx = gT.mul(inv), sdy = gB.mul(inv);
    // retenue au bord d'un surplomb, une goutte oscille en travers de la pente : elle ne traîne pas de queue
    const glide = float(1).sub(saturate(gN.mul(2).div(gl)).mul(saturate(st.mul(3).div(gl))).mul(float(1).sub(saturate(sdx.mul(1.5)))));
    const stretchP = float(1).add(stretch.sub(1).mul(glide));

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
    // goutte gelée (PLAN §13.4, misc.y < 0) : +9 % de hauteur (dilatation de la glace) et pointe conique à l'apex
    // (angle ~139°, Marín et coll. 2014) ; fz = 0 pour une goutte liquide
    const fz = clamp(misc.y.negate(), 0, 1);
    const tipW = saturate(float(1).sub(sc.div(0.3)));
    const rhoP = select(onCap, rhoC, a.mul(float(2).sub(s)));
    const zP = select(onCap, zC.mul(float(1).add(fz.mul(0.09))).add(fz.mul(0.15).mul(h1).mul(tipW).mul(tipW)), float(0));
    const nrRaw = dz.negate().div(nl2), nzRaw = drho.div(nl2);
    const nrTip = nrRaw.add(fz.mul(0.37).mul(tipW).mul(nzRaw));
    const nTipL = vec2(nrTip, nzRaw).length().max(1e-9);
    const nrP = select(onCap, nrTip.div(nTipL), float(0));
    const nzP = select(onCap, nzRaw.div(nTipL), float(-1));

    // --- en vol : sphère de même rayon, étirée le long de z
    const phiF = s.mul(PI.mul(0.5));
    const rhoF = a.mul(sin(phiF));

    // --- déformations des gouttes posées (glisse, coin, bascule, pendante)
    const x0 = rhoP.mul(ca);
    const back = x0.lessThan(0);
    const sx = select(back, stretchP, float(1));
    const corner = select(back, clamp(stretchP.sub(1.3).div(0.9), 0, 0.7).mul(pow(clamp(x0.negate().div(a), 0, 1), 1.5)), float(0));
    const tilt = float(1).add(asym.mul(glide).mul(x0).div(a)).max(0.2);
    const sz = float(1).add(eN).mul(tilt);
    const neck = float(1).sub(pend.mul(0.25).mul(zP).div(h1.max(1e-9)));
    const Xp = x0.mul(sx).mul(neck);
    const Yp = rhoP.mul(sa).mul(ey).mul(float(1).sub(corner)).mul(neck);
    const Zp = zP.mul(sz);
    const nxP = nrP.mul(ca).div(sx).div(neck);
    const nyP = nrP.mul(sa).div(ey).div(float(1).sub(corner).max(0.05)).div(neck);
    const nzP2 = nzP.div(sz);
    // affaissement (kS) et retombée d'une goutte pendante (eT), le long de la pente
    const qP = eT.mul(zP).div(h1.max(1e-9));
    const shift = kS.mul(Zp).add(qP.mul(zP)), slope = kS.add(qP.mul(2).div(sz));

    const X = select(isFalling, rhoF.mul(ca), Xp.add(sdx.mul(shift)));
    const Y = select(isFalling, rhoF.mul(sa).mul(ey), Yp.add(sdy.mul(shift)));
    const Z = select(isFalling, a.mul(cos(phiF)).mul(stretch), Zp);
    const nX = select(isFalling, sin(phiF).mul(ca), nxP);
    const nY = select(isFalling, sin(phiF).mul(sa).div(ey), nyP);
    const nZ = select(isFalling, cos(phiF).div(stretch), nzP2.sub(slope.mul(sdx.mul(nxP).add(sdy.mul(nyP)))));

    // bord : 0 à l'apex, 1 à l'angle de contact ; échelle écran de la goutte pour la loupe
    vRim.assign(select(isFalling, float(0.5), select(onCap, clamp(float(1).sub(nzP.sub(cosT).div(float(1).sub(cosT).max(1e-4))), 0, 1), float(1))));
    vHeight.assign(select(isFalling, a.mul(2), h1));
    vFrozen.assign(select(isFalling, float(0), clamp(misc.y.negate(), 0, 2)));
    const centerView = modelViewMatrix.mul(vec4(pr.xyz, 1));
    // rayon ramené au monde (support agrandi), le long de B comme AxisY dans DropShape (HLSL)
    vScale.assign(a.mul(modelViewMatrix.mul(vec4(B, 0)).xyz.length()).div(centerView.z.negate().max(1e-4)));
    // fausse caustique et orientation du bord (lot 6.4a) :
    //   côté      = clamp(dot(side, Lt) / ltLen, −1, 1) × smoothstep(0.02, 0.3, ltLen)  (−1 opposé, +1 côté lumière)
    //   caustique = fond × uCaustic × uCausticGain × vCaustic × smoothstep(0.45, 0.9, vRim) × uDirect × (1 − gel)
    const L = normalize(uLightDir);
    const Ln = dot(L, N);
    const Lt = L.sub(N.mul(Ln));
    const ltLen = Lt.length().max(1e-6);
    const ltMask = smoothstep(0.02, 0.3, ltLen);
    const side = T.mul(ca).add(B.mul(sa));
    const sideProj = clamp(dot(side, Lt).div(ltLen), -1, 1);
    const away = clamp(sideProj.negate(), 0, 1);
    vCaustic.assign(select(isFalling, float(0), away.mul(away).mul(clamp(Ln, 0, 1)).mul(ltMask)));
    const nView = normalize(modelViewMatrix.mul(vec4(N, 0)).xyz);
    const vView = normalize(centerView.xyz.negate());
    vLight.assign(vec4(select(isFalling, float(0), sideProj.mul(ltMask)), select(isFalling, float(0), saturate(dot(nView, vView))), select(isFalling, float(1), smoothstep(0.2, 0.8, pend)), select(isFalling, float(0), s)));
    normalLocal.assign(normalize(T.mul(nX).add(B.mul(nY)).add(N.mul(nZ))));
    return pr.xyz.add(T.mul(X)).add(B.mul(Y)).add(N.mul(Z));
  })();

  if (variant === 'transmission') {
    mat.transmission = 1;
    mat.thicknessNode = vHeight.mul(1.5);
    mat.attenuationColor = new Color(opts.tint ?? 0xffffff);
    mat.attenuationDistance = opts.tintStrength ? 0.004 / opts.tintStrength : 1e9;
    // la variante transmission ne lit pas de `bg` : elle conserve la caustique d'origine, coupée sans lumière directe
    mat.emissiveNode = vec3(1, 0.98, 0.94).mul(uCaustic).mul(vCaustic).mul(smoothstep(0.45, 0.9, vRim)).mul(uDirect).mul(float(1).sub(min(vFrozen, 1)));
  } else {
    // fond réfracté : décalage d'écran proportionnel à la normale vue, plus un Fresnel
    // loupe : on lit le fond plus près du centre de la goutte (grossissement),
    // proportionnellement à l'inclinaison de la normale et à la taille de la goutte à l'écran
    const nv = normalView;
    const P00 = cameraProjectionMatrix.element(0).x, P11 = cameraProjectionMatrix.element(1).y;
    // lentille (lot 6.4d.4, docs/SHAPE.md) : pendante ou en vol, la goutte lit au-delà de son centre, le fond s'inverse
    // (s > 1 sur une goutte posée : disque de base, plat, sans lentille)
    const lensed = vLight.z.mul(select(vLight.w.lessThanEqual(1.0001), float(1), float(0)));
    const offset = vec2(nv.x.mul(P00), nv.y.mul(P11).negate()).mul(vScale).mul(0.5).mul(uRefract).mul(mix(float(1), uLens, lensed));
    // hors de l'écran : image en miroir, sans la traînée du pixel de bord
    const bg = backgroundFor(opts.renderer).sample(vec2(1).sub(abs(vec2(1).sub(abs(screenUV.sub(offset)))))).rgb;
    // 6.4a — Référence commune (portée à l'identique en HLSL dans DropSweatContentBuilder.cpp / DropSweatMaterialCode.h) :
    //   sideEff   = uRimSide × uDirect
    //   bordS     = uRimDark × mix(1, mix(0.35, 1, 0.5 + 0.5 × côté), sideEff)
    //   vueF      = mix(1, mix(1, uRimView, saturate(N·V)), uRimSide)
    //   bord      = 1 − bordS × smoothstep(0.55, 1, vRim) × vueF
    //   caustique = bg × uCaustic × uCausticGain × vCaustic × smoothstep(0.45, 0.9, vRim) × uDirect × (1 − gel)
    const sideEff = uRimSide.mul(uDirect);
    const bordS = uRimDark.mul(mix(float(1), mix(float(0.35), float(1), vLight.x.mul(0.5).add(0.5)), sideEff));
    const vueF = mix(float(1), mix(float(1), uRimView, vLight.y), uRimSide);
    const rimDark = float(1).sub(bordS.mul(smoothstep(0.55, 1.0, vRim)).mul(vueF));
    const tinted = mix(bg, bg.mul(uTint), uTintStrength).mul(rimDark);
    // glace : légèrement laiteuse en gelant, voile de givre ensuite ; la perle reste vitreuse (le support transparaît)
    const fr = min(vFrozen, 1), rime = saturate(vFrozen.sub(1));
    // (la teinte de glace est un mélange vers une couleur claire : il doit rester faible, sinon la perle devient une bille
    // blanche même sur fond noir ; le givre se dépose surtout vers le bord apparent)
    const iceCol = mix(vec3(0.6, 0.66, 0.72), vec3(0.85, 0.89, 0.94), rime);
    const iced = mix(tinted, iceCol, smoothstep(0, 1, fr).mul(0.1).add(rime.mul(mix(float(0.06), float(0.3), smoothstep(0.4, 0.95, vRim)))));
    mat.color.set(0xffffff);
    mat.backdropNode = iced;
    mat.backdropAlphaNode = float(1);
    mat.transparent = true;
    mat.emissiveNode = bg.mul(uCaustic).mul(uCausticGain).mul(vCaustic).mul(smoothstep(0.45, 0.9, vRim)).mul(uDirect).mul(float(1).sub(fr));
    void pow;
  }
  mat.roughnessNode = mix(mix(float(0.03), float(0.18), min(vFrozen, 1)), float(0.3), saturate(vFrozen.sub(1)));
  void vec2; void max; void positionLocal;
  return Object.assign(mat, { dropUniforms: { contactAngle: uContact, tint: uTint, tintStrength: uTintStrength, refract: uRefract, lens: uLens, rimDark: uRimDark, lightDir: uLightDir, caustic: uCaustic, directLight: uDirect, causticGain: uCausticGain, rimSide: uRimSide, rimView: uRimView, gravity: uGravity, capillaryLength: uCapillary, sag: uSag } });
}
