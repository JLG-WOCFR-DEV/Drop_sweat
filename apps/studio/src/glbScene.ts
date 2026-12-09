// Scène `glb` du Studio (PLAN §7.1) : fichier glissé-déposé ou `?glb=<url>`, et support animé pendant le bake
// (étape 4.2) : le premier clip du fichier est joué, ses matrices d'os échantillonnées pour `SkinPose`.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { deinterleaveGeometry } from 'three/addons/utils/BufferGeometryUtils.js';
import { chooseUVChannel, sampleClipPose, surfaceArea, supportScore, type SkinPoseData, type UVAudit, type SkinRig, type ClipTrack, type ClipPath } from '@drop-sweat/bake';
import type { TestScene } from './scenes.ts';

export interface GlbScene extends TestScene {
  /** racine du fichier (ajoutée à la scène), maillage support (skinné d'abord, puis la plus grande aire) */
  root: THREE.Object3D;
  mesh: THREE.Mesh;
  mixer: THREE.AnimationMixer | null;
  clip: THREE.AnimationClip | null;
  /** remarques affichées dans le panneau (échelle, UV générés, clip) */
  notes: string[];
  /** nom du fichier (clé du masque mémorisé) */
  file: string;
  /** contrôle des UV de texture (canal 0), et atlas dédié généré (étape 4.3) */
  uvAudit: UVAudit;
  generatedUV: boolean;
  /** matériau du fichier (remplacé à l'affichage par celui du Studio, remis à l'export) */
  sourceMaterial: THREE.Material | THREE.Material[];
}

/**
 * Canal d'UV de la carte de traînées (étape 4.3) : décision partagée avec le bake en ligne de commande
 * (`chooseUVChannel` de @drop-sweat/bake) ; si un atlas est généré, la géométrie est dédoublée à ses coutures (tous
 * les attributs et cibles de morphose suivent). `force` : canal imposé sans contrôle (captures).
 */
export function chooseGeometryUV(geometry: THREE.BufferGeometry, notes: string[], force?: 0 | 1 | null): { geometry: THREE.BufferGeometry; channel: 0 | 1; audit: UVAudit; generated: boolean; metersPerUV: number } {
  const arr = (name: string) => (geometry.getAttribute(name)?.array as Float32Array | undefined) ?? null;
  const t0 = performance.now();
  const ch = chooseUVChannel({
    positions: arr('position')!, indices: geometry.index ? (geometry.index.array as ArrayLike<number>) : undefined,
    uv0: arr('uv'), uv1: arr('uv1'),
  }, force);
  const at = ch.atlas;
  if (!at) {
    if (ch.note) notes.push(force !== undefined && force !== null ? ch.note.replace('imposé', `imposé (?uv=${force})`) : ch.note);
    return { geometry, channel: ch.channel, audit: ch.audit, generated: false, metersPerUV: ch.metersPerUV };
  }
  const target: 'uv' | 'uv1' = ch.channel ? 'uv1' : 'uv';
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geometry.attributes)) g.setAttribute(name, remapAttribute(attr, at.remap));
  const morph = g.morphAttributes as Record<string, THREE.BufferAttribute[]>;
  for (const [name, list] of Object.entries(geometry.morphAttributes as Record<string, (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[]>)) morph[name] = list.map((a) => remapAttribute(a, at.remap));
  g.morphTargetsRelative = geometry.morphTargetsRelative;
  g.setIndex(new THREE.BufferAttribute(at.indices, 1));
  g.setAttribute(target, new THREE.BufferAttribute(at.uvs, 2));
  for (const gr of geometry.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  notes.push(`${ch.note}, ${(performance.now() - t0).toFixed(0)} ms ; exporter le glb pour le moteur`);
  return { geometry: g, channel: ch.channel, audit: ch.audit, generated: true, metersPerUV: ch.metersPerUV };
}

/** recopie brute (valeurs stockées, normalisation conservée), attributs entrelacés compris */
function remapAttribute(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, remap: Uint32Array): THREE.BufferAttribute {
  const n = a.itemSize;
  const il = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute) : null;
  const src = (il ? il.data.array : a.array) as unknown as ArrayLike<number>;
  const stride = il ? il.data.stride : n, offset = il ? il.offset : 0;
  const out = new ((src as unknown as { constructor: new (n: number) => THREE.TypedArray }).constructor)(remap.length * n);
  for (let v = 0; v < remap.length; v++) for (let k = 0; k < n; k++) out[v * n + k] = src[remap[v] * stride + offset + k];
  return new THREE.BufferAttribute(out, n, a.normalized);
}

