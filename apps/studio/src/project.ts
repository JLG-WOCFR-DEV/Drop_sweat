// Projet du Studio `.dsproj.json` (lot 6.6a) : tout ce qu'il faut pour retrouver un réglage et refaire le même bake,
// sauf le modèle, désigné par son empreinte. Fonctions pures, sans DOM. Le fichier entier est contrôlé avant que
// l'appelant n'applique quoi que ce soit : un projet refusé ne change rien à l'écran.
import { DEFAULT_PARAMS, type DropParams } from '@drop-sweat/core';

export const PROJECT_VERSION = 1;
type Vec3 = [number, number, number];

export interface ProjectModel {
  /** `glb` : fichier à fournir à l'ouverture ; `scene` : support de test, reconstruit par le Studio */
  source: 'glb' | 'scene';
  /** nom du fichier, ou de la scène de test */
  name: string;
  /** empreinte et taille du fichier glb ; null pour une scène de test */
  sha256: string | null;
  bytes: number | null;
  clip: string | null;
  animate: boolean;
  /** inclinaison du plan de test, degrés */
  tilt: number;
  /** maillage du solveur : change si le fichier, l'atlas généré ou la soudure changent */
  proxy: { vertices: number; triangles: number; hash: string };
}

export interface StudioProject {
  app: { commit: string; three: string };
  model: ProjectModel;
  /** paramètres résolus : un préréglage modifié plus tard ne change pas le projet */
  sim: { preset: string; params: DropParams; wetRes: number };
  /** poids par sommet du proxy, 0..1 ; null : émet partout */
  mask: Float32Array | null;
  aspect: Record<string, number>;
  ambience: { support: string; intensity: number; dryness: number; frost: number; frostRate: number };
  view: { camera: { position: Vec3; target: Vec3 }; light: Vec3; game: { distance: number; fov: number; width: number; renderScale: number } };
  /** empreinte des entrées du bake à l'enregistrement ; fichier baké avec ces entrées, s'il existe */
  bake: { fingerprint: string; filename: string | null; sha256: string | null };
}

/** `relier` : modèle absent ; `différent` : modèle ou maillage non conforme. Dans les deux cas, ne rien appliquer. */
export type ProjectStatus = 'ok' | 'relier' | 'différent';

/** Modèle proposé à l'ouverture. `proxy` n'est connu qu'une fois le fichier lu : contrôlé s'il est donné. */
export function checkProject(p: StudioProject, found: { sha256: string | null; proxy?: ProjectModel['proxy'] } | null): ProjectStatus {
  if (!found) return 'relier';
  if (found.sha256 !== p.model.sha256) return 'différent';
  const a = found.proxy, b = p.model.proxy;
  return a && (a.hash !== b.hash || a.vertices !== b.vertices || a.triangles !== b.triangles) ? 'différent' : 'ok';
}

