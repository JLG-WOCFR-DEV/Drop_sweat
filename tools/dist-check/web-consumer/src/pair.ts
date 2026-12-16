// Relecture d'un couple GLB + .dsweat quelconque par le paquet @drop-sweat/three (lot 6.3b) : support seul, cadré sur
// sa sphère englobante, clip du glb joué s'il existe (boucle bakée sur le clip : le lecteur suit l'action).
// ?pair=<glb>,<dsweat> (relatifs à la page) ; ?webgl=1 force WebGL2. Pilote : window.__pair.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadDropSweat, DropSweatPlayer, type DsweatMeta } from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const [glbUrl, dsUrl] = (Q.get('pair') ?? '').split(',');
const hud = document.getElementById('hud')!;
const canvas = document.getElementById('c') as HTMLCanvasElement;

const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL: Q.get('webgl') === '1' });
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

const warnings: string[] = [];
const [gltf, asset] = await Promise.all([new GLTFLoader().loadAsync(`./${glbUrl}`), loadDropSweat(`./${dsUrl}`)]);
const root = gltf.scene;
scene.add(root);
root.updateMatrixWorld(true);
// support : maillage skinné d'abord (comme le Studio et le bake en ligne de commande), sinon le premier maillage
let host: THREE.Mesh | undefined;
root.traverse((o) => { if (!host && (o as THREE.SkinnedMesh).isSkinnedMesh) host = o as THREE.Mesh; });
root.traverse((o) => { if (!host && (o as THREE.Mesh).isMesh) host = o as THREE.Mesh; });
if (!host) throw new Error(`${glbUrl} : aucun maillage`);
host.material = new THREE.MeshStandardMaterial({ color: 0x8a7a6c, roughness: 0.6, metalness: 0 });

const mixer = new THREE.AnimationMixer(root);
const clip = gltf.animations[0] ?? null;
const action = clip ? mixer.clipAction(clip) : null;
action?.setLoop(THREE.LoopRepeat, Infinity).play();

// cadrage avant la création du champ de gouttes (enfant de l'hôte, il fausserait la boîte englobante)
const box = new THREE.Box3().setFromObject(root);
const sphere = box.getBoundingSphere(new THREE.Sphere());
const player = new DropSweatPlayer(asset, host, { renderer, quality: 'game', onWarning: (m) => warnings.push(m) });
player.setLightDirection(sun.position);
player.intensity = 1;
const meta = asset.meta as DsweatMeta;
// boucle bakée sur le clip : le lecteur suit l'instant de l'action
if (action && player.clipTime !== null) player.followClip = () => action.time;

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, sphere.radius * 0.01, sphere.radius * 20);
camera.position.copy(sphere.center).add(new THREE.Vector3(0.45, 0.35, 1).normalize().multiplyScalar((sphere.radius * 1.1) / Math.tan((17.5 * Math.PI) / 180)));
camera.lookAt(sphere.center);

let clock = 0;
function step(dt: number, render: boolean) {
  clock += dt;
  mixer.update(dt);
  root.updateMatrixWorld(true);
  player.update(dt, camera);
  if (render) {
    renderer.render(scene, camera);
    hud.textContent = `${backend} · ${glbUrl} + ${dsUrl} · t=${clock.toFixed(2)} s · τ=${player.time.toFixed(2)} s · ${player.stats.instances} gouttes`;
  }
}
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

(window as unknown as Record<string, unknown>).__pair = {
  backend,
  warnings,
  meta: {
    loopDuration: meta.loopDuration,
    tracks: asset.file.tracks.count,
    uvChannel: meta.uvChannel ?? 0,
    pose: Boolean(player.clipTime !== null),
    clip: clip?.name ?? null,
    bindGapMm: +(player.bindGap * 1e3).toFixed(4),
  },
  async seek(t: number) {
    if (action && player.clipTime !== null) { player.seek(t); action.time = player.clipTime!; mixer.update(0); }
    else player.seek(t);
    step(0, true);
    await nextFrame();
  },
  async advance(seconds: number, hz = 30) {
    const n = Math.max(1, Math.round(seconds * hz));
    for (let i = 0; i < n; i++) step(seconds / n, i === n - 1);
    await nextFrame();
    renderer.render(scene, camera);
  },
  snapshot: () => ({ clock: +clock.toFixed(3), tau: +player.time.toFixed(3), instances: player.stats.instances, lod: player.stats.lod, clipTime: player.clipTime }),
};
step(1 / 60, true);
(window as unknown as Record<string, unknown>).__ready = true;
