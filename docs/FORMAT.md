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
code** (en les sautant grâce à leur longueur) et refuse la version 0 et toute version supérieure à la sienne. L'encodeur de référence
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
| `loopTicks` | nombre | `T × tickRate`, entier, multiple de 4 |
| `forcingPeriod` | nombre | période du forçage (émission, vent) en ticks ; `loopTicks` en est un multiple (`loop.cycle`) |
| `keyRate` | nombre | cadence minimale des clés pendant la glisse, Hz (les clés sont posées par tolérance, voir `KEYS`) |
| `loop` | objet | `{ "kind": "exact" \| "approx", "periods": n, "stitched": nombre de pistes coupées, "looped": nombre de pistes bouclées, "cycle": m }` ; boucle exacte : l'état revient identique après `m` périodes de forçage (`loopTicks = m × forcingPeriod`) |
| `counts` | objet | `{ "tracks", "keys", "arcs", "maxConcurrent" }` |
| `mesh` | objet | empreinte du proxy : `{ "nVerts", "nTris", "bboxMin": [x,y,z], "bboxMax": [x,y,z], "hash" }` |
| `wetMean` | nombre | humidité moyenne de la carte sur la boucle (0..1), pour le niveau de détail 2 |
| `maskMean` | nombre, optionnel | part de la surface qui émet (moyenne du masque pondérée par l'aire), présent si et seulement si le bloc `MASK` l'est |
| `pose` | objet, optionnel | support animé pendant le bake (étape 4.2) : `{ "clip": nom, "duration": s, "cycles": n }`, voir ci-dessous ; absent pour un support immobile |
| `metersPerUV` | nombre | mètres par unité d'UV de la carte (densité de texels = largeur / `metersPerUV`) |
| `uvChannel` | 0 ou 1, optionnel | canal d'UV du maillage de rendu qui porte `PXUV` et la carte `WETM` (étape 4.3) : 1 quand les UV de texture ne conviennent pas (superposées, hors de [0, 1]) et qu'un atlas dédié a été écrit dans le second canal ; absent : 0 |
| `params` | objet | paramètres complets du solveur (`DropParams`, unités du schéma `params.ts`) |
| `units` | objet | rappel : `{ "length": "m", "radius": "um", "time": "tick" }` |

Les champs inconnus sont ignorés. Le JSON est conservé tel quel par le décodeur (relecture octet pour octet).

**Support animé (`pose`).** Le bake a joué le clip `cycles` fois par période de forçage. Avant chaque pas, la pose du
tick lui a été appliquée (`DropSim.setPose` : la marche reste sur la géométrie de repos, la gravité est projetée dans
le repère déformé de chaque triangle). Instant du clip à l'instant de boucle τ :
`clip(τ) = frac(τ × tickRate / forcingPeriod × cycles) × duration`.
- `cycles = max(1, round(forcingPeriod / tickRate / duration))`.
- Si la période n'est pas un multiple de la durée du clip, le temps du clip est légèrement étiré pour rester périodique.

Le lecteur doit montrer cette pose au même τ. Les pistes et les arcs se lisent comme pour un support immobile ; le
calage ne touche que l'horloge. Deux façons de le tenir :
- animer depuis les gouttes, avec `clip(τ)` ;
- faire suivre aux gouttes l'horloge de l'animation : parmi les instants de boucle qui montrent l'instant du clip,
  prendre le plus proche du précédent (`loopTimeFromClip`, `packages/format/src/pose.ts`).

## `PXPS` — positions du proxy

`f32 × 3 × nVerts`. `nVerts = longueur / 12`.

## `PXIX` — indices du proxy

`u32 × 3 × nTris`. `nTris = longueur / 12`.

## `PXUV` — UV par coin (optionnel)

`f32 × 2 × 3 × nTris` : pour chaque triangle, `(u, v)` des coins 0, 1, 2 dans l'espace UV de la carte `WETM`.

## `TRKS` — pistes (24 octets chacune)

| Décalage | Type | Champ | Sens |
|---|---|---|---|
| 0 | u32 | `t0` | tick d'apparition (premier instant visible), `0 ≤ t0 < loopTicks` |
| 4 | u32 | `t1` | tick de fin (exclu), `t0 < t1 ≤ t0 + 65535` |
| 8 | u32 | `keyStart` | indice de la première clé dans `KEYS` |
| 12 | u32 | `keyCount` | nombre de clés (≥ 1) |
| 16 | u32 | `id` | identifiant stable (débogage, événements) |
| 20 | u16 | `flags` | bit 0 `CUT` : piste coupée, fondu de rayon sur les 0,3 s qui précèdent `t1` ; bit 1 `FROM_ARC` : née de l'atterrissage d'un arc ; bit 2 `LOOPED` : piste bouclée ; bit 3 `FADE_IN` : fondu de rayon sur les 0,3 s qui suivent `t0` ; autres bits nuls |
| 22 | u8 | `rank0` | rang à la naissance, `rank = rank0 / 255` |
| 23 | u8 | réservé | 0 |

Les clés d'une piste sont contiguës et triées par tick croissant ; la première est à `t0` (tick relatif 0).

**Visibilité** (règle unique, boucle exacte ou approchée) : à l'instant de boucle `τ ∈ [0, loopTicks)`, une piste
a une copie visible pour chaque entier `k ≥ 0` tel que `t0 ≤ τ + k × loopTicks < t1` ; le temps de piste de cette
copie est `τ + k × loopTicks`. Plusieurs copies d'une même piste peuvent être visibles au même instant dans une
boucle exacte : la périodicité garantit qu'elles représentent des gouttes distinctes de la simulation continue (une
goutte qui vit plus d'une période et son homologue de la période suivante).

**Boucle approchée** : `t1 − t0 ≤ loopTicks`, donc une seule copie visible à la fois (deux copies d'une même goutte
immobile seraient superposées). Une goutte qui vit plus longtemps n'est gardée que sur sa dernière période :

- `LOOPED` : immobile au même point sur cette période et encore vivante à la fin de l'enregistrement ;
  `t1 = t0 + loopTicks`, visible à tout instant, dernière clé (tick `loopTicks − 1`) identique à la première, pour un
  raccord sans saut ;
- `FADE_IN` : sinon, la fenêtre de fin de vie commence par un fondu d'entrée de 0,3 s. Elle dure `loopTicks`, ou
  quelques ticks de moins quand son début tomberait entre deux clés de points différents (goutte en mouvement) : elle
  commence alors à la clé suivante, pour que la goutte y soit à sa vraie position.

Contenu d'une boucle approchée : les gouttes émises pendant la période enregistrée et toute leur descendance (perles,
atterrissages, éclaboussures), quel qu'en soit l'instant, et les arcs de ces gouttes. Instants ramenés modulo
`loopTicks`.

