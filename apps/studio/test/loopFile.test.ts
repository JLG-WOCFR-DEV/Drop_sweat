import { describe, it, expect } from 'vitest';
import { kindOfFile, supportMismatch } from '../src/loopFile.ts';

describe('fichier déposé dans le Studio', () => {
  it('reconnaît modèle, boucle et reste, sans tenir compte de la casse', () => {
    expect(['a.GLB', 'b.gltf', 'c.dsweat', 'c.dsweat.png', 'd', 'glb'].map(kindOfFile)).toEqual(['model', 'model', 'loop', 'unknown', 'unknown', 'unknown']);
  });
  it('reconnaît un projet, même renommé par Chrome', () => {
    expect(['a.dsproj.json', 'a.dsproj (2).json', 'A.DSPROJ', 'a.json'].map(kindOfFile)).toEqual(['project', 'project', 'project', 'unknown']);
  });
  const mesh = (min: number[], max: number[]) => ({ nVerts: 3, nTris: 1, hash: 0, bboxMin: min, bboxMax: max });
  it('accepte le même support, à la soudure près', () => {
    expect(supportMismatch(mesh([0, 0, 0], [1, 2, 0.5]), [0.001, 0, 0], [1, 2.002, 0.5])).toBeNull();
  });
  it('dit les deux tailles quand elles diffèrent, et le décalage quand elles sont égales', () => {
    expect(supportMismatch(mesh([0, 0, 0], [1, 1, 1]), [0, 0, 0], [0.12, 0.3, 0.12])).toMatch(/100 × 100 × 100 cm.*12 × 30 × 12 cm/);
    expect(supportMismatch(mesh([0, 0, 0], [1, 1, 1]), [5, 0, 0], [6, 1, 1])).toMatch(/placé autrement.*500 cm/);
  });
});
