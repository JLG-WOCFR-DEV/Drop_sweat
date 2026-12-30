// Film image par image du paquet @drop-sweat/three (jalon 6.7, piloté par tools/film/film.mjs) : mêmes modèle, boucle,
// caméra, lumière et instants que l'option -DropSweatFilm de l'hôte Unreal (DropSweatShotMode).
// ?pair=<glb>,<dsweat>&mat=stone|leaf|skin|glass|can&cam=ex,ey,ez,tx,ty,tz&t=<τ>[&micro=0.6][&cond=1][&fogage=20][&pinch=0.04][&lens=5][&relief=1][&mud=1&reach=0.6&crust=1][&rain=0][&fond=1][&autolod=1][&wetlod2=1][&webgl=1]
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { addMudCrust, applyMud, loadDropSweat, DropSweatPlayer } from '@drop-sweat/three';

const Q = new URLSearchParams(location.search);
const [glbUrl, dsUrl] = (Q.get('pair') ?? '').split(',');
const renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('c') as HTMLCanvasElement, antialias: true, forceWebGL: Q.get('webgl') === '1' });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
await renderer.init();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(0.4, 0.8, 0.5);
scene.add(sun);

/** Fond damier contrasté derrière la vitre pour rendre la réfraction et l'inversion lisibles. */
function makeCheckerBackdrop(): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const ctx = c.getContext('2d')!;
  const cells = 12, step = c.width / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const dark = (x + y) % 2 === 0;
      ctx.fillStyle = dark ? '#182436' : '#e8dec8';
      ctx.fillRect(x * step, y * step, step, step);
    }
  }
  ctx.strokeStyle = '#d95b26';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0, 256); ctx.lineTo(512, 256);
  ctx.moveTo(256, 0); ctx.lineTo(256, 512);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }));
  m.position.set(0, 0, -0.22);
  return m;
}

const MATERIALS = {
  stone: { porosity: 0.85, darken: 0.55, absorb: 4, filmCoat: 0.15, make: () => new THREE.MeshStandardMaterial({ color: 0x5c6066, roughness: 0.72 }) },
  leaf: { porosity: 0.12, darken: 0.6, absorb: 1, filmCoat: 0.4, make: () => new THREE.MeshPhysicalMaterial({ color: 0x3b6e34, roughness: 0.48, clearcoat: 0.3, clearcoatRoughness: 0.35 }) },
  skin: { porosity: 0.35, darken: 0.75, absorb: 1, filmCoat: 0.5, make: () => new THREE.MeshStandardMaterial({ color: 0xc08a6c, roughness: 0.55 }) },
  can: { porosity: 0.1, darken: 0.8, absorb: 1, filmCoat: 0.4, make: () => new THREE.MeshStandardMaterial({ color: 0xb83030, roughness: 0.35, metalness: 0.5 }) },
  cuir: { porosity: 0.5, darken: 0.6, absorb: 2, filmCoat: 0.3, make: () => new THREE.MeshStandardMaterial({ color: 0x2a3040, roughness: 0.6 }) },
  glass: { porosity: 0, darken: 1, absorb: 1, filmCoat: 0.5, make: () => new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.06, transmission: 0.98, thickness: 0.002, ior: 1.5, envMapIntensity: 0.05, specularIntensity: 0.08 }) },
};
const matKey = (Q.get('mat') ?? 'stone') as keyof typeof MATERIALS;
const M = MATERIALS[matKey];
if (matKey === 'glass') {
  scene.background = scene.environment;
  scene.backgroundBlurriness = 0.08;
  scene.add(makeCheckerBackdrop());
}

const [gltf, asset] = await Promise.all([new GLTFLoader().loadAsync(`./${glbUrl}`), loadDropSweat(`./${dsUrl}`)]);
scene.add(gltf.scene);
gltf.scene.updateMatrixWorld(true);
let host: THREE.Mesh | undefined;
gltf.scene.traverse((o) => { if (!host && (o as THREE.Mesh).isMesh) host = o as THREE.Mesh; });
if (!host) throw new Error(`${glbUrl} : aucun maillage`);
host.material = M.make();
// boue (lot 7.6b), avant le lecteur : la pluie mouille la boue
const mudMap = Q.has('mud') ? await new THREE.TextureLoader().loadAsync('./mud.webp') : null;
const mud = mudMap ? applyMud(host, mudMap, { reach: Number(Q.get('reach') ?? 0) }) : null;
// croûte autour de la semelle (lot 7.6f)
if (mud && mudMap && Q.get('crust') === '1') addMudCrust(host, mudMap, mud);

