import type { DropParams } from '@drop-sweat/core';
import type { SkinPoseData } from '@drop-sweat/bake';

export type BakeStatus = 'à calculer' | 'en cours' | 'prêt' | 'obsolète' | 'échec';

export interface BakeInputSpec {
  positions: Float32Array;
  indices: Uint32Array | null;
  uvs: Float32Array | null;
  uvChannel: 0 | 1;
  metersPerUV: number;
  scale: [number, number, number];
  mask: Float32Array | null;
  gravity: [number, number, number];
  params: DropParams;
  pose: SkinPoseData | null;
  wetRes: number;
}

export interface BakeSnapshot {
  id: number;
  fingerprint: string;
  sceneLabel: string;
  preset: string;
  seed: number;
  wetRes: number;
}

function fnv1aUpdate(h: number, v: number): number {
  h ^= v & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (v >>> 8) & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (v >>> 16) & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (v >>> 24) & 0xff;
  return Math.imul(h, 0x01000193) >>> 0;
}

function hashTypedArray(h: number, arr: ArrayBufferView | null): number {
  if (!arr) return fnv1aUpdate(h, 0);
  h = fnv1aUpdate(h, arr.byteLength);
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  const n4 = bytes.byteLength & ~3;
  const view = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  for (let i = 0; i < n4; i += 4) h = fnv1aUpdate(h, view.getUint32(i, true));
  for (let i = n4; i < bytes.byteLength; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** empreinte de tableaux, ordre compris (le masque est rangé par sommet) */
export const hashArrays = (...arrays: (ArrayBufferView | null)[]): string => arrays.reduce(hashTypedArray, 0x811c9dc5).toString(16).padStart(8, '0');

function hashString(h: number, s: string): number {
  h = fnv1aUpdate(h, s.length);
  for (let i = 0; i < s.length; i++) h = fnv1aUpdate(h, s.charCodeAt(i));
  return h;
}

/**
 * Empreinte déterministe de toutes les entrées envoyées au Worker de bake (PLAN §14.3, 6.1a) :
 * positions, indices, UV et canal, échelle, masque, gravité, paramètres résolus, graine, pose/clip et résolution.
 * Une rotation de caméra ou un réglage d'aspect seul n'entre pas dans cette empreinte.
 */
export function computeBakeFingerprint(spec: BakeInputSpec): string {
  let h = 0x811c9dc5;
  h = hashTypedArray(h, spec.positions);
  h = hashTypedArray(h, spec.indices);
  h = hashTypedArray(h, spec.uvs);
  h = fnv1aUpdate(h, spec.uvChannel);
  h = hashString(h, spec.metersPerUV.toPrecision(12));
  h = hashString(h, spec.scale.map((v) => v.toPrecision(8)).join(','));
  h = hashTypedArray(h, spec.mask);
  h = hashString(h, spec.gravity.map((v) => v.toPrecision(8)).join(','));
  const keys = Object.keys(spec.params).sort() as (keyof DropParams)[];
  for (const k of keys) {
    if (k === 'gravity') continue;
    const val = spec.params[k];
    h = hashString(h, `${k}=${Array.isArray(val) ? val.map((x) => Number(x).toPrecision(10)).join(',') : String(val)}`);
  }
  h = fnv1aUpdate(h, spec.wetRes);
  if (spec.pose) {
    h = hashString(h, spec.pose.name);
    h = hashString(h, `${spec.pose.duration.toPrecision(10)}:${spec.pose.sampleRate}:${spec.pose.boneCount}`);
    h = hashTypedArray(h, spec.pose.matrices);
    h = hashTypedArray(h, spec.pose.joints);
    h = hashTypedArray(h, spec.pose.weights);
  } else {
    h = fnv1aUpdate(h, 0);
  }
  return h.toString(16).padStart(8, '0');
}

/** Nom du fichier .dsweat dérivé uniquement des entrées figées au lancement du bake. */
export function bakedFilename(snap: BakeSnapshot): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'support';
  return `${clean(snap.sceneLabel)}-${clean(snap.preset)}-s${snap.seed}-${snap.wetRes}.dsweat`;
}
