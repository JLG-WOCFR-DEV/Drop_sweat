// Annuler et rétablir (lot 6.6b), sans DOM. Une entrée par geste : un curseur glissé, un trait de pinceau, un préréglage.
// Seules les valeurs qui changent sont gardées ; caméra, lecture et pinceau n'entrent pas dans l'historique.
export interface Command {
  /** ce qui a changé, montré à l'utilisateur */
  label: string;
  bytes: number;
  undo(): void;
  redo(): void;
}
interface Entry extends Command { key: string | null; open: boolean; time: number }

/** deux changements du même champ plus proches que cela forment un seul geste */
const MERGE_MS = 400;

export class History {
  private done: Entry[] = [];
  private undone: Entry[] = [];
  private readonly max: number;
  private readonly maxBytes: number;
  constructor(max = 200, maxBytes = 64 * 1024 * 1024) { this.max = max; this.maxBytes = maxBytes; }

  /**
   * Ajoute un changement déjà fait. `key` : champ concerné, pour réunir les changements d'un même geste ; null : jamais
   * réuni. `open` : curseur encore tenu, le geste continue quelle que soit la pause.
   */
  push(c: Command, key: string | null = null, open = false, now = performance.now()): void {
    const top = this.done.at(-1);
    if (top && !this.undone.length && key !== null && top.key === key && (top.open || now - top.time < MERGE_MS)) this.done[this.done.length - 1] = { ...c, undo: top.undo, key, open, time: now };
    else this.done.push({ ...c, key, open, time: now });
    this.undone = [];
    let bytes = this.done.reduce((s, e) => s + e.bytes, 0);
    // les plus vieux partent d'abord ; le dernier geste reste annulable quelle que soit sa taille
    while (this.done.length > 1 && (this.done.length > this.max || bytes > this.maxBytes)) bytes -= this.done.shift()!.bytes;
  }

  /** annule le dernier geste et renvoie son nom ; null s'il n'y en a plus */
  undo(): string | null {
    const e = this.done.pop();
    if (!e) return null;
    this.undone.push({ ...e, open: false, time: -Infinity }); // rétabli, un geste est terminé : le suivant ne s'y ajoute pas
    e.undo();
    return e.label;
  }
  redo(): string | null {
    const e = this.undone.pop();
    if (!e) return null;
    this.done.push(e);
    e.redo();
    return e.label;
  }
  clear(): void { this.done = []; this.undone = []; }
  /** noms du prochain geste à annuler et à rétablir */
  get next(): { undo: string | null; redo: string | null } { return { undo: this.done.at(-1)?.label ?? null, redo: this.undone.at(-1)?.label ?? null }; }
  get size(): number { return this.done.length; }
}

// ---------------------------------------------------------------- réglages
type Values = Record<string, unknown>;
/** valeurs avant et après, par « groupe.champ » */
export interface Patch { before: Values; after: Values }
const same = (a: unknown, b: unknown): boolean => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, i) => Object.is(v, b[i])) : Object.is(a, b));

/** Réglages suivis : compare l'état présent au dernier état vu. Un préréglage donne ainsi une seule entrée, complète. */
export class TrackedSettings {
  private seen = new Map<string, unknown>();
  private readonly groups: Record<string, object>;
  private readonly fields: string[];
  constructor(groups: Record<string, object>, fields: string[]) { this.groups = groups; this.fields = fields; this.sync(); }

  private at(field: string): [Values, string] { const i = field.indexOf('.'); return [this.groups[field.slice(0, i)] as Values, field.slice(i + 1)]; }
  private read(field: string): unknown { const [o, k] = this.at(field); return o[k]; }
  /** repart de l'état présent, sans rien enregistrer */
  sync(): void { for (const f of this.fields) this.seen.set(f, structuredClone(this.read(f))); }

  /** changements depuis le dernier appel ; null s'il n'y en a pas. `skip` : champ qui bouge tout seul, vu mais pas enregistré */
  changes(skip: string | null = null): Patch | null {
    const p: Patch = { before: {}, after: {} };
    for (const f of this.fields) {
      const v = this.read(f), old = this.seen.get(f);
      if (same(v, old)) continue;
      if (f !== skip) { p.before[f] = old; p.after[f] = structuredClone(v); }
      this.seen.set(f, structuredClone(v));
    }
    return Object.keys(p.after).length ? p : null;
  }
  write(values: Values): void {
    for (const [f, v] of Object.entries(values)) { const [o, k] = this.at(f); o[k] = structuredClone(v); this.seen.set(f, structuredClone(v)); }
  }
}

// ---------------------------------------------------------------- masque
export interface MaskDiff { at: Uint32Array; before: Float32Array; after: Float32Array; bytes: number }
/** sommets dont le poids a changé ; null si aucun */
export function diffMask(before: Float32Array, after: Float32Array): MaskDiff | null {
  const at: number[] = [];
  for (let v = 0; v < after.length; v++) if (before[v] !== after[v]) at.push(v);
  if (!at.length) return null;
  return { at: Uint32Array.from(at), before: Float32Array.from(at, (v) => before[v]), after: Float32Array.from(at, (v) => after[v]), bytes: at.length * 12 };
}
