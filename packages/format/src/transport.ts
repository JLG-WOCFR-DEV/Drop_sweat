/**
 * Transport Web d'un `.dsweat` (docs/FORMAT.md, « Transport ») : mêmes blocs, mêmes tailles, mais chaque table est rangée par
 * colonnes d'octets, et chaque valeur par son écart à une prévision. gzip en tire un fichier environ deux fois plus léger.
 * Sans perte : `unpackDsweat(packDsweat(octets))` redonne exactement les octets.
 */
import { DsweatError, DSWEAT_MAGIC, pad4 } from './dsweat.ts';

export const TRANSPORT_MAGIC = 'DSP1';

/** 0 : valeur telle quelle ; 1 : écart à la ligne d'avant ; 2 : écart à la droite passant par les deux lignes d'avant */
type Order = 0 | 1 | 2;
interface Layout {
  /** octets d'en-tête laissés en place */
  skip: number;
  /** largeur en octets et prévision des champs, dans l'ordre d'une ligne */
  fields: [width: 1 | 2 | 4, order: Order][];
  /** le premier champ est le tick de clé : 0 commence une piste, dont la première clé est prévue par celle de la piste d'avant */
  tracks?: true;
}

const words = (n: number, order: Order): Layout => ({ skip: 0, fields: Array.from({ length: n }, () => [4, order]) });
const LAYOUTS: Record<string, Layout> = {
  PXPS: words(3, 1),
  PXIX: words(3, 1),
  // t0, t1, keyStart, keyCount, id, flags, rank0, réservé
  TRKS: { skip: 0, fields: [[4, 1], [4, 1], [4, 1], [4, 0], [4, 1], [2, 0], [1, 0], [1, 0]] },
  // tick, rayon, triangle, u, v, étirement, état, rang, reliquat
  KEYS: { skip: 0, fields: [[2, 1], [2, 1], [4, 1], [2, 2], [2, 2], [1, 1], [1, 0], [1, 0], [1, 1]], tracks: true },
  ARCS: words(17, 0),
  WETM: { skip: 8, fields: [[1, 0], [1, 0], [1, 0], [1, 0]] },
};

/** Lit ou écrit une colonne de valeurs : octet `k` de la ligne `i` en `base + i × line + k × byte`. */
function gather(src: Uint8Array, v: Uint32Array, base: number, line: number, byte: number, width: number): void {
  v.fill(0);
  for (let k = 0; k < width; k++) for (let i = 0, o = base + k * byte; i < v.length; i++, o += line) v[i] |= src[o] << (8 * k);
}
function scatter(dst: Uint8Array, v: Uint32Array, base: number, line: number, byte: number, width: number): void {
  for (let k = 0; k < width; k++) for (let i = 0, o = base + k * byte; i < v.length; i++, o += line) dst[o] = v[i] >>> (8 * k);
}

/** Tick de clé : écart au précédent, et 0 pour la première clé d'une piste, que `first` note. */
function filterTicks(v: Uint32Array, first: Uint8Array, pack: boolean): void {
  for (let i = 0, before = 0; i < v.length; i++) {
    const x = pack || v[i] === 0 ? v[i] : (before + v[i]) & 0xffff;
    if (x === 0) first[i] = 1;
    v[i] = pack && x !== 0 ? x - before : x;
    before = x;
  }
}

/** Valeur → écart à la prévision, signe dans le bit de poids faible (`pack`), ou l'inverse. Calcul modulo 2^(8 × largeur). */
function filterValues(v: Uint32Array, first: Uint8Array | null, width: number, order: 1 | 2, pack: boolean): void {
  const shift = 32 - 8 * width, mask = 0xffffffff >>> shift;
  let a = 0, b = 0, head = 0, known = 0; // les deux lignes d'avant, première clé de la piste d'avant, lignes d'avant dans la piste
  for (let i = 0; i < v.length; i++) {
    const begins = first !== null && first[i] === 1;
    if (begins) known = 0;
    const guess = begins ? head : order === 2 && known > 1 ? 2 * a - b : a;
    let x = v[i];
    if (pack) {
      const d = ((x - guess) << shift) >> shift;
      v[i] = ((d << 1) ^ (d >> 31)) & mask;
    } else v[i] = x = (guess + ((x >>> 1) ^ -(x & 1))) & mask;
    x >>>= 0;
    if (begins) head = x;
    known++; b = a; a = x;
  }
}

/** Range (`pack`) ou remet en place les colonnes d'un bloc, de `src` vers `dst`. */
function filterBlock(src: Uint8Array, dst: Uint8Array, start: number, size: number, layout: Layout, pack: boolean): void {
  const stride = layout.fields.reduce((s, [w]) => s + w, 0), rows = Math.floor((size - layout.skip) / stride);
  if (rows < 1) return;
  const first = layout.tracks ? new Uint8Array(rows) : null, v = new Uint32Array(rows);
  let column = start + layout.skip, field = column;
  for (const [f, [width, order]] of layout.fields.entries()) {
    if (pack) gather(src, v, field, stride, 1, width); else gather(src, v, column, 1, rows, width);
    if (first && f === 0) filterTicks(v, first, pack);
    else if (order !== 0) filterValues(v, first, width, order, pack);
    if (pack) scatter(dst, v, column, 1, rows, width); else scatter(dst, v, field, stride, 1, width);
    field += width; column += width * rows;
  }
}

function filterFile(bytes: Uint8Array, magic: string, pack: boolean): Uint8Array {
  const out = new Uint8Array(bytes); // copie, même d'un Buffer de Node (dont slice partage la mémoire)
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) throw new DsweatError('fichier tronqué (en-tête)');
  for (let i = 0; i < 4; i++) out[i] = magic.charCodeAt(i);
  let o = 12;
  for (let n = dv.getUint32(8, true); n > 0; n--) {
    if (o + 8 > bytes.length) throw new DsweatError('fichier tronqué (en-tête de bloc)');
    const code = String.fromCharCode(...bytes.subarray(o, o + 4)), size = dv.getUint32(o + 4, true);
    o += 8;
    if (o + size > bytes.length) throw new DsweatError(`fichier tronqué (bloc ${code})`);
    if (Object.hasOwn(LAYOUTS, code)) filterBlock(bytes, out, o, size, LAYOUTS[code], pack);
    o += pad4(size);
  }
  return out;
}

const hasMagic = (bytes: Uint8Array, magic: string) => bytes.length > 3 && [0, 1, 2, 3].every((i) => bytes[i] === magic.charCodeAt(i));

/** `.dsweat` → transport, à compresser ensuite avec gzip (extension `.dsweatz`). */
export function packDsweat(bytes: Uint8Array): Uint8Array {
  if (!hasMagic(bytes, DSWEAT_MAGIC)) throw new DsweatError('signature DSWT absente');
  const packed = filterFile(bytes, TRANSPORT_MAGIC, true), back = unpackDsweat(packed);
  for (let i = 0; i < bytes.length; i++) if (back[i] !== bytes[i]) throw new DsweatError(`transport : octet ${i} non rendu, fichier invalide`);
  return packed;
}

/** Transport (déjà décompressé) → `.dsweat`. Tout autre contenu ressort tel quel. */
export function unpackDsweat(bytes: Uint8Array): Uint8Array {
  return hasMagic(bytes, TRANSPORT_MAGIC) ? filterFile(bytes, DSWEAT_MAGIC, false) : bytes;
}
