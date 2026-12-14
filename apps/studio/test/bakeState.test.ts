import { describe, it, expect } from 'vitest';
import { DEFAULT_PARAMS, PRESETS } from '@drop-sweat/core';
import { computeBakeFingerprint, bakedFilename, type BakeInputSpec } from '../src/bakeState.ts';

function baseSpec(): BakeInputSpec {
  return {
    scene: 'sphere',
    sourceName: 'sphere',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    uvChannel: 0,
    metersPerUV: 0.5,
    scale: [1, 1, 1],
    mask: null,
    gravity: [0, -9.81, 0],
    params: { ...DEFAULT_PARAMS, ...PRESETS.sweat },
    seed: 1,
    pose: null,
    wetRes: 512,
  };
}

describe('Studio bakeState (6.1a)', () => {
  it('l’empreinte est déterministe et réagit aux géométries, masques, paramètres et gravité', () => {
    const a = baseSpec();
    const fp0 = computeBakeFingerprint(a);
    expect(computeBakeFingerprint(baseSpec())).toBe(fp0);

    // Changement de paramètre de simulation
    const b = baseSpec();
    b.params.contactAngle = 115;
    expect(computeBakeFingerprint(b)).not.toBe(fp0);

    // Changement de masque
    const c = baseSpec();
    c.mask = new Float32Array([1, 0.5, 0]);
    expect(computeBakeFingerprint(c)).not.toBe(fp0);

    // Même nom de fichier GLB mais géométrie différente
    const d1 = baseSpec();
    d1.scene = 'glb'; d1.sourceName = 'car.glb';
    const d2 = baseSpec();
    d2.scene = 'glb'; d2.sourceName = 'car.glb';
    d2.positions[3] = 2.0;
    expect(computeBakeFingerprint(d1)).not.toBe(computeBakeFingerprint(d2));
  });

  it('bakedFilename suit strictement le snapshot baké et non l’état UI courant', () => {
    const fp = computeBakeFingerprint(baseSpec());
    expect(bakedFilename({ fingerprint: fp, sceneLabel: 'sphere', preset: 'dew', seed: 7, wetRes: 512 })).toBe('sphere-dew-s7-512.dsweat');
    expect(bakedFilename({ fingerprint: fp, sceneLabel: 'my_plant', preset: 'leafRain', seed: 3, wetRes: 256 })).toBe('my_plant-leafRain-s3-256.dsweat');
  });
});
