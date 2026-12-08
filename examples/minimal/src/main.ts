// Exemple minimal (jalon 2.6) : une page, un GLB, un .dsweat.
// ?webgl=1 force le moteur WebGL 2 de WebGPURenderer ; ?shot=1&t=… fige la lecture pour les captures.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadDropSweat, DropSweatPlayer } from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const shot = Q.get('shot') === '1';
const forceWebGL = Q.get('webgl') === '1';

// ------------------------------------------------------------------------------------------------- rendu
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL });
renderer.setPixelRatio(shot ? 1 : Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL 2';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(0.4, 0.8, 0.5);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.002, 20);
camera.position.set(0.12, 0.04, 0.25);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0.02);
controls.enableDamping = !shot;
controls.update();
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------------------------------- support et boucle
// Le bake a été fait dans le repère du maillage, gravité vers −Y : garder le rebord debout.
const [gltf, asset] = await Promise.all([new GLTFLoader().loadAsync('ledge.glb'), loadDropSweat('ledge-storm.dsweat')]);
scene.add(gltf.scene);
let host: THREE.Mesh | undefined;
gltf.scene.traverse((o) => { if (!host && (o as THREE.Mesh).isMesh) host = o as THREE.Mesh; });
if (!host) throw new Error('ledge.glb : aucun maillage');

const player = new DropSweatPlayer(asset, host, { renderer, quality: 'studio' });
player.setLightDirection(sun.position);
if (shot) player.seek(Number(Q.get('t') ?? 7.3));

// -------------------------------------------------------------------------------------------- interface
const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
$('intensity').addEventListener('input', (e) => { player.intensity = +(e.target as HTMLInputElement).value; });
$('dryness').addEventListener('input', (e) => { player.dryness = +(e.target as HTMLInputElement).value; });
const swap = document.getElementById('swap') as HTMLAnchorElement;
swap.href = forceWebGL ? '?' : '?webgl=1';
swap.textContent = forceWebGL ? 'passer en WebGPU' : 'passer en WebGL 2';
const info = document.getElementById('info')!;

// ------------------------------------------------------------------------------------------------ boucle
const timer = new THREE.Timer();
timer.connect(document);
let frames = 0;
renderer.setAnimationLoop((now) => {
  timer.update(now);
  controls.update();
  player.update(shot ? 0 : timer.getDelta(), camera);
  renderer.render(scene, camera);
  const s = player.stats;
  info.textContent = `${backend} · τ ${player.time.toFixed(2)} / ${player.loopSeconds.toFixed(0)} s · ${s.instances} gouttes · niveau ${s.lod} · éval ${s.evalMs.toFixed(2)} ms`;
  if (++frames === 3) {
    const w = window as unknown as Record<string, unknown>;
    w.__info = { backend, instances: s.instances, lod: s.lod, tau: +player.time.toFixed(3), bindGapMm: +(player.bindGap * 1e3).toFixed(4) };
    w.__ready = true;
  }
});
