// Lot 6.3f : cycles de chargement et contrôles qui demandent un rendu (mémoire du GPU, image). Les contrôles sans rendu
// (intensité, saut, tours de boucle, caméra détournée) sont des tests unitaires : packages/three/test/cycles.test.ts.
// Piloté par tools/dist-check/run-cycles.mjs via window.__cycles.   cycles.html[?webgl=1]
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { loadDropSweat, DropSweatPlayer, DropField } from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const forceWebGL = Q.get('webgl') === '1';
const DT = 1 / 60;
const W = 1280, H = 720;

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, forceWebGL });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
renderer.info.autoReset = false;
const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
// textures vivantes du moteur (pour nommer ce qui reste après un cycle)
type Tex = { name: string; image?: { width?: number; height?: number }; width?: number; height?: number } & Partial<Record<'isFramebufferTexture' | 'isDataTexture' | 'isDepthTexture' | 'isCubeTexture' | 'isRenderTargetTexture', boolean>>;
const liveTextures = new Set<Tex>();
{
  const info = renderer.info as unknown as { createTexture(t: Tex): void; destroyTexture(t: Tex): void };
  const create = info.createTexture.bind(info), destroy = info.destroyTexture.bind(info);
  info.createTexture = (t) => { liveTextures.add(t); create(t); };
  info.destroyTexture = (t) => { liveTextures.delete(t); destroy(t); };
}
const texKind = (t: Tex) => (t.isFramebufferTexture ? 'FramebufferTexture' : t.isDepthTexture ? 'DepthTexture' : t.isCubeTexture ? 'CubeTexture'
  : t.isDataTexture ? 'DataTexture' : t.isRenderTargetTexture ? 'RenderTargetTexture' : 'Texture');
const describeTextures = () => [...liveTextures].map((t) => `${texKind(t)}${t.name ? ' « ' + t.name + ' »' : ''} ${t.image?.width ?? t.width ?? '?'}×${t.image?.height ?? t.height ?? '?'}`).sort();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;
const ROT_Y = Math.PI / 2;
const sunDir = new THREE.Vector3(0.4, 0.8, 0.5).applyAxisAngle(new THREE.Vector3(0, 1, 0), ROT_Y).normalize();
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.copy(sunDir);
scene.add(sun);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 0.8 }));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);
const camera = new THREE.PerspectiveCamera(35, W / H, 0.005, 60);
const wide = () => { camera.position.set(0, 0.45, 1.6); camera.lookAt(0, 0.3, 0); camera.updateMatrixWorld(true); };
wide();

type Kind = 'plant' | 'character' | 'ledge';
const FILES: Record<Kind, { glb: string; ds: string; porosity: number; x: number; material: () => THREE.Material }> = {
  ledge: { glb: 'ledge.glb', ds: 'ledge-storm.dsweat', porosity: 0.85, x: -0.45,
    material: () => new THREE.MeshStandardMaterial({ color: 0x5c6066, roughness: 0.72, metalness: 0 }) },
  plant: { glb: 'plant.glb', ds: 'plant-leafrain.dsweat', porosity: 0.12, x: 0,
    material: () => new THREE.MeshPhysicalMaterial({ color: 0x3b6e34, roughness: 0.48, clearcoat: 0.3, clearcoatRoughness: 0.35 }) },
  character: { glb: 'character.glb', ds: 'character-sweat.dsweat', porosity: 0.35, x: 0.55,
    material: () => new THREE.MeshStandardMaterial({ color: 0xc08a6c, roughness: 0.55, metalness: 0 }) },
};
const KINDS: Kind[] = ['ledge', 'plant', 'character'];
const loader = new GLTFLoader();
const gltfs = new Map<Kind, Awaited<ReturnType<GLTFLoader['loadAsync']>>>();
await Promise.all(KINDS.map(async (k) => gltfs.set(k, await loader.loadAsync(`./${FILES[k].glb}`))));

