/// <reference types="vite/client" />
import { CASES, inspectField } from './diagnostics.ts';
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DropField, DropSweatPlayer, FrostHold, objectUp, ProxyVertexGrid, setFrostSeedAttribute, applyWetness, HOST_MATERIALS, parseDropSweat, wetSourceFromFloat, wetSourceFromImage, releaseDropBackground, type DropSweatAsset, type WetSource } from '@drop-sweat/three';
import { PRESETS, frostSeed, DEFAULT_PARAMS, DT, loopTicksOf, type DropParams, type Proxy } from '@drop-sweat/core';
import { SkinPose, poseTiming, poseTimeAt, type SkinPoseData } from '@drop-sweat/bake';
import { buildScene, supportMaterial, maskOverlay, uvAttrOf, SCENES, type TestScene } from './scenes.ts';
import { MaskPainter, proxyHash } from './maskPaint.ts';
import { checkProject, parseProject, serializeProject, type StudioProject } from './project.ts';
import { downloadBlob, pickFiles, saveText, sha256Hex } from './projectIO.ts';
import { proxyFromGeometry, createLiveSim, fillFromSim, PosedProxy, type LiveSim } from './simBridge.ts';
import { loadGlbScene, sampleSkinPose, type GlbScene } from './glbScene.ts';
import { kindOfFile, supportMismatch } from './loopFile.ts';
import { buildPanel, type Panel } from './panel.ts';
import { describeView, distanceForScale, dropDiameters, pxPerMm } from './screenSize.ts';
import { actionOf, focusOf, HELP } from './shortcuts.ts';
import { LOOP_CONTROL, PARAM_GROUPS, PRESET_LABELS } from './controls.ts';
import { diffMask, History, TrackedSettings } from './history.ts';
import { applyAspect, type Aspect, type ShownSolver } from './aspect.ts';
import { CurtainHandle, CurtainView, describeLoop, Reference } from './compare.ts';
import { notify, clearNotice, reasonOf } from './notice.ts';
import { computeBakeFingerprint, bakedFilename, type BakeInputSpec, type BakeSnapshot, type BakeStatus } from './bakeState.ts';
import {
  collectBackendGpuHints, collectBrowserHints, loadQualityChoice, parseQualityChoice, QUALITY_LABELS,
  resolveGraphicsProfile, saveQualityChoice, type HardwareHints, type QualityChoice,
} from './graphics.ts';

/** commit du code, posé par vite.config.ts */
declare const __APP_COMMIT__: string;
const Q = new URLSearchParams(location.search);
const testCase = CASES.find((c) => c.name === Q.get('essai') && (c.name !== 'peau' || import.meta.env.DEV));
if (testCase) {
  for (const [key, value] of new URLSearchParams(testCase.query)) if (!Q.has(key)) Q.set(key, value);
} else if (Q.has('essai')) {
  const message = 'Essai inconnu ou indisponible dans cette version du Studio.';
  if (Q.has('shot')) throw new Error(message);
  notify(message, 'error');
}
const qs = (k: string, d: string) => Q.get(k) ?? d;
const qn = (k: string, d: number) => (Q.has(k) ? Number(Q.get(k)) : d);
const shot = Q.has('shot') && Q.get('shot') !== '0';
if (shot) document.body.classList.add('shot');

// ---------------------------------------------------------------- rendu
const canvas = document.getElementById('view') as HTMLCanvasElement;
const hudText = document.getElementById('hud-text')!, hudBake = document.getElementById('hud-bake')!;
const queryQuality = parseQualityChoice(Q.get('qualite') ?? Q.get('quality'));
const initialQuality: QualityChoice = shot ? (queryQuality ?? 'studio') : (queryQuality ?? loadQualityChoice());
const browserHints = collectBrowserHints();
let graphics = resolveGraphicsProfile(initialQuality, browserHints);
const initialAntialias = graphics.antialias;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: initialAntialias, forceWebGL: Q.get('webgl') === '1' });
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
const backend: 'webgpu' | 'webgl2' = (renderer.backend as any).isWebGPUBackend ? 'webgpu' : 'webgl2';
const hwHints: HardwareHints = { ...browserHints, ...collectBackendGpuHints(renderer, backend) };
graphics = resolveGraphicsProfile(initialQuality, hwHints);
renderer.setPixelRatio(shot ? 1 : Math.min(devicePixelRatio, graphics.maxDpr));
renderer.setSize(innerWidth, innerHeight);

const timer = new THREE.Timer();
let contextLost = false, loopRunning = false, dirty = true, idleFrames = 0, lastPanel = -Infinity;
function wake(refreshUi = false) {
  if (contextLost) return;
  dirty = true;
  idleFrames = 0;
  if (refreshUi) lastPanel = -Infinity;
  if (!loopRunning) {
    loopRunning = true;
    timer.update();
    renderer.setAnimationLoop(renderFrame);
  }
}

const prevOnDeviceLost = renderer.onDeviceLost.bind(renderer);
function handleContextLost(reason: string) {
  if (contextLost) return;
  contextLost = true;
  state.playing = false;
  loopRunning = false;
  renderer.setAnimationLoop(null);
  releaseDropBackground(renderer);
  notify(`Contexte graphique perdu (${reason}). Recharger la page pour reprendre, ou passer en mode léger.`, 'error');
  pane?.refresh();
}
renderer.onDeviceLost = (info) => {
  prevOnDeviceLost(info);
  const detail = [info?.api, info?.reason, info?.message].filter(Boolean).join(' : ') || 'GPU indisponible';
  handleContextLost(detail);
};
const gpuDevice = (renderer.backend as { device?: GPUDevice }).device;
if (gpuDevice?.lost) {
  void gpuDevice.lost.then((info) => {
    handleContextLost(info.message || info.reason || 'WebGPU');
  });
}
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  handleContextLost((e as WebGLContextEvent).statusMessage || 'WebGL');
});
canvas.addEventListener('webglcontextrestored', () => {
  if (contextLost) location.reload();
});

const scene = new THREE.Scene();
const lightMode = qs('light', 'ref'); // ref | env | off | red | shadow (lot 6.4a)
scene.background = new THREE.Color(lightMode === 'off' || lightMode === 'red' ? 0x000000 : 0x15181c);
let envTex: THREE.Texture | null = null;
if (lightMode !== 'off' && lightMode !== 'red') {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRoom = new RoomEnvironment();
  envTex = pmrem.fromScene(envRoom, 0.02).texture;
  envRoom.dispose();
  pmrem.dispose();
}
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
controls.addEventListener('change', () => wake());
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); wake(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && (state.playing || dirty)) wake(); });

