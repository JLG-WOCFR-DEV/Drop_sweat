import { describe, it, expect } from 'vitest';
import { DEFAULT_PARAMS, PRESETS, PRESET_NAMES } from '@drop-sweat/core';
import { PARAM_GROUPS, LOOP_CONTROL, PRESET_LABELS, displayProxy, fromDisplay, toDisplay } from '../src/controls.ts';
import { describeView, distanceForScale, dropDiameters, levelAt, pxPerMm } from '../src/screenSize.ts';
import { actionOf, HELP } from '../src/shortcuts.ts';

const controls = [...PARAM_GROUPS.flatMap((g) => g.controls), LOOP_CONTROL];
const presets = PRESET_NAMES.map((name) => ({ name, p: { ...DEFAULT_PARAMS, ...PRESETS[name] } }));

describe('réglages du solveur dans le panneau', () => {
  it('chaque preset tient dans les bornes et se lit à 5 % près avec deux ou trois décimales', () => {
    const bad: string[] = [];
    for (const { name, p } of presets) for (const c of controls) {
      const v = toDisplay(c, p[c.key]);
      if (v < c.min || (c.max !== undefined && v > c.max)) bad.push(`${name}.${c.key} = ${v} hors de [${c.min} ; ${c.max}]`);
      // Tweakpane affiche autant de décimales que le pas en demande
      const digits = c.step ? (String(c.step).split('.')[1] ?? '').length : 2;
      if (v !== 0 && Math.abs(Number(v.toFixed(digits)) - v) > 0.05 * Math.abs(v)) bad.push(`${name}.${c.key} = ${v} affiché ${v.toFixed(digits)}`);
    }
    expect(bad).toEqual([]);
  });

  it('remettre un curseur à sa valeur redonne le même nombre au bit près (bake de nouveau « prêt »)', () => {
    for (const { p } of presets) for (const c of controls) expect(fromDisplay(c, toDisplay(c, p[c.key]))).toBe(p[c.key]);
  });

  it('l\'objet lié au panneau écrit dans les paramètres du solveur, dans leurs unités', () => {
    const p = { ...DEFAULT_PARAMS }, d = displayProxy(p, controls);
    expect(d.filmThickness).toBe(8);
    d.filmThickness = 12.5; expect(p.filmThickness).toBe(1.25e-5);
    Object.assign(p, PRESETS.dew); expect(d.growthRate).toBe(0.025);
  });

  it('noms lisibles, uniques, courts, sans doublon de réglage', () => {
    expect(new Set(controls.map((c) => c.key)).size).toBe(controls.length);
    expect(new Set(controls.map((c) => c.label)).size).toBe(controls.length);
    for (const n of PRESET_NAMES) expect(PRESET_LABELS[n], n).toBeTruthy();
  });
});

describe('taille à l\'écran du jeu', () => {
  const view = { distance: 1, fov: 90, width: 2000, renderScale: 100 };
  it('même mesure qu\'Unreal : 90° à 1 m, la moitié de l\'écran couvre 1 m', () => {
    expect(pxPerMm(view)).toBeCloseTo(1, 9);
    expect(pxPerMm({ ...view, distance: 2 })).toBeCloseTo(0.5, 9);
  });
  it('la caméra du Studio placée à cette distance montre la même échelle', () => {
    const d = distanceForScale(0.7, 35, 720);
    expect(720 / (2 * d * Math.tan((35 * Math.PI) / 360)) * 1e-3).toBeCloseTo(0.7, 9);
  });
  it('niveaux aux seuils par défaut des deux moteurs, et verdict cohérent', () => {
    expect([5, 2, 0.4].map(levelAt)).toEqual([0, 1, 2]);
    const drops = dropDiameters(new Float32Array([0, 0, 0, 0.001, 0, 0, 0, 0.002, 0, 0, 0, 0.0015]), 3)!;
    expect(drops.median).toBeCloseTo(3, 5); expect(drops.max).toBeCloseTo(4, 5);
    expect(describeView({ ...view, distance: 10 }, drops)).toContain('non dessinées');
    expect(describeView({ ...view, distance: 0.1 }, drops)).toContain('forme des gouttes visible');
    expect(dropDiameters(new Float32Array(0), 0)).toBeNull();
  });
});

describe('raccourcis', () => {
  const k = (key: string, o = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false, ...o });
  it('jamais pendant une saisie ni avec une touche du navigateur', () => {
    expect(actionOf(k(' '), 'none')).toBe('play');
    expect(actionOf(k('B'), 'none')).toBe('bake');
    expect(actionOf(k('b'), 'field')).toBeNull();
    expect(actionOf(k(' '), 'button')).toBeNull();
    expect(actionOf(k('?'), 'button')).toBe('help');
    expect(actionOf(k('r', { ctrlKey: true }), 'none')).toBeNull();
    expect(actionOf(k('b', { repeat: true }), 'none')).toBeNull();
    expect(actionOf(k('+', { repeat: true }), 'none')).toBe('larger');
    expect(actionOf(k('D'), 'none')).toBe('diagnostic');
    expect(actionOf(k('d'), 'field')).toBeNull();
    expect(actionOf(k('d', { ctrlKey: true }), 'none')).toBeNull();
    expect(HELP.map(([key]) => key)).toContain('D');
    expect(['z', 'Z', 'y'].map((c) => actionOf(k(c, { ctrlKey: true, shiftKey: c === 'Z', repeat: true }), 'none'))).toEqual(['undo', 'redo', 'redo']);
    expect(actionOf(k('z', { ctrlKey: true }), 'field')).toBeNull();
    expect(actionOf(k('s', { ctrlKey: true }), 'field')).toBe('save');
    expect(actionOf(k('S', { ctrlKey: true, repeat: true }), 'none')).toBeNull();
    expect(actionOf(k('s', { ctrlKey: true, altKey: true }), 'none')).toBeNull();
  });
});