Instants : l'état du solveur après le pas qui fait passer le tick de `N − 1` à `N` est l'instant `N`. Une piste
apparaît au premier instant où sa goutte existe et finit (exclu) au premier instant où elle n'existe plus, sauf pour
une goutte absorbée par une fusion (ci-dessous).

**Transition d'absorption** (paramètre `mergeBlend`, défaut 0,1 s ; 0 = sans transition). Le solveur fond deux
gouttes en un pas ; le fichier montre la fusion sur `B` ticks, comme le rendu live (`MergeBlend`,
`packages/bake/src/mergeBlend.ts`), sans rien changer au format ni au lecteur. `B = round(mergeBlend × tickRate ×
max(0, 1 − vitesse / 0,05 m/s))`, vitesse de la survivante après la fusion : 12 ticks pour une survivante immobile,
moins pour une goutte lente, fusion instantanée (`B` = 0, règle d'avant) pour une goutte qui glisse à 5 cm/s ou plus,
qu'on ne voit pas absorber puisqu'elle recouvre l'autre en un ou deux ticks.

- la piste de la goutte absorbée pendant le pas qui mène à l'instant `m` porte une clé à `m` (son point, son rayon
  affiché) et une clé finale à `m + B` au point de la survivante à `m`, rayon 0, étirement 1,6 ; `t1 = m + B + 1`
  (le format veut `t1` après la dernière clé : l'instant `m + B`, de rayon nul, est invisible). Le lecteur
  l'interpole : elle glisse vers la survivante en rétrécissant linéairement ;
- le rayon de la survivante, dans ses clés, est le rayon simulé diminué d'un déficit `d·(1 − (t − m)/B)`, où `d` est
  l'écart entre son rayon simulé après la fusion et son rayon affiché juste avant : il monte en rampe depuis sa
  valeur d'avant la fusion. Une fusion pendant une rampe repart du rayon affiché.

Les tolérances ci-dessous portent sur ce rendu (rayon affiché), pas sur le rayon simulé, qui s'en écarte pendant les
`B` ticks qui suivent une fusion.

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

**Interpolation.** Entre deux clés consécutives d'une piste, le lecteur interpole linéairement en temps la position
monde (calculée depuis `tri, u, v` de chaque clé), le rayon, l'étirement, le rang et le facteur pendant ; l'état, le
triangle et l'orientation sont ceux de la clé précédente. Après la dernière clé, les valeurs restent constantes
jusqu'à `t1`. Le bake pose les clés pour que cette interpolation reste, à chaque tick simulé, à moins de 0,1 mm
(position), 2 % (rayon) et 0,1 (étirement) de la simulation ; il pose aussi une clé au moins toutes les
`tickRate / keyRate` ticks en glisse, et de part et d'autre de chaque discontinuité (changement d'état, fusion,
détachement).

