// Invariant : à humidité nulle, `applyWetness` ne change pas l'image de l'hôte. Une sphère par propriété de matériau,
// rendue avec son matériau d'origine puis avec l'humidité à 0, et comparée pixel par pixel.
// Piloté par tools/dist-check/run-material.mjs via window.__material.   material.html[?webgl=1]
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DropField, absorbedMean, absorbedStrength, applyWetness, fakeWetTexture, wetClocks, wetSourceFromImage } from '@drop-sweat/three';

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
/**
 * Lot 6.4b : film et eau absorbée du shader comparés à la référence TypeScript. Carte 4 × 1 de quatre texels sur un
 * plan qui remplit l'image, lue au centre de chaque texel ; diagnostic `debugView = 2` (rouge = film, vert = absorbé).
 */
async function clocks() {
  const L = 20, texels = [[0.1, 0, 1, 0], [0.9, 0.45, 0.6, 0.3], [0.5, 0.55, 1, 0.2], [0, 0, 0, 0]];
  const map = Uint8Array.from(texels.flat(), (v) => Math.round(v * 255));
  const { source } = wetSourceFromImage(map, 4, 1, L);
  const flat = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicNodeMaterial({ color: 0 }));
  const wet = applyWetness(flat, source, { dryTime: 8 });
  const view = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.01, 10);
  // demi-pixel de décalage : un centre de pixel tombe exactement au centre de chaque texel, sans mélange
  view.position.set(0.5 / W, 0, 1);
  const only = new THREE.Scene();
  only.add(flat);
  const u = wet.uniforms;
  u.debugView.value = 2;
  let max = 0, checks = 0, worst = '';
  const cases: { time: number; absorb: number; absorbMin?: number; dryness?: number; intensity?: number; override?: number }[] = [
    ...[0, 3, 9.5, 11, 19.99].flatMap((time) => [1, 4].map((absorb) => ({ time, absorb }))),
    { time: 12, absorb: 6, dryness: 0.5 }, { time: 12, absorb: 4, dryness: 0.9, intensity: 0.7 }, { time: 12, absorb: 4, dryness: 1 },
    { time: 12, absorb: 4, absorbMin: 0.8 }, { time: 12, absorb: 4, intensity: 0, absorbMin: 0.8 },
    { time: 12, absorb: 4, override: 0.13 }, { time: 12, absorb: 1, override: 0.13 }, { time: 12, absorb: 6, override: 0.5, dryness: 0.2 },
  ];
  for (const c of cases) {
    const intensity = c.intensity ?? 1, dryness = c.dryness ?? 0, override = c.override ?? -1, o = { dryTime: 8, loop: L, absorb: c.absorb };
    u.time.value = c.time; u.absorb.value = c.absorb; u.absorbMin.value = c.absorbMin ?? 0;
    u.dryness.value = dryness; u.intensity.value = intensity; u.wetOverride.value = override;
    renderer.setRenderTarget(rt);
    renderer.render(only, view);
    renderer.setRenderTarget(null);
    const px = (await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H)) as Uint16Array;
    for (let i = 0; i < 4; i++) {
      const t = [0, 1, 2, 3].map((k) => map[i * 4 + k] / 255 * (k < 2 ? L : 1));
      const r = override >= 0 ? { film: override, absorbed: absorbedMean(override, o) } : wetClocks(t, c.time, o);
      const film = r.film * intensity * (1 - dryness), absorbed = Math.max(r.absorbed, c.absorbMin ?? 0) * absorbedStrength(intensity, dryness, c.absorb);
      const at = (H / 2 * W + W / 8 * (2 * i + 1) - 1) * 4;
      [film, absorbed].forEach((v, k) => {
        const got = THREE.DataUtils.fromHalfFloat(px[at + k]), d = Math.abs(got - v);
        checks++;
        if (d > max) { max = d; worst = `${JSON.stringify(c)} texel ${i} ${k ? 'absorbé' : 'film'} : ${got.toFixed(4)} au lieu de ${v.toFixed(4)}`; }
      });
    }
  }
  return { max, checks, worst };
}
/**
 * Lot 6.5e : lectures de la carte d'humidité dans le shader compilé, quatre attendues (interpolation bilinéaire). Dans
 * three, une valeur construite à l'intérieur d'un `select` ou d'un `If` est recalculée pour chaque usage extérieur : le
 * calcul entier avait été recopié quatre fois sans que l'image change.
 */
async function mapReads(): Promise<number> {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshStandardMaterial());
  scene.add(mesh);
  const wet = applyWetness(mesh, fakeWetTexture(64));
  const debug = renderer.debug as unknown as { getShaderAsync(s: THREE.Scene, c: THREE.Camera, o: THREE.Object3D): Promise<{ fragmentShader: string }> };
  const { fragmentShader } = await debug.getShaderAsync(scene, camera, mesh);
  wet.restore();
  scene.remove(mesh);
  return (fragmentShader.match(/\b(?:textureLoad|texelFetch)\s*\(/g) ?? []).length;
}
/**
 * Lot 6.9d : gouttes devant un damier. Support agrandi 10 fois et vu 10 fois plus loin : même image, loupe comprise.
 * Gravité nulle : les gouttes restent dessinées (une normale NaN les ferait disparaître).
 */
