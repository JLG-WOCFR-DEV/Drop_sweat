import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Pane } from 'tweakpane';
import { DropField, DropSweatPlayer, FrostHold, ProxyVertexGrid, setFrostSeedAttribute, applyWetness, parseDropSweat, wetSourceFromFloat, wetSourceFromImage, type WetSource } from '@drop-sweat/three';
import { decodeDsweat, parseMeta } from '@drop-sweat/format';
import { PRESETS, PRESET_NAMES, frostSeed, DEFAULT_PARAMS, DT, loopTicksOf, type DropParams } from '@drop-sweat/core';
import { SkinPose, poseTiming, poseTimeAt, type SkinPoseData } from '@drop-sweat/bake';
import { buildScene, supportMaterial, maskOverlay, uvAttrOf, SCENES, type TestScene } from './scenes.ts';
import { MaskPainter } from './maskPaint.ts';
import { proxyFromGeometry, createLiveSim, fillFromSim, PosedProxy, type LiveSim } from './simBridge.ts';
import { loadGlbScene, sampleSkinPose, type GlbScene } from './glbScene.ts';

const Q = new URLSearchParams(location.search);
const qs = (k: string, d: string) => Q.get(k) ?? d;
const qn = (k: string, d: number) => (Q.has(k) ? Number(Q.get(k)) : d);
const shot = Q.has('shot') && Q.get('shot') !== '0';
if (shot) document.body.classList.add('shot');

// ---------------------------------------------------------------- rendu
const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = document.getElementById('hud')!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL: Q.get('webgl') === '1' });
renderer.setPixelRatio(shot ? 1 : Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
const backend = (renderer.backend as any).isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;
// rotation de l'environnement (degrés) : sort le plafonnier de la réflexion directe des caméras de référence
scene.environmentRotation.set((qn('envx', 60) * Math.PI) / 180, (qn('envy', 45) * Math.PI) / 180, 0);
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(0.4, 0.8, 0.5);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.002, 20);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = !shot;
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

// ---------------------------------------------------------------- état
const state = {
  scene: qs('scene', 'sphere'),
  cam: qs('cam', 'front'),
  tilt: qn('tilt', 75),
  preset: qs('preset', 'sweat'),
  seed: qn('seed', 1),
  playing: !shot,
  speed: qn('speed', 1),
  intensity: qn('intensity', 1),
  wetRes: qn('wetres', 1024),
  /** résolution de la carte du bake (pleine résolution, PLAN §6.3) */
  bakeRes: qn('bakeres', 1024),
  /** affiche la carte d'humidité du dernier bake (boucle) au lieu de la carte live */
  showBaked: Q.has('showbaked'),
  /** forçage périodique du live (comme le bake) : le live et le fichier montrent alors les mêmes gouttes */
  periodic: Q.get('periodic') === '1',
  /** gouttes et humidité affichées : simulation live ou fichier baké (lecteur), au même instant */
  source: qs('src', 'live'),
  stats: '',
  bake: 'aucun bake',
  /** masque d'émission (étape 4.1) : pinceau actif (clic gauche peint, clic droit tourne la vue) */
  paint: false,
  brushMode: 'paint' as 'paint' | 'erase',
  /** rayon du pinceau (mm) */
  brushMm: qn('brush', 15),
  brushStrength: 0.5,
  showMask: Q.has('showmask'),
  maskInfo: '',
  /** scène glb : fichier (url ; un fichier glissé-déposé le remplace), clip choisi, état du clip */
  glb: qs('glb', '/repo/tools/character/out/character.glb'),
  clip: qs('clip', ''),
  /** support animé : joue le clip dans le live et le bake (0 = pose de repos) */
  animate: Q.get('anim') !== '0',
  glbInfo: '',
  /** givre 0..1 (PLAN §13.4) ; ?frost=x */
  frost: qn('frost', 0),
  /** vitesse de montée du givre (par seconde, négative pour le dégel) ; ?frostrate=x */
  frostRate: qn('frostrate', 0),
};
/** ?p={"maxDrops":3000,…} : paramètres du solveur imposés par-dessus le preset (contrôles, parité avec le bake en ligne de commande) */
const paramOverrides: Partial<DropParams> = Q.has('p') ? JSON.parse(Q.get('p')!) : {};
let params: DropParams = { ...DEFAULT_PARAMS, ...(PRESETS[state.preset] ?? {}), ...paramOverrides, seed: state.seed };

