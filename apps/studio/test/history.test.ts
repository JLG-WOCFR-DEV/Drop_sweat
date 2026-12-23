import { describe, it, expect } from 'vitest';
import { DEFAULT_PARAMS, PRESETS, PRESET_NAMES } from '@drop-sweat/core';
import { computeBakeFingerprint } from '../src/bakeState.ts';
import { diffMask, History, TrackedSettings, type Patch } from '../src/history.ts';

/** état du Studio réduit à ce que l'historique suit, et ses gestes */
function studio(max?: number) {
  const state = { preset: 'sweat', frost: 0 }, params = structuredClone({ ...DEFAULT_PARAMS }), aspect = { porosity: 0.1 }, mask = new Float32Array(300).fill(1);
  const history = new History(max);
  const settings = new TrackedSettings({ state, params, aspect }, ['state.preset', 'state.frost', ...Object.keys(params).map((k) => `params.${k}`), 'aspect.porosity']);
  const record = (label: string, p: Patch | null, key: string | null = null, open = false, now = 0) => {
    if (p) history.push({ label, bytes: 100, undo: () => settings.write(p.before), redo: () => settings.write(p.after) }, key, open, now);
  };
  return {
    state, params, aspect, mask, history, settings, record,
    paint: (edit: () => void) => {
      const old = mask.slice(); edit(); const d = diffMask(old, mask);
      if (d) history.push({ label: 'masque', bytes: d.bytes, undo: () => d.at.forEach((v, i) => { mask[v] = d.before[i]; }), redo: () => d.at.forEach((v, i) => { mask[v] = d.after[i]; }) });
    },
    print: () => JSON.stringify([state, aspect, params]) + computeBakeFingerprint({ positions: new Float32Array(3), indices: null, uvs: null, uvChannel: 0, metersPerUV: 1, scale: [1, 1, 1], mask, gravity: [0, -9.81, 0], params, pose: null, wetRes: 1024 }),
  };
}

describe('annuler et rétablir (6.6b)', () => {
  it('200 gestes au hasard, tout annuler puis tout rétablir : même état, même empreinte', () => {
    let h = 12345;
    const rnd = () => (h = (h * 16807) % 2147483647) / 2147483647, s = studio();
    const prints = [s.print()];
    while (s.history.size < 200) {
      const kind = Math.floor(rnd() * 5);
      if (kind === 0) { s.state.preset = PRESET_NAMES[Math.floor(rnd() * PRESET_NAMES.length)]; Object.assign(s.params, DEFAULT_PARAMS, PRESETS[s.state.preset]); s.record('ambiance', s.settings.changes()); }
      else if (kind === 1) { s.params.growthRate = rnd() * 1e-9; s.record('débit', s.settings.changes()); }
      else if (kind === 2) { s.params.wind = [rnd(), 0, rnd()]; s.aspect.porosity = rnd(); s.record('deux champs', s.settings.changes()); }
      else if (kind === 3) s.paint(() => { const a = Math.floor(rnd() * 250); for (let v = a; v < a + 50; v++) s.mask[v] *= rnd(); });
      else s.paint(() => { for (let v = 0; v < 300; v++) s.mask[v] = 1 - s.mask[v]; });
      if (s.history.size === prints.length) prints.push(s.print());
    }
    // chaque état intermédiaire est retrouvé, pas seulement les deux bouts
    for (let i = 199; i >= 0; i--) { s.history.undo(); expect(s.print()).toBe(prints[i]); }
    expect(s.history.undo()).toBeNull();
    for (let i = 1; i <= 200; i++) { s.history.redo(); expect(s.print()).toBe(prints[i]); }
    expect(s.history.redo()).toBeNull();
  });
  it('un curseur glissé fait une entrée, même avec une pause ; deux gestes éloignés en font deux', () => {
    const s = studio(), slide = (v: number, open: boolean, now: number) => { s.aspect.porosity = v; s.record('porosité', s.settings.changes(), 'aspect.porosity', open, now); };
    slide(0.2, true, 0); slide(0.3, true, 5000); slide(0.4, false, 5010); slide(0.45, false, 5200);
    expect(s.history.size).toBe(1);
    slide(0.6, false, 6000);
    expect(s.history.size).toBe(2);
    s.history.undo(); expect(s.aspect.porosity).toBe(0.45);
    s.history.undo(); expect(s.aspect.porosity).toBe(0.1);
    s.history.redo(); expect(s.aspect.porosity).toBe(0.45);
    // un geste après un rétablissement ne s'ajoute pas au geste rétabli, et efface la suite
    slide(0.5, false, 5201);
    expect([s.history.size, s.history.next.redo]).toEqual([2, null]);
  });
  it('limites : les plus vieux partent, le dernier geste reste ; un champ qui bouge seul n\'est pas enregistré', () => {
    const cmd = (label: string, bytes: number) => ({ label, bytes, undo() {}, redo() {} }), h = new History(3, 100);
    for (const n of ['a', 'b', 'c', 'd']) h.push(cmd(n, 10));
    expect(h.size).toBe(3);
    h.push(cmd('gros', 500));
    expect([h.size, h.next.undo]).toEqual([1, 'gros']);
    const s = studio();
    s.state.frost = 0.4;
    expect(s.settings.changes('state.frost')).toBeNull();
    s.state.frost = 0.5;
    expect(s.settings.changes()).toEqual({ before: { 'state.frost': 0.4 }, after: { 'state.frost': 0.5 } });
  });
});
