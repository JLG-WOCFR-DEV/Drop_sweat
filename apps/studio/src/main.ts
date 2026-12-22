import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Pane } from 'tweakpane';
import { DropField, DropSweatPlayer, FrostHold, objectUp, ProxyVertexGrid, setFrostSeedAttribute, applyWetness, parseDropSweat, wetSourceFromFloat, wetSourceFromImage, type WetSource } from '@drop-sweat/three';
import { PRESETS, PRESET_NAMES, frostSeed, DEFAULT_PARAMS, DT, loopTicksOf, type DropParams } from '@drop-sweat/core';
import { SkinPose, poseTiming, poseTimeAt, type SkinPoseData } from '@drop-sweat/bake';
import { buildScene, supportMaterial, maskOverlay, uvAttrOf, SCENES, type TestScene } from './scenes.ts';
import { MaskPainter } from './maskPaint.ts';
import { proxyFromGeometry, createLiveSim, fillFromSim, PosedProxy, type LiveSim } from './simBridge.ts';
import { loadGlbScene, sampleSkinPose, type GlbScene } from './glbScene.ts';
import { kindOfFile, supportMismatch } from './loopFile.ts';
import { notify, clearNotice, reasonOf } from './notice.ts';
import { computeBakeFingerprint, bakedFilename, type BakeInputSpec, type BakeSnapshot, type BakeStatus } from './bakeState.ts';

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
const lightMode = qs('light', 'ref'); // ref | env | off | red | shadow (lot 6.4a)
scene.background = new THREE.Color(lightMode === 'off' || lightMode === 'red' ? 0x000000 : 0x15181c);
const pmrem = new THREE.PMREMGenerator(renderer);
const envTex = lightMode === 'off' || lightMode === 'red' ? null : pmrem.fromScene(new RoomEnvironment(), 0.02).texture;
scene.environment = envTex;
scene.environmentIntensity = envTex ? 0.9 : 0;
// rotation de l'environnement (degrés) : sort le plafonnier de la réflexion directe des caméras de référence
scene.environmentRotation.set((qn('envx', 60) * Math.PI) / 180, (qn('envy', 45) * Math.PI) / 180, 0);
const sun = new THREE.DirectionalLight(lightMode === 'red' ? 0xff0808 : 0xffffff, lightMode === 'off' || lightMode === 'env' ? 0 : 2.2);
sun.position.set(0.4, 0.8, 0.5);
if (lightMode === 'shadow') {
  renderer.shadowMap.enabled = true;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 0.05;
  sun.shadow.camera.far = 3;
  sun.shadow.camera.left = -0.35;
  sun.shadow.camera.right = 0.35;
  sun.shadow.camera.top = 0.35;
  sun.shadow.camera.bottom = -0.35;
  const occluder = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), new THREE.MeshBasicMaterial({ color: 0x111111, side: THREE.DoubleSide }));
  occluder.position.copy(sun.position).normalize().multiplyScalar(0.55);
  occluder.lookAt(0, 0, 0);
  occluder.castShadow = true;
  scene.add(occluder);
}
scene.add(sun);
/** présence de lumière directe non masquée pour le shader des gouttes (lot 6.4a) */
const defaultDirectLight = lightMode === 'ref' || lightMode === 'red' ? 1 : 0;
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
  bakeStatus: 'à calculer' as BakeStatus,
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
// Identité d'objet conservée pour les liaisons Tweakpane (6.1a) : toujours muter sur place via Object.assign
const params: DropParams = { ...DEFAULT_PARAMS, ...PRESETS[state.preset], ...paramOverrides, seed: state.seed };
// État d'aspect persistant lié aux curseurs Tweakpane (6.1a) : survit aux reconstructions de field et wet
const aspect = {
  refract: 1,
  rimDark: 0.7,
  darken: 0.6,
  porosity: 0.12,
  filmHeight: 1,
  microDensity: qn('micro', 0.12),
  regrowTime: qn('regrow', 6),
  condensation: qn('cond', 1),
  fogScale: 1,
  fogVeil: 1,
  caustic: qn('caustic', 0.8),
  directLight: qn('direct', defaultDirectLight),
  causticGain: qn('causticgain', 2.5),
  rimSide: qn('rimside', 1),
  rimView: qn('rimview', 0.7),
  capillaryLength: 0.0027,
  sag: 1,
};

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
let activeWorker: Worker | null = null;
let bakeRevision = 0;
let inFlightBake: BakeSnapshot | null = null;
let bakedSnapshot: BakeSnapshot | null = null;
let bakeDone = !Q.has('bake');
/** panneau Tweakpane, construit après la première scène (null d'ici là, et toujours en mode capture) */
let pane: any = null;
let downloadBtn: any = null;
let cancelBakeBtn: any = null;
let evalMs = 0;
let ts: TestScene = state.scene === 'glb' ? buildScene('sphere') : buildScene(state.scene, { tilt: state.tilt });
let painter: MaskPainter | null = null;
/** instant (s simulées) où la buée a été effacée pour se reformer ; null = buée établie */
let fogStart: number | null = null;
let frostHold: FrostHold | null = null;
let liveFrostSeeds: Float32Array | null = null;
const liveAnchors = { tri: new Int32Array(12000), uv: new Float32Array(24000) };
/** scène glb chargée, contenu d'un fichier glissé-déposé (remplace l'url) */
let glb: GlbScene | null = null;
interface DroppedFile { name: string; data: ArrayBuffer }
let dropped: DroppedFile | null = null;
/** support affiché : rétabli dans le panneau si un chargement échoue ; numéro du dernier changement demandé */
let shown: { scene: string; dropped: DroppedFile | null } = { scene: 'sphere', dropped: null };
let sceneRevision = 0;
/** support animé (étape 4.2) : matrices du clip, source de pose du live, pose affichée */
let poseData: SkinPoseData | null = null;
let poseSrc: SkinPose | null = null;
let posed: PosedProxy | null = null;
const POROSITY: Record<string, number> = { paint: 0.12, skin: 0.35, stone: 0.9, metal: 0.04 };
/** aspect par preset (rendu seulement, pas de paramètre du solveur) : densité de micro-condensation */
const MICRO: Record<string, number> = { sweat: 0.12, condensation: 0.6, lightRain: 0, storm: 0, viscous: 0, leafRain: 0, dew: 0.35 };
aspect.microDensity = qn('micro', MICRO[state.preset] ?? 0);