async function drops() {
  const paper = tex((x, y) => { const c = checker(x, y); return [c, 0.5, 1 - c, 1]; });
  const board = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), new THREE.MeshBasicNodeMaterial({ map: paper }));
  const field = new DropField({ maxInstances: 9 });
  for (let i = 0; i < 9; i++) field.set(i, (i % 3 - 1) * 0.05, (Math.floor(i / 3) - 1) * 0.05, 0, 0.012 + 0.001 * i, 0, 0, 1, 1, 0, -1, 0, 0, 1, 0, 0.5, 0);
  board.add(field);
  const only = new THREE.Scene();
  only.add(board);
  const shot = async (k: number, n: number, g = 1) => {
    board.scale.setScalar(k);
    camera.position.set(0, 0, 0.35 * k);
    // en WebGL2, la relecture précédente laisse son tampon de lecture branché et la copie du fond échouerait : un rendu
    // dans la page, sans gouttes, remet les bons tampons (three 0.187)
    field.commit(0);
    renderer.render(only, camera);
    field.commit(n);
    field.material.dropUniforms.gravity.value.set(0, -g, 0);
    renderer.setRenderTarget(rt);
    renderer.render(only, camera);
    renderer.setRenderTarget(null);
    const half = (await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H)) as Uint16Array;
    return Float32Array.from(half, (h) => THREE.DataUtils.fromHalfFloat(h) * 255);
  };
  const changed = (a: Float32Array, b: Float32Array) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (!(Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) <= 6)) n++; return n; };
  const bare = await shot(1, 0), one = await shot(1, 9), ten = await shot(10, 9), afloat = await shot(1, 9, 0);
  camera.position.set(0, 0, 0.35);
  return { drops: changed(bare, one), scaled: changed(one, ten), weightless: changed(bare, afloat), finite: afloat.every(Number.isFinite) };
}
/**
 * Buée seule sur un plan de 40 mm vu de face (lot 6.4e). `lines` : pour chaque octave de gouttelettes, énergie de l'image à
 * la période de la cellule, le long des axes, rapportée à celle des autres directions. Sans trame, la valeur est voisine de
 * 1 (jusqu'à 5 par hasard). `shimmer` : écart moyen entre deux images décalées de 0,3 pixel, gouttelettes vers la limite de
 * résolution. `ms` : temps par image, GPU occupé en continu.
 */
async function fog() {
  const n = 1024, size = 0.04, cells = [1.4e-3, 0.6e-3, 0.25e-3];
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 1 }));
  const { source } = wetSourceFromImage(new Uint8Array(4), 1, 1, 10);
  applyWetness(mesh, source, { metersPerUV: size, microDensity: 0.6 });
  const sc = new THREE.Scene();
  sc.add(mesh, new THREE.AmbientLight(0xffffff, 3));
  const cam = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0, 1);
  cam.position.z = 0.5;
  const target = new THREE.RenderTarget(n, n, { type: THREE.HalfFloatType });
  const shoot = async () => {
    renderer.setRenderTarget(target);
    renderer.render(sc, cam);
    renderer.setRenderTarget(null);
    const raw = await renderer.readRenderTargetPixelsAsync(target, 0, 0, n, n) as unknown as Uint16Array;
    return Float32Array.from({ length: n * n }, (_, i) => THREE.DataUtils.fromHalfFloat(raw[i * 4]));
  };
  const img = await shoot(), mean = img.reduce((a, b) => a + b, 0) / img.length;
  const power = (fx: number, fy: number) => {
    let re = 0, im = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const v = img[y * n + x] - mean, a = 2 * Math.PI * (fx * x + fy * y);
      re += v * Math.cos(a); im += v * Math.sin(a);
    }
    return re * re + im * im;
  };
  const lines = cells.map((c) => {
    const f = size / c / n;
    let ring = 0;
    for (let k = 0; k < 16; k++) { const a = ((k + 0.5) / 16) * Math.PI; ring += power(f * Math.cos(a), f * Math.sin(a)) / 16; }
    return (power(f, 0) + power(0, f)) / 2 / ring;
  });
  // travelling : image de 60 mm, 4 à 5 pixels par cellule de 0,25 mm
  cam.zoom = 0.7;
  cam.updateProjectionMatrix();
  let shimmer = 0, last = await shoot();
  for (let i = 0; i < 6; i++) {
    cam.position.x += (0.3 * size) / 0.7 / n;
    const next = await shoot();
    for (let k = 0; k < next.length; k++) shimmer += Math.abs(next[k] - last[k]) / next.length / 6;
    last = next;
  }
  const t0 = performance.now();
  for (let i = 0; i < 400; i++) { renderer.setRenderTarget(target); renderer.render(sc, cam); }
  await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
  renderer.setRenderTarget(null);
  return { lines, shimmer: shimmer / mean, mean, ms: (performance.now() - t0) / 400 };
}

Object.assign(window, { __material: { backend, run, clocks, mapReads, drops, fog }, __ready: true });