// Flottants entiers, et non des octets : arrondi à 1/255, un masque peint donnerait un autre bake.
function encodeMask(m: Float32Array): string {
  const b = new Uint8Array(m.buffer, m.byteOffset, m.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function serializeProject(p: StudioProject): string {
  const mask = p.mask && { encoding: 'f32-base64', vertices: p.mask.length, data: encodeMask(p.mask) };
  return JSON.stringify({ format: 'dsproj', version: PROJECT_VERSION, ...p, mask }, null, 2) + '\n';
}

// ---------------------------------------------------------------- lecture contrôlée
type Obj = Record<string, unknown>;
const bad = (path: string, what: string) => new Error(`projet abîmé (${path} : ${what})`);
function obj(o: Obj, k: string): Obj {
  const v = o[k];
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad(k, 'absent');
  return v as Obj;
}
function num(o: Obj, k: string, min = -Infinity, max = Infinity): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(k, 'nombre absent ou hors limites');
  return v;
}
function int(o: Obj, k: string, min: number, max: number): number {
  const v = num(o, k, min, max);
  if (!Number.isInteger(v)) throw bad(k, 'entier attendu');
  return v;
}
function str(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string' || !v) throw bad(k, 'texte absent');
  return v;
}
const strOrNull = (o: Obj, k: string) => (o[k] === null ? null : str(o, k));
function bool(o: Obj, k: string): boolean {
  const v = o[k];
  if (typeof v !== 'boolean') throw bad(k, 'oui ou non attendu');
  return v;
}
function vec3(o: Obj, k: string): Vec3 {
  const v = o[k];
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw bad(k, 'trois nombres attendus');
  return [v[0], v[1], v[2]];
}

/** Un paramètre absent (projet plus ancien) prend sa valeur par défaut ; l'empreinte des entrées dira que le bake change. */
function readParams(o: Obj): DropParams {
  const out: Record<string, unknown> = structuredClone({ ...DEFAULT_PARAMS });
  for (const [k, def] of Object.entries(DEFAULT_PARAMS)) {
    if (!(k in o)) continue;
    if (k === 'mode') { if (!['sweat', 'rain', 'both'].includes(str(o, k))) throw bad(k, 'valeur inconnue'); out[k] = o[k]; }
    // bornes de ce qui réserve de la mémoire ou du temps de calcul : une valeur folle bloquerait la page
    else if (k === 'maxDrops') out[k] = int(o, k, 1, 1 << 20);
    else if (k === 'maxPeriods') out[k] = int(o, k, 1, 1000);
    else if (k === 'loopDuration') out[k] = num(o, k, 0.1, 3600);
    else out[k] = Array.isArray(def) ? vec3(o, k) : num(o, k);
  }
  return out as unknown as DropParams;
}

function readMask(o: Obj, vertices: number): Float32Array | null {
  if (o.mask === null) return null;
  const m = obj(o, 'mask');
  if (m.encoding !== 'f32-base64') throw bad('masque', 'codage inconnu');
  let bin: string;
  try { bin = atob(str(m, 'data')); } catch { throw bad('masque', 'données illisibles'); }
  if (m.vertices !== vertices || bin.length !== vertices * 4) throw bad('masque', `${bin.length / 4} valeurs pour ${vertices} sommets`);
  const out = new Float32Array(Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer);
  if (!out.every((v) => v >= 0 && v <= 1)) throw bad('masque', 'valeur hors de 0..1');
  return out;
}

/** Lit et contrôle un projet. Lance une erreur lisible par l'utilisateur, sans rien renvoyer d'incomplet. */
export function parseProject(text: string): StudioProject {
  let root: Obj;
  try { root = JSON.parse(text) as Obj; } catch { throw new Error('fichier tronqué, ou qui n\'est pas un projet du Studio'); }
  if (typeof root !== 'object' || root === null || root.format !== 'dsproj') throw new Error('ce n\'est pas un projet du Studio');
  if (root.version !== PROJECT_VERSION) throw new Error(`version de projet ${String(root.version)} inconnue, ce Studio lit la version ${PROJECT_VERSION}`);
  const app = obj(root, 'app'), model = obj(root, 'model'), px = obj(model, 'proxy'), sim = obj(root, 'sim'), amb = obj(root, 'ambience');
  const view = obj(root, 'view'), cam = obj(view, 'camera'), game = obj(view, 'game'), bake = obj(root, 'bake'), aspect = obj(root, 'aspect');
  if (model.source !== 'glb' && model.source !== 'scene') throw bad('source', 'valeur inconnue');
  const glb = model.source === 'glb', vertices = int(px, 'vertices', 1, 1e8);
  return {
    app: { commit: str(app, 'commit'), three: str(app, 'three') },
    model: {
      source: model.source, name: str(model, 'name'), sha256: glb ? str(model, 'sha256') : null, bytes: glb ? int(model, 'bytes', 1, 1e10) : null,
      clip: strOrNull(model, 'clip'), animate: bool(model, 'animate'), tilt: num(model, 'tilt', 0, 90),
      proxy: { vertices, triangles: int(px, 'triangles', 1, 1e8), hash: str(px, 'hash') },
    },
    sim: { preset: str(sim, 'preset'), params: readParams(obj(sim, 'params')), wetRes: int(sim, 'wetRes', 64, 4096) },
    mask: readMask(root, vertices),
    aspect: Object.fromEntries(Object.keys(aspect).map((k) => [k, num(aspect, k)])),
    ambience: {
      support: str(amb, 'support'), intensity: num(amb, 'intensity', 0, 1), dryness: num(amb, 'dryness', 0, 1), frost: num(amb, 'frost', 0, 1), frostRate: num(amb, 'frostRate'),
    },
    view: {
      camera: { position: vec3(cam, 'position'), target: vec3(cam, 'target') }, light: vec3(view, 'light'),
      game: { distance: num(game, 'distance'), fov: num(game, 'fov'), width: num(game, 'width'), renderScale: num(game, 'renderScale') },
    },
    bake: { fingerprint: str(bake, 'fingerprint'), filename: strOrNull(bake, 'filename'), sha256: strOrNull(bake, 'sha256') },
  };
}