let host: THREE.Mesh | null = null;
let field: DropField | null = null;
let live: LiveSim | null = null;
let wet: ReturnType<typeof applyWetness> | null = null;
let wetTex: THREE.DataTexture | null = null;
let baked: Uint8Array | null = null;
let bakedWet: WetSource | null = null;
let liveWet: WetSource | null = null;
/** lecteur du dernier bake et tick du solveur correspondant à τ = 0 */
let player: DropSweatPlayer | null = null;
let bakeStart = 0;
let evalMs = 0;
let ts: TestScene = state.scene === 'glb' ? buildScene('sphere') : buildScene(state.scene, { tilt: state.tilt });
let painter: MaskPainter | null = null;
/** instant (s simulées) où la buée a été effacée pour se reformer ; null = buée établie */
let fogStart: number | null = null;
let frostHold: FrostHold | null = null;
/** scène glb chargée, contenu d'un fichier glissé-déposé (remplace l'url) */
let glb: GlbScene | null = null;
let dropped: { name: string; data: ArrayBuffer } | null = null;
/** support animé (étape 4.2) : matrices du clip, source de pose du live, pose affichée */
let poseData: SkinPoseData | null = null;
let poseSrc: SkinPose | null = null;
let posed: PosedProxy | null = null;
const POROSITY: Record<string, number> = { paint: 0.12, skin: 0.35, stone: 0.9, metal: 0.04 };
/** aspect par preset (rendu seulement, pas de paramètre du solveur) : densité de micro-condensation */
const MICRO: Record<string, number> = { sweat: 0.12, condensation: 0.6, lightRain: 0, storm: 0, viscous: 0, leafRain: 0, dew: 0.35 };

function objectGravity(): [number, number, number] {
  // repère du support : rotation monde de l'hôte (nœuds du glb compris)
  const q = host ? host.getWorldQuaternion(new THREE.Quaternion()).invert() : new THREE.Quaternion().setFromEuler(ts.rotation).invert();
  const g = new THREE.Vector3(0, -9.81, 0).applyQuaternion(q);
  return [g.x, g.y, g.z];
}

/** clé du masque mémorisé : scène, ou fichier pour la scène glb */
const maskKey = () => (state.scene === 'glb' && glb ? `glb:${glb.file}` : state.scene);
async function rebuildScene() {
  player = null; baked = null;
  if (host) {
    if (field) { host.remove(field); field.dispose(); }
    if (glb && host === glb.mesh) scene.remove(glb.root); else scene.remove(host);
    host.geometry.dispose();
    host = null;
  }
  glb = null; poseData = null;
  if (state.scene === 'glb') {
    const src = dropped ? dropped.data.slice(0) : state.glb;
    const name = dropped ? dropped.name : state.glb.split('/').pop()!;
    glb = await loadGlbScene(src, name, state.clip || null, Q.has('uv') ? (Number(Q.get('uv')) ? 1 : 0) : null);
    ts = glb;
    poseData = sampleSkinPose(glb);
  } else ts = buildScene(state.scene, { tilt: state.tilt });
  // proxy soudé partagé par le live et le masque ; masque : ?mask=y+ (procédural, captures), sinon mémoire du navigateur
  painter = new MaskPainter(ts.geometry, proxyFromGeometry(ts.geometry, ts.uvChannel ?? 0));
  const maskSpec = Q.get('mask');
  if (maskSpec) painter.procedural(maskSpec); else if (!painter.load(maskKey()) && ts.mask && params.mode === 'sweat') painter.procedural(ts.mask);
  updateMaskInfo();
  // givre (PLAN §13.4) : seuil de gel par sommet sur la géométrie de rendu, maintien des gouttes gelées
  {
    const grid = new ProxyVertexGrid(painter.proxy), seeds = frostSeed(painter.proxy, { up: (() => { const v = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().setFromEuler(ts.rotation).invert()); return [v.x, v.y, v.z] as [number, number, number]; })() });
    setFrostSeedAttribute(ts.geometry, grid, seeds);
    frostHold = new FrostHold((x, y, z) => { const v = grid.nearest(x, y, z); return v >= 0 ? seeds[v] : 0.5; });
  }
  // ?mat=paint|skin|stone|metal : matériau du support imposé (contrôles visuels)
  const forced = Q.get('mat');
  if (forced && forced in POROSITY) ts.material = forced as typeof ts.material;
  const mat = supportMaterial(ts.material);
  if (glb) {
    host = glb.mesh;
    host.material = mat;
    scene.add(glb.root);
    glb.root.updateMatrixWorld(true);
  } else {
    host = new THREE.Mesh(ts.geometry, mat);
    host.rotation.copy(ts.rotation);
    scene.add(host);
  }
  field = new DropField({ contactAngle: params.contactAngle, maxInstances: 12000 });
  host.add(field);
  wet = null;
  rebuildSim();
  setCam(state.cam);
}

