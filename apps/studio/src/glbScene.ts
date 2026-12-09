// Scène `glb` du Studio (PLAN §7.1) : fichier glissé-déposé ou `?glb=<url>`, et support animé pendant le bake
// (étape 4.2) : le premier clip du fichier est joué, ses matrices d'os échantillonnées pour `SkinPose`.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { atlasChannel, buildProxy } from '@drop-sweat/core';
import { auditUVs, type SkinPoseData, type UVAudit } from '@drop-sweat/bake';
import type { TestScene } from './scenes.ts';

export interface GlbScene extends TestScene {
  /** racine du fichier (ajoutée à la scène), maillage support (premier maillage skinné, sinon le plus grand) */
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
 * Canal d'UV de la carte de traînées (étape 4.3). Les UV de texture (canal 0) servent si elles sont propres ; sinon
 * le second canal s'il l'est ; sinon un atlas par projection de boîte (`atlasChannel`, sans chevauchement, densité
 * uniforme) est écrit dans le second canal — ou dans le premier s'il n'y a pas d'UV du tout (glTF numérote les
 * TEXCOORD_n sans trou) — et la géométrie est dédoublée aux coutures de l'atlas (tous les attributs suivent).
 * `force` : canal imposé sans contrôle (captures : montrer l'effet d'UV superposées).
 */