function syncAspect() {
  if (field) {
    const du = field.material.dropUniforms;
    du.contactAngle.value = (params.contactAngle * Math.PI) / 180;
    du.refract.value = aspect.refract;
    du.rimDark.value = aspect.rimDark;
    du.caustic.value = aspect.caustic;
    du.directLight.value = aspect.directLight;
    du.causticGain.value = aspect.causticGain;
    du.rimSide.value = aspect.rimSide;
    du.rimView.value = aspect.rimView;
    du.capillaryLength.value = aspect.capillaryLength;
    du.sag.value = aspect.sag;
  }
  if (wet) {
    const wu = wet.uniforms;
    wu.dryTime.value = params.dryTime;
    wu.metersPerUV.value = ts.metersPerUV;
    wu.darken.value = aspect.darken;
    wu.porosity.value = aspect.porosity;
    wu.filmHeight.value = aspect.filmHeight;
    wu.microDensity.value = aspect.microDensity;
    wu.regrowTime.value = aspect.regrowTime;
    wu.condensation.value = aspect.condensation;
    wu.fogScale.value = aspect.fogScale;
    wu.fogVeil.value = aspect.fogVeil;
    wu.debugView.value = qn('wetdebug', 0);
  }
}

function applyPreset(name: string) {
  state.preset = name;
  Object.assign(params, DEFAULT_PARAMS, PRESETS[name] ?? {}, paramOverrides, { seed: state.seed });
  if (!Q.has('micro')) aspect.microDensity = MICRO[name] ?? 0;
  rebuildSim();
  pane?.refresh();
}

function objectGravity(): [number, number, number] {
  // repère du support : rotation monde de l'hôte (nœuds du glb compris)
  const q = host ? host.getWorldQuaternion(new THREE.Quaternion()).invert() : new THREE.Quaternion().setFromEuler(ts.rotation).invert();
  const g = new THREE.Vector3(0, -9.81, 0).applyQuaternion(q);
  return [g.x, g.y, g.z];
}

/** clé du masque mémorisé : scène, ou fichier pour la scène glb */
const maskKey = () => (state.scene === 'glb' && glb ? `glb:${glb.file}` : state.scene);
/** géométries, matériaux et textures d'un fichier glb retiré de la scène */
function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const v of Object.values(mat)) if ((v as THREE.Texture)?.isTexture) (v as THREE.Texture).dispose();
      mat.dispose();
    }
  });
}
/** retire le support affiché et libère tout ce qui lui appartient sur la carte graphique */
function clearScene() {
  player?.dispose();
  player = null; baked = null; bakedSnapshot = null;
  bakedWet?.texture.dispose();
  bakedWet = null;
  if (host) {
    if (field) { host.remove(field); field.dispose(); }
    wet?.restore();
    (host.material as THREE.Material).dispose();
    if (glb) { glb.mesh.material = glb.sourceMaterial; scene.remove(glb.root); disposeTree(glb.root); } else { scene.remove(host); host.geometry.dispose(); }
  }
  wetTex?.dispose();
  painter?.dispose();
  host = null; field = null; wet = null; wetTex = null; liveWet = null; live = null; painter = null;
  glb = null; poseData = null;
}
/**
 * Affiche la scène choisie. Un glb est chargé d'abord : l'ancien support reste à l'écran jusque-là, et pour de bon si le
 * fichier est illisible. Un changement demandé pendant le chargement l'emporte sur lui.
 */