// ---------------------------------------------------------------- état
const state = {
  scene: qs('scene', 'sphere'),
  cam: qs('cam', 'front'),
  tilt: qn('tilt', 75),
  preset: qs('preset', 'sweat'),
  seed: qn('seed', 1),
  playing: !shot && !testCase,
  hideDrops: Q.get('sansgouttes') === '1',
  debugView: qn('wetdebug', 0) > 1.5 ? 2 : qn('wetdebug', 0) > 0.5 ? 1 : 0,
  speed: qn('speed', 1),
  intensity: qn('intensity', 1),
  quality: initialQuality,
  wetRes: Q.has('wetres') ? qn('wetres', graphics.wetRes) : graphics.wetRes,
  /** résolution de la carte du bake (pleine résolution, PLAN §6.3) */
  bakeRes: qn('bakeres', 1024),
  /** affiche la carte d'humidité du dernier bake (boucle) au lieu de la carte live */
  showBaked: Q.has('showbaked'),
  /** forçage périodique du live (comme le bake) : le live et le fichier montrent alors les mêmes gouttes */
  periodic: Q.get('periodic') === '1',
  /** gouttes et humidité affichées : simulation live ou fichier baké (lecteur), au même instant */
  source: qs('src', 'live'),
  /** rideau A | B affiché, et ce qu'il montre (lot 6.6c) */
  compare: false,
  compareInfo: '',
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
  /** matière du support pour l'humidité (HOST_MATERIALS) ; scene = réglages du support ; ?support=limestone */
  support: qs('support', 'scene'),
  /** séchage forcé du support, comme l'abri dans le jeu ; ?dry=x */
  dryness: qn('dry', 0),
  /** vitesse de montée du givre (par seconde, négative pour le dégel) ; ?frostrate=x */
  frostRate: qn('frostrate', 0),
};
/** ?p={"maxDrops":3000,…} : paramètres du solveur imposés par-dessus le preset (contrôles, parité avec le bake en ligne de commande) */
const paramOverrides: Partial<DropParams> = Q.has('p') ? JSON.parse(Q.get('p')!) : {};
// Identité d'objet conservée pour les liaisons Tweakpane (6.1a) : toujours muter sur place via Object.assign
const params: DropParams = { ...DEFAULT_PARAMS, ...PRESETS[state.preset], ...paramOverrides, seed: state.seed };
// État d'aspect persistant lié aux curseurs Tweakpane (6.1a) : survit aux reconstructions de field et wet
const aspect: Aspect = {
  refract: 1,
  lens: qn('lens', 5),
  rimDark: 0.7,
  darken: 0.6,
  porosity: 0.12,
  absorb: 1,
  absorbMin: qn('absorbmin', 0),
  filmCoat: 0.4,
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
/** lecteur du dernier bake, son horloge propre (s) et tick du solveur correspondant à τ = 0 */
let player: DropSweatPlayer | null = null;
let bakeStart = 0;
let fileClock = 0;
let lastSource = state.source;
/** nom du fichier joué par `player` */
let bakedName = '';
/** boucle gardée comme A (lot 6.6c) ; elle reste chargée quand le rideau est caché */
let reference: Reference | null = null;
const curtain = new CurtainHandle(() => wake()), curtainView = new CurtainView(renderer);
let activeWorker: Worker | null = null;
let bakeRevision = 0;
let inFlightBake: BakeSnapshot | null = null;
let bakedSnapshot: BakeSnapshot | null = null;
let bakeDone = !Q.has('bake');
/** panneau Tweakpane, construit après la première scène (null d'ici là, et toujours en mode capture) */
let pane: Panel | null = null;
/** caméra du jeu pour laquelle la boucle est réglée (dossier « Taille à l'écran du jeu ») */
const gameView = { distance: 2, fov: 90, width: 2560, renderScale: 67, report: '' };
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
/** contenu de `glb` : empreinte du fichier déposé, ou adresse */
let glbId = '';
interface DroppedFile { name: string; data: ArrayBuffer }
let dropped: DroppedFile | null = null;
/** support affiché : rétabli dans le panneau si un chargement échoue ; numéro du dernier changement demandé */
let shown: { scene: string; dropped: DroppedFile | null } = { scene: 'sphere', dropped: null };
let sceneRevision = 0;
/** projet lu, en attente de son modèle (lot 6.6a) */
let pendingProject: { project: StudioProject; name: string; handle: FileSystemFileHandle | null } | null = null;
/** bake noté dans le dernier projet ouvert ou enregistré : un nouveau bake des mêmes entrées doit lui être identique */
let projectBake: StudioProject['bake'] | null = null;
/** fichier réécrit par Ctrl+S, tant que le même support est affiché */
let projectFile: { handle: FileSystemFileHandle; key: string } | null = null;
/** support animé (étape 4.2) : matrices du clip, source de pose du live, pose affichée */
let poseData: SkinPoseData | null = null;
let poseSrc: SkinPose | null = null;
let posed: PosedProxy | null = null;
const POROSITY: Record<string, number> = { paint: 0.12, skin: 0.35, stone: 0.9, metal: 0.04 };
/** aspect par preset (rendu seulement, pas de paramètre du solveur) : densité de micro-condensation */
const MICRO: Record<string, number> = { sweat: 0.12, condensation: 0.6, lightRain: 0, storm: 0, viscous: 0, leafRain: 0, dew: 0.35 };
aspect.microDensity = qn('micro', MICRO[state.preset] ?? 0);

// ---------------------------------------------------------------- annuler et rétablir (lot 6.6b)
const edits = new History();
/** réglages annulables. La gravité est calculée, `frost` peut monter seul (`frostRate`). */
const settings = new TrackedSettings({ state, params, aspect, sun: sun.position }, [
  ...['preset', 'seed', 'intensity', 'animate', 'bakeRes', 'support', 'dryness', 'frost', 'frostRate'].map((k) => `state.${k}`),
  ...Object.keys(params).filter((k) => k !== 'gravity').map((k) => `params.${k}`), ...Object.keys(aspect).map((k) => `aspect.${k}`), 'sun.x', 'sun.z',
]);
/** réglages du solveur que le live prend sans repartir de zéro */
const SOFT = new Set([...PARAM_GROUPS.flatMap((g) => g.controls), LOOP_CONTROL].filter((c) => !c.rebuild).map((c) => `params.${c.key}`));

function recordEdit(field: string, label: string, held: boolean) {
  wake(true);
  const p = settings.changes(field === 'frost' ? null : 'state.frost');
  if (!p) return;
  const fields = Object.keys(p.after), put = (values: Record<string, unknown>) => { settings.write(values); applyFields(fields); };
  // la graine change deux champs : un geste se reconnaît à la liste de tous les champs changés
  edits.push({ label, bytes: 200 * fields.length, undo: () => put(p.before), redo: () => put(p.after) }, fields.join(), held);
  updateHud();
}
/** effet de réglages remis par l'historique */
function applyFields(fields: string[]) {
  const solver = fields.filter((f) => f.startsWith('params.') || f === 'state.preset' || f === 'state.animate');
  if (solver.some((f) => !SOFT.has(f))) { rebuildSim(); return; }
  for (const f of solver) paramChanged(f.slice(7) as keyof DropParams, false);
  syncAspect();
  refreshBakeStatus();
}
/** changement du masque : un trait, un remplissage, une inversion. `before` : valeurs avant le geste */
function recordMask(label: string, before: Float32Array) {
  const d = diffMask(before, painter!.values);
  if (!d) return;
  const put = (values: Float32Array) => { painter!.put(d.at, values); commitMask(); };
  edits.push({ label, bytes: d.bytes, undo: () => put(d.before), redo: () => put(d.after) });
  commitMask();
}
function editMask(label: string, edit: () => void) {
  const before = painter!.values.slice();
  edit();
  recordMask(label, before);
}
function stepHistory(way: 'undo' | 'redo') {
  if (strokeBefore) return; // trait en cours
  const label = edits[way]();
  if (label === null) { notify(way === 'undo' ? 'Rien à annuler.' : 'Rien à rétablir.'); return; }
  notify(`${way === 'undo' ? 'Annulé' : 'Rétabli'} : ${label}.`);
  updateHud();
  pane?.refresh();
}

/** réglages d'humidité de la matière choisie ; `scene` : ceux d'avant le lot 6.4b, porosité du support de la scène */
function applySupport() {
  const preset = (HOST_MATERIALS as Record<string, Partial<typeof aspect>>)[state.support];
  Object.assign(aspect, preset ?? { porosity: POROSITY[ts.material] ?? 0.12, darken: 0.6, absorb: 1, filmCoat: 0.4 });
  syncAspect();
  pane?.refresh();
}

/** angle de contact et séchage de ce qui est affiché : ceux du fichier joué, pas ceux du panneau, qui attendent un nouveau bake */
function shownSolver(): ShownSolver {
  const own = state.source === 'file' && player ? player.asset.meta.params as Partial<DropParams> : {};
  return { contactAngle: own.contactAngle ?? params.contactAngle, dryTime: own.dryTime ?? params.dryTime };
}

function syncAspect() {
  applyAspect(field, wet, aspect, shownSolver(), ts.metersPerUV, state.debugView);
  if (reference) reference.debugView = state.debugView;
  wake();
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
/** clé du fichier de projet : deux modèles de même nom n'ont pas le même contenu, donc pas le même projet */
const projectKey = () => (state.scene === 'glb' && glb ? `glb:${glbId}` : state.scene);
/** géométries, matériaux, squelettes et textures d'un fichier glb retiré de la scène */
function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    (m as THREE.SkinnedMesh).skeleton?.dispose(); // au-delà d'environ 1000 os, une texture
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const v of Object.values(mat)) if ((v as THREE.Texture)?.isTexture) (v as THREE.Texture).dispose();
      mat.dispose();
    }
  });
}
const NO_BAKE = { source: 'live', showBaked: false, bake: 'aucun bake', bakeStatus: 'à calculer' as BakeStatus };
/** retire le support affiché et libère tout ce qui lui appartient sur la carte graphique */
function clearScene() {
  dropReference();
  player?.dispose();
  player = null; baked = null; bakedSnapshot = null;
  bakedWet?.texture.dispose();
  bakedWet = null;
  if (host) {
    if (field) { host.remove(field); field.dispose(); }
    wet?.restore();
    (host.material as THREE.Material).dispose();
    if (glb) { glb.mesh.material = glb.sourceMaterial; scene.remove(glb.root); disposeTree(glb.root); } else { scene.remove(host); host.geometry.dispose(); }
    // le fichier joué est parti avec son support
    Object.assign(state, NO_BAKE);
  }
  wetTex?.dispose();
  painter?.dispose();
  host = null; field = null; wet = null; wetTex = null; liveWet = null; live = null; painter = null;
  glb = null; poseData = null;
}
/**
 * Affiche la scène choisie. Un glb est chargé d'abord : l'ancien support reste à l'écran jusque-là, et pour de bon si le
 * fichier est illisible. Un changement demandé pendant le chargement l'emporte sur lui.
 * `project` : projet à appliquer (lot 6.6a), avec son modèle. Son maillage est contrôlé avant de toucher à quoi que ce
 * soit. Renvoie vrai si la scène demandée est affichée.
 */
