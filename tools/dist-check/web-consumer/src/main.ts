import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  loadDropSweat,
  DropSweatPlayer,
  type DropSweatAsset,
  type DsweatMeta,
} from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const forceWebGL = Q.get('webgl') === '1';
const witnessMode = Q.get('witness') === '1';
const coldFrost = Q.get('coldFrost') === '1';

const hud = document.getElementById('hud')!;
const canvas = document.getElementById('c') as HTMLCanvasElement;

const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();

const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;

const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(0.4, 0.8, 0.5);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.005, 30);

const loader = new GLTFLoader();
const loadPair = async (glb: string, ds: string) => {
  const [g, asset]: [Awaited<ReturnType<GLTFLoader['loadAsync']>>, DropSweatAsset] = await Promise.all([
    loader.loadAsync(`./${glb}`),
    loadDropSweat(`./${ds}`),
  ]);
  return { gltf: g, asset };
};

const [ledgeRes, plantRes, charRes] = await Promise.all([
  loadPair('ledge.glb', 'ledge-storm.dsweat'),
  loadPair('plant.glb', 'plant-leafrain.dsweat'),
  loadPair('character.glb', 'character-sweat.dsweat'),
]);

const findFirstMesh = (root: THREE.Object3D): THREE.Mesh => {
  let found: THREE.Mesh | undefined;
  root.traverse((o) => { if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh; });
  if (!found) throw new Error('Maillage introuvable dans le GLB');
  return found;
};

// Disposition identique à L_DropSweat_Demo (PLAN §14.2.1) : rebord au centre, plante à gauche, personnage à droite
const ledgeRoot = ledgeRes.gltf.scene;
scene.add(ledgeRoot);
ledgeRoot.updateMatrixWorld(true);
const ledgeBox = new THREE.Box3().setFromObject(ledgeRoot);
const groundY = ledgeBox.min.y;
const ledgeMesh = findFirstMesh(ledgeRoot);
ledgeMesh.material = new THREE.MeshStandardMaterial({ color: 0x5c6066, roughness: 0.72, metalness: 0.0 });

const plantRoot = plantRes.gltf.scene;
plantRoot.updateMatrixWorld(true);
const plantBox0 = new THREE.Box3().setFromObject(plantRoot);
plantRoot.position.set(ledgeBox.min.x - 0.38, groundY - plantBox0.min.y, 0);
scene.add(plantRoot);
plantRoot.updateMatrixWorld(true);
const plantBox = new THREE.Box3().setFromObject(plantRoot);
const plantMesh = findFirstMesh(plantRoot);
plantMesh.material = new THREE.MeshPhysicalMaterial({ color: 0x3b6e34, roughness: 0.48, clearcoat: 0.3, clearcoatRoughness: 0.35 });

const charRoot = charRes.gltf.scene;
charRoot.position.set(ledgeBox.max.x + 0.50, groundY, 0);
scene.add(charRoot);
charRoot.updateMatrixWorld(true);
const charBox = new THREE.Box3().setFromObject(charRoot);
const charMesh = findFirstMesh(charRoot);
charMesh.material = new THREE.MeshStandardMaterial({ color: 0xc08a6c, roughness: 0.55, metalness: 0.0 });

// Sol sous les trois supports
const sceneBox = ledgeBox.clone().union(plantBox).union(charBox);
const focus = sceneBox.getCenter(new THREE.Vector3());
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(6, 6),
  new THREE.MeshStandardMaterial({ color: 0x262a30, roughness: 0.85 }),
);
floor.rotation.x = -Math.PI / 2;
floor.position.set(focus.x, groundY - 0.001, focus.z);
scene.add(floor);

// Animation du personnage
const mixer = new THREE.AnimationMixer(charRoot);
const clip = charRes.gltf.animations[0];
if (clip) {
  const act = mixer.clipAction(clip);
  act.setLoop(THREE.LoopRepeat, Infinity);
  act.play();
}

const ledgePlayer = new DropSweatPlayer(ledgeRes.asset, ledgeMesh, { renderer, quality: 'game', wetness: { porosity: 0.85 } });
const plantPlayer = new DropSweatPlayer(plantRes.asset, plantMesh, { renderer, quality: 'game', wetness: { porosity: 0.12 } });
const charPlayer = new DropSweatPlayer(charRes.asset, charMesh, { renderer, quality: 'game', wetness: { porosity: 0.35 } });

const players = [
  { name: 'plant', player: plantPlayer, box: plantBox, meta: plantRes.asset.meta as DsweatMeta },
  { name: 'ledge', player: ledgePlayer, box: ledgeBox, meta: ledgeRes.asset.meta as DsweatMeta },
  { name: 'character', player: charPlayer, box: charBox, meta: charRes.asset.meta as DsweatMeta },
];

for (const p of players) {
  p.player.setLightDirection(sun.position);
  p.player.intensity = 1;
}
let prepareFrostMs = 0;
if (!coldFrost) {
  const tp0 = performance.now();
  await Promise.all(players.map((p) => p.player.prepareFrost()));
  prepareFrostMs = +(performance.now() - tp0).toFixed(2);
}