async function rebuildScene() {
  const revision = ++sceneRevision;
  let nextGlb: GlbScene | null = null, nextPose: SkinPoseData | null = null;
  if (state.scene === 'glb') {
    const src = dropped ? dropped.data.slice(0) : state.glb;
    const name = dropped ? dropped.name : state.glb.split('/').pop()!;
    notify(`Chargement de ${name}…`, 'busy');
    try {
      nextGlb = await loadGlbScene(src, name, state.clip || null, Q.has('uv') ? (Number(Q.get('uv')) ? 1 : 0) : null);
      if (revision !== sceneRevision) { disposeTree(nextGlb.root); return; }
      nextPose = sampleSkinPose(nextGlb);
    } catch (e) {
      if (shot) throw e; // une capture ne montre jamais un autre support que celui demandé
      if (revision !== sceneRevision) return;
      state.scene = shown.scene;
      dropped = shown.dropped;
      notify(`${name} non chargé : ${reasonOf(e)}. Glisser un .glb dans la fenêtre pour en choisir un autre.`, 'error');
      pane?.refresh();
      if (host) return;
    }
  }
  if (nextGlb) clearNotice();
  cancelBake(false);
  clearScene();
  glb = nextGlb; poseData = nextPose;
  ts = nextGlb ?? buildScene(state.scene, { tilt: state.tilt });
  shown = { scene: state.scene, dropped };
  // proxy soudé partagé par le live et le masque ; masque : ?mask=y+ (procédural, captures), sinon mémoire du navigateur
  painter = new MaskPainter(ts.geometry, proxyFromGeometry(ts.geometry, ts.uvChannel ?? 0));
  const maskSpec = Q.get('mask');
  if (maskSpec) painter.procedural(maskSpec); else if (!painter.load(maskKey()) && ts.mask && params.mode === 'sweat') painter.procedural(ts.mask);
  updateMaskInfo();
  // ?mat=paint|skin|stone|metal : matériau du support imposé (contrôles visuels)
  const forced = Q.get('mat');
  if (forced && forced in POROSITY) ts.material = forced as typeof ts.material;
  aspect.porosity = POROSITY[ts.material] ?? 0.12;
  const mat = supportMaterial(ts.material);
  if (glb) {
    host = glb.mesh;
    host.material = mat;
    scene.add(glb.root);
    glb.root.updateMatrixWorld(true);
  } else {
    host = new THREE.Mesh(ts.geometry, mat);
    host.rotation.copy(ts.rotation);
    host.receiveShadow = lightMode === 'shadow';
    scene.add(host);
  }
  if (glb && lightMode === 'shadow') host.receiveShadow = true;
  // givre (PLAN §13.4) : seuil de gel par sommet sur la géométrie de rendu (haut du monde vu du support, nœuds du glb
  // compris), maintien des gouttes gelées
  {
    const grid = new ProxyVertexGrid(painter.proxy), seeds = frostSeed(painter.proxy, { up: objectUp(host) });
    liveFrostSeeds = seeds;
    setFrostSeedAttribute(ts.geometry, grid, seeds);
    frostHold = new FrostHold((x, y, z) => { const v = grid.nearest(x, y, z); return v >= 0 ? seeds[v] : 0.5; });
  }
  field = new DropField({ contactAngle: params.contactAngle, maxInstances: 12000 });
  host.add(field);
  rebuildSim();
  setCam(state.cam);
}

function rebuildSim() {
  if (!host) return;
  const proxy = painter!.proxy; // masque lu par les sites et la pluie à la construction du solveur
  params.gravity = objectGravity();
  live = createLiveSim(ts, proxy, params, state.wetRes);
  frostHold?.reset();
  // support animé : pose lue avant chaque tick (comme bakeLoop), gouttes affichées sur la pose courante
  poseSrc = poseData && state.animate ? new SkinPose(poseData, proxy) : null;
  posed = poseSrc ? new PosedProxy(proxy) : null;
  updateGlbInfo();
  const { source, texture } = wetSourceFromFloat(live.raster.data, live.raster.width, live.raster.height);
  const previousTex = wetTex;
  wetTex = texture;
  liveWet = source;
  if (!wet) wet = applyWetness(host, source, { porosity: aspect.porosity, dryTime: params.dryTime, metersPerUV: ts.metersPerUV, uvChannel: ts.uvChannel ?? 0 });
  applyWetSource();
  previousTex?.dispose(); // 16 Mo à 1024² : une par reconstruction (curseur, trait de pinceau) sinon
  wet.setMask(painter!.isFull() ? null : painter!.updateTexture(live.raster));
  syncAspect();
  refreshBakeStatus();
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
  if (f) await openFile(f.name, await f.arrayBuffer());
});
/** fichier déposé : modèle affiché, ou boucle jouée sur le support courant */
async function openFile(name: string, data: ArrayBuffer) {
  const kind = kindOfFile(name);
  if (kind === 'unknown') { notify(`${name} : type non pris en charge. Déposer un modèle .glb ou une boucle .dsweat.`, 'error'); return; }
  if (kind === 'model') {
    dropped = { name, data };
    state.scene = 'glb';
    await rebuildScene();
  } else openLoop(name, new Uint8Array(data));
  pane?.refresh();
}
function openLoop(name: string, bytes: Uint8Array) {
  try {
    cancelBake(false);
    const { file: f, meta } = useBaked(bytes, live ? live.sim.tick : 0);
    bakedSnapshot = null; // fichier d'ailleurs : rien à comparer aux réglages du panneau
    state.source = 'file';
    state.bake = `fichier ${name}\nboucle ${meta.loopDuration} s, ${f.tracks.count} pistes\nfichier ${(bytes.length / 1e6).toFixed(2)} Mo`;
    applyWetSource();
    refreshBakeStatus();
    const g = host!.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const off = supportMismatch(meta.mesh, g.boundingBox!.min.toArray(), g.boundingBox!.max.toArray());
    if (off) notify(`${name} : ${off}. Afficher d'abord le bon modèle.`, 'error');
    else notify(`${name} : boucle de ${meta.loopDuration} s en lecture.`);
  } catch (e) {
    notify(`${name} non chargé : ${reasonOf(e)}.`, 'error');
  }
}