async function rebuildScene(project: StudioProject | null = null, model: DroppedFile | null = null): Promise<boolean> {
  const revision = ++sceneRevision;
  if (!project) pendingProject = null;
  const file = project ? model : dropped, pm = project?.model;
  const sceneName = pm ? (pm.source === 'glb' ? 'glb' : pm.name) : state.scene;
  let nextGlb: GlbScene | null = null, nextPose: SkinPoseData | null = null, nextId = state.glb;
  if (sceneName === 'glb') {
    const src = file ? file.data.slice(0) : state.glb;
    const name = file ? file.name : state.glb.split('/').pop()!;
    notify(`Chargement de ${name}…`, 'busy');
    try {
      if (file) nextId = await sha256Hex(file.data);
      nextGlb = await loadGlbScene(src, name, (pm ? pm.clip : state.clip) || null, Q.has('uv') ? (Number(Q.get('uv')) ? 1 : 0) : null);
      if (revision !== sceneRevision) { disposeTree(nextGlb.root); return false; }
      nextPose = sampleSkinPose(nextGlb);
    } catch (e) {
      if (shot) throw e; // une capture ne montre jamais un autre support que celui demandé
      if (revision !== sceneRevision) return false;
      if (!project) { state.scene = shown.scene; dropped = shown.dropped; }
      notify(`${name} non chargé : ${reasonOf(e)}. Glisser un .glb dans la fenêtre pour en choisir un autre.`, 'error');
      pane?.refresh();
      if (host) return false;
    }
  }
  const nextTs: TestScene = nextGlb ?? buildScene(sceneName, { tilt: pm?.tilt ?? state.tilt });
  const proxy = proxyFromGeometry(nextTs.geometry, nextTs.uvChannel ?? 0);
  if (project && pm && checkProject(project, { sha256: pm.sha256, proxy: proxyInfo(proxy) }) !== 'ok') {
    if (nextGlb) disposeTree(nextGlb.root); else nextTs.geometry.dispose();
    notify(`Projet refusé : le maillage calculé pour ${pm.name} n'est plus le même qu'à l'enregistrement (code ${project.app.commit}). Rien n'a changé.`, 'error');
    return false;
  }
  if (nextGlb) clearNotice();
  cancelBake(false);
  clearScene();
  if (project) applyProject(project, file);
  glb = nextGlb; glbId = nextId; poseData = nextPose;
  ts = nextTs;
  shown = { scene: state.scene, dropped };
  // proxy soudé partagé par le live et le masque ; masque : ?mask=y+ (procédural, captures), sinon mémoire du navigateur
  painter = new MaskPainter(ts.geometry, proxy);
  const maskSpec = Q.get('mask');
  if (project) { if (project.mask) painter.set(project.mask); if (!testCase) painter.save(maskKey()); }
  else if (maskSpec) {
    if (!painter.procedural(maskSpec)) notify(`Masque « ${maskSpec} » ignoré : axe inconnu, ou support sans épaisseur sur cet axe. Le support émet partout.`, 'error');
  } else if ((testCase || !painter.load(maskKey())) && ts.mask && params.mode === 'sweat') painter.procedural(ts.mask);
  updateMaskInfo();
  // ?mat=paint|skin|stone|metal : matériau du support imposé (contrôles visuels)
  const forced = Q.get('mat');
  if (forced && forced in POROSITY) ts.material = forced as typeof ts.material;
  if (project) { /* aspect du projet, déjà posé */ }
  else if (state.support in HOST_MATERIALS) Object.assign(aspect, HOST_MATERIALS[state.support as keyof typeof HOST_MATERIALS]);
  else aspect.porosity = POROSITY[ts.material] ?? 0.12;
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
  field = new DropField({ contactAngle: params.contactAngle, maxInstances: 12000, quality: graphics.dropQuality, renderer });
  host.add(field);
  rebuildSim();
  if (project) {
    const c = project.view.camera;
    camera.position.set(...c.position);
    controls.target.set(...c.target);
    controls.update();
  } else setCam(state.cam);
  // l'historique appartient au support affiché
  edits.clear();
  settings.sync();
  updateHud();
  wake(true);
  return true;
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
  if (!wet) wet = applyWetness(host, source, { porosity: aspect.porosity, dryTime: params.dryTime, metersPerUV: ts.metersPerUV, uvChannel: ts.uvChannel ?? 0, wetnessQuality: graphics.wetnessQuality });
  applyWetSource();
  previousTex?.dispose(); // 16 Mo à 1024² : une par reconstruction (curseur, trait de pinceau) sinon
  wet.setMask(painter!.isFull() ? null : painter!.updateTexture(live.raster));
  syncAspect();
  refreshBakeStatus();
  wake(true);
}

function setQuality() {
  saveQualityChoice(state.quality);
  graphics = resolveGraphicsProfile(state.quality, hwHints);
  renderer.setPixelRatio(shot ? 1 : Math.min(devicePixelRatio, graphics.maxDpr));
  renderer.setSize(innerWidth, innerHeight);
  state.wetRes = Q.has('wetres') ? qn('wetres', graphics.wetRes) : graphics.wetRes;
  if (host) {
    const savedSource = state.source;
    const savedFileClock = fileClock;
    const savedBaked = baked;
    const savedBakedName = bakedName;
    const savedBakeStart = bakeStart;
    const savedRef = reference ? { asset: reference.player.asset, name: reference.name, start: reference.start, on: state.compare } : null;
    dropReference();
    player?.dispose();
    player = null;
    if (field) { host.remove(field); field.dispose(); }
    wet?.restore();
    wet = null;
    field = new DropField({ contactAngle: params.contactAngle, maxInstances: 12000, quality: graphics.dropQuality, renderer });
    host.add(field);
    rebuildSim();
    if (savedBaked) {
      useBaked(savedBaked, savedBakeStart, savedBakedName);
      fileClock = savedFileClock;
      state.source = savedSource;
      lastSource = savedSource;
      applyWetSource();
    }
    if (savedRef) {
      setReference(savedRef.asset, savedRef.name, savedRef.start);
      state.compare = savedRef.on;
      refreshCompare();
    }
  }
  const label = QUALITY_LABELS[graphics.tier];
  const autoTag = state.quality === 'auto' ? `auto (${label})` : label;
  const aaNote = graphics.antialias !== initialAntialias ? ' Recharger la page pour changer l\'anticrénelage.' : '';
  notify(`Qualité : ${autoTag}.${aaNote}`);
  pane?.refresh();
  wake(true);
}

function setCam(name: string) {
  // ?campos=x,y,z : position libre (captures de contrôle)
  const free = Q.get('campos')?.split(',').map(Number);
  const c = free && free.length === 3 && free.every(Number.isFinite) ? free : (ts.cams[name] ?? ts.cams.front);
  camera.position.set(c[0], c[1], c[2]);
  controls.target.copy(ts.target);
  controls.update();
  wake();
}