function rebuildSim() {
  if (!host) return;
  const proxy = painter!.proxy; // masque lu par les sites et la pluie à la construction du solveur
  params.gravity = objectGravity();
  live = createLiveSim(ts, proxy, params, state.wetRes);
  // support animé : pose lue avant chaque tick (comme bakeLoop), gouttes affichées sur la pose courante
  poseSrc = poseData && state.animate ? new SkinPose(poseData, proxy) : null;
  posed = poseSrc ? new PosedProxy(proxy) : null;
  updateGlbInfo();
  const { source, texture } = wetSourceFromFloat(live.raster.data, live.raster.width, live.raster.height);
  wetTex = texture;
  liveWet = source;
  if (!wet) wet = applyWetness(host, source, { porosity: POROSITY[ts.material], dryTime: params.dryTime, metersPerUV: ts.metersPerUV, uvChannel: ts.uvChannel ?? 0 });
  applyWetSource();
  wet.setMask(painter!.isFull() ? null : painter!.updateTexture(live.raster));
  wet.uniforms.dryTime.value = params.dryTime;
  wet.uniforms.metersPerUV.value = ts.metersPerUV;
  wet.uniforms.microDensity.value = qn('micro', MICRO[state.preset] ?? 0);
  wet.uniforms.debugView.value = qn('wetdebug', 0);
  wet.uniforms.condensation.value = qn('cond', 1);
  wet.uniforms.regrowTime.value = qn('regrow', 6);
  field!.material.dropUniforms.contactAngle.value = (params.contactAngle * Math.PI) / 180;
  field!.material.dropUniforms.caustic.value = qn('caustic', 0.8);
}

function setCam(name: string) {
  // ?campos=x,y,z : position libre (captures de contrôle)
  const free = Q.get('campos')?.split(',').map(Number);
  const c = free && free.length === 3 && free.every(Number.isFinite) ? free : (ts.cams[name] ?? ts.cams.front);
  camera.position.set(c[0], c[1], c[2]);
  controls.target.copy(ts.target);
  controls.update();
}

/** instant du clip au tick `tick` (calage du clip sur la période de forçage, comme bakeLoop) */
function clipTimeAt(tick: number): number {
  if (!poseSrc) return 0;
  const P = loopTicksOf(params.loopDuration);
  return poseTimeAt(tick, P, poseTiming(poseSrc.duration, P / 120).cycles, poseSrc.duration);
}
function stepSim(n: number) {
  if (!live) return;
  const sim = live.sim, P = loopTicksOf(params.loopDuration);
  for (let k = 0; k < n; k++) {
    if (state.periodic && sim.tick % P === 0) sim.resetForcing(); // comme bakeLoop
    if (poseSrc && posed) { poseSrc.sample(clipTimeAt(sim.tick), posed.pos); sim.setPose(posed.pos); }
    sim.step();
  }
}
function updateGlbInfo() {
  if (!glb) { state.glbInfo = ''; return; }
  const lines = [`${glb.file} : ${live?.proxy.nTris ?? 0} triangles`, ...glb.notes];
  if (poseSrc) {
    const t = poseTiming(poseSrc.duration, loopTicksOf(params.loopDuration) / 120);
    lines.push(`${t.cycles} clip${t.cycles > 1 ? 's' : ''} par boucle de ${params.loopDuration} s${t.stretch !== 1 ? `, temps étiré de ${((t.stretch - 1) * 100).toFixed(1)} %` : ''}`);
  } else if (poseData) lines.push('pose de repos (animation coupée)');
  state.glbInfo = lines.join('\n');
}
/** pose affichée au tick courant : squelette (rendu) et proxy déformé (gouttes live) au même instant du clip */
function applyDisplayPose() {
  if (!glb || !live) return;
  const sk = glb.mesh as THREE.SkinnedMesh;
  if (!poseSrc || !glb.mixer) {
    // support immobile : pose de liaison (celle de la géométrie du solveur), pas l'instant 0 du clip
    if (sk.isSkinnedMesh) { sk.skeleton.pose(); glb.root.updateMatrixWorld(true); }
    return;
  }
  const t = clipTimeAt(live.sim.tick);
  glb.mixer.setTime(t);
  glb.root.updateMatrixWorld(true);
  if (poseSrc && posed) { poseSrc.sample(t, posed.pos); posed.update(); }
}

addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f || !/\.(glb|gltf)$/i.test(f.name)) return;
  dropped = { name: f.name, data: await f.arrayBuffer() };
  state.scene = 'glb';
  await rebuildScene();
  pane?.refresh();
});

await rebuildScene();

// avance initiale (captures reproductibles)
const t0 = performance.now();
stepSim(Math.round(qn('t', 0) / DT));
const warmMs = performance.now() - t0;