/** Charge un GLB (url ou contenu). `clipName` : clip choisi (défaut : le premier). */
export async function loadGlbScene(src: string | ArrayBuffer, file: string, clipName?: string | null, forceUV?: 0 | 1 | null): Promise<GlbScene> {
  const loader = new GLTFLoader();
  const gltf = typeof src === 'string' ? await loader.loadAsync(src) : await loader.parseAsync(src, '');
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  let mesh: THREE.Mesh | null = null, best = -1;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    // règle partagée avec le bake en ligne de commande : skinné d'abord, puis la plus grande aire
    const pa = m.geometry.getAttribute('position'), pos = new Float32Array(pa.count * 3);
    for (let i = 0; i < pa.count; i++) { pos[i * 3] = pa.getX(i); pos[i * 3 + 1] = pa.getY(i); pos[i * 3 + 2] = pa.getZ(i); }
    const n = supportScore(surfaceArea(pos, m.geometry.index?.array), (m as THREE.SkinnedMesh).isSkinnedMesh === true);
    if (n > best) { best = n; mesh = m; }
  });
  if (!mesh) throw new Error(`${file} : aucun maillage`);
  const host = mesh as THREE.Mesh;
  const notes: string[] = [];
  // le solveur travaille en mètres dans le repère du maillage : une échelle de nœud différente de 1 fausserait tout
  const sc = new THREE.Vector3();
  host.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
  if (Math.abs(sc.x - 1) > 0.01 || Math.abs(sc.y - 1) > 0.01 || Math.abs(sc.z - 1) > 0.01) {
    notes.push(`échelle du nœud ${sc.x.toFixed(3)} : le maillage doit être en mètres`);
  }
  // le Studio lit les tableaux d'attributs bruts (proxy, contrôle des UV, bake) : attributs entrelacés (écriture par
  // défaut de gltf-transform, donc du bake en ligne de commande) séparés, positions et UV quantifiées en flottants
  deinterleaveGeometry(host.geometry);
  for (const name of ['position', 'uv', 'uv1']) {
    const a = host.geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!a || a.array instanceof Float32Array) continue;
    const f = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) f[i * a.itemSize + k] = a.getComponent(i, k);
    host.geometry.setAttribute(name, new THREE.BufferAttribute(f, a.itemSize));
    notes.push(`${name} quantifié : converti en flottants`);
  }
  const ch = chooseGeometryUV(host.geometry, notes, forceUV);
  const geometry = ch.geometry, metersPerUV = ch.metersPerUV;
  if (geometry !== host.geometry) { host.geometry.dispose(); host.geometry = geometry; }
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox!, c = bb.getCenter(new THREE.Vector3()), size = bb.getSize(new THREE.Vector3());
  const d = Math.max(size.x, size.y, size.z);
  let clip: THREE.AnimationClip | null = null, mixer: THREE.AnimationMixer | null = null;
  if ((host as THREE.SkinnedMesh).isSkinnedMesh && gltf.animations.length) {
    clip = gltf.animations.find((a) => a.name === clipName) ?? gltf.animations[0];
    mixer = new THREE.AnimationMixer(root);
    mixer.clipAction(clip).play();
    notes.push(`clip « ${clip.name} » ${clip.duration.toFixed(2)} s`);
  } else if (gltf.animations.length) notes.push('animations ignorées : le support n\'est pas skinné');
  host.frustumCulled = false;
  return {
    name: 'glb', geometry, metersPerUV, uvChannel: ch.channel, material: 'skin', rotation: new THREE.Euler(), target: c.clone(),
    cams: {
      front: [c.x, c.y + d * 0.1, c.z + d * 2.2], close: [c.x + d * 0.15, c.y + d * 0.2, c.z + d * 1.1],
      side: [c.x + d * 2.2, c.y + d * 0.1, c.z + d * 0.3], under: [c.x + d * 0.8, c.y - d * 1.2, c.z + d * 0.8],
    },
    root, mesh: host, mixer, clip, notes, file, uvAudit: ch.audit, generatedUV: ch.generated, sourceMaterial: host.material,
  };
}

