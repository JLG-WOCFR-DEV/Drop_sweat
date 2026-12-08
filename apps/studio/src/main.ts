import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DropField, applyWetness, fakeWetTexture } from '@drop-sweat/three';
import { buildScene, supportMaterial, grainTexture } from './scenes.ts';

const Q = new URLSearchParams(location.search);
const qs = (k: string, d: string) => Q.get(k) ?? d;
const qn = (k: string, d: number) => (Q.has(k) ? Number(Q.get(k)) : d);
const shot = Q.has('shot');
if (shot) document.body.classList.add('shot');

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = document.getElementById('hud')!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL: Q.get('webgl') === '1' });
renderer.setPixelRatio(shot ? 1 : Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
await renderer.init();
const backend = (renderer.backend as any).isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(0.4, 0.8, 0.5);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.002, 20);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = !shot;

// ---- support
const ts = buildScene(qs('scene', 'sphere'), { tilt: qn('tilt', 75) });
const mat = supportMaterial(ts.material);
mat.map = grainTexture(ts.material);
const host = new THREE.Mesh(ts.geometry, mat);
host.rotation.copy(ts.rotation);
scene.add(host);
const wet = applyWetness(host, fakeWetTexture(256), { porosity: ts.material === 'metal' ? 0.05 : 0.6, dryTime: 8 });

// ---- gouttes factices (jalon 1.1)
const drops = new DropField({ variant: (qs('variant', 'transmission') as any), contactAngle: qn('angle', 70) });
host.add(drops);
let seed = qn('seed', 1) >>> 0 || 1;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
function fakeDrops(n: number) {
  const pos = ts.geometry.getAttribute('position').array as Float32Array;
  const nTri = pos.length / 9;
  const cdf = new Float64Array(nTri);
  let acc = 0;
  for (let t = 0; t < nTri; t++) {
    const o = t * 9;
    const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
    const vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
    acc += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    cdf[t] = acc;
  }
  for (let i = 0; i < n; i++) {
    const r = rnd() * acc;
    let lo = 0, hi = nTri - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cdf[m] < r) lo = m + 1; else hi = m; }
    const o = lo * 9;
    let a = rnd(), b = rnd(); if (a + b > 1) { a = 1 - a; b = 1 - b; }
    const c = 1 - a - b;
    const px = pos[o] * c + pos[o + 3] * a + pos[o + 6] * b;
    const py = pos[o + 1] * c + pos[o + 4] * a + pos[o + 7] * b;
    const pz = pos[o + 2] * c + pos[o + 5] * a + pos[o + 8] * b;
    const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
    const vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    // rayon : beaucoup de petites, quelques grosses
    const radius = 0.0003 + Math.pow(rnd(), 3) * 0.0028;
    const moving = rnd() < 0.15;
    // direction descendante projetée
    let dx = -nx * -ny, dy = -1 - ny * -ny, dz = -nz * -ny;
    const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
    const pend = ny < -0.5 && radius > 0.0015 ? Math.min(1, (-ny - 0.5) * 2) : 0;
    drops.set(i, px, py, pz, radius, nx, ny, nz, moving ? 1.6 + rnd() : 1, dx, dy, dz, pend, 1, 0, rnd(), moving ? 0.35 : 0);
  }
  drops.commit(n);
}
fakeDrops(qn('n', 1500));

// ---- caméra
function setCam(name: string) {
  const c = ts.cams[name] ?? ts.cams.front;
  camera.position.set(c[0], c[1], c[2]);
  controls.target.copy(ts.target);
  controls.update();
}
setCam(qs('cam', 'front'));
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

const clock = new THREE.Timer();
let frames = 0;
renderer.setAnimationLoop(() => {
  clock.update();
  wet.uniforms.time.value = qn('t', 0) || clock.getElapsed();
  controls.update();
  renderer.render(scene, camera);
  if (!shot) hud.textContent = `${backend}  gouttes ${drops.instanceCount}`;
  if (++frames === 3) {
    (window as any).__info = { backend, drops: drops.instanceCount };
    (window as any).__ready = true;
  }
});
