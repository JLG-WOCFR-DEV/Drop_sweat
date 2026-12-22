// Invariant : à humidité nulle, `applyWetness` ne change pas l'image de l'hôte. Une sphère par propriété de matériau,
// rendue avec son matériau d'origine puis avec l'humidité à 0, et comparée pixel par pixel.
// Piloté par tools/dist-check/run-material.mjs via window.__material.   material.html[?webgl=1]
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { applyWetness, fakeWetTexture } from '@drop-sweat/three';

const forceWebGL = new URLSearchParams(location.search).get('webgl') === '1';
const W = 256, H = 256;
const renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('c') as HTMLCanvasElement, antialias: false, forceWebGL });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
await renderer.init();
const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2244aa);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.position.set(0.4, 0.8, 0.5);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 10);
camera.position.set(0, 0, 0.35);

/** texture 64 × 64 calculée par texel, valeurs 0..1 */
function tex(fn: (x: number, y: number) => [number, number, number, number], srgb = false): THREE.DataTexture {
  const n = 64, d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) fn(x, y).forEach((v, c) => { d[(y * n + x) * 4 + c] = Math.round(255 * Math.min(1, Math.max(0, v))); });
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
const checker = (x: number, y: number) => ((x >> 3) + (y >> 3)) & 1;
const bumps = tex((x, y) => { const nx = 0.45 * Math.sin(x * 0.8), ny = 0.45 * Math.cos(y * 0.8); return [nx * 0.5 + 0.5, ny * 0.5 + 0.5, Math.sqrt(1 - nx * nx - ny * ny) * 0.5 + 0.5, 1]; });
const height = tex((x, y) => { const h = 0.5 + 0.5 * Math.sin(x * 0.8) * Math.cos(y * 0.8); return [h, h, h, 1]; });
const cut = tex((x, y) => [0.2, 0.7, 0.2, checker(x, y)], true);
const mask = tex((x, y) => { const c = checker(x, y); return [c, c, c, 1]; });

const CASES: Record<string, () => THREE.Material> = {
  uni: () => new THREE.MeshStandardMaterial({ color: 0x8a6040, roughness: 0.5 }),
  'carte de normales': () => new THREE.MeshStandardMaterial({ color: 0x8a6040, roughness: 0.4, normalMap: bumps }),
  'carte de relief': () => new THREE.MeshStandardMaterial({ color: 0x8a6040, roughness: 0.4, bumpMap: height, bumpScale: 4 }),
  'émissif et sa carte': () => new THREE.MeshStandardMaterial({ color: 0x202020, emissive: 0xff8020, emissiveIntensity: 0.6, emissiveMap: mask }),
  'découpe par alpha de couleur': () => new THREE.MeshStandardMaterial({ map: cut, alphaTest: 0.5, side: THREE.DoubleSide }),
  'transparence': () => new THREE.MeshStandardMaterial({ color: 0xc02020, transparent: true, opacity: 0.4 }),
  'carte alpha': () => new THREE.MeshStandardMaterial({ color: 0xc02020, alphaMap: mask, transparent: true }),
  'vernis mat': () => new THREE.MeshPhysicalMaterial({ color: 0x203040, roughness: 0.8, clearcoat: 1, clearcoatRoughness: 0.5 }),
  'facettes': () => new THREE.MeshStandardMaterial({ color: 0x8a6040, flatShading: true }),
  'nœud de couleur': () => { const m = new THREE.MeshStandardNodeMaterial(); m.colorNode = TSL.vec3(TSL.uv().x, 0.2, TSL.uv().y); return m; },
};

const rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: true });
async function grab(): Promise<Float32Array> {
  renderer.setRenderTarget(rt);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const half = (await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H)) as Uint16Array;
  return Float32Array.from(half, (h) => THREE.DataUtils.fromHalfFloat(h) * 255);
}

async function run() {
  const out: Record<string, { max: number; over2: number; wetMax: number; restored: number }> = {};
  const geometry = new THREE.SphereGeometry(0.08, 48, 32);
  const diff = (a: Float32Array, b: Float32Array) => {
    let max = 0, over2 = 0;
    for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; const d = Math.abs(a[i] - b[i]); max = Math.max(max, d); if (d > 2) over2++; }
    return { max, over2 };
  };
  for (const [name, make] of Object.entries(CASES)) {
    const mesh = new THREE.Mesh(geometry, make());
    scene.add(mesh);
    const dry = await grab();
    const wet = applyWetness(mesh, fakeWetTexture(64), { porosity: 0.6 });
    wet.uniforms.intensity.value = 0;
    const zero = await grab();
    wet.uniforms.intensity.value = 1;
    const full = await grab();
    wet.restore();
    const back = await grab();
    out[name] = { ...diff(dry, zero), wetMax: diff(dry, full).max, restored: diff(dry, back).max };
    scene.remove(mesh);
  }
  return out;
}
Object.assign(window, { __material: { backend, run }, __ready: true });
