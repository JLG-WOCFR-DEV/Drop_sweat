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
  // feuille cireuse sous la pluie (jalon 5.2) : gouttes perlées (angle de contact élevé), qui roulent tôt, laissent peu
  // de film et suivent peu les traînées ; elles se rassemblent dans la nervure et pendent à la pointe
  // (lot 6.4d.2 : edgeEscapeSpeed 1, sinon une goutte qui arrive à 0,3 m/s est jetée par-dessus la pointe sans pendre)
  leafRain: {
    mode: 'rain', rainRate: 14, rainDir: [0.05, -1, -0.12], rainRadiusMin: 0.5, rainRadiusMax: 1.4, contactAngle: 115,
    pinRadius: 0.8, wetPinScale: 0.6, mobility: 0.25, filmThickness: 2e-6, trailWidth: 0.4, wetLossReduce: 0.5, dryTime: 3,
    wanderAmp: 0.15, wetAttract: 0.3, beadFraction: 0.25, beadMinSpeed: 0.05, hangRadius: 1.9, edgeEscapeSpeed: 1, evaporation: 5e-6,
  },
  // rosée sur une plante (jalon 5.2) : sites denses (à masquer par l'exposition au ciel), croissance lente, sans
  // évaporation ; gouttes perlées qui se rejoignent lentement et finissent par couler vers la pointe des feuilles
  dew: {
    mode: 'sweat', siteDensity: 120000, growthRate: 2.5e-11, siteDelayMin: 0, siteDelayMax: 30, contactAngle: 105,
    pinRadius: 1.5, wetPinScale: 0.6, filmThickness: 3e-6, dryTime: 20, wanderAmp: 0.2, wetAttract: 0.4, evaporation: 0,
    hangRadius: 2.4,
  },
  // pluie sur vitre verticale (lot 7.1c) : déviation lente à grande longueur d'onde (méandres en S), gouttes posées
  // variées, traînées et perles persistantes le long des rigoles
  glassRain: {
    mode: 'rain', rainRate: 30, rainDir: [0.08, -0.7, -0.7], rainRadiusMin: 0.45, rainRadiusMax: 1.9,
    pinRadius: 1.65, wetPinScale: 0.22, stopFactor: 0.75, contactAngle: 68, mobility: 0.12, maxSpeed: 0.6, velTau: 0.04,
    wanderAmp: 0.35, wanderFreq: 120, wanderSlowAmp: 0.85, wanderSlowFreq: 20, wetAttract: 1.2,
    filmThickness: 1e-5, trailWidth: 0.75, wetLossReduce: 0.85, dryTime: 16,
    beadSpacingMin: 2.5, beadSpacingMax: 7, beadFraction: 0.55, beadMinSpeed: 0.02, evaporation: 2e-6,
    splashBeads: 2,
  },
};
export const PRESET_NAMES = Object.keys(PRESETS);
