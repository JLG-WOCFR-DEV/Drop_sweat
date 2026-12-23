// Film image par image du paquet @drop-sweat/three (jalon 6.7, piloté par tools/film/film.mjs) : mêmes modèle, boucle,
// caméra, lumière et instants que l'option -DropSweatFilm de l'hôte Unreal (DropSweatShotMode).
// ?pair=<glb>,<dsweat>&mat=stone|leaf|skin|glass&cam=ex,ey,ez,tx,ty,tz&t=<τ de départ>[&webgl=1]
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadDropSweat, DropSweatPlayer } from '@drop-sweat/three';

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

const MATERIALS = {
  stone: { porosity: 0.85, make: () => new THREE.MeshStandardMaterial({ color: 0x5c6066, roughness: 0.72 }) },
  leaf: { porosity: 0.12, make: () => new THREE.MeshPhysicalMaterial({ color: 0x3b6e34, roughness: 0.48, clearcoat: 0.3, clearcoatRoughness: 0.35 }) },
  skin: { porosity: 0.35, make: () => new THREE.MeshStandardMaterial({ color: 0xc08a6c, roughness: 0.55 }) },
  glass: { porosity: 0, make: () => new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.02, transmission: 1, thickness: 0.004, ior: 1.5 }) },
};
const M = MATERIALS[(Q.get('mat') ?? 'stone') as keyof typeof MATERIALS];
if (Q.get('mat') === 'glass') { scene.background = scene.environment; scene.backgroundBlurriness = 0.08; }

const [gltf, asset] = await Promise.all([new GLTFLoader().loadAsync(`./${glbUrl}`), loadDropSweat(`./${dsUrl}`)]);
scene.add(gltf.scene);
gltf.scene.updateMatrixWorld(true);
let host: THREE.Mesh | undefined;
gltf.scene.traverse((o) => { if (!host && (o as THREE.Mesh).isMesh) host = o as THREE.Mesh; });
if (!host) throw new Error(`${glbUrl} : aucun maillage`);
host.material = M.make();

const mixer = new THREE.AnimationMixer(gltf.scene);
if (gltf.animations[0]) { mixer.clipAction(gltf.animations[0]).play(); mixer.setTime(0.5); } // pose de départ de DropSweatShotMode (StillPose)

const player = new DropSweatPlayer(asset, host, { renderer, quality: 'game', wetness: { porosity: M.porosity }, lod: { force: 0 } });
player.setLightDirection(sun.position);
player.intensity = 1;
await player.prepareFrost();
player.seek(Number(Q.get('t') ?? 0));

const cam = (Q.get('cam') ?? '0.12,0.04,0.25,0,0,0.02').split(',').map(Number);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.002, 20);
camera.position.set(cam[0], cam[1], cam[2]);
camera.lookAt(cam[3], cam[4], cam[5]);
camera.updateMatrixWorld(true);

const w = window as unknown as Record<string, unknown>;
w.__film = {
  backend: (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2',
  async frame(dt: number, values: { frost?: number; dryness?: number }) {
    if (values.frost !== undefined) player.frost = values.frost;
    if (values.dryness !== undefined) player.dryness = values.dryness;
    mixer.update(dt);
    gltf.scene.updateMatrixWorld(true);
    player.update(dt, camera);
    renderer.render(scene, camera);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    return { tau: player.time, drops: player.stats.instances };
  },
};
w.__ready = true;
