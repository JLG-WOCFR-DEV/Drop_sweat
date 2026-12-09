/**
 * Lecture d'un glTF pour le bake en ligne de commande (étape 4.4), sans three : `@gltf-transform/core`, extensions
 * officielles et décodeur Draco. Les règles sont celles de la scène glb du Studio, pour qu'un même fichier donne le
 * même bake dans les deux outils :
 * - support : primitive skinnée d'abord, puis la plus grande aire (ordre de parcours de la scène, comme `traverse`) ;
 * - géométrie dans le repère du maillage, gravité monde (0, −9,81, 0) ramenée dans ce repère par la rotation monde du
 *   nœud ;
 * - pose : matrices d'os `monde(os) · inverse de liaison(os)` (liaison à l'identité, comme le GLTFLoader de three),
 *   échantillonnées sur le clip à 60 Hz au moins, interpolations STEP, LINEAR (slerp des rotations) et CUBICSPLINE.
 */
import { NodeIO, MathUtils, VertexLayout, type Document, type Node, type Primitive, type Accessor, type Animation } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { sampleClipPose, surfaceArea, supportScore, type SkinPoseData, type SkinRig, type ClipTrack } from '@drop-sweat/bake';

export async function createIO(): Promise<NodeIO> {
  // attributs écrits séparés (un tableau par attribut), comme les exporteurs courants
  return new NodeIO().setVertexLayout(VertexLayout.SEPARATE).registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
  });
}

export interface Candidate {
  node: Node;
  prim: Primitive;
  /** nom affichable : nœud / maillage / primitive */
  label: string;
  skinned: boolean;
  /** aire de la surface (m²) */
  area: number;
  vertices: number;
  triangles: number;
}

/** Primitives triangulées de la scène par défaut, dans l'ordre de parcours (nœud, puis ses enfants). */
export function listCandidates(doc: Document): Candidate[] {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const out: Candidate[] = [];
  const visit = (n: Node) => {
    const mesh = n.getMesh();
    if (mesh) mesh.listPrimitives().forEach((p, i) => {
      if (p.getMode() !== 4) return; // TRIANGLES seulement (lignes, points : pas de surface)
      const pos = p.getAttribute('POSITION');
      if (!pos) return;
      const idx = p.getIndices();
      const prims = mesh.listPrimitives().length;
      out.push({
        node: n, prim: p, skinned: n.getSkin() !== null, vertices: pos.getCount(),
        area: surfaceArea(readFloat(pos), idx ? idx.getArray()! : undefined),
        triangles: Math.floor((idx ? idx.getCount() : pos.getCount()) / 3),
        label: `${n.getName() || '(nœud)'} / ${mesh.getName() || '(maillage)'}${prims > 1 ? ` #${i}` : ''}`,
      });
    });
    for (const c of n.listChildren()) visit(c);
  };
  for (const n of scene?.listChildren() ?? []) visit(n);
  return out;
}

