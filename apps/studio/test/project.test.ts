import { describe, it, expect } from 'vitest';
import { DEFAULT_PARAMS, PRESETS } from '@drop-sweat/core';
import { checkProject, parseProject, serializeProject, type StudioProject } from '../src/project.ts';

const N = 5000;
function sample(): StudioProject {
  return {
    app: { commit: 'abc1234', three: '187' },
    model: { source: 'glb', name: 'corniche.glb', sha256: 'aa', bytes: 541464, clip: 'Marche', animate: true, tilt: 75, proxy: { vertices: N, triangles: 9000, hash: '1f' } },
    sim: { preset: 'storm', params: { ...DEFAULT_PARAMS, ...PRESETS.storm, seed: 7, growthRate: 1 / 3e9, wind: [0.1, 0, 1 / 3] }, wetRes: 2048 },
    // valeurs de pinceau : aucune n'est un multiple de 1/255
    mask: Float32Array.from({ length: N }, (_, i) => (i % 97) / 96.7),
    aspect: { porosity: 0.85, absorb: 1 / 3 },
    ambience: { support: 'limestone', intensity: 0.7, dryness: 0, frost: 0.2, frostRate: -0.05 },
    view: { camera: { position: [0.1, 0.2, 1 / 3], target: [0, 0, 0] }, light: [0.4, 0.8, 0.5], game: { distance: 2, fov: 90, width: 2560, renderScale: 67 } },
    bake: { fingerprint: 'deadbeef', filename: 'corniche-storm-s7-2048.dsweat', sha256: 'bb' },
  };
}
/** projet enregistré, modifié à la main */
function edited(change: (o: any) => void): string {
  const o = JSON.parse(serializeProject(sample()));
  change(o);
  return JSON.stringify(o);
}

describe('projet du Studio (6.6a)', () => {
  it('aller-retour identique, masque et paramètres au bit près', () => {
    const p = sample(), text = serializeProject(p), back = parseProject(text);
    expect(back).toEqual(p);
    expect(serializeProject(back)).toBe(text);
    expect(parseProject(serializeProject({ ...p, mask: null })).mask).toBeNull();
  });
  it('refuse un fichier tronqué, étranger, d\'une autre version ou abîmé, avec un message', () => {
    const text = serializeProject(sample());
    expect(() => parseProject(text.slice(0, text.length >> 1))).toThrow(/tronqué/);
    expect(() => parseProject('{"a":1}')).toThrow(/pas un projet/);
    expect(() => parseProject('null')).toThrow(/pas un projet/);
    expect(() => parseProject(edited((o) => { o.version = 2; }))).toThrow(/version de projet 2/);
    expect(() => parseProject(edited((o) => { o.model.proxy.vertices = N + 1; }))).toThrow(/masque/);
    expect(() => parseProject(edited((o) => { o.mask.data = btoa('\0\0\xc0\x7f'.repeat(N)); }))).toThrow(/hors de 0..1/);
    expect(() => parseProject(edited((o) => { o.sim.params.maxDrops = 1e12; }))).toThrow(/maxDrops/);
    expect(() => parseProject(edited((o) => { o.sim.params.dryTime = '8'; }))).toThrow(/dryTime/);
    expect(() => parseProject(edited((o) => { delete o.view; }))).toThrow(/view/);
  });
  it('un paramètre ajouté depuis l\'enregistrement prend sa valeur par défaut', () => {
    expect(parseProject(edited((o) => { delete o.sim.params.mergeBlend; })).sim.params.mergeBlend).toBe(DEFAULT_PARAMS.mergeBlend);
  });
  it('modèle absent, homonyme ou au maillage différent : à relier ou refusé', () => {
    const p = sample(), { proxy } = p.model;
    expect(checkProject(p, null)).toBe('relier');
    expect(checkProject(p, { sha256: 'zz' })).toBe('différent');
    expect(checkProject(p, { sha256: 'aa' })).toBe('ok');
    expect(checkProject(p, { sha256: 'aa', proxy })).toBe('ok');
    expect(checkProject(p, { sha256: 'aa', proxy: { ...proxy, hash: '20' } })).toBe('différent');
  });
});