interface Support { kind: Kind; root: THREE.Object3D; inner: THREE.Object3D; mesh: THREE.Mesh; material: THREE.Material; mixer: THREE.AnimationMixer | null }
function firstMesh(root: THREE.Object3D): THREE.Mesh {
  let found: THREE.Mesh | undefined;
  root.traverse((o) => { if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh; });
  if (!found) throw new Error('maillage introuvable');
  return found;
}
/** Support posé au sol (clone du glTF chargé une fois : la géométrie est partagée d'un cycle à l'autre). */
function spawn(kind: Kind): Support {
  const g = gltfs.get(kind)!;
  const inner = kind === 'character' ? SkeletonUtils.clone(g.scene) : g.scene.clone(true);
  const root = new THREE.Group();
  root.rotation.y = ROT_Y;
  root.add(inner);
  scene.add(root);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  root.position.set(FILES[kind].x - c.x, -box.min.y, -c.z);
  root.updateMatrixWorld(true);
  const mesh = firstMesh(inner);
  const material = FILES[kind].material();
  mesh.material = material;
  let mixer: THREE.AnimationMixer | null = null;
  const clip = g.animations[0];
  if (kind === 'character' && clip) {
    mixer = new THREE.AnimationMixer(inner);
    mixer.clipAction(clip).play();
  }
  return { kind, root, inner, mesh, material, mixer };
}
/** Retire un support : ce que l'application a créé (matériau, mélangeur) est libéré par elle. */
function despawn(s: Support) {
  scene.remove(s.root);
  s.material.dispose();
  if (s.mixer) { s.mixer.stopAllAction(); s.mixer.uncacheRoot(s.inner); }
}
function newPlayer(s: Support, asset: Awaited<ReturnType<typeof loadDropSweat>>) {
  const p = new DropSweatPlayer(asset, s.mesh, { renderer, quality: 'game', wetness: { porosity: FILES[s.kind].porosity }, onWarning: () => {} });
  p.setLightDirection(sunDir);
  return p;
}

const channel = new MessageChannel();
const yieldTask = () => new Promise<void>((r) => { channel.port1.onmessage = () => r(); channel.port2.postMessage(0); });
async function frames(n: number, players: DropSweatPlayer[], supports: Support[]) {
  for (let i = 0; i < n; i++) {
    for (const s of supports) if (s.mixer) { s.mixer.update(DT); s.root.updateMatrixWorld(true); }
    for (const p of players) p.update(DT, camera);
    renderer.info.reset();
    renderer.render(scene, camera);
    await yieldTask();
  }
}
const gc = (globalThis as { gc?: () => void }).gc;
const heap = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? NaN;
/** Mémoire au repos : quelques images de la scène vide, ramasse-miettes, compteurs du moteur et tas JS. */
async function snapshot() {
  await frames(3, [], []);
  await new Promise((r) => setTimeout(r, 50));
  gc?.(); await yieldTask(); gc?.();
  const m = renderer.info.memory as unknown as Record<string, number>;
  return { heapMb: heap() / (1024 * 1024), memory: { ...m }, children: scene.children.length, textures: describeTextures() };
}
const dropFields = () => { let n = 0; scene.traverse((o) => { if (o instanceof DropField) n++; }); return n; };

/** Un chargement : fichiers relus, supports et lecteurs créés, givre préparé, `play` images, tout libéré. */
async function oneCycle(play: number) {
  const supports = KINDS.map(spawn);
  const assets = await Promise.all(supports.map((s) => loadDropSweat(`./${FILES[s.kind].ds}`)));
  const players = supports.map((s, i) => newPlayer(s, assets[i]));
  await Promise.all(players.map((p) => p.prepareFrost()));
  await frames(play, players, supports);
  const drops = players.reduce((a, p) => a + p.stats.instances, 0);
  for (const p of players) p.dispose();
  for (const s of supports) despawn(s);
  return drops;
}
/**
 * Deux états de départ : « à froid » (scène vide, rien encore dessiné) et « après les supports seuls »
 * (supports dessinés une fois sans lecteur : leurs géométries, gardées par l'application avec le glTF, sont alors
 * comptées). Ce qui reste au-delà du second après un cycle appartient au lecteur ou au moteur.
 */
async function baseline() {
  const cold = await snapshot();
  const bare = KINDS.map(spawn);
  await frames(3, [], bare);
  for (const s of bare) despawn(s);
  return { cold, start: await snapshot() };
}
/** Un cycle suivi de l'état au repos. */
async function cycle(play = 60) {
  const drops = await oneCycle(play);
  return { ...(await snapshot()), drops, fieldsAfter: dropFields() };
}

