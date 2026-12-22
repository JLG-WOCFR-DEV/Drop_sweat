// Banc de charge Web (lot 6.3e) : mêmes scènes, même disposition, même trajet de caméra et mêmes états que le banc
// Unreal du lot 6.3d (DropSweatLoadMode.cpp). Piloté par tools/dist-check/run-load.mjs via window.__load.
//   load.html?scene=plant|character|mixed&count=n[&webgl=1][&timing=cpu|gpu][&frames=2000]
// timing=gpu : renderer créé avec trackTimestamp, temps GPU des passes lu après chaque image (le CPU attend le GPU) ;
// timing=cpu : sans requêtes ni attente, temps CPU seulement. Les deux passages sont fusionnés par le pilote.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { loadDropSweat, DropSweatPlayer, type DropSweatAsset } from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const sceneName = Q.get('scene') ?? 'plant';
const count = sceneName === 'mixed' ? 3 : Math.max(1, Number(Q.get('count') ?? 1));
const forceWebGL = Q.get('webgl') === '1';
const timing = Q.get('timing') === 'gpu' ? 'gpu' : 'cpu';
const passFrames = Math.max(100, Number(Q.get('frames') ?? 2000));
const SKIP = 60; // images ignorées après chaque bascule (comme Unreal)
const LOOK_BACK = 10; // début de passage : caméra retournée (supports hors champ vus une fois, comme Unreal)
const DT = 1 / 60; // pas fixe

const hud = document.getElementById('hud')!;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL, trackTimestamp: timing === 'gpu' });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
// renderer.info n'est remis à zéro que par la boucle d'animation (requestAnimationFrame) : ce banc enchaîne ses
// images lui-même, il remet donc les compteurs à zéro avant chaque rendu
renderer.info.autoReset = false;
const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

// Three 0.187, WebGPU : les gouttes lisent l'image déjà rendue (viewportSharedTexture). Pour la copier, le moteur
// termine la passe puis la rouvre avec le même descripteur, donc les mêmes requêtes de temps : la reprise réécrit le
// début et la fin, et seul le dernier morceau (les gouttes) était compté. Ici, la reprise n'écrit que la fin : la durée
// va du début de la première passe à la fin de la dernière, copie comprise. WebGL2 encadre déjà tout le rendu par une
// seule requête TIME_ELAPSED.
interface PassWrites { querySet: unknown; beginningOfPassWriteIndex?: number; endOfPassWriteIndex?: number }
interface BackendShim {
  get(o: object): { descriptor?: { timestampWrites?: PassWrites }; currentPass?: unknown };
  copyFramebufferToTexture(texture: unknown, renderContext: object, rectangle: unknown): void;
}
if (timing === 'gpu' && backend === 'webgpu') {
  const be = renderer.backend as unknown as BackendShim;
  const copy = be.copyFramebufferToTexture.bind(be);
  be.copyFramebufferToTexture = (texture, renderContext, rectangle) => {
    const data = be.get(renderContext);
    const tw = data.descriptor?.timestampWrites;
    if (data.currentPass && data.descriptor && tw && tw.endOfPassWriteIndex !== undefined) {
      data.descriptor.timestampWrites = { querySet: tw.querySet, endOfPassWriteIndex: tw.endOfPassWriteIndex };
    }
    copy(texture, renderContext, rectangle);
  };
}

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;

// Repère d'Unreal (x devant, y à droite, z en haut, cm) vers Three.js (m) : (x, y, z) → (y, z, −x) / 100.
const ue = (x: number, y: number, z: number) => new THREE.Vector3(y / 100, z / 100, -x / 100);
// L'import Unreal du glTF pose (x, y, z) en (x, z, y) : en Three.js, le même support tourne de 90° autour de y.
const ROT_Y = Math.PI / 2;
// Soleil de l'exemple, (0,4 ; 0,8 ; 0,5) dans le repère du glTF, tourné comme les supports
const sunDir = new THREE.Vector3(0.4, 0.8, 0.5).applyAxisAngle(new THREE.Vector3(0, 1, 0), ROT_Y).normalize();
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.copy(sunDir);
scene.add(sun);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 0.8 }));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.005, 60);

