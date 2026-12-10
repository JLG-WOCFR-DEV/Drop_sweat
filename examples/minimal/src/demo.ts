// Banc d'essai du mode live : trois objets, les cinq presets, inclinaison, inertie et secousse.
// #webgl force le moteur WebGL 2 (un fragment plutôt qu'un paramètre : la page peut être servie dans un cadre).
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DropSweatLive, type DropSweatLiveOptions } from '@drop-sweat/three';

const forceWebGL = location.hash === '#webgl' || new URLSearchParams(location.search).get('webgl') === '1';
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const info = $<HTMLOutputElement>('info');

// ------------------------------------------------------------------------------------------------- rendu
const canvas = $<HTMLCanvasElement>('c');
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL 2';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14171b);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.set(0.5, 0.9, 0.6);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.005, 20);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
function resize(): void {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', resize);

const floor = new THREE.Mesh(new THREE.CircleGeometry(0.3, 48), new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.9 }));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);
const rig = new THREE.Group(); // pivot au centre de l'objet
scene.add(rig);

// ------------------------------------------------------------------------------------------------ objets
interface Shape { geometry: () => THREE.BufferGeometry; color: number; metalness: number; roughness: number; radius: number; preset: string }
const SHAPES: Record<string, Shape> = {
  // 66 × 122 mm, épaulements arrondis
  can: {
    geometry: () => new THREE.LatheGeometry([
      [0, 0], [0.024, 0], [0.029, 0.002], [0.0325, 0.008], [0.033, 0.014], [0.033, 0.104],
      [0.031, 0.112], [0.028, 0.118], [0.027, 0.122], [0, 0.122],
    ].map(([r, y]) => new THREE.Vector2(r, y - 0.061)), 64),
    color: 0xb3262e, metalness: 0.85, roughness: 0.3, radius: 0.07, preset: 'condensation',
  },
  sphere: { geometry: () => new THREE.SphereGeometry(0.06, 96, 64), color: 0xc8a27e, metalness: 0, roughness: 0.55, radius: 0.06, preset: 'sweat' },
  knot: { geometry: () => new THREE.TorusKnotGeometry(0.045, 0.016, 220, 32), color: 0x3d5a73, metalness: 0.2, roughness: 0.35, radius: 0.09, preset: 'lightRain' },
};
// croissance un peu accélérée pour la démonstration (environ deux fois les presets) : premières coulées en une
// quinzaine de secondes, sans que les fusions s'enchaînent trop vite
const DEMO: Record<string, DropSweatLiveOptions['params']> = {
  sweat: { growthRate: 7e-10, siteDelayMin: 0, siteDelayMax: 2 },
  condensation: { growthRate: 6e-10, siteDelayMin: 0, siteDelayMax: 3 },
  viscous: { growthRate: 1e-9, siteDelayMin: 0, siteDelayMax: 2 },
  lightRain: {},
  storm: {},
};

let mesh: THREE.Mesh | null = null;
let live: DropSweatLive | null = null;
function build(): void {
  const shape = SHAPES[$<HTMLSelectElement>('object').value];
  const preset = $<HTMLSelectElement>('preset').value;
  if (live) live.dispose();
  if (mesh) { rig.remove(mesh); mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }
  mesh = new THREE.Mesh(shape.geometry(), new THREE.MeshStandardMaterial({ color: shape.color, metalness: shape.metalness, roughness: shape.roughness }));
  rig.add(mesh);
  rig.updateMatrixWorld(true);
  live = new DropSweatLive(mesh, {
    preset,
    params: { ...DEMO[preset], seed: 3 },
    renderer,
    quality: 'studio',
    inertia: +$('inertia').value,
    onWarning: (m) => console.warn(m),
  });
  live.setLightDirection(sun.position);
  live.intensity = +$('intensity').value;
  live.timeScale = +$('speed').value;
  floor.position.y = -shape.radius * 1.35;
}
function frame(): void {
  const r = SHAPES[$<HTMLSelectElement>('object').value].radius;
  camera.position.set(1.3 * r, 0.9 * r, 4.2 * r);
  controls.target.set(0, 0, 0);
  controls.update();
}
$<HTMLSelectElement>('object').addEventListener('change', (e) => {
  $<HTMLSelectElement>('preset').value = SHAPES[(e.target as HTMLSelectElement).value].preset;
  build(); frame();
});
$<HTMLSelectElement>('preset').addEventListener('change', build);

// ---------------------------------------------------------------------------------------------- mouvement
let auto = true;
let tilt = 0; // degrés, mode manuel
let sx = 0, svx = 0; // ressort de la secousse (m, m/s)
let clock = 0;
function pose(dt: number): void {
  clock += dt;
  const z = auto ? 0.85 * Math.sin(0.5 * clock) : (tilt * Math.PI) / 180;
  const x = auto ? 0.25 * Math.sin(0.31 * clock + 1) : 0;
  rig.rotation.set(x, 0, z);
  // ressort amorti (≈ 2,5 Hz) : l'inertie des gouttes voit l'accélération
  const k = 250, c = 6;
  for (let s = 0; s < 4; s++) { const h = dt / 4; svx += (-k * sx - c * svx) * h; sx += svx * h; }
  rig.position.x = sx;
}
$('auto').addEventListener('change', (e) => { auto = (e.target as HTMLInputElement).checked; });
$('tilt').addEventListener('input', (e) => { tilt = +(e.target as HTMLInputElement).value; auto = false; $('auto').checked = false; });
$('inertia').addEventListener('input', (e) => { if (live) live.inertia = +(e.target as HTMLInputElement).value; });
$('speed').addEventListener('input', (e) => { if (live) live.timeScale = +(e.target as HTMLInputElement).value; });
$('intensity').addEventListener('input', (e) => { if (live) live.intensity = +(e.target as HTMLInputElement).value; });
$('shake').addEventListener('click', () => { svx += 0.9; });
$('reset').addEventListener('click', () => live?.reset());
canvas.addEventListener('pointerdown', (e) => {
  if (!e.shiftKey) return;
  controls.enabled = false;
  auto = false; $('auto').checked = false;
  const x0 = e.clientX, t0 = tilt;
  const move = (m: PointerEvent) => { tilt = Math.max(-90, Math.min(90, t0 - (m.clientX - x0) * 0.4)); $('tilt').value = String(tilt); };
  const up = () => { controls.enabled = true; removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});
const swap = $<HTMLAnchorElement>('swap');
swap.textContent = forceWebGL ? 'passer en WebGPU' : 'passer en WebGL 2';
swap.addEventListener('click', (e) => {
  e.preventDefault();
  location.hash = forceWebGL ? '' : 'webgl';
  location.reload();
});

build();
frame();

// ------------------------------------------------------------------------------------------------ boucle
const timer = new THREE.Timer();
timer.connect(document);
let cpu = 0, shown = 0;
renderer.setAnimationLoop((now) => {
  timer.update(now);
  const dt = Math.min(timer.getDelta(), 0.1);
  controls.update();
  pose(dt);
  rig.updateMatrixWorld();
  if (!live) return;
  live.update(dt, camera);
  renderer.render(scene, camera);
  const s = live.stats;
  cpu += (s.stepMs + s.poseMs + s.rainMs + s.fillMs - cpu) * 0.05;
  if (now - shown > 250) {
    shown = now;
    info.textContent = `${backend} · ${live.time.toFixed(1)} s simulées · ${s.alive} gouttes, ${s.arcs} en vol · solveur ${cpu.toFixed(2)} ms/image`;
  }
});
