import type { DropField } from '@drop-sweat/three';

// Même point de départ pour le panneau, pnpm shots et le contrôle sans fenêtre.
export const CASES = [
  { name: 'pluie', label: 'Pluie sur un plan', query: 'scene=plane&tilt=85&preset=storm&t=15&cam=front',
    check: 'Suivre une coulure et la trace\nlaissée derrière elle.' },
  { name: 'pierre', label: 'Pierre sous abri', query: 'scene=ledge&preset=storm&t=15&cam=front&support=limestone&dry=0.6&wetdebug=2',
    check: 'Comparer le film et la teinte\nsous le rebord.' },
  { name: 'feuille', label: 'Bord de feuille', query: 'scene=plant&preset=leafRain&t=40&cam=close',
    check: 'Avancer pas à pas. Surveiller\nles traînes au bord.' },
  { name: 'buee', label: 'Buée sur métal', query: 'scene=can&preset=condensation&t=40&cam=close&wetdebug=1',
    check: 'Examiner la forme des trous\nsur le flanc.' },
  { name: 'givre', label: 'Dégel en cours', query: 'scene=can&preset=condensation&t=20&cam=front&frost=0.8&frostrate=-0.2&wetdebug=1',
    check: 'Relancer la lecture. Repérer\nun saut ou un doublon.' },
  { name: 'couture', label: 'Couture UV', query: 'scene=uvsphere&preset=sweat&t=30&cam=seam&mat=stone&wetdebug=1',
    check: 'Chercher une coupure verticale\ndans les traces.' },
  { name: 'peau', label: 'Peau animée', query: 'scene=glb&preset=sweat&t=25.5&campos=0.05,0.5,0.42',
    check: 'Relancer le clip et suivre\nune goutte sur la peau.' },
] as const;

export const VIEWS = { 'Rendu normal': 0, 'Film, buée, givre': 1, 'Film et absorption': 2 };
export const LEGENDS = [
  'Espace : lecture ou pause\n→ : avancer de 1/120 s',
  'Rouge : film   Vert : buée\nBleu : givre',
  'Rouge : film de surface\nVert : eau absorbée',
];

/** Instances préparées pour le dessin, y compris les copies au dégel. Aucune lecture du GPU. */
export function inspectField(field: DropField) {
  let airborne = 0, invalid = 0, firstInvalid: number | null = null;
  const attributes = [field.posRadius, field.normalStretch, field.dirPend, field.misc];
  for (let i = 0; i < field.instanceCount; i++) {
    const o = 4 * i;
    if (field.misc[o + 1] > 0.5) airborne++;
    let valid = field.posRadius[o + 3] > 0;
    for (const a of attributes) {
      for (let k = o; k < o + 4; k++) if (!Number.isFinite(a[k])) valid = false;
    }
    if (!valid) { invalid++; firstInvalid ??= i; }
  }
  return { instances: field.instanceCount, capacity: field.maxInstances, airborne, invalid, firstInvalid };
}