/**
 * Matrices d'os du clip (`sampleClipPose` de @drop-sweat/bake, calcul partagé avec le bake en ligne de commande) : le
 * squelette et les pistes du clip lus par three sont passés tels quels, TRS de repos des nœuds, clés et valeurs des
 * pistes (tableaux du fichier). Les poids et indices d'os sont lus par sommet source (dénormalisés : glTF les stocke
 * souvent en entiers normalisés).
 */
export function sampleSkinPose(gs: GlbScene, rate = 60): SkinPoseData | null {
  const sk = gs.mesh as THREE.SkinnedMesh;
  if (!sk.isSkinnedMesh || !gs.clip) return null;
  const rig: SkinRig = { nodes: [], joints: [], inverseBindMatrices: null };
  const index = new Map<THREE.Object3D, number>();
  // nœuds jusqu'à la racine du fichier (gltf.scene, à l'identité), exclue
  const add = (o: THREE.Object3D): number => {
    const known = index.get(o);
    if (known !== undefined) return known;
    const parent = o.parent && o.parent !== gs.root ? add(o.parent) : -1;
    index.set(o, rig.nodes.length);
    rig.nodes.push({ parent, translation: o.position.toArray(), rotation: o.quaternion.toArray(), scale: o.scale.toArray() });
    return rig.nodes.length - 1;
  };
  rig.joints = sk.skeleton.bones.map(add);
  const ibm = new Float32Array(rig.joints.length * 16);
  sk.skeleton.boneInverses.forEach((m, j) => ibm.set(m.elements, j * 16));
  rig.inverseBindMatrices = ibm;
  const PATH: Record<string, ClipPath> = { position: 'translation', quaternion: 'rotation', scale: 'scale' };
  const tracks: ClipTrack[] = [];
  for (const tr of gs.clip.tracks) {
    const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(tr.name);
    const node = THREE.PropertyBinding.findNode(gs.root, nodeName) as THREE.Object3D | null;
    if (!node || !(propertyName in PATH)) continue; // poids de morphose : ignorés
    const cubic = (tr as unknown as { createInterpolant?: { isInterpolantFactoryMethodGLTFCubicSpline?: boolean } }).createInterpolant?.isInterpolantFactoryMethodGLTFCubicSpline === true;
    const interpolation = cubic ? 'CUBICSPLINE' : tr.getInterpolation() === THREE.InterpolateDiscrete ? 'STEP' : 'LINEAR';
    tracks.push({ node: add(node), path: PATH[propertyName], times: tr.times, values: tr.values, interpolation });
  }
  const si = sk.geometry.getAttribute('skinIndex'), sw = sk.geometry.getAttribute('skinWeight');
  const n = si.count, joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) for (let c = 0; c < 4; c++) {
    joints[v * 4 + c] = si.getComponent(v, c);
    weights[v * 4 + c] = sw.getComponent(v, c);
  }
  return sampleClipPose(rig, tracks, { name: gs.clip.name || 'clip', duration: gs.clip.duration, joints, weights, rate });
}
