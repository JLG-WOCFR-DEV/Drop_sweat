# Format `.dsweat` — version 1

Contrat binaire entre le bake (TypeScript), le lecteur Three.js et le plugin Unreal (C++).
Toute modification de ce document qui change un octet lu ou écrit **incrémente la version**.
Référence d'implémentation : `packages/format/src/dsweat.ts` (encodeur et décodeur).

## Conventions

- Petit-boutiste partout. Flottants IEEE 754 simple précision (`f32`).
- Longueurs en mètres, temps en ticks (`tickRate` = 120 par seconde), sauf mention contraire.
- Coordonnées barycentriques : `point = (1 − u − v)·p0 + u·p1 + v·p2`, avec `p0, p1, p2` les sommets du triangle
  `tri` du proxy (bloc `PXIX`), dans l'ordre des indices.
- Les positions, vitesses et gravités sont exprimées **dans l'espace local du proxy, en position de repos**.

## Structure

```text
en-tête (12 octets)
  0  char[4]  magie "DSWT"
  4  u32      version (= 1)
  8  u32      nombre de blocs
blocs, l'un après l'autre :
  0  char[4]  code (ASCII)
  4  u32      longueur des données en octets (sans bourrage)
  8  ...      données
     ...      bourrage de 0 à 3 octets nuls jusqu'à un multiple de 4
```

Le fichier se termine exactement après le dernier bloc. Un lecteur **ignore les blocs dont il ne connaît pas le
code** (en les sautant grâce à leur longueur) et refuse une version supérieure à la sienne. L'encodeur de référence
écrit les blocs dans l'ordre : `META`, `PXPS`, `PXIX`, `PXUV`, `TRKS`, `KEYS`, `ARCS`, `WETM`, `MASK`, puis les blocs
inconnus conservés à la lecture. Un même code n'apparaît qu'une fois.

Blocs obligatoires : `META`, `PXPS`, `PXIX`, `TRKS`, `KEYS`, `ARCS`. Optionnels : `PXUV`, `WETM`, `MASK`.

## `META` — JSON UTF-8 (sans BOM)

Objet JSON. Champs :

| Champ | Type | Sens |
|---|---|---|
| `format` | nombre | `1` |
| `tickRate` | nombre | ticks par seconde (120) |
| `loopDuration` | nombre | durée de boucle `T`, secondes |
| `loopTicks` | nombre | `T × tickRate`, entier |
| `keyRate` | nombre | cadence des clés pendant la glisse, Hz |
| `loop` | objet | `{ "kind": "exact" \| "approx", "periods": n, "stitched": nombre de pistes raccordées }` |
| `counts` | objet | `{ "tracks", "keys", "arcs", "maxConcurrent" }` |
| `mesh` | objet | empreinte du proxy : `{ "nVerts", "nTris", "bboxMin": [x,y,z], "bboxMax": [x,y,z], "hash" }` |
| `wetMean` | nombre | humidité moyenne de la carte sur la boucle (0..1), pour le niveau de détail 2 |
| `metersPerUV` | nombre | mètres par unité d'UV de la carte (densité de texels = largeur / `metersPerUV`) |
| `params` | objet | paramètres complets du solveur (`DropParams`, unités du schéma `params.ts`) |
| `units` | objet | rappel : `{ "length": "m", "radius": "um", "time": "tick" }` |

Les champs inconnus sont ignorés. Le JSON est conservé tel quel par le décodeur (relecture octet pour octet).

## `PXPS` — positions du proxy

`f32 × 3 × nVerts`. `nVerts = longueur / 12`.

## `PXIX` — indices du proxy

`u32 × 3 × nTris`. `nTris = longueur / 12`.

## `PXUV` — UV par coin (optionnel)

`f32 × 2 × 3 × nTris` : pour chaque triangle, `(u, v)` des coins 0, 1, 2 dans l'espace UV de la carte `WETM`.

## `TRKS` — pistes (24 octets chacune)

