// Échelle des tailles (jalon 5.1, PLAN §13.1) : gouttes factices de 0,2 à 6 mm sur un sol, une pente de 30°, une
// paroi et un plafond, angles de contact 60° et 120°, plus une rangée de gouttes en glisse. Sert aux captures
// (tools/shots/size-ladder.mjs). ?board=floor|slope|wall|ceiling ; ?view=0|1 (aval / amont) ; ?flat=1 : ancienne
// forme (calotte seule, sans aplatissement ni affaissement) ; ?webgl=1.
import * as THREE from 'three/webgpu';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { positionLocal, mx_noise_float, float, vec3, mix, step, fract } from 'three/tsl';
import { DropField } from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const board = Q.get('board') ?? 'floor';
const view = Number(Q.get('view') ?? 0);
const flat = Q.get('flat') === '1';
/** profil : gouttes rangées le long de la pente, vues de côté au téléobjectif ; ?row=0|1|2 */
const profile = Q.get('profile') === '1';
const onlyRow = Number(Q.get('row') ?? -1);
const renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('c') as HTMLCanvasElement, antialias: true, forceWebGL: Q.get('webgl') === '1' });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(0.4, 0.9, 0.5);
scene.add(sun);

// planche : face utile = +Y local ; rayures pour voir la réfraction
const mat = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.45, clearcoat: 0.4, clearcoatRoughness: 0.2 });
const p = positionLocal;
const stripes = step(0.5, fract(p.x.mul(250)));
mat.colorNode = mix(vec3(0.55, 0.12, 0.1), vec3(0.75, 0.62, 0.5), stripes.mul(0.35)).mul(float(1).add(mx_noise_float(p.mul(900)).mul(0.15)));
const ROT: Record<string, THREE.Euler> = {
  floor: new THREE.Euler(0, 0, 0),
  slope: new THREE.Euler(Math.PI / 6, 0, 0), // +Y local penché de 30° : aval vers −Z… voir DOWN
  wall: new THREE.Euler(Math.PI / 2, 0, 0),
  ceiling: new THREE.Euler(Math.PI, 0, 0),
};
const host = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.004, profile ? 0.1 : 0.06), mat);
host.position.y = 0.002;
const grp = new THREE.Group();
grp.rotation.copy(ROT[board]);
grp.add(host);
scene.add(grp);
grp.updateMatrixWorld(true);

// aval dans le repère de la planche (pour orienter les gouttes en glisse)
const gLocal = new THREE.Vector3(0, -1, 0).applyQuaternion(host.getWorldQuaternion(new THREE.Quaternion()).invert());
const down = gLocal.clone().setY(0);
if (down.lengthSq() < 1e-9) down.set(0, 0, 1); else down.normalize();

const R = [0.2, 0.5, 1, 1.6, 2.5, 4, 6].map((r) => r * 1e-3);
const X = [-0.066, -0.054, -0.04, -0.022, 0.0, 0.026, 0.06];
const rows: { theta: number; z: number; run: boolean }[] = [
  { theta: 60, z: -0.018, run: false },
  { theta: 120, z: 0.0, run: false },
  { theta: 60, z: 0.018, run: true },
];
const ZP = [-0.042, -0.038, -0.032, -0.024, -0.012, 0.006, 0.034];
const fields: DropField[] = [];
rows.forEach((row, ri) => {
  if (profile && onlyRow >= 0 && ri !== onlyRow) return;
  const f = new DropField({ quality: 'studio', contactAngle: row.theta, maxInstances: 16 });
  if (flat) { f.material.dropUniforms.capillaryLength.value = 1e3; f.material.dropUniforms.sag.value = 0; }
  let n = 0;
  R.forEach((a, i) => {
    // facteur pendant du solveur : cosβ × min(1, a² cosβ / hangRadius²), hangRadius = 2,8 mm
    const cosB = Math.max(0, gLocal.y);
    const pend = cosB * Math.min(1, (a * a * cosB) / (2.8e-3) ** 2);
    const run = row.run && board !== 'floor';
    const str = run ? 1 + Math.min(2.2, 0.5 / 0.08 * 0.3) : 1;
    f.set(n++, profile ? 0 : X[i], 0.004, profile ? ZP[i] * Math.sign(down.z || 1) : row.z, a, 0, 1, 0, run ? str : 1, down.x, 0, down.z, pend, 1, 0, 0.5, run ? Math.min(0.45, 0.24 * (str - 1)) : 0);
  });
  f.commit(n);
  host.add(f);
  fields[ri] = f;
  f.position.y = -0.002;
});

const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.002, 5);
// caméra dans le repère de la planche : en biais, du côté aval (view 0) ou amont (view 1)
const side = view === 0 ? 1 : -1;
const local = new THREE.Vector3(0, 0.05, 0.13 * side);
if (board === 'floor' && view === 0) local.set(0, 0.014, 0.16); // presque rasant : hauteur des gouttes
const target = new THREE.Vector3(0, 0.003, 0);
camera.position.copy(host.localToWorld(local.clone()));
camera.up.copy(board === 'ceiling' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 1, 0));
camera.lookAt(host.localToWorld(target.clone()));
if (profile) {
  camera.fov = 9; camera.updateProjectionMatrix();
  const c = host.localToWorld(new THREE.Vector3(0, 0.004, 0));
  camera.up.set(0, 1, 0);
  camera.position.set(0.62, c.y, c.z);
  camera.lookAt(0, c.y, c.z);
}
renderer.setAnimationLoop(() => renderer.render(scene, camera));
/** cadre la goutte i de la rangée (profil, vue de côté) ; flat : ancienne forme */
(window as any).__frame = (i: number, flatShape: boolean) => {
  for (const f of fields) if (f) { f.material.dropUniforms.capillaryLength.value = flatShape ? 1e3 : 2.7e-3; f.material.dropUniforms.sag.value = flatShape ? 0 : 1; }
  const c = host.localToWorld(new THREE.Vector3(0, 0.002 + R[i] * (fields[1] ? 0.9 : 0.5), ZP[i] * Math.sign(down.z || 1)));
  const span = Math.max(R[i] * 4.2, 1.6e-3);
  camera.fov = 6; camera.aspect = 1; camera.updateProjectionMatrix();
  const d = span / 2 / Math.tan((3 * Math.PI) / 180);
  camera.up.set(0, 1, 0);
  camera.position.set(c.x + d, c.y, c.z);
  camera.lookAt(c.x, c.y, c.z);
};
(window as unknown as { __ready: boolean }).__ready = true;
