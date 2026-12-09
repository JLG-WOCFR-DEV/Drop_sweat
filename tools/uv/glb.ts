// Lecture minimale d'un GLB (outils Node, sans three) : premières primitives triangulées, positions, indices, UV,
// avec les transformations de nœuds appliquées ou non. Accesseurs simples (pas de sparse), types numériques glTF.
import { readFileSync } from 'node:fs';

export interface GlbMesh { name: string; positions: Float32Array; indices: Uint32Array; uvs: Float32Array | null; uv1: Float32Array | null }

const COMP: Record<number, { size: number; read: (dv: DataView, o: number) => number; norm: number }> = {
  5120: { size: 1, read: (d, o) => d.getInt8(o), norm: 127 },
  5121: { size: 1, read: (d, o) => d.getUint8(o), norm: 255 },
  5122: { size: 2, read: (d, o) => d.getInt16(o, true), norm: 32767 },
  5123: { size: 2, read: (d, o) => d.getUint16(o, true), norm: 65535 },
  5125: { size: 4, read: (d, o) => d.getUint32(o, true), norm: 1 },
  5126: { size: 4, read: (d, o) => d.getFloat32(o, true), norm: 1 },
};
const NCOMP: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export function readGlb(path: string): { json: any; meshes: GlbMesh[] } {
  const buf = readFileSync(path);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error(`${path} : pas un GLB`);
  const jl = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jl)));
  if ((json.extensionsRequired ?? []).includes('KHR_draco_mesh_compression')) throw new Error(`${path} : compression Draco non prise en charge (décompresser d'abord, par exemple gltf-transform copy)`);
  const binStart = 20 + jl + 8;
  const accessor = (i: number): Float64Array => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const c = COMP[a.componentType], n = NCOMP[a.type];
    const stride = bv.byteStride || c.size * n;
    const base = binStart + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const out = new Float64Array(a.count * n);
    for (let k = 0; k < a.count; k++) for (let j = 0; j < n; j++) {
      const v = c.read(dv, base + k * stride + j * c.size);
      out[k * n + j] = a.normalized ? Math.max(v / c.norm, -1) : v;
    }
    return out;
  };
  const meshes: GlbMesh[] = [];
  for (const m of json.meshes ?? []) for (const p of m.primitives) {
    if ((p.mode ?? 4) !== 4) continue;
    const pos = accessor(p.attributes.POSITION);
    const idx = p.indices !== undefined ? accessor(p.indices) : Float64Array.from({ length: pos.length / 3 }, (_, i) => i);
    meshes.push({
      name: m.name ?? '', positions: Float32Array.from(pos), indices: Uint32Array.from(idx),
      uvs: p.attributes.TEXCOORD_0 !== undefined ? Float32Array.from(accessor(p.attributes.TEXCOORD_0)) : null,
      uv1: p.attributes.TEXCOORD_1 !== undefined ? Float32Array.from(accessor(p.attributes.TEXCOORD_1)) : null,
    });
  }
  return { json, meshes };
}