await rebuildScene();

// avance initiale (captures reproductibles)
const t0 = performance.now();
stepSim(Math.round(qn('t', 0) / DT));
const warmMs = performance.now() - t0;

// ---------------------------------------------------------------- interface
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
    applyPreset(state.preset);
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
    if (rebuild) rebuildSim(); else { live.sim.p = { ...params, gravity: live.sim.p.gravity }; live.sim.applyParams(); live.sim.setGravity(...objectGravity()); refreshBakeStatus(); }
    if (k === 'dryTime' && wet) wet.uniforms.dryTime.value = params.dryTime;
    if (k === 'contactAngle' && field) field.material.dropUniforms.contactAngle.value = (params.contactAngle * Math.PI) / 180;
  });
  const fE = pane.addFolder({ title: 'Émission', expanded: false });
  live_('mode', { options: { sueur: 'sweat', pluie: 'rain', les_deux: 'both' } }, true)(fE);
  live_('siteDensity', { min: 1000, max: 150000, step: 500 }, true)(fE);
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
  live_('dryTime', { min: 0.5, step: 0.5 })(fT);
  live_('beadFraction', { min: 0, max: 1 })(fT);
  live_('evaporation', { min: 0, max: 5e-5 })(fT);
  const fS = pane.addFolder({ title: 'Surplombs', expanded: false });
  live_('hangRadius', { min: 1, max: 5 })(fS);
  live_('detachFraction', { min: 0.1, max: 1 })(fS);
  live_('edgeAngle', { min: 10, max: 120 })(fS);
  live_('edgeEscapeSpeed', { min: 0, max: 1 })(fS);
  const fA = pane.addFolder({ title: 'Aspect', expanded: false });
  live_('contactAngle', { min: 20, max: 140 })(fA);
  const aspect_ = (k: keyof typeof aspect, o: any = {}) => fA.addBinding(aspect, k, o).on('change', () => syncAspect());
  aspect_('refract', { min: 0, max: 3, label: 'réfraction' });
  aspect_('rimDark', { min: 0, max: 1, label: 'bord sombre' });
  aspect_('darken', { min: 0, max: 1, label: 'assombrissement' });
  aspect_('porosity', { min: 0, max: 1, label: 'porosité' });
  aspect_('filmHeight', { min: 0, max: 5, label: 'relief film' });
  aspect_('microDensity', { min: 0, max: 1, label: 'micro-condensation' });
  aspect_('regrowTime', { min: 0.5, max: 30, label: 'repousse (s)' });
  aspect_('condensation', { min: 0, max: 1, label: 'buée' });
  aspect_('fogScale', { min: 0.3, max: 3, label: 'taille buée' });
  aspect_('fogVeil', { min: 0, max: 2, label: 'voile' });
  fA.addBinding(state, 'frost', { min: 0, max: 1, label: 'givre' });
  fA.addBinding(state, 'frostRate', { min: -0.2, max: 0.2, label: 'vitesse givre /s' });
  fA.addButton({ title: 'Rembuer' }).on('click', () => { fogStart = live ? live.sim.tick * DT : 0; });
  aspect_('caustic', { min: 0, max: 2, label: 'caustique' });
  aspect_('capillaryLength', { min: 0.0005, max: 0.01, step: 0.0001, label: 'long. capillaire (m)' });
  aspect_('sag', { min: 0, max: 3, label: 'affaissement' });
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
  fB.addBinding(state, 'bakeStatus', { readonly: true, label: 'état' });
  fB.addButton({ title: 'Baker la boucle' }).on('click', () => startBake());
  cancelBakeBtn = fB.addButton({ title: 'Annuler le bake' }).on('click', () => cancelBake(true));
  fB.addBinding(state, 'bakeRes', { options: { '1024²': 1024, '2048²': 2048, '4096²': 4096 }, label: 'carte' }).on('change', () => refreshBakeStatus());
  fB.addBinding(state, 'showBaked', { label: 'carte bakée' }).on('change', () => applyWetSource());
  fB.addBinding(state, 'source', { options: { live: 'live', fichier: 'file' }, label: 'lecture' }).on('change', () => applyWetSource());
  fB.addBinding(state, 'periodic', { label: 'forçage périodique' }).on('change', () => rebuildSim());
  downloadBtn = fB.addButton({ title: 'Télécharger .dsweat' }).on('click', () => downloadBake());
  fB.addBinding(state, 'bake', { readonly: true, multiline: true, rows: 7, label: '' });
  const fD = pane.addFolder({ title: 'Diagnostic' });
  fD.addBinding(state, 'stats', { readonly: true, multiline: true, rows: 7, label: '' });
  updateBakeButtons();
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