type Kind = 'plant' | 'character' | 'ledge';
const FILES: Record<Kind, { glb: string; ds: string; porosity: number; material: () => THREE.Material }> = {
  plant: { glb: 'plant.glb', ds: 'plant-leafrain.dsweat', porosity: 0.12,
    material: () => new THREE.MeshPhysicalMaterial({ color: 0x3b6e34, roughness: 0.48, clearcoat: 0.3, clearcoatRoughness: 0.35 }) },
  character: { glb: 'character.glb', ds: 'character-sweat.dsweat', porosity: 0.35,
    material: () => new THREE.MeshStandardMaterial({ color: 0xc08a6c, roughness: 0.55, metalness: 0 }) },
  ledge: { glb: 'ledge.glb', ds: 'ledge-storm.dsweat', porosity: 0.85,
    material: () => new THREE.MeshStandardMaterial({ color: 0x5c6066, roughness: 0.72, metalness: 0 }) },
};
// rayons englobants relevés par le banc Unreal (cm) : la disposition est la même au centimètre près
const UE_RADIUS: Record<Kind, number> = { plant: 17.2, character: 40.7, ledge: 16.6 };

// matériau sec (état bare) : la copie que fait applyWetness, sans la fonction d'humidité
const WET_KEYS = ['color', 'map', 'roughness', 'roughnessMap', 'metalness', 'metalnessMap', 'normalMap', 'normalScale', 'aoMap', 'aoMapIntensity', 'emissive',
  'emissiveMap', 'emissiveIntensity', 'envMapIntensity', 'side', 'vertexColors', 'clearcoat', 'sheen', 'sheenColor', 'sheenRoughness'];
function dryCopy(base: THREE.Material): THREE.Material {
  const mat = new THREE.MeshPhysicalNodeMaterial();
  const src = base as unknown as Record<string, unknown>;
  for (const k of WET_KEYS) {
    const v = src[k] as { clone?: () => unknown; isTexture?: boolean } | undefined;
    if (v === undefined) continue;
    (mat as unknown as Record<string, unknown>)[k] = v && typeof v.clone === 'function' && !v.isTexture ? v.clone() : v;
  }
  return mat;
}

const loader = new GLTFLoader();
const kindsUsed: Kind[] = sceneName === 'plant' ? ['plant'] : sceneName === 'character' ? ['character'] : ['ledge', 'character'];
const loaded = new Map<Kind, { gltf: Awaited<ReturnType<GLTFLoader['loadAsync']>>; asset: DropSweatAsset; dry: THREE.Material }>();
await Promise.all(kindsUsed.map(async (k) => {
  const [gltf, asset] = await Promise.all([loader.loadAsync(`./${FILES[k].glb}`), loadDropSweat(`./${FILES[k].ds}`)]);
  loaded.set(k, { gltf, asset, dry: dryCopy(FILES[k].material()) });
}));

interface Support {
  root: THREE.Object3D;
  mesh: THREE.Mesh;
  player: DropSweatPlayer;
  wetMat: THREE.Material;
  dryMat: THREE.Material;
  mixer: THREE.AnimationMixer | null;
  action: THREE.AnimationAction | null;
  loopOffset: number;
  animOffset: number;
  group: string;
}
const supports: Support[] = [];

function firstMesh(root: THREE.Object3D): THREE.Mesh {
  let found: THREE.Mesh | undefined;
  root.traverse((o) => { if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh; });
  if (!found) throw new Error('maillage introuvable');
  return found;
}

/** Centre des bornes du support posé à l'origine (tourné), en Three.js. */
function boundsCenter(kind: Kind): THREE.Vector3 {
  const src = loaded.get(kind)!.gltf.scene;
  const probe = new THREE.Group();
  probe.rotation.y = ROT_Y;
  probe.add(src.clone(true));
  probe.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(probe).getCenter(new THREE.Vector3());
}
const centers = new Map<Kind, THREE.Vector3>(kindsUsed.map((k) => [k, boundsCenter(k)]));

function addSupport(kind: Kind, centerUE: THREE.Vector3, group: string, index: number, total: number) {
  const L = loaded.get(kind)!;
  const inner = kind === 'character' ? SkeletonUtils.clone(L.gltf.scene) : L.gltf.scene.clone(true);
  const root = new THREE.Group();
  root.rotation.y = ROT_Y;
  root.add(inner);
  // centre des bornes au point voulu, pied au sol (comme l'acteur Unreal en z = 0)
  const c = centers.get(kind)!;
  root.position.set(centerUE.x - c.x, 0, centerUE.z - c.z);
  scene.add(root);
  root.updateMatrixWorld(true);
  const mesh = firstMesh(inner);
  mesh.material = FILES[kind].material();
  let mixer: THREE.AnimationMixer | null = null, action: THREE.AnimationAction | null = null;
  const clip = L.gltf.animations[0];
  if (kind === 'character' && clip) {
    mixer = new THREE.AnimationMixer(inner);
    action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.play();
  }
  const player = new DropSweatPlayer(L.asset, mesh, { renderer, quality: 'game', wetness: { porosity: FILES[kind].porosity }, pauseOffscreen: Q.get('offscreen') !== '0' });
  player.setLightDirection(sunDir);
  player.intensity = 1;
  supports.push({
    root, mesh, player, wetMat: mesh.material as THREE.Material, dryMat: L.dry, mixer, action, group,
    loopOffset: player.loopSeconds * index / Math.max(1, total),
    animOffset: clip ? clip.duration * index / Math.max(1, total) : 0,
  });
}