// ---------------------------------------------------------------- interface
let pane: any = null;
if (!shot) {
  pane = new Pane({ title: 'Drop_sweat Studio' }) as any;
  const fScene = pane.addFolder({ title: 'Scène' });
  fScene.addBinding(state, 'scene', { options: Object.fromEntries([...SCENES, 'glb'].map((s) => [s, s])) }).on('change', () => rebuildScene());
  fScene.addBinding(state, 'animate', { label: 'animation (glb)' }).on('change', () => { rebuildSim(); });
  fScene.addBinding(state, 'glbInfo', { readonly: true, multiline: true, rows: 4, label: 'glb' });
  fScene.addButton({ title: 'Exporter le glb (atlas de traînées)' }).on('click', () => { void downloadGlb(); });
  fScene.addBinding(state, 'cam', { options: { front: 'front', close: 'close', side: 'side', under: 'under', seam: 'seam', pole: 'pole', top: 'top' } }).on('change', () => setCam(state.cam));
  fScene.addBinding(state, 'tilt', { min: 0, max: 90, step: 1, label: 'inclinaison plan' }).on('change', () => { if (state.scene === 'plane') rebuildScene(); });
  fScene.addBinding(sun.position, 'x', { min: -1, max: 1, label: 'soleil x' });
  fScene.addBinding(sun.position, 'z', { min: -1, max: 1, label: 'soleil z' });

  const fSim = pane.addFolder({ title: 'Simulation' });
  fSim.addBinding(state, 'preset', { options: Object.fromEntries(PRESET_NAMES.map((s) => [s, s])) }).on('change', () => {
    params = { ...DEFAULT_PARAMS, ...PRESETS[state.preset], ...paramOverrides, seed: state.seed };
    rebuildSim(); pane!.refresh();
  });
  fSim.addBinding(state, 'seed', { min: 1, max: 999, step: 1 }).on('change', () => { params.seed = state.seed; rebuildSim(); });
  fSim.addBinding(state, 'playing', { label: 'lecture' });
  fSim.addBinding(state, 'speed', { min: 0.25, max: 4, label: 'vitesse' });
  fSim.addBinding(state, 'intensity', { min: 0, max: 1, label: 'intensité' });
  fSim.addButton({ title: 'Redémarrer' }).on('click', () => rebuildSim());
  fSim.addButton({ title: 'Pas à pas (1 tick)' }).on('click', () => stepSim(1));
  fSim.addButton({ title: '+5 s' }).on('click', () => stepSim(600));

  const live_ = (k: keyof DropParams, o: any = {}, rebuild = false) => (f: any) => f.addBinding(params, k, o).on('change', () => {
    if (!live) return;
    if (rebuild) rebuildSim(); else { live.sim.p = { ...params, gravity: live.sim.p.gravity }; live.sim.applyParams(); live.sim.setGravity(...objectGravity()); }
    if (k === 'dryTime' && wet) wet.uniforms.dryTime.value = params.dryTime;
    if (k === 'contactAngle' && field) field.material.dropUniforms.contactAngle.value = (params.contactAngle * Math.PI) / 180;
  });
  const fE = pane.addFolder({ title: 'Émission', expanded: false });
  live_('mode', { options: { sueur: 'sweat', pluie: 'rain', les_deux: 'both' } }, true)(fE);
  live_('siteDensity', { min: 1000, max: 80000, step: 500 }, true)(fE);
  live_('growthRate', { min: 1e-11, max: 5e-9 })(fE);
  live_('rainRate', { min: 0, max: 120 }, true)(fE);
  const fG = pane.addFolder({ title: 'Glisse', expanded: false });
  live_('pinRadius', { min: 0.5, max: 4 })(fG);
  live_('wetPinScale', { min: 0.05, max: 1 })(fG);
  live_('mobility', { min: 0.01, max: 0.6 })(fG);
  live_('wanderAmp', { min: 0, max: 1.5 })(fG);
  live_('wanderFreq', { min: 10, max: 400 })(fG);
  live_('wetAttract', { min: 0, max: 3 })(fG);
  const fT = pane.addFolder({ title: 'Traînées', expanded: false });
  live_('filmThickness', { min: 0, max: 5e-5 })(fT);
  live_('trailWidth', { min: 0.2, max: 1.2 })(fT);
  live_('dryTime', { min: 0.5, max: 60 })(fT);
  live_('beadFraction', { min: 0, max: 1 })(fT);
  live_('evaporation', { min: 0, max: 5e-5 })(fT);
  const fS = pane.addFolder({ title: 'Surplombs', expanded: false });
  live_('hangRadius', { min: 1, max: 5 })(fS);
  live_('detachFraction', { min: 0.1, max: 1 })(fS);
  live_('edgeAngle', { min: 10, max: 120 })(fS);
  live_('edgeEscapeSpeed', { min: 0, max: 1 })(fS);
  const fA = pane.addFolder({ title: 'Aspect', expanded: false });
  live_('contactAngle', { min: 20, max: 110 })(fA);
  fA.addBinding(field!.material.dropUniforms.refract, 'value', { min: 0, max: 3, label: 'réfraction' });
  fA.addBinding(field!.material.dropUniforms.rimDark, 'value', { min: 0, max: 1, label: 'bord sombre' });
  fA.addBinding(wet!.uniforms.darken, 'value', { min: 0, max: 1, label: 'assombrissement' });
  fA.addBinding(wet!.uniforms.porosity, 'value', { min: 0, max: 1, label: 'porosité' });
  fA.addBinding(wet!.uniforms.filmHeight, 'value', { min: 0, max: 5, label: 'relief film' });
  fA.addBinding(wet!.uniforms.microDensity, 'value', { min: 0, max: 1, label: 'micro-condensation' });
  fA.addBinding(wet!.uniforms.regrowTime, 'value', { min: 0.5, max: 30, label: 'repousse (s)' });
  fA.addBinding(wet!.uniforms.condensation, 'value', { min: 0, max: 1, label: 'buée' });
  fA.addBinding(wet!.uniforms.fogScale, 'value', { min: 0.3, max: 3, label: 'taille buée' });
  fA.addBinding(wet!.uniforms.fogVeil, 'value', { min: 0, max: 2, label: 'voile' });
  fA.addBinding(state, 'frost', { min: 0, max: 1, label: 'givre' });
  fA.addBinding(state, 'frostRate', { min: -0.2, max: 0.2, label: 'vitesse givre /s' });
  fA.addButton({ title: 'Rembuer' }).on('click', () => { fogStart = live ? live.sim.tick * DT : 0; });
  fA.addBinding(field!.material.dropUniforms.caustic, 'value', { min: 0, max: 2, label: 'caustique' });
  fA.addBinding(field!.material.dropUniforms.capillaryLength, 'value', { min: 0.0005, max: 0.01, step: 0.0001, label: 'long. capillaire (m)' });
  fA.addBinding(field!.material.dropUniforms.sag, 'value', { min: 0, max: 3, label: 'affaissement' });
  const fM = pane.addFolder({ title: 'Masque', expanded: state.paint || state.showMask });
  fM.addBinding(state, 'paint', { label: 'pinceau' }).on('change', () => setPaintMode());
  fM.addBinding(state, 'brushMode', { options: { peindre: 'paint', effacer: 'erase' }, label: 'mode' });
  fM.addBinding(state, 'brushMm', { min: 2, max: 80, step: 1, label: 'rayon (mm)' });
  fM.addBinding(state, 'brushStrength', { min: 0.05, max: 1, label: 'force' });
  fM.addBinding(state, 'showMask', { label: 'afficher' }).on('change', () => { maskOverlay.value = state.showMask ? 1 : 0; });
  fM.addButton({ title: 'Tout émettre' }).on('click', () => { painter!.fill(1); commitMask(); });
  fM.addButton({ title: 'Rien' }).on('click', () => { painter!.fill(0); commitMask(); });
  fM.addButton({ title: 'Inverser' }).on('click', () => { painter!.invert(); commitMask(); });
  fM.addBinding(state, 'maskInfo', { readonly: true, label: '' });

  const fB = pane.addFolder({ title: 'Bake' });
  fB.addButton({ title: 'Baker la boucle' }).on('click', () => startBake());
  fB.addBinding(state, 'bakeRes', { options: { '1024²': 1024, '2048²': 2048, '4096²': 4096 }, label: 'carte' });
  fB.addBinding(state, 'showBaked', { label: 'carte bakée' }).on('change', () => applyWetSource());
  fB.addBinding(state, 'source', { options: { live: 'live', fichier: 'file' }, label: 'lecture' }).on('change', () => applyWetSource());
  fB.addBinding(state, 'periodic', { label: 'forçage périodique' }).on('change', () => rebuildSim());
  fB.addButton({ title: 'Télécharger .dsweat' }).on('click', () => downloadBake());
  fB.addBinding(state, 'bake', { readonly: true, multiline: true, rows: 7, label: '' });
  const fD = pane.addFolder({ title: 'Diagnostic' });
  fD.addBinding(state, 'stats', { readonly: true, multiline: true, rows: 7, label: '' });
}