function currentBakeSpec(): BakeInputSpec {
  const g = ts.geometry;
  const sc = new THREE.Vector3(1, 1, 1);
  if (host) host.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
  const uvAttr = g.getAttribute(uvAttrOf(ts));
  return {
    positions: Float32Array.from(g.getAttribute('position').array as Float32Array),
    indices: g.index ? Uint32Array.from(g.index.array as ArrayLike<number>) : null,
    uvs: uvAttr ? Float32Array.from(uvAttr.array as Float32Array) : null,
    uvChannel: (ts.uvChannel ?? 0) as 0 | 1,
    metersPerUV: ts.metersPerUV,
    scale: [sc.x, sc.y, sc.z],
    mask: painter && !painter.isFull() ? painter.toSource() : null,
    gravity: objectGravity(),
    params: { ...params, gravity: objectGravity() },
    pose: poseSrc ? poseData : null,
    wetRes: state.bakeRes,
  };
}

function currentBakeFingerprint(): string {
  return computeBakeFingerprint(currentBakeSpec());
}

function updateBakeButtons() {
  if (downloadBtn) downloadBtn.disabled = state.bakeStatus !== 'prêt' || !baked || !bakedSnapshot;
  if (cancelBakeBtn) cancelBakeBtn.disabled = !activeWorker;
}

function refreshBakeStatus() {
  if (!painter) return;
  const fp = currentBakeFingerprint();
  if (activeWorker && inFlightBake) {
    if (inFlightBake.fingerprint !== fp) {
      // Entrées modifiées pendant le calcul (6.1a) : invalider la réponse tardive de A
      inFlightBake = null;
      activeWorker.terminate();
      activeWorker = null;
      bakeDone = true;
      state.bakeStatus = baked && bakedSnapshot ? 'obsolète' : 'à calculer';
      state.bake = 'entrées modifiées pendant le bake : relancer le calcul';
    } else {
      state.bakeStatus = 'en cours';
    }
  } else if (baked && bakedSnapshot) {
    state.bakeStatus = bakedSnapshot.fingerprint === fp ? 'prêt' : 'obsolète';
  } else if (state.bakeStatus !== 'échec') {
    state.bakeStatus = 'à calculer';
  }
  updateBakeButtons();
}

function cancelBake(updateUi = true) {
  if (activeWorker) {
    activeWorker.terminate();
    activeWorker = null;
  }
  inFlightBake = null;
  bakeRevision++;
  bakeDone = true;
  if (updateUi) {
    if (baked && bakedSnapshot) {
      state.bakeStatus = bakedSnapshot.fingerprint === currentBakeFingerprint() ? 'prêt' : 'obsolète';
    } else {
      state.bakeStatus = 'à calculer';
    }
    state.bake = 'bake annulé';
    updateBakeButtons();
    pane?.refresh();
  }
}