// ---------------------------------------------------------------- disposition (DropSweatLoadMode::BuildScene)
function split(n: number, shares: number[]): number[] {
  const out: number[] = [];
  let used = 0;
  shares.forEach((s, k) => {
    let v = k === shares.length - 1 ? n - used : Math.round(n * s);
    if (k === 0) v = Math.max(v, Math.min(n, 1));
    v = Math.min(Math.max(v, 0), n - used);
    out.push(v);
    used += v;
  });
  return out;
}
const polar = (d: number, yawDeg: number) => { const y = (yawDeg * Math.PI) / 180; return [d * Math.cos(y), d * Math.sin(y)]; };
let index = 0;
function grid(kind: Kind, n: number, d0: number, d1: number, yaw0: number, yaw1: number, group: string) {
  if (n <= 0) return;
  const rows = Math.max(1, Math.round(Math.sqrt(n / 3)));
  const cols = Math.ceil(n / rows);
  for (let k = 0; k < n; k++) {
    const row = Math.floor(k / cols), col = k % cols;
    const d = rows > 1 ? d0 + ((d1 - d0) * row) / (rows - 1) : (d0 + d1) * 0.5;
    const shift = row % 2 ? 0.5 : 0;
    const yaw = cols > 1 ? yaw0 + (yaw1 - yaw0) * Math.min(1, (col + shift) / (cols - 1)) : (yaw0 + yaw1) * 0.5;
    const [x, y] = polar(d, yaw);
    addSupport(kind, ue(x, y, 0), group, index++, count);
  }
}
let focusUE: [number, number, number];
if (sceneName === 'plant') {
  const R = UE_RADIUS.plant;
  const g = split(count, [0.3, 0.4, 0.3]);
  grid('plant', g[0], R + 20, R + 45, -26, 26, 'proche');
  grid('plant', g[1], R + 180, R + 400, -24, 24, 'moyenne');
  grid('plant', g[2], R + 60, R + 150, 150, 210, 'hors champ');
  focusUE = [R + 32, 0, centers.get('plant')!.y * 100];
} else if (sceneName === 'character') {
  const R = UE_RADIUS.character;
  const g = split(count, [0.2, 0.4, 0.4]);
  grid('character', g[0], R + 40, R + 40, -18, 18, 'proche');
  grid('character', g[1], R + 150, R + 300, -22, 22, 'intermédiaire');
  grid('character', g[2], R + 700, R + 1000, -24, 24, 'éloigné');
  focusUE = [R + 40, 0, centers.get('character')!.y * 100];
} else {
  const RL = UE_RADIUS.ledge;
  grid('ledge', 2, RL + 25, RL + 25, -14, 14, 'proche');
  grid('character', 1, 110, 110, 0, 0, 'intermédiaire');
  focusUE = [RL + 25, 0, centers.get('ledge')!.y * 100];
}
const viewDistance = Math.hypot(focusUE[0], focusUE[1]);

/** Caméra en fonction du numéro d'image dans le passage (DropSweatLoadMode::PlaceCamera). */
function placeCamera(f: number) {
  const height = focusUE[2] + 0.15 * viewDistance;
  camera.position.copy(ue(0, 0, height));
  if (f < LOOK_BACK) {
    const p = (-8 * Math.PI) / 180;
    camera.lookAt(camera.position.clone().add(ue(-Math.cos(p) * 100, 0, Math.sin(p) * 100)));
  } else {
    const phase = (2 * Math.PI * (f - SKIP)) / passFrames;
    const amp = 0.3 * viewDistance;
    camera.position.copy(ue(0, amp * Math.sin(phase), height + 0.05 * viewDistance * Math.sin(2 * phase)));
    camera.lookAt(ue(focusUE[0], focusUE[1] + 0.5 * amp * Math.sin(phase), focusUE[2]));
  }
  camera.updateMatrixWorld(true);
}

// ---------------------------------------------------------------- états et mesure
type State = 'full' | 'nodrops' | 'bare';
let state: State = 'full';
let passFrame = 0;