## `ARCS` — gouttes en chute (68 octets chacune)

| Décalage | Type | Champ | Sens |
|---|---|---|---|
| 0 | u32 | `t0` | premier instant visible, `0 ≤ t0 < loopTicks` |
| 4 | u32 | `duration` | nombre d'instants visibles (≥ 1) ; l'arc finit (impact ou sortie) à `t0 + duration` |
| 8 | u32 | `tri` | triangle d'ancrage (point de départ, sur la goutte quittée) |
| 12 | f32 | `u` | barycentrique |
| 16 | f32 | `v` | barycentrique |
| 20 | f32 × 3 | `offset` | position à `t0` moins l'ancre, m |
| 32 | f32 × 3 | `v0` | vitesse à `t0`, m/s |
| 44 | f32 × 3 | `g` | accélération, m/s² |
| 56 | u16 | `radius` | rayon en micromètres |
| 58 | u8 | `rank` | `rank8 / 255` |
| 59 | u8 | `flags` | bit 0 `LANDED` : l'arc se termine en atterrissant sur le proxy ; sinon il sort après la durée de chute maximale |
| 60 | u32 | `id` | identifiant stable (graine de forme, événements) |
| 64 | u32 | `landTri` | triangle d'atterrissage si `LANDED`, sinon `0xFFFFFFFF` |

Position de la copie de temps `τ'` (même règle de visibilité que les pistes, avec `t1 = t0 + duration`), à
`s = (τ' − t0) / tickRate` secondes : `p = ancre(tri, u, v) + offset + v0·s + ½·g·s²`. Vitesse affichée (étirement,
orientation) : `v0 + g·(s + 0,5 / tickRate)`. Événement d'impact à l'instant `t0 + duration` (copie comprise) pour les
arcs `LANDED`, en `p(duration / tickRate)`.

## `WETM` — carte d'humidité (optionnel)

```text
0  u32  largeur
4  u32  hauteur
8  u8 × 4 × largeur × hauteur   RGBA8, lignes de bas en haut (v croissant), texels de gauche à droite (u croissant)
```

Par texel, deux passages : `R = t1 / T`, `G = t2 / T` (instants modulo la durée de boucle, normalisés), `B` = force 1,
`A` = force 2 (`force = octet / 255`). Force nulle : passage absent. Lecture :
`wet = max_p force_p × saturate(1 − mod(τ − t_p, T) / dryTime)`.
Les passages sont les dépôts des gouttes du fichier (mêmes lignées que les pistes), sur toute leur vie enregistrée.

## `MASK` — masque d'émission (optionnel)

```text
0  u32  largeur
4  u32  hauteur
8  u8 × largeur × hauteur   R8, même orientation que WETM
```