/** instant du clip au tick `tick` (calage du clip sur la période de forçage, comme bakeLoop) */
function clipTimeAt(tick: number): number {
  if (!poseSrc) return 0;
  const P = loopTicksOf(params.loopDuration);
  return poseTimeAt(tick, P, poseTiming(poseSrc.duration, P / 120).cycles, poseSrc.duration);
}
function stepSim(n: number) {
  stepSimBudget(n, Infinity);
}
function stepSimBudget(n: number, maxStepMs: number): number {
  if (!live || n <= 0) return 0;
  const sim = live.sim, P = loopTicksOf(params.loopDuration);
  const deadline = Number.isFinite(maxStepMs) ? performance.now() + maxStepMs : Infinity;
  let ran = 0;
  for (let k = 0; k < n; k++) {
    if (k > 0 && performance.now() >= deadline) break;
    if (state.periodic && sim.tick % P === 0) sim.resetForcing(); // comme bakeLoop
    if (poseSrc && posed) { poseSrc.sample(clipTimeAt(sim.tick), posed.pos); sim.setPose(posed.pos); }
    sim.step();
    ran++;
  }
  return ran;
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
  const fileMode = state.source === 'file' && !!player;
  let t: number;
  if (fileMode && player?.poseClock) {
    const c = player.poseClock;
    const x = (fileClock / c.forcing) * c.cycles;
    t = (x - Math.floor(x)) * c.duration;
  } else {
    t = clipTimeAt(fileMode ? Math.round(fileClock / DT + bakeStart) : live.sim.tick);
  }
  glb.mixer.setTime(t);
  glb.root.updateMatrixWorld(true);
  if (!fileMode && poseSrc && posed) { poseSrc.sample(t, posed.pos); posed.update(); }
}

addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const files = [...(e.dataTransfer?.files ?? [])];
  await openAll(await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer(), handle: null }))));
});
const OPEN_ORDER = ['project', 'model', 'loop', 'unknown'];
/** fichiers ouverts ensemble : le projet d'abord, puis son modèle s'il l'attend encore (ouvert seul, il remplacerait le projet), puis la boucle */
async function openAll(files: { name: string; data: ArrayBuffer; handle: FileSystemFileHandle | null }[]) {
  const rank = (f: { name: string }) => OPEN_ORDER.indexOf(kindOfFile(f.name));
  const withProject = files.some((f) => kindOfFile(f.name) === 'project');
  for (const f of files.sort((a, b) => rank(a) - rank(b))) {
    if (withProject && kindOfFile(f.name) === 'model' && !pendingProject) continue;
    await openFile(f.name, f.data, f.handle);
  }
}
/** fichier ouvert ou déposé : projet appliqué, modèle affiché, ou boucle jouée sur le support courant */
async function openFile(name: string, data: ArrayBuffer, handle: FileSystemFileHandle | null = null) {
  const kind = kindOfFile(name);
  if (kind === 'unknown') { notify(`${name} : type non pris en charge. Déposer un projet .dsproj.json, un modèle .glb ou une boucle .dsweat.`, 'error'); return; }
  if (kind === 'project') await openProject(name, new TextDecoder().decode(data), handle);
  else if (kind === 'model' && pendingProject) await linkModel(pendingProject, { name, data });
  else if (kind === 'model') {
    dropped = { name, data };
    state.scene = 'glb';
    await rebuildScene();
  } else openLoop(name, new Uint8Array(data));
  pane?.refresh();
}
function openLoop(name: string, bytes: Uint8Array) {
  try {
    const { file: f, meta } = useBaked(bytes, live ? live.sim.tick : 0, name);
    cancelBake(false); // le fichier est bon : lui seul remplace le bake en cours
    bakedSnapshot = null; // fichier d'ailleurs : rien à comparer aux réglages du panneau
    state.bakeStatus = 'à calculer';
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

// ---------------------------------------------------------------- projet (lot 6.6a)
const proxyInfo = (px: Proxy) => ({ vertices: px.nVerts, triangles: px.nTris, hash: proxyHash(px) });
/** état complet du Studio. Tout est copié d'abord : les empreintes se calculent ensuite, sans suivre les curseurs. */
async function captureProject(): Promise<StudioProject> {
  const fingerprint = currentBakeFingerprint(), isGlb = state.scene === 'glb' && glb;
  const file = shown.dropped, url = state.glb, done = state.bakeStatus === 'prêt' && baked && bakedSnapshot ? { bytes: baked, name: bakedFilename(bakedSnapshot) } : null;
  const known = projectBake?.fingerprint === fingerprint ? projectBake : { fingerprint, filename: null, sha256: null };
  const p: StudioProject = {
    app: { commit: __APP_COMMIT__, three: THREE.REVISION },
    model: { source: isGlb ? 'glb' : 'scene', name: isGlb ? isGlb.file : state.scene, sha256: null, bytes: null, clip: isGlb ? isGlb.clip?.name || null : null, animate: state.animate, tilt: state.tilt, proxy: proxyInfo(painter!.proxy) },
    sim: { preset: state.preset, params: structuredClone(params), wetRes: state.bakeRes },
    mask: painter!.isFull() ? null : painter!.values.slice(),
    aspect: { ...aspect },
    ambience: { support: state.support, intensity: state.intensity, dryness: state.dryness, frost: state.frost, frostRate: state.frostRate },
    view: {
      camera: { position: camera.position.toArray(), target: controls.target.toArray() }, light: sun.position.toArray(),
      game: { distance: gameView.distance, fov: gameView.fov, width: gameView.width, renderScale: gameView.renderScale },
    },
    bake: known,
  };
  if (isGlb) {
    const data = file ? file.data : await fetchBytes(url);
    p.model.sha256 = await sha256Hex(data);
    p.model.bytes = data.byteLength;
  }
  if (done) p.bake = { fingerprint, filename: done.name, sha256: await sha256Hex(done.bytes as BufferSource) };
  return p;
}
async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.arrayBuffer();
}
/** réglages du projet, écrits dans les objets liés au panneau (leur identité est gardée) */
function applyProject(p: StudioProject, file: DroppedFile | null) {
  const m = p.model;
  state.scene = m.source === 'glb' ? 'glb' : m.name;
  if (file) dropped = file;
  Object.assign(state, { tilt: m.tilt, clip: m.clip ?? '', animate: m.animate, preset: p.sim.preset, seed: p.sim.params.seed, bakeRes: p.sim.wetRes }, p.ambience);
  Object.assign(state, NO_BAKE, { periodic: false });
  if (!(state.support in HOST_MATERIALS)) state.support = 'scene';
  Object.assign(params, p.sim.params);
  for (const k of Object.keys(aspect) as (keyof typeof aspect)[]) if (k in p.aspect) aspect[k] = p.aspect[k];
  sun.position.set(...p.view.light);
  Object.assign(gameView, p.view.game);
  fogStart = null;
}
async function saveProject() {
  const label = (state.scene === 'glb' && glb ? glb.file.replace(/\.glb$/i, '') : state.scene), key = projectKey();
  try {
    let bake: StudioProject['bake'] | null = null;
    const saved = await saveText(`${label}-${state.preset}.dsproj.json`, projectFile?.key === key ? projectFile.handle : null, async () => {
      const p = await captureProject();
      bake = p.bake;
      return serializeProject(p);
    });
    if (!saved) return;
    projectBake = bake;
    projectFile = saved.handle && { handle: saved.handle, key };
    notify(`${saved.name} enregistré${state.scene === 'glb' ? `. Garder ${glb!.file} : le modèle n'est pas dans le projet` : ''}.`);
  } catch (e) {
    notify(`Projet non enregistré : ${reasonOf(e)}.`, 'error');
  }
}
async function openProject(name: string, text: string, handle: FileSystemFileHandle | null) {
  let project: StudioProject;
  try {
    project = parseProject(text);
    if (project.model.source === 'scene' && !(SCENES as string[]).includes(project.model.name)) throw new Error(`support de test « ${project.model.name} » inconnu`);
  } catch (e) { notify(`${name} non ouvert : ${reasonOf(e)}.`, 'error'); return; }
  const want = project.model, opening = { project, name, handle };
  if (want.source === 'scene') { await showProject(opening, null); return; }
  // modèle déjà affiché, ou celui de l'adresse `?glb=` ; un projet ne fait jamais ouvrir un autre fichier de lui-même
  let homonym = false;
  for (const near of [dropped, { name: state.glb.split('/').pop()!, data: null }]) {
    if (!near || (near.name !== want.name && !near.data)) continue;
    const data = near.data ?? await fetchBytes(state.glb).catch(() => null);
    if (!data) continue;
    if (checkProject(project, { sha256: await sha256Hex(data) }) === 'ok') { await showProject(opening, { name: want.name, data }); return; }
    homonym ||= near.name === want.name;
  }
  pendingProject = opening;
  notify(`${name} : déposer ${want.name} (${(want.bytes! / 1e6).toFixed(2)} Mo) pour finir l'ouverture.${homonym ? ' Le modèle du même nom déjà ouvert a un autre contenu.' : ''}`, 'ask');
}
/** modèle fourni pour le projet en attente : le bon, ou rien ne change et le projet est abandonné */
async function linkModel(opening: NonNullable<typeof pendingProject>, file: DroppedFile) {
  pendingProject = null;
  if (checkProject(opening.project, { sha256: await sha256Hex(file.data) }) === 'ok') { await showProject(opening, { name: opening.project.model.name, data: file.data }); return; }
  notify(`${file.name} n'est pas le modèle du projet ${opening.name} : son contenu est différent. Rien n'a changé. Déposer le modèle encore une fois pour l'ouvrir seul.`, 'error');
}
async function showProject({ project, name, handle }: NonNullable<typeof pendingProject>, file: DroppedFile | null) {
  if (!await rebuildScene(project, file)) return;
  pendingProject = null;
  projectBake = project.bake;
  projectFile = handle && { handle, key: projectKey() };
  pane?.refresh();
  if (currentBakeFingerprint() === project.bake.fingerprint) notify(`${name} ouvert.`);
  else notify(`${name} ouvert, mais le calcul a changé depuis (code ${project.app.commit}) : un nouveau bake donnera un autre fichier.`, 'error');
}

await rebuildScene();

// avance initiale (captures reproductibles) : sautée si un fichier baké est joué directement
const t0 = performance.now();
if (!(Q.has('dsweat') && state.source === 'file')) stepSim(Math.round(qn('t', 0) / DT));
const warmMs = performance.now() - t0;

// ---------------------------------------------------------------- interface
if (!shot) {
  pane = buildPanel({
    state, params, aspect, sun: sun.position, view: gameView, scenes: SCENES, onEdit: recordEdit, onActivity: () => wake(true),
    testCase: testCase?.name, development: import.meta.env.DEV,
    actions: {
      rebuildScene: () => { void rebuildScene(); }, rebuildSim, exportGlb: () => { void downloadGlb(); }, setCam: () => setCam(state.cam), setQuality, applyPreset, syncAspect, applySupport,
      setSeed: () => { params.seed = state.seed; rebuildSim(); }, paramChanged,
      refog: () => { fogStart = state.source === 'file' && player ? fileClock : (live ? live.sim.tick * DT : 0); wake(); }, gameView: viewLikeGame,
      setPaintMode, showMask: () => { maskOverlay.value = state.showMask ? 1 : 0; wake(); },
      fillMask: (v) => editMask(v ? 'masque rempli' : 'masque vidé', () => painter!.fill(v)), invertMask: () => editMask('masque inversé', () => painter!.invert()),
      saveProject: () => { void saveProject(); }, openFiles: () => { void openFromDisk(); },
      startBake, cancelBake: () => cancelBake(true), downloadBake, refreshBakeStatus, applyWetSource,
      singleStep, exportReport,
      openTest: (name) => window.open(`?essai=${name}${backend === 'webgl2' ? '&webgl=1' : ''}`, '_blank', 'noopener'),
      keepAsReference, pickReference: () => { void pickReference(); }, showCompare: refreshCompare,
    },
  });
  installKeyboard();
  updateBakeButtons();
}

async function openFromDisk() {
  try { await openAll(await pickFiles()); } catch (e) { notify(`Ouverture impossible : ${reasonOf(e)}.`, 'error'); }
}
/** réglage du solveur changé dans le panneau */
function paramChanged(k: keyof DropParams, rebuild: boolean) {
  if (!live) return;
  if (rebuild) rebuildSim(); else { live.sim.p = { ...params, gravity: live.sim.p.gravity }; live.sim.applyParams(); live.sim.setGravity(...objectGravity()); refreshBakeStatus(); }
  if (k === 'dryTime' || k === 'contactAngle') syncAspect();
}
/** recule la caméra, dans sa direction actuelle, jusqu'à montrer le support à la même échelle que l'écran du jeu */
function viewLikeGame() {
  const d = Math.min(camera.far * 0.9, distanceForScale(pxPerMm(gameView), camera.fov, innerHeight));
  camera.position.sub(controls.target).setLength(d).add(controls.target);
  controls.update();
  wake();
}
let manualTime = 0;
function singleStep() {
  state.playing = false;
  if (state.source === 'file' && player) fileClock += DT;
  else stepSim(1);
  manualTime += DT;
  wake(true);
}
function installKeyboard() {
  const help = document.createElement('div');
  help.id = 'help'; help.hidden = true;
  help.append(...HELP.flatMap(([k, what]) => { const a = document.createElement('kbd'), b = document.createElement('span'); a.textContent = k; b.textContent = what; return [a, b]; }));
  help.addEventListener('click', () => { help.hidden = true; });
  document.body.append(help);
  // texte tapé et pas encore validé : Ctrl+Z lui revient ; validé, ou curseur, ou liste : il revient au Studio
  let typing = false;
  addEventListener('input', () => { typing = true; }, true);
  for (const done of ['change', 'focusin']) addEventListener(done, () => { typing = false; }, true);
  for (const way of ['undo', 'redo'] as const) document.getElementById(way)!.addEventListener('click', (e) => { stepHistory(way); (e.currentTarget as HTMLElement).blur(); });
  addEventListener('keydown', (e) => {
    const action = actionOf(e, (e.ctrlKey || e.metaKey) && !typing ? 'none' : focusOf(e.target));
    if (!action) return;
    e.preventDefault();
    if (action === 'play') state.playing = !state.playing;
    else if (action === 'step') singleStep();
    else if (action === 'restart') rebuildSim();
    else if (action === 'bake') { if (activeWorker) cancelBake(true); else startBake(); }
    else if (action === 'compare') toggleCompare();
    else if (action === 'paint') { state.paint = !state.paint; setPaintMode(); }
    else if (action === 'smaller' || action === 'larger') state.brushMm = Math.min(80, Math.max(2, Math.round(state.brushMm * (action === 'larger' ? 1.15 : 1 / 1.15) + (action === 'larger' ? 0.5 : -0.5))));
    else if (action === 'undo' || action === 'redo') stepHistory(action);
    else if (action === 'save') void saveProject();
    else if (action === 'open') void openFromDisk();
    else if (action === 'diagnostic') pane?.toggleDiagnostic();
    else if (action === 'panel') pane?.toggle();
    else help.hidden = !help.hidden;
    pane?.refresh();
    wake(true);
  });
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
  if (!testCase) painter!.save(maskKey());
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
  wake();
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hitLocal = new THREE.Vector3();
/** masque avant le trait en cours ; null hors d'un trait */
let strokeBefore: Float32Array | null = null;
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
function dab() { painter!.dab(hitLocal, state.brushMm * 1e-3, state.brushStrength, state.brushMode === 'erase'); }
canvas.addEventListener('pointerdown', (e) => {
  if (!state.paint || e.button !== 0 || !pick(e)) return;
  strokeBefore = painter!.values.slice();
  canvas.setPointerCapture(e.pointerId);
  dab();
  wake();
});
canvas.addEventListener('pointermove', (e) => {
  if (!state.paint) return;
  if (pick(e) && strokeBefore) dab();
  wake();
});
const endStroke = (e: PointerEvent) => {
  const before = strokeBefore;
  if (!before) return;
  strokeBefore = null;
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  recordMask(state.brushMode === 'erase' ? 'trait effacé' : 'trait peint', before);
  wake(true);
};
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

// ---------------------------------------------------------------- bake
/** carte d'humidité affichée : live, ou celle du dernier bake si demandé */
function applyWetSource() {
  if (state.source === 'file' && lastSource !== 'file' && player) {
    const oldClock = live ? live.sim.tick * DT : 0;
    fileClock = live ? (live.sim.tick - bakeStart) * DT : 0;
    if (fogStart !== null) fogStart = fileClock - (oldClock - fogStart);
  } else if (state.source !== 'file' && lastSource === 'file') {
    const newClock = live ? live.sim.tick * DT : 0;
    if (fogStart !== null) fogStart = newClock - (fileClock - fogStart);
  }
  lastSource = state.source;
  if (!wet) return;
  const s = (state.showBaked || (state.source === 'file' && player)) && bakedWet ? bakedWet : liveWet;
  if (s) wet.setSource(s);
  syncAspect();
  wake(true);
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
  pane?.setBake({ canDownload: state.bakeStatus === 'prêt' && !!baked && !!bakedSnapshot, running: !!activeWorker, loaded: !!player });
  updateHud();
}

/** en bas à gauche : ce qui est affiché, et l'état du bake sans ouvrir son dossier */
function updateHud() {
  if (shot || !live) return;
  for (const [way, label] of Object.entries(edits.next)) {
    const b = document.getElementById(way) as HTMLButtonElement;
    b.disabled = label === null;
    b.title = label ?? '';
  }
  const file = state.source === 'file' && player;
  hudText.textContent = `${PRESET_LABELS[state.preset] ?? state.preset} · ${file ? `fichier baké ${player!.time.toFixed(1)} s` : `simulation ${(live.sim.tick * DT).toFixed(1)} s`} · ${field?.instanceCount ?? 0} gouttes${state.playing ? '' : ' · pause'}`;
  hudBake.dataset.state = state.bakeStatus;
  hudBake.textContent = state.bakeStatus === 'en cours' ? state.bake.split('\n')[0] : `bake ${state.bakeStatus}`;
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
    const { file: f } = useBaked(m.bytes, r.periods * loopTicksOf(spec.params.loopDuration), bakedFilename(finishedSnap));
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
    void compareWithProject(m.bytes, finishedSnap);
    (window as any).__bake = { ...r, hashes: undefined, engine: m.engine, revision: id, fingerprint: finishedSnap.fingerprint, filename: bakedFilename(finishedSnap) };
    updateBakeButtons();
    pane?.refresh();
  };
  w.onerror = (err) => {
    if (activeWorker !== w) return;
    w.terminate();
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
/** bake refait avec les entrées d'un projet : dit s'il redonne le fichier noté dans ce projet, à l'octet près */
async function compareWithProject(bytes: Uint8Array, snap: BakeSnapshot) {
  const want = projectBake;
  if (!want?.sha256 || want.fingerprint !== snap.fingerprint) return;
  const same = await sha256Hex(bytes as BufferSource) === want.sha256;
  if (bakedSnapshot !== snap) return;
  state.bake += same ? '\nidentique au fichier du projet' : '\ndifférent du fichier du projet : le calcul a changé';
  pane?.refresh();
}
/**
 * Fichier baké joué sur le support courant (bake du Studio, ou `?dsweat=<url>` : fichier du bake en ligne de commande).
 * `start` : tick du solveur live correspondant à τ = 0.
 */
function useBaked(bytes: Uint8Array, start: number, name: string) {
  // tout est lu et contrôlé avant de toucher au lecteur en place : un fichier refusé ne change rien
  const asset = parseDropSweat(bytes), f = asset.file;
  baked = bytes;
  bakedName = name;
  // lecteur sur le même hôte, le même champ de gouttes et le même matériau : seule la source change. L'ancien est
  // libéré d'abord (son masque d'émission, ses tampons), avant que le nouveau ne pose le sien (lot 6.3f)
  player?.dispose();
  player = new DropSweatPlayer(asset, host!, { field: field!, wet: wet!, renderer, onWarning: (w) => console.warn(w) });
  bakeStart = start;
  fileClock = Q.has('dsweat') && state.source === 'file' && start === 0 ? qn('t', 0) : (live ? (live.sim.tick - start) * DT : 0);
  syncAspect();
  if (f.wetMap) {
    const previous = bakedWet;
    bakedWet = wetSourceFromImage(f.wetMap.data, f.wetMap.width, f.wetMap.height, asset.meta.loopDuration).source;
    applyWetSource();
    previous?.texture.dispose();
  }
  wake(true);
  return asset;
}
// ---------------------------------------------------------------- comparaison A | B (lot 6.6c)
function dropReference() {
  reference?.dispose();
  reference = null;
  state.compare = false;
  refreshCompare();
}
function setReference(asset: DropSweatAsset, name: string, start: number) {
  dropReference();
  reference = new Reference(renderer, {
    asset, name, start, host: host!, material: supportMaterial(ts.material), aspect: { ...aspect }, solver: params,
    metersPerUV: ts.metersPerUV, uvChannel: ts.uvChannel ?? 0, debugView: state.debugView, maxInstances: field!.maxInstances,
    dropQuality: graphics.dropQuality, wetnessQuality: graphics.wetnessQuality,
  });
  state.compare = true;
  refreshCompare();
  wake(true);
}
/** le fichier affiché ou baké devient A : on peut alors changer les réglages et voir B à côté */
function keepAsReference() {
  if (!player) { notify('Rien à garder comme A : baker une boucle ou en ouvrir une d\'abord.'); return; }
  setReference(player.asset, bakedName, bakeStart);
  notify('Boucle gardée à gauche (A). Changer l\'ambiance ou l\'aspect ne touche plus que B, à droite.');
}
function openReference(name: string, bytes: Uint8Array) {
  try {
    const asset = parseDropSweat(bytes), g = host!.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const off = supportMismatch(asset.meta.mesh, g.boundingBox!.min.toArray(), g.boundingBox!.max.toArray());
    // comparer deux supports n'a pas de sens : refusé, contrairement à une boucle simplement ouverte
    if (off) { notify(`${name} refusé comme A : ${off}.`, 'error'); return; }
    setReference(asset, name, 0);
  } catch (e) { notify(`${name} non chargé : ${reasonOf(e)}.`, 'error'); }
}
async function pickReference() {
  try {
    const file = (await pickFiles()).find((f) => kindOfFile(f.name) === 'loop');
    if (file) openReference(file.name, new Uint8Array(file.data));
  } catch (e) { notify(`Ouverture impossible : ${reasonOf(e)}.`, 'error'); }
}
function toggleCompare() {
  if (!reference) keepAsReference(); else state.compare = !state.compare;
  refreshCompare();
}
/** deux fichiers : B donne le départ commun, donc le même instant de boucle. Simulation : départ de A */
const compareStart = () => (state.source === 'file' && player ? bakeStart : reference!.start);
/** rideau et texte du panneau */
function refreshCompare() {
  if (!reference) { state.compareInfo = 'aucune boucle gardée comme A'; curtain.hide(); curtainView.release(); return; }
  const file = state.source === 'file' && player ? player : null, a = reference.player.asset, begin = compareStart() * DT;
  state.compareInfo = [
    `A : ${reference.name}`, `    ${describeLoop(a)}`,
    file ? `B : ${bakedName}` : 'B : simulation en direct', ...(file ? [`    ${describeLoop(file.asset)}`] : []),
    ...(file ? (file.asset.meta.loopTicks === a.meta.loopTicks ? [] : ['durées différentes : même instant au premier tour seulement'])
      : [begin > 0 ? `la boucle A commence à t = ${begin.toFixed(1)} s` : 'la boucle A commence à t = 0', state.periodic ? 'vent périodique, comme dans un bake' : 'vent libre : gouttes à d\'autres instants que dans A']),
  ].join('\n');
  if (state.compare) curtain.show(reference.name, file ? bakedName : 'simulation'); else { curtain.hide(); curtainView.release(); }
}
function downloadBake() {
  if (state.bakeStatus !== 'prêt' || !baked || !bakedSnapshot) return;
  downloadBlob(bakedFilename(bakedSnapshot), new Blob([baked as BlobPart], { type: 'application/octet-stream' }));
}
/**
 * Export du support tel que baké (étape 4.3) : géométrie dédoublée aux coutures et atlas des traînées dans son canal,
 * squelette en pose de liaison, clips du fichier, matériau d'origine ; le champ de gouttes n'est pas exporté.
 */
function exportGlb(): Promise<ArrayBuffer | null> {
  return exporting ??= writeGlb().finally(() => { exporting = null; });
}
/** export en cours : le support est démonté, donc plus d'image ni de second export d'ici la fin */
let exporting: Promise<ArrayBuffer | null> | null = null;
async function writeGlb(): Promise<ArrayBuffer | null> {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  if (!glb) return null;
  const mesh = glb.mesh, mat = mesh.material, sk = mesh as THREE.SkinnedMesh;
  const fields = [field, reference?.field].flatMap((f) => (f ? [f] : []));
  mesh.remove(...fields);
  mesh.material = glb.sourceMaterial;
  // masque peint et seuils de givre : attributs propres au Studio, pas exportés
  const own = ['dsMask', 'dsFrost'].flatMap((name) => { const a = mesh.geometry.getAttribute(name); return a ? [{ name, a }] : []; });
  for (const { name } of own) mesh.geometry.deleteAttribute(name);
  // pose affichée, remise à la fin : en pause, le mixeur ne réécrit pas une valeur qu'il croit déjà posée
  const bones = sk.isSkinnedMesh ? sk.skeleton.bones.map((b) => ({ b, p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() })) : [];
  if (sk.isSkinnedMesh) sk.skeleton.pose();
  glb.root.updateMatrixWorld(true);
  try {
    const out = await new GLTFExporter().parseAsync(glb.root, { binary: true, animations: glb.clip ? [glb.clip] : [] });
    return out as ArrayBuffer;
  } finally {
    for (const { b, p, q, s } of bones) { b.position.copy(p); b.quaternion.copy(q); b.scale.copy(s); }
    mesh.material = mat;
    for (const { name, a } of own) mesh.geometry.setAttribute(name, a);
    mesh.add(...fields);
    applyDisplayPose();
  }
}
async function downloadGlb() {
  const bytes = await exportGlb();
  if (!bytes || !glb) return;
  downloadBlob(glb.file.replace(/\.glb$/i, '') + (glb.generatedUV ? '-uv' : '') + '.glb', new Blob([bytes], { type: 'model/gltf-binary' }));
}
/** empreinte SHA-256 et taille du dernier bake (parité avec le bake en ligne de commande, tools/bake-cli) */
(window as any).__bakeDigest = async () => {
  if (!baked) return null;
  return { bytes: baked.length, sha256: await sha256Hex(baked as BufferSource) };
};
/** matrices d'os du clip échantillonnées (comparaison avec l'échantillonnage sans three du bake en ligne de commande) */
(window as any).__poseMatrices = () => (poseData ? Array.from(poseData.matrices) : null);
/**
 * outillage des captures : solveur live courant, ticks à la demande (lecture arrêtée en mode capture), caméra libre
 * (position et cible dans le repère du support, comme les positions du solveur)
 */
(window as any).__live = {
  get: () => live,
  step: (n: number) => { stepSim(n); wake(true); },
  look: (pos: number[], target: number[]) => {
    host!.updateWorldMatrix(true, false);
    camera.position.set(pos[0], pos[1], pos[2]).applyMatrix4(host!.matrixWorld);
    controls.target.set(target[0], target[1], target[2]).applyMatrix4(host!.matrixWorld);
    controls.update();
    wake(true);
  },
};
(window as any).__exportGlb = async () => { const b = await exportGlb(); return b ? Array.from(new Uint8Array(b)) : null; };
const wakeOnWrite = <T extends object>(target: T): T => new Proxy(target, {
  set(o, k, v) { const ok = Reflect.set(o, k, v); wake(true); return ok; },
});
// API de test contrôlé pour la recette Playwright 6.1a (PLAN §14.3)
(window as any).__studio = {
  state: wakeOnWrite(state),
  params: wakeOnWrite(params),
  aspect: wakeOnWrite(aspect),
  applyPreset,
  rebuildScene,
  rebuildSim,
  setCam,
  setQuality,
  syncAspect,
  startBake,
  cancelBake,
  isSleeping: () => !loopRunning,
  getQuality: () => ({ choice: state.quality, ...graphics }),
  refreshBakeStatus,
  diagnostic,
  getBakeStatus: () => state.bakeStatus,
  getBakeFilename: () => (state.bakeStatus === 'prêt' && baked && bakedSnapshot ? bakedFilename(bakedSnapshot) : null),
  isDownloadDisabled: () => (pane ? pane.downloadDisabled() : state.bakeStatus !== 'prêt' || !baked || !bakedSnapshot),
  getBakedBytes: () => (state.bakeStatus === 'prêt' && baked ? Array.from(baked) : null),
  getCurrentFingerprint: () => currentBakeFingerprint(),
  getSimParams: () => (live ? { ...live.sim.p } : null),
  getMaterialUniforms: () => ({
    refract: field?.material.dropUniforms.refract.value ?? null,
    contactAngleDeg: field ? +(field.material.dropUniforms.contactAngle.value * 180 / Math.PI).toFixed(4) : null,
    porosity: wet?.uniforms.porosity.value ?? null,
    microDensity: wet?.uniforms.microDensity.value ?? null,
    dryTime: wet?.uniforms.dryTime.value ?? null,
    host: wet ? [wet.uniforms.porosity, wet.uniforms.darken, wet.uniforms.absorb, wet.uniforms.filmCoat].map((x) => +x.value.toFixed(4)).join(' ') : null,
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
  /** comparaison A | B (lot 6.6c) */
  keepAsReference, openReference: (name: string, bytes: number[]) => openReference(name, new Uint8Array(bytes)),
  setCurtain: (x: number) => curtain.move(x),
  getCompare: () => (reference ? { on: state.compare, name: reference.name, curtain: curtain.position, time: reference.player.time, timeB: player?.time ?? null, info: state.compareInfo } : null),
  /** projet en texte, et ouverture d'un projet (lot 6.6a) */
  saveProject: async () => serializeProject(await captureProject()),
  loadProject: (text: string, name = 'projet.dsproj.json') => openProject(name, text, null),
  /** support affiché avec le matériau mouillé et le champ de gouttes du Studio */
  getDisplayed: () => !!host && !!field && host.material === wet?.material && field.parent === host,
  /** gouttes tenues par le givre : fichier affiché, puis boucle A */
  getFrozen: () => [player, reference?.player].map((p) => p?.frostHold.activeCount ?? 0),
  getCamera: () => ({ position: camera.position.toArray(), target: controls.target.toArray() }),
  gameView,
  getCameraDistance: () => camera.position.distanceTo(controls.target),
  setMaskFraction: (v: number) => { if (!painter) return; editMask('masque', () => painter!.fill(v)); },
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
    const { file: f, meta } = useBaked(bytes, 0, name);
    state.bake = `fichier ${name}\nboucle ${meta.loopDuration} s, ${f.tracks.count} pistes\nfichier ${(bytes.length / 1e6).toFixed(2)} Mo`;
    updateBakeButtons();
  } catch (e) {
    if (shot) throw e;
    notify(`${name} non chargé : ${reasonOf(e)}.`, 'error');
  }
}

// ---------------------------------------------------------------- boucle
const hostQuat = new THREE.Quaternion();
/** cadence du panneau et des textes : à chaque image, ils prenaient près de la moitié du JavaScript de la page */
const PANEL_MS = 200;
let acc = 0, frames = 0, lastUpload = 0, tickMs = 0;
function renderFrame() {
  timer.update();
  if (exporting || contextLost) return; // la dernière image reste à l'écran
  const elapsed = Math.min(0.1, timer.getDelta());
  const controlsChanged = controls.update();
  const active = shot || !(window as any).__ready || state.playing || manualTime > 0 || controlsChanged || dirty;
  if (!active) {
    if (++idleFrames >= 1) {
      loopRunning = false;
      renderer.setAnimationLoop(null);
    }
    return;
  }
  idleFrames = 0;
  dirty = false;
  // En pause, seul un pas demandé avance le front de gel et les fondus de dégel, y compris dans A.
  const dt = (state.playing ? elapsed : 0) + manualTime;
  manualTime = 0;
  const fileMode = state.source === 'file' && !!player;
  if (fileMode) {
    if (state.playing) fileClock += elapsed * state.speed;
  } else if (live && state.playing) {
    acc += elapsed * state.speed;
    let n = Math.floor(acc / DT);
    acc -= n * DT;
    const maxTicks = graphics.maxTicksPerFrame;
    if (n > maxTicks) { n = maxTicks; acc = 0; }
    if (n > 0) {
      const ts0 = performance.now();
      const ran = stepSimBudget(n, graphics.maxStepMs);
      if (ran < n) acc = 0;
      if (ran > 0) tickMs = tickMs * 0.9 + ((performance.now() - ts0) / ran) * 0.1;
    }
  }
  if (live && field && wet && wetTex) {
    const sim = live.sim;
    applyDisplayPose();
    // givre de cette image, posé avant de placer les gouttes
    if (state.frostRate) state.frost = Math.min(1, Math.max(0, state.frost + state.frostRate * dt));
    if (player) player.frost = state.frost;
    if (fileMode && player) {
      // horloge propre du lecteur baké : pas de simulation live ni d'envoi wetTex 16 Mo
      player.intensity = state.intensity;
      player.dryness = state.dryness;
      player.syncTime(fileClock, dt, camera);
      evalMs = evalMs * 0.9 + player.stats.evalMs * 0.1;
    } else {
      let n = fillFromSim(sim, field, state.intensity * (1 - state.dryness), posed, live.blend, liveAnchors);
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
    wet.uniforms.frost.value = state.frost;
    wet.uniforms.dryness.value = state.dryness;
    // direction de la lumière dans l'espace local du support (le champ de gouttes est son enfant), nœuds du glb compris
    const ld = field.material.dropUniforms.lightDir.value;
    ld.copy(sun.position).normalize().applyQuaternion(host!.getWorldQuaternion(hostQuat).invert());
    if (!fileMode) {
      wet.uniforms.time.value = sim.tick * DT;
      wet.uniforms.intensity.value = Math.min(1, state.intensity * 1.5);
      wet.uniforms.microMask.value = 1;
      wet.uniforms.wetOverride.value = -1;
    }
    // âge de la buée : ?fogage=s fixe (captures), sinon temps écoulé depuis « rembuer »
    const clockTime = fileMode ? fileClock : sim.tick * DT;
    wet.uniforms.fogAge.value = Q.has('fogage') ? qn('fogage', 1e6) : fogStart === null ? 1e6 : clockTime - fogStart;
    if (reference && state.compare) {
      reference.update({
        time: fileMode ? fileClock : (sim.tick - compareStart()) / 120, dt, intensity: state.intensity, dryness: state.dryness, frost: state.frost,
        fogAge: wet.uniforms.fogAge.value, lightDir: ld,
      }, camera);
    }
    // commit() remet la visibilité à chaque image. La carte et les deux lecteurs continuent à évoluer.
    if (state.hideDrops) {
      field.visible = false;
      if (reference) reference.field.visible = false;
    }
    const now = performance.now();
    const usingLiveWet = !fileMode && !(state.showBaked && bakedWet);
    if (usingLiveWet && live.raster.dirty && (now - lastUpload > graphics.wetUploadMs || !state.playing || shot)) {
      live.raster.applyDilation();
      wetTex.needsUpdate = true; live.raster.dirty = false; lastUpload = now;
    }
    if (now - lastPanel < PANEL_MS && !shot) return present();
    lastPanel = now;
    if (pane?.diagnosticOpen) state.stats = diagnosticText();
    if (pane?.viewOpen) gameView.report = describeView(gameView, dropDiameters(field.posRadius, field.instanceCount, host!.matrixWorld.getMaxScaleOnAxis()));
    updateHud();
    refreshCompare();
    pane?.refresh();
  }
  present();
}
wake(true);
/** Les statistiques du solveur en parallèle ne décrivent pas forcément le fichier affiché. */
function diagnostic() {
  if (!live || !field || !wet) return null;
  const file = state.source === 'file' ? player : null;
  const A = state.compare ? reference : null;
  return {
    commit: __APP_COMMIT__, backend, initialCase: testCase?.name ?? null,
    scene: shown.scene, preset: state.preset, seed: params.seed, tick: live.sim.tick, playing: state.playing,
    camera: { position: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov, width: canvas.width, height: canvas.height },
    view: wet.uniforms.debugView.value, hideDrops: state.hideDrops, frost: state.frost, frostRate: state.frostRate, dryness: state.dryness, intensity: state.intensity,
    source: file ? 'file' : 'live', wetMap: (file || state.showBaked) && bakedWet ? 'file' : 'live',
    fileTime: file?.time ?? null, lod: file?.stats.lod ?? null,
    frozen: (file ? file.frostHold : frostHold)?.activeCount ?? 0, ...inspectField(field),
    reference: A ? { fileTime: A.player.time, frozen: A.player.frostHold.activeCount, ...inspectField(A.field) } : null,
    live: { alive: live.sim.alive, arcs: live.sim.arcCount, ...live.sim.stats },
  };
}

function diagnosticText() {
  const d = diagnostic();
  if (!d || !live) return '';
  const s = d.live, p = live.proxy;
  const source = d.fileTime === null ? 'simulation' : `fichier ${d.fileTime.toFixed(3)} s · niv. ${d.lod}`;
  return [
    `${backend} · ${QUALITY_LABELS[graphics.tier]} · ${source}`,
    `pas ${d.tick} · graine ${d.seed} · UV${ts.uvChannel ?? 0}`,
    `${d.instances}/${d.capacity} instances · ${d.airborne} en vol`,
    `${d.frozen} gelées · ${d.invalid} invalides`,
    d.reference ? `A : ${d.reference.instances} dont ${d.reference.invalid} invalides` : `carte : ${d.wetMap === 'file' ? 'fichier' : 'simulation'}`,
    `${p.nTris} tri · ${p.shells} coques · ${p.boundaryEdges} bords`,
    `${live.sim.siteCount} sites · ${live.sim.wet.size} cellules humides`,
    `simulation : ${s.alive} gouttes · ${s.arcs} arcs`,
    `${s.emitted} émises · ${s.merged} fusions · ${s.beads} perles`,
    `${s.detached} détachées · ${s.landed} atterries`,
    `${s.edgeEscapes} sorties · ${s.shellJumps} sauts · max ${s.maxCrossings}`,
    (tickMs ? `pas ${tickMs.toFixed(3)} ms` : 'pas non mesuré') + (d.fileTime === null ? '' : ` · lecture ${evalMs.toFixed(3)} ms`),
  ].join('\n');
}

function exportReport() {
  const d = diagnostic();
  if (!d || !live || !painter) return;
  const report = { ...d, fingerprint: currentBakeFingerprint(), maskCoverage: painter.coverage(),
    solver: live.sim.p, displayedSolver: shownSolver(), aspect, sun: sun.position.toArray(), lightMode,
    speed: state.speed, periodic: state.periodic, tilt: state.tilt, clipTime: poseSrc ? clipTimeAt(d.tick) : null,
    mesh: { triangles: live.proxy.nTris, shells: live.proxy.shells, boundaryEdges: live.proxy.boundaryEdges },
    support: state.support, uvChannel: ts.uvChannel ?? 0, bakeStatus: state.bakeStatus };
  downloadBlob(`diagnostic-${d.scene}-${d.tick}.json`, new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
}

function present() {
  if (reference && state.compare && field) curtainView.render(scene, camera, curtain.position, reference, field); else renderer.render(scene, camera);
  if (++frames >= 3 && bakeDone && !(window as any).__ready) {
    const sim = live!.sim;
    (window as any).__info = { uv: glb ? { channel: ts.uvChannel ?? 0, generated: glb.generatedUV, uv0: glb.uvAudit.ok ? 'ok' : glb.uvAudit.reasons.join(', ') } : null, clip: poseSrc ? { name: poseSrc.name, t: +clipTimeAt(sim.tick).toFixed(3) } : null, mask: painter && !painter.isFull() ? +painter.coverage().toFixed(3) : null, backend, src: state.source === 'file' && player ? 'file' : 'live', tau: player ? +player.time.toFixed(3) : null, instances: field!.instanceCount, t: +(sim.tick * DT).toFixed(2), alive: sim.alive, arcs: sim.arcCount, merged: sim.stats.merged, detached: sim.stats.detached, warmMs: Math.round(warmMs), tickMs: +(warmMs / Math.max(1, sim.tick)).toFixed(3) };
    (window as any).__ready = true;
  }
}