function setState(s: State) {
  state = s;
  passFrame = 0;
  for (const sp of supports) {
    if (s === 'bare') {
      // composants retirés : plus de gouttes dessinées ni de mise à jour, matériau sec
      if (sp.player.field.parent) sp.mesh.remove(sp.player.field);
      sp.mesh.material = sp.dryMat;
    } else {
      if (!sp.player.field.parent) sp.mesh.add(sp.player.field);
      sp.mesh.material = sp.wetMat;
      sp.player.forceLod = s === 'nodrops' ? 2 : undefined;
      sp.player.seek(sp.loopOffset);
    }
    if (sp.action && sp.mixer) {
      sp.action.time = sp.animOffset;
      sp.mixer.update(0);
    }
  }
}

const COLUMNS = ['engine', 'scene', 'count', 'pair', 'state', 'frame', 'dt_ms', 'game_ms', 'render_ms', 'gpu_ms', 'eval_ms', 'update_ms', 'material_ms',
  'async_ms', 'push_ms', 'drops', 'written', 'runs', 'visible', 'paused', 'lod0', 'lod1', 'lod2', 'draw_calls', 'triangles', 'mem_mb', 'upload_bytes'];
const rows: string[] = [];
const frustum = new THREE.Frustum();
const projView = new THREE.Matrix4();
const channel = new MessageChannel();
// cède la main au navigateur sans le plancher de 4 ms de setTimeout
const yieldTask = () => new Promise<void>((r) => { channel.port1.onmessage = () => r(); channel.port2.postMessage(0); });
let lastStart = 0;
let drawnFrames = 0, gpuFrames = 0;

async function frame(record: boolean, pair: number) {
  placeCamera(passFrame);
  const start = performance.now();
  const dtMs = lastStart > 0 ? start - lastStart : 0;
  lastStart = start;
  for (const sp of supports) {
    if (sp.mixer) {
      sp.mixer.update(DT);
      sp.root.updateMatrixWorld(true);
    }
  }
  let evalMs = 0, updMs = 0, drops = 0, upload = 0, paused = 0;
  const lods = [0, 0, 0];
  if (state !== 'bare') {
    for (const sp of supports) {
      const u0 = performance.now();
      sp.player.update(DT, camera);
      updMs += performance.now() - u0;
      evalMs += sp.player.stats.evalMs;
      drops += sp.player.stats.instances;
      lods[sp.player.stats.lod]++;
      // commit : 4 attributs × max(4, 4 n) flottants
      if (sp.player.stats.offscreen) { paused++; continue; }
      upload += 4 * Math.max(4, 4 * sp.player.field.instanceCount) * 4;
    }
  }
  renderer.info.reset();
  const t1 = performance.now();
  renderer.render(scene, camera);
  const t2 = performance.now();
  const info = renderer.info;
  let gpuMs: number | null = null;
  if (timing === 'gpu') {
    await renderer.resolveTimestampsAsync('render');
    gpuMs = info.render.timestamp;
    if (gpuMs > 0) gpuFrames++;
  } else {
    await yieldTask();
  }
  if (info.render.drawCalls > 0) drawnFrames++;
  if (record) {
    projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView);
    let visible = 0;
    for (const sp of supports) if (frustum.intersectsObject(sp.mesh)) visible++;
    const bare = state === 'bare';
    const cpu = timing === 'cpu';
    const v = (x: number | null, d: number) => (x === null ? '' : x.toFixed(d));
    rows.push([backend, sceneName, count, pair, state, passFrame,
      v(cpu ? dtMs : null, 4), v(cpu ? t1 - start : null, 4), v(cpu ? t2 - t1 : null, 4), v(gpuMs, 4),
      v(bare || !cpu ? null : evalMs, 4), v(bare || !cpu ? null : updMs - evalMs, 4), '', '', '',
      v(bare ? null : drops, 0), '', '', visible, v(bare ? null : paused, 0), v(bare ? null : lods[0], 0), v(bare ? null : lods[1], 0), v(bare ? null : lods[2], 0),
      info.render.drawCalls, Math.round(info.render.triangles), (info.memory.total / (1024 * 1024)).toFixed(1), v(bare ? null : upload, 0)].join(','));
  }
  passFrame++;
}

async function run(frames: number, record = false, pair = 0) {
  for (let i = 0; i < frames; i++) await frame(record, pair);
  hud.textContent = `${backend} · ${sceneName} × ${count} · ${state} · ${timing}`;
}

placeCamera(SKIP);
setState('full');
renderer.render(scene, camera);
const groups: Record<string, number> = {};
for (const sp of supports) groups[sp.group] = (groups[sp.group] ?? 0) + 1;

(window as unknown as Record<string, unknown>).__load = {
  backend,
  timing,
  supports: supports.length,
  groups,
  passFrames,
  skip: SKIP,
  columns: COLUMNS,
  setState,
  run,
  rows: () => rows.slice(),
  checks: () => ({ drawnFrames, gpuFrames }),
};
(window as unknown as Record<string, unknown>).__ready = true;