function startBake(opts?: { forceError?: string }) {
  cancelBake(false);
  const id = ++bakeRevision;
  const spec = currentBakeSpec();
  const fp = computeBakeFingerprint(spec);
  const sceneLabel = state.scene === 'glb' && glb ? glb.file.replace(/\.glb$/i, '') : state.scene;
  const snap: BakeSnapshot = { id, fingerprint: fp, sceneLabel, preset: state.preset, seed: params.seed, wetRes: state.bakeRes };
  inFlightBake = snap;
  bakeDone = false;
  state.bakeStatus = 'en cours';
  state.bake = 'bake en cours…';
  updateBakeButtons();

  const w = new Worker(new URL('./bakeWorker.ts', import.meta.url), { type: 'module' });
  activeWorker = w;
  const t0 = performance.now();
  w.onmessage = (e) => {
    const m = e.data;
    // Ignorer toute réponse tardive d'une révision remplacée ou annulée (6.1a)
    if (m.id !== bakeRevision || activeWorker !== w || !inFlightBake || inFlightBake.id !== id) return;
    if (m.kind === 'progress') { state.bake = m.msg; return; }
    activeWorker = null;
    w.terminate();
    bakeDone = true;
    const finishedSnap = inFlightBake;
    inFlightBake = null;
    if (m.kind === 'error') {
      state.bakeStatus = 'échec';
      state.bake = `échec : ${m.msg}`;
      console.error(m.msg);
      updateBakeButtons();
      pane?.refresh();
      return;
    }
    // Vérification finale : une réponse tardive après changement d'entrées ne remplace ni le lecteur ni le fichier
    if (currentBakeFingerprint() !== finishedSnap.fingerprint) {
      state.bakeStatus = baked && bakedSnapshot ? 'obsolète' : 'à calculer';
      state.bake = 'résultat ignoré (entrées modifiées pendant le calcul)';
      updateBakeButtons();
      pane?.refresh();
      return;
    }
    const r = m.report;
    const { file: f } = useBaked(m.bytes, r.periods * loopTicksOf(spec.params.loopDuration));
    bakedSnapshot = finishedSnap;
    state.bakeStatus = 'prêt';
    const kind = r.kind === 'exact' ? `exacte${r.cycle > 1 ? `, ${r.cycle} périodes` : ''}` : 'approchée';
    state.bake = `boucle ${kind} ${(r.loopTicks / 120).toFixed(1)} s\n` +
      (r.kind === 'exact' ? `convergée en ${r.periods} périodes\n` : `${r.stitched} raccords, ${r.periods} périodes\n`) +
      `pistes ${r.tracks}  arcs ${r.arcs}\nclés ${r.keys}\n` +
      `simultanées max ${r.maxConcurrent}\n` +
      (r.pose ? `clip « ${r.pose.clip} » × ${r.pose.cycles}${r.pose.stretch !== 1 ? ` (étiré ${((r.pose.stretch - 1) * 100).toFixed(1)} %)` : ''}\n` : '') +
      `fichier ${(r.bytes / 1e6).toFixed(2)} Mo${f.mask ? `, masque ${f.mask.width}²` : ''}\n` +
      `durée ${((performance.now() - t0) / 1000).toFixed(1)} s, solveur ${m.engine === 'wasm' ? 'Rust (WebAssembly)' : 'TypeScript'}`;
    (window as any).__bake = { ...r, hashes: undefined, engine: m.engine, revision: id, fingerprint: finishedSnap.fingerprint, filename: bakedFilename(finishedSnap) };
    updateBakeButtons();
    pane?.refresh();
  };
  w.onerror = (err) => {
    if (activeWorker !== w) return;
    activeWorker = null;
    inFlightBake = null;
    bakeDone = true;
    state.bakeStatus = 'échec';
    state.bake = `échec worker : ${err.message || 'erreur inconnue'}`;
    updateBakeButtons();
    pane?.refresh();
  };
  w.postMessage({
    id,
    positions: spec.positions,
    indices: spec.indices,
    uvs: spec.uvs,
    uvChannel: spec.uvChannel,
    params: spec.params,
    wetRes: spec.wetRes,
    metersPerUV: spec.metersPerUV,
    mask: spec.mask,
    pose: spec.pose,
    ...(opts?.forceError ? { forceError: opts.forceError } : {}),
  });
}
/**
 * Fichier baké joué sur le support courant (bake du Studio, ou `?dsweat=<url>` : fichier du bake en ligne de commande).
 * `start` : tick du solveur live correspondant à τ = 0.
 */