export function chooseUVChannel(geometry: THREE.BufferGeometry, notes: string[], force?: 0 | 1 | null): { geometry: THREE.BufferGeometry; channel: 0 | 1; audit: UVAudit; generated: boolean; metersPerUV: number } {
  const pos = geometry.getAttribute('position').array as Float32Array;
  const idx = geometry.index ? (geometry.index.array as ArrayLike<number>) : undefined;
  const audit = (name: 'uv' | 'uv1') => {
    const a = geometry.getAttribute(name);
    return a ? auditUVs(buildProxy({ positions: pos, indices: idx, uvs: a.array as Float32Array })) : null;
  };
  const a0 = audit('uv') ?? auditUVs(buildProxy({ positions: pos, indices: idx }));
  if (force !== undefined && force !== null && geometry.getAttribute(force ? 'uv1' : 'uv')) {
    notes.push(`canal d'UV ${force} imposé (?uv=${force})${force === 0 && !a0.ok ? ` : ${a0.reasons.join(', ')}` : ''}`);
    return { geometry, channel: force, audit: a0, generated: false, metersPerUV: metersPerUVOf(geometry, force ? 'uv1' : 'uv') };
  }
  if (a0.ok) return { geometry, channel: 0, audit: a0, generated: false, metersPerUV: metersPerUVOf(geometry, 'uv') };
  const a1 = audit('uv1');
  if (a1?.ok) {
    notes.push(`UV0 écartées (${a0.reasons.join(', ')}) : traînées dans UV1`);
    return { geometry, channel: 1, audit: a0, generated: false, metersPerUV: metersPerUVOf(geometry, 'uv1') };
  }
  const t0 = performance.now();
  const at = atlasChannel(pos, idx, 1024);
  const target: 'uv' | 'uv1' = geometry.getAttribute('uv') ? 'uv1' : 'uv';
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geometry.attributes)) g.setAttribute(name, remapAttribute(attr, at.remap));
  const morph = g.morphAttributes as Record<string, THREE.BufferAttribute[]>;
  for (const [name, list] of Object.entries(geometry.morphAttributes as Record<string, (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[]>)) morph[name] = list.map((a) => remapAttribute(a, at.remap));
  g.morphTargetsRelative = geometry.morphTargetsRelative;
  g.setIndex(new THREE.BufferAttribute(at.indices, 1));
  g.setAttribute(target, new THREE.BufferAttribute(at.uvs, 2));
  for (const gr of geometry.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  const ms = performance.now() - t0;
  const why = a0.missing ? 'UV absents' : `UV0 inutilisables (${a0.reasons.join(', ')})`;
  const lost = target === 'uv1' && geometry.getAttribute('uv1') ? ', UV1 d\'origine remplacées' : '';
  notes.push(`${why} : atlas de ${at.charts} cartes généré dans UV${target === 'uv' ? 0 : 1} (${geometry.getAttribute('position').count} → ${at.remap.length} sommets, ${ms.toFixed(0)} ms${lost}) ; exporter le glb pour le moteur`);
  return { geometry: g, channel: target === 'uv' ? 0 : 1, audit: a0, generated: true, metersPerUV: at.metersPerUV };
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
    const n = m.geometry.getAttribute('position').count + ((m as THREE.SkinnedMesh).isSkinnedMesh ? 1e9 : 0);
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
  const ch = chooseUVChannel(host.geometry, notes, forceUV);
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

/** mètres par unité d'UV : racine du rapport des aires 3D et UV (densité moyenne de texels) */
function metersPerUVOf(g: THREE.BufferGeometry, name: 'uv' | 'uv1'): number {
  const P = g.getAttribute('position'), U = g.getAttribute(name);
  const idx = g.index;
  const n = idx ? idx.count : P.count;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), cc = new THREE.Vector3();
  let A3 = 0, A2 = 0;
  for (let i = 0; i < n; i += 3) {
    const i0 = idx ? idx.getX(i) : i, i1 = idx ? idx.getX(i + 1) : i + 1, i2 = idx ? idx.getX(i + 2) : i + 2;
    a.fromBufferAttribute(P, i0); b.fromBufferAttribute(P, i1); cc.fromBufferAttribute(P, i2);
    A3 += b.sub(a).cross(cc.sub(a)).length() / 2;
    const ux = U.getX(i1) - U.getX(i0), uy = U.getY(i1) - U.getY(i0), vx = U.getX(i2) - U.getX(i0), vy = U.getY(i2) - U.getY(i0);
    A2 += Math.abs(ux * vy - uy * vx) / 2;
  }
  return A2 > 0 ? Math.sqrt(A3 / A2) : 1;
}

/**
 * Matrices d'os du clip dans le repère du maillage, `M = bindMatrixInverse · monde(os) · inverse(os) · bindMatrix`
 * (composition de `SkinnedMesh.applyBoneTransform`), échantillonnées à `rate` Hz. Les poids et indices d'os sont
 * lus par sommet source (dénormalisés : glTF les stocke souvent en entiers normalisés).
 */
export function sampleSkinPose(gs: GlbScene, rate = 60): SkinPoseData | null {
  const sk = gs.mesh as THREE.SkinnedMesh;
  if (!sk.isSkinnedMesh || !gs.mixer || !gs.clip) return null;
  const bones = sk.skeleton.bones, B = bones.length, dur = gs.clip.duration;
  // S échantillons régulièrement espacés de 0 à la durée du clip (cadence effective (S − 1) / durée ≥ rate)
  if (!(dur > 0)) return null;
  const S = Math.max(1, Math.ceil(dur * rate)) + 1;
  const mats = new Float32Array(S * B * 16);
  const m = new THREE.Matrix4();
  for (let k = 0; k < S; k++) {
    // le dernier échantillon tombe sur la fin du clip (juste avant le retour à 0 de la boucle de l'action)
    gs.mixer.setTime(Math.min((k * dur) / (S - 1), dur - 1e-5));
    gs.root.updateMatrixWorld(true);
    for (let j = 0; j < B; j++) {
      m.multiplyMatrices(bones[j].matrixWorld, sk.skeleton.boneInverses[j]);
      m.premultiply(sk.bindMatrixInverse).multiply(sk.bindMatrix);
      mats.set(m.elements, (k * B + j) * 16);
    }
  }
  const si = sk.geometry.getAttribute('skinIndex'), sw = sk.geometry.getAttribute('skinWeight');
  const n = si.count, joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) for (let c = 0; c < 4; c++) {
    joints[v * 4 + c] = si.getComponent(v, c);
    weights[v * 4 + c] = sw.getComponent(v, c);
  }
  return { name: gs.clip.name || 'clip', duration: dur, sampleRate: (S - 1) / dur, boneCount: B, matrices: mats, joints, weights };
}