// ---------------------------------------------------------------- masque peint
maskOverlay.value = state.showMask ? 1 : 0;
// contrôle automatique du pinceau (tests Playwright) : part émettrice et réglages
(window as any).__mask = { state, coverage: () => (painter ? +painter.coverage().toFixed(4) : null), setPaint: (on: boolean) => { state.paint = on; setPaintMode(); } };
function updateMaskInfo() {
  if (painter) state.maskInfo = painter.isFull() ? 'émet partout' : `émet sur ${(painter.coverage() * 100).toFixed(0)} % de la surface`;
}
/** fin de trait : mémoire du navigateur, solveur live reconstruit (sites et pluie suivent le masque) */
function commitMask() {
  painter!.save(maskKey());
  updateMaskInfo();
  rebuildSim();
}
const brush = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicNodeMaterial({ color: 0x66ccff, wireframe: true, transparent: true, opacity: 0.5, depthTest: false }));
brush.visible = false;
scene.add(brush);
function setPaintMode() {
  // clic gauche réservé au pinceau ; la vue tourne au clic droit, zoom à la molette
  controls.mouseButtons = state.paint
    ? { LEFT: -1 as any, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
    : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  if (state.paint && !state.showMask) { state.showMask = true; maskOverlay.value = 1; }
  if (!state.paint) brush.visible = false;
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hitLocal = new THREE.Vector3();
let stroking = false, strokeTouched = 0;
function pick(e: PointerEvent): boolean {
  if (!host) return false;
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObject(host, false)[0];
  if (!hit || !hit.face || !hit.barycoord) { brush.visible = false; return false; }
  brush.position.copy(hit.point);
  brush.scale.setScalar(state.brushMm * 1e-3);
  brush.visible = true;
  // point de repos sous le pinceau (le masque est défini sur la géométrie de repos, même si le support est posé)
  const P = host.geometry.getAttribute('position'), b = hit.barycoord, f = hit.face;
  hitLocal.set(0, 0, 0)
    .addScaledVector(new THREE.Vector3().fromBufferAttribute(P, f.a), b.x)
    .addScaledVector(new THREE.Vector3().fromBufferAttribute(P, f.b), b.y)
    .addScaledVector(new THREE.Vector3().fromBufferAttribute(P, f.c), b.z);
  return true;
}
function dab() { strokeTouched += painter!.dab(hitLocal, state.brushMm * 1e-3, state.brushStrength, state.brushMode === 'erase'); }
canvas.addEventListener('pointerdown', (e) => {
  if (!state.paint || e.button !== 0 || !pick(e)) return;
  stroking = true; strokeTouched = 0;
  canvas.setPointerCapture(e.pointerId);
  dab();
});
canvas.addEventListener('pointermove', (e) => {
  if (!state.paint) return;
  if (pick(e) && stroking) dab();
});
const endStroke = (e: PointerEvent) => {
  if (!stroking) return;
  stroking = false;
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  if (strokeTouched) commitMask();
};
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

// ---------------------------------------------------------------- bake
/** carte d'humidité affichée : live, ou celle du dernier bake si demandé */
function applyWetSource() {
  if (!wet) return;
  const s = (state.showBaked || (state.source === 'file' && player)) && bakedWet ? bakedWet : liveWet;
  if (s) wet.setSource(s);
}
let baking = false;
let bakeDone = !Q.has('bake');
function startBake() {
  if (baking) return;
  baking = true; baked = null;
  const g = ts.geometry;
  const req = {
    positions: Float32Array.from(g.getAttribute('position').array as Float32Array),
    indices: g.index ? Uint32Array.from(g.index.array as ArrayLike<number>) : null,
    uvs: g.getAttribute(uvAttrOf(ts)) ? Float32Array.from(g.getAttribute(uvAttrOf(ts)).array as Float32Array) : null,
    uvChannel: ts.uvChannel ?? 0,
    params: { ...params, gravity: objectGravity() }, wetRes: state.bakeRes, metersPerUV: ts.metersPerUV,
    mask: painter!.isFull() ? null : painter!.toSource(),
    pose: poseSrc ? poseData : null,
  };
  const w = new Worker(new URL('./bakeWorker.ts', import.meta.url), { type: 'module' });
  const t0 = performance.now();
  state.bake = 'bake en cours…';
  w.onmessage = (e) => {
    const m = e.data;
    if (m.kind === 'progress') { state.bake = m.msg; return; }
    baking = false; w.terminate(); bakeDone = true;
    if (m.kind === 'error') { state.bake = `échec : ${m.msg}`; console.error(m.msg); return; }
    const r = m.report;
    const f = useBaked(m.bytes, r.periods * loopTicksOf(params.loopDuration));
    const kind = r.kind === 'exact' ? `exacte${r.cycle > 1 ? `, ${r.cycle} périodes` : ''}` : 'approchée';
    state.bake = `boucle ${kind} ${(r.loopTicks / 120).toFixed(1)} s
` +
      (r.kind === 'exact' ? `convergée en ${r.periods} périodes
` : `${r.stitched} raccords, ${r.periods} périodes
`) +
      `pistes ${r.tracks}  arcs ${r.arcs}
clés ${r.keys}
` +
      `simultanées max ${r.maxConcurrent}
` +
      (r.pose ? `clip « ${r.pose.clip} » × ${r.pose.cycles}${r.pose.stretch !== 1 ? ` (étiré ${((r.pose.stretch - 1) * 100).toFixed(1)} %)` : ''}
` : '') +
      `fichier ${(r.bytes / 1e6).toFixed(2)} Mo${f.mask ? `, masque ${f.mask.width}²` : ''}
` +
      `durée ${((performance.now() - t0) / 1000).toFixed(1)} s, solveur ${m.engine === 'wasm' ? 'Rust (WebAssembly)' : 'TypeScript'}`;
    (window as any).__bake = { ...r, hashes: undefined, engine: m.engine };
  };
  w.postMessage(req);
}
/**
 * Fichier baké joué sur le support courant (bake du Studio, ou `?dsweat=<url>` : fichier du bake en ligne de commande).
 * `start` : tick du solveur live correspondant à τ = 0.
 */
function useBaked(bytes: Uint8Array, start: number) {
  baked = bytes;
  const f = decodeDsweat(bytes);
  // lecteur sur le même hôte, le même champ de gouttes et le même matériau : seule la source change
  player = new DropSweatPlayer(parseDropSweat(bytes), host!, { field: field!, wet: wet!, renderer, onWarning: (w) => console.warn(w) });
  bakeStart = start;
  if (f.wetMap) {
    const meta = parseMeta(f);
    bakedWet?.texture.dispose();
    bakedWet = wetSourceFromImage(f.wetMap.data, f.wetMap.width, f.wetMap.height, meta.loopDuration).source;
    applyWetSource();
  }
  return f;
}
function downloadBake() {
  if (!baked) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([baked as BlobPart], { type: 'application/octet-stream' }));
  a.download = `${state.scene}-${state.preset}-${state.seed}.dsweat`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/**
 * Export du support tel que baké (étape 4.3) : géométrie dédoublée aux coutures et atlas des traînées dans son canal,
 * squelette en pose de liaison, clips du fichier, matériau d'origine ; le champ de gouttes n'est pas exporté.
 */
async function exportGlb(): Promise<ArrayBuffer | null> {
  if (!glb) return null;
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const mesh = glb.mesh, mat = mesh.material, sk = mesh as THREE.SkinnedMesh;
  if (field) mesh.remove(field);
  mesh.material = glb.sourceMaterial;
  // affichage du masque peint : attribut propre au Studio, pas exporté
  const dsMask = mesh.geometry.getAttribute('dsMask');
  if (dsMask) mesh.geometry.deleteAttribute('dsMask');
  if (sk.isSkinnedMesh) sk.skeleton.pose();
  glb.root.updateMatrixWorld(true);
  try {
    const out = await new GLTFExporter().parseAsync(glb.root, { binary: true, animations: glb.clip ? [glb.clip] : [] });
    return out as ArrayBuffer;
  } finally {
    mesh.material = mat;
    if (dsMask) mesh.geometry.setAttribute('dsMask', dsMask);
    if (field) mesh.add(field);
    applyDisplayPose();
  }
}
async function downloadGlb() {
  const bytes = await exportGlb();
  if (!bytes || !glb) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
  a.download = glb.file.replace(/\.glb$/i, '') + (glb.generatedUV ? '-uv' : '') + '.glb';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/** empreinte SHA-256 et taille du dernier bake (parité avec le bake en ligne de commande, tools/bake-cli) */
(window as any).__bakeDigest = async () => {
  if (!baked) return null;
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', baked as BufferSource));
  return { bytes: baked.length, sha256: Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('') };
};
/** matrices d'os du clip échantillonnées (comparaison avec l'échantillonnage sans three du bake en ligne de commande) */
(window as any).__poseMatrices = () => (poseData ? Array.from(poseData.matrices) : null);
/**
 * outillage des captures : solveur live courant, ticks à la demande (lecture arrêtée en mode capture), caméra libre
 * (position et cible dans le repère du support, comme les positions du solveur)
 */
(window as any).__live = {
  get: () => live,
  step: (n: number) => stepSim(n),
  look: (pos: number[], target: number[]) => {
    host!.updateWorldMatrix(true, false);
    camera.position.set(pos[0], pos[1], pos[2]).applyMatrix4(host!.matrixWorld);
    controls.target.set(target[0], target[1], target[2]).applyMatrix4(host!.matrixWorld);
    controls.update();
  },
};
(window as any).__exportGlb = async () => { const b = await exportGlb(); return b ? Array.from(new Uint8Array(b)) : null; };
if (Q.has('bake')) startBake();
else if (Q.has('dsweat')) {
  // fichier baké ailleurs (bake en ligne de commande) : joué tel quel, τ = temps simulé (`t=` choisit l'instant)
  const url = Q.get('dsweat')!;
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const f = useBaked(bytes, 0);
  state.bake = `fichier ${url.split('/').pop()}\nboucle ${parseMeta(f).loopDuration} s, ${f.tracks.count} pistes\nfichier ${(bytes.length / 1e6).toFixed(2)} Mo`;
}

// ---------------------------------------------------------------- boucle
const timer = new THREE.Timer();
let acc = 0, frames = 0, lastUpload = 0, tickMs = 0;
renderer.setAnimationLoop(() => {
  timer.update();
  const dt = Math.min(0.1, timer.getDelta());
  if (live && state.playing) {
    acc += dt * state.speed;
    let n = Math.floor(acc / DT);
    acc -= n * DT;
    if (n > 8) { n = 8; acc = 0; }
    const ts0 = performance.now();
    stepSim(n);
    if (n) tickMs = tickMs * 0.9 + ((performance.now() - ts0) / n) * 0.1;
  }
  if (live && field && wet && wetTex) {
    const sim = live.sim;
    applyDisplayPose();
    if (state.source === 'file' && player) {
      // même instant que le live : τ = (tick − début de l'enregistrement) modulo la boucle
      player.intensity = state.intensity;
      player.seek((sim.tick - bakeStart) / 120);
      player.update(0, camera);
      evalMs = evalMs * 0.9 + player.stats.evalMs * 0.1;
    } else {
      let n = fillFromSim(sim, field, state.intensity, posed, live.blend);
      if (frostHold && (state.frost > 0 || frostHold.frozenCount > 0)) {
        frostHold.frost = state.frost;
        n = frostHold.apply(field, n, field.ids, dt);
        field.commit(n);
      }
    }
    if (state.frostRate) state.frost = Math.min(1, Math.max(0, state.frost + state.frostRate * dt));
    wet.uniforms.frost.value = state.frost;
    if (player) player.frost = state.frost;
    // direction de la lumière dans l'espace local du support (le champ de gouttes est son enfant)
    const ld = field.material.dropUniforms.lightDir.value;
    ld.copy(sun.position).normalize().applyQuaternion(host!.quaternion.clone().invert());
    if (state.source !== 'file' || !player) {
      wet.uniforms.time.value = sim.tick * DT;
      wet.uniforms.intensity.value = Math.min(1, state.intensity * 1.5);
      wet.uniforms.microMask.value = 1;
      wet.uniforms.wetOverride.value = -1;
    }
    // âge de la buée : ?fogage=s fixe (captures), sinon temps écoulé depuis « rembuer »
    wet.uniforms.fogAge.value = Q.has('fogage') ? qn('fogage', 1e6) : fogStart === null ? 1e6 : sim.tick * DT - fogStart;
    const now = performance.now();
    if (live.raster.dirty && (now - lastUpload > 50 || shot)) {
      live.raster.applyDilation();
      wetTex.needsUpdate = true; live.raster.dirty = false; lastUpload = now;
    }
    const s = sim.stats;
    state.stats = `t ${(sim.tick * DT).toFixed(1)} s   gouttes ${sim.alive}   arcs ${sim.arcCount}\n` +
      `émises ${s.emitted}  fusions ${s.merged}  perles ${s.beads}\n` +
      `détachées ${s.detached}  arêtes ${s.edgeEscapes}  atterries ${s.landed}\n` +
      `sauts coque ${s.shellJumps}  croisements max ${s.maxCrossings}\n` +
      `tick ${tickMs.toFixed(3)} ms   sites ${sim.siteCount}\n` +
      `proxy ${live.proxy.nTris} tri  bords ${live.proxy.boundaryEdges}  coques ${live.proxy.shells}\n` +
      `humidité : ${sim.wet.size} cellules` +
      (player ? `
fichier τ ${player.time.toFixed(2)} s  niveau ${player.stats.lod}  éval ${evalMs.toFixed(3)} ms` : '');
    if (!shot) hud.textContent = `${backend}  ${field.instanceCount} instances  ${state.source === 'file' && player ? 'fichier' : 'live'}`;
  }
  controls.update();
  renderer.render(scene, camera);
  if (++frames >= 3 && bakeDone && !(window as any).__ready) {
    const sim = live!.sim;
    (window as any).__info = { uv: glb ? { channel: ts.uvChannel ?? 0, generated: glb.generatedUV, uv0: glb.uvAudit.ok ? 'ok' : glb.uvAudit.reasons.join(', ') } : null, clip: poseSrc ? { name: poseSrc.name, t: +clipTimeAt(sim.tick).toFixed(3) } : null, mask: painter && !painter.isFull() ? +painter.coverage().toFixed(3) : null, backend, src: state.source === 'file' && player ? 'file' : 'live', tau: player ? +player.time.toFixed(3) : null, instances: field!.instanceCount, t: +(sim.tick * DT).toFixed(2), alive: sim.alive, arcs: sim.arcCount, merged: sim.stats.merged, detached: sim.stats.detached, warmMs: Math.round(warmMs), tickMs: +(warmMs / Math.max(1, sim.tick)).toFixed(3) };
    (window as any).__ready = true;
  }
  pane?.refresh();
});