function useBaked(bytes: Uint8Array, start: number) {
  // tout est lu et contrôlé avant de toucher au lecteur en place : un fichier refusé ne change rien
  const asset = parseDropSweat(bytes), f = asset.file;
  baked = bytes;
  // lecteur sur le même hôte, le même champ de gouttes et le même matériau : seule la source change. L'ancien est
  // libéré d'abord (son masque d'émission, ses tampons), avant que le nouveau ne pose le sien (lot 6.3f)
  player?.dispose();
  player = new DropSweatPlayer(asset, host!, { field: field!, wet: wet!, renderer, onWarning: (w) => console.warn(w) });
  bakeStart = start;
  if (f.wetMap) {
    const previous = bakedWet;
    bakedWet = wetSourceFromImage(f.wetMap.data, f.wetMap.width, f.wetMap.height, asset.meta.loopDuration).source;
    applyWetSource();
    previous?.texture.dispose();
  }
  return asset;
}
function downloadBake() {
  if (state.bakeStatus !== 'prêt' || !baked || !bakedSnapshot) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([baked as BlobPart], { type: 'application/octet-stream' }));
  a.download = bakedFilename(bakedSnapshot);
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
  // masque peint et seuils de givre : attributs propres au Studio, pas exportés
  const own = ['dsMask', 'dsFrost'].flatMap((name) => { const a = mesh.geometry.getAttribute(name); return a ? [{ name, a }] : []; });
  for (const { name } of own) mesh.geometry.deleteAttribute(name);
  if (sk.isSkinnedMesh) sk.skeleton.pose();
  glb.root.updateMatrixWorld(true);
  try {
    const out = await new GLTFExporter().parseAsync(glb.root, { binary: true, animations: glb.clip ? [glb.clip] : [] });
    return out as ArrayBuffer;
  } finally {
    mesh.material = mat;
    for (const { name, a } of own) mesh.geometry.setAttribute(name, a);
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
// API de test contrôlé pour la recette Playwright 6.1a (PLAN §14.3)
(window as any).__studio = {
  state,
  params,
  aspect,
  applyPreset,
  rebuildScene,
  rebuildSim,
  setCam,
  syncAspect,
  startBake,
  cancelBake,
  refreshBakeStatus,
  getBakeStatus: () => state.bakeStatus,
  getBakeFilename: () => (state.bakeStatus === 'prêt' && baked && bakedSnapshot ? bakedFilename(bakedSnapshot) : null),
  isDownloadDisabled: () => (downloadBtn ? Boolean(downloadBtn.disabled) : state.bakeStatus !== 'prêt' || !baked || !bakedSnapshot),
  getBakedBytes: () => (state.bakeStatus === 'prêt' && baked ? Array.from(baked) : null),
  getCurrentFingerprint: () => currentBakeFingerprint(),
  getSimParams: () => (live ? { ...live.sim.p } : null),
  getMaterialUniforms: () => ({
    refract: field?.material.dropUniforms.refract.value ?? null,
    contactAngleDeg: field ? +(field.material.dropUniforms.contactAngle.value * 180 / Math.PI).toFixed(4) : null,
    porosity: wet?.uniforms.porosity.value ?? null,
    microDensity: wet?.uniforms.microDensity.value ?? null,
    dryTime: wet?.uniforms.dryTime.value ?? null,
    directLight: (field?.material.dropUniforms as any)?.directLight?.value ?? defaultDirectLight,
  }),
  /** Projette les plus grosses gouttes posées visibles en coordonnées écran (pour tools/shots/light-check.mjs). */
  getVisibleDrops: () => {
    if (!field || !host) return [];
    host.updateWorldMatrix(true, false);
    camera.updateMatrixWorld(true);
    const pr = field.posRadius, ns = field.normalStretch, m = field.misc;
    const n = field.instanceCount;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const sunDir = sun.position.clone().normalize();
    const out: { x: number; y: number; rPx: number; rM: number; lx: number; ly: number; ln: number; z: number }[] = [];
    const pW = new THREE.Vector3(), nW = new THREE.Vector3(), pNdc = new THREE.Vector3(), p2 = new THREE.Vector3();
    const camPos = camera.position;
    const qHost = host.getWorldQuaternion(new THREE.Quaternion());
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      if (m[o + 1] > 0.5 || m[o] < 0.9) continue; // ignorer arcs et gouttes en fondu
      const rM = pr[o + 3];
      if (rM < 0.0012) continue;
      pW.set(pr[o], pr[o + 1], pr[o + 2]).applyMatrix4(host.matrixWorld);
      nW.set(ns[o], ns[o + 1], ns[o + 2]).applyQuaternion(qHost).normalize();
      const viewDir = camPos.clone().sub(pW).normalize();
      if (nW.dot(viewDir) < 0.45) continue;
      const ln = nW.dot(sunDir);
      if (ln < 0.25) continue;
      pNdc.copy(pW).project(camera);
      if (pNdc.x < -0.75 || pNdc.x > 0.75 || pNdc.y < -0.75 || pNdc.y > 0.75) continue;
      const sx = (pNdc.x * 0.5 + 0.5) * w, sy = (-pNdc.y * 0.5 + 0.5) * h;
      const lt = sunDir.clone().addScaledVector(nW, -ln);
      if (lt.length() < 0.15) continue;
      lt.normalize();
      p2.copy(pW).addScaledVector(lt, rM).project(camera);
      const sx2 = (p2.x * 0.5 + 0.5) * w, sy2 = (-p2.y * 0.5 + 0.5) * h;
      const dlx = sx2 - sx, dly = sy2 - sy;
      const rPx = Math.hypot(dlx, dly);
      if (rPx < 10) continue;
      out.push({ x: sx, y: sy, rPx, rM, lx: dlx / rPx, ly: dly / rPx, ln, z: pNdc.z });
    }
    out.sort((a, b) => b.rPx - a.rPx);
    return out.slice(0, 16);
  },
  setMaskFraction: (v: number) => { if (!painter) return; painter.fill(v); commitMask(); },
  openFile: (name: string, bytes: number[]) => openFile(name, new Uint8Array(bytes).buffer),
  getSupport: () => ({ scene: state.scene, file: glb?.file ?? null, textures: (renderer.info.memory as { textures: number }).textures }),
  getLightDir: () => field?.material.dropUniforms.lightDir.value.toArray() ?? null,
  /** direction du soleil dans le repère du support, par sa matrice monde (contrôle de getLightDir) */
  getExpectedLightDir: () => (host ? sun.position.clone().normalize().applyQuaternion(host.getWorldQuaternion(new THREE.Quaternion()).invert()).toArray() : null),
  exportedAttributes: async () => {
    const b = await exportGlb();
    if (!b) return null;
    const v = new DataView(b);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 20, v.getUint32(12, true))));
    return [...new Set(json.meshes.flatMap((m: any) => m.primitives.flatMap((p: any) => Object.keys(p.attributes))))];
  },
  loadGlbBytes: async (name: string, bytes: number[]) => {
    dropped = { name, data: new Uint8Array(bytes).buffer };
    state.scene = 'glb';
    await rebuildScene();
    pane?.refresh();
  },
};
if (Q.has('bake')) startBake();
else if (Q.has('dsweat')) {
  // fichier baké ailleurs (bake en ligne de commande) : joué tel quel, τ = temps simulé (`t=` choisit l'instant)
  const url = Q.get('dsweat')!;
  const name = url.split('/').pop()!;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url} → ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const { file: f, meta } = useBaked(bytes, 0);
    state.bake = `fichier ${name}\nboucle ${meta.loopDuration} s, ${f.tracks.count} pistes\nfichier ${(bytes.length / 1e6).toFixed(2)} Mo`;
  } catch (e) {
    if (shot) throw e;
    notify(`${name} non chargé : ${reasonOf(e)}.`, 'error');
  }
}