Poids d'émission (`octet / 255`) peint par sommet dans le Studio (étape 4.1), interpolé dans l'atlas aux mêmes texels
que `WETM`, avec la même marge recopiée ; texels hors atlas à 0. Le bloc n'est écrit que si le masque n'est pas
uniformément plein : un bake sans masque est identique octet pour octet à un bake au masque plein.

- Bake : les sites de sueur et les points d'arrivée de la pluie sont tirés selon `aire × masque` ; la croissance d'une
  goutte de sueur est multipliée par le masque du site. Les gouttes peuvent ensuite couler hors des zones masquées.
- Lecture : la micro-condensation (dessinée dans le matériau) est multipliée par le masque, lu avec un filtrage
  bilinéaire. Sans bloc, le masque vaut 1.

## Transport Web : `.dsweatz`

Version à télécharger d'un `.dsweat` : un gzip dont le contenu est le même fichier, rangé pour mieux se compresser. Ce n'est pas
une nouvelle version du format : le lecteur Web remet les octets en place, à l'identique, puis lit un `.dsweat` ordinaire.
Unreal ne lit que le `.dsweat`. Référence : `packages/format/src/transport.ts`.

Le contenu décompressé a la même taille et les mêmes en-têtes de blocs que le `.dsweat`. Seuls changent la magie, `"DSP1"`, et
les données des blocs ci-dessous. Tout changement de rangement demande une nouvelle magie.

| Bloc | Champs d'une ligne : largeur en octets et prévision |
|---|---|
| `PXPS`, `PXIX` | 3 × (4, avant) |
| `TRKS` | (4, avant) × 3, (4, sans), (4, avant), (2, sans), (1, sans) × 2 |
| `KEYS` | tick (2), rayon (2, avant), triangle (4, avant), u et v (2, pente), étirement (1, avant), état (1, sans), rang (1, sans), reliquat (1, avant) |
| `ARCS` | 17 × (4, sans) |
| `WETM` | 4 × (1, sans), après les 8 octets de dimensions |

- Rangement : champ après champ, tous les octets de poids faible d'abord, puis les suivants. Les octets d'une ligne incomplète
  restent en place.
- Prévision « avant » : la valeur de la ligne d'avant, 0 pour la première. « Pente » : `2a − b` avec les deux lignes d'avant,
  `a` s'il n'y en a qu'une.
- On écrit l'écart `d = valeur − prévision`, modulo 2^(8 × largeur), sous la forme `2d` s'il est positif ou nul, `−2d − 1` sinon.
- `KEYS` : un tick nul commence une piste. Le tick s'écrit 0 dans ce cas, sinon comme écart au tick d'avant. Les autres champs
  de cette première clé sont prévus par la première clé de la piste d'avant.

## Contrôles à la lecture

Les deux lecteurs (`parseMeta` / `validateDsweat` et `FDropSweatFile::Decode`) refusent un fichier qui sort de ce contrat
au lieu de le jouer. En plus de la structure des blocs et des indices :

- `tickRate`, `loopDuration` et `loopTicks` sont finis et positifs, `loopTicks` est entier ;
- la version va de 1 à celle du lecteur ;
- les nombres à virgule de `PXPS`, `PXUV` et `ARCS` sont finis ;
- `t0 < loopTicks` pour chaque piste et chaque arc ;
- `(pistes + arcs) × copies ≤ 2²⁴`, où `copies = ⌊plus longue vie / loopTicks⌋ + 2` est le nombre de copies simultanées
  prévues par source. C'est une limite de mise en œuvre des lecteurs, pas du format : un bake en est à plusieurs ordres
  de grandeur.

Sans ces contrôles, `loopTicks = 0` fait boucler l'évaluateur sans fin et `t0 ≥ loopTicks` lui fait lire et écrire hors
de ses curseurs.

## Historique

| Version | Changement |
|---|---|
| 1 | première version (révisée avant tout fichier publié : 2.2 visibilité multi-copies, clés par tolérance ; 2.4 `ARCS` à 68 octets, `t0` = premier instant visible ; 2.5 boucle approchée sans doublons, drapeaux `LOOPED` et `FADE_IN`, lignées) |
