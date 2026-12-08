import type { DropParams } from './params.ts';

/**
 * Presets livrés (PLAN §4.7). Seules les valeurs qui diffèrent des défauts sont listées.
 * Les mêmes données existent en JSON dans `packages/core/presets/` (générés par `pnpm presets`).
 */
export const PRESETS: Record<string, Partial<DropParams>> = {
  sweat: {
    mode: 'sweat', siteDensity: 15000, growthRate: 4e-10, pinRadius: 1.6, contactAngle: 65,
    dryTime: 8, wanderAmp: 0.35, wetAttract: 0.8,
    // boucle de 60 s : en 20 s, la boucle approchée perd les gouttes de plus de T (jalon 2.5, choix du 2026-12-08)
    loopDuration: 60,
  },
  condensation: {
    mode: 'sweat', siteDensity: 40000, growthRate: 3e-10, siteDelayMin: 0.2, siteDelayMax: 2,
    pinRadius: 1.9, contactAngle: 75, dryTime: 25, wanderAmp: 0.5, wetAttract: 1.0, evaporation: 2e-6,
  },
  lightRain: {
    mode: 'rain', rainRate: 10, rainDir: [0.1, -1, -0.3], rainRadiusMin: 0.6, rainRadiusMax: 1.6, pinRadius: 1.7, contactAngle: 70,
    dryTime: 6, wanderAmp: 0.3, wetAttract: 0.9,
  },
  storm: {
    mode: 'rain', rainRate: 60, rainRadiusMin: 0.8, rainRadiusMax: 2.4, rainDir: [0.2, -1, -0.45], pinRadius: 1.5,
    contactAngle: 60, dryTime: 5, wanderAmp: 0.45, wetAttract: 1.0, wind: [0.6, 0, -0.4], gustAmp: 0.5, gustFreq: 0.8,
    splashBeads: 3,
  },
  viscous: {
    mode: 'sweat', siteDensity: 6000, growthRate: 6e-10, pinRadius: 2.2, mobility: 0.04, maxSpeed: 0.2, velTau: 0.2,
    contactAngle: 55, dryTime: 1e6, filmThickness: 2e-5, trailWidth: 0.8, wetLossReduce: 0.95, beadFraction: 0.2,
    evaporation: 0, wanderAmp: 0.2, wetAttract: 1.2,
  },
};
export const PRESET_NAMES = Object.keys(PRESETS);
