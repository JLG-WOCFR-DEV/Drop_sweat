// Aspect des gouttes et du support mouillé : réglages immédiats, posés sur les uniformes sans rien recalculer.
import type { applyWetness, DropField } from '@drop-sweat/three';

export type Aspect = {
  refract: number; lens: number; rimDark: number; darken: number; porosity: number; absorb: number; absorbMin: number; filmCoat: number; filmHeight: number;
  microDensity: number; regrowTime: number; condensation: number; fogScale: number; fogVeil: number; caustic: number; directLight: number;
  causticGain: number; rimSide: number; rimView: number; capillaryLength: number; sag: number;
};
/** réglages du solveur qui comptent aussi pour l'image : angle de contact (°) et durée de séchage (s) */
export interface ShownSolver { contactAngle: number; dryTime: number }

export function applyAspect(field: DropField | null, wet: ReturnType<typeof applyWetness> | null, aspect: Aspect, solver: ShownSolver, metersPerUV: number, debugView: number): void {
  if (field) {
    const du = field.material.dropUniforms;
    du.contactAngle.value = (solver.contactAngle * Math.PI) / 180;
    for (const k of ['refract', 'lens', 'rimDark', 'caustic', 'directLight', 'causticGain', 'rimSide', 'rimView', 'capillaryLength', 'sag'] as const) du[k].value = aspect[k];
  }
  if (wet) {
    const wu = wet.uniforms;
    wu.dryTime.value = solver.dryTime;
    wu.metersPerUV.value = metersPerUV;
    wu.debugView.value = debugView;
    for (const k of ['darken', 'porosity', 'absorb', 'absorbMin', 'filmCoat', 'filmHeight', 'microDensity', 'regrowTime', 'condensation', 'fogScale', 'fogVeil'] as const) wu[k].value = aspect[k];
  }
}