/** Libération pendant prepareFrost, puis juste après la soumission d'un rendu qui dessine les gouttes. */
async function disposeDuringPrepare() {
  const s = spawn('ledge');
  const p = newPlayer(s, await loadDropSweat(`./${FILES.ledge.ds}`));
  await frames(10, [p], [s]);
  const geometry = s.mesh.geometry;
  const pending = p.prepareFrost();
  p.dispose();
  await pending;
  const prepared = p.isFrostPrepared;
  const q = newPlayer(s, await loadDropSweat(`./${FILES.ledge.ds}`));
  q.update(DT, camera);
  renderer.render(scene, camera);
  q.dispose(); // rendu soumis, pas encore achevé
  await frames(5, [], [s]);
  const ok = { prepared, geometryKept: s.mesh.geometry === geometry, materialKept: s.mesh.material === s.material, fields: dropFields() };
  despawn(s);
  return ok;
}

/** Nouveau lecteur sur le même personnage (sueur, puis sueur masquée) : rien de l'ancien dans la scène ni le matériau. */
async function swapAsset() {
  const s = spawn('character');
  const a = newPlayer(s, await loadDropSweat('./character-sweat.dsweat'));
  await frames(30, [a], [s]);
  const aMat = s.mesh.material, aField = a.field, aDrops = a.stats.instances;
  a.dispose();
  const b = newPlayer(s, await loadDropSweat('./character-sweat-mask.dsweat'));
  await frames(30, [b], [s]);
  let oldField = false;
  scene.traverse((o) => { if (o === aField) oldField = true; });
  const drawWith = renderer.info.render.drawCalls;
  const res = {
    aDrops, bDrops: b.stats.instances, fields: dropFields(), oldField,
    sameMaterialAsOld: s.mesh.material === aMat, materialIsNew: s.mesh.material === b.wet?.material,
    // appels de dessin avec le nouveau lecteur, moins ceux de la même scène sans lui : son seul champ
    fieldDraws: 0,
  };
  b.dispose();
  renderer.info.reset();
  renderer.render(scene, camera);
  res.fieldDraws = drawWith - renderer.info.render.drawCalls;
  despawn(s);
  return res;
}

/** Image du support : séchage 1 contre matériau d'origine (lecteur libéré) et contre la copie sèche du banc. */
async function dryness() {
  const s = spawn('ledge');
  const p = newPlayer(s, await loadDropSweat(`./${FILES.ledge.ds}`));
  camera.position.set(FILES.ledge.x, 0.25, 0.45);
  camera.lookAt(FILES.ledge.x, 0.12, 0);
  camera.updateMatrixWorld(true);
  // demi-flottants : même format que l'image que copient les gouttes pour la réfraction (sinon la copie échoue)
  const rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: true });
  const grab = async () => {
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    const half = (await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H)) as Uint16Array;
    const out = new Float32Array(half.length);
    for (let i = 0; i < half.length; i++) out[i] = THREE.DataUtils.fromHalfFloat(half[i]) * 255;
    return out;
  };
  p.seek(2.5); p.update(DT, camera);
  const wet = await grab();
  p.dryness = 1; p.update(DT, camera);
  const dry1 = await grab();
  const dropsAtDry1 = p.stats.instances;
  p.dispose();
  const original = await grab();
  // copie sèche (celle de l'état bare du banc de charge) : MeshPhysicalNodeMaterial sans la fonction d'humidité
  const copy = new THREE.MeshPhysicalNodeMaterial();
  copy.color.copy((s.material as THREE.MeshStandardMaterial).color);
  copy.roughness = (s.material as THREE.MeshStandardMaterial).roughness;
  copy.metalness = 0;
  s.mesh.material = copy;
  const physical = await grab();
  s.mesh.material = s.material;
  copy.dispose();
  rt.dispose();
  despawn(s);
  wide();
  // écarts en niveaux de 1/255 de la valeur linéaire (avant tonalité)
  const diff = (a: Float32Array, b: Float32Array) => {
    let max = 0, sum = 0, over1 = 0;
    for (let i = 0; i < a.length; i++) {
      if ((i & 3) === 3) continue;
      const d = Math.abs(a[i] - b[i]);
      if (d > max) max = d;
      sum += d;
      if (d > 1) over1++;
    }
    return { max, mean: sum / (a.length * 0.75), over1 };
  };
  return { dropsAtDry1, dry1VsOriginal: diff(dry1, original), dry1VsPhysicalCopy: diff(dry1, physical), wetVsOriginal: diff(wet, original), pixels: W * H };
}

(window as unknown as Record<string, unknown>).__cycles = { backend, gcAvailable: !!gc, baseline, cycle, oneCycle, snapshot, disposeDuringPrepare, swapAsset, dryness };
(window as unknown as Record<string, unknown>).__ready = true;
