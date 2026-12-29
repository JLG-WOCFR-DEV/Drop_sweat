// Réglages du solveur tels que le panneau les montre : nom français, unité lisible, bornes. Le solveur garde ses unités
// (m, m³/s, m/s) ; la conversion ne se fait qu'ici. Tous demandent un nouveau bake, contrairement aux réglages d'aspect.
import type { DropParams } from '@drop-sweat/core';

export type NumericParam = { [K in keyof DropParams]: DropParams[K] extends number ? K : never }[keyof DropParams];

export interface ParamControl {
  key: NumericParam;
  label: string;
  /** valeur affichée = valeur du solveur × scale */
  scale: number;
  /** bornes et pas du curseur, en valeur affichée ; sans `max`, simple champ de saisie */
  min: number;
  max?: number;
  step?: number;
  /** le solveur live doit repartir de zéro */
  rebuild?: boolean;
}
export interface ParamGroup { title: string; controls: ParamControl[] }

export const PARAM_GROUPS: ParamGroup[] = [
  { title: 'Émission', controls: [
    { key: 'siteDensity', label: 'pores (/cm²)', scale: 1e-4, min: 0.1, max: 15, step: 0.05, rebuild: true },
    { key: 'growthRate', label: 'débit (mm³/s)', scale: 1e9, min: 0.01, max: 5, step: 0.005 },
    { key: 'rainRate', label: 'pluie (mm/h)', scale: 1, min: 0, max: 120, step: 1, rebuild: true },
  ] },
  { title: 'Glisse', controls: [
    { key: 'pinRadius', label: 'départ (mm)', scale: 1, min: 0.5, max: 4, step: 0.05 },
    { key: 'wetPinScale', label: 'accroche mouillé', scale: 1, min: 0.05, max: 1, step: 0.01 },
    { key: 'mobility', label: 'vitesse (m/s)', scale: 1, min: 0.01, max: 0.6, step: 0.01 },
    { key: 'wanderAmp', label: 'force méandres', scale: 1, min: 0, max: 1.5, step: 0.01 },
    { key: 'wanderFreq', label: 'méandres (/m)', scale: 1, min: 10, max: 400, step: 1 },
    { key: 'wanderSlowAmp', label: 'méandres lents', scale: 1, min: 0, max: 2, step: 0.01 },
    { key: 'wanderSlowFreq', label: 'onde lente (/m)', scale: 1, min: 5, max: 80, step: 1 },
    { key: 'wetAttract', label: 'suit les traces', scale: 1, min: 0, max: 3, step: 0.05 },
  ] },
  { title: 'Traînées', controls: [
    { key: 'filmThickness', label: 'film (µm)', scale: 1e6, min: 0, max: 50, step: 0.5 },
    { key: 'trailWidth', label: 'largeur (× goutte)', scale: 1, min: 0.2, max: 1.2, step: 0.01 },
    { key: 'dryTime', label: 'séchage (s)', scale: 1, min: 0.5, step: 0.5 },
    { key: 'beadFraction', label: 'perles laissées', scale: 1, min: 0, max: 1, step: 0.01 },
    { key: 'evaporation', label: 'évapore (µm/s)', scale: 1e6, min: 0, max: 50, step: 0.5 },
  ] },
  { title: 'Surplombs', controls: [
    { key: 'hangRadius', label: 'pendante (mm)', scale: 1, min: 1, max: 5, step: 0.05 },
    { key: 'detachFraction', label: 'part qui tombe', scale: 1, min: 0.1, max: 1, step: 0.01 },
    { key: 'edgeAngle', label: 'arête dès (°)', scale: 1, min: 10, max: 120, step: 1 },
    { key: 'edgeEscapeSpeed', label: 'saut (m/s)', scale: 1, min: 0, max: 1, step: 0.01 },
  ] },
  { title: 'Forme', controls: [
    { key: 'contactAngle', label: 'contact (°)', scale: 1, min: 20, max: 140, step: 1 },
  ] },
];

export const LOOP_CONTROL: ParamControl = { key: 'loopDuration', label: 'boucle (s)', scale: 1, min: 2, max: 60, step: 1, rebuild: true };

export const toDisplay = (c: ParamControl, v: number): number => Number((v * c.scale).toPrecision(9));
/** 12 chiffres : remettre un curseur à sa valeur d'origine redonne le même nombre, donc le même bake */
export const fromDisplay = (c: ParamControl, v: number): number => Number((v / c.scale).toPrecision(12));

/** Objet lié au panneau : lit et écrit `params` dans les unités affichées. */
export function displayProxy(params: DropParams, controls: ParamControl[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of controls) {
    Object.defineProperty(out, c.key, {
      enumerable: true,
      get: () => toDisplay(c, params[c.key]),
      set: (v: number) => { params[c.key] = fromDisplay(c, v); },
    });
  }
  return out;
}

/** noms du solveur (fichiers, ligne de commande) → noms du panneau */
export const PRESET_LABELS: Record<string, string> = {
  sweat: 'sueur', condensation: 'condensation', lightRain: 'pluie fine', storm: 'orage', viscous: 'visqueux', leafRain: 'pluie sur feuille', dew: 'rosée', glassRain: 'pluie sur vitre',
};
export const SCENE_LABELS: Record<string, string> = {
  plane: 'plan incliné', sphere: 'sphère', uvsphere: 'sphère UV', torus: 'tore', ledge: 'corniche', can: 'canette', plant: 'plante', glb: 'modèle glb',
};
export const CAM_LABELS: Record<string, string> = {
  front: 'face', close: 'près', side: 'côté', under: 'dessous', seam: 'couture UV', pole: 'pôle', top: 'dessus',
};
/** matières du support (HOST_MATERIALS de @drop-sweat/three), et « scene » : réglages propres au support affiché */
export const HOST_MATERIAL_LABELS: Record<string, string> = {
  scene: 'celle du support', limestone: 'pierre calcaire', plaster: 'enduit', skin: 'peau', waxyLeaf: 'feuille cireuse',
};
/** options d'une liste Tweakpane : texte affiché → valeur */
export const optionsOf = (keys: readonly string[], labels: Record<string, string>): Record<string, string> => Object.fromEntries(keys.map((k) => [labels[k] ?? k, k]));
