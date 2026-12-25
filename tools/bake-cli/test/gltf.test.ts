// Lecture glTF du bake en ligne de commande (étape 4.4) : choix du support, attributs normalisés, masque,
// échantillonnage du clip sans three (LINEAR, STEP, CUBICSPLINE), atlas réécrit dans le glb.
import { describe, it, expect } from 'vitest';
import { Document, NodeIO } from '@gltf-transform/core';
import { buildProxy } from '@drop-sweat/core';
import { chooseUVChannel, metersPerUVOf, SkinPose } from '@drop-sweat/bake';
import { loadGlbScene, sampleSkinPose as sampleStudioPose } from '../../../apps/studio/src/glbScene.ts';
import { createIO, listCandidates, pickSupport, readSupport, readMask, sampleSkinPose, applyAtlas, objectGravity } from '../src/gltf.ts';

/**
 * colonne verticale de 2 × 3 sommets (x ∈ {0, 1}, y ∈ {0, 1, 2}), os 0 en bas, os 1 à y = 1. `armature` : os rangés sous un
 * nœud tourné et réduit qui n'est pas un os (export de Blender) ; `childFirst` : os enfant listé avant son parent.
 */
function column(doc: Document, interp: 'LINEAR' | 'STEP' | 'CUBICSPLINE' = 'LINEAR', rig: { armature?: boolean; childFirst?: boolean } = {}) {
  const buf = doc.createBuffer();
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 2, 0]);
  const idx = new Uint16Array([0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4]);
  const joints = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  // poids en octets normalisés (255 = 1)
  const weights = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]);
  const color = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255, 128, 0, 0, 255, 128, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  const acc = (type: 'VEC2' | 'VEC3' | 'VEC4' | 'SCALAR' | 'MAT4', a: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>, norm = false) =>
    doc.createAccessor().setType(type).setArray(a).setNormalized(norm).setBuffer(buf);
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', acc('VEC3', pos)).setIndices(acc('SCALAR', idx))
    .setAttribute('JOINTS_0', acc('VEC4', joints)).setAttribute('WEIGHTS_0', acc('VEC4', weights, true))
    .setAttribute('COLOR_0', acc('VEC4', color, true));
  const mesh = doc.createMesh('column').addPrimitive(prim);
  const j0 = doc.createNode('j0'), j1 = doc.createNode('j1').setTranslation([0, 1, 0]);
  j0.addChild(j1);
  const ibm = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]);
  const [first, second] = rig.childFirst ? [j1, j0] : [j0, j1];
  const skin = doc.createSkin('skin').addJoint(first).addJoint(second).setInverseBindMatrices(acc('MAT4', ibm));
  const holder = doc.createNode('column').setMesh(mesh).setSkin(skin);
  // décor non skinné plus grand : le support reste la colonne skinnée
  const big = doc.createPrimitive().setAttribute('POSITION', acc('VEC3', Float32Array.from({ length: 90 }, (_, i) => (i * 7919) % 13)));
  const deco = doc.createNode('deco').setMesh(doc.createMesh('deco').addPrimitive(big));
  const top = rig.armature ? doc.createNode('Armature').setTranslation([0.3, 0, -0.2]).setRotation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]).setScale([0.5, 0.5, 0.5]).addChild(j0) : j0;
  doc.createScene('s').addChild(holder).addChild(top).addChild(deco);
  // rotation de j1 autour de z, 0 → 90° en 1 s
  const h = Math.SQRT1_2;
  const times = new Float32Array([0, 1]);
  const vals = interp === 'CUBICSPLINE'
    ? new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, h, h, 0, 0, 0, 0])
    : new Float32Array([0, 0, 0, 1, 0, 0, h, h]);
  const sampler = doc.createAnimationSampler().setInput(acc('SCALAR', times)).setOutput(acc('VEC4', vals)).setInterpolation(interp);
  const ch = doc.createAnimationChannel().setTargetNode(j1).setTargetPath('rotation').setSampler(sampler);
  doc.createAnimation('bend').addSampler(sampler).addChannel(ch);
  return doc;
}

async function roundTrip(doc: Document): Promise<Document> {
  const bytes = await new NodeIO().writeBinary(doc);
  return (await createIO()).readBinary(bytes);
}

