# Drop_sweat — plan d'exécution détaillé

Document destiné à l'agent qui exécute le projet. Il se suffit à lui-même : aucune conversation antérieure n'est nécessaire pour le suivre.

- Rédigé le 8 décembre 2026.
- Révision du 16 décembre 2026 — [Étape 6, jalons restants](#etape-6). Les étapes 1 à 5 et les jalons 6.0 à 6.2 sont terminés. **Pour coder, commencer par le [guide de l'exécutant](docs/etape6/GUIDE.md).** Les résultats figurent dans [le journal](docs/JOURNAL.md).
- Dossier du projet : `I:\03_Code\07_Clone\Drop_sweat`, dépôt Git, branche `main`.
- Poste : Windows 11, Node 22.23, pnpm 11.20, cargo 1.98, Unreal Engine 5.9 dans `H:\Unreal_Engine_5.8\UE_5.9` (trouvé seul par `unreal/build.ps1`), carte RTX 4080.

---

## 1. Objectif

Construire un outil qui fait apparaître sur n'importe quel maillage des gouttes d'eau crédibles : sueur, condensation, pluie, gouttes qui glissent, laissent une traînée, fusionnent, s'accumulent sous les surplombs et tombent. Le résultat doit tourner **dans un jeu**, dans deux moteurs :

- **Unreal Engine 5.9** (le jeu « Raider » de l'utilisateur) ;
- **Three.js r187 avec `WebGPURenderer`** (les visites web de l'utilisateur).

L'outil s'inspire du principe du plugin DRIPPY (gouttes contraintes à la surface, déterministes, sans simulation de fluide). C'est une implémentation indépendante de techniques génériques : ne reprendre ni le nom, ni l'interface, ni les presets de DRIPPY.

### Hypothèse à connaître

L'utilisateur a répondu « c'est pour le jeu » sans préciser le moteur. Le plan sert les deux : l'outil d'édition est web, le lecteur existe pour Three.js et pour UE 5.9. L'ordre des étapes livre Three.js en premier parce que c'est là qu'on règle la physique à l'image ; l'étape 3 (Unreal) ne dépend que du format de fichier figé à l'étape 2.

### Ce qui est hors périmètre

- Simulation de fluide (FLIP, SPH), Screen-Space Fluid Rendering, marching cubes.
- Export Alembic, maillage SDF fusionné, rendu path tracer.
- Solveur sur GPU (compute WGSL ou HLSL) : il y aurait alors plusieurs solveurs impossibles à garder identiques.
- Niagara généré en binaire par l'agent : les assets `.uasset` de Niagara Systems ne peuvent pas être écrits ni relus comme du texte. En revanche, l'utilisation de Niagara côté Unreal est **prise en charge** via un module C++ optionnel et séparé (`DropSweatNiagara`) qui alimente n'importe quel `UNiagaraComponent` avec des paramètres `User.*` documentés, pendant que le module cœur (`DropSweat`) reste 100 % indépendant et autonome (mode ISM) pour être réutilisé ailleurs.
- Rust dans le runtime du jeu. Un portage Rust du solveur reste possible plus tard, uniquement pour accélérer le bake (étape 4, conditionnel).

---

## 2. Décisions d'architecture (à ne pas rouvrir sans raison mesurée)

| # | Décision | Raison |
|---|---|---|
| D1 | **Un seul solveur**, en TypeScript pur, sur CPU, déterministe. | Les gouttes mobiles sont quelques milliers. Un seul code à régler. |
| D2 | **Le jeu ne simule pas : il rejoue un fichier.** Le solveur tourne dans le Studio web, enregistre une boucle dans un fichier `.dsweat`, et les lecteurs Three.js et UE l'évaluent à l'instant `t`. | Coût fixe en jeu, rendu identique dans les deux moteurs, aucune dépendance native. |
| D3 | La simulation se fait sur un **maillage proxy soudé** (sommets fusionnés par position), jamais sur le maillage de rendu. | Les coutures UV dédoublent les sommets ; sans soudure les gouttes se bloquent aux coutures. |
| D4 | Une goutte posée est repérée par `(triangle, u, v)` du proxy. | Elle suit un maillage déformé (skinning) sans recalcul. |
| D5 | **L'humidité est une entrée du solveur**, pas seulement une image : une goutte glisse plus facilement et perd moins de volume sur un chemin déjà mouillé. | C'est ce qui produit des rigoles au lieu de traits parallèles. |
| D6 | Les gouttes visibles sont de la **vraie géométrie instanciée**. Les traînées et la micro-condensation sont dessinées **dans le matériau du support**. | Les gouttes cassent la silhouette de près ; les traînées sont trop fines pour être maillées. |
| D7 | Les lecteurs évaluent les trajectoires **sur CPU** et remplissent un tampon d'instances. Pas de « texture d'animation » lue par un shader. | Voir §2.1. |
| D8 | Le séchage est **linéaire** dans le temps, partout (solveur et shaders). | Pas d'exponentielle : calcul exact, identique dans tous les langages. |
| D9 | Unités internes : **mètre, seconde, m³**, repère de l'objet, Y vers le haut (convention glTF). Conversion vers UE (cm, Z vers le haut) uniquement dans le plugin. | Une seule convention dans le format. |
| D10 | **Séparation stricte module indépendant ↔ pont Niagara.** Le cœur (`packages/core`, `packages/format`, et côté UE le module `DropSweat`) n'a aucune dépendance vers Niagara et produit une trame de données neutre (4×`vec4` par goutte + événements d'impact). Le pont Niagara vit dans un module optionnel `DropSweatNiagara`. | Le cœur reste réutilisable hors Unreal et dans Unreal sans Niagara, tout en permettant d'exploiter Niagara (rendu, éclaboussures secondaires, FX artistes) quand on le souhaite. |

### 2.1 Pourquoi pas une texture d'animation lue par shader

Une version antérieure du plan stockait `(triId, u, v)` dans une texture RGBA16F lue par un shader ou par Niagara. Trois défauts l'écartent :

1. Un flottant 16 bits ne représente exactement les entiers que jusqu'à 2 048 : un indice de triangle au-delà est corrompu.
2. On ne peut pas interpoler `(triId, u, v)` entre deux échantillons situés dans deux triangles différents. Il faut calculer les deux positions puis interpoler les positions.
3. Les états immobiles (goutte accrochée qui grossit) gaspillent des échantillons à pas fixe ; des clés datées sont bien plus compactes.

Le coût CPU attendu du lecteur est faible (quelques milliers d'interpolations par image) mais **doit être mesuré** (budgets au §11). Si la mesure le justifie, un chemin GPU pour supports statiques pourra être ajouté plus tard sans changer le format.

---

## 3. Vue d'ensemble

```text
            STUDIO WEB (apps/studio)                       JEU
┌──────────────────────────────────────────────┐
│ GLB ─► proxy soudé ─► solveur (core)         │
│              │            │                  │
│              │      aperçu live (three)      │
│              ▼                               │
│   bake : boucle périodique ─► fichier .dsweat│──┬─► lecteur Three.js  (@drop-sweat/three)
└──────────────────────────────────────────────┘  │      gouttes instanciées + matériau mouillé
                                                  │
                                                  └─► plugin UE 5.9     (unreal/…/DropSweat)
                                                         ├─ DropSweat (indépendant : évaluateur + ISM + wetness)
                                                         └─ DropSweatNiagara (optionnel : pont vers Niagara)
```

### 3.1 Arborescence du dépôt

```text
Drop_sweat/
├── PLAN.md                     ce document
├── README.md                   démarrage rapide (écrit à l'étape 0, tenu à jour)
├── package.json                racine pnpm (scripts : dev, test, bench, shots, build)
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── docs/
│   ├── FORMAT.md               contrat binaire du .dsweat (écrit à l'étape 2)
│   └── JOURNAL.md              mesures, écarts au plan, décisions prises en route
├── packages/
│   ├── core/                   maillage proxy, BVH, solveur, grille d'humidité. Zéro dépendance.
│   ├── format/                 lecture/écriture .dsweat + évaluateur de référence. Zéro dépendance.
│   ├── bake/                   enregistrement de boucle, clés, carte de traînées
│   └── three/                  @drop-sweat/three : rendu des gouttes, matériau mouillé, lecteur
├── apps/
│   └── studio/                 application Vite : réglage, aperçu, bake, export
├── tools/
│   ├── shots/                  captures d'écran automatiques (Playwright)
│   └── golden/                 fichiers de référence partagés TS ↔ C++
└── unreal/
    └── DropSweatHost/          projet UE 5.9 minimal qui héberge le plugin
        └── Plugins/DropSweat/  modules DropSweat (Runtime indépendant), DropSweatNiagara (Runtime optionnel) et DropSweatEditor (Editor)
```

### 3.2 Versions à épingler

`three@0.187.0`, `vite@8`, `vitest@5`, `typescript@7`, `tweakpane@4`. Importer le moteur depuis `three/webgpu` et le langage de shader depuis `three/tsl`.

API de r187 dont l'existence a été vérifiée dans le paquet npm (ne pas en supposer d'autres sans vérifier dans `node_modules/three/src`) :

- `WebGPURenderer` avec option `forceWebGL` ; `renderer.library.fromMaterial(material)` ;
- TSL : `Fn`, `uniform`, `attribute`, `instancedDynamicBufferAttribute`, `instancedArray`, `storage`, `texture`, `textureLoad`, `viewportSharedTexture`, `viewportMipTexture`, `viewportDepthTexture`, `materialColor`, `materialRoughness`, `materialNormal`, `normalMap`, `bumpMap`, `computeSkinning` ;
- `MeshPhysicalNodeMaterial` avec `transmissionNode`, `thicknessNode`, `iorNode`, et `backdropNode` sur `NodeMaterial` ;
- `SkinnedMesh.getVertexPosition(index, target)` (morph targets + os, sur CPU) ;
- `RoomEnvironment`, `GLTFLoader`, `GLTFExporter`, `KTX2Exporter`, `EXRExporter`, `utils/unwrapUVs.js`.

---

## 4. `packages/core` — maillage et solveur

Code pur, sans DOM, sans three. Il doit tourner à l'identique dans Node, dans un navigateur et dans un Web Worker.

### 4.1 Règles de déterminisme (contrat)

1. Pas de `Math.random`, `Date`, `performance.now` dans `core`.
2. Fonctions `Math` autorisées : `sqrt`, `abs`, `min`, `max`, `floor`, `ceil`, `trunc`, `fround`, `imul`, `sign`. **Interdites** : `sin`, `cos`, `tan`, `exp`, `log`, `pow`, `cbrt`, `atan2`, `hypot` (leur arrondi varie selon le moteur JavaScript). Les remplacer par `detmath.ts` : `dSin`, `dCos`, `dTan`, `dExp`, `dCbrt`, `dAtan2`, écrites uniquement avec `+ − × ÷` et `sqrt` (réduction d'argument + polynômes, Newton pour `dCbrt`). Précision visée : 1e-9 relatif.
3. Générateur aléatoire : `xoshiro128**` initialisé par `splitmix32(seed, stream)`, opérations 32 bits avec `Math.imul` et `>>> 0`. `float()` renvoie `(next() >>> 8) / 16777216`.
4. Bruit spatial : bruit de valeur 3D sur treillis, hachage entier `(ix, iy, iz, seed)`, interpolation par polynôme `3t² − 2t³`.
5. Pas de temps fixe `dt = 1/120 s`. Le temps est un entier `tick`.
6. Ordre d'itération canonique : gouttes par indice de case croissant ; les cases libres sont réattribuées par une pile (dernier libéré, premier réutilisé).
7. Ne jamais dépendre de l'ordre d'itération d'un `Map` ou d'un `Set`.
8. `stateHash()` : FNV-1a 32 bits sur `tick` puis, pour chaque goutte vivante dans l'ordre des cases, les octets de son état.

Un test doit comparer `stateHash()` après 2 400 ticks entre deux exécutions, et un fichier de hachages de référence (`tools/golden/hashes.json`) doit être vérifié en CI locale par `pnpm test`.

### 4.2 Préparation du maillage — `mesh/`

Entrée : `positions: Float32Array` (3 par sommet), `indices: Uint32Array`, optionnels `uvs: Float32Array`, `mask: Float32Array` (poids d'émission par sommet, 0 à 1).

1. **Soudure** (`weld.ts`) : quantifier les positions sur une grille de pas `ε = max(1e-6 m, 1e-6 × diagonale)`, fusionner par table de hachage. Produire `proxyPositions`, `proxyIndices`, `proxyToSource[]` (un sommet source par sommet proxy), `cornerSource[3·t + k]` (sommet source de chaque coin, pour retrouver les UV). Supprimer les triangles d'aire < 1e-14 m². Aucune décimation en v1 : les sommets du proxy sont exactement des sommets du maillage source, ce qui permet de rattacher le proxy au maillage du moteur par position (§5.5, §8.4). Avertir au-delà de 300 000 triangles.
2. **Adjacence** (`adjacency.ts`) : pour chaque arête `(min, max)`, la liste des triangles. Stocker par demi-arête `neighborTri[3·t + k]` et `neighborEdge[3·t + k]`. Arête de bord : `−1`. Arête partagée par plus de deux triangles : garder le voisin dont la normale est la plus proche et lever le drapeau `nonManifold`.
3. **Repères par triangle** (`frames.ts`) : origine `p0`, `e1 = normalize(p1 − p0)`, normale `n`, `e2 = n × e1`, coordonnées 2D des trois sommets, aire.
4. **BVH** (`bvh.ts`, écrit à la main, ~250 lignes, découpe à la médiane du plus grand axe, feuilles ≤ 4 triangles, tableau plat) : `raycast(origin, dir, tMax)`, `segmentHit(a, b)`, `closestPoint(p, maxDist, excludeTri)`.
5. **Sites d'émission** (`sites.ts`) : disque de Poisson par lancer de fléchettes. Tirer des points au hasard pondérés par `aire × masque`, accepter si aucun site accepté n'est à moins de `r = 0,7 / sqrt(siteDensity)` (distance 3D, grille de hachage). L'ordre d'acceptation est conservé : `rank = index / siteCount` sert plus tard au réglage d'intensité.
6. **Exposition à la pluie** (`exposure.ts`) : par triangle, fraction de 4 rayons lancés depuis le centre (décalés de 1e-4 m le long de la normale) dans la direction `−rainDir` qui ne touchent rien.
7. **Empreinte** (`fingerprint.ts`) : nombre de sommets, boîte englobante, hachage FNV des positions quantifiées triées. Sert à vérifier qu'un `.dsweat` est rejoué sur le bon maillage.

Pose animée : `setPose(deformedProxyPositions)` recalcule pour chaque triangle le repère déformé `(e1', e2', n')`. La marche sur la surface reste faite dans la géométrie de repos ; seule la gravité est projetée dans le repère déformé (`a = g·e1'`, `b = g·e2'`, `c = g·n'`) puis réutilisée dans le repère de repos (`a·e1 + b·e2`).

### 4.3 État d'une goutte

Tableaux typés parallèles, capacité `maxDrops` (8 192 par défaut) :

| Champ | Type | Sens |
|---|---|---|
| `tri` | Int32 | triangle du proxy |
| `b0`, `b1` | Float64 | coordonnées barycentriques (`b2 = 1 − b0 − b1`) |
| `vx, vy, vz` | Float64 | vitesse, tangente au triangle, repère objet |
| `vol` | Float64 | volume en m³ |
| `state` | Uint8 | `DEAD`, `PINNED` (accrochée), `RUNNING` (glisse), `HANGING` (sous un surplomb ou sur un bord) |
| `id` | Uint32 | identifiant unique croissant |
| `rank` | Float32 | 0 à 1, rang d'apparition pour le réglage d'intensité |
| `site` | Int32 | site d'émission, ou `−1` |
| `travel` | Float64 | distance parcourue depuis la dernière perle déposée |
| `birthTick` | Int32 | |

Les gouttes en chute libre ne sont pas dans ce tableau : ce sont des **arcs** balistiques dans une liste séparée (`p0`, `v0`, `vol`, `rank`, `tick0`).

Géométrie d'une goutte posée (calotte sphérique, angle de contact `θ`) : avec `τ = tan(θ/2)`, `c_θ = π·τ·(3 + τ²)/6`, le rayon de contact vaut `a = dCbrt(vol / c_θ)` et la hauteur `h = a·τ`. Contrôle : pour `θ = 60°`, `c_θ ≈ 1,0077`.

### 4.4 Un tick du solveur — ordre imposé

```text
1. émission        (sites de sueur, impacts de pluie, perles en attente)
2. croissance      (gouttes accrochées sur un site) et évaporation
3. forces          (gravité tangentielle, vent, déviation, attirance vers le mouillé)
4. accrochage      (PINNED ↔ RUNNING ↔ HANGING)
5. déplacement     (marche sur la surface, perte de volume, dépôt d'humidité, perles)
6. détachement     (surplombs, arêtes vives, bords) → création d'arcs
7. arcs            (vol balistique, impact par segmentHit)
8. fusion          (grille de hachage 3D)
9. nettoyage       (volume < volMin → DEAD), tick += 1
```

### 4.5 Modèle physique

Le but est un comportement juste à l'œil et réglable, pas une exactitude physique. Toutes les constantes ci-dessous sont des paramètres (§4.7) avec une valeur de départ **à régler à l'image**.

**Force motrice.** Pour un triangle de normale `n` : `g_t = g − (g·n)·n`. Le vent s'ajoute de la même manière. Facteur de pente `s = |g_t + vent_t| / |g|`. Facteur pendant `cosβ = max(0, (g·n)/|g|)` (positif quand la surface regarde vers le bas).

**Accrochage (hystérésis de l'angle de contact).** On compare `D = a²·s` au seuil `D_c = pinRadius² × wetF`, où `wetF = lerp(1, wetPinScale, w)` et `w` est l'humidité sous la goutte (§4.6).

- `PINNED → RUNNING` si `D > D_c`.
- `RUNNING → PINNED` si `D < stopFactor × D_c` (0,7 par défaut, pour éviter le clignotement).

`pinRadius` est donc le rayon de contact à partir duquel une goutte se met à glisser sur une paroi verticale sèche.

**Vitesse.** Une goutte qui glisse atteint vite une vitesse limite proportionnelle au dépassement du seuil : `U = min(maxSpeed, mobility × (D − D_c) / pinRadius²)`. La vitesse se rapproche de `U·dir` avec une constante de temps `velTau` : `v += (U·dir − v) × kv`, `kv = 1 − dExp(−dt/velTau)` calculé une fois.

**Direction.** `base = normalize(g_t + vent_t)`, `lat = n × base`. Puis `dir = normalize(base + lat × (wander + attract))` :

- `wander = wanderAmp × bruit(p_repos × wanderFreq, seed)` avec un bruit dans `[−1, 1]` évalué à la position **de repos** (il colle à la surface) ;
- `attract = wetAttract × clamp(w_gauche − w_droite, −1, 1)` où les deux humidités sont lues dans la grille (§4.6) aux points `p + 2a·base ± 1,5a·lat`. La goutte tourne vers le côté le plus mouillé.

**Marche sur la surface** (`walk.ts`). Déplacement `d = v × dt` dans le plan du triangle, traité en 2D dans le repère du triangle :

1. chercher la première arête coupée par le segment `p → p + d` (en excluant l'arête par laquelle on vient d'entrer) ;
2. aucune : `p += d`, terminé ;
3. sinon avancer jusqu'à l'arête, passer au triangle voisin (même point 3D, paramètre d'arête inversé), et faire tourner le reste du déplacement **et la vitesse** autour de l'arête : garder la composante le long de l'arête, reporter la composante perpendiculaire sur la perpendiculaire à l'arête dans le plan du nouveau triangle, orientée vers l'intérieur ;
4. rentrer d'un `ε = 1e-9` à l'intérieur, recommencer (32 traversées au plus par tick).

Arête de bord : la goutte s'arrête sur l'arête, ne garde que la composante de vitesse le long de l'arête et passe `HANGING`. Avant cela, tenter un **saut de coque** : `closestPoint(p + a·dir, a, tri courant)` ; si un triangle d'une autre coque est à moins de `a`, la goutte y est transférée (utile pour les objets faits de plusieurs pièces).

**Perte de volume dans la traînée.** `vol −= filmThickness × (2a × trailWidth) × |v| × dt × (1 − wetLossReduce × w)`. Sur un chemin déjà mouillé la goutte perd peu : elle va plus loin, ce qui renforce les rigoles.

**Perles de traînée.** Quand `travel` dépasse un intervalle tiré entre `beadSpacingMin` et `beadSpacingMax` et que `|v| > beadMinSpeed`, déposer une goutte `PINNED` de volume `beadFraction ×` (volume perdu depuis la dernière perle), au point courant, de rang égal à celui de la goutte mère. Remettre `travel` à zéro.

**Évaporation.** `vol −= evaporation × a² × dt` pour toute goutte. Les perles disparaissent en quelques secondes, les grosses gouttes durent.

**Fusion.** Grille de hachage 3D en position de repos, cellule `2 × rayon maximal courant`. Deux gouttes fusionnent si `distance < (a_i + a_j) × mergeFactor` et `n_i·n_j > 0,3` (pas de fusion à travers une paroi mince). La plus volumineuse survit (à égalité, le plus petit `id`) : `vol` additionnés, vitesse pondérée par les volumes, `rank = min(rank_i, rank_j)`, position du survivant inchangée. L'accrochage est réévalué au tick suivant : une goutte qui dépasse le seuil après fusion se met à glisser, sans règle spéciale.

**Surplombs et bords.**

- Sous une surface (`cosβ > 0`) la gravité tangentielle amène les gouttes vers les points bas, où elles s'arrêtent et s'accumulent par fusion.
- Détachement : si `a² × cosβ > hangRadius²`, une fraction `detachFraction` du volume part en arc (vitesse initiale = vitesse de la goutte), le reste demeure accroché.
- Arête vive : en franchissant une arête convexe dont l'angle dépasse `edgeAngle` avec `|v| > edgeEscapeSpeed`, la goutte quitte la surface (arc). Sinon elle contourne l'arête.
- Sur un bord, `cosβ` est remplacé par `max(cosβ, g·sortie/|g|)` où `sortie` est la perpendiculaire à l'arête dans le plan, dirigée hors du triangle.

**Arcs.** `p(τ) = p0 + v0·τ + ½·g·τ²`, repère objet. À chaque tick, `segmentHit` entre la position précédente et la nouvelle. Impact : une goutte de surface reçoit `landKeep ×` volume au point d'impact (elle fusionnera normalement avec ses voisines), et `splashBeads` perles de volume aléatoire se partagent le reste dans le même triangle. Sans impact après `maxFallTime` : l'arc disparaît.

**Émission « sueur / condensation ».** Chaque site fait grossir une goutte `PINNED` : `vol += growthRate × facteurSite × masque × dt`, `facteurSite` tiré une fois dans `[0,3 ; 1,7]`. Quand la goutte quitte le site (glisse, fusionne ailleurs ou meurt), le site attend un délai tiré dans `[siteDelayMin, siteDelayMax]` puis recommence. Le rang de la goutte est le rang du site.

**Émission « pluie ».** Débit physique : `impacts par seconde = (rainRate / 3,6e6) × aire exposée / volume moyen d'une goutte`. Triangle tiré par table d'alias pondérée par `aire × max(0, −n·rainDir) × exposition`, point barycentrique uniforme, rayon de goutte tiré dans `[rainRadiusMin, rainRadiusMax]`, rang tiré au hasard. L'impact crée une goutte de surface de ce volume.

**Vent.** Vecteur constant modulé par une rafale : `vent(t) = wind × (1 + gustAmp × bruit1D(t × gustFreq))`. Le bruit 1D doit être **périodique sur la durée de boucle** (indices de treillis pris modulo `gustFreq × loopDuration`, arrondi à l'entier).

### 4.6 Grille d'humidité du solveur — `wetgrid.ts`

Grille 3D clairsemée en **position de repos**, pas `wetCell` (1 mm par défaut), indépendante de la taille des triangles.

- Table de hachage à adressage ouvert sur tableaux typés : `keys: Int32Array` (hachage de `(ix, iy, iz)`, avec les trois indices stockés pour lever les collisions), `value: Float32Array`, `tick: Int32Array`. Capacité puissance de deux, redimensionnement par re-hachage à 60 % de charge.
- Lecture : `w = clamp(value − (tickCourant − tick) × dt / dryTime, 0, 1)`.
- Écriture (dépôt) : toute goutte `RUNNING` écrit `1` dans les cellules situées à moins de `a × trailWidth` de son centre, à chaque tick où elle a avancé d'au moins `wetCell / 2`.
- En mode enregistrement (§6), chaque cellule conserve en plus les instants de ses deux derniers passages distincts (séparés de plus de 0,5 s).

### 4.7 Paramètres (schéma `params.ts`, sérialisé en JSON)

Valeurs de départ, à régler. Les unités font partie du contrat.

| Groupe | Paramètre | Défaut | Unité | Rôle |
|---|---|---|---|---|
| global | `seed` | 1 | — | graine |
| | `gravity` | (0, −9,81, 0) | m/s² | repère objet |
| | `maxDrops` | 8192 | — | capacité |
| | `contactAngle` | 60 | degrés | forme des gouttes posées |
| émission | `mode` | `sweat` | — | `sweat` ou `rain` (cumulables plus tard) |
| | `siteDensity` | 15000 | sites/m² | sueur |
| | `growthRate` | 4e-10 | m³/s | sueur, par site |
| | `siteDelayMin/Max` | 0,5 / 4 | s | sueur |
| | `rainRate` | 8 | mm/h | pluie |
| | `rainDir` | (0, −1, 0) | — | pluie, normalisé |
| | `rainRadiusMin/Max` | 0,5 / 1,5 | mm | pluie |
| glisse | `pinRadius` | 1,6 | mm | seuil de mise en mouvement |
| | `wetPinScale` | 0,25 | — | seuil sur surface mouillée |
| | `stopFactor` | 0,7 | — | hystérésis d'arrêt |
| | `mobility` | 0,15 | m/s | vitesse par unité de dépassement |
| | `maxSpeed` | 1,5 | m/s | plafond |
| | `velTau` | 0,05 | s | inertie |
| | `wanderAmp` / `wanderFreq` | 0,35 / 120 | — / m⁻¹ | déviation organique |
| | `wetAttract` | 0,8 | — | attirance vers le mouillé |
| | `wind`, `gustAmp`, `gustFreq` | (0,0,0), 0,3, 0,5 | m/s², —, Hz | vent |
| traînée | `filmThickness` | 8e-6 | m | épaisseur du film laissé |
| | `trailWidth` | 0,6 | × a | largeur du film |
| | `wetLossReduce` | 0,8 | — | économie de volume sur mouillé |
| | `dryTime` | 8 | s | séchage linéaire ; très grand = traînées permanentes (sang, huile) |
| | `wetCell` | 1 | mm | pas de la grille |
| | `beadSpacingMin/Max` | 3 / 12 | mm | perles |
| | `beadFraction` | 0,5 | — | perles |
| | `beadMinSpeed` | 0,03 | m/s | perles |
| | `evaporation` | 1e-5 | m/s | |
| fusion | `mergeFactor` | 0,9 | — | |
| | `mergeBlend` | 0,1 | s | transition d'absorption au rendu (live et clés du bake), raccourcie avec la vitesse de la survivante (instantanée à 5 cm/s), sans effet sur le solveur ; 0 = instantanée |
| surplomb | `hangRadius` | 2,8 | mm | seuil de chute |
| | `detachFraction` | 0,8 | — | |
| | `edgeAngle` | 50 | degrés | arête vive |
| | `edgeEscapeSpeed` | 0,25 | m/s | |
| chute | `maxFallTime` | 1,5 | s | |
| | `landKeep` | 0,7 | — | |
| | `splashBeads` | 2 | — | |
| nettoyage | `volMin` | 1e-13 | m³ | en dessous, la goutte meurt |

Presets livrés (fichiers JSON dans `packages/core/presets/`) : `sweat`, `condensation`, `lightRain`, `storm`, `viscous` (traînées permanentes, `mobility` basse).

### 4.8 API publique de `core`

```ts
const proxy = buildProxy({ positions, indices, uvs?, mask? });   // §4.2
const sim = new DropSim(proxy, params);
sim.setGravity(x, y, z);            // repère objet, modifiable à chaque tick
sim.setPose(deformedPositions?);    // optionnel
sim.step();                         // un tick de 1/120 s
sim.drops                           // vue en lecture sur les tableaux d'état
sim.arcs                            // arcs en vol
sim.wet                             // grille d'humidité (lecture)
sim.stateHash();
sim.stats                           // compteurs : vivants, en mouvement, émis, fusionnés, tombés
sim.volumeLedger                    // émis, déposé, évaporé, sorti : pour le test de conservation
```

### 4.9 Tests de `core` (vitest, exécutés par `pnpm test`)

| Test | Critère |
|---|---|
| `detmath` | écart < 1e-9 relatif face à `Math.*` sur 10 000 valeurs |
| soudure | cube à 24 sommets → 8 sommets, 12 triangles, 18 arêtes, aucune arête de bord |
| adjacence | icosphère : chaque arête a exactement 2 triangles |
| marche | sur une icosphère de rayon 1, à vitesse imposée et sans force, après 10 000 pas : la goutte reste sur un triangle (écart au plan < 1e-9) et la vitesse garde sa norme à 1e-9 près |
| marche | sur un plan triangulé, la trajectoire est une droite à 1e-9 près quel que soit le découpage |
| BVH | 1 000 rayons : même résultat que la recherche exhaustive |
| conservation | `émis = vivants + déposé + évaporé + sorti` à 1e-9 relatif après 2 400 ticks |
| santé | aucun `NaN`, toutes les barycentriques dans `[−1e-9, 1 + 1e-9]` |
| déterminisme | même `stateHash` sur deux exécutions ; égal à la valeur de `tools/golden/hashes.json` |
| accrochage | sur un plan incliné sec, une goutte de rayon `0,9 × pinRadius/√s` reste immobile, une de `1,1 ×` glisse |
| rigole | deux gouttes lâchées à 6 mm d'écart latéral sur un plan vertical : la seconde rejoint la traînée de la première en moins de 10 cm |
| surplomb | sous un plan horizontal, une goutte dépassant `hangRadius` se détache et crée un arc |

Banc de mesure `pnpm bench` : temps moyen par tick pour 500, 2 000, 4 000 gouttes dont 25 % en mouvement, sur une sphère de 20 000 triangles. Écrire le résultat dans `docs/JOURNAL.md`.

---

## 5. `packages/three` — rendu et lecteur Three.js

### 5.1 Géométrie d'une goutte — `DropField`

Une seule géométrie « dôme unité » instanciée : demi-sphère paramétrée par un angle polaire `φ ∈ [0, π/2]` et un azimut. Deux résolutions : 6 anneaux × 12 secteurs (studio, gros plan) et 3 × 8 (jeu).

Attributs par instance, envoyés par `instancedDynamicBufferAttribute` (4 × vec4, pas de matrice) :

- `iPosRadius` : position (repère du support) + rayon de contact `a` ;
- `iNormalStretch` : normale du support + étirement (1 à 4) ;
- `iDirPend` : direction du mouvement dans le plan + facteur pendant (0 à 1) ;
- `iMisc` : opacité de fondu (rang, distance), type (0 posée, 1 en vol), graine, asymétrie.

Déformation dans `positionNode` (fonction TSL `deform(local)`) :

1. calotte : `φ' = φ × θ/(π/2)`, `R = a/sin θ`, `ρ = R·sin φ'`, `z = R·(cos φ' − cos θ)` ;
2. glisse : la moitié arrière est allongée (`x' = x < 0 ? x × stretch : x`), la hauteur est basculée vers l'avant (`z × (1 + asym × x/a)`) ;
3. pendante : `z × (1 + 1,2 × pend)` et resserrement du col (`ρ × (1 − 0,25 × pend × z/h)`) ;
4. en vol : sphère de même volume, étirée le long de la vitesse.

Normale : évaluer `deform` au sommet et en deux points voisins du paramétrage, produit vectoriel (dans le vertex shader, via `normalNode`).

### 5.2 Matériau des gouttes

`MeshPhysicalNodeMaterial`, `roughness ≈ 0,02`, `ior = 1,333`. Deux variantes à comparer par capture d'écran, garder la meilleure (noter le choix et le coût dans le journal) :

- **A** : `transmission = 1` avec `thickness` proportionnelle à `h` ;
- **B** : `backdropNode = viewportTexture(screenUV + décalage)`, un seul nœud pour tous les champs de gouttes (une copie de l'image par rendu, lot 6.5f), le décalage venant de la normale en espace écran, plus un terme de Fresnel.

Ajouts communs : teinte d'absorption pour les presets visqueux (`attenuationColor`), croissant lumineux à l'opposé de la lumière principale (fausse caustique), fondu par `iMisc.x`.

Éclairage du Studio : `RoomEnvironment` par PMREM (aucun fichier à télécharger) + une lumière directionnelle orientable. Sans environnement, les gouttes n'ont pas de reflet et paraissent fausses.

### 5.3 Matériau du support — `applyWetness(mesh, wetSource, options)`

1. Obtenir un matériau à nœuds : si `mesh.material` n'en est pas un, le convertir avec `renderer.library.fromMaterial(material)` (vérifier le résultat ; à défaut, créer un `MeshPhysicalNodeMaterial` et recopier textures et constantes).
2. Lire l'humidité `wet ∈ [0, 1]` et `sinceWet` (temps écoulé depuis le dernier passage) depuis la carte (§5.4), par **4 lectures `textureLoad` et interpolation bilinéaire faite à la main sur l'humidité évaluée**. Ne jamais interpoler les instants eux-mêmes : entre deux texels d'instants différents, la valeur intermédiaire n'a pas de sens.
3. Modifier :
   - `colorNode = materialColor × mix(1, darken, wet × porosity)` (`darken` 0,6 ; `porosity` 0 pour le métal, 1 pour le tissu ou la pierre, ~0,3 pour la peau) ;
   - `roughnessNode = mix(materialRoughness, wetRoughness (0,08), wet)` ;
   - relief des traînées : hauteur `wet × filmHeight`, normale par différences finies sur les 4 lectures ;
   - `clearcoatNode = wet` quand le matériau est physique.
4. **Micro-condensation** (option) : petites gouttes procédurales dans le shader, par cellules hachées en espace UV (rayon 0,1 à 0,4 mm, converti par la densité de texels fournie dans les métadonnées). Présence `= intensity × masque × saturate(sinceWet / regrowTime)` : une goutte qui passe les efface, elles repoussent ensuite.

### 5.4 Carte d'humidité visuelle

Structure commune au live et au fichier : par texel, deux passages `(instant, force)`.

- **Live (Studio)** : `DataTexture` flottante mise à jour par le rasteriseur CPU (§6.3) en 512² ou 1024², envoyée quand elle a changé. `wet = force × saturate(1 − (maintenant − instant)/dryTime)`.
- **Fichier** : RGBA8 (`R = t1/T`, `G = t2/T`, `B = force1`, `A = force2`), instants pris modulo la durée de boucle `T`. `wet = max_p force_p × saturate(1 − mod(τ − t_p, T)/dryTime)`.

Exigence : le support doit avoir un jeu d'UV **sans chevauchement** (canal choisi dans les options : `uv` ou `uv1`). Sinon voir l'étape 4 (dépliage automatique ou humidité par sommet).

### 5.5 Lecteur — `DropSweatPlayer`

```ts
const asset = await loadDropSweat(url);
const player = new DropSweatPlayer(asset, hostMesh, { renderer, uvChannel: 'uv', quality: 'game' });
player.intensity = 0.6;   // 0..1 : part des gouttes visibles + force de l'humidité
player.timeScale = 1.0;   // vitesse de lecture
player.dryness = 0.0;     // 0..1 : séchage forcé (abri)
player.update(deltaSeconds, camera);   // à chaque image
player.dispose();
```

- Rattachement au maillage : associer chaque sommet du proxy au sommet du `hostMesh` le plus proche en position de repos (grille de hachage). Vérifier l'empreinte ; avertir si l'écart dépasse 0,5 mm.
- Support statique : positions et normales de toutes les clés précalculées au chargement.
- Support `SkinnedMesh` : position d'une clé = interpolation barycentrique de `hostMesh.getVertexPosition()` sur les trois sommets associés, avec un cache par sommet et par image.
- Évaluation : `TrackEvaluator` de `packages/format` (§6.5) remplit les quatre tampons d'instances, puis `count` est ajusté.
- Niveaux de détail selon la distance caméra / taille à l'écran : **0** gouttes + humidité + micro-condensation ; **1** les gouttes fondent par taille croissante, l'humidité reste ; **2** humidité moyenne constante (une valeur des métadonnées), plus aucune évaluation de piste. Les seuils sont des options.
- Intensité : une goutte est visible si `rank < intensity`, avec un fondu de rayon sur `smoothstep(rank, rank + 0,05, intensity)`.

---

## 6. `packages/bake` et `packages/format` — la boucle et le fichier

### 6.1 Enregistrer une boucle sans raccord

Durée `T = loopDuration` (20 s par défaut, 5 à 60 s).

1. **Forçage périodique** : au début de chaque période, réinitialiser les générateurs aléatoires d'émission et de dynamique avec la même graine. Le calendrier d'émission est donc identique d'une période à l'autre ; le bruit spatial est fixe ; le vent est périodique.
2. Simuler période après période. À chaque fin de période, calculer `stateHash()` (hors compteur de tick et identifiants).
3. **Boucle exacte** : si le hachage est égal à celui de la période précédente, enregistrer la période suivante. L'état à `T` est identique à l'état à `0` : aucun raccord visible.
4. **Boucle approchée** : après `maxPeriods` (8) sans convergence, enregistrer la dernière période ainsi :
   - les gouttes déjà vivantes au début de la période (héritées de la précédente) ne sont **pas** enregistrées ;
   - les gouttes nées dans la période et encore vivantes à `T` continuent d'être simulées et enregistrées jusqu'à leur mort, au plus jusqu'à `2T` ;
   - toute piste coupée reçoit un fondu de rayon de 0,3 s.
   Le rapport de bake indique « exacte » ou « approchée (n pistes raccordées) ».
5. Règle de lecture unique pour les deux cas : une piste couvre `[t0, t1]` avec `0 ≤ t0 < T` et `t1 ≤ 2T`. À l'instant `τ ∈ [0, T)`, elle est visible si `t0 ≤ τ < t1` ou `t0 ≤ τ + T < t1`.

### 6.2 Clés d'une piste

Une clé est émise :

- à chaque changement d'état, à la naissance et à la mort ;
- pendant la glisse, à la cadence `keyRate` (30 Hz par défaut) ;
- pour une goutte immobile, quand son rayon a changé de plus de 2 % depuis la dernière clé ;
- à chaque fusion (le rayon et le rang du survivant changent).

Une goutte en chute est un **arc analytique** (pas de clés) : point d'ancrage `(tri, u, v)`, `v0`, `g`, durée, rayon, rang.

### 6.3 Carte de traînées — `WetMapRasterizer`

1. Une fois : rasteriser chaque triangle du proxy dans l'espace UV du support (UV par coin via `cornerSource`) et stocker pour chaque texel sa position de repos. Ranger les texels dans des cellules 3D (structure compacte : décalages + liste triée).
2. À chaque tampon (goutte en mouvement, cadence `keyRate`) : parcourir les cellules qui touchent la sphère de rayon `a × trailWidth`, tester la distance de chaque texel, écrire `(instant, force)` en gérant les deux passages.
3. À la fin : dilatation de 4 texels autour des îlots UV pour que le filtrage ne fasse pas apparaître les coutures.

Le même code sert l'aperçu live (basse résolution) et le bake (1024² ou 2048²).

### 6.4 Fichier `.dsweat`

Binaire petit-boutiste, par blocs. Le contrat exact (décalages, tailles) est écrit dans `docs/FORMAT.md` à l'étape 2 et ne change plus sans incrément de version.

```text
en-tête : "DSWT" (4 octets), version u32, nombre de blocs u32
bloc    : code 4 caractères, longueur u32, données, bourrage à 4 octets
```

| Bloc | Contenu |
|---|---|
| `META` | JSON UTF-8 : paramètres complets, `loopDuration`, `tickRate`, compteurs, empreinte du maillage, type de boucle, humidité moyenne, densité de texels, unités |
| `PXPS` | positions du proxy, `f32 × 3 × nSommets` |
| `PXIX` | indices du proxy, `u32 × 3 × nTriangles` |
| `PXUV` | UV par coin, `f32 × 2 × 3 × nTriangles` (optionnel) |
| `TRKS` | pistes, 24 octets : `t0 u32` (tick), `t1 u32`, `keyStart u32`, `keyCount u32`, `id u32`, `flags u16`, `rank0 u8`, réservé `u8` |
| `KEYS` | clés, 16 octets : `tick u16` (depuis `t0`), `radius u16` (µm), `tri u32`, `u u16`, `v u16` (normalisés), `stretch u8`, `state u8`, `rank u8`, `pend u8` |
| `ARCS` | arcs, 48 octets : `t0 u32`, `durée u32` (ticks), `tri u32`, `u f32`, `v f32`, `v0 f32 × 3`, `g f32 × 3`, `radius u16`, `rank u8`, réservé `u8` |
| `WETM` | `largeur u32`, `hauteur u32`, puis RGBA8 |
| `MASK` | masque d'émission R8, mêmes dimensions (optionnel) |

Contrôle de taille dans l'interface : afficher le poids du fichier et le nombre de clés. Ordre de grandeur attendu pour 2 000 gouttes sur 20 s : 2 à 4 Mo. À mesurer.

### 6.5 Évaluateur de référence — `TrackEvaluator`

Unique source de vérité du comportement de lecture, en TypeScript ; le C++ du plugin en est un portage ligne à ligne.

```ts
interface SurfaceSampler { position(tri, u, v, out); normal(tri, u, v, out); }
evaluator.evaluate(tauSeconds, intensity, sampler, out /* tampons d'instances */): number /* instances */
```

- Un curseur par piste (avance amortie en O(1) quand le temps est monotone), recherche dichotomique après un saut.
- Entre deux clés : calculer les deux positions par le `SurfaceSampler`, interpoler linéairement position, rayon, étirement, facteur pendant ; normale interpolée puis normalisée ; direction `= normalize(p₂ − p₁)` projetée dans le plan (conserver la précédente si la distance est nulle).
- Arc : `p = ancre(pose courante) + v0·s + ½·g·s²`.
- Événements d'impact : en donnant `prevTauSeconds` (optionnel), l'évaluateur remonte aussi les arcs dont la fin tombe dans `(prevTau, tau]` (position d'impact, normale estimée, vitesse à l'impact, rayon, rang). Utile autant pour déclencher des éclaboussures/particules secondaires (Niagara dans UE, particules dans Three.js) que pour un son ponctuel.

Fichier de référence : `tools/golden/sphere-sweat.dsweat` + `sphere-sweat.eval.json` (instances attendues à 20 instants). Utilisé par les tests TS et C++.

---

## 7. `apps/studio` — l'outil d'édition

Application Vite, une page.

### 7.1 Scènes de test intégrées (générées par code)

| Scène | Sert à vérifier |
|---|---|
| `plane` plan incliné réglable | seuil d'accrochage, rigoles, vitesse |
| `sphere` | écoulement autour d'une forme, accumulation au pôle bas, chute |
| `torus` | surplombs intérieurs |
| `ledge` bloc avec rebord et dessous plat | arêtes vives, gouttes pendantes, impact en contrebas |
| `can` cylindre fermé | condensation sur objet froid |
| `glb` fichier glissé-déposé | cas réel ; un buste scanné existe dans `I:\03_Code\07_Clone\kerguehennec_library\carra_bust` (le copier dans un dossier de test ignoré par Git, ne pas le modifier) |

### 7.2 Interface (Tweakpane)

Panneaux : **Scène** (maillage, rotation du support, lumière), **Émission**, **Glisse**, **Traînées**, **Surplombs**, **Aspect** (matériau des gouttes, assombrissement, micro-condensation), **Bake** (durée, cadence des clés, résolution de la carte, bouton, rapport, téléchargement), **Diagnostic** (proxy en fil de fer, sites, couleur par état, grille d'humidité, compteurs, ms par tick, ms de rendu).

Commandes de lecture : lecture/pause, pas à pas, redémarrage, vitesse ×0,25 à ×4. Après un bake : bascule « live / fichier » pour comparer côte à côte.

Le solveur live tourne sur le fil principal tant que son coût reste sous 4 ms par image ; le bake tourne dans un Web Worker avec barre de progression (pas de `SharedArrayBuffer`, tampons transférés).

### 7.3 État reproductible par URL

`?scene=ledge&preset=lightRain&seed=3&t=8&cam=front&shot=1` : charge la scène, avance la simulation jusqu'à `t` secondes sans rendu, place la caméra, puis signale `window.__ready = true`. `&webgl=1` force le repli WebGL2. C'est ce qui permet les captures automatiques.

### 7.4 Captures automatiques — `tools/shots`

Script Playwright (`pnpm shots`) : lance le serveur, ouvre une liste d'URL de référence dans Chrome avec WebGPU, attend `__ready`, enregistre des PNG dans `tools/shots/out/`. **L'exécutant doit regarder ces images après chaque jalon visuel** et comparer aux images précédentes. Si WebGPU échoue sans écran, utiliser un Chrome visible ou `&webgl=1`, et le noter dans le journal.

---

## 8. `unreal/DropSweatHost/Plugins/DropSweat` — plugin UE 5.9

Modèle à suivre pour la structure, la génération de contenu par commandlet et les commandes de compilation : le plugin `I:\03_Code\07_Clone\Modern-grass-plugin\unreal\Prairies` et le document `I:\03_Code\07_Clone\Grass-Unreal-Threejs\HANDOFF.md` (lecture seule, ne rien y modifier).

### 8.1 Modules

Architecture à **trois modules** pour garder le cœur strictement indépendant de Niagara (et réutilisable ailleurs ou dans un projet sans Niagara) :

- `DropSweat` (Runtime, **indépendant**) : asset, liaison, évaluateur (`FDropSweatEvaluator`), trame de sortie neutre (`FDropSweatFrame`), composant autonome (`UDropSweatComponent` avec rendu ISM activable/désactivable). Aucune dépendance éditeur, aucune dépendance Niagara, aucun code tiers. Compatible consoles par construction.
- `DropSweatNiagara` (Runtime, **optionnel**) : dépend de `DropSweat` et du plugin `Niagara` (jamais l'inverse). Lit `FDropSweatFrame` depuis `UDropSweatComponent` et alimente un `UNiagaraComponent` (rendu des gouttes par Mesh Renderer Niagara et/ou FX secondaires sur les impacts d'arcs). Peut être désactivé ou retiré sans casser `DropSweat`.
- `DropSweatEditor` (Editor) : import du `.dsweat`, construction de la liaison, commandlet de génération du contenu, tests d'automatisation.

### 8.2 Classes

| Module | Classe | Rôle |
|---|---|---|
| `DropSweat` | `UDropSweatAsset : UDataAsset` | contenu du fichier : pistes, clés, arcs, proxy, métadonnées ; référence la texture de traînées |
| `DropSweat` | `UDropSweatBinding : UDataAsset` | liaison entre un asset et **un** maillage UE : conversion de repère trouvée, et pour un maillage squelettique les os et poids de chaque sommet du proxy |
| `DropSweat` | `FDropSweatEvaluator` | portage C++ pur de `TrackEvaluator` (sans dépendance moteur de rendu) |
| `DropSweat` | `FDropSweatFrame` | trame évaluée à l'instant courant : 4 tableaux plats `TArray<FVector4f>` (`PosRadius`, `NormalStretch`, `DirPend`, `Misc`, même format que Three.js, convertis en cm / Z-up) + `TArray<FDropSweatImpact>` (impacts d'arcs sur le pas courant) |
| `DropSweat` | `UDropSweatComponent : USceneComponent` | à poser sur l'acteur ; cible un `UStaticMeshComponent` ou `USkeletalMeshComponent` ; évalue `FDropSweatFrame` ; possède un `UInstancedStaticMeshComponent` transitoire optionnel (`bRenderWithInstancedMesh`) |
| `DropSweatNiagara` | `UDropSweatNiagaraBridge : UActorComponent` | se branche sur un `UDropSweatComponent` et un `UNiagaraComponent` ; pousse `FDropSweatFrame` dans les paramètres `User.*` de Niagara via `UNiagaraDataInterfaceArrayFunctionLibrary` (API vérifiées en UE 5.9 : `SetNiagaraArrayVector4(UNiagaraComponent*, FName, TConstArrayView<FVector4f>)`, `SetVariableInt`, `SetVariableFloat`) |
| `DropSweatEditor` | `UDropSweatAssetFactory : UFactory` | importe `.dsweat` ; crée la `UTexture2D` de traînées (`TC_VectorDisplacementmap`, sRGB désactivé, sans mip, filtrage au plus proche) |
| `DropSweatEditor` | `UDropSweatBuildCommandlet` | `-run=DropSweatBuild` : génère et enregistre le contenu autonome du plugin |

Option de performance dans `DropSweatNiagara` : si le profilage montre que la copie des 4 tableaux `FVector4f` via `SetNiagaraArrayVector4` dépasse le budget (§11), ajouter un `UNiagaraDataInterfaceDropSweat` (héritant de `UNiagaraDataInterface`, méthodes vérifiées en UE 5.9 : `GetFunctionsInternal`, `GetVMExternalFunction`) qui lit directement `FDropSweatFrame` sans copie.

### 8.3 Fonctionnement des composants

- Propriétés exposées sur `UDropSweatComponent` (Blueprint, lecture/écriture) : `Asset`, `Binding`, `TargetMesh`, `Intensity`, `TimeScale`, `Dryness`, `MaxDrawDistance`, seuils de niveau de détail, `bAutoPlay`, `bRenderWithInstancedMesh` (défaut `true`).
- Accès découplé : `GetCurrentFrame()` + événement post-évaluation (`FOnDropSweatEvaluated`) permettant à `UDropSweatNiagaraBridge` — ou à tout autre consommateur gameplay/FX — de consommer les gouttes et impacts sans couplage inverse.
- Tick après l'animation de la cible (`AddTickPrerequisiteComponent`), groupe de tick postérieur à la mise à jour des poses. Vérifier qu'il n'y a pas une image de retard sur un personnage animé.
- À chaque image : choisir le niveau de détail ; évaluer les pistes et impacts dans `FDropSweatFrame` ; si `bRenderWithInstancedMesh` est actif, remplir les transformations par `BatchUpdateInstancesTransforms` (surcharge avec transformations précédentes si disponible, sinon `bTeleport = false`, pour des vecteurs de mouvement corrects) et les données par instance (`SetNumCustomDataFloats(4)`) : fondu, facteur pendant, graine, asymétrie.
- Mode Niagara (`UDropSweatNiagaraBridge`) : trois usages possibles sans changer l'asset :
  1. **Niagara seul** (`bRenderWithInstancedMesh = false`) : un Mesh Renderer Niagara dessine les gouttes à partir des 4 tableaux `User.Drop*` (utile pour ajouter du bruit, des variations de matériaux ou un pipeline FX unifié).
  2. **Hybride** (`bRenderWithInstancedMesh = true` + Niagara sur les impacts uniquement) : l'ISM gère les gouttes de surface à coût minimal, Niagara consomme `User.ImpactPosRadius` / `User.ImpactVelocity` pour générer des éclaboussures secondaires et de la fine brume.
  3. **Autonome sans Niagara** : module `DropSweatNiagara` non utilisé.
- Contrat des paramètres `User.*` poussés par `UDropSweatNiagaraBridge` :
  - `User.DropCount` (`int32`), `User.DropPosRadius` (`Array<Vector4>`), `User.DropNormalStretch` (`Array<Vector4>`), `User.DropDirPend` (`Array<Vector4>`), `User.DropMisc` (`Array<Vector4>`) ;
  - `User.ImpactCount` (`int32`), `User.ImpactPosRadius` (`Array<Vector4>`), `User.ImpactVelocity` (`Array<Vector4>`) ;
  - `User.Intensity`, `User.LoopTime`, `User.Dryness` (`float`).
- La forme (en mode ISM) vient de l'échelle non uniforme de l'instance (`a`, `a × stretch`, `h`) appliquée au dôme unité.
- Paramètres envoyés au matériau du support par `UMaterialInstanceDynamic` ou `CustomPrimitiveData` : temps de boucle, intensité, sécheresse, durée de boucle, durée de séchage.
- Support statique : positions des clés précalculées dans le repère du maillage au chargement.
- Support squelettique : skinning fait par le composant lui-même à partir des os et poids stockés dans la liaison, des transformations `GetComponentSpaceTransforms()` et des matrices inverses de la pose de référence. Ne traiter que les sommets utilisés par les gouttes visibles, avec un cache par image. Aucune lecture des tampons de rendu : pas besoin de l'option « Allow CPU Access », et cela fonctionne en build cuisiné. Limite connue de la v1 : les morph targets sont ignorés.

### 8.4 Construction de la liaison (éditeur)

1. Lire les sommets du LOD 0 du maillage UE (pose de référence pour un squelettique).
2. **Trouver la conversion de repère** au lieu de la supposer : essayer les 48 permutations signées d'axes × les échelles 1 et 100, sur 500 sommets du proxy, et garder celle qui minimise la distance au sommet UE le plus proche. Échec explicite si le résidu dépasse 0,5 mm (maillage différent de celui du bake).
3. Pour un squelettique : pour chaque sommet du proxy, recopier les os et poids du sommet UE le plus proche.
4. Enregistrer la `UDropSweatBinding` à côté de l'asset.

### 8.5 Contenu généré par le commandlet

Rien n'est fabriqué à la main dans l'éditeur ; tout est régénérable par `-run=DropSweatBuild`.

- `SM_DropCap_Hi`, `SM_DropCap_Lo` : dômes unité créés par `FMeshDescription`.
- `M_DropSweat_Drop` : matériau des gouttes. Tester deux variantes et garder la meilleure à la capture : **translucide** avec réfraction (indice 1,333) et sortie de vélocité activée, ou **Single Layer Water**. Critères : pas de traînée fantôme avec TSR sur un personnage en mouvement, reflets Lumen corrects, coût.
- `MF_DropSweat_Wetness` : fonction de matériau à insérer dans le matériau du support. Entrées : couleur, rugosité, normale, UV. Sorties : les mêmes, modifiées selon §5.3 (4 lectures de texture, évaluation du séchage linéaire, assombrissement, rugosité, relief, micro-condensation). Elle agit sur les attributs classiques, donc fonctionne aussi quand Substrate est actif (vérifier dans UE 5.9).
- `M_DropSweat_DemoHost` : matériau d'exemple utilisant la fonction.
- Une carte de démonstration `L_DropSweat_Demo` : un maillage statique et un personnage squelettique avec le composant.

L'insertion de `MF_DropSweat_Wetness` dans un matériau existant du jeu, ainsi que le câblage d'un Niagara System utilisateur sur les paramètres `User.*` de `UDropSweatNiagaraBridge`, restent des opérations légères côté éditeur UE : les documenter pas à pas dans `unreal/DropSweatHost/Plugins/DropSweat/README.md` (recette Niagara pour Mesh Renderer sur `SM_DropCap_Lo` et recette Niagara pour éclaboussures secondaires sur `User.Impact*`).

### 8.6 Commandes

```powershell
$engine  = "H:\Unreal_Engine_5.8\UE_5.9\Engine"   # build.ps1 le détecte par le registre
$project = (Resolve-Path .\unreal\DropSweatHost\DropSweatHost.uproject).Path
& "$engine\Build\BatchFiles\Build.bat" DropSweatHostEditor Win64 Development "-Project=$project" -WaitMutex
& "$engine\Binaries\Win64\UnrealEditor-Cmd.exe" $project -run=DropSweatBuild -AllowCommandletRendering
& "$engine\Binaries\Win64\UnrealEditor-Cmd.exe" $project -ExecCmds="Automation RunTests DropSweat; Quit" -unattended -nullrhi -nosplash -log
```

Si un éditeur Unreal est déjà ouvert sur le poste, `Build.bat` échoue avec « Unable to build while Live Coding is active » : ajouter `-NoHotReloadFromIDE`. Ne jamais fermer un éditeur ouvert par l'utilisateur.

### 8.7 Tests d'automatisation

- Lecture du fichier de référence : mêmes compteurs que le JSON.
- `FDropSweatEvaluator` sur `sphere-sweat.dsweat` : positions, rayons et nombre d'instances égaux à `sphere-sweat.eval.json` à 1e-4 près, aux 20 instants.
- Recherche de conversion de repère : retrouve une permutation connue appliquée à un maillage de test.
- Skinning interne : sur un maillage de test à deux os, écart < 0,1 mm avec `USkinnedMeshComponent::GetSkinnedVertexPosition`.
- Isolation et pont Niagara : `DropSweat` n'inclut aucun en-tête Niagara ; `UDropSweatNiagaraBridge` convertit et pousse `FDropSweatFrame` (gouttes + impacts d'arcs) sans erreur lorsque le `UNiagaraComponent` cible est présent ou nul.

---

## 9. Étapes et jalons

Chaque jalon se termine par : tests verts, captures regardées, une entrée dans `docs/JOURNAL.md` (ce qui a été fait, mesures, écarts au plan), un commit Git.

### Étape 0 — Mise en place

- `git init`, `.gitignore` (node_modules, dist, sorties de captures, `Binaries`, `Intermediate`, `Saved`, `DerivedDataCache`, dossier des maillages de test).
- Espace de travail pnpm, TypeScript strict, vitest, scripts `dev`, `test`, `bench`, `shots`, `build`.
- `README.md` : comment lancer le Studio et les tests.

**Fini quand** : `pnpm i && pnpm test && pnpm dev` fonctionnent sur une page vide affichant un cube avec `WebGPURenderer`.

### Étape 1 — Tranche verticale live dans Three.js

L'ordre met l'image en premier : on ne règle la physique qu'en la voyant.

| Jalon | Contenu | Fini quand |
|---|---|---|
| 1.1 Aspect | Studio avec scènes `plane`, `sphere`, `ledge` ; `DropField` avec des gouttes **factices** posées au hasard ; matériau des gouttes (variantes A et B) ; `applyWetness` avec une carte factice | une capture de gouttes immobiles sur la sphère est crédible en gros plan : reflet, réfraction, bord sombre |
| 1.2 Maillage | `weld`, `adjacency`, `frames`, `bvh`, `fingerprint`, `detmath`, générateur aléatoire | tests de §4.9 correspondants verts |
| 1.3 Marche | `walk`, gravité, vitesse limite ; gouttes lâchées à la main dans le Studio | tests de marche verts ; les gouttes descendent la sphère et le rebord sans trou ni saut |
| 1.4 Accrochage et sueur | sites, croissance, seuil d'accrochage, évaporation | sur la sphère, des gouttes naissent, grossissent, partent d'elles-mêmes |
| 1.5 Fusion | grille de hachage, règle de fusion | deux gouttes qui se touchent n'en font qu'une, qui accélère ; test de conservation vert |
| 1.6 Humidité | `wetgrid`, perte de volume, attirance, perles, `WetMapRasterizer` live | test « rigole » vert ; sur le plan, des rigoles se forment et les traînées sèchent |
| 1.7 Surplombs | état pendant, détachement, arêtes vives, bords, arcs, impacts, saut de coque | sur `ledge`, les gouttes s'accumulent sous le rebord, tombent, mouillent le sol du bloc |
| 1.8 Pluie | exposition, émission physique, vent périodique | zone abritée sous le rebord sèche ; `lightRain` et `storm` distincts |
| 1.9 Réglage | presets, micro-condensation, fausse caustique, banc de mesure | captures des 5 presets sur 3 scènes ; mesures dans le journal ; hachages de référence enregistrés |

### Étape 2 — Boucle, fichier, lecteur Three.js

| Jalon | Contenu | Fini quand |
|---|---|---|
| 2.1 Format | `docs/FORMAT.md`, encodeur, décodeur | aller-retour binaire identique octet pour octet |
| 2.2 Boucle | forçage périodique, convergence, mode approché, émission des clés et des arcs | rapport de bake affiché ; boucle exacte obtenue sur `sphere` + `sweat` (sinon expliquer pourquoi dans le journal) |
| 2.3 Carte | rasteriseur pleine résolution, deux passages, dilatation | pas de couture visible sur la sphère UV |
| 2.4 Évaluateur | `TrackEvaluator`, fichiers de référence | écart live / fichier < 0,2 mm sur toutes les gouttes aux instants de clé |
| 2.5 Lecteur | `DropSweatPlayer`, intensité par rang, niveaux de détail, `dryness` | bascule live / fichier indiscernable à l'œil ; raccord de boucle invisible sur 3 tours ; mesure CPU dans le journal |
| 2.6 Paquet | build de `@drop-sweat/three`, exemple minimal hors Studio (une page, un GLB, un `.dsweat`) | l'exemple tourne en WebGPU et avec `forceWebGL` |

### Étape 3 — Plugin UE 5.9

| Jalon | Contenu | Fini quand |
|---|---|---|
| 3.1 Squelette | projet hôte, plugin, trois modules (`DropSweat`, `DropSweatNiagara`, `DropSweatEditor`), compilation | `Build.bat` réussit ; `DropSweat.Build.cs` n'a aucune dépendance Niagara |
| 3.2 Import | fabrique, asset, texture | test de lecture vert |
| 3.3 Évaluateur | portage C++ (`FDropSweatEvaluator` + `FDropSweatFrame` avec impacts) | test de parité vert |
| 3.4 Statique | liaison (conversion de repère), composant, ISM, dôme généré | gouttes au bon endroit sur le maillage de démonstration, capture comparée à Three.js |
| 3.5 Matériaux | commandlet, deux variantes de matériau de goutte, fonction d'humidité, matériau d'exemple | captures ; choix de la variante noté |
| 3.6 Squelettique | os et poids dans la liaison, skinning interne | test de skinning vert ; les gouttes suivent un personnage animé sans retard |
| 3.7 Pont Niagara | `DropSweatNiagara` : `UDropSweatNiagaraBridge` (poussée des `User.*` gouttes + impacts, modes Niagara seul / Hybride) + guide de câblage Niagara | test d'automatisation Niagara vert ; recette vérifiée |
| 3.8 Jeu | niveaux de détail, intensité, sécheresse, mesures (`stat game`, `stat gpu`, Unreal Insights) sur ISM et sur pont Niagara | budgets du §11 tenus ou écarts expliqués ; guide d'intégration écrit |

### Étape 4 — Outillage de production (par ordre de valeur)

1. **Masque peint** dans le Studio (zones qui transpirent), stocké par sommet puis exporté dans le bloc `MASK`.
2. **Supports animés pendant la simulation** : jouer un clip du GLB pendant le bake, alimenter `setPose`.
3. **Supports sans UV propres** : dépliage automatique dans un second canal avec `utils/unwrapUVs.js` (à évaluer), ou repli sur une humidité par sommet (qualité moindre, à dire dans l'interface).
4. **Bake en ligne de commande** (`tools/bake-cli`, Node, lecture GLB par `@gltf-transform/core`).
5. **Mode live en jeu web** : exposer `DropSim` comme source d'instances de `DropField`, pour les cas où la gravité relative change en continu.
6. **Portage Rust du solveur** : seulement si un bake dépasse 30 s sur un maillage réel. Même ordre d'opérations, `f64`, mêmes hachages de référence.

### Étape 5 — Réalisme : taille, plante, condensation, givre

Demande du 10 décembre 2026, après l'étape 4 : formes réalistes selon la taille, une scène de plante à feuilles, la condensation et le givre. Le détail est au §13. Les quatre premiers jalons touchent le rendu, pas le solveur : le format, les hachages de référence et le portage Rust ne changent pas.

| Jalon | Contenu | Fini quand |
|---|---|---|
| 5.1 Forme selon la taille | profil de goutte par nombre de Bond (aplatissement, affaissement sur pente, pendante tirée vers la verticale), coin arrière des gouttes rapides ; référence CPU `dropShape` et contrat `docs/SHAPE.md` | tests de la référence verts ; capture « échelle des tailles » (0,2 à 6 mm, sol, pente, paroi, plafond) regardée |
| 5.2 Plante | scène `plant` (tige, feuilles fermées en coque mince, nervure en gouttière, pointe d'égouttement), matériau feuille, presets `leafRain` et `dew` | sur la plante, la pluie perle, roule vers la nervure et la pointe, goutte depuis la pointe ; capture regardée |
| 5.3 Condensation | buée multi-échelle (lois de croissance des figures de souffle), voile diffusant, traînées balayées nettes qui se rembuent | captures canette et feuille : buée, coulures nettes, rembuage progressif |
| 5.4 Givre | gel des gouttes (front de gel, figées, pointe, aspect glace), givre de surface (front, plumes, scintillement), gel de la buée | captures de la séquence rosée → gel → givre sur la plante ; test du front et du maintien des gouttes gelées |
| 5.5 Démo | plante dans la démo en ligne (pluie, rosée, givre) et dans le Studio | démo republiée, regardée en WebGPU et WebGL 2 |
| 5.6 Unreal | portage HLSL de la forme, du gel des gouttes, de la buée et du givre ; plante en GLB pour l'hôte | `build.ps1 -Test` vert ; captures comparées à Three.js |

### Étape 6 — Du prototype au jeu

Le [§14](#etape-6) définit deux livraisons. La première sécurise la distribution, l'édition et les calculs, et se termine par un essai dans une copie de Raider. La seconde porte sur la qualité visuelle et le coût en situation réelle. Les choix de rendu et de performance dépendent des mesures de la première livraison. Les lots à coder sont détaillés dans [`docs/etape6/`](docs/etape6/GUIDE.md).

---

## 10. Risques connus et parades

| Risque | Parade |
|---|---|
| La physique paraît artificielle (traits droits, gouttes trop régulières) | l'étape 1 est faite pour ça : régler à l'image, comparer à des vidéos de vraies gouttes ; jouer d'abord sur `wanderAmp`, `wetAttract`, `pinRadius`, la dispersion des tailles |
| La boucle exacte ne converge pas (pluie dense) | mode approché prévu (§6.1) ; allonger la boucle ; le rapport de bake le signale |
| Les gouttes d'un personnage coulent de travers quand il se penche | limite assumée du fichier rejoué ; convenable pour la sueur d'un visage ; sinon mode live (étape 4.5) |
| Maillage de jeu sale (non manifold, coques multiples) | soudure, choix du voisin le plus proche, saut de coque, drapeaux affichés dans le panneau Diagnostic |
| Maillage UE différent de celui du bake | empreinte + résidu de liaison ; erreur explicite |
| Le matériau translucide des gouttes laisse des traînées fantômes avec TSR | sortie de vélocité, variante Single Layer Water, comparaison par capture |
| Coût CPU du lecteur avec beaucoup de personnages | niveaux de détail : un seul personnage proche évalue ses pistes ; mesurer avant d'optimiser |
| Triangles du proxy très petits ou dégénérés | suppression à la soudure ; limite de 32 traversées par tick |
| WebGPU indisponible pour les captures automatiques | Chrome sans fenêtre avec `--enable-unsafe-webgpu --ignore-gpu-blocklist`, sinon `&webgl=1` ; jamais de fenêtre visible sans demande |

---

## 11. Budgets à mesurer

Ce sont des objectifs, pas des résultats : chaque valeur doit être mesurée sur le poste (RTX 4080) et consignée dans `docs/JOURNAL.md`. Un budget dépassé se signale, il ne se cache pas.

| Mesure | Objectif |
|---|---|
| Solveur, 4 000 gouttes dont 1 000 en mouvement | ≤ 1,5 ms par tick |
| Bake d'une boucle de 20 s, carte 2048² | ≤ 60 s |
| Lecteur Three.js, 2 000 gouttes visibles, support statique | ≤ 0,5 ms CPU par image |
| Lecteur Three.js, support animé | ≤ 2 ms CPU par image |
| Composant UE, 1 500 gouttes, support statique | ≤ 0,3 ms fil de jeu |
| Composant UE, support squelettique | ≤ 0,8 ms fil de jeu |
| Rendu des gouttes, 1440p | ≤ 0,5 ms GPU |
| Fichier `.dsweat`, 2 000 gouttes, 20 s | ≤ 4 Mo |

---

## 12. Règles de travail pour l'exécutant

1. Suivre l'ordre des jalons. Ne pas commencer l'étape 3 avant que `docs/FORMAT.md` et les fichiers de référence de l'étape 2 soient figés.
2. Les valeurs de paramètres sont des points de départ ; **les unités, l'ordre du tick, le format binaire et les règles de déterminisme sont des contrats**.
3. Toute API de Three.js ou d'Unreal non listée ici comme vérifiée doit être cherchée dans les sources (`node_modules/three/src`, `Engine/Source`) avant usage. Ne pas écrire de nom de fonction de mémoire.
4. Regarder les captures. Un test vert ne prouve pas qu'une goutte a l'air d'une goutte.
5. Quand un choix du plan se révèle mauvais à l'usage, le changer, et écrire dans le journal ce qui a été constaté et ce qui a été fait à la place.
6. Ne rien modifier hors de `I:\03_Code\07_Clone\Drop_sweat`. Les dossiers voisins cités sont des références en lecture seule.
7. Rendre compte fidèlement : ce qui marche, ce qui ne marche pas encore, ce qui n'a pas été mesuré.

---

## 13. Étape 5 — détail

### 13.1 Forme selon la taille (jalon 5.1)

L'eau a une longueur capillaire `ℓc = √(γ/ρg) ≈ 2,7 mm`. Une goutte bien plus petite que `ℓc` est une calotte sphérique ; une plus grosse est écrasée par son poids. Le nombre de Bond `Bo = (a/ℓc)²` mesure ce rapport. La forme est calculée **au rendu**, dans le vertex shader, à partir des attributs d'instance existants et de la gravité courante ramenée dans le repère du champ de gouttes (`modelWorldMatrixInverse`). Le solveur, le format et le rayon de contact `a` ne changent pas.

Contrat détaillé dans `docs/SHAPE.md`, avec une **référence CPU** (`dropShape` dans `@drop-sweat/three`) testée, que le TSL et le HLSL d'Unreal reproduisent. Grandeurs (repère local : `N` normale, `g` gravité unitaire) :

- `gn = max(0, −g·N)` : part de la gravité qui plaque la goutte ; `gt = g − (g·N)·N` : part tangentielle.
- **Aplatissement** : hauteur de flaque `hp = 2·ℓc·sin(θ/2)`. Chaque point du profil de calotte passe de `z` à `z / (1 + (z·gn/hp)⁴)^¼` : apex écrêté vers `hp`, angle de contact intact au bord, pente nulle au centre. Le profil est ensuite élargi vers le bord (anneaux tirés vers `a`) de la part de hauteur perdue, pour garder une goutte pleine : sommet plat de flaque.
- **Affaissement** : cisaillement `x_d += k·z` le long de la pente, `k = kSag·Bo·|gt|`, limité pour que l'apex ne dépasse pas `0,35·a` (hystérésis d'angle de contact) ; sous un plafond, il tire la goutte pendante vers la verticale.
- **Pendante** : le facteur `pend` du solveur (déjà proportionnel à `a²·cosβ`) garde son rôle.
- **Gouttes rapides** : au-delà d'un étirement de 1,3, l'arrière se resserre en coin (forme de goutte d'eau qui court, Podgorski et coll. 2001).
- Paramètres de rendu (pas du solveur) : `capillaryLength` (2,7 mm ; un liquide visqueux ou huileux en a une autre), `sag` (1).

### 13.2 Plante (jalon 5.2)

Scène générée par code, ~0,3 m : tige effilée, 6 à 8 feuilles en spirale (137,5°), pétiole, limbe ovale acuminé (pointe d'égouttement), nervure médiane en gouttière (section en V doux), limbe arqué vers la pointe. Chaque feuille est une **coque fermée** de 0,5 mm d'épaisseur : des gouttes peuvent vivre dessus et dessous, contourner le bord, pendre à la pointe. Arêtes du proxy ~3 mm. UV par `boxAtlas`. Attribut par sommet `(s, t)` du limbe pour les nervures du matériau (vert, nervures plus claires, cuticule cireuse en vernis).

Presets :

- `leafRain` : pluie, angle de contact élevé (feuille cireuse, gouttes perlées), seuil de glisse bas, peu de film.
- `dew` : rosée, sites denses masqués par l'exposition au ciel (faces tournées vers le haut, bords), croissance lente, sans évaporation.

### 13.3 Condensation (jalon 5.3)

Une surface froide se couvre d'une buée (figures de souffle, Beysens et Knobler 1986) : des gouttelettes naissent, grossissent d'abord comme `t^(1/3)`, puis fusionnent et le rayon moyen croît comme `t` ; la couverture plafonne vers 55 %. Les grosses gouttes du solveur coulent et **balaient** la buée : la traînée est nette (film), puis elle se rembue, d'abord en voile, puis en gouttelettes qui regrossissent.

Rendu dans le matériau du support, à la place de la micro-condensation actuelle :

- trois octaves de cellules hachées (0,25, 0,6 et 1,4 mm) ; une gouttelette par cellule ; rayon `= rMax·croissance(âge)·aléa` ; une octave plus grosse n'apparaît qu'après un temps plus long (fusion) ;
- `âge = min(temps depuis l'apparition de la buée, temps depuis le dernier passage)` : `sinceWet` de la carte, déjà disponible en live et dans le fichier ;
- voile entre les gouttelettes (gouttelettes sous le pixel) : albédo éclairci, rugosité augmentée, vernis réduit ;
- gouttelettes : bosse de calotte, bord sombre, cœur brillant ;
- uniforme `condensation` (0 à 1) pilotable par le jeu (canette sortie du frigo : la buée monte en quelques secondes).

### 13.4 Givre (jalon 5.4)

Séquence réelle sous 0 °C (condensation givrante, Boreyko et Collier 2013 ; Jung et coll. 2012 ; Marín et coll. 2014) : les gouttes surfondues gèlent de proche en proche par ponts de glace, en partant des bords et des défauts ; une goutte gelée devient opaque et pousse une **pointe** (angle universel ~139°) ; le givre (cristaux en plumes) pousse ensuite sur la surface et sur les gouttes gelées.

- Uniforme / propriété `frost ∈ [0, 1]`, pilotée par le jeu (pas de simulation de température).
- **Front de gel** : seuil `f(p) = mix(bruit(p), graine(p))`, `graine` = distance géodésique aux bords et arêtes vives, abaissée sur les faces tournées vers le ciel, calculée une fois par sommet (`frostSeed` dans `core`, mêmes données pour le CPU et le shader). Une zone gèle quand `frost > f(p)`.
- **Gouttes gelées** : quand le front atteint une goutte, le lecteur (et le live) la **fige** : son instance est copiée et maintenue, la piste sous-jacente continue mais n'est plus dessinée. Dégel quand `frost` repasse sous le seuil. Encodage sans changer la trame d'instance : `misc.y < 0` = goutte gelée, `−misc.y` = avancement du gel (0 à 1, 0,4 s). Rendu : volume +9 %, pointe à l'apex, cœur blanc laiteux, surface rugueuse, puis givre sur la goutte.
- **Givre de surface** : couverture et épaisseur croissent avec `frost − f(p)` ; motif de plumes (bruit anisotrope multi-échelle) ; scintillement (facettes hachées qui s'allument selon la vue) ; albédo blanc, rugosité forte, relief. La buée gèle d'abord en grains blancs. Les traînées encore mouillées gèlent en verglas (lisse, clair).
- En live, le solveur s'arrête quand tout est gelé (`frost = 1`).

### 13.5 Démo et Studio (jalon 5.5)

Scène `plant` dans le Studio (presets `leafRain`, `dew`, curseurs `condensation` et `frost`). Démo en ligne : objet « plante », boutons pluie / rosée / givre (le givre monte en ~20 s, redescend au dégel).

### 13.6 Unreal (jalon 5.6)

Même contrat `docs/SHAPE.md` en HLSL (nœud Custom `DropShape`), encodage des gouttes gelées dans les données par instance, buée et givre dans la fonction d'humidité (`frostSeed` en couleur de sommet ou en texture), paramètres `Frost` et `Condensation` sur le composant. Plante exportée en GLB pour l'hôte.

---

<a id="etape-6"></a>

## 14. Étape 6 — Du prototype au jeu

**Point de départ** — `f71168b`. Les jalons 6.0, 6.1 et 6.2 sont terminés. Il reste 6.3 à 6.7, révisés le 16 décembre 2026 d'après les mesures et l'examen du projet cible.

**Comment s'en servir.** Cette section dit **quoi** livrer et à quelles conditions. Le **comment** est dans des fiches de lots, une séance par lot :

1. lire le [guide de l'exécutant](docs/etape6/GUIDE.md) : routine, commandes, pièges, arrêts, relevé de la cible ;
2. prendre le premier lot non terminé de son [tableau d'avancement](docs/etape6/GUIDE.md#5-avancement) ;
3. suivre la fiche, écrire le journal, faire le commit.

Les seuils servent à prendre des décisions. Seuls les résultats accompagnés d'un protocole et de sorties dans le journal comptent comme validations.

| Jalon | Résultat attendu | État ou dépendance | Fiches |
|---|---|---|---|
| 6.0 Distribution | Une scène jouable dans un consommateur Web isolé et un exécutable Unreal | terminé, `0f7c3aa` | — |
| 6.1 Studio et gel | Le fichier téléchargé correspond aux réglages. Le gel suit la surface. | terminé, `f247484` | — |
| 6.2 Eau et impacts | Débit, dispersion et bilan de volume contrôlés | terminé, `f71168b` | — |
| 6.3 Validation en jeu | Liaison d'un modèle quelconque, essai dans Raider, charge mesurée, décision A | terminé le 17 décembre ; démonstrateurs validés, copie de Raider à corriger (image) | [6.3](docs/etape6/6.3-livraison-A.md) |
| 6.4 Image | Lumière et mouillé corrigés (`6.4a`–`6.4b`), puis un ou deux effets choisis (`6.4c`–`6.4f`) | `6.4a`–`6.4b` après 6.3g (sans nouvel effet) ; `6.4c`–`6.4f` après 6.5 | [6.4](docs/etape6/6.4-image.md) |
| 6.5 Performance | Réduire le coût dominant sans régression visuelle | après `6.4a`–`6.4b`, avant tout nouvel effet (`6.4c`–`6.4f`) | [6.5](docs/etape6/6.5-performance.md) |
| 6.6 Studio | Projet enregistré, annulation, comparaison | après 6.3b, indépendant de 6.4 et 6.5 | [6.6](docs/etape6/6.6-studio.md) |
| 6.9 Corrections | Défauts qui fausseraient la recette, corrigés d'abord | fait (26 décembre, 6.9f compris) | [6.9](docs/etape6/6.9-corrections.md) |
| 6.7 Scènes cibles | Diagnostic, films, charge et décision de livraison B par usage | 6.7a à 6.7c et 6.9f terminés ; reprise en 6.7d | [6.7](docs/etape6/6.7-recette.md) |

**Ce qui a changé dans cette révision**

- **La cible est connue.** Raider est Kerguéhennec Raider. La version jouée est en Unreal 5.8. Une copie de travail en 5.9, avec météo et pierres mouillées, sert de cible par défaut. L'essai passe avant les bancs de charge.
- **La caméra change les priorités.** À la distance normale du jeu, une goutte de 3 mm fait environ 1 pixel. Le mouillé et les traînées passent donc avant la forme des gouttes. Les gouttes comptent en vue première personne et en macro.
- **Le détachement à la pointe des feuilles ne peut pas venir du rendu seul.** Sur la plante, aucune des 78 gouttes détachées ne pendait. Un réglage de preset suffit à en obtenir 16, sans toucher au solveur.
- **Deux mesures étaient incomplètes.** Le banc Unreal ne comptait pas la mise à jour des matériaux, et le coût GPU du shader d'humidité n'a jamais été isolé.
- **Le temps GPU est mesurable dans le navigateur**, sans fenêtre. « Non mesuré » n'est plus la réponse par défaut.

<a id="etape-6-decisions"></a>

**Décisions à prendre par l'utilisateur.** L'exécutant ne bloque pas dessus : il applique la valeur par défaut et le signale.

| N° | Question | Valeur par défaut | Utile avant |
|---|---|---|---|
| Q1 | Quel projet sert de cible ? | `RaiderIntegration`, Unreal 5.9 | 6.3c |
| Q2 | Faut-il aussi la version jouée, en Unreal 5.8 ? | non ; portage chiffré à part si demandé | 6.3g |
| Q3 | Après la lumière et le mouillé, quel effet ? | la buée si une vitre est retenue, sinon rien | 6.4c à 6.4f |
| Q4 | Accepter un nouveau réglage de `leafRain`, qui change la boucle de la plante ? | oui, après comparaison des deux boucles | 6.4d |
| Q5 | Photos ou vidéos de référence : vitre, pierre, peau | descriptions écrites de la fiche 6.7 | 6.4a |
| Q6 | Module éditeur utilisable sans Niagara (`UE-D6`) ? | reporté, Raider utilise Niagara | 6.3g |
| Q7 | Taire les impacts des gouttes invisibles quand l'intensité baisse ? C'est un changement d'événement. | **non, tranché le 25 décembre** : comportement actuel gardé | fermée |
| Q8 | Accepter une nouvelle référence du solveur, donc toutes les boucles régénérées une fois ? | non avant la livraison B | 7.1b |

### 14.1 Règles communes

- **Compatibilité.** Garder le format [`.dsweat` v1](docs/FORMAT.md), les unités et l'ordre du tick. TypeScript est la référence physique, Rust/WASM doit produire les mêmes résultats. Le mode live Web peut simuler. Les lecteurs Web et Unreal rejouent les pistes. Une déformation visuelle ne change ni les trajectoires ni les événements.
- **Référence immuable.** Les fichiers d'avant les corrections sont dans `tools/archive/0befc0b`, avec SHA-256. Archiver de même avant toute régénération. Comparer séparément l'ancien fichier relu et la même scène recalculée.
- **Trois preuves distinctes.** Comparer les états TS/WASM au bit près, les trames TS/C++ dans les tolérances des tests de lecture, puis les images et le mouvement à caméra, pose, éclairage, graine et temps identiques. Documenter les écarts de rendu propres aux moteurs. Inclure le raccord de boucle et le passage proche/lointain.
- **Traçabilité.** Chaque lot livre un test qui échoue avant correction, ou une mesure initiale pour une optimisation, puis le résultat après modification. Consigner commit, machine, versions, commandes, données brutes, captures et limites dans [JOURNAL.md](docs/JOURNAL.md). Marquer chaque contrôle « réussi », « échoué », « indéterminé » ou « non mesuré ».
- **Retour arrière.** Séparer correction, changement d'aspect et optimisation. Tout nouveau paramètre de rendu redonne l'image actuelle à sa valeur par défaut. Une option coûteuse reste désactivée jusqu'à validation. Ne modifier aucun projet voisin (§12).

### 14.2 Jalon 6.0 — Tester la distribution avant les retouches (terminé)

Scène témoin commune (plante, rebord, personnage animé) jouée en neuf phases dans un consommateur Web isolé et dans un exécutable Win64, en Development et en Shipping, avec et sans pont Niagara.

Résultat : les deux distributions fonctionnent, mais ce test a révélé huit défauts que l'éditeur masquait (`UE-D1` à `UE-D6`, `WEB-D1`, `WEB-D2`). Tous sont corrigés en 6.1, sauf `UE-D6`, conservé (question Q6).

À rejouer sans changement : `node tools/dist-check/run-web.mjs` et `unreal/build.ps1 -Package -Witness -Config Shipping`. Non mesuré à ce jour : le lancement de l'exécutable sans option, avec fermeture à la main.

### 14.3 Jalon 6.1 — Fiabilité du Studio et du givre (terminé)

- **6.1a — Garantir ce que l'utilisateur exporte.** Empreinte de toutes les entrées du bake, états « à calculer », « en cours », « prêt », « obsolète », « échec », annulation, réponses tardives écartées. Recette : `tools/dist-check/test-studio-61a.mjs`.
- **6.1b — Distinguer la goutte, sa copie et son point d'appui.** Identité stable au raccord, gouttes gelées ancrées sur `(tri, u, v)`, dégel en 0,3 s, horloges de lecture, pause et saut séparées.
- **6.1c — Préparer le givre sans bloquer l'image.** Base partagée par fichier, orientation par instance, préparation asynchrone `prepareFrost()` / `PrepareFrost()`. Premier gel des trois supports : 291 → 3,6 ms en WebGPU, 53 → 0,75 ms en Unreal Shipping. Pas de bloc `FRST` dans le format.

### 14.4 Jalon 6.2 — Corriger le débit, les impacts et le bilan d'eau (terminé)

- **6.2a — Débit en mm/h.** Espérance exacte `E[V] = (π/3)(a³ + a²b + ab² + b³)`. Erreur ramenée de +20 à +25 % à moins de 1 % sur les trois presets de pluie.
- **6.2b — Éclaboussures en unités physiques.** Marche en mètres sur la surface. Dispersion identique sur cinq découpages du même plan ; l'écart atteignait 97 %.
- **6.2c — Bilan de volume et cas limites.** Erreur ≤ 5,1 × 10⁻¹³. Évaporation, suppressions numériques et restes d'impact comptés séparément.
- **6.2d — Publier les nouvelles références locales.** `pnpm validate:physics` : 41 contrôles, parité TS/WASM exacte.

**Reste à solder en 6.3a :** seules les références et la plante ont été régénérées. Le rebord et le personnage datent d'avant la correction.

### 14.5 Jalon 6.3 — Recette de la livraison A

**Objectif.** Prendre un modèle quelconque, produire une boucle, la lier, la voir dans le vrai jeu à la vraie caméra, et savoir ce qu'elle coûte. Fiches : [6.3-livraison-A.md](docs/etape6/6.3-livraison-A.md).

| Lot | Livrable | Condition de sortie |
|---|---|---|
| 6.3a Ressources et chronomètre | Rebord et personnage régénérés, matériaux comptés | Tableau des coûts refait, budgets du §11 vérifiés |
| 6.3b Liaison et parcours complet | Commandlet de liaison, parcours GLB → masque → bake → import → lecture | Trois cas valides à ≤ 0,1 mm, trois erreurs volontaires refusées avec un message utile |
| 6.3c Essai dans Raider | Vitre, corniche, puis visage et mains, dans une copie isolée | Captures avec et sans effet, surcoût mesuré, liste classée des défauts |
| 6.3d Charge Unreal | Banc multi-objets, CSV brut, rapport commun | Paliers 1, 10, 50 plantes et 1, 2, 10 personnages, plus les effectifs réels de Raider |
| 6.3e Charge Web | Même banc, WebGPU et WebGL2, temps GPU compris | Deux tableaux séparés |
| 6.3f Cycles et fonctions | Dix chargements, destruction pendant une tâche, saut, tour, occultation | Chaque contrôle marqué |
| 6.3g Décision A | Verdict par cible et par configuration | Défauts retenus pour 6.4, lots ouverts en 6.5 |

**Protocole de mesure.** 2 560 × 1 440 sur le poste de référence, pas de temps fixe, caméra fonction du numéro d'image. Chauffe de 300 images, puis trois états alternés trois fois, 2 000 images chacun : complet, sans gouttes, sans aucun effet. Relever moyenne, médiane, p95, p99, maximum, nombre d'instances, appels de dessin et mémoire. Ne pas additionner des tâches qui se recouvrent. Si les paires se contredisent, ou si leur dispersion dépasse l'écart moyen, le résultat est « indéterminé ».

**Seuils.** Moyennes unitaires : §11. Charge, au p95, à titre provisoire : ≤ 1 ms de fil de jeu pour 50 plantes, ≤ 1,5 ms pour 10 personnages. Budget GPU global : à fixer avec la scène de Raider, qui prend déjà 8,9 ms sous la pluie.

**Décision A.** Refuser la livraison sur une cible qui perd un asset, exporte une configuration erronée, rompt la compatibilité ou échoue aux contrôles de calcul. Si seule la charge dépasse, publier le dernier palier tenu et le traiter en 6.5 avant d'ajouter un effet. Un essai sur le mannequin ne valide pas Raider.

### 14.6 Jalon 6.4 — Améliorer ce que la caméra montre

Un changement à la fois, sur les mêmes images, à vitesse normale puis à × 0,1. Comparer face, profil et lumière rasante, et les distances réelles du jeu. Fiches et formules de départ : [6.4-image.md](docs/etape6/6.4-image.md).

| Lot | Variante | Condition pour la retenir |
|---|---|---|
| 6.4a Lumière (obligatoire) | Caustique liée au fond derrière la goutte, bord dépendant de la lumière et de la vue | Aucun croissant sans lumière directe, y compris lumière allumée mais occultée. Image de référence conservée à 3/255 près |
| 6.4b Pierre, peau, mouillé de loin (obligatoire) | Absorption lente séparée du film brillant, traînées gardées au niveau 2 | Support sec identique au témoin, relief conservé, aucune saute au changement de niveau à 3,5 m |
| 6.4c Ombre de contact | Jupe sombre autour du contact | Goutte ancrée, aucune frange entre gouttes voisines |
| 6.4d Pointe de feuille et lentille | Preset d'abord, puis col côté lecteur, puis réfraction inversée | Continuité à la pointe, aucune disparition d'une image, silhouette lisible |
| 6.4e Condensation | Répartition sans quadrillage | Pic de régularité divisé par 3, pas de scintillement au travelling |
| 6.4f Rides d'impact | Anneaux amortis sur surface plane mouillée | Seulement si une surface horizontale est cadrée de près |

**Arrêt obligatoire après 6.4b.** Envoyer les captures avant et après dans Raider. La question Q3 ouvre, ou non, les lots suivants.

Pour la chute, distinguer la géométrie physique du filé artistique. Un allongement qui sert la lisibilité est une option de rendu, présentée comme telle. Documenter toute forme retenue dans [SHAPE.md](docs/SHAPE.md), avec la référence CPU, le TSL et le HLSL. Garder le budget du §11. Si aucune variante ne convainc en mouvement, conserver le témoin et consigner le résultat.

### 14.7 Jalon 6.5 — Optimiser selon le résultat du banc

**Révision du 22 décembre 2026.** Ordre retenu : 6.4b, puis 6.5h, 6.5f, 6.5d, 6.5e, puis 6.6a. Faits : 6.4b, 6.5a, 6.5c, 6.5d, 6.5e, 6.5f, 6.5h, 6.6a, 6.6b, 6.6c, 6.6d. Fermé sans code : 6.5b, son seuil n'est plus atteint. 6.5h, l'évaluation des supports visibles sur le Web, était le premier facteur limitant : 5,1 → 1,9 ms au p95 pour 35 plantes visibles, sans changer un bit du résultat. 6.5f : l'image du fond était copiée une fois par support, elle l'est une fois par rendu ; GPU des gouttes de 50 plantes, 7,4 → 1,0 ms. 6.5d : dans Unreal, les personnages s'évaluent en même temps au lieu de se suivre ; composant à 10 personnages, 3,5 → 1,2 ms, image identique. 6.5e : le shader Web de l'humidité était recopié quatre fois par three ; 50 plantes, 1,1 → 0,12 ms de GPU, image identique. 6.6a : projet du Studio enregistré et relu, même fichier baké à l'octet près. Suite : jalon 6.9 (§14.11), puis 6.7. Les invariants à garder sont au §9 du [guide](docs/etape6/GUIDE.md).

Aucun travail par principe : chaque lot a un seuil d'ouverture chiffré dans [6.5-performance.md](docs/etape6/6.5-performance.md). Les pistes connues sont le coût GPU de l'humidité sur le Web, la pose des personnages sur le Web, et la mémoire.

Conserver un changement si son gain dépasse la dispersion des passages, sans hausse du p99, de la mémoire ou du coût sur l'autre moteur. Si tout passe en 6.3, terminer ce jalon avec les mesures seules.

**Sortie.** Pour chaque configuration : effectif soutenable, premier facteur limitant, réglage de repli.

### 14.8 Jalon 6.6 — Studio de production

**Parcours prioritaire.** Importer un GLB, peindre, corriger une erreur, comparer deux réglages, fermer le Studio, puis retrouver le même résultat. Fiches : [6.6-studio.md](docs/etape6/6.6-studio.md).

| Lot | Livrable | Condition de sortie |
|---|---|---|
| 6.6a Projet `.dsproj.json` | Paramètres résolus, empreinte du modèle, masque, aspect, caméra, options de bake | Mêmes octets après fermeture et réouverture. Modèle homonyme différent refusé sans toucher au masque |
| 6.6b Annuler et rétablir | Traits, curseurs, presets | 200 opérations annulées puis rétablies, empreinte identique |
| 6.6c Comparaison synchronisée | Deux fichiers, ou live contre fichier | A contre A : écart de pixels nul |
| 6.6d Interface | Uniquement les gênes notées en 6.3c | Taille d'une goutte à l'écran affichée pour la caméra du jeu |
| 6.6e, 6.6f | Calibration réelle, Assistant Environnement | Facultatifs, sur demande |

Ajouter un pinceau d'adhérence seulement lorsque le solveur consomme le champ correspondant. Toute nouvelle loi physique relève d'une révision calibrée et versionnée.

### 14.9 Jalon 6.7 — Décider par usage

| Usage | Séquence de recette | Défaut qui empêche la validation |
|---|---|---|
| Raider et Kerguéhennec, décor | Pluie oblique, abri, ruissellement, arrêt et séchage, vue première personne puis caméra normale | Pluie directe sous l'abri, fuite entre coques ou raccord UV visible |
| Raider, personnage animé | Repos, course, freinage, rotation, retour au repos, gros plan puis éloignement | Glissement hors de la peau, retard d'une pose, doublon à la reprise ou changement de niveau visible |
| Macro, feuille et canette | Fusion, détachement de profil, impact, buée balayée, gel et dégel puis retour au début | Rupture visuelle, téléportation, point brillant sans lumière ou blocage au premier gel |

Cinq cibles visuelles servent de jugement : vitre mouillée, pierre, peau, feuille, givre. Les critères, le dossier et les étapes sont dans [6.7-recette.md](docs/etape6/6.7-recette.md).

**Limite à conserver.** Unreal rejoue une boucle : une accélération imprévue du personnage ne dévie pas les gouttes. Seul le mode live du Web recalcule les trajectoires. Un shader ne change pas cela.

**Dossier de livraison B.** Version exacte du modèle et de la boucle, cadrage reproductible, courte séquence côte à côte WebGPU / Unreal, contrôle WebGL2, temps de calcul, écarts connus. Verdict par usage : « validé sur cible », « validé sur démonstrateur », « à corriger » ou « non testé ». Mettre à jour les deux README et le journal avec les seules configurations vérifiées.

**Ordre du 26 décembre 2026.** Les corrections 6.9 sont terminées. Les [lots de recette](docs/etape6/6.7-recette.md#lots) séparent les contrôles rapides du Studio, la preuve sur les versions distribuées et la décision sur cible.

| Lot | Résultat pour passer au suivant |
|---|---|
| 6.7a Diagnostic | Sept scènes reproductibles en pause. Même pas et mêmes compteurs WebGPU et WebGL2. Les deux côtés du rideau reviennent au rendu initial. |
| 6.7b Films | Une piste demandée absente, tronquée ou décalée dans la numérotation fait échouer le montage. Une piste ancienne ne complète jamais une nouvelle prise. |
| 6.7c Distribution | Refaire les ressources et les contrôles sur le même commit propre. Distinguer le paquet Web, Unreal Development et Shipping. |
| 6.7d Image | Couvrir les cinq cibles, le raccord de boucle et le passage proche/lointain. Séparer chaque démonstrateur de la cible réelle. |
| 6.7e Charge | Mesurer les coûts sur les mêmes versions, hors diagnostic. Donner les écarts par paire, la dispersion et les passages perturbés. |
| 6.7f Décision B | Un verdict par usage, avec les preuves, les manques et le premier lot de correction justifié. |

**Décision B (26 décembre 2026).** Dossier complet, empreintes SHA-256 et verdicts dans [6.7-recette.md](docs/etape6/6.7-recette.md). Validé sur cible (copie Raider UE 5.9) pour corniche/abri/météo et visage animé ; validé sur démonstrateur pour vitre, visite Web (dans les effectifs tenus), feuille et givre ; mains de Raider et Raider V15 (UE 5.8) non testés ; canette (buée balayée en boucle `.dsweat`) à corriger (palier 8 bits de `lastPassageTime`, renvoi 7.3) ; charge WebGPU, live animé lourd et gros effectifs Unreal renvoyés à 7.2.

Si les états divergent, vérifier d'abord le solveur puis le lecteur. Si les états concordent, isoler la carte du support et les gouttes avant de modifier le rendu. Un changement de trajectoire reste soumis à Q8. Un dépassement de budget à image correcte ouvre 7.2. Un défaut de forme ou de lumière à états égaux ouvre 7.3 ou le lot 6.4 concerné si la livraison en dépend.

### 14.10 Jalon 6.8 — Étalonner l'accrochage et le glissement (facultatif)

Le §4.5 vise un rendu juste à l'œil. Ce jalon vérifie seulement que les réglages par défaut restent dans des ordres de grandeur physiques. Il ne remplace pas la recette visuelle du jalon 6.7.

**Référence hors ligne.** Le module `surface_tension` de [PhysStudio](https://github.com/zju3dv/PhysStudio) sert de référence. Il implémente Capillary Contact (SIGGRAPH 2021) sous licence Apache-2.0, révision 70338d9 du 16 décembre 2026. L'environnement `physstudio-bh` est installé dans WSL2 sur le PC Windows. Aucun code de ce dépôt n'entre dans `packages/core`.

**Seuil de décrochage.** La relation de Furmidge s'écrit ρ·g·V·sin α = γ·w·(cos θr − cos θa). Le volume V varie comme a³ et la largeur de contact w comme a. Elle donne donc un seuil de la forme a²·s > constante, celle de `D > D_c` au §4.5.

Calculer le `pinRadius` correspondant, pour de l'eau, avec trois hystérésis d'angle de contact :

| Surface | Hystérésis d'angle |
|---|---|
| Verre propre | Faible |
| Pierre | Moyenne |
| Peau | Forte |

Le `pinRadius` doit rester de l'ordre de la longueur capillaire, environ 2,7 mm. La table est ensuite convertie à l'échelle du modèle. Comparer ces valeurs aux préréglages actuels et noter les écarts voulus pour la lisibilité.

**Vitesse de glissement.** Comparer `U = mobility × (D − D_c)/pinRadius²` aux vitesses limites des gouttes glissantes simulées par `surface_tension`, sur une paroi inclinée à trois angles. Un ordre de grandeur suffit.

**Pluie.** Vérifier que l'émission par `rainRate` et la vitesse d'impact restent cohérentes avec des vitesses terminales de 6 à 9 m/s.

**Sortie.** Rédiger une fiche `docs/etape6/6.8-etalonnage.md` contenant :

- le tableau des réglages actuels, de la référence et de l'écart retenu ;
- la révision PhysStudio ;
- un test `core` qui fige les seuils calculés.

Toute modification de loi passe par une révision calibrée et versionnée, comme le prévoit le jalon 6.6.

### 14.11 Jalon 6.9 — Corriger avant la recette

**Origine.** Le début de la recette 6.7, puis la relecture d'un second agent le 25 décembre 2026. Chaque remarque a été contrôlée : quatre prouvées par un essai, les autres lues dans le code, quelques-unes écartées. Le relevé est dans [6.9-corrections.md](docs/etape6/6.9-corrections.md).

| Lot | Livrable | Condition de sortie |
|---|---|---|
| 6.9a Modèles et fichiers | Os justes sous un nœud qui n'est pas un os ; version 0 refusée | Même pose que Three.js ; `pnpm assets` identique à l'octet |
| 6.9b Composant Unreal | Aucune boucle sans fin à la reprise ; emplacements stables au dégel | Tests qui échouent sans la correction |
| 6.9c Pont météo de Raider | Porteur sans matériau vivant ; abri sec dès le lancement | Gouttes en mouvement après 5 s |
| 6.4i Brume | Gouttes jamais plus sombres que la peau voisine | Film `visage` avec éclair ; image sans brume inchangée |
| 6.4d.1 Feuille | Goutte pendante tournée vers la gravité | Même forme en TSL, HLSL et TypeScript ; plafond inchangé |
| 6.4e.0 Canette | Buée ronde quelle que soit l'échelle des UV | Trous ronds sur la canette ; plan inchangé |
| 6.9d Lecteur Web et live | Loupe juste sur un support agrandi ; réglages du live effectifs | Image par défaut identique au pixel |
| 6.9e Studio | Fichier refusé sans effet ; givre sans retard | Un contrôle par défaut dans `run-studio` |
| 6.9f Gel sans saut | Une goutte gèle là où elle est | Aucune image en retard dans le témoin Unreal |

**Règle.** Aucun changement du solveur, du format ni d'une référence. Un défaut qui en demande un va au §15.

<a id="etape-7"></a>

## 15. Étape 7 — Après la livraison B

Fiche : [7-suite.md](docs/etape6/7-suite.md). L'ordre peut changer selon les verdicts de 6.7.

| Jalon | Résultat attendu | Condition |
|---|---|---|
| 7.1 Solveur | Rayons parallèles aux axes, bords libres, coulures de vitre moins droites | Accord Q8. Une seule régénération, TypeScript et Rust ensemble |
| 7.2 Charge | 50 plantes sous 1,0 ms et 10 personnages sous 1,5 ms de fil de jeu ; mode live sous 4 ms | Image inchangée, ou choix de l'utilisateur |
| 7.3 Image | Col et lentille à la pointe, buée sans trame, relief indépendant de la distance | Une variante à la fois, captures à trois distances |
| 7.4 Poids Web | Téléchargement mesuré, puis réduit | Format inchangé |
| 7.5 Étalonnage | Jalon 6.8 | Facultatif, avant 7.1 si l'accrochage change |
| 7.6 Boue | Taches de boue qui s'ajoutent, sèchent, craquellent et se lavent, avec un seul curseur | Couche à part, solveur et format inchangés. Captures montrées avant l'intégration au jeu |