/** Règle du Studio : primitive skinnée d'abord, puis la plus grande aire (première en cas d'égalité). */
export function pickSupport(cands: Candidate[], name?: string): Candidate {
  if (name) {
    const c = cands.find((k) => k.label === name || k.node.getName() === name || k.prim.getName() === name || k.label.split(' / ')[1]?.replace(/ #\d+$/, '') === name);
    if (!c) throw new Error(`maillage « ${name} » introuvable ; candidats : ${cands.map((k) => k.label).join(' ; ')}`);
    return c;
  }
  let best: Candidate | null = null, score = -1;
  for (const c of cands) {
    const s = supportScore(c.area, c.skinned);
    if (s > score) { score = s; best = c; }
  }
  if (!best) throw new Error('aucun maillage triangulé dans la scène');
  return best;
}

/** Valeurs d'un accesseur en flottants (entiers normalisés ramenés dans [0, 1] ou [−1, 1]). */
export function readFloat(a: Accessor): Float32Array {
  const n = a.getCount(), k = a.getElementSize(), out = new Float32Array(n * k), e: number[] = [];
  for (let i = 0; i < n; i++) { a.getElement(i, e); for (let j = 0; j < k; j++) out[i * k + j] = e[j]; }
  return out;
}

export interface SupportData {
  positions: Float32Array;
  indices: Uint32Array | undefined;
  uv0: Float32Array | null;
  uv1: Float32Array | null;
  /** influences d'os (JOINTS_0, WEIGHTS_0) ; null si la primitive n'est pas skinnée */
  joints: Uint16Array | null;
  weights: Float32Array | null;
}

export function readSupport(c: Candidate): SupportData {
  const p = c.prim;
  const attr = (s: string) => { const a = p.getAttribute(s); return a ? readFloat(a) : null; };
  const idx = p.getIndices();
  const ja = p.getAttribute('JOINTS_0'), wa = p.getAttribute('WEIGHTS_0');
  let joints: Uint16Array | null = null;
  if (c.skinned && ja && wa) {
    const n = ja.getCount(), e: number[] = [];
    joints = new Uint16Array(n * 4);
    for (let i = 0; i < n; i++) { ja.getElement(i, e); for (let j = 0; j < 4; j++) joints[i * 4 + j] = e[j]; }
  }
  return {
    positions: attr('POSITION')!,
    indices: idx ? Uint32Array.from(idx.getArray()!) : undefined,
    uv0: attr('TEXCOORD_0'), uv1: attr('TEXCOORD_1'),
    joints, weights: joints && wa ? readFloat(wa) : null,
  };
}

/** Masque d'émission par sommet lu dans un attribut (`COLOR_0`, `_MASK`…), composante `r|g|b|a` (défaut : r). */
export function readMask(c: Candidate, spec: string): Float32Array {
  const [sem, comp = 'r'] = spec.split('.');
  const a = c.prim.getAttribute(sem);
  if (!a) throw new Error(`attribut de masque ${sem} absent de la primitive (attributs : ${c.prim.listSemantics().join(', ')})`);
  const k = 'rgba'.indexOf(comp), size = a.getElementSize();
  if (k < 0 || k >= size) throw new Error(`composante ${comp} hors de ${sem} (${size} composantes)`);
  const n = a.getCount(), out = new Float32Array(n), e: number[] = [];
  for (let i = 0; i < n; i++) { a.getElement(i, e); out[i] = Math.min(1, Math.max(0, e[k])); }
  return out;
}

/** Rotation monde du nœud et échelle (le solveur travaille en mètres dans le repère du maillage). */
export function nodeFrame(n: Node): { rotation: number[]; scale: number[] } {
  const r = [0, 0, 0, 1], s = [1, 1, 1];
  MathUtils.decompose(n.getWorldMatrix(), [0, 0, 0], r as never, s as never);
  return { rotation: r, scale: s };
}

/** Gravité monde (0, −9,81, 0) dans le repère du nœud : rotation inverse (formule de `Vector3.applyQuaternion`). */
export function objectGravity(n: Node): [number, number, number] {
  const [x, y, z, w] = nodeFrame(n).rotation;
  const l = Math.hypot(x, y, z, w) || 1;
  const qx = -x / l, qy = -y / l, qz = -z / l, qw = w / l;
  const vx = 0, vy = -9.81, vz = 0;
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + qy * tz - qz * ty, vy + qw * ty + qz * tx - qx * tz, vz + qw * tz + qx * ty - qy * tx];
}

// ------------------------------------------------------------------------------------------ échantillonnage du clip
/** Durée du clip : dernière clé de toutes ses pistes (poids de morphose compris, comme `AnimationClip` de three). */
export function clipDuration(anim: Animation): number {
  let d = 0;
  for (const s of anim.listSamplers()) { const inp = s.getInput(); if (inp && inp.getCount()) d = Math.max(d, inp.getScalar(inp.getCount() - 1)); }
  return d;
}

/**
 * Matrices d'os du clip `anim` pour la peau du nœud `c.node` (`sampleClipPose` de @drop-sweat/bake, le même calcul
 * que le Studio) ; `data` : influences par sommet source (après dédoublement éventuel).
 */
export function sampleSkinPose(c: Candidate, data: Pick<SupportData, 'joints' | 'weights'>, anim: Animation, rate = 60): SkinPoseData | null {
  const skin = c.node.getSkin();
  if (!skin || !data.joints || !data.weights) return null;
  const nodes: Node[] = [], index = new Map<Node, number>();
  const add = (n: Node): number => {
    const known = index.get(n);
    if (known !== undefined) return known;
    const p = n.getParentNode();
    const parent = p ? add(p) : -1;
    index.set(n, nodes.length);
    nodes.push(n);
    rig.nodes.push({ parent, translation: n.getTranslation(), rotation: n.getRotation(), scale: n.getScale() });
    return nodes.length - 1;
  };
  const rig: SkinRig = { nodes: [], joints: [], inverseBindMatrices: null };
  rig.joints = skin.listJoints().map(add);
  const ibm = skin.getInverseBindMatrices();
  rig.inverseBindMatrices = ibm ? readFloat(ibm) : null;
  const tracks: ClipTrack[] = [];
  for (const ch of anim.listChannels()) {
    const node = ch.getTargetNode(), path = ch.getTargetPath(), s = ch.getSampler();
    if (!node || !s || (path !== 'translation' && path !== 'rotation' && path !== 'scale')) continue; // poids de morphose : ignorés
    const inp = s.getInput(), outp = s.getOutput();
    if (!inp || !outp) continue;
    tracks.push({ node: add(node), path, times: readFloat(inp), values: readFloat(outp), interpolation: s.getInterpolation() });
  }
  return sampleClipPose(rig, tracks, { name: anim.getName() || 'clip', duration: clipDuration(anim), joints: data.joints, weights: data.weights, rate });
}

// --------------------------------------------------------------------------------------------- glb avec l'atlas
/**
 * Primitive dédoublée aux coutures de l'atlas (`remap` : sommet source de chaque nouveau sommet) : tous les attributs
 * et cibles de morphose suivent, l'atlas est écrit dans TEXCOORD_<canal>. Les accesseurs d'origine restent en place
 * s'ils servent ailleurs. La compression Draco est retirée (le fichier est réécrit sans compression).
 */
export function applyAtlas(doc: Document, c: Candidate, remap: Uint32Array, indices: Uint32Array, uvs: Float32Array, channel: 0 | 1): void {
  const root = doc.getRoot();
  const buffer = root.listBuffers()[0] ?? doc.createBuffer();
  const remapped = (a: Accessor): Accessor => {
    const src = a.getArray()!, k = a.getElementSize();
    const out = new (src.constructor as new (n: number) => typeof src)(remap.length * k);
    for (let v = 0; v < remap.length; v++) for (let j = 0; j < k; j++) out[v * k + j] = src[remap[v] * k + j];
    return doc.createAccessor(a.getName()).setType(a.getType()).setArray(out).setNormalized(a.getNormalized()).setBuffer(buffer);
  };
  const old = new Set<Accessor>();
  const p = c.prim;
  for (const sem of p.listSemantics()) { const a = p.getAttribute(sem)!; old.add(a); p.setAttribute(sem, remapped(a)); }
  for (const tg of p.listTargets()) for (const sem of tg.listSemantics()) { const a = tg.getAttribute(sem)!; old.add(a); tg.setAttribute(sem, remapped(a)); }
  const oi = p.getIndices();
  if (oi) old.add(oi);
  const small = remap.length <= 65535;
  p.setIndices(doc.createAccessor('indices').setType('SCALAR').setArray(small ? Uint16Array.from(indices) : Uint32Array.from(indices)).setBuffer(buffer));
  p.setAttribute(`TEXCOORD_${channel}`, doc.createAccessor('dropSweatAtlas').setType('VEC2').setArray(Float32Array.from(uvs)).setBuffer(buffer));
  // accesseurs devenus orphelins (seule la racine les référence encore)
  for (const a of old) if (a.listParents().every((q) => q === root)) a.dispose();
  for (const e of root.listExtensionsUsed()) if (e.extensionName === 'KHR_draco_mesh_compression') e.dispose();
}
