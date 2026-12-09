// Mode live (étape 4.5) : le solveur DropSim tourne dans la page et remplit le champ de gouttes, sur une canette
// qu'on incline et qu'on secoue (gravité relative variable, que ne suit pas un fichier rejoué).
// ?webgl=1 force le moteur WebGL 2 ; ?shot=1&t=… simule t secondes à 60 images/s (mouvement scripté) puis fige.
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DropSweatLive } from '@drop-sweat/three';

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
scene.environmentIntensity = 1.0;
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.set(0.5, 0.9, 0.6);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.005, 20);
camera.position.set(0.1, 0.07, 0.3);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0.0, 0);
controls.enableDamping = !shot;
controls.update();
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ----------------------------------------------------------------------------------------------- canette
// Profil de révolution (mètres) : 66 mm de diamètre, 122 mm de haut, épaulements arrondis.
const profile = [
  [0, 0], [0.024, 0], [0.029, 0.002], [0.0325, 0.008], [0.033, 0.014], [0.033, 0.104],
  [0.031, 0.112], [0.028, 0.118], [0.027, 0.122], [0, 0.122],
].map(([r, y]) => new THREE.Vector2(r, y - 0.061));
const can = new THREE.Mesh(
  new THREE.LatheGeometry(profile, 64),
  new THREE.MeshStandardMaterial({ color: 0xb3262e, metalness: 0.85, roughness: 0.3 }),
);
const rig = new THREE.Group(); // pivot au centre de la canette
rig.add(can);
scene.add(rig);
const floor = new THREE.Mesh(new THREE.CircleGeometry(0.25, 48), new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.9 }));
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.09;
scene.add(floor);

const live = new DropSweatLive(can, {
  preset: 'condensation',
  // condensation accélérée pour la démonstration : les premières gouttes coulent après quelques secondes
  params: { growthRate: 2.5e-9, siteDelayMin: 0, siteDelayMax: 3, seed: 3 },
  renderer,
  quality: 'studio',
  inertia: 0.6,
  // capture : toujours le même nombre de ticks, quelle que soit la machine
  maxStepMs: shot ? 1e9 : 4,
});
live.setLightDirection(sun.position);

// ---------------------------------------------------------------------------------------------- mouvement
const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
let auto = !shot || Q.get('auto') !== '0';
let tilt = 0; // degrés, mode manuel
let sx = 0, svx = 0; // ressort de la secousse (m, m/s)
let clock = 0;
/** pose de la canette à l'instant t (balancement scripté ou inclinaison manuelle, plus secousse) */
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

$('auto').checked = auto;
$('auto').addEventListener('change', (e) => { auto = (e.target as HTMLInputElement).checked; });
$('tilt').addEventListener('input', (e) => { tilt = +(e.target as HTMLInputElement).value; auto = false; $('auto').checked = false; });
$('inertia').addEventListener('input', (e) => { live.inertia = +(e.target as HTMLInputElement).value; });
$('intensity').addEventListener('input', (e) => { live.intensity = +(e.target as HTMLInputElement).value; });
document.getElementById('shake')!.addEventListener('click', () => { svx += 0.9; });
document.getElementById('reset')!.addEventListener('click', () => live.reset());
// Maj + glisser : incline la canette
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
const swap = document.getElementById('swap') as HTMLAnchorElement;
swap.href = forceWebGL ? '?' : '?webgl=1';
swap.textContent = forceWebGL ? 'passer en WebGPU' : 'passer en WebGL 2';
const info = document.getElementById('info')!;

// capture : simulation scriptée jusqu'à t, à 60 images/s
if (shot) {
  const T = Number(Q.get('t') ?? 8);
  for (let f = 0, n = Math.round(T * 60); f < n; f++) { pose(1 / 60); rig.updateMatrixWorld(); live.update(1 / 60, camera); }
}

// ------------------------------------------------------------------------------------------------ boucle
const timer = new THREE.Timer();
timer.connect(document);
let frames = 0, stepAvg = 0;
renderer.setAnimationLoop((now) => {
  timer.update(now);
  const dt = shot ? 0 : Math.min(timer.getDelta(), 0.1);
  controls.update();
  if (!shot) { pose(dt); rig.updateMatrixWorld(); }
  live.update(dt, camera);
  renderer.render(scene, camera);
  const s = live.stats;
  stepAvg += (s.stepMs + s.poseMs + s.fillMs - stepAvg) * 0.05;
  info.textContent = `${backend} · ${live.time.toFixed(1)} s simulées · ${s.alive} gouttes, ${s.arcs} en vol · ${s.instances} instances · niveau ${s.lod} · CPU ${stepAvg.toFixed(2)} ms/image (${s.ticks} ticks)`;
  if (++frames === 3) {
    const w = window as unknown as Record<string, unknown>;
    w.__info = { backend, instances: s.instances, alive: s.alive, arcs: s.arcs, lod: s.lod, simTime: +live.time.toFixed(3), tick: live.sim.tick };
    w.__live = live; // mesures (tools/shots/live-perf.mjs)
    w.__ready = true;
  }
});
