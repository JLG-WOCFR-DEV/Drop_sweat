// Export de l'environnement d'éclairage des exemples (RoomEnvironment de Three.js) en image équirectangulaire HDR,
// pour éclairer les captures Unreal de la même façon (jalon 3.5). Piloté par tools/envmap/dump.mjs.
// Convention de sortie : celle de l'import long-lat d'Unreal (TextureCompressorModule.cpp, LookupLongLatFloat), une
// fois appliquée la conversion glTF → Unreal d'Interchange (x, z, y) : pour une direction t du repère Three.js,
// u = (1 + atan2(t.x, −t.z) / π) / 2, v = acos(t.y) / π (v = 0 en haut de l'image).
import * as THREE from 'three/webgpu';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as TSLTyped from 'three/tsl';
const TSL: any = TSLTyped;
const { Fn, vec3, cubeTexture, sin, cos, screenCoordinate, uniform, PI } = TSL;

const Q = new URLSearchParams(location.search);
const W = Number(Q.get('w') ?? 512), H = W / 2;

const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.toneMapping = THREE.NoToneMapping;
await renderer.init();

// même rendu de cube que PMREMGenerator.fromScene (proche 0,1, lointain 100, caméra à l'origine), sans le flou
const cube = new THREE.CubeRenderTarget(512, { type: THREE.HalfFloatType });
const camera = new THREE.CubeCamera(0.1, 100, cube);
camera.update(renderer, new RoomEnvironment());

const size = uniform(new THREE.Vector2(W, H));
const mat = new THREE.MeshBasicNodeMaterial();
mat.colorNode = Fn(() => {
  const uv = screenCoordinate.xy.div(size);
  const theta = uv.y.mul(PI);
  const phi = uv.x.mul(2).sub(1).mul(PI);
  const dir = vec3(sin(phi).mul(sin(theta)), cos(theta), cos(phi).mul(sin(theta)).negate());
  return cubeTexture(cube.texture, dir).rgb;
})();
const target = new THREE.RenderTarget(W, H, { type: THREE.FloatType });
renderer.setRenderTarget(target);
new THREE.QuadMesh(mat).render(renderer);
renderer.setRenderTarget(null);
const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H)) as Float32Array;

// Radiance RGBE, lignes RLE « nouveau format » sans répétitions (paquets littéraux de 128 au plus)
function rgbe(r: number, g: number, b: number): [number, number, number, number] {
  const m = Math.max(r, g, b);
  if (m < 1e-32) return [0, 0, 0, 0];
  const e = Math.ceil(Math.log2(m) + 1e-9);
  const f = 256 / 2 ** e;
  return [Math.min(255, Math.floor(r * f)), Math.min(255, Math.floor(g * f)), Math.min(255, Math.floor(b * f)), e + 128];
}
const head = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${H} +X ${W}\n`);
const body: number[] = [];
let peak = { v: 0, x: 0, y: 0 };
for (let y = 0; y < H; y++) {
  const line: number[][] = [[], [], [], []];
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    const e = rgbe(px[o], px[o + 1], px[o + 2]);
    for (let c = 0; c < 4; c++) line[c].push(e[c]);
    const l = px[o] + px[o + 1] + px[o + 2];
    if (l > peak.v) peak = { v: l, x, y };
  }
  body.push(2, 2, W >> 8, W & 255);
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i < W; i += 128) {
      const n = Math.min(128, W - i);
      body.push(n, ...line[c].slice(i, i + n));
    }
  }
}
const bytes = new Uint8Array(head.length + body.length);
bytes.set(head, 0);
bytes.set(body, head.length);
let bin = '';
for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
let mean = 0;
for (let i = 0; i < W * H; i++) mean += (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
(window as any).__env = { width: W, height: H, base64: btoa(bin), peak: { u: (peak.x + 0.5) / W, v: (peak.y + 0.5) / H, value: peak.v / 3 }, mean: mean / (W * H) };
(window as any).__ready = true;