describe('bake en ligne de commande : lecture glTF', () => {
  it('support skinné choisi, attributs normalisés, masque, gravité', async () => {
    const doc = await roundTrip(column(new Document()));
    const cands = listCandidates(doc);
    expect(cands.map((c) => c.label)).toEqual(['column / column', 'deco / deco']);
    const sup = pickSupport(cands);
    expect(sup.skinned).toBe(true);
    expect(pickSupport(cands, 'deco').label).toBe('deco / deco');
    const d = readSupport(sup);
    expect(d.positions.length).toBe(18);
    expect(Array.from(d.weights!.subarray(0, 4))).toEqual([1, 0, 0, 0]);
    expect(Array.from(d.joints!.subarray(8, 12))).toEqual([1, 0, 0, 0]);
    const m = readMask(sup, 'COLOR_0.r');
    expect(m[0]).toBe(0); expect(m[2]).toBeCloseTo(128 / 255, 6); expect(m[5]).toBe(1);
    expect(() => readMask(sup, '_MASK')).toThrow(/absent/);
    expect(objectGravity(sup.node)).toEqual([0, -9.81, 0]);
  });

  it('pose : LINEAR (slerp), STEP et CUBICSPLINE sur le clip', async () => {
    for (const interp of ['LINEAR', 'STEP', 'CUBICSPLINE'] as const) {
      const doc = await roundTrip(column(new Document(), interp));
      const sup = pickSupport(listCandidates(doc));
      const d = readSupport(sup);
      const pd = sampleSkinPose(sup, d, doc.getRoot().listAnimations()[0])!;
      expect(pd.boneCount).toBe(2);
      expect(pd.matrices.length / 32).toBe(61); // ⌈1 s × 60⌉ + 1 échantillons
      const px = buildProxy({ positions: d.positions, indices: d.indices });
      const pose = new SkinPose(pd, px), out = new Float32Array(px.nVerts * 3);
      pose.sample(0.5, out);
      // sommet du haut (0, 2, 0) porté par l'os 1 : tourné autour de (0, 1, 0)
      const v = Array.from(px.proxyToSource).indexOf(4);
      const th = interp === 'STEP' ? 0 : Math.PI / 4; // CUBICSPLINE à tangentes nulles : symétrique, 45° à mi-course
      expect(out[v * 3]).toBeCloseTo(-Math.sin(th), 5);
      expect(out[v * 3 + 1]).toBeCloseTo(1 + Math.cos(th), 5);
      // sommet du bas : immobile
      const b = Array.from(px.proxyToSource).indexOf(1);
      expect([out[b * 3], out[b * 3 + 1], out[b * 3 + 2]]).toEqual([1, 0, 0]);
    }
  });

  it.each([
    ['os à la racine', {}], ['os sous une armature', { armature: true }], ['enfant listé avant son parent', { childFirst: true }],
    ['armature et enfant d\'abord', { armature: true, childFirst: true }],
  ])('pose : mêmes matrices que le squelette de three, %s', async (_n, rig) => {
    const bytes = await new NodeIO().writeBinary(column(new Document(), 'LINEAR', rig));
    const doc = await (await createIO()).readBinary(bytes);
    const sup = pickSupport(listCandidates(doc));
    const cli = sampleSkinPose(sup, readSupport(sup), doc.getRoot().listAnimations()[0])!;
    const gs = await loadGlbScene(bytes.slice().buffer, 'colonne.glb');
    expect(Array.from(sampleStudioPose(gs)!.matrices)).toEqual(Array.from(cli.matrices));
    // three joue lui-même le clip : monde(os) · inverse de liaison(os)
    const { bones, boneInverses } = (gs.mesh as typeof gs.mesh & { skeleton: { bones: (typeof gs.root)[]; boneInverses: (typeof gs.root.matrixWorld)[] } }).skeleton;
    for (const k of [0, 17, 42]) {
      gs.mixer!.setTime(k / cli.sampleRate);
      gs.root.updateMatrixWorld(true);
      bones.forEach((b, j) => {
        const want = b.matrixWorld.clone().multiply(boneInverses[j]).elements;
        for (let e = 0; e < 16; e++) expect(cli.matrices[(k * bones.length + j) * 16 + e]).toBeCloseTo(want[e], 5);
      });
    }
  });

  it('atlas généré (pas d\'UV) : glb réécrit, attributs dédoublés, atlas relu propre', async () => {
    const doc = await roundTrip(column(new Document()));
    const sup = pickSupport(listCandidates(doc));
    const d = readSupport(sup);
    const ch = chooseUVChannel({ positions: d.positions, indices: d.indices, uv0: d.uv0, uv1: d.uv1 });
    expect(ch.channel).toBe(0);
    expect(ch.atlas).not.toBeNull();
    const at = ch.atlas!;
    applyAtlas(doc, sup, at.remap, at.indices, at.uvs, 0);
    const back = await roundTrip(doc);
    const s2 = pickSupport(listCandidates(back));
    const d2 = readSupport(s2);
    expect(d2.positions.length / 3).toBe(at.remap.length);
    expect(Array.from(d2.uv0!)).toEqual(Array.from(at.uvs));
    for (let v = 0; v < at.remap.length; v++) expect(d2.joints![v * 4]).toBe(d.joints![at.remap[v] * 4]);
    expect(readMask(s2, 'COLOR_0.r')[at.remap.length - 1]).toBe(readMask(sup, 'COLOR_0.r')[at.remap[at.remap.length - 1]]);
    // relu : les UV du fichier servent telles quelles
    const ch2 = chooseUVChannel({ positions: d2.positions, indices: d2.indices, uv0: d2.uv0, uv1: d2.uv1 });
    expect(ch2.atlas).toBeNull();
    expect(ch2.channel).toBe(0);
    expect(s2.prim.listTargets().length).toBe(0);
  });

  it('support : la plus grande aire, pas le plus grand nombre de sommets', async () => {
    const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene('s');
    const add = (name: string, pos: number[]) => {
      const p = doc.createPrimitive().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buf));
      scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(p)));
    };
    // « bouche » : 300 petits triangles de 1 cm ; « peau » : 2 triangles de 20 cm
    const small: number[] = [];
    for (let i = 0; i < 300; i++) small.push(0, 0, i * 1e-3, 0.01, 0, i * 1e-3, 0, 0.01, i * 1e-3);
    add('bouche', small);
    add('peau', [0, 0, 0, 0.2, 0, 0, 0, 0.2, 0, 0.2, 0, 0, 0.2, 0.2, 0, 0, 0.2, 0]);
    const cands = listCandidates(await roundTrip(doc));
    expect(cands[0].vertices).toBeGreaterThan(cands[1].vertices);
    expect(pickSupport(cands).label).toBe('peau / peau');
    expect(cands[1].area).toBeCloseTo(0.04, 6);
  });

  it('mètres par unité d\'UV : carré de 2 m sur [0, 1]²', () => {
    const P = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]), U = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
    expect(metersPerUVOf(P, [0, 1, 3, 0, 3, 2], U)).toBeCloseTo(2, 12);
  });
});
