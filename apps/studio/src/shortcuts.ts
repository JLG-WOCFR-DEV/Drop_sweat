// Raccourcis clavier du Studio. Sans effet pendant une saisie ni avec Ctrl, Alt ou Cmd (gestes du navigateur), sauf
// Ctrl+S et Ctrl+O, valables partout : ceux du navigateur n'ont pas de sens ici. Ctrl+Z annule un geste du Studio, ou la
// frappe en cours dans un champ (laissée au navigateur).
export type Action = 'play' | 'step' | 'restart' | 'bake' | 'compare' | 'paint' | 'smaller' | 'larger' | 'panel' | 'help' | 'save' | 'open' | 'undo' | 'redo' | 'diagnostic';

/** touche → action ; caractères, et non positions : les mêmes sur AZERTY et QWERTY */
const KEYS: Record<string, Action> = {
  d: 'diagnostic',
  ' ': 'play', ArrowRight: 'step', r: 'restart', b: 'bake', c: 'compare', p: 'paint', '-': 'smaller', '+': 'larger', '=': 'larger', h: 'panel', '?': 'help',
};
const CTRL_KEYS: Record<string, Action> = { s: 'save', o: 'open', z: 'undo', y: 'redo' };
export const HELP: [string, string][] = [
  ['D', 'ouvrir ou fermer le diagnostic et les scènes de test'],
  ['Espace', 'lecture ou pause'], ['→', 'avancer d\'un pas (1/120 s)'], ['R', 'recommencer'], ['B', 'baker la boucle'], ['C', 'comparer : garder le fichier comme A, puis montrer ou cacher le rideau'],
  ['P', 'pinceau du masque'], ['+ et −', 'taille du pinceau'], ['Ctrl+Z', 'annuler'], ['Ctrl+Maj+Z ou Ctrl+Y', 'rétablir'], ['Ctrl+S', 'enregistrer le projet'], ['Ctrl+O', 'ouvrir un projet, un modèle ou une boucle'], ['H', 'cacher ou montrer le panneau'], ['?', 'cette aide'],
];

export interface KeyLike { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean; repeat: boolean }

/** où est le focus : saisie (toutes les touches lui reviennent), bouton ou case (la barre d'espace seulement), ailleurs */
export type Focus = 'field' | 'button' | 'none';

export function actionOf(e: KeyLike, focus: Focus): Action | null {
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const c = CTRL_KEYS[e.key.toLowerCase()] ?? null;
    if (c === 'undo' || c === 'redo') return focus === 'field' ? null : e.shiftKey ? 'redo' : c;
    return e.repeat ? null : c;
  }
  if (focus === 'field' || (focus === 'button' && e.key === ' ') || e.ctrlKey || e.altKey || e.metaKey) return null;
  const a = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key] ?? null;
  // touche tenue : utile pour avancer et pour la taille du pinceau seulement
  return e.repeat && a !== 'step' && a !== 'smaller' && a !== 'larger' ? null : a;
}

export function focusOf(t: EventTarget | null): Focus {
  if (!(t instanceof Element)) return 'none';
  if (t.closest('button, input[type="checkbox"]')) return 'button';
  return t.closest('input, select, textarea, [contenteditable]') ? 'field' : 'none';
}