| Décalage | Type | Champ | Sens |
|---|---|---|---|
| 0 | u32 | `t0` | tick de naissance, `0 ≤ t0 < loopTicks` |
| 4 | u32 | `t1` | tick de fin (exclu), `t0 < t1 ≤ 2 × loopTicks` |
| 8 | u32 | `keyStart` | indice de la première clé dans `KEYS` |
| 12 | u32 | `keyCount` | nombre de clés (≥ 1) |
| 16 | u32 | `id` | identifiant stable (débogage, événements) |
| 20 | u16 | `flags` | bit 0 `CUT` : piste coupée (boucle approchée), fondu de rayon sur les 0,3 s qui précèdent `t1` ; bit 1 `FROM_ARC` : née de l'atterrissage d'un arc ; autres bits nuls |
| 22 | u8 | `rank0` | rang à la naissance, `rank = rank0 / 255` |
| 23 | u8 | réservé | 0 |

Les clés d'une piste sont contiguës et triées par tick croissant ; la première est à `t0` (tick relatif 0).

**Visibilité** (règle unique, boucle exacte ou approchée) : à l'instant de boucle `τ ∈ [0, loopTicks)`, une piste
est visible si `t0 ≤ τ < t1` ou `t0 ≤ τ + loopTicks < t1`. Le temps de piste est alors `τ` ou `τ + loopTicks`.

## `KEYS` — clés (16 octets chacune)

| Décalage | Type | Champ | Encodage |
|---|---|---|---|
| 0 | u16 | `tick` | ticks depuis `t0` de la piste |
| 2 | u16 | `radius` | rayon de base en micromètres |
| 4 | u32 | `tri` | triangle du proxy |
| 8 | u16 | `u` | `u = u16 / 65535` |
| 10 | u16 | `v` | `v = v16 / 65535` (si `u + v > 1` après décodage, les ramener sur l'arête) |
| 12 | u8 | `stretch` | étirement `= 1 + stretch / 64` |
| 13 | u8 | `state` | 1 accrochée, 2 en glisse, 3 suspendue |
| 14 | u8 | `rank` | `rank = rank8 / 255` |
| 15 | u8 | `pend` | facteur pendant `= pend8 / 255` |

Quantification à l'écriture : `q = floor(x × échelle + 0,5)`, bornée à l'intervalle du type.

## `ARCS` — gouttes en chute (48 octets chacune)

| Décalage | Type | Champ | Sens |
|---|---|---|---|
| 0 | u32 | `t0` | tick de départ, `0 ≤ t0 < loopTicks` |
| 4 | u32 | `duration` | durée en ticks (≥ 1) |
| 8 | u32 | `tri` | triangle d'ancrage (point de départ) |
| 12 | f32 | `u` | barycentrique |
| 16 | f32 | `v` | barycentrique |
| 20 | f32 × 3 | `v0` | vitesse initiale, m/s |
| 32 | f32 × 3 | `g` | accélération, m/s² |
| 44 | u16 | `radius` | rayon en micromètres |
| 46 | u8 | `rank` | `rank8 / 255` |
| 47 | u8 | réservé | 0 |

Position à `s` secondes après le départ : `p = ancre(tri, u, v) + v0·s + ½·g·s²`. Même règle de visibilité que les
pistes avec `t1 = t0 + duration`. L'impact a lieu à `t0 + duration`.

## `WETM` — carte d'humidité (optionnel)

```text
0  u32  largeur
4  u32  hauteur
8  u8 × 4 × largeur × hauteur   RGBA8, lignes de bas en haut (v croissant), texels de gauche à droite (u croissant)
```

Par texel, deux passages : `R = t1 / T`, `G = t2 / T` (instants modulo la durée de boucle, normalisés), `B` = force 1,
`A` = force 2 (`force = octet / 255`). Force nulle : passage absent. Lecture :
`wet = max_p force_p × saturate(1 − mod(τ − t_p, T) / dryTime)`.

## `MASK` — masque d'émission (optionnel)

```text
0  u32  largeur
4  u32  hauteur
8  u8 × largeur × hauteur   R8, même orientation que WETM
```

## Historique

| Version | Changement |
|---|---|
| 1 | première version |