const plantCenter = plantBox.getCenter(new THREE.Vector3());
const ledgeCenter = ledgeBox.getCenter(new THREE.Vector3());
const charCenter = charBox.getCenter(new THREE.Vector3());

const CAMERAS: Record<string, { eye: THREE.Vector3; target: THREE.Vector3 }> = {
  overview: { eye: focus.clone().add(new THREE.Vector3(-0.15, 0.38, 1.95)), target: focus.clone() },
  plant: { eye: plantCenter.clone().add(new THREE.Vector3(0.08, 0.06, 0.24)), target: plantCenter.clone().add(new THREE.Vector3(0, -0.02, 0)) },
  ledge: { eye: ledgeCenter.clone().add(new THREE.Vector3(0.12, 0.04, 0.26)), target: ledgeCenter.clone().add(new THREE.Vector3(0, 0.01, 0)) },
  character: { eye: charCenter.clone().add(new THREE.Vector3(0.28, 0.10, 0.58)), target: charCenter.clone().add(new THREE.Vector3(0, 0.04, 0)) },
  offscreen: { eye: focus.clone().add(new THREE.Vector3(-0.15, 0.38, 1.95)), target: focus.clone().add(new THREE.Vector3(-0.15, 0.38, 4.0)) },
};

function setCamera(key: string) {
  const c = CAMERAS[key] ?? CAMERAS.overview;
  camera.position.copy(c.eye);
  camera.lookAt(c.target);
  camera.updateMatrixWorld(true);
}
setCamera('overview');

let simClock = 0;
function stepWitness(dt: number, renderFrame = true) {
  simClock += dt;
  mixer.update(dt);
  charRoot.updateMatrixWorld(true);
  for (const p of players) p.player.update(dt, camera);
  if (renderFrame) {
    if ((charMesh as THREE.SkinnedMesh).isSkinnedMesh) (charMesh as THREE.SkinnedMesh).skeleton.update();
    renderer.render(scene, camera);
    hud.textContent = `${backend} · t=${simClock.toFixed(2)}s · plant=${plantPlayer.stats.instances} ledge=${ledgePlayer.stats.instances} char=${charPlayer.stats.instances} · frost=${plantPlayer.frost.toFixed(2)}`;
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function setAllIntensity(v: number) {
  for (const p of players) p.player.intensity = v;
}
function setAllFrost(v: number) {
  for (const p of players) p.player.frost = v;
}
function snapshotState(tag: string) {
  return {
    tag,
    backend,
    simClock: +simClock.toFixed(3),
    supports: Object.fromEntries(players.map((p) => [p.name, {
      tau: +p.player.time.toFixed(3),
      loopSeconds: p.player.loopSeconds,
      instances: p.player.stats.instances,
      lod: p.player.stats.lod,
      intensity: p.player.intensity,
      frost: p.player.frost,
      frozenCount: p.player.frostHold.frozenCount,
      thawingCount: p.player.frostHold.thawingCount,
      bindGapMm: +(p.player.bindGap * 1e3).toFixed(4),
      evalMs: +p.player.stats.evalMs.toFixed(3),
    }])),
  };
}

// Exposé pour le pilote Playwright des jalons 6.0 / 6.1
const w = window as unknown as Record<string, unknown>;
w.__witness = {
  backend,
  prepareFrostMs,
  meta: Object.fromEntries(players.map((p) => [p.name, {
    loopDuration: p.meta.loopDuration,
    maxConcurrent: p.meta.counts.maxConcurrent,
    bindGapMm: +(p.player.bindGap * 1e3).toFixed(4),
    hasClip: Boolean(clip),
  }])),
  setCamera,
  setAllIntensity,
  setAllFrost,
  async seekAll(t: number) {
    for (const p of players) p.player.seek(t);
    stepWitness(0, true);
    await nextFrame();
  },
  async advance(seconds: number, hz = 30) {
    const n = Math.max(1, Math.round(seconds * hz));
    const dt = seconds / n;
    for (let i = 0; i < n; i++) stepWitness(dt, i === n - 1);
    await nextFrame();
    renderer.render(scene, camera);
  },
  async rampFrost(from: number, to: number, seconds: number, hz = 30) {
    const n = Math.max(1, Math.round(seconds * hz));
    const dt = seconds / n;
    let firstFrostMs = 0;
    for (let i = 0; i < n; i++) {
      const f = from + ((to - from) * (i + 1)) / n;
      const t0 = performance.now();
      setAllFrost(f);
      stepWitness(dt, i === n - 1);
      if (i === 0 && from === 0 && to > 0) firstFrostMs = performance.now() - t0;
    }
    await nextFrame();
    renderer.render(scene, camera);
    return +firstFrostMs.toFixed(2);
  },
  snapshot: snapshotState,
};

// Initial render
setAllIntensity(0);
setAllFrost(0);
stepWitness(1 / 60, true);
stepWitness(1 / 60, true);
w.__ready = true;

if (!witnessMode) {
  setAllIntensity(1);
  const timer = new THREE.Timer();
  timer.connect(document);
  renderer.setAnimationLoop((now) => {
    timer.update(now);
    const dt = Math.min(0.05, timer.getDelta());
    stepWitness(dt, true);
  });
}