// ---------------------------------------------------------------- boucle
const timer = new THREE.Timer();
const hostQuat = new THREE.Quaternion();
/** cadence du panneau et des textes : à chaque image, ils prenaient près de la moitié du JavaScript de la page */
const PANEL_MS = 200;
let acc = 0, frames = 0, lastUpload = 0, lastPanel = -Infinity, tickMs = 0;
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
      // même instant que le live, sans déclencher de réinitialisation du givre à chaque image (6.1b.4)
      player.intensity = state.intensity;
      player.syncTime((sim.tick - bakeStart) / 120, dt, camera);
      evalMs = evalMs * 0.9 + player.stats.evalMs * 0.1;
    } else {
      let n = fillFromSim(sim, field, state.intensity, posed, live.blend, liveAnchors);
      if (frostHold && (state.frost > 0 || frostHold.activeCount > 0)) {
        frostHold.frost = state.frost;
        const seeds = liveFrostSeeds, px = live.proxy;
        n = frostHold.apply(field, n, field.ids, dt, {
          anchorTri: liveAnchors.tri,
          anchorUV: liveAnchors.uv,
          surface: posed,
          seedAtAnchor: seeds ? (tri, u, v) => {
            const t3 = tri * 3, w = 1 - u - v;
            return w * seeds[px.tri[t3]] + u * seeds[px.tri[t3 + 1]] + v * seeds[px.tri[t3 + 2]];
          } : undefined,
        });
        field.commit(n);
      }
    }
    if (state.frostRate) state.frost = Math.min(1, Math.max(0, state.frost + state.frostRate * dt));
    wet.uniforms.frost.value = state.frost;
    if (player) player.frost = state.frost;
    // direction de la lumière dans l'espace local du support (le champ de gouttes est son enfant), nœuds du glb compris
    const ld = field.material.dropUniforms.lightDir.value;
    ld.copy(sun.position).normalize().applyQuaternion(host!.getWorldQuaternion(hostQuat).invert());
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
    if (now - lastPanel < PANEL_MS && !shot) return present();
    lastPanel = now;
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
    pane?.refresh();
  }
  present();
});
function present() {
  controls.update();
  renderer.render(scene, camera);
  if (++frames >= 3 && bakeDone && !(window as any).__ready) {
    const sim = live!.sim;
    (window as any).__info = { uv: glb ? { channel: ts.uvChannel ?? 0, generated: glb.generatedUV, uv0: glb.uvAudit.ok ? 'ok' : glb.uvAudit.reasons.join(', ') } : null, clip: poseSrc ? { name: poseSrc.name, t: +clipTimeAt(sim.tick).toFixed(3) } : null, mask: painter && !painter.isFull() ? +painter.coverage().toFixed(3) : null, backend, src: state.source === 'file' && player ? 'file' : 'live', tau: player ? +player.time.toFixed(3) : null, instances: field!.instanceCount, t: +(sim.tick * DT).toFixed(2), alive: sim.alive, arcs: sim.arcCount, merged: sim.stats.merged, detached: sim.stats.detached, warmMs: Math.round(warmMs), tickMs: +(warmMs / Math.max(1, sim.tick)).toFixed(3) };
    (window as any).__ready = true;
  }
}
