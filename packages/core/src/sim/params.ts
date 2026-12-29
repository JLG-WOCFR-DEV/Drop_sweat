/**
 * Paramètres du solveur (PLAN §4.7). Le JSON garde les unités du plan (mm, degrés…) ;
 * `resolveParams` convertit en SI pour le solveur. Les unités font partie du contrat.
 */
export interface DropParams {
  seed: number;
  /** m/s², repère objet */
  gravity: [number, number, number];
  maxDrops: number;
  /** degrés */
  contactAngle: number;

  mode: 'sweat' | 'rain' | 'both';
  /** sites/m² */
  siteDensity: number;
  /** m³/s par site */
  growthRate: number;
  /** s */
  siteDelayMin: number;
  siteDelayMax: number;
  /** mm/h */
  rainRate: number;
  rainDir: [number, number, number];
  /** mm */
  rainRadiusMin: number;
  rainRadiusMax: number;

  /** mm : rayon de contact à partir duquel une goutte glisse sur une paroi verticale sèche */
  pinRadius: number;
  wetPinScale: number;
  stopFactor: number;
  /** m/s */
  mobility: number;
  maxSpeed: number;
  /** s */
  velTau: number;
  wanderAmp: number;
  /** 1/m */
  wanderFreq: number;
  /** déviation lente à grande longueur d'onde (défaut 0 : sans effet sur les autres presets, lot 7.1c) */
  wanderSlowAmp: number;
  /** 1/m : fréquence spatiale de la déviation lente */
  wanderSlowFreq: number;
  wetAttract: number;
  /** m/s² */
  wind: [number, number, number];
  gustAmp: number;
  /** Hz */
  gustFreq: number;

  /** m */
  filmThickness: number;
  /** × a */
  trailWidth: number;
  wetLossReduce: number;
  /** s ; très grand = traînées permanentes */
  dryTime: number;
  /** mm */
  wetCell: number;
  beadSpacingMin: number;
  beadSpacingMax: number;
  beadFraction: number;
  /** m/s */
  beadMinSpeed: number;
  /** m/s */
  evaporation: number;

  mergeFactor: number;

  /** mm */
  hangRadius: number;
  detachFraction: number;
  /** degrés */
  edgeAngle: number;
  /** m/s */
  edgeEscapeSpeed: number;

  /** s */
  maxFallTime: number;
  landKeep: number;
  splashBeads: number;

  /** m³ */
  volMin: number;
  /** durée de boucle (s), utilisée par le bake et par le vent périodique */
  loopDuration: number;
  /** bake : cadence minimale des clés pendant la glisse (Hz) ; entre deux, clés posées par tolérance d’erreur */
  keyRate: number;
  /** bake : nombre maximal de périodes simulées pour chercher une boucle exacte */
  maxPeriods: number;
  /**
   * s : durée de la transition d'absorption au rendu (live et clés du bake) quand la survivante est immobile,
   * raccourcie avec sa vitesse (instantanée à 5 cm/s) : la goutte absorbée glisse vers la survivante en rétrécissant,
   * le rayon de la survivante monte en rampe (voir packages/bake/src/mergeBlend.ts). Sans effet sur le solveur.
   * 0 = instantané.
   */
  mergeBlend: number;
}

export const DEFAULT_PARAMS: DropParams = {
  seed: 1,
  gravity: [0, -9.81, 0],
  maxDrops: 8192,
  contactAngle: 60,
  mode: 'sweat',
  siteDensity: 15000,
  growthRate: 4e-10,
  siteDelayMin: 0.5,
  siteDelayMax: 4,
  rainRate: 8,
  rainDir: [0, -1, 0],
  rainRadiusMin: 0.5,
  rainRadiusMax: 1.5,
  pinRadius: 1.6,
  wetPinScale: 0.25,
  stopFactor: 0.7,
  mobility: 0.15,
  maxSpeed: 1.5,
  velTau: 0.05,
  wanderAmp: 0.35,
  wanderFreq: 120,
  wanderSlowAmp: 0,
  wanderSlowFreq: 18,
  wetAttract: 0.8,
  wind: [0, 0, 0],
  gustAmp: 0.3,
  gustFreq: 0.5,
  filmThickness: 8e-6,
  trailWidth: 0.6,
  wetLossReduce: 0.8,
  dryTime: 8,
  wetCell: 1,
  beadSpacingMin: 3,
  beadSpacingMax: 12,
  beadFraction: 0.5,
  beadMinSpeed: 0.03,
  evaporation: 1e-5,
  mergeFactor: 0.9,
  hangRadius: 2.8,
  detachFraction: 0.8,
  edgeAngle: 50,
  edgeEscapeSpeed: 0.25,
  maxFallTime: 1.5,
  landKeep: 0.7,
  splashBeads: 2,
  volMin: 1e-13,
  loopDuration: 20,
  keyRate: 2,
  maxPeriods: 8,
  mergeBlend: 0.1,
};

export function withDefaults(p: Partial<DropParams> = {}): DropParams {
  return { ...DEFAULT_PARAMS, ...p };
}