const mixer = new THREE.AnimationMixer(gltf.scene);
if (gltf.animations[0]) { mixer.clipAction(gltf.animations[0]).play(); mixer.setTime(0.5); } // pose de départ de DropSweatShotMode (StillPose)

const micro = Q.has('micro') ? Number(Q.get('micro')) : (matKey === 'can' ? 0.6 : 0);
const cond = Q.has('cond') ? Number(Q.get('cond')) : 1;
const fogAge = Q.has('fogage') ? Number(Q.get('fogage')) : (matKey === 'can' ? 20 : 1e6);
const autoLod = Q.get('autolod') === '1';
const wetMapAtLod2 = Q.get('wetlod2') === '1';

const player = new DropSweatPlayer(asset, host, {
  renderer,
  quality: 'game',
  wetness: { porosity: M.porosity, darken: M.darken, absorb: M.absorb, filmCoat: M.filmCoat, microDensity: micro, condensation: cond },
  lod: autoLod ? {} : { force: 0 },
  wetMapAtLod2,
  pinchTime: Q.has('pinch') ? Number(Q.get('pinch')) : undefined,
});
if (player.wet) player.wet.uniforms.fogAge.value = fogAge;
if (player.wet && Q.has('relief')) player.wet.uniforms.filmHeight.value = Number(Q.get('relief'));
player.setLightDirection(sun.position);
player.intensity = Number(Q.get('rain') ?? 1);
await player.prepareFrost();
player.seek(Number(Q.get('t') ?? 0));

const cam = (Q.get('cam') ?? '0.12,0.04,0.25,0,0,0.02').split(',').map(Number);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.002, 40);
const target = new THREE.Vector3(cam[3], cam[4], cam[5]);
camera.position.set(cam[0], cam[1], cam[2]);
camera.lookAt(target);
camera.updateMatrixWorld(true);
if (Q.has('lens')) player.field.material.dropUniforms.lens.value = Number(Q.get('lens'));
if (Q.get('fond') === '1') {
  // paysage schématique face à la caméra, 25 cm derrière la cible (lentille, 6.4d.4) : ciel, sol, repère rouge à gauche.
  // Mêmes dimensions que SpawnLandscape (DropSweatShotMode.cpp)
  const fond = new THREE.Group();
  for (const [color, x, y, z, sx, sy] of [[0x7fb2e5, 0, 0.5, 0, 2, 1], [0x9a7b4f, 0, -0.5, 0, 2, 1], [0xc8201e, -0.06, 0.03, 0.002, 0.02, 0.06]]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(sx, sy), new THREE.MeshStandardMaterial({ color, roughness: 0.9 }));
    m.position.set(x, y, z);
    fond.add(m);
  }
  fond.quaternion.copy(camera.quaternion);
  fond.position.copy(target).addScaledVector(camera.getWorldDirection(new THREE.Vector3()), 0.25);
  scene.add(fond);
}

const w = window as unknown as Record<string, unknown>;
w.__film = {
  backend: (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2',
  async frame(dt: number, values: { frost?: number; dryness?: number; mud?: number; muddry?: number; cam?: number[] }) {
    if (values.frost !== undefined) player.frost = values.frost;
    if (values.dryness !== undefined) player.dryness = values.dryness;
    if (mud && values.mud !== undefined) mud.uniforms.mud.value = values.mud;
    if (mud && values.muddry !== undefined) mud.uniforms.dryness.value = values.muddry;
    if (values.cam && values.cam.length === 6) {
      camera.position.set(values.cam[0], values.cam[1], values.cam[2]);
      target.set(values.cam[3], values.cam[4], values.cam[5]);
      camera.lookAt(target);
      camera.updateMatrixWorld(true);
    }
    mixer.update(dt);
    gltf.scene.updateMatrixWorld(true);
    player.update(dt, camera);
    renderer.render(scene, camera);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    return {
      tau: player.time,
      drops: player.stats.instances,
      lod: player.stats.lod,
      pxPerMm: player.stats.pxPerMm,
      dist: camera.position.distanceTo(target),
    };
  },
};
w.__ready = true;
