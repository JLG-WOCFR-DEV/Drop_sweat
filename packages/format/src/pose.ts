/**
 * Calage d'un support animé sur la boucle (étape 4.2, META.pose) : le bake a joué le clip `cycles` fois par période
 * de forçage, l'instant du clip valant frac(τ · tickRate / forcingPeriod · cycles) · durée. Le lecteur doit montrer
 * cette pose au même τ, dans un sens (l'animation suit les gouttes) ou dans l'autre (les gouttes suivent l'horloge de
 * l'animation). Porté tel quel en C++ (UDropSweatComponent).
 */
import type { DsweatMeta } from './dsweat.ts';

export interface PoseClock {
  /** durée du clip (s) */
  duration: number;
  cycles: number;
  /** période de forçage (s) */
  forcing: number;
  /** durée de la boucle (s) */
  loop: number;
}

export function poseClockOf(meta: DsweatMeta): PoseClock | null {
  const p = meta.pose;
  if (!p || !(p.duration > 0) || !(p.cycles >= 1)) return null;
  return { duration: p.duration, cycles: p.cycles, forcing: (meta.forcingPeriod ?? meta.loopTicks) / meta.tickRate, loop: meta.loopTicks / meta.tickRate };
}

/** instant du clip à l'instant de boucle τ */
export function clipTimeAt(tau: number, c: PoseClock): number {
  const x = (tau / c.forcing) * c.cycles;
  return (x - Math.floor(x)) * c.duration;
}

/**
 * Instant de boucle qui montre l'instant `clip` du clip, le plus proche de `previous` : le clip revient
 * `loop / (forcing / cycles)` fois par boucle ; on garde la copie la plus proche (pas d'image plus longue qu'une
 * demi-durée de clip).
 */
export function loopTimeFromClip(clip: number, previous: number, c: PoseClock): number {
  const s = c.forcing / c.cycles;
  const t0 = (Math.min(Math.max(clip, 0), c.duration) / c.duration) * s;
  const k = Math.round((previous - t0) / s);
  const t = t0 + k * s;
  return ((t % c.loop) + c.loop) % c.loop;
}
