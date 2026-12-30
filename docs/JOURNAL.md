# Journal

Mesures, écarts au plan et décisions prises en route. Le plus récent en bas.

## 2026-12-08 — Étape 0

- Dépôt Git, espace pnpm (`packages/*`, `apps/*`), TypeScript strict, vitest 5.1.2, vite 8.4.2, three 0.187.0, tweakpane 4.0.5.
- Captures : `tools/shots/shots.mjs` démarre Vite, ouvre Chrome (canal `chrome`, sans écran) avec `--enable-unsafe-webgpu`.
  **WebGPU fonctionne sans écran** sur ce poste : `__info.backend = "webgpu"`.

## 2026-12-08 — Jalon 1.1 (aspect)

- `DropField` : `InstancedBufferGeometry` (dôme paramétré `aDome`) + 4 attributs d'instance `vec4`, un seul appel de dessin.
  La forme est calculée dans `positionNode` (TSL) ; la normale est assignée à `normalLocal` dans la même fonction
  (même mécanisme que `batch()` et `skinning()` de three).
- Écart au plan : la normale n'est pas calculée par différences finies mais analytiquement (normale de sphère corrigée
  par l'inverse des facteurs d'échelle locaux). L'apex rend les différences finies dégénérées ; le résultat est propre à l'œil.
- Matériau des gouttes, comparaison par capture (`tools/shots/out/11_sphere_close_A.png` / `_B.png`) :
  - **A transmission** : aspect « bulle de savon », peu de contenu réfracté, flou de transmission.
  - **B fond réfracté (retenu)** : `backdropNode = viewportSharedTexture(screenUV − décalage)`. Le décalage est une loupe :
    normale vue × taille de la goutte à l'écran (`a / −z_vue`, mis à l'échelle par la projection), plus un assombrissement
    du bord (`vDropRim`). Dans three, `backdrop` ne remplace que la part diffuse : reflets spéculaires et environnement
    restent. Rendu nettement plus proche de vraies gouttes sur une surface.
- Support : `applyWetness` convertit le matériau en `MeshPhysicalNodeMaterial` si besoin, conserve les nœuds existants
  (couleur, rugosité, normale) et les module par l'humidité (4 `load` + bilinéaire manuel, relief par dérivées écran).
- Scènes de test : UV recalculées par `boxAtlas` (projection 6 axes par îlots connexes, empaquetage en étagères) pour une
  densité de texels uniforme et sans chevauchement. Ce dépliage servira aussi aux maillages sans UV propres (étape 4.3).

## 2026-12-08 — Jalon 1.2 (maillage)

- `detmath` (sin, cos, tan, exp, cbrt, atan, atan2) : uniquement + − × ÷ et `sqrt`, réduction d'argument de Cody-Waite
  et séries de Taylor. Écart maximal < 1e-9 face à `Math.*` sur 10 000 valeurs (test). Arrondis faits par
  `Math.floor(x + 0.5)` (et non `Math.round`) pour être identiques en C++.
- `Rng` xoshiro128** + splitmix32 ; `hash32` ; bruit de valeur 3D ; bruit 1D périodique.
- `buildProxy` : soudure par grille de pas ε avec recherche dans les 27 cases voisines (deux points à moins de ε
  de part et d'autre d'une frontière de case sont bien fusionnés), triangles dégénérés retirés, repères par triangle,
  adjacence par demi-arête (voisin à la normale la plus proche si l'arête est non manifold), coques connexes.
- Écart au plan : au lieu d'un angle dièdre (qui demanderait `acos`), chaque demi-arête porte le cosinus entre normales
  (`edgeCos`) et un drapeau convexe (`edgeConvex`). Le solveur compare à `dCos(edgeAngle)`.
- BVH plat, médiane de l'axe le plus long, feuilles ≤ 4. Tests : 1 000 rayons et 300 points les plus proches identiques
  à la recherche exhaustive à 1e-12 près.
- Les typages TSL de `@types/three` 0.187 rejettent des expressions valides : dans `dropMaterial.ts` et `wetness.ts`,
  l'espace `three/tsl` est typé `any`. Le reste du dépôt passe `tsc --noEmit` en mode strict.

## 2026-12-08 — Jalons 1.3 à 1.7 (solveur)

- `DropSim` (`packages/core/src/sim/sim.ts`) : ordre du tick du plan (émission, croissance/évaporation, forces +
  accrochage + déplacement + détachement, arcs, fusion, nettoyage). Tableaux typés, cases libres en pile.
- Marche sur la surface en barycentriques ; passage d'arête par rotation autour de l'arête (composante le long de
  l'arête conservée, composante sortante reportée sur la direction entrante du voisin, déterminée géométriquement :
  fonctionne aussi si l'orientation des triangles est incohérente). Bord libre : saut de coque, sinon la goutte longe
  le bord (sommet opposé ignoré tant qu'on reste dans le triangle) et retient la direction de sortie pour le détachement.
- Écart au plan (attirance vers le mouillé) : avec des sondes à ±1,5 a, une goutte voisine ne « voit » jamais une
  traînée de largeur 2 × 0,6 a. Les sondes sont à ±a et ±3 a, 1,5 a devant la goutte, sommées de chaque côté.
  Le test « rigole » passe (la seconde goutte, lâchée à 6 mm, rejoint la traînée en < 10 cm).
- Perles : la perle garde la goutte mère comme `parent` et ne fusionne pas avec elle tant qu'elles se touchent.
- Écart au plan (bruit, BVH) : `Math.round` remplacé par `floor(x + 0.5)`, `x ** 2` par `x * x` partout dans le
  cœur (résultats identiques en C++). Le cœur n'utilise que la syntaxe effaçable (`erasableSyntaxOnly`) : il tourne
  directement sous `node --experimental-strip-types`.
- Studio : solveur en direct, rasteriseur de traînées (`packages/bake/src/WetMapRasterizer.ts`, 1024² par défaut,
  texels triés par cellule 3D de 2 mm, dilatation de 4 texels précalculée), Tweakpane, statistiques.
- Scène `ledge` refaite : la subdivision triangle par triangle créait des jonctions en T (bords libres parasites).
  Le profil est maintenant extrudé sur un treillis de 5 mm (`latticeExtrude`) : toutes les faces se raccordent.
- Captures `tools/shots/out/13_*` : rigoles ramifiées sur le plan, traînées sinueuses sur la sphère, gouttes pendantes
  accumulées sous le rebord. Constats : traînées trop contrastées (bord adouci ajouté au rasteriseur, porosité par
  matériau : peinture 0,12, peau 0,35, pierre 0,9, métal 0,04), carte 512² trop floue en gros plan (1024² par défaut).
- Coût mesuré au démarrage des captures (moyenne sur l'avance initiale, fil principal du navigateur) :
  sphère 1 900 gouttes ≈ 1,3 ms/tick ; plan 2 500 ≈ 1,6 ms ; rebord 4 000 ≈ 3,3 ms. **Au-dessus du budget de 1,5 ms
  pour 4 000 gouttes** : optimisation prévue au jalon 1.9 avec le banc.

## 2026-12-08 — Jalon 1.8 (pluie) et performances du solveur (début du jalon 1.9)

### Pluie
- Exposition par lancer de rayons, émission pondérée (table d'alias), vent périodique avec rafales : déjà en place.
  Réglages : `lightRain` (6 → 10 gouttes/m²/s, direction `[0.1, −1, −0.3]`) et `storm` (direction
  `[0.2, −1, −0.45]`, vent `[0.6, 0, −0.4]`) : avec les directions d'origine, la pluie n'atteignait presque pas la face
  avant du rebord vue par la caméra de référence.
- Traînées « perlées » aux grandes vitesses (un dépôt par tick) : les dépôts suivent maintenant tout le segment parcouru.
- Captures `tools/shots/out/18_*` regardées : zone sous le rebord sèche dans les deux presets ; `lightRain` = gouttes
  éparses sans rigole, `storm` = rigoles ramifiées sur le mur, rangée de gouttes au bord du rebord, flaque de gouttes
  au sol. Constat pour le jalon 1.9 : sur le plan en sueur, le reflet de l'environnement surexpose le centre des traînées.

### Performances (banc `pnpm bench`, Node 22, meilleur de 4 séries de 60 ticks ; machine partagée, bruit ±20 %)
Écarts au plan, tous déterministes (rien ne dépend de l'ordre d'itération d'une Map ni de l'horloge) :
- **Fusion** : la grille unique de cellule 2·rMax mettait des dizaines de gouttes par cellule (rMax ≈ 4 mm pour une
  médiane de 0,7 mm) : 3,1 ms. Maintenant : grille A (cellule 2·rRef, rRef = max(pinRadius, 90e centile des rayons,
  par histogramme)) pour les paires petite–petite, en demi-voisinage (13 + 1 cellules) ; grille B (cellule
  2·rMax·mergeFactor) parcourue par les seules grosses gouttes. Chaque paire a un unique propriétaire.
- **Gouttes immobiles en quinconce** (`STATIC_PHASE = 4`) : une goutte qui n'a pas bougé n'est réévaluée (accrochage,
  détachement, fusion immobile–immobile) qu'un tick sur 4, phase = (indice + tick) mod 4. Ce qui la fait changer
  (croissance, séchage, pose) est lent ; retard maximal 25 ms. Les gouttes en mouvement sont traitées à chaque tick.
  Le test « surplomb » avance donc de 4 ticks au lieu d'un avant de vérifier le détachement.
- **Hachage des cellules** : `Math.imul(x, k)` a des bits bas qui ne dépendent que des bits bas de x : avant masquage,
  finaliseur murmur3 (fmix32) obligatoire (sans lui, la table de fusion était faite de longues grappes).
- **Grille d'humidité** : les dépôts en boule 3D remplissaient 2 à 3 couches de cases qu'aucune lecture (toujours sur
  la surface) ne consulte, et les cases sèches n'étaient jamais retirées : 1,27 M cases (~100 Mo) sur la paroi d'essai,
  chaque lecture était un défaut de cache. Maintenant : dépôt en capsule le long du segment parcouru, limité aux cases
  que le plan tangent traverse ; briques de 4×4×4 cases contiguës ; seul le tick du dernier dépôt est stocké (la valeur
  valait toujours 1) ; cases sèches effacées à chaque reconstruction de la table (hors mode enregistrement).
  Le rasteriseur de la carte (écouteur `onDeposit`) reçoit toujours les mêmes points espacés.

| Cas | Gouttes (dont mobiles) | Avant | Après |
|---|---|---|---|
| Sueur, sphère 20 480 tri., 8 000 sites/m² | 1 350 (110) | 1,07 ms | 0,44–0,54 ms |
| Sueur, sphère, 30 000 sites/m² | 2 300 (160) | 2,38 ms | 0,88–0,99 ms |
| Sueur, sphère, 60 000 sites/m² | 3 100 (220) | 3,86 ms | 1,31–1,34 ms |
| Orage, paroi 0,36 m², 40 gouttes/m²/s | 3 900 (85) | — | 0,90–1,07 ms |
| Orage, paroi, 160 gouttes/m²/s | 4 800 (170) | 2,86 ms ¹ | 1,26–1,30 ms |
| Orage, paroi, pinRadius 0,8 mm, 800/m²/s | 7 100 (530) | 5,50 ms ¹ | 3,16 ms |
| Orage, paroi, pinRadius 0,7 mm, 1 200/m²/s | 7 700 (1 570) | 8,94 ms ¹ | 4,75 ms |

¹ Mesure intermédiaire (le cas de la paroi a été ajouté en cours de route) : après la première refonte de la fusion,
avant celles de la grille d'humidité et des grosses gouttes. La colonne « Avant » de la sphère est l'état initial.

**Budget §11 (4 000 gouttes dont 1 000 en mouvement ≤ 1,5 ms) : tenu pour 4 000 gouttes peu mobiles (≈ 1 ms), pas
tenu pour 1 000 gouttes mobiles** : une goutte mobile coûte ≈ 2 µs par tick (marche, 5 lectures d'humidité, dépôt en
capsule, voisinage de fusion à chaque tick), soit ≈ 2 ms pour 1 000 mobiles à elles seules. Le solveur sert au bake
(étape 2) et à l'aperçu du Studio ; le lecteur de jeu n'exécute pas le solveur. Pistes si nécessaire : Worker dédié,
lectures d'humidité mises en cache par triangle, WASM.

## 2026-12-08 — Jalon 1.9 (réglage)

- **Fausse caustique** (PLAN §5.2) : croissant émissif près du bord de la goutte, du côté opposé à la projection de
  la lumière principale dans le plan du support, pondéré par l'éclairement (L·N). `dropUniforms.lightDir` est dans
  l'espace local du champ de gouttes (le Studio le met à jour à chaque image) ; force 0,8 par défaut. `emissiveNode`
  vérifié dans les sources r187 (`MeshStandardNodeMaterial.js`, `NodeMaterial.js`). Comparaison 0 / 2 regardée.
- **Micro-condensation** (PLAN §5.3.4) refaite à l'échelle physique : cellules de 1 mm converties par `metersPerUV`
  (métadonnée de l'atlas), rayon 0,1 à 0,4 mm (plus de petites que de grosses), hauteur de calotte ≈ 0,58 r, rugosité
  0,03 sur les gouttelettes ; présence = densité × intensité × masque × saturate(sinceWet / regrowTime). Densité par
  preset dans le Studio (aspect, pas paramètre du solveur) : sueur 0,12, condensation 0,6, autres 0.
- **Bogue corrigé** : `applyWetness` remplaçait le vernis du matériau hôte par `wet × 0,4` (la peinture perdait son
  vernis de 0,6 à sec). Maintenant `max(vernis hôte, wet × 0,4)` et rugosité du vernis mélangée vers 0,05.
- Relief des traînées : hauteur interpolée avec des poids quintiques (pente continue entre texels) ; couleur et
  rugosité gardent l'interpolation bilinéaire du plan (toujours 4 lectures).
- **Constat sur les captures** : les rectangles blancs à bords francs dans les zones mouillées ne sont pas un défaut de
  shader : ce sont les reflets des panneaux lumineux de `RoomEnvironment` dans le film d'eau (vérifié : ils se déplacent
  quand on tourne l'environnement). Sur le plan, le plafonnier remplissait le centre de l'image : environnement tourné
  par défaut de (60°, 45°) (`scene.environmentRotation`, pris en compte par `PMREMNode` en r187 ; paramètres d'URL
  `envx`, `envy`) et caméra « front » du plan relevée. Un environnement HDR plus doux reste à envisager.
- **Presets** : `condensation` ne fusionnait rien avant 40 s (croissance 1,5e-10) : brouillard figé sur toute une boucle
  de 20 s. Croissance 3e-10 : accumulation jusqu'à ~20 s, premières coulures vers 25 s ; capturé à t = 30 s.
- Captures `tools/shots/out/19_*` (liste `tools/shots/presets19.json`) : 5 presets × 3 scènes + 3 gros plans, regardées
  (planche `sheet19.png`). Les presets se distinguent : sueur (rigoles fines et perles), condensation (gouttes denses
  puis coulures), pluie légère (gouttes éparses), orage (rigoles nombreuses), visqueux (rigoles épaisses ramifiées).
- **Hachages de référence** : `tools/golden/cases.ts` (5 cas, 2 400 ticks, graine 7 ; la condensation y a une
  croissance de 8e-10 pour exercer fusions et coulures), `tools/golden/hashes.json`, test
  `packages/core/test/golden.test.ts`, régénération `pnpm golden`. Deux générations successives identiques, et
  identiques sous vitest.
- Mesures du banc : voir l'entrée précédente.

## 2026-12-08 — Jalon 2.1 (format)

- `docs/FORMAT.md` (version 1) : en-tête, blocs alignés sur 4, tables `TRKS` (24 o), `KEYS` (16 o), `ARCS` (48 o),
  `WETM`/`MASK`, champs de `META`, règle de visibilité unique, quantifications (`floor(x·échelle + 0,5)` bornée).
- Précisions ajoutées au plan : drapeaux de piste (`CUT` = piste coupée avec fondu de 0,3 s, `FROM_ARC`), étirement
  `1 + s/64`, `WETM`/`MASK` portent leur largeur et hauteur, lignes de bas en haut (v croissant), positions et
  vecteurs d'arc dans l'espace local du proxy au repos, blocs inconnus ignorés par les lecteurs.
- `packages/format/src/dsweat.ts` : encodeur, décodeur (tables en colonnes), validation (indices, bornes des clés,
  t1 > t0), quantifications. Octets réservés, JSON de `META` et blocs inconnus conservés : `encode(decode(x)) = x`.
- Tests : aller-retour octet pour octet (fichier minimal et complet, octet réservé non nul, bloc inconnu, JSON non ASCII),
  disposition de l'en-tête et du bourrage, erreurs (signature, version, troncature, octets en trop, bloc manquant,
  indice hors bornes), quantifications.

## 2026-12-08 — Jalon 2.2 (boucle)

- `packages/bake/src/loop.ts` : `bakeLoop(proxy, params, { wetRes, metersPerUV })` → fichier `.dsweat` assemblé et
  rapport (type de boucle, périodes, pistes coupées, pistes, clés, arcs, instances simultanées max, octets, durée).
  Ligne de commande `pnpm bake <preset> [sphere|wall] [sortie] [json]`. Studio : dossier « Bake » (bouton, rapport,
  téléchargement), calcul dans un worker (`apps/studio/src/bakeWorker.ts`) ; `?bake=1` lance le bake au chargement
  et `shot=0` garde le panneau dans une capture.
- Conventions de temps (écrites dans FORMAT.md) : instant N = état après le pas qui amène le tick à N ; une piste
  couvre [première image, première absence[ ; pistes enregistrées = naissances apparaissant dans ]0, T] (une
  apparition à T est ramenée à 0) ; gouttes héritées non enregistrées (PLAN §6.1).
- **Écarts au plan (format)** :
  - `ARCS` passe à 52 octets : champ `lift` (décollement le long de la normale, 0,6·a au détachement), sans quoi la
    position d'arc lue diffère de la simulation. FORMAT reste en version 1 : aucun fichier n'avait encore été produit
    (révision notée dans l'historique de FORMAT.md). Tout changement ultérieur incrémentera la version.
  - Visibilité : une copie par entier k ≥ 0 tel que t0 ≤ τ + k·T < t1, et t1 − t0 ≤ 65 535 au lieu de t1 ≤ 2T. Une
    goutte immobile vit couramment plusieurs périodes ; dans une boucle exacte elle est représentée par sa piste
    prolongée, qui se superpose à sa propre « descendance ».
  - `META` : `forcingPeriod`, `loop.cycle`. Validation renforcée : première clé à t0, clés croissantes, avant t1.
- **Écart au plan (convergence)** : une répétition du hachage à un décalage m quelconque (et pas seulement m = 1)
  prouve un cycle exact de m périodes ; la boucle enregistrée dure alors m·T (bornée à 60 s). Cas de test (pluie fine à
  évaporation rapide sur la paroi) : cycle de 2 périodes atteint après 3 périodes, alors que la comparaison avec la seule
  période précédente ne l'aurait jamais vu.
- **Solveur, pour rendre la convergence possible** (hachages de référence régénérés, comportement voulu) :
  - tirages liés à un événement (attente d'un site, espacement des perles, éclaboussures) par hachage de
    (graine, sel, objet, phase de boucle) au lieu d'un flux séquentiel : une perturbation locale ne décale plus tous
    les tirages suivants ;
  - allocation des cases par plus petit indice libre (tas binaire) au lieu d'une pile LIFO : l'indice d'une case agit
    sur la dynamique (phase des gouttes immobiles, ordre des fusions) et la pile gardait sans fin la mémoire de l'ordre
    des morts ; `loopHash` ne hache plus l'ordre interne des cases libres. Mesure A/B entrelacée (sueur, 3 000 gouttes,
    12 × 60 ticks) : médianes 1,60 ms (tas) et 1,57 ms (LIFO), aucun coût. Le banc complet donne aujourd'hui des temps
    plus élevés qu'au jalon 1.8 (sueur 3 100 gouttes : 1,7 à 2,7 ms selon les passages, contre 1,31 ms) ; le même code
    varie du simple au double d'un passage à l'autre sur la machine chargée, l'écart ne vient pas de ce jalon.
- **Boucle exacte sur sphère + sueur : non obtenue. Pourquoi** (mesures sur 16 périodes de 20 s) :
  - chaque site de sueur est un oscillateur autonome (croissance, départ par glisse ou fusion, attente) dont la période
    propre n'a aucune raison de diviser T ; le forçage périodique ne le synchronise pas ;
  - des gouttes immobiles vivent toute la simulation (âge maximal = 10 périodes après 10 périodes ; ~450 gouttes de
    plus d'une période et ~40 de plus de 3 périodes à chaque fin de période) : la mémoire ne s'efface pas ;
  - d'une fin de période à la suivante, 0 à 3 gouttes sur ~2 450 ont un état identique (triangle, barycentriques,
    volume) : la dynamique (fusions en cascade, seuils d'accrochage) amplifie tout écart, il n'y a pas de cycle à
    atteindre. Même constat pour les 4 autres presets.
  Le mode approché du PLAN s'applique : pistes coupées à 2T avec fondu de 0,3 s (drapeau `CUT`). Une boucle exacte
  n'apparaît que si la mémoire s'efface en quelques périodes (gouttes de vie courte, cas du test).
- **Écart au plan (clés, §6.2)** : clés posées par tolérance d'erreur au lieu de 30 Hz et de pas de 2 % du rayon.
  Le lecteur interpole linéairement (position monde, rayon, étirement) entre deux clés ; le bake garantit à chaque tick
  0,1 mm, 2 % et 0,1. Immobiles : « porte pivotante » (intervalle de pentes admissibles) sur le rayon ; en glisse :
  échantillons tamponnés depuis la dernière clé, clé posée sur l'échantillon précédent dès qu'un intermédiaire sort de
  la tolérance. Clés de part et d'autre de chaque discontinuité (fusion, détachement, changement d'état). `keyRate`
  devient la cadence minimale en glisse (2 Hz par défaut).

  | Cas (20 s, graine 7) | gouttes simultanées max | clés 30 Hz / 2 % | clés par tolérance |
  |---|---|---|---|
  | sphère, sueur | 2 348 | 207 743 | 80 826 |
  | sphère, condensation | 3 573 | 467 126 | 89 296 (tolérance 0,05 mm) |
  | sphère, visqueux | 742 | 231 957 | 44 453 (tolérance 0,05 mm) |
  | paroi, pluie légère | 543 | 16 095 | 10 859 |
  | paroi, orage | 669 | 25 716 | 24 649 |

  La pluie demande localement plus de clés qu'à 30 Hz (les rigoles ondulent : l'interpolation à 30 Hz s'écartait de
  plus de 0,05 mm) ; les gouttes immobiles qui grossissent en demandent beaucoup moins.
- **Taille (§11 : ≤ 4 Mo pour 2 000 gouttes sur 20 s)** : Studio, sphère + sueur, carte 512² : 3,54 Mo pour
  2 312 gouttes simultanées, dont 1 Mo de carte. Une carte 1024² seule pèse 4,2 Mo non compressée : à traiter avec la
  carte pleine résolution (2.3), par exemple en ne stockant que les texels couverts.
- Arcs : `t0` = tick de départ ; la goutte quittée est encore visible à cet instant (un tick de recouvrement, l'arc
  étant à `lift` au-dessus d'elle). Durée de bake : sueur 19 s (Node), 32 s (worker du navigateur).
- Carte d'humidité du bake : dépôts d'une seule période (toutes gouttes), instants ramenés modulo T à l'encodage
  (`255 ≡ 0`). Deux passages par texel comme en live ; un dépôt en fin de période suivi d'un dépôt en début de période
  ne sont pas fusionnés (à revoir en 2.3).
- Tests : `packages/bake/test/loop.test.ts` : boucle exacte, nombre de pistes visibles (copies multiples comprises)
  égal au nombre de gouttes vivantes du solveur rejoué, à chacun des 1 200 instants d'un second tour ; boucle
  approchée valide (t0 < T, t1 ≤ 2T + 1, pistes coupées). Format : nouvelles règles de validation testées. 29 tests verts,
  `tsc` propre.
- Captures `22_bake_*` (sphère sueur, plan pluie légère, panneau ouvert après bake) regardées : rapport lisible,
  rendu live inchangé.

## 2026-12-08 — Jalon 2.3 (carte d'humidité)

- **Correction d'un constat du jalon 1.9** : les rectangles blancs à bords francs sur les zones mouillées n'étaient pas
  des reflets de `RoomEnvironment`. Ils ne bougent pas quand on tourne l'environnement (`envy=160`) : ce sont les
  facettes de la sphère. `withAtlas` (Studio) recalculait les normales après `toNonIndexed()`, d'où des normales
  plates par face. Chaque quadrilatère latitude/longitude renvoyait le soleil en bloc dans le vernis du film d'eau, et
  les mêmes facettes faisaient varier l'éclairage diffus du support. Les normales lisses de la géométrie d'origine sont
  conservées. Plus aucun rectangle sur les captures.
- Grain d'albédo des supports de test : bruit 3D en espace objet (`mx_noise_float`, r187) au lieu d'une texture
  plaquée sur l'atlas, qui découpait chaque carte d'UV en bloc. Sans cette correction, aucune couture de la carte
  d'humidité n'était jugeable.
- Diagnostic : `?wetdebug=1` affiche (humidité, hauteur du film, couverture micro) en RVB. Constat : l'humidité est
  continue à travers les frontières de cartes. Il reste des escaliers de texels en gros plan, car une traînée fait
  3 à 5 texels de large en 1024² (0,35 mm par texel sur la sphère de 8 cm).
- Rasteriseur : profil de dépôt plein jusqu'à 0,55 r puis décroissance lisse (smoothstep) jusqu'à 1,15 r, au lieu d'un
  bord franc à 0,4. Le filtrage bilinéaire dessinait ce bord en escalier.
- Scène `uvsphere` : `SphereGeometry` avec ses UV natifs (couture sur le méridien côté −X, pôles dégénérés), caméras
  `seam`, `seamClose`, `pole`. Paramètres de contrôle `?mat=` (matériau imposé) et `?campos=x,y,z`.
- Test `packages/bake/test/wetmap.test.ts` sur la sphère UV en 2048², avec l'échantillonnage exact du shader (UV du
  maillage interpolés dans le triangle le plus proche, bilinéaire sur les centres de texels) :
  - traînée à cheval sur la couture, comparée de part et d'autre (¼ à 4 texels) sur tout son profil : écart maximal
    0,0001, centre ≥ 0,95 ;
  - dépôt au pôle, 24 directions à 0,5 et 1 mm : toutes ≥ 0,95, écart < 0,05.
  Les UV analytiques ne conviennent pas près du pôle : le triangle polaire a son sommet en u = x/ws, et un point
  peut tomber dans un trou de l'atlas que le shader n'échantillonne jamais.
- Carte bakée affichable dans le Studio (case « carte bakée », `?showbaked=1`) via `wetSourceFromImage` (RGBA8,
  instants × T, âge modulo T). Captures de la carte bakée 2048² sur la couture, en diagnostic et en rendu : continue,
  pas de couture visible.
- Coût du rasteriseur (sphère UV, 24 320 triangles) : construction 99 ms en 1024², 355 ms en 2048², 1,4 s en 4096² ;
  dilatation ≤ 2 ms.
- **Taille** : carte RGBA8 2048² = 16,8 Mo brute ; deflate 4,9 Mo (50 % de texels mouillés, instants peu
  compressibles). Le bake du Studio passe par défaut en 1024² (4,2 Mo brute), avec un choix 1024/2048/4096. Le format
  v1 reste brut : l'import Unreal convertira la carte en texture compressée, et un serveur web compresse le transfert.
  Un bloc compressé (`WETZ`) est envisageable à l'étape 4.
- Deux passages en boucle : instants ramenés modulo T à l'encodage. Deux dépôts de part et d'autre de la fin de
  période, à moins de 0,5 s, occupent deux passages au lieu d'un ; sans conséquence visible (il faut un troisième
  passage dans la même seconde pour perdre l'ancien).
- Captures `tools/shots/seam23.json` (8 vues : atlas, sphère UV, couture, pôle, carte bakée) et 4 scènes (tore,
  canette, corniche, plan) regardées : normales lisses partout, pas de couture.
- 31 tests verts, `tsc` propre. Hachages de référence inchangés : les UV ajoutés aux maillages de test ne touchent pas
  la simulation.

## 2026-12-08 — Jalon 2.4 (évaluateur)

- `TrackEvaluator` (`packages/format/src/evaluator.ts`), source de vérité de la lecture :
  - curseur par couple (piste, copie), avance amortie quand le temps est monotone, dichotomie après un saut ;
  - interpolation linéaire entre clés en espace monde (position, rayon, étirement, rang, facteur pendant) ;
  - direction `p₂ − p₁` projetée sur le plan tangent, sinon la précédente, sinon (0, −1, 0) ;
  - fondu de coupe (`CUT`) sur 0,3 s ;
  - arcs : mêmes règles que le rendu live (`simBridge.ts`) ;
  - impacts : arcs `LANDED` dont la fin tombe dans `(prevTau, tau]` modulo la boucle.

  Le temps de piste est recalé sur le tick entier quand il en est à 1e-6 près (`snapTick`), car `τ·120` n'est pas
  exact en flottant.
- **Écart au plan, format (avant toute publication)** : `ARCS` passe de 52 à 68 octets. Le bloc gagne `offset`
  (écart entre l'ancre de surface et le point de départ réel), `flags` (`LANDED`), `landTri` et `id`.
  `docs/FORMAT.md` est à jour ; le PLAN annonçait 48 octets.
- Alignement des arcs sur le live :
  - `t0` d'un arc est désormais son premier instant visible (départ au pas k → `t0 = k + 1`) ;
  - `offset` et `v0` sont ramenés à cet instant.

  Avant cette correction, les arcs avaient un tick d'avance.
- **Correction du bake (clés de rayon)** :
  - le rayon enregistré est `radiusOf(vol)`, celui que le rendu affiche ;
  - les clés posées pour clore un segment (`flushPrev`, fin de piste) prennent la valeur de la droite admissible la plus
    proche, la pente étant bornée par les échantillons depuis la clé précédente. Avec la valeur exacte, la droite
    pouvait sortir de la tolérance entre les deux clés.

  Écart de rayon : 2,88 % → 1,97 %, pour une tolérance de 2 %. Bake sueur 20 s : 79 362 clés (80 826 avant), 2,67 Mo
  avec une carte 512².
- Test `packages/bake/test/evaluator.test.ts` : le solveur est rejoué à l'identique, et chaque goutte et chaque arc
  vivants sont comparés à l'instance de l'évaluateur à chaque tick de deux tours (le PLAN demandait seulement les
  instants de clé). Résultats sur 948 080 comparaisons de gouttes et 957 d'arcs :
  - écart de position maximal : 0,1000 mm, soit la tolérance de position du bake ;
  - arcs : 0,0000 mm ;
  - rayon : 1,97 % (seuil du test : 2,1 %) ;
  - aucune instance manquante.

  Second test : chaque arc atterri remonte exactement une fois par tour, pour des pas de 1/120, 1/60, 1/33 et 0,25 s.
- Fichier de référence (PLAN §6.5), généré par `pnpm golden` avec les hachages :
  - `tools/golden/sphere-sweat.dsweat` (1,6 Mo) : sphère de 8 cm au-dessus d'un sol, sueur, boucle de 5 s, carte 64² ;
  - `sphere-sweat.eval.json` (249 Ko) : 20 instants sur 1,1 tour, dont le dernier franchit la boucle.

  Le JSON complet ferait 10 Mo. Il consigne donc :
  - le nombre total d'instances par instant ;
  - toutes les instances d'arc ;
  - les gouttes dont l'identifiant est multiple de 20 ;
  - les impacts ;
  - des valeurs à 7 chiffres significatifs (précision f32).

  Le protocole est écrit dans le fichier : évaluateur neuf, instants dans l'ordre, `prevTau` = instant précédent.
  L'ordre compte, car une goutte immobile reprend sa direction précédente. Le test `packages/bake/test/golden.test.ts`
  vérifie que le re-bake est identique octet pour octet et que l'évaluation est identique au texte près. `.gitattributes`
  marque `*.dsweat` comme binaire.
- Coût de `evaluate` (6 739 pistes, 1 580 instances) : 0,22 ms par appel en lecture monotone, 0,24 ms après saut (Node 22).
- Pas de capture à ce jalon : l'évaluateur n'a pas encore de rendu. La comparaison visuelle live / fichier est le
  critère du jalon 2.5 (lecteur).
- 35 tests verts, `tsc` propre. Hachages de référence du solveur inchangés.

## 2026-12-08 — Jalon 2.5 (lecteur)

- `DropSweatPlayer` (`packages/three/src/DropSweatPlayer.ts`), avec `loadDropSweat` / `parseDropSweat` :
  - **rattachement** : sommet de l'hôte le plus proche par grille de hachage, avertissement au-delà de 0,5 mm
    (`bindGap` = 0 sur l'hôte d'origine) ;
  - **support statique** : échantillonnage du proxy du fichier. Écart au PLAN : les positions des clés ne sont pas
    précalculées au chargement, car l'évaluation coûte moins de 0,4 ms par image ;
  - **`SkinnedMesh`** : `SkinnedSampler` applique `applyBoneTransform` (r187, vérifié dans `SkinnedMesh.js`) à la
    position de repos du proxy (w = 1) et à sa normale (w = 0), avec un cache par sommet et par image. Les os sont mis
    à jour dans `update()`, donc sans retard d'une image (test : écart < 1e-6 m après rotation et translation de l'os) ;
  - **sortie** : l'évaluateur écrit directement dans les tampons d'instances du `DropField` ;
  - **intensité** : part des gouttes par rang, et humidité `min(1, intensité × 1,5)`, comme le live ;
  - **`dryness`** : réduit l'humidité (uniforme existant) et la part des gouttes visibles
    (`intensité × (1 − dryness)`) ;
  - **niveaux de détail** en pixels par millimètre au point de l'hôte le plus proche, avec 15 % d'hystérésis :
    - 0 : tout ;
    - 1 (< 4 px/mm) : sans micro-condensation, fondu des gouttes dont le diamètre à l'écran passe sous 1,5 px ;
    - 2 (< 0,5 px/mm) : aucune évaluation, humidité constante `META.wetMean` (nouvel uniforme `wetOverride` dans
      `applyWetness`) ;
  - **impacts** : remontés dans `player.impacts` à chaque mise à jour.
- Studio :
  - `periodic=1` applique au live le forçage périodique du bake ;
  - `src=file` lit le fichier au même instant, `τ = (tick − début de l'enregistrement) mod T`, avec le même champ de
    gouttes et le même matériau. Seule la source change.
- **Défaut de la boucle approchée trouvé en vérifiant la bascule (écart au PLAN §6.1).** Avec des pistes jusqu'à 2T,
  une goutte qui vit plus de T a deux copies visibles ensemble (temps τ et τ + T), superposées si elle est immobile.
  Mesure sur la sueur, sphère, 20 s : 191 doublons pour 2 192 instances par instant, dont 187 superposés. Le test de
  l'évaluateur ne le voyait pas, car il ne cherchait que les gouttes du live. Corrections :
  - piste d'au plus T en boucle approchée (une copie visible à la fois) ;
  - une goutte plus longue n'est gardée que sur sa **dernière** période, la plus visible (grosse goutte, départ en
    glisse, traînée, mort naturelle) :
    - `LOOPED` : immobile au même point sur cette période et encore là à la fin de l'enregistrement. Elle est visible
      à tout instant ; sur la dernière seconde, l'état rejoint celui du début, pour un raccord sans saut ;
    - `FADE_IN` sinon : fondu d'entrée de 0,3 s, la goutte apparaît comme une goutte de condensation.

    Les T *premières* secondes, essayées d'abord, faisaient disparaître en fondu les plus grosses gouttes et
    supprimaient leur départ en glisse ;
  - **lignées** : le fichier contient les gouttes émises pendant la période et toute leur descendance (perles,
    atterrissages, éclaboussures) à tout instant, ainsi que leurs arcs. `onBirth(i, from)` donne l'origine d'une
    naissance ; c'est l'écouteur seul qui change, les hachages du solveur sont inchangés. Avant, un arc pouvait partir
    d'une goutte héritée absente du fichier, et la goutte d'un atterrissage apparaître sans arc ;
  - `t0` des pistes et des arcs pris modulo T. Fin d'enregistrement de la boucle approchée portée à 4T (au lieu de
    2T), pour laisser aux descendances nées tard une vie visible complète ;
  - carte d'humidité : dépôts des seules gouttes du fichier, sur toute leur vie (`onDeposit` reçoit l'indice de la
    goutte). Les traînées correspondent exactement aux gouttes affichées ;
  - `docs/FORMAT.md` est à jour : drapeaux `LOOPED` (bit 2) et `FADE_IN` (bit 3), `META.loop.looped`, règle de la
    boucle approchée, et une ligne d'historique (le format n'est toujours pas publié). Le fichier de référence est
    régénéré ;
  - `BakeResult` expose `trackOffset` / `arcOffset` (tick relatif du temps 0 de chaque piste), pour l'outillage et
    les tests.
- **Mesures (sueur, sphère, graine 7)** :

  | | doublons | instances par instant | live |
  |---|---|---|---|
  | 20 s, avant correction | 191 | 2 192 | ≈ 2 420 |
  | 20 s, après correction | 0 | 2 070 (94 bouclées, 12 coupées) | ≈ 2 420 |
  | 60 s | 0 | 2 419, fichier de 5,8 Mo | ≈ 2 420 |

  Le manque restant est inhérent à une boucle approchée. Une goutte qui vit 3T n'est montrée qu'une fois, là où le live
  montre trois gouttes distinctes, à des endroits différents. Au même instant du live, 18 % des gouttes ont plus de
  20 s. Pour la sueur, une boucle de 60 s comble l'écart.
- **Vérifications (`packages/three/test/player.test.ts`, tests du bake)** :
  - **raccord de boucle sur 3 tours, tick par tick** :
    - aucune instance n'apparaît ni ne disparaît en cours de piste ;
    - saut maximal au raccord 2,5 mm, contre 9,2 mm pour un tick ordinaire (arcs) ;
    - chaque impact remonte une fois par tour (414 = 3 × 138) ;
  - **fondus** : 1/36 du rayon au premier tick d'une fenêtre `FADE_IN` ;
  - **skinning, niveaux de détail et hystérésis, intensité et sécheresse** : vérifiés ;
  - **évaluateur** : 730 521 comparaisons de gouttes et 772 d'arcs. Écart maximal 0,1 mm, rayon 1,97 %, aucune
    instance manquante, aucun doublon.
- **Captures** (`tools/shots/play25.json`, sueur, sphère, graine 1, boucle de 20 s, τ = 10 s) :
  - vue d'ensemble : live et fichier ont le même aspect (densité, traînées, reflets) ;
  - gros plan : les gouttes nées dans la période coïncident ; ailleurs, la disposition diffère et le fichier est plus
    clairsemé (1 856 instances contre 2 525 en live), il y manque surtout de grosses gouttes anciennes ;
  - **conclusion** : la bascule est indiscernable en vue d'ensemble, pas en gros plan sur une boucle approchée de
    20 s. Le critère du jalon n'est donc tenu qu'en partie : le défaut est inhérent à une boucle approchée de 20 s, et
    une boucle de 60 s comble l'écart de densité (mesure ci-dessus) ;
  - **raccord** : entre τ = 20 − 1/120 et τ = 0, 0,002 % des pixels changent de plus de 24/255, contre 0,5 % pour un
    tick ordinaire ; les tours 1 et 3 sont identiques au pixel près.
- **CPU, `pnpm bench:player`** (Node 22, 1 200 images à 60 Hz, moyenne / p99) :

  | | 20 s, 9 173 pistes, 2 074 gouttes | 60 s, 26 859 pistes, 2 448 gouttes |
  |---|---|---|
  | statique | 0,32 / 0,68 ms | 0,55 / 0,95 ms |
  | niveau 1 | 0,38 ms | 0,47 ms |
  | niveau 2 | 0,001 ms | 0,002 ms |
  | squelettique (2 os animés) | 0,76 / 1,43 ms | 1,17 / 1,81 ms |

  L'évaluation parcourt toutes les pistes : son coût croît avec la durée de boucle.
- 41 tests verts, `tsc` propre, hachages de référence du solveur inchangés.

## 2026-12-08 — Revue bibliographique et audit physique (avant jalon 2.6)

Vérification des références citées, ajout d'articles récents (2002–2021) et confrontation quantitative au solveur actuel (`packages/core/src/sim/sim.ts`, `params.ts`, `presets.ts`) et aux shaders (`packages/three/src/dropMaterial.ts`, `wetness.ts`).

### Références vérifiées

- **Physique des gouttes & mouillage** :
  - **Furmidge (1962)**, *J. Colloid Sci.* 17(4), 309–324 : force de rétention $F_\parallel = k\,w\,\gamma(\cos\theta_R - \cos\theta_A)$.
  - **Harkins & Brown (1919)**, *J. Am. Chem. Soc.* 41, 499–524 ; **Pitts (1974)**, *J. Fluid Mech.* 63, 487–508 : loi de Tate corrigée et volume maximal stable d'une goutte pendante sous plafond horizontal (échelle longueur capillaire $\ell_c = \sqrt{\gamma/(\rho g)} \approx 2,72\text{ mm}$ pour l'eau à 20 °C).
  - **Picknett & Bexon (1977)**, *J. Colloid Interface Sci.* 61(2), 336–350 ; **Hu & Larson (2002)**, *J. Phys. Chem. B* 106(6), 1334–1344 : évaporation en air calme limitée par diffusion, $\dot{m} = -\pi R D(1-H)c_v f(\theta) \propto R$ (et non $R^2$).
  - **Podgorski, Flesselles & Limat (2001)**, *Phys. Rev. Lett.* 87, 036102 (« Corners, cusps, and pearls in running drops ») ; **Le Grand, Daerr & Limat (2005)**, *J. Fluid Mech.* 541, 293–315 (« Shape and motion of drops sliding down an inclined plane ») : transitions arrondi → coin → pointe (*cusp*, demi-angle critique ~45°) → perlage gouvernées par le nombre capillaire $Ca = \eta U / \gamma$.
  - **Kim, Lee & Kang (2002)**, *J. Colloid Interface Sci.* 247, 372–380 ; **Puthenveettil et al. (2013)**, *J. Fluid Mech.* 726, 26–61 : loi de vitesse de glisse (dissipation ligne de contact / régime inertiel).
  - **Gao et al. (2018)**, *Nature Physics* 14, 191–194 (« How drops start sliding over solid surfaces ») : distinction friction statique / friction cinétique (rapport cinétique/statique typique ~0,65–0,90).
  - **Peau & sueur** : littérature dermatologique/physiologique : angle de contact statique de l'eau sur peau ~70–113° (plus mouillable sur zones riches en sébum comme le front, forte hystérésis), densité ~200–360 glandes eccrines/cm² au front, débit ~1 mg·cm⁻²·min⁻¹ au repos/chaleur douce.
- **Infographie — simulation sur surfaces** :
  - **Kaneda, Zuyama, Yamashita & Nishita (1996)**, *Pacific Graphics* ; **Kaneda, Ikeda & Yamashita (1999)**, *JVCA* : modèle particulaire discret sur surfaces courbes avec mémoire d'humidité (le plus proche de notre approche).
  - **Fournier, Habibi & Poulin (1998)**, *Graphics Interface* (« Simulating the Flow of Liquid Droplets ») : séparation mouvement sur maillage triangulaire / forme.
  - **Wang, Mucha & Turk (2005)**, *ACM TOG / SIGGRAPH* (« Water Drops on Surfaces ») : level-set + angle de contact.
  - **Zhang, Wang, Wang, Tong & Zhou (2012)**, *IEEE TVCG* (« A Deformable Surface Model for Real-Time Water Drop Animation ») ; **Zhu et al. (2014)**, *SIGGRAPH* ; **Da et al. (2016)**, *SIGGRAPH* ; **Stomakhin, Moffat & Boyle (2019)**, *SIGGRAPH Talks* (« A Practical Guide to Thin Film and Drips Simulation ») ; **Ruan et al. (2021)**, *SIGGRAPH*.
- **Rendu des matériaux mouillés & temps réel jeu** :
  - **Lekner & Dorf (1988)**, *Applied Optics* 27(7), 1278–1280 (« Why some things are darker when wet ») : réflexions internes multiples dans les pores (assombrissement **et** hausse de saturation).
  - **Jensen, Legakis & Dorsey (1999)**, *EGWR / Rendering Techniques '99* (« Rendering of Wet Materials ») : modèle double couche + diffusion sous-surfacique.
  - **Tatarchuk (2006)**, *EG Workshop on Natural Phenomena / I3D / ATI ToyShop* (« Artist-Directable Real-Time Rain Rendering in City Environments »).
  - **Lagarde (2013)**, série « Water drop 3a/3b – Physically based wet surfaces » : approximation PBR porosité, assombrissement `lerp(1, 0.2, porosity)` (ou puissance pour la saturation) et baisse de rugosité.

### Écarts mesurés et pistes d'amélioration

| Mécanisme | Modèle / ordre de grandeur physique | Implémentation actuelle | Verdict |
|---|---|---|---|
| Accrochage (`pinRadius`) | Furmidge : $a^2\sin\alpha = 2k\ell_c^2\Delta\cos\theta / c_\theta$ ⇒ $a \approx 1,4\text{–}2,6\text{ mm}$ pour l'eau ($\ell_c = 2,72\text{ mm}$) | `a²·slope > pinR²`, `pinRadius = 1,5–1,9 mm` | **Loi d'échelle exacte**, valeurs dans la plage réelle. Manque le couplage $1/\sqrt{c_\theta}$ si l'utilisateur change `contactAngle`. |
| Friction statique / cinétique | Gao et al. (2018) : rapport ~0,65–0,90 | `stopFactor = 0,7` | **Cohérent.** |
| Vitesse de glisse | Kim et al. (2002) / Puthenveettil (2013) : $0,05\text{–}0,35\text{ m/s}$ typique pour 20–50 µL | ~0,15–0,35 m/s en pratique (`mobility = 0,15`), plafond `maxSpeed = 1,5 m/s` | **Cohérent** en régime usuel (`maxSpeed` un peu haut pour de l'eau). |
| Forme arrière & perlage | Podgorski (2001) / Le Grand (2005) : coin puis pointe (*cusp*, demi-angle ~45°) à l'arrière ; perlage hydrodynamique pur à $Ca_c \sim 10^{-2}$ (plus tôt sur défauts de surface) | Étirement elliptique (`x < 0 ? x·stretch : x`) sans pincement en pointe ; `beadMinSpeed = 0,03 m/s` | **Piste visuelle (shader seul, sans toucher aux hachages)** : pincer légèrement `y` vers l'arrière quand `stretch > 1,3` pour obtenir le vrai coin/pointe en goutte d'eau. |
| Évaporation | Picknett & Bexon (1977) / Hu & Larson (2002) : $\frac{dV}{dt} \propto -a$ (vie $\propto a^2$ ; 5–15 min pour $a = 1\text{ mm}$) | `ev = evaporation · a² · dt` (vie $\propto a$ : ~300 s pour 1 mm, ~60 s pour 0,2 mm) | **Écart de loi d'échelle** : passer en $\propto a$ accélère sélectivement la disparition des micro-perles (~12 s pour 0,2 mm à durée égale pour 1 mm), ce qui nettoie les vieilles gouttes et aide la boucle. |
| Surplombs & détachement | Pitts (1974) / Harkins-Brown (1919) : $a \sim \ell_c \approx 2,7\text{ mm}$ ($V \sim 20\text{ µL}$), fraction partie ~0,6–0,7 | `hangRadius = 2,8 mm` ($V \approx 22\text{ µL}$), `detachFraction = 0,8` | **Très cohérent** ; `detachFraction` légèrement optimiste (0,65–0,7 plus réaliste). |
| Sueur (angle & débit) | Peau : $\theta \approx 70\text{–}100^\circ$, débit ~1–3 mg·cm⁻²·min⁻¹ | `contactAngle = 65°`, `growthRate = 4e-10` (~10–30× plus rapide) | Compression temporelle **volontaire** pour le jeu ; `contactAngle` 75–85° plus fidèle sur peau peu grasse. |
| Assombrissement mouillé | Lekner & Dorf (1988) / Lagarde (2013) : assombrissement **+** saturation (rebonds internes multiples), facteur jusqu'à 0,2 sur très poreux | Multiplication linéaire `baseColor × mix(1, 0.6, wet·porosity)` | **Piste visuelle (shader seul)** : remplacer ou combiner avec une élévation en puissance `pow(baseColor, 1 + k·wet·porosity)` pour retrouver la saturation chromatique de la pierre/tissu/peau mouillés. |
| Caustique des gouttes | Lentille convergente projetée sur le support, proportionnelle à l'éclairement reçu | `emissiveNode` pondéré par `L·N` (mais non atténué par les ombres portées / intensité lumineuse) | Bon rendu sous éclairage direct ; à garder en tête pour les zones d'ombre en jeu (moduler par l'intensité de la lumière principale). |

Aucune modification de code ni de hachage n'a été faite à ce stade : décision laissée à l'utilisateur avant le jalon 2.6.


### Relecture de l'audit : corrections et compléments

Points revérifiés par recherche le 2026-12-08. Ce qui reste cité de mémoire est marqué « non vérifié ».

**Corrections**

- **Assombrissement.** La formule en puissance n'est pas de Lagarde. Son shader (« Water drop 3b », lu) est une
  multiplication linéaire, de même forme que la nôtre :
  `Diffuse *= lerp(1, lerp(1, 0.2, (1 − Metalness) × Porosity), WetLevel)`, puis
  `Gloss = lerp(1, Gloss, lerp(1, factor, 0.5 × WetLevel))`. La hausse de saturation y est citée (Lu et al.) sans
  formule. L'article de Lekner et Dorf n'a pas pu être lu (accès refusé) : son équation n'est donc pas vérifiée. Lu
  chez Lagarde : albédo sec 0,12 → facteur 0,68 ; Zhang et Voss (2006) jugent ce modèle insuffisant. Notre facteur
  (0,64 pour la pierre) est dans cette plage. Aucune formule en puissance à implémenter sans source.
- **Coin et pointe.** Les seuils sont en nombre capillaire : coin vers Ca ≈ 0,004, perlage vers 0,007 (Snoeijer et
  al., huile silicone) ; pointe à 45° de demi-angle (Le Grand 2005), perlage vers 25 à 30°. Pour l'eau, Ca = 0,004
  correspond à 0,29 m/s. Notre étirement vaut 1,3 dès 0,024 m/s et sature à 3,2 dès 0,18 m/s : pincer à partir de
  1,3 serait dix fois trop tôt. Si on pince, seulement près de la saturation (étirement > 2,5).
- **Perles.** `beadMinSpeed` = 0,03 m/s est 10 à 15 fois sous le perlage hydrodynamique de l'eau. Nos perles
  figurent le liquide retenu par les défauts de la surface, pas le perlage de Podgorski. Le réglage reste valable,
  mais cette référence ne le justifie pas.
- **`detachFraction`.** La plage 0,65 à 0,7 vient de Harkins et Brown, qui traitent une goutte au bout d'un tube.
  Sous un plafond plan, le volume maximal ne dépend que de l'angle de contact et n'a pas de forme close ; aucune
  valeur trouvée pour l'eau. On garde 0,8 faute de source.
- **Évaporation.** La loi en `a` vaut en air calme. Avec du vent, la corrélation de Ranz et Marshall
  (`Sh = 2 + 0,6 Re^½ Sc^⅓`, non vérifiée) donne un exposant proche de 1,5.

**Mesure : évaporation en `a` (essai annulé ensuite, code inchangé)**

Sueur, sphère, graine 7, 8 périodes de 20 s ; loi `evaporation × 1 mm × a`, même durée de vie à 1 mm.

| | gouttes vivantes | plus de 20 s | immobiles au même point sur 20 s |
|---|---|---|---|
| loi actuelle (`a²`) | 2 423 | 443 (18 %) | 464 |
| loi en `a` | 1 765 | 94 (5 %) | 94 |

Les gouttes de plus de 20 s sont la cause du manque de la boucle approchée (jalon 2.5) : la loi en `a` le réduirait
d'un facteur 4 à 5. En contrepartie, 27 % de gouttes en moins : le preset est à re-régler, les hachages et le fichier
de référence à régénérer.

**Références ajoutées**

- **Condensation** : Beysens et Knobler (1986), *Phys. Rev. Lett.* 57, 1433, « Growth of breath figures ». Rayon
  d'une goutte isolée en `t^(1/3)`, figure auto-similaire, taux de couverture constant (vérifiés). Exposant 1 avec
  coalescence et couverture proche de 0,55 : non vérifiés. Ce sont deux grandeurs mesurables sur le preset
  `condensation`.
- **Pluie** : Marshall et Palmer (1948), `N(D) = N0 e^(−ΛD)`, `N0 = 8000 m⁻³ mm⁻¹`, `Λ = 4,1 R^(−0,21) mm⁻¹`
  (vérifié). Diamètre médian en volume `3,67 / Λ` (non vérifié) : 1,45 mm à 10 mm/h, 2,1 mm à 60 mm/h. Nos presets
  tirent le rayon uniformément : diamètre moyen 2,2 mm (`lightRain`) et 3,2 mm (`storm`), soit environ 1,5 fois
  trop gros, donc à peu près trois fois moins d'impacts pour la même pluie.
- **Temps réel** : Stuppacher et Supan (2007), CESCG, « Rendering of Water Drops in Real-Time » (carte de hauteur
  sur GPU) ; Chen, Chen et Wong (2013), « A heuristic approach to the simulation of water drops and flows on glass
  panes » ; Kaneda, Kagawa et Yamashita (1993), « Animation of Water Droplets on a Glass Plate ».


## 2026-12-08 — Jalon 2.6 (paquet et exemple minimal)

- **Build de `@drop-sweat/three`** (`pnpm --filter @drop-sweat/three build`) :
  - Vite 8 en mode bibliothèque (`packages/three/vite.config.ts`) : un module ES `dist/drop-sweat-three.js` de 49,8 Ko
    (16,6 Ko gzip), non minifié, avec table de correspondance. `three` (`three/webgpu`, `three/tsl`) reste externe.
    Vite 8 utilise Rolldown : l'option est `build.rolldownOptions` (`rollupOptions` est dépréciée, vérifié dans
    `vite/dist/node/index.d.ts`) ;
  - `@drop-sweat/format` est privé : il est inclus dans le module et passe en `devDependencies` ;
  - déclarations : `tsc -p tsconfig.build.json` (TypeScript 7) émet celles de three et de format sous `dist/types`,
    puis `scripts/dts.mjs` remplace `@drop-sweat/format` par un chemin relatif et les extensions `.ts` par `.js`.
    `dist/index.d.ts` réexporte l'entrée ;
  - `index.ts` réexporte les types utiles de format (`DsweatFile`, `DsweatMeta`, `ImpactEvent`, `SurfaceSampler`) ;
  - `package.json` : `exports` vers les sources dans l'espace de travail, `publishConfig.exports` vers `dist`,
    `files: ["dist"]`, `sideEffects: false` (aucune instruction exécutée au chargement dans three et format,
    vérifié) ;
  - **vérification du paquet** : `pnpm pack`, installation du tarball dans un projet isolé hors dépôt, `tsc` avec une
    configuration standard (`moduleResolution: Bundler`, `strict`, **`skipLibCheck: false`**) : aucune erreur. Un
    import Node du module installé évalue le fichier de l'exemple à τ = 7,3 s : 796 instances, comme le navigateur.
- **Exemple minimal** (`examples/minimal`, `pnpm example`, port 5179) :
  - une page (`index.html`, `src/main.ts`) : `GLTFLoader`, `loadDropSweat`, `DropSweatPlayer`, `OrbitControls`,
    environnement `RoomEnvironment`, curseurs d'intensité et de séchage, lien de bascule WebGPU / WebGL 2 ;
  - l'exemple importe le **paquet construit** (alias Vite vers `packages/three/dist`), pas les sources : c'est le test
    du build. `scripts/prepare.mjs` reconstruit le paquet avant `dev` et `build` ;
  - ressources générées par `scripts/make-assets.ts` à partir du même maillage (scène `ledge` du Studio, soudée :
    13 888 triangles, 11 675 sommets) : `ledge.glb` écrit à la main (glTF 2.0 binaire : positions, normales, UV,
    indices, pierre `0x5f5d58`, rugosité 0,85 ; 529 Ko) et `ledge-storm.dsweat` (preset `storm`, graine 1, carte
    1024²). Rattachement exact : `bindGap` = 0 mm. Le matériau du GLB (`MeshStandardMaterial`) passe par la
    conversion de `applyWetness` : c'est le cas d'un jeu ;
  - les ressources ne sont pas versionnées (5,7 Mo, régénérées en 5 s, déterministes) : `.gitignore`, génération au
    premier `dev` ;
  - `tools/shots/shots.mjs` gagne `--root` (application servie) et `--preview` (build de production).
- **Choix du contenu** (captures regardées) : `lightRain` sur la pierre claire du Studio (`0x8c8a84`) donnait
  203 gouttes petites, à peine visibles, et des traînées presque invisibles. Retenu : `storm` (approx., 3 065 pistes,
  19 947 clés, 125 arcs), pierre plus sombre et caméra plus proche. Carte 512² : traînées nettement crénelées ;
  1024² : crénelage réduit, encore visible sur certains bords ; 1024² retenu.
- **Critère du jalon, tenu** : l'exemple tourne en WebGPU et avec `forceWebGL`, en développement comme en build de
  production (`vite build` puis `vite preview`) :
  - captures `tools/shots/example26.json` (`--root examples/minimal`), τ = 7,3 s et 15,9 s : 796 et 836 instances
    dans les deux moteurs, images identiques à l'œil ;
  - en lecture animée (2 s), τ avance, l'intensité 0,3 réduit les instances (833 → 635), aucune erreur ni
    avertissement dans la console, dans les deux moteurs ;
  - évaluation affichée : 0,2 à 0,3 ms par image pour environ 830 gouttes.
- **Budgets** :
  - `ledge-storm.dsweat` fait **5,06 Mo**, au-dessus de l'objectif de 4 Mo (§11). La carte d'humidité RGBA8 1024²
    non compressée en occupe 4 Mo, les pistes 1 Mo. Le bloc compressé WETZ (étape 4) est la parade prévue ;
  - le module de l'exemple pèse 1 047 Ko minifié (289 Ko gzip), presque entièrement `three/webgpu` (seuil
    d'avertissement de taille de Vite relevé à 1 200 Ko).
- **Constats sans correction dans ce jalon** :
  - le mur vertical supérieur garde peu de gouttes (ruissellement rapide sous l'orage) ;
  - certaines traînées paraissent plus claires que la pierre sèche : reflet de l'environnement sur le relief
    mouillé, déjà présent dans le Studio ;
  - à intensité 0,3, 76 % des instances restent visibles : les rangs sont biaisés vers le bas (jalon 2.5), ce n'est
    pas un défaut du paquet.


## 2026-12-08 — Preset `sweat` : boucle de 60 s

- Décision de l'utilisateur : `PRESETS.sweat.loopDuration = 60` (défaut général inchangé : 20 s). En 20 s, la boucle
  approchée perdait les gouttes de plus de T, plus clairsemée que le live en gros plan (jalon 2.5).
- Tests et hachages inchangés : les cas de référence fixent leur propre durée (`GOLDEN_PARAMS.loopDuration = 5`), et
  les rafales (seul usage de `loopDuration` dans le solveur) sont nulles pour ce preset.
- Bake CLI de la sphère (`pnpm bake sweat sphere`, carte 512²) : 8 périodes, boucle approchée, 26 859 pistes,
  247 321 clés, 665 arcs, aucune piste bouclée, 2 553 gouttes simultanées au plus, 5,82 Mo, **57,9 s**. L'objectif
  « bake ≤ 60 s » du §11 vise une boucle de 20 s en 2048² : une boucle de 60 s le dépassera avec une carte 2048²
  (non mesuré). Le fichier dépasse aussi l'objectif de 4 Mo, qui vise 20 s.


## 2026-12-08 — Jalon 3.1 (squelette du plugin UE 5.9)

- Projet hôte `unreal/DropSweatHost` (UE 5.9.0, CL 60738873) : `.uproject`, cibles `Game` et `Editor`
  (`BuildSettingsVersion.V8`, `EngineIncludeOrderVersion.Unreal5_9`, repris du projet Clairière en lecture seule),
  module de jeu vide, DX12 SM6, Lumen, ombres virtuelles, TSR, vélocité des déformations de sommets.
- Plugin `Plugins/DropSweat`, trois modules :
  - `DropSweat` (Runtime) : `Core`, `CoreUObject`, `Engine` seulement, catégorie de log `LogDropSweat` ;
  - `DropSweatNiagara` (Runtime) : dépend de `DropSweat` et de `Niagara` ;
  - `DropSweatEditor` (Editor) : dépend de `DropSweat` et d'`UnrealEd`.
- Le `.uplugin` déclare le plugin `Niagara` (nécessaire au module pont). Pour un projet qui refuse Niagara, il suffit de
  retirer le module `DropSweatNiagara` et cette dépendance du `.uplugin` ; le module `DropSweat` ne change pas.
- `unreal/build.ps1` regroupe les commandes du §8.6 (`-Build`, `-Content`, `-Test`) :
  - vérification d'isolation avant tout : aucune mention de Niagara hors commentaires dans `Source/DropSweat` ;
  - `-NoHotReloadFromIDE` ajouté automatiquement si un `UnrealEditor` tourne (jamais fermé).
- **Critère tenu** : `Build.bat DropSweatHostEditor Win64 Development` réussit (22 actions, 66 s au premier build) ;
  `DropSweat.Build.cs` n'a aucune dépendance Niagara. Un démarrage de l'éditeur sans rendu charge les trois DLL du
  plugin (`InternalLoadLibrary` dans le log).
- Constat : `UnrealEditor-Cmd -ExecCmds=Quit` seul ne quitte pas l'éditeur (resté à vide 8 min, processus arrêté par
  moi). Les commandes du §8.6 passent par un commandlet ou par `Automation RunTests …; Quit`, qui ne sont pas
  concernés. Les « LogAutomationTest: Error: Condition failed » du démarrage viennent du moteur (avant tout code du
  plugin).


## 2026-12-08 — Jalon 3.2 (import)

- `FDropSweatFile` (module `DropSweat`, sans dépendance au rendu) : décodeur C++ du format v1, ligne à ligne sur
  `decodeDsweat` / `validateDsweat` :
  - lecture petit-boutiste sans contrainte d'alignement ;
  - blocs inconnus sautés, bloc en double, version > 1, troncature et octets en trop refusés ;
  - mêmes contrôles de cohérence que `validateDsweat` ;
  - `ParseMeta` lit les champs de META utiles au lecteur (module moteur `Json`, ajouté en dépendance privée : pas
    du code tiers) ;
  - `StripBlock` recopie le fichier sans un bloc.
- `UDropSweatAsset : UDataAsset` :
  - conserve le fichier tel quel **sans le bloc `WETM`** (tableau d'octets sérialisé d'un bloc), décodé au
    chargement ;
  - expose les compteurs en lecture seule (durée, pistes, clés, arcs, proxy, `wetMean`, `metersPerUV`, `dryTime`),
    la texture `WetTexture` et `AssetImportData` (chemin source pour une réimportation future).
- `UDropSweatAssetFactory` (`.dsweat`) : décode, crée l'asset et, s'il y a une carte, la texture `<nom>_Wet` dans son
  propre paquet :
  - RGBA8 du fichier recopié en `TSF_BGRA8` ;
  - `TC_VectorDisplacementmap`, sans sRGB, sans mip, `TF_Nearest`, bords bloqués ;
  - la ligne 0 du fichier (v = 0) devient la ligne 0 de la texture, puisque glTF et Unreal placent tous deux
    l'origine des UV en haut à gauche (à confirmer visuellement au jalon 3.4) ;
  - `bNeverStream` n'existe pas en 5.9 (vérifié) : non utilisé.
- Tests d'automatisation (`unreal/build.ps1 -Test`, qui affiche maintenant le résultat de chaque test tiré du log) :
  - `DropSweat.Format.ReadGolden` sur `tools/golden/sphere-sweat.dsweat` : compteurs décodés = `META.counts`,
    sommets et triangles = `META.mesh`, boîte englobante = positions, carte 64², `loopSeconds` = celui de
    `sphere-sweat.eval.json` ; troncature, signature et version 2 refusées ; sans `WETM`, même contenu et même JSON ;
  - `DropSweat.Import.Factory` : la fabrique crée l'asset (mêmes compteurs, `WETM` retiré) et la texture
    (64², BGRA8, réglages ci-dessus) ; les 4 096 texels sont identiques au fichier, avec R et B échangés.
  - **Les deux sont verts** (éditeur sans rendu, environ 90 s démarrage compris).


## 2026-12-08 — Jalon 3.3 (évaluateur C++)

- `FDropSweatEvaluator` (module `DropSweat`) : portage ligne à ligne de `TrackEvaluator`, avec le même ordre
  d'opérations en `double`. Les directions mémorisées restent en `float`, comme le `Float32Array` de la référence.
  Repris tels quels : curseur amorti et dichotomie, copies multiples, fondus `CUT` et `FADE_IN`, direction de repli,
  graine `shapeSeed` (`splitmix32` en arithmétique 32 bits non signée) et `%` de JavaScript (`FMath::Fmod`).
- `IDropSweatSurface` (position, normale) et `FDropSweatProxySurface` (normales de sommets pondérées par l'aire,
  comme `ProxySampler`). La surface squelettique du jalon 3.6 implémentera la même interface.
- `FDropSweatFrame` (`USTRUCT`) :
  - contenu : `PosRadius`, `NormalStretch`, `DirPend`, `Misc` (`TArray<FVector4f>`, disposition des attributs
    Three.js), plus identifiant, nature, temps de piste, `LoopTime` et `Impacts` (`FDropSweatImpact`, lisible en
    Blueprint) ;
  - la trame est écrite dans l'espace demandé (`FDropSweatSpace` : permutation signée des axes, puis échelle) ;
    l'identité donne le repère du fichier, la liaison du jalon 3.4 fournira le passage en cm, Z en haut.
- Tests (verts) :
  - `DropSweat.Evaluator.Parity` : protocole du fichier de référence (20 instants, `prevTau` chaîné, intensité 1) ;
    nombre d'instances exact aux 20 instants, 1 525 instances consignées et 141 impacts comparés ; **écart maximal
    5e-7** (temps relatif 2e-16, positions 4e-8 m), contre une tolérance de 1e-4. L'écart restant est l'arrondi à 7
    chiffres du JSON ;
  - `DropSweat.Evaluator.Space` : (x, y, z) m → (x, −z, y) cm, positions et rayons ×100 à 1e-4 cm près, normales
    permutées, mêmes impacts.


## 2026-12-08 — Jalon 3.4 (statique : liaison, composant, ISM)

- `UDropSweatBinding` (module `DropSweat`) : asset `.dsweat`, maillage (`TSoftObjectPtr`), conversion de repère
  (`AxisMap`, `SignMap`, `Scale`), résidus et sommet du maillage le plus proche de chaque sommet du proxy.
- `DropSweatBindingBuilder` (module `DropSweatEditor`) : la conversion est **cherchée**, jamais supposée :
  - 96 candidats (6 permutations × 8 signes × échelles 100 et 1) ;
  - pour chacun, distance au sommet le plus proche sur 500 sommets du proxy (grille de hachage) ;
  - parmi les candidats dont le résidu maximal est ≤ 0,05 cm, le plus petit écart d'UV (bloc `PXUV`) départage les
    symétries ;
  - échec explicite si aucun candidat ne colle (maillage différent de celui du bake).
- `UDropSweatComponent` (`USceneComponent`, `TG_PostUpdateWork`, prérequis sur le tick du maillage cible) :
  - évalue la trame dans le repère de la liaison et la dessine par deux `UInstancedStaticMeshComponent`
    transitoires (calottes, gouttes en vol), sans collision ni ombre ;
  - quatre flottants par instance (fondu, pendant, graine, asymétrie) ;
  - transformations précédentes fournies (`BatchUpdateInstancesTransforms`) ;
  - emplacements d'instance stables par goutte (nature, copie, identifiant), pour des vecteurs de mouvement
    corrects ;
  - expose `GetCurrentFrame()` et l'événement `OnEvaluated` pour le pont Niagara (jalon 3.7).
- `DropSweatMeshes` : calotte unité générée à l'angle de contact du fichier (rayon de contact 1, hauteur
  (1 − cos θ)/sin θ) et sphère unité. Unreal calcule la normale de face par (c − a) × (b − a) : les triangles sont
  écrits (a, c, b). Le test `DropSweat.Meshes.Winding` le vérifie.
- `-run=DropSweatBuild` (`unreal/build.ps1 -Content`) :
  - importe `examples/minimal/public/ledge.glb` (Interchange) et `ledge-storm.dsweat` dans `/Game/DropSweatDemo` ;
  - construit et enregistre `DSB_LedgeStorm` ;
  - régénérable, ignoré par git.
- `ADropSweatShotMode` (module hôte, `unreal/build.ps1 -Shots`, en `-game`, 1280 × 800) : rebord à l'origine, même
  caméra et mêmes instants que l'exemple Three.js (7,3 s et 15,9 s), captures dans `tools/shots/out/ue34`.
- Résultats :
  - **Liaison sur l'import réel** : axes (0, 2, 1), signes (1, 1, 1), échelle 100 ; résidu maximal 0,0000 cm ;
    écart d'UV 0. Deux candidats sont ex aequo (rebord symétrique en x) et les UV les départagent.
  - **Captures** : 796 et 836 gouttes, comme Three.js aux mêmes instants. La projection des arêtes du maillage,
    calculée avec la caméra Three.js (script ponctuel), tombe exactement sur les deux images. Les gouttes sont aux
    mêmes places : calottes du rebord, goutte pendante du coin avant droit, goutte suspendue sous le rebord, sphère
    en vol, micro-gouttes du mur.
  - **Tests** : les 6 tests d'automatisation sont verts. Nouveau : `DropSweat.Binding.FindSpace`, qui retrouve
    trois conversions connues malgré un ordre mélangé et des sommets dupliqués, et refuse un maillage décalé de
    2 mm.
- Écarts et constats :
  - **Repère d'Interchange.** Il convertit le glTF en (X, Z, Y) (`GLTF::ConvertVec3`). C'est une réflexion : on
    passe de main droite à main gauche. Ce n'est pas le (x, −z, y) que je supposais pour le repère de secours du
    composant (utilisé sans liaison), et ce repère de secours est corrigé. Le test `Evaluator.Space` du 3.3 garde
    (x, −z, y) comme simple conversion de test.
  - **Champ de vision.** En jeu, Unreal maintient par défaut le champ vertical (`BaseEngine.ini`,
    `AspectRatio_MaintainYFOV`). Le champ horizontal de la caméra est alors interprété pour un cadre 16:9, d'où une
    image agrandie de 1,11. La caméra de capture impose donc `MaintainXFOV` et le rapport 1,6. Un intégrateur qui
    reprend une caméra Three.js doit faire de même.
  - **Nanite.** Interchange active Nanite sur le maillage importé, mais le matériau de base de ses instances glTF
    (`/InterchangeAssets/gltf/M_Default`) n'a pas l'usage Nanite : en jeu, c'est le matériau par défaut qui
    s'affiche. Ce contenu de plugin n'est pas modifié. Nanite est coupé sur le maillage de démonstration, et le
    matériau hôte du jalon 3.5 remplacera celui-ci.
  - **Enregistrement.** Réenregistrer un paquet relu depuis le disque échouait, faute de libérer son fichier
    (verrou Windows). `SAVE_NoError` masquait l'erreur. Le commandlet appelle maintenant `ResetLoadersForSave` et
    consigne tout échec.
  - **UV.** Avec un écart d'UV nul, Interchange conserve les UV glTF sans retournement : la ligne 0 de la carte
    d'humidité correspond bien à v = 0. La confirmation visuelle se fera avec le matériau d'humidité (jalon 3.5).
  - **Rendu non comparable à Three.js.**
    - Matériau des gouttes : provisoire (`BasicShapeMaterial` teinté, opaque), d'où les micro-gouttes en points
      clairs ; les matériaux de gouttes arrivent au jalon 3.5.
    - Éclairage : soleil à 2,2 lux sans ombre (même convention que Three.js) et biais d'exposition +1 (1,2 / 0,6).
      L'ambiance vient de la cubemap `DaylightAmbientCubemap` du moteur, bien plus directionnelle que le
      `RoomEnvironment` de l'exemple : murs sombres et bleutés.
    - La comparaison porte donc sur les positions, les tailles et le nombre de gouttes, pas sur l'ombrage.
  - **Non vérifié à ce jalon** : la lecture animée (vecteurs de mouvement, impacts en jeu) ; les captures sont
    figées.

## 2026-12-08 — Jalon 3.5 (matériaux)

- Contenu du plugin généré par `-run=DropSweatBuild` (`-PluginOnly` pour s'arrêter là), sous `/DropSweat` :
  - `SM_DropCap_Hi` (6 × 12), `SM_DropCap_Lo` (3 × 8), calottes à 90° que le composant met à la hauteur de l'angle
    de chaque goutte (`CapMeshContactAngle`) ; `SM_DropSphere` ;
  - `T_DropSweat_Dry` (carte nulle 1 × 1, même format que les cartes importées) ;
  - `M_DropSweat_Drop`, `MF_DropSweat_Wetness`, `M_DropSweat_DemoHost`.
  - Construction par `UMaterialEditingLibrary`, sur le modèle de Prairies ; les corps HLSL des nœuds Custom sont
    dans `DropSweatMaterialCode.h`. Chaque matériau est compilé pour PCD3D_SM6 et le commandlet vérifie que le
    jeu de shaders est complet.
- `MF_DropSweat_Wetness` : portage de `wetness.ts`, mêmes formules et constantes.
  - Quatre `Load` et interpolation bilinéaire faite à la main sur l'humidité évaluée ; séchage linéaire ;
    micro-condensation (cellules de 1 mm, hachage PCG de three/tsl) ; relief par gradient d'écran.
  - Assombrissement `lerp(1 ; Darken ; wet × Porosity)`, rugosité, vernis `max(cc ; 0,4 wet)`.
  - Entrées couleur, rugosité, normale tangente, UV (UV0 par défaut), vernis ; sorties de même nom plus `Wet`.
  - Le composant crée les instances dynamiques des emplacements qui exposent `DropSweat_LoopTime` et y écrit la
    carte, le temps, les durées, `MetersPerUV`, l'intensité et la sécheresse. Recette d'insertion :
    `Plugins/DropSweat/README.md`.
- Environnement de comparaison : `pnpm envmap` rend le `RoomEnvironment` de Three.js en cubemap, l'écrit en
  équirectangulaire RGBE 512 × 256 (`tools/envmap/room.hdr`, ignoré par git) dans la convention long-lat d'Unreal,
  et le commandlet l'importe en `T_RoomEnvironment`. La capture l'utilise en lumière du ciel (intensité 0,9) :
  l'éclairage des murs rejoint celui de Three.js.
- **Choix du matériau des gouttes** (PLAN §8.5 : deux variantes à comparer). Variante retenue : **translucide
  couvrante**, comme la variante `backdrop` de `dropMaterial.ts`.
  - Opacité 1, `Surface ForwardShading`, couleur de base noire, spéculaire 0,25 (F0 0,02), rugosité 0,03.
  - L'émissif contient le fond lu par le nœud SceneColor à l'UV de la loupe de Three.js
    (`screenUV − (n.x P00, −n.y P11) × a / profondeur × 0,5`), assombri au bord, plus la fausse caustique.
  - Vélocité de translucidité en sortie.
  - Variantes écartées :
    - **Réfraction par indice (1,333)** : le décalage d'Unreal ne dépend pas de la taille de la goutte. Pour des
      gouttes de quelques millimètres, il lit loin, hors de la goutte, au-delà du support : gouttes noires.
    - **Réfraction « 2D Offset » + Thin Translucent.** Le décalage est calibré (Unreal multiplie l'entrée par
      0,00023 × 4 × taille de vue × (P00, −P11), `DistortionCommon.ush`). Mais la passe de distorsion est rendue
      *après* la translucidité (`DeferredShadingRenderer.cpp`) et relit la couleur de scène goutte comprise :
      l'éclairage de la goutte est déplacé hors de sa silhouette.
      - `r.Translucency.StandardSeparated=1` évite cette auto-réfraction (reflets visibles), mais c'est un
        réglage global au projet.
      - Dans ce tampon séparé, le Thin Translucent hors Substrate rend la goutte noire. Cause non élucidée (piste :
        la composition du tampon de modulation).
    - **Single Layer Water** : gouttes invisibles à la capture, hors un liseré sur la goutte en vol ; non creusé
      davantage.
  - Critères de §8.5 :
    - **Traînée TSR** : aucune traînée sur `ue-anim.png` (gouttes en mouvement, 1 s de lecture après 7,3 s). Le
      personnage en mouvement vient au jalon 3.6.
    - **Reflets Lumen** : le projet hôte a Lumen. Les reflets de premier plan des translucides (réglage de projet)
      changent peu l'image (écart moyen 0,35 / 255, reflets un peu plus nets) : facultatifs, laissés désactivés.
    - **Coût** : non mesuré, prévu au jalon 3.8.
  - Limite : le fond ne contient que les opaques (une goutte en vol devant une calotte ne la voit pas), comme
    `viewportSharedTexture` dans Three.js.
  - `DropSweat_Debug` (1 : bord et caustique ; 2 : UV du fond ; 3 : fond seul) et `-DropSweatDebug[=n]` dans le
    mode de capture.
- Résultats (`tools/shots/out/ue35`, contre `ex26`) :
  - **Gouttes** : 796 et 836 gouttes, comme Three.js. Forme, bord sombre, reflets, loupe, gouttes en vol et
    pendantes sont très proches de Three.js.
  - **Humidité** : les traînées sont aux mêmes places, ce qui confirme l'orientation des UV et de la carte notée
    au 3.4.
  - **Tests** : les 6 tests d'automatisation sont verts.
- Écarts et constats :
  - **Shaders compilés à la demande.** Le jeu lancé depuis l'éditeur compile les shaders absents du cache, et ne
    dessine pas les maillages concernés tant qu'ils compilent. Après chaque régénération, la première capture
    n'avait donc pas de gouttes, ce qui a faussé une partie du diagnostic des variantes. Le mode de capture attend
    maintenant la fin des compilations (`GShaderCompilingManager`) avant les 90 images de convergence.
  - **Traînées plus claires que dans Three.js.** Dans Three.js, une partie des traînées humides est plus sombre que
    le mur sec ; dans Unreal, elles sont plus claires. Les formules sont les mêmes (assombrissement 0,8 à humidité
    pleine, vernis 0,4) : le reflet de l'environnement sur le vernis l'emporte ici sur l'assombrissement. Le mur
    sec est aussi plus clair : luminance moyenne 162 contre 147 sur le bas du mur, capture a. Cause non établie
    (vernis d'Unreal, Lumen ou exposition) ; à reprendre à la passe visuelle du jalon 3.8.
  - **Bord de goutte.** Le bord vaut UV.x² sur la calotte générée à 90°. C'est une approximation de
    `1 − (cos φ − cos θ)/(1 − cos θ)` de Three.js (0,25 contre 0,28 à mi-hauteur pour θ = 70°).
  - **Profondeur de la loupe.** Elle utilise celle du pixel et non celle du centre de la goutte : écart
    négligeable devant la distance de vue.
  - **Relief.** Le gradient d'écran est normalisé comme dans `wetness.ts`, donc dépend de l'empreinte du pixel.
  - **Non vérifié** : Nanite (dérivées `ddx` dans la fonction d'humidité) et Substrate (`r.Substrate` vaut 0 dans
    UE 5.9 par défaut).
  - **Reportés** : la carte `L_DropSweat_Demo` au jalon 3.6 (elle demande le personnage squelettique), les
    recettes Niagara du README au jalon 3.7.

## 2026-12-08 — Jalon 3.6 (squelettique)

- **Personnage de démonstration** (`pnpm character`, `tools/character/make.ts`, sorties dans
  `tools/character/out`, ignoré par git) :
  - capsule de 0,74 m (rayon 0,12 m), 48 secteurs ;
  - UV isotropes (`metersPerUV` exact) ;
  - trois os (racine, dos, poitrine) avec des poids en smoothstep ;
  - animation « sway » de 2 s en boucle ;
  - couleur de peau 0xc08a6c ;
  - bake de sueur de 60 s : 24 Mo, 32 372 pistes, environ 3 000 gouttes à l'écran.
  - **Écart de paramètres** : le preset `sweat` tel quel sature `maxDrops` (8 192) sur cette capsule et donne
    39 Mo. La démonstration prend `maxDrops` 3 000 et `siteDensity` 4 000 ; le preset est inchangé.
- **Import** : le pipeline Interchange par défaut fait d'un glTF skinné un maillage statique. La création du
  physics asset échoue en commandlet (assertion `SkeletalRenderGPUSkin.cpp:673`, la scène n'a pas de rendu
  squelettique). `Import(…, bSkeletal)` passe donc un `UInterchangePipelineStackOverride` contenant un
  `UInterchangeGenericAssetsPipeline` réglé ainsi :
  - `ForceAllMeshAsType = IFMT_SkeletalMesh` ;
  - `bRecomputeNormals = false` ;
  - `bCreatePhysicsAsset = false`.
  - Le motif vient de `UnrealCanvasBridgeTools.cpp` ; la prise en compte de `Task->Options` a été vérifiée dans
    `AssetTools.cpp:3987`.
  - Au réimport, Interchange ne renvoie que le maillage : l'animation est reprise par son chemin.
- **Liaison** : la conversion de repère est trouvée comme pour un statique (résidu 0, écart d'UV 0, trois os).
  Chaque sommet du proxy recopie les quatre os les plus lourds du sommet Unreal le plus proche.
  - **Écart corrigé en cours de jalon.** Les poids venaient d'abord de la description du maillage (flottants).
    Le test contre le moteur donnait 0,287 mm, au-delà de la tolérance de 0,1 mm du PLAN : le tampon de rendu
    quantifie les poids sur 8 bits. Ils sont maintenant lus dans le tampon de rendu du LOD 0, via `BoneMap` de la
    section, sans renormalisation, comme `GetTypedSkinnedVertexPosition`. L'écart tombe à 9,5e-5 mm. Les poids de
    la description ne servent qu'en repli ; le journal du commandlet compte les sommets de chaque source.
- **Skinning interne** (`FDropSweatSkinnedSurface`, module `DropSweat`) :
  - Palette au sens d'Unreal (vecteurs lignes) : `RefBasesInvMatrix[b] × ComponentSpaceTransforms[b]`.
  - Les sommets du proxy sont convertis dans le repère Unreal, skinnés, puis ramenés dans le repère du fichier
    pour l'évaluateur, qui reste inchangé.
  - Calcul paresseux par sommet, avec un cache invalidé à chaque image.
  - Aucune lecture des tampons de rendu à l'exécution.
  - Si le squelette diffère de celui de la liaison, ou si le composant suit un `LeaderPoseComponent`, les gouttes
    restent au repos (avertissement unique).
- **Tests** (8 tests d'automatisation verts) :
  - `DropSweat.Skinning.Surface` : transformation rigide à un os (position à 2e-6 cm, normale à 7e-8, rayon
    inchangé, 1 469 gouttes) ; palette identité ; mélange de deux os (T/2) ; os absent ; cache.
  - `DropSweat.Skinning.Engine` : skinning du personnage dans une pose fléchie (sommets déplacés jusqu'à 55 cm)
    contre `USkinnedMeshComponent::ComputeSkinnedPositions`, mêmes matrices que `GetSkinnedVertexPosition`,
    sans monde. Résultat : 9,5e-5 mm.
- **Sans retard** (critère du jalon). Le composant tique en `TG_PostUpdateWork` avec un prérequis sur le tick du
  maillage. Le mode de capture vérifie le résultat après tous les ticks d'acteurs
  (`FWorldDelegates::OnWorldPostActorTick`) : il réévalue la trame sur la pose finale de l'image
  (`MeasureSkeletonLag`).
  - Scène personnage : **retard 0 cm** sur 277 images, alors que le sommet de la tête bouge jusqu'à 1,6 cm par
    image à 60 i/s.
  - Carte : 0 cm sur 92 images.
- **Carte `L_DropSweat_Demo`** (PLAN §8.5), générée par le commandlet dans `/Game/DropSweatDemo` :
  - le rebord et le personnage, chacun avec son composant ;
  - un sol (`/Engine/BasicShapes/Plane`) ;
  - le soleil de l'exemple, la lumière du ciel `T_RoomEnvironment`, un PlayerStart ;
  - `MI_DropSweat_Skin` (instance du matériau hôte d'exemple à la couleur de peau).
  - En commandlet, les composants ne sont pas enregistrés : pas de rendu squelettique (même assertion qu'à
    l'import), et les ISM sont transitoires de toute façon. La carte les enregistre au chargement.
  - Le paquet de carte est recréé en mémoire (`MarkAsFullyLoaded`). Le recharger depuis le disque provoquait une
    collision de `WorldSettings`.
- **Captures** (`tools/shots/out/ue36`) : `build.ps1 -Shots -Scene character|map`.
  - `ue-char-a` et `ue-char-b` : pose figée à 0,5 s, aux instants 20 et 45 s.
  - `ue-char-anim` : en lecture.
  - `ue-map-anim` : la carte vue du PlayerStart.
  - Constats :
    - Les gouttes restent posées sur la surface pliée : perles sur la silhouette, gouttes pendantes sous la
      capsule.
    - Les traînées et la carte d'humidité suivent la courbure.
    - Sur la peau claire, les gouttes, qui transmettent le fond, se voient moins que sur la pierre.
  - Exposition à 0 EV pour ces scènes, au lieu de +1 EV pour la comparaison avec Three.js. La peau (albédo
    linéaire 0,53, contre 0,11 pour la pierre) saturait sous l'éclairage réglé pour le rebord.
  - Pas de capture de référence Three.js pour le personnage à ce jalon.
- **Coût mesuré** (jeu lancé depuis l'éditeur, build Development, environ 3 000 gouttes) :
  - évaluation 0,70 ms en moyenne, 1,56 ms au maximum ;
  - mise à jour des instances 0,43 ms ;
  - au-dessus du budget de 0,8 ms du PLAN (§11, support squelettique). À traiter au jalon 3.8 : LOD de jeu,
    moins de gouttes pour un personnage, mesure hors éditeur.
- Limites de la v1 : morph targets ignorés, `LeaderPoseComponent` non pris en charge, quatre influences au plus
  (renormalisées).

## 2026-12-08 — Jalon 3.7 (pont Niagara)

- **Écart au PLAN** (§1, hors périmètre : « Niagara généré en binaire par l'agent »). Les deux systèmes d'exemple
  `NS_DropSweat_Drops` et `NS_DropSweat_Splash` sont générés par le commandlet comme les matériaux
  (`DropSweatNiagaraBuilder.cpp`), par les API d'édition de pile exportées de `NiagaraEditor` :
  - `AddScriptModuleToStack`, `AddParameterModuleToStack` ;
  - `GetOrCreateStackFunctionInputOverridePin`, `SetLinkedParameterValueForFunctionInput`,
    `SetDynamicInputForFunctionInput` ;
  - aiguillages statiques par la valeur par défaut de la broche du nœud.
  - L'interdit du PLAN visait l'écriture ou la relecture de `.uasset` comme du texte : rien de tel ici, le moteur
    écrit les assets. Les systèmes restent régénérables (`build.ps1 -Content`) et facultatifs. Le module `DropSweat`
    n'inclut toujours aucun en-tête Niagara (contrôle d'isolation de `build.ps1`).
- **Extension du contrat** `User.*` (le contrat du PLAN est inchangé et toujours écrit) : types natifs de Niagara,
  lus tels quels par les entrées dynamiques `Select*FromArray`.
  - `DropPosition` (Array Position), `DropRotation` (Array Quat), `DropScale` (Array Vector), `DropKind` (Array Int32) :
    pose du maillage unité. Le calcul de l'ISM est sorti tel quel dans
    `UDropSweatComponent::ComputeDropTransform`, appelé par le rendu ISM et par le pont.
  - `ImpactPosition`, `ImpactDirection` (normale unité), `LightDir`.
  - Sans ces types, un système devait reconstruire la pose (base, étirement, hauteur de calotte) dans ses scripts à
    partir des quatre `Vector4`.
- **Constantes des modules** : d'abord écrites en constantes d'itération rapide, comme le fait l'éditeur. Elles
  survivaient pour l'émetteur des éclaboussures mais étaient remises à zéro dans les scripts de particules de
  l'émetteur des gouttes, même juste après `PrepareRapidIterationParametersForCompilation`. `Kill Particles` restait
  donc faux : 79 800 particules pour 836 gouttes à l'image 100. La cause n'est pas trouvée. Les valeurs sont
  maintenant la valeur par défaut de la broche de surcharge (chemin `SetLocalValue` sans itération rapide), compilée
  en littéral : nombre exact à chaque image.
- **Éclaboussures** : l'indice d'impact d'une gouttelette est `ExecIndex / 6` (`Divide_Int`). Sans cette division,
  les gouttelettes 6N … 6N+5 lisaient au-delà du tableau.
- **Compilation en commandlet** : `IsReadyToRun()` reste faux, car il attend le précalcul des PSO, qui n'avance pas
  sans boucle de rendu. Critère retenu : tous les scripts VM valides, aucune compilation en attente, aucune erreur
  (4/4 pour chaque système). `RelayoutGraph` n'est pas exporté : les graphes ne sont pas rangés.
- **Tests** (10 verts) : `DropSweat.Niagara.Assets` relit les deux systèmes (scripts VM compilés, paramètres du
  contrat déclarés, poses poussées égales à `ComputeDropTransform` : 1e-3 cm, 1e-5, 0,05°). La simulation n'est pas
  testable sous `-nullrhi` (`FApp::CanEverRender()` faux) ; elle est vérifiée en mode capture.
- **Mode capture** (`build.ps1 -Shots -Niagara drops|splash`, sorties `tools/shots/out/ue37`) :
  - `drops` : rendu ISM coupé, particules relues après les ticks et comparées par indice aux poses ISM. Sur 256
    images, jusqu'à 836 gouttes : nombre identique à chaque image, 0 étiquette fausse ; écarts de position 5,2e-7 cm,
    d'échelle 6e-8, de rotation 0,034° (quaternions en flottants simples). Poussée du pont : 0,19 ms au plus.
  - `splash` : la lecture dure 6 s au lieu de 1 s, car les impacts sont rares sur le rebord (environ un par seconde).
    5 impacts, 30 gouttelettes nées, toutes à leur image, six par impact ; sur le point d'impact à 3,4e-7 cm ; à
    24,8° au plus de la normale (cône de 50°, ouverture totale) ; vitesses de 42 à 104 cm/s (plage 40 à 110).
  - Captures regardées. `ue-ns-a`, `ue-ns-b` et `ue-ns-anim` ont les mêmes gouttes que `ue35`, aux mêmes endroits.
    Dans `ue-splash-anim`, la bille sombre à droite est une goutte en vol dessinée par l'ISM ; sa réfraction lit le
    fond noir.
- **Écart d'image ISM / Niagara** (pixels qui diffèrent de plus de 8 sur 1 024 000) :
  - ISM contre ISM, deux lancements : 11. ISM contre Niagara : 8 357 à τ 15,9 s. Le TSR n'y est pour rien : 8 311
    sans anticrénelage.
  - Cause : la calotte. L'ISM dessine une calotte construite à l'angle de contact de l'asset (6 × 16), Niagara
    `SM_DropCap_Lo`, une demi-sphère aplatie par l'échelle. Les deux fabriques de sommets transforment les normales
    par la rotation seule (`LocalVertexFactory.ush` `CalcTangentToWorldNoScale`, `NiagaraMeshVertexFactory.ush`
    `GetParticleRotationNoScale`) ; ce sont le profil et les UV du dôme aplati qui diffèrent.
  - Avec `SM_DropCap_Lo` des deux côtés (nouvelle option de capture `-DropSweatCapLo`) : 1 519. Le reste se trouve
    sur le dessus du rebord, où des gouttes translucides se chevauchent et ne sont pas dessinées dans le même ordre.
  - Recette : pour un rendu identique, générer une calotte à l'angle de contact de l'asset et régler
    `NiagaraCapContactAngle`.
- **Limites** (README du plugin) :
  - particules d'une image : pas de position précédente, vélocité nulle pour une goutte qui glisse (traînée TSR
    possible en mode Niagara seul) ;
  - gouttelettes sans collision ;
  - pas de `UNiagaraDataInterfaceDropSweat`, car la copie des tableaux reste sous 0,2 ms (§8.3, à revoir au 3.8 avec
    les mesures).
- Recettes pas à pas (Mesh Renderer sur `SM_DropCap_Lo`, éclaboussures sur `User.Impact*`) dans
  `unreal/DropSweatHost/Plugins/DropSweat/README.md`, conformes à la construction du commandlet.

## 2026-12-08 — Jalon 3.8 (niveaux de détail, mesures, guide d'intégration)

### Banc

- Commande : `build.ps1 -Bench [-Scene ledge|static|character] [-Intensity x] [-Niagara drops] [-NoTrace]`.
- Conditions : jeu en 2 560 × 1 440, deux phases de 600 images (`DropSweat_on`, puis `DropSweat_off`, composant
  caché), régions Insights exportées en statistiques de minuteurs.
- Nouvelle scène `static` : le personnage importé en maillage statique (`SM_CharacterStatic`, import forcé
  `EMeshImport::Static`) avec la sueur de 60 s. Elle mesure le budget « support statique » sur une surface courbe.
- Deux pièges de mesure :
  - `SCOPE_CYCLE_COUNTER` n'émet d'évènement Insights qu'avec `-statnamedevents` (`GCycleStatsShouldEmitNamedEvents`,
    `LaunchEngineLoop.cpp`) ;
  - la vérification Niagara du mode capture (relecture des particules, 13 ms) est coupée pendant le banc.

### Mesures avant optimisation

- 3 000 gouttes statiques : 1,03 ms.
- Personnage : 1,13 ms.
- L'évaluation parcourait toutes les pistes. Côté ISM, `SetCustomData` marquait l'état de rendu sale (sans
  nécessité), et `CalcBounds` parcourait les 3 000 instances (0,118 ms).

### Optimisations

Toutes sont **identiques au bit près** à l'évaluation de référence. Le test `DropSweat.Perf.Evaluator` compare les
trames, y compris le nouveau tableau `Source`, sur une boucle entière à pas irréguliers, aux intensités 1 et 0,3.

- **Index de tranches** : la boucle est découpée en tranches d'environ 1 s, chacune listant ses pistes actives par
  J croissant. L'ordre de sortie ne change pas.
- **Rang minimal par piste** : le rang interpolé est au moins égal au plus petit rang des clés (exact en double). Une
  piste dont ce rang dépasse l'intensité est sautée sans évaluation.
- **Pistes en parallèle** (`ParallelFor`, `Unbalanced`) : jusqu'à 4 morceaux par cœur. Chaque morceau écrit dans sa
  propre trame, de capacité exacte puisqu'une piste donne au plus `Copies` gouttes. Les morceaux sont concaténés dans
  l'ordre. En cas de dépassement, on repasse en série.
- **Skinning** : tous les sommets en parallèle (`PrepareConcurrentReads`), avant la lecture concurrente.
- **Effet sur l'évaluation**, sur le personnage :

  | Méthode | Intensité 1 | Intensité 0,3 |
  | --- | --- | --- |
  | parcours complet | 0,438 ms | 0,365 ms |
  | index de tranches | 0,261 ms | 0,160 ms (avec rang minimal) |
  | index de tranches et parallèle | 0,090 ms | — |
- **ISM** :
  - les emplacements sont tenus par la source de la goutte (piste J, copie C), avec une table à tampons au lieu de
    deux `TMap` ;
  - les poses sont calculées en parallèle (`ParallelForWithPreWork`) pendant que le fil de jeu attribue les
    emplacements ;
  - `SetCustomData` passe en un seul appel, sans `MarkRenderStateDirty` ;
  - les calottes prennent les bornes du support (`bUseAttachParentBound`) : `DropSweatCaps` passe de 118 à 9 µs ;
  - la mise à jour du proxy en fin d'image (`FISMCInstanceDataSceneProxy_Update`) passe de 147 à 94 µs.
- **Pas de raccourci par sous-classe** : `FPrimitiveInstanceDataManager::TransformsChangedAll` et
  `NumCustomDataChanged` ne sont pas exportés (`ENGINE_API` absent).

### Mesures finales

Mesures sans trace (`-NoTrace`), durées en ms :

| Scène | Gouttes | Composant (moyenne) | Évaluation | Instances ou poussée | Médiane | p95 | Fil de jeu (on / off) | GPU des gouttes | Budget §11 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| rebord, ISM | 811 | 0,162 | 0,082 | 0,081 | 0,138 | 0,390 | 1,34 / 1,17 | 0,116 | 0,3 tenu |
| statique, intensité 0,3, ISM | 1 531 | **0,329** | 0,139 | 0,190 | 0,290 | 0,543 | 1,58 / 1,17 | 0,153 | **0,3 dépassé de 10 %** |
| statique, ISM | 3 004 | 0,386 | 0,176 | 0,211 | 0,341 | 0,643 | 1,62 / 1,20 | 0,198 | (2 × le budget en gouttes) |
| personnage, ISM | 2 998 | 0,416 | 0,206 | 0,209 | 0,378 | 0,677 | 1,77 / 1,25 | 0,201 | 0,8 tenu |
| rebord, Niagara | 812 | 0,194 | 0,092 | 0,102 | 0,157 | 0,437 | 1,51 / 1,29 | 0,214 | 0,3 tenu |
| statique, intensité 0,3, Niagara | 1 526 | 0,299 | 0,143 | 0,156 | 0,263 | 0,503 | 1,63 / 1,26 | 0,234 | 0,3 tenu (juste) |
| personnage, Niagara | 3 003 | 0,460 | 0,200 | 0,261 | 0,421 | 0,696 | 1,84 / 1,33 | 0,238 | 0,8 tenu |

- Le GPU des gouttes en 1440p (différence des médianes GPU on − off) reste entre 0,12 et 0,24 ms, pour un budget de
  0,5 ms : tenu.
- En mode Niagara, la phase off coûte encore 0,027 ms de poussée (tableaux vides).

### Écart expliqué : 1 500 gouttes statiques en ISM

- Le composant coûte 0,329 ms en moyenne et 0,290 ms en médiane, pour un budget de 0,3 ms. Le moteur y ajoute environ
  0,094 ms de mise à jour du proxy ISM en fin d'image.
- Le fil de jeu complet passe de 1,17 à 1,58 ms, soit 0,41 ms d'écart.
- Répartition Insights (avec trace) :
  - évaluation : 143 µs (morceaux d'environ 40 µs) ;
  - attribution des emplacements : environ 36 µs ;
  - `Flush` : deux fois 48 µs (`BatchUpdateInstancesTransforms`, puis `SetCustomData`) ;
  - fin d'image : 94 µs.
- Le reste est dans l'API ISM du moteur : deux `ToMatrixWithScale` et un suivi par instance, sans chemin global
  exporté.
- Pour descendre sous 0,3 ms en ISM, il faudrait l'une de ces solutions :
  - un proxy de rendu propre au plugin, avec poses écrites directement dans un tampon GPU (hors PLAN v1) ;
  - moins de gouttes : le niveau 1 en retire 40 % à 0,9 m.
- Le pont Niagara tient le budget sur la même scène (0,299 ms) et reste l'alternative documentée.
- `UNiagaraDataInterfaceDropSweat` (§8.3) n'est pas fait. La poussée coûte 0,156 ms à 1 500 gouttes et 0,261 ms à
  3 000, budgets tenus. Une interface de données éviterait la copie, mais pas l'évaluation. Elle est à reprendre si
  un jeu dépasse 3 000 gouttes par support.

### Niveaux de détail

- Le mode capture balaie la distance (`-DropSweatLodSweep`, `build.ps1 -Shots -LodSweep`). Il fait 35 paliers en
  tout : de 0,45 à 20 m (× 1,25 à chaque palier), puis retour, avec 40 images par palier.
- Mesures sur le personnage, en 1 280 × 800 :

  | Sens | Passage | Distance | px/mm | Gouttes après le passage | Remarque |
  | --- | --- | --- | --- | --- | --- |
  | aller | 0 → 1 | 0,88 m | 2,69 | 1 765 | `MicroMask` 0 |
  | aller | 1 → 2 | 3,35 m | 0,431 | 0 | `WetOverride` 0,056 (moyenne du bake) |
  | retour | 2 → 1 | 2,15 m | 0,730 | — | à 2,68 m (0,558), encore 2 ; seuil de retour 0,575 |
  | retour | 1 → 0 | 0,56 m | 8,16 | — | à 0,70 m (4,29), encore 1 ; seuil de retour 4,6 |

  - Au niveau 0, à 0,45 et 0,70 m : 2 965 gouttes.
  - Au niveau 1, le nombre décroît de 1 765 à 0,88 m jusqu'à 717 à 2,68 m.
  - L'hystérésis est vérifiée dans les deux sens.
- Captures `ue38/ue-char-lod{0,1,2}.png` regardées :
  - niveau 0 : gouttes et coulures nettes ;
  - niveau 1 : coulures, gouttes clairsemées, pas de micro-condensation ;
  - niveau 2 : support uniformément humide, sans goutte.
- Test `DropSweat.Lod` (12 tests verts au total).

### Corrections

- **Mode capture** : le niveau est forcé à 0 hors balayage. Les captures `character` donnaient 1 675 gouttes au lieu
  de 2 965 (niveau 1 actif à environ 1,3 m), et un retard au squelette de 1,8e308 : `MeasureSkeletonLag` réévaluait sans le
  fondu de taille. Elle applique désormais `FadeBySize` au niveau 1, comme `Evaluate`. Retard mesuré : 0 cm sur
  358 images.
- **Import** : l'import statique du glTF skinné plantait (`SkeletalRenderGPUSkin`), faute de surcharge du pipeline.
  Le paramètre `EMeshImport` force maintenant le type.

### Non-régression

Les captures `ue35` (rebord) et `ue36` (personnage) ont été refaites après les changements ISM et comparées aux copies
d'avant, sur 1 024 000 pixels :

| Capture | Écart moyen | Écart max | Pixels à plus de 8 |
| --- | --- | --- | --- |
| rebord a, b | 0,39 | 15 à 16 | 0,002 % |
| rebord, animation | 0,51 | 33 | 0,02 % |
| personnage a, b | 0,09 | 19 à 20 | 0,003 % |
| personnage, animation | 0,22 | 105 | 0,14 % |

- L'image du personnage animé dépend du minutage réel de la lecture ; les deux images sont indiscernables à l'œil.
- Les données d'instance (`SetCustomData` sans `MarkRenderStateDirty`) arrivent bien au GPU.

### Écarts au PLAN

- Mesures en Development, dans l'éditeur lancé en `-game`, et non sur une build cuisinée Shipping. Les chiffres
  sont donc pessimistes.
- Le PLAN cite `stat game` et `stat gpu`. Ils sont remplacés par le banc, qui lit les mêmes temps du moteur : fil de
  jeu, fil de rendu et GPU de chaque image, plus les compteurs `stat DropSweat`. Insights détaille les sous-portées.
  Le coût GPU des gouttes est la différence entre la phase on et la phase off, pas un minuteur de passe : les gouttes
  sont dessinées dans la passe de translucidité commune.
- Budget statique de 1 500 gouttes en ISM dépassé de 10 % en moyenne (médiane dans le budget). Cause et
  alternatives ci-dessus.

### Guide d'intégration

Section « Guide d'intégration en jeu » du README du plugin : réglages (intensité, sécheresse), niveaux de détail,
ISM, Niagara ou hybride, `stat DropSweat` et minuteurs Insights, banc, balayage, coûts mesurés.

## 2026-12-09 — Étape 4.1 (masque d'émission peint)

### Studio

- Le panneau **Masque** donne :
  - un pinceau au clic gauche ; la vue tourne au clic droit et zoome à la molette ;
  - un rayon en mm, une force, et un mode peindre ou effacer ;
  - les boutons « Tout émettre », « Rien » et « Inverser » ;
  - un affichage bleu là où le support émet, rouge ailleurs.
- Le curseur est une sphère filaire du rayon du pinceau.
- Le masque est stocké **par sommet du proxy soudé** (`proxy.mask`, déjà lu par les sites et la pluie, PLAN §4.2.5).
  - Les coins d'un même point partagent la valeur, donc pas de couture d'UV.
  - L'attribut `dsMask` des sommets de rendu ne sert qu'à l'affichage.
- Touche de pinceau : poids `(1 − (d/r)²)² × force`, distance 3D en repère du support.
- En fin de trait :
  - le solveur live est reconstruit ;
  - le masque rendu dans l'atlas borne la micro-condensation de l'aperçu ;
  - le masque est gardé dans la mémoire du navigateur, par scène et par nombre de sommets. C'est un confort ; en
    navigation privée, le masque reste en mémoire.
- `?mask=y+` (axe `x`, `y` ou `z`, sens `+` ou `-`) donne un masque procédural pour les captures, `?showmask` l'affichage.

### Bake et format

- `WetMapRasterizer.sampleVertexField` rend un champ par sommet dans l'atlas :
  - mêmes texels couverts que la carte d'humidité, par la boucle `forEachUVTexel` maintenant partagée ;
  - même marge recopiée ;
  - interpolation barycentrique.
- `bakeLoop` écrit le bloc `MASK` (R8, dimensions de `WETM`) et `META.maskMean`, la part émettrice pondérée par
  l'aire.
- Masque uniformément plein : pas de bloc, et fichier **identique octet pour octet** à un bake sans masque. Les
  hachages et fichiers de référence existants sont inchangés.
- `docs/FORMAT.md` précise le sens du bloc. La version du format reste 1, puisque le bloc était déjà prévu.

### Lecture

- **Three.js** :
  - `applyWetness` lit le masque (texture R8 filtrée, `maskTextureFromImage`, défaut blanc 1 × 1) et multiplie la
    micro-condensation, comme le demande PLAN §5.3.4 (présence = intensité × masque × repousse) ;
  - `setMask()` change de masque ;
  - `DropSweatPlayer` applique le bloc `MASK` du fichier.
- **Unreal** :
  - la fabrique crée `<asset>_Mask` (G8, `TC_Grayscale`, bilinéaire, sans sRGB, sans mip) dans
    `UDropSweatAsset::MaskTexture`, et retire `MASK` du fichier stocké, comme `WETM` ;
  - `MF_DropSweat_Wetness` échantillonne `DropSweat_MaskMap` (défaut `T_DropSweat_FullMask`, G8 255) à l'UV du support
    et multiplie l'entrée `MicroMask` du nœud Custom, sans changement du HLSL ;
  - le composant écrit le paramètre : texture de l'asset, ou défaut du parent.
- Les gouttes, elles, ne sont pas masquées à la lecture : le masque agit au bake. Une goutte peut couler hors de la
  zone émettrice, ce qui est voulu (sueur du front qui coule sur la joue).

### Tests

- **Web**, 46 tests verts :
  - `mask.test.ts` :
    - champ affine reproduit à 1e-5 dans l'atlas ;
    - marge remplie ;
    - aucun site de sueur hors masque, et 1,7 fois moins de sites avec la moitié du support masquée ;
    - bloc `MASK` aux dimensions de `WETM`, avec les valeurs attendues ;
    - `maskMean` de 0,5 à ±0,05 près ;
    - bake au masque plein identique au bit près ;
  - nouveau fichier de référence `tools/golden/sphere-sweat-mask.dsweat` : bake masqué reproduit octet pour octet.
- **Unreal**, 13 tests verts. `DropSweat.Import.Mask` relit le fichier masqué écrit par TypeScript :
  - bloc décodé, sol sans émission ;
  - texture G8 texel pour texel (ligne 0 = ligne 0) ;
  - `MASK` retiré du fichier stocké ;
  - pas de texture sans bloc.
- **Pinceau** (`pnpm shots:paint`, Playwright sur le Studio réel, sans masque procédural) : « Rien » donne 0 %, un
  trait de souris 2,0 %, le clic droit ne peint pas, le masque est retrouvé après rechargement, et l'effacement
  donne 0,7 %.

### Captures regardées

- **Studio** (`tools/shots/mask41.json`, sorties `tools/shots/out/s41`) :
  - sphère en sueur avec `mask=y+` : gouttes nées sur l'hémisphère haut seulement, rigoles qui descendent ensuite ;
    1 466 instances contre 1 908 sans masque ;
  - vue de diagnostic (micro-condensation en bleu, preset condensation) : la micro-condensation s'arrête à la
    frontière, en live comme depuis le fichier baké ;
  - pluie fine sur le rebord avec `mask=x-` : moins de pluie, donc pierre moins sombre ;
  - trait de pinceau (`41_paint_stroke.png`) : bande bleue sur fond rouge.
- **Unreal** (`build.ps1 -Shots -Scene character -Masked -Micro 0.6`, sorties `tools/shots/out/ue41`) :
  - variante `pnpm character --mask`, où seul le haut du tronc transpire (rampe de 4 cm autour de y = 0,42 m) :
    34 235 pistes, 16,6 Mo ;
  - importée par le commandlet en `DS_CharacterSweatMask` + `DSB_CharacterMask` ;
  - retard au squelette : 0 cm.
  - À 1,3 m, la micro-condensation est trop fine pour l'œil. Elle est isolée par différence d'images (`-Micro 0.6`
    contre `-Micro 0`). Pixels modifiés par bande de 100 px, du haut vers le bas :

    | Variante | Bandes 1 à 8 |
    | --- | --- |
    | masquée | 178, 459, 586, 399, 78, 58, 56, 35 |
    | complète | 158, 312, 518, 439, 305, 315, 319, 417 |

    La micro-condensation reste sur le haut du tronc : l'orientation du masque dans Unreal est juste. Le reste des
    bandes basses vient du bruit de l'anticrénelage temporel (halo autour de la silhouette dans la différence).
- **Non-régression** (captures habituelles du rebord et du personnage contre les copies d'avant) : écart moyen de
  0,08 à 0,39, dans le bruit de l'anticrénelage, comme au jalon 3.8.

### Remarques

- La régénération du contenu affiche parfois `T_DropSweat_Dry … contains no miplevels` : deux avertissements sur un
  des deux lancements consécutifs. Le message vient de `UTexture2D::CreateResource` pendant le remplissage de la
  texture 1 × 1 existante. Ce code n'a pas changé, et la nouvelle texture pleine du masque, remplie de la même façon,
  n'en produit pas. Attendre la compilation (`FTextureCompilingManager::FinishCompilation`) ne le supprime pas ;
  laissé tel quel. L'asset enregistré est correct : matériaux compilés sans erreur, captures identiques.
- Le Studio ne relit pas le masque d'un `.dsweat` existant. Le masque se repeint, ou se garde dans le navigateur.

## 2026-12-09 — Étape 4.2 (support animé pendant le bake)

### Bake

- `packages/bake/src/pose.ts` :
  - `PoseSource` : nom, durée, `sample(t, out)` qui donne les positions déformées des sommets du proxy ;
  - `SkinPose` : skinning linéaire, quatre influences, poids renormalisés. Les matrices d'os sont en repère objet,
    `bindMatrixInverse · monde(os) · inverse(os) · bindMatrix`, la composition de `SkinnedMesh.applyBoneTransform`
    vérifiée dans les sources de three r187. Elles sont échantillonnées sur le clip et interpolées linéairement entre
    échantillons.
- `bakeLoop(px, params, { pose })` applique `sim.setPose(pose(t))` avant chaque pas, avec la pose du tick de début du
  pas (PLAN §4.2 : la marche reste sur la géométrie de repos, seule la gravité est projetée dans le repère déformé).
- **Calage du clip.**
  - Le clip est joué `cycles = max(1, round(T / durée))` fois par période de forçage.
  - Instant du clip : `frac((tick mod P) / P × cycles) × durée`. La pose est donc exactement périodique de période P,
    et la boucle peut converger, même quand la durée du clip ne tombe pas sur un nombre entier de ticks.
  - Si la période n'est pas un multiple du clip, le temps du clip est étiré. L'étirement est dans le rapport de bake
    et le panneau du Studio.
- `META.pose = { clip, duration, cycles }`, écrit seulement avec une pose. Les fichiers sans pose sont inchangés : les
  goldens sont reproduits, et le bake au repos du personnage refait est identique octet pour octet.
- **Limites (v1, conformes au PLAN)** :
  - pas de force d'inertie : l'accélération du support n'entre pas dans la gravité effective ;
  - les arcs volent et atterrissent sur la géométrie de repos (BVH non remis à jour) ; à la lecture, ils suivent
    l'ancre déformée, comme avant.

### Lecture

- `packages/format/src/pose.ts` :
  - `poseClockOf(meta)` ;
  - `clipTimeAt(τ)` : instant du clip à montrer ;
  - `loopTimeFromClip(clip, précédent)` : instant de boucle qui montre l'instant du clip, copie la plus proche du
    précédent, ce qui suppose une image de moins d'une demi-durée de clip.
- `DropSweatPlayer` :
  - `poseClock` ;
  - `clipTime`, pour animer l'hôte depuis les gouttes : `mixer.setTime(player.clipTime)` ;
  - `followClip`, pour que les gouttes suivent l'horloge de l'animation : `player.followClip = () => action.time`.
    Les impacts sont remontés sur l'avance signée.
- **Unreal** :
  - `FDropSweatMeta.PoseClip/PoseDuration/PoseCycles` ; l'asset expose ces champs ;
  - `UDropSweatComponent::bFollowAnimation`, vrai par défaut. Le temps de boucle suit
    `UAnimSingleNodeInstance::GetCurrentTime()` de la cible ; API vérifiée dans `AnimSingleNodeInstance.h` et
    `SkeletalMeshComponent.cpp:4387`. `GetPosition()` est évité, car il avertit en mode Animation Blueprint ;
  - `GetClipTime()` et `SyncToClipTime()` pour un Animation Blueprint ;
  - `ClipTimeAt` et `LoopTimeFromClip`, portages ligne à ligne de `pose.ts`. L'arrondi est `Floor(x + 0,5)`, comme
    `Math.round`.

### Studio : scène `glb` (PLAN §7.1, restée à faire depuis l'étape 1)

- Chargement par glisser-déposer, ou par `?glb=<url>`. Le serveur de développement sert le dépôt sous `/repo/`, par
  un intergiciel Vite limité aux extensions de modèles et d'images. Défaut : le personnage de `pnpm character`.
- Support choisi : le premier maillage skinné, sinon le plus grand.
  - Une échelle de nœud différente de 1 est signalée : le solveur travaille en mètres dans le repère du maillage.
  - Sans UV, un atlas en boîte est généré, en attendant l'étape 4.3.
  - `metersPerUV` est tiré du rapport des aires 3D et UV.
- Le premier clip (ou `?clip=`) est échantillonné à 60 Hz ou plus, puis joué dans le live : `setPose` à chaque tick,
  sur l'horloge calée du bake. Il est aussi transmis au worker de bake.
- Le squelette affiché est réglé au même instant du clip. `?anim=0` ou la case « animation » donnent le support au
  repos, en pose de liaison (`skeleton.pose()`, et non l'instant 0 du clip).
- Gouttes live sur la pose courante (`PosedProxy`) :
  - barycentre des sommets déformés ;
  - normales de sommet recalculées ;
  - direction portée par le repère déformé du triangle ;
  - arcs décalés du déplacement de leur triangle de départ.
- Le pinceau du masque convertit le point visé en point de repos par `face` et `barycoord`. Il peint donc juste sur un
  support posé.
- La gravité du support vient maintenant de la rotation monde de l'hôte, nœuds du glb compris ; elle est identique
  pour les scènes intégrées.

### Tests

- **Web**, 52 tests verts. `pose.test.ts` (5 tests) :
  - `SkinPose` exact (1e-7) en repos, en rotation d'os et à mi-chemin entre échantillons ;
  - **gravité projetée** : un plan vertical tourné de 30° puis de −50° dans son plan fait glisser ses gouttes à
    −θ ± 6° dans le repère de repos (mesuré −33,8° pour 30°), et couché face au ciel il ne fait rien glisser ;
  - calage du clip : périodicité, étirement ;
  - aller-retour de l'horloge, mêmes valeurs que le test C++ ;
  - bake animé : déterministe, `META.pose`, pistes balayées latéralement (étendue en x plus de 1,5 fois celle du bake
    au repos).
- `player.test.ts` : `clipTime` et `followClip`, y compris le retour de boucle et la copie la plus proche en arrière.
- **Unreal**, 14 tests verts : `DropSweat.Pose.Clock` (lecture de `META.pose`, absent, durée nulle, mêmes valeurs que
  TS, aller-retour).

### Mesure sur le personnage

`pnpm character --anim` : boucle approchée de 60 s, 30 020 pistes, 23,9 Mo, clip `sway` joué 30 fois.

| Bake | Durée |
| --- | --- |
| animé | 95,0 s |
| au repos, refait | 92,1 s |

La pose coûte 3 % de temps de bake. Les deux dépassent l'objectif de 60 s du §11, qui vise une boucle de 20 s et non
huit périodes de 60 s ; c'est déjà le cas au jalon 3.6.

**Écart à la gravité** (`--align`) : angle entre la direction des gouttes qui glissent sur le haut du corps et la
gravité projetée sur la surface, tous les 0,1 s de la boucle.

| Fichier, lecture | Écart moyen | Au-delà de 20° | Poitrine penchée de plus de 20° |
| --- | --- | --- | --- |
| au repos, joué au repos (plancher : sinuosité des gouttes) | 12,6° | 22,7 % | 12,6° |
| au repos, joué en balancement | 16,9° | 35,0 % | 17,9° |
| animé, joué en balancement | 14,2° | 28,0 % | 14,3° |

- Le bake animé ramène l'écart dû à la pose de +5,3° à +1,7° au-dessus du plancher.
- Le reste vient sans doute de l'inertie de la vitesse (`velTau`) pendant que la pose tourne, et des clés à 30 Hz.

### Captures regardées

- **Studio** (`tools/shots/pose42.json`, `tools/shots/out/s42`) :
  - personnage live au repos : rigoles le long de l'axe du corps ;
  - animé, au même instant : le haut du tronc est penché et les rigoles y descendent vers le bas du monde ;
  - fichier rejoué sur le `SkinnedMesh` : gouttes sur la surface affichée, au même instant que le live.
  - Le bake de la scène dans le Studio (preset `sweat` tel quel, environ 8 000 gouttes) dure environ 220 s.
- **Unreal** (`build.ps1 -Shots -Scene character -Posed -AnimSeconds 8`, sorties dans `tools/shots/out/ue42`) :
  - captures fixes prises à l'instant du clip de τ ;
  - en lecture, 2 890 images, le composant suivant l'animation :

    | Mesure | Valeur |
    | --- | --- |
    | écart max entre l'instant du clip des gouttes et la pose | 9,5e-7 s |
    | retard au squelette | 0 cm |
    | écart moyen à la gravité, bake animé | **14,1°**, 27,8 % au-delà de 20° (TS : 14,2°) |
    | écart moyen à la gravité, bake au repos | **16,8°**, 34,7 % (TS : 16,9°) |

  - Même mesure dans les deux moteurs, au dixième de degré : le calage clip / boucle et la lecture sont les mêmes.
- **Non-régression** :
  - captures du masque (`mask41.json`) : instances identiques à l'étape 4.1 (1 466, 1 908, 172) ;
  - `pnpm shots:paint` vert ;
  - captures fixes du personnage au repos inchangées : un asset sans `pose` ne suit pas l'animation.

### Corrections du mode capture Unreal

- Le délai d'écriture d'une capture en lecture est maintenant compté depuis la demande. Avant, une lecture longue
  (`-AnimSeconds 8`) déclenchait un faux « délai dépassé ».
- Les deux premières images après la pose de départ imposée sont exclues du déplacement de la tête : le saut de
  `SetPosition` comptait pour 17 cm.

### Remarques

- Une erreur 404 apparaît au premier chargement d'une série de captures. Elle ne se reproduit pas sur une page
  chargée seule, n'a pas d'effet sur les images, et la ressource n'est pas identifiée (probablement l'icône).
- L'avertissement `T_DropSweat_Dry … contains no miplevels` réapparaît à la régénération du contenu, comme à l'étape
  4.1.

## 2026-12-09 — Étape 4.3 (supports sans UV propres)

### Contrôle des UV

- `packages/bake/src/uvAudit.ts`, `auditUVs(px)`. La carte des traînées demande un atlas où chaque texel ne désigne
  qu'un point de la surface. Mesures :
  - chevauchement : part des texels couverts revendiqués par plus d'un triangle (rastérisation 512², même parcours que
    `forEachUVTexel`) ;
  - part des triangles dont un coin sort de [0, 1] ;
  - part de l'aire 3D sans aire UV ;
  - couverture, dispersion de densité (centiles 95/5 de √(aire UV / aire 3D), pondérés par l'aire), coutures (part
    des arêtes intérieures dont les deux côtés n'ont pas les mêmes UV).
- Verdict : refus au-delà de 1 % de texels superposés, 0,1 % de triangles hors de [0, 1] ou 1 % d'aire sans UV, avec
  les raisons en clair. Les UV propres donnent 0,03 à 0,3 % de chevauchement apparent : texels posés exactement sur
  une arête partagée, comptés deux fois.

### Évaluation de `unwrapUVs` (three r187, `examples/jsm/utils/unwrapUVs.js`)

`pnpm uv:eval` (`tools/uv/eval.ts`, lecteur GLB minimal `tools/uv/glb.ts`). Le plus grand maillage de chaque fichier,
atlas 1024, marge 4 texels. Têtes de `kerguehennec_library/carra_bust/assets` copiées dans `test-meshes/` (ignoré par
git).

| Modèle, méthode | Chevauchement | Couverture | Densité p95/p5 | Coutures | Temps |
| --- | --- | --- | --- | --- | --- |
| personnage (5 088 tris), UV0 | 0,11 % | 76,5 % | 1,42 | 1,9 % | — |
| personnage, `boxAtlas` | 0,03 % | 67,5 % | 1,16 | 3,6 % | 16 ms |
| personnage, `unwrapUVs` lightmap | 0,05 % | 35,3 % | 1,09 | 9,4 % | 70 ms |
| personnage, `unwrapUVs` normal (LSCM) | 0,07 % | 56,9 % | 1,13 | 5,5 % | 173 ms |
| LeePerrySmith (17 684 tris), UV0 | 0,08 % | 91,6 % | 7,60 | 1,4 % | — |
| LeePerrySmith, `boxAtlas` | 0,31 % | 38,0 % | 1,20 | 13,0 % | 48 ms |
| LeePerrySmith, `unwrapUVs` lightmap | 0,05 % | 32,2 % | 1,08 | 23,2 % | 168 ms |
| LeePerrySmith, `unwrapUVs` normal | 0,05 % | 38,1 % | 1,24 | 14,6 % | 803 ms |
| vitruvian_head (17 548 tris), UV0 | — | 0 % (100 % hors de [0, 1]) | 1,81 | 5,6 % | — |
| vitruvian_head, UV1 d'origine | 0,06 % | 66,8 % | 1,81 | 5,6 % | — |
| vitruvian_head, `boxAtlas` | 0,06 % | 34,6 % | 1,19 | 16,2 % | 51 ms |
| vitruvian_head, `unwrapUVs` normal | 0,04 % | 32,5 % | 1,09 | 15,9 % | 540 ms |

- Variantes dégradées des UV0 : repliées par symétrie, chevauchement de 62 à 100 % ; répétées ×3, 86 à 95 % hors de
  [0, 1]. Les deux sont refusées. Le vitruvian, dont les UV0 sortent toutes de [0, 1] (UDIM), est un cas réel : son
  UV1 est retenu.
- `houdon_washington.glb` est compressé en Draco : non lu, message explicite. Le Studio n'a pas de `DRACOLoader`
  non plus.
- **Décision : `boxAtlas` (core) reste le dépliage automatique.** `unwrapUVs` en mode normal ne fait pas mieux sur
  ces modèles : couverture égale ou moindre, autant de coutures, 3 à 15 fois plus lent. Il dépend de three, alors que
  le bake en ligne de commande (étape 4.4) et un portage Rust (4.6) n'en veulent pas. Le mode lightmap coupe deux fois
  plus de coutures.
- Ni l'un ni l'autre n'évite de toucher au maillage : un atlas propre a des coutures, donc des sommets dédoublés.

### Atlas dans un second canal

- `atlasChannel(positions, indices)` (core) : l'atlas `boxAtlas` du maillage, ramené à des UV par sommet. Un sommet
  source qui reçoit des UV différentes selon ses triangles est dédoublé ; `remap` donne le sommet source de chaque
  sommet de sortie, et les autres attributs se recopient par cette table. Ordre des triangles et des coins conservé,
  résultat déterministe.
- Le proxy soude par position : le dédoublement ne change ni la géométrie soudée ni la simulation. Sur le personnage,
  pistes, clés et arcs du bake sur le maillage dédoublé sont **identiques octet pour octet** au bake au repos. Seuls
  la numérotation des sommets soudés, `PXUV` et la carte diffèrent ; l'empreinte de `META.mesh` est la même.
- `META.uvChannel` (0 ou 1), écrit seulement s'il vaut 1 : les fichiers existants sont inchangés. `bakeLoop` le prend
  dans ses options. Le canal porte `PXUV`, `WETM` et `MASK`.

### Studio

- `chooseUVChannel` (scène `glb`) :
  - UV0 si elles sont propres ;
  - sinon UV1, s'il existe et convient ;
  - sinon atlas généré dans UV1, ou dans UV0 s'il n'y a pas d'UV : glTF numérote `TEXCOORD_n` sans trou. Tous les
    attributs suivent le dédoublement, cibles de morphing et attributs entrelacés compris.
  - La raison est affichée dans le panneau **Scène**.
  - `?uv=0|1` impose un canal sans contrôle.
- Le proxy du live et du masque, la carte live, le bake (`uvChannel` transmis au worker) et le matériau suivent le
  canal choisi.
- **Exporter le glb (atlas de traînées)** : `GLTFExporter` (r187 : `uv1` → `TEXCOORD_1`, peau, clips, vérifiés dans
  les sources). Le squelette est exporté en pose de liaison, avec le matériau d'origine, sans le champ de gouttes ni
  l'attribut d'affichage du masque.
- Lecteur : `uvChannel` vaut par défaut `META.uvChannel` ; l'hôte qui n'a pas ce canal est signalé.

### Unreal

- `FDropSweatMeta.UVChannel` (refus hors de 0 et 1) et `UDropSweatAsset::UVChannel`.
- Liaison :
  - les UV du canal du bake départagent les symétries ;
  - un maillage sans ce canal est refusé : « la carte d'humidité est bakée dans le canal d'UV 1, absent du maillage
    (1 canal(aux)) : importer le glb exporté avec l'atlas du bake ».
- `MF_DropSweat_Wetness` : l'entrée `UV` laissée vide vaut `lerp(TexCoord0, TexCoord1, DropSweat_UVChannel)`. Le
  composant règle le paramètre depuis l'asset. Sur un maillage à un seul canal, alpha nul : UV0.
- Commandlet : `character-uv.glb` est importé en `SK_CharacterUV` ; Interchange garde les deux canaux
  (`FSkeletalMeshLODModel::NumTexCoords` = 2). `DS_CharacterSweatUV` est lié en `DSB_CharacterUV`.
- `build.ps1 -Shots -Scene character -UV` (`-DropSweatUV`) ; sorties dans `tools/shots/out/ue43`.

### Personnage de démonstration

`pnpm character --uv` :
- `character-uv.glb` : UV0 repliées (la moitié x < 0 reprend en miroir les UV de la moitié x > 0), refusées avec
  100 % de texels superposés ;
- atlas de 6 cartes dans `TEXCOORD_1` : 2 693 → 2 971 sommets, chevauchement 0,03 %, couverture 67,5 % ;
- `character-sweat-uv.dsweat` : 80,8 s de bake, mêmes pistes que le bake au repos.

### Tests

- **Web**, 56 tests verts. `uvAudit.test.ts` :
  - UV propres acceptées, UV repliées, répétées et absentes refusées ;
  - coutures d'une sphère UV ;
  - `atlasChannel` : UV par sommet égales à celles de `boxAtlas` par coin, dédoublement borné, proxy de même
    empreinte, déterminisme.
- `player.test.ts` : canal par défaut du fichier, avertissement si l'hôte n'a pas `uv1`, option explicite prioritaire.
- `tools/shots/uv-check.mjs` (Studio, Playwright), vert :
  - glb aux seules UV0 repliées → canal 1 généré ;
  - export → `TEXCOORD_0`, `TEXCOORD_1`, `JOINTS_0`, `WEIGHTS_0`, une peau, un clip, aucun attribut propre au
    Studio ;
  - export relu → canal 1 pris tel quel, rien de régénéré ;
  - `character.glb` → canal 0.
- **Unreal**, 15 tests verts. `DropSweat.UV.Channel` :
  - canal de l'asset ;
  - deux canaux importés ;
  - liaison au canal 1 avec un écart d'UV de 0 au bake ; le canal 0 replié en aurait 0,277 ;
  - refus sur `SK_Character` ;
  - paramètre du matériau.

### Captures regardées

- **Studio** (`tools/shots/uv43.json`, `tools/shots/out/s43`), vue de face du tronc, à 25,5 s :
  - **UV0 imposé** (`?uv=0`, vue de débogage de la carte) : les traînées sont recopiées en miroir de part et d'autre
    de x = 0, en motif de Rorschach, et ne passent plus sous les gouttes ;
  - **atlas automatique** : traînées naturelles sous les gouttes, sans couture visible aux bords de cartes ;
  - fichier baké dans le Studio et rejoué : traînées lues dans UV1, aspect des captures fichier de l'étape 4.2.
- **Unreal** : `ue-char-uv-a`/`-b` contre `ue36/ue-char-a`/`-b`, même simulation lue dans des canaux différents.
  - Les traînées sont aux mêmes endroits.
  - Écart moyen 0,69/255 et 0,67/255 sur le support, 99ᵉ centile 5/255. Il vient de la densité de texels, qui
    diffère d'un atlas à l'autre.
- Non-régression : `pnpm shots:paint` vert.

### Écarts au PLAN

- **Repli sur une humidité par sommet : non fait.** L'atlas par boîte ne peut pas échouer : il donne toujours un atlas
  sans chevauchement. Le repli n'aurait servi qu'à un maillage qu'on ne peut pas réexporter, mais des couleurs de
  sommet modifient aussi le maillage. La qualité, de plus, serait bornée par l'espacement des sommets, du centimètre
  contre des traînées millimétriques.
- Le prix à payer est donc de réexporter le maillage avec l'atlas, dont le Studio se charge. La documentation du
  plugin le dit, et la liaison refuse un maillage sans le canal.

## 2026-12-09 — Étape 4.4 (bake en ligne de commande)

### Outil

- `tools/bake-cli` (paquet de l'espace de travail, `pnpm bake-cli <fichier.glb|.gltf> [options]`) : lecture par
  `@gltf-transform/core` 4.5.1, extensions officielles et décodeur Draco (`draco3dgltf`), sans three ni navigateur.
  `houdon_washington.glb`, illisible en 4.3 (Draco), passe.
- Mêmes règles que la scène `glb` du Studio, et pour qu'elles le restent, le code de décision est commun
  (`@drop-sweat/bake`) :
  - `chooseUVChannel` (`uvChoice.ts`) : canal 0, sinon 1, sinon atlas ; le Studio n'y ajoute que le dédoublement de
    sa `BufferGeometry`. `metersPerUVOf` reprend l'ordre d'opérations de l'ancien calcul du Studio (`Vector3`).
  - `sampleClipPose` (`clip.ts`) : matrices d'os `monde(os) · inverse de liaison(os)` à partir des TRS de repos des
    nœuds et des pistes du clip (STEP, LINEAR avec slerp, CUBICSPLINE). Le Studio lui passe les pistes lues par
    three, le CLI celles lues par gltf-transform. L'`AnimationMixer` de three n'intervient plus dans le bake.
  - `supportScore` : choix du support (voir plus bas).
- Options : preset, graine, `--params`/`--set` (validés contre `DEFAULT_PARAMS`), `--gravity`, `--res`, `--mesh`,
  `--clip`, `--static`, `--uv`, `--mask ATTR[.c]` (masque d'émission par attribut de sommet, peint dans le logiciel 3D),
  `--glb-out`, `--report` (rapport JSON : choix faits, durées par phase, rapport de bake), `--info`.
- Atlas généré : la primitive est dédoublée (attributs, cibles de morphose, indices) et le glb réécrit, attributs
  séparés, sans Draco (`<nom>-uv.glb`).
- `pnpm bake-cli:rescale <entrée> <k> <sortie>` : positions, translations des nœuds et des clips, matrices de liaison
  × k. Le solveur travaille en mètres dans le repère du maillage ; une boîte de plus de 5 m ou de moins de 2 cm est
  signalée.
- Studio : `?p={…}` (paramètres imposés par-dessus le preset), `?dsweat=<url>` (fichier baké ailleurs, joué avec
  `src=file`, τ = temps simulé), `__bakeDigest()` et `__poseMatrices()` pour les contrôles.

### Parité avec le Studio

`tools/bake-cli/parity.mjs` : même glb, preset sweat, graine 1, `{siteDensity 4000, maxDrops 3000, loopDuration 20}`,
carte 1024² ; SHA-256 du fichier du CLI contre celui du Studio.

| Cas | Pistes | Fichier | CLI | Studio |
| --- | --- | --- | --- | --- |
| personnage au repos | 10 867 | identique (11,96 Mo) | 36,2 s | 40,2 s |
| personnage animé (balancement) | 10 229 | identique (12,18 Mo) | 43,4 s | 43,4 s |
| UV de texture repliées, atlas généré dans UV1 | 10 867 | identique | 37,2 s | 28,1 s |

- Premier passage : le cas animé différait. Les matrices d'os du CLI (échantillonnage maison) et de l'`AnimationMixer`
  s'écartaient de 1,6·10⁻⁶ au plus, et le solveur, chaotique, amplifie ces écarts (10 112 pistes contre 10 229 ou
  presque). D'où `sampleClipPose` commun : écart 0, fichier identique. Conséquence : un bake animé du Studio n'est
  plus identique au bit près à celui de l'étape 4.2 (mêmes gouttes à l'œil ; les fichiers de `pnpm character`, qui
  échantillonne son clip lui-même, et les tests UE ne changent pas).
- Premier passage toujours : le glb réécrit par le CLI, relu par le Studio, donnait des UV « hors de [0, 1] à 54 % ».
  **Défaut du Studio** : il lisait `attribute.array`, qui pour un attribut entrelacé (écriture par défaut de
  gltf-transform) est le tampon entier. Le Studio désentrelace désormais tout glb chargé et convertit positions et UV
  quantifiées en flottants ; le CLI écrit de plus des attributs séparés. Relu : canal 1 pris tel quel.
- Rejoué après les dernières modifications du Studio (choix du support, désentrelacement) : tout vert ; `uv-check` et
  `shots:paint` verts.

### Choix du support : l'aire, pas le nombre de sommets

- La règle du Studio (« le plus de sommets ») prenait, sur `vitruvian_head.glb`, l'**intérieur de la bouche**
  (`VitMouth`, 10 313 sommets, 198 cm²) au lieu de la **peau** (`VitSkin`, 6 848 sommets, 1 558 cm²). Règle commune
  désormais : skinné d'abord, puis la plus grande aire (Studio, CLI, `uv:eval`).
- **Correction de l'entrée 4.3** : les mesures « vitruvian_head » du tableau d'évaluation de `unwrapUVs` portaient sur
  la bouche (17 548 triangles), et c'est elle dont les UV0 sortaient toutes de [0, 1]. Sur la peau (12 952 triangles) :

| Méthode | Chevauchement | Couverture | Densité p95/p5 | Coutures | Temps |
| --- | --- | --- | --- | --- | --- |
| UV0 d'origine | 0,05 % | 81,1 % | 1,76 | 1,6 % | — (acceptées) |
| UV1 d'origine | 0,07 % | 20,6 % | 1,76 | 1,6 % | — |
| `boxAtlas` | 0,45 % | 43,7 % | 1,20 | 12,0 % | 34 ms |
| `unwrapUVs` lightmap | 0,05 % | 32,0 % | 1,10 | 23,7 % | 158 ms |
| `unwrapUVs` normal | 0,05 % | 39,1 % | 1,56 | 12,7 % | 577 ms |

  La décision de 4.3 (`boxAtlas`) tient. En revanche, les trois têtes de test ont des UV0 propres : le cas « UV de
  texture inutilisables » n'est couvert que par les variantes dégradées (repliées, répétées) et par la bouche.

### Durées sur de vrais maillages (critère de l'étape 4.6)

`sh tools/bake-cli/bench.sh`, preset sweat complet (15 000 sites/m², 8 192 gouttes), graine 1, gravité −Y du fichier,
un fil, poste de mesure habituel. LeePerrySmith × 0,03 et houdon × 0,001 (`bake-cli:rescale`) pour des têtes de
24 et 50 cm ; vitruvian est déjà en mètres (28 cm). Le scan houdon est couché de biais dans son fichier : la gravité
le traverse en oblique (sans effet sur la mesure de durée).

| Modèle | Triangles | Boucle, carte | Bake | Pistes | Clés | Simultanées max | Fichier |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LeePerrySmith | 17 684 | 20 s, 2048² | 45,7 s | 11 985 | 103 778 | 3 193 | 19,5 Mo |
| LeePerrySmith | 17 684 | 60 s, 1024² | 166,7 s | 37 818 | 338 647 | 3 694 | 11,3 Mo |
| vitruvian (peau) | 12 952 | 20 s, 2048² | 42,9 s | 19 919 | 160 198 | 4 071 | 20,4 Mo |
| vitruvian (peau) | 12 952 | 60 s, 1024² | 123,7 s | 59 906 | 488 020 | 5 110 | 14,1 Mo |
| houdon | 150 000 | 20 s, 2048² | 88,0 s | 26 401 | 442 361 | 7 164 | 30,9 Mo |
| houdon | 150 000 | 60 s, 1024² | 275,5 s | 79 538 | 1 444 585 | 8 124 | 35,8 Mo |

- **Budget §11 (boucle de 20 s, carte 2048², ≤ 60 s)** : tenu sur LeePerrySmith et vitruvian, **dépassé de 47 % sur
  houdon** (150 000 triangles, gouttes simultanées près du plafond de 8 192).
- **Critère de l'étape 4.6 (« un bake de plus de 30 s sur un maillage réel ») : atteint** sur les trois têtes. Lecture,
  choix des UV, proxy et écriture comptent pour moins de 2 s ; tout le reste est le bake.
- Profil (`node --cpu-prof`, LeePerrySmith 20 s, 42,7 s) : `merge` 53 % et `tryMerge` 10 % (recherche des paires à
  fusionner), `step` de l'enregistrement 8 %, `move` 7 %, `encodeWetMap` 4 %, grille d'humidité 5 %, carte 3 %. Soit
  19 200 ticks (8 périodes) à 2,2 ms en moyenne, au-dessus des 1,5 ms du §11 pour 4 000 gouttes.
- Conséquence pour 4.6 : le portage Rust est déclenché par le critère du PLAN, mais le profil montre qu'une seule
  fonction fait les deux tiers du temps. Une optimisation de `merge` en TypeScript, à résultat identique au bit près
  (hachages de référence), serait à essayer d'abord : elle profite aussi au live et au Studio, qu'un portage Rust ne
  toucherait pas.

### Captures regardées

`tools/shots/cli44.json` (`tools/shots/out/s44`) : fichiers du CLI joués dans le Studio (`?dsweat=…&src=file`, τ = 14 s).
- LeePerrySmith : gouttes posées sur tout le visage et le buste, traînées sous les yeux, sur la joue et le cou, une
  goutte pendue au lobe de l'oreille ; même aspect que le live au même instant (`44_lee_live`), gouttes différentes
  (le live n'a que 14 s de simulation, le fichier est la boucle établie).
- vitruvian : gouttes sur la peau seule (les yeux et la bouche ne sont pas le support), traînées verticales sur le
  front et la joue, gouttes qui tombent sous le menton.
- houdon : traînées dans le sens de −Y du fichier, en travers du scan couché ; gouttes détachées sous le socle.
- Captures d'orientation avant les mesures (`out/s44/look`).

### Tests

- Web, 61 tests verts, dont `tools/bake-cli/test/gltf.test.ts` (5) :
  - support skinné choisi, poids normalisés, masque `COLOR_0.r`, gravité ;
  - clip LINEAR (slerp), STEP, CUBICSPLINE : sommet porté par l'os tourné de 45° à mi-clip (0° en STEP) ;
  - atlas généré : glb réécrit, relu, attributs dédoublés selon `remap`, atlas pris tel quel à la relecture ;
  - support par l'aire et non par le nombre de sommets ;
  - `metersPerUVOf`.
- Studio : `uv-check` et `shots:paint` verts après le passage au choix par l'aire et au désentrelacement.
- Pas de changement côté Unreal (format inchangé) : pas de recompilation.

### Écarts et limites

- Une seule primitive sert de support, comme dans le Studio : un personnage découpé en plusieurs primitives (corps,
  tête) n'est pas fusionné. `--mesh` choisit la primitive.
- Le masque peint dans le Studio n'est pas exporté ; le CLI lit un masque d'attribut de sommet.
- Nœuds décrits par une `matrix` : three et gltf-transform la décomposent chacun en TRS ; pour un tel nœud non animé
  dans la chaîne d'un os, l'identité au bit près des bakes animés n'est pas garantie (aucun des fichiers testés n'en a).
- Les captures du Studio passent les paramètres d'URL par un fichier JSON : sous Git Bash, un argument `…=/repo/…`
  est converti en chemin Windows (`MSYS_NO_PATHCONV=1`).

## 2026-12-09 — Étape 4.5 (mode live en jeu web)

### API

- `DropSweatLive` (`packages/three/src/DropSweatLive.ts`, exporté par `@drop-sweat/three`) : le solveur `DropSim`
  tourne dans le jeu et remplit un `DropField` enfant de l'hôte. Construit depuis le `Mesh` / `SkinnedMesh` lui-même :
  positions, index et canal d'UV lus par `getComponent` (attributs entrelacés ou quantifiés compris), masque
  d'émission par sommet en option.
- Ordre d'une image (`update(dt, camera)`) :
  1. niveau de détail ;
  2. gravité ;
  3. pose ;
  4. pluie ;
  5. ticks fixes ;
  6. remplissage du champ ;
  7. envoi de la carte d'humidité.

  Le niveau de détail reprend les règles du lecteur, factorisées dans `hostPxPerMm`, `nextLod` et `lodDefaults` de
  `DropSweatPlayer.ts`. Au niveau 2 (et en pause), le solveur est gelé et le temps en retard n'est pas rattrapé.
- Gravité : `(worldGravity − inertia · a) · q⁻¹`, où `q` est la rotation monde de l'hôte (`getWorldQuaternion`) et
  `a` son accélération monde. `a` est dérivée deux fois de la position, lissée sur 80 ms et bornée à 3 g ; un saut de
  plus d'un mètre la remet à zéro. Elle est passée par `setGravity` avant `setPose`, qui y lit la gravité.
- Support skinné : les sommets du proxy sont posés par les matrices d'os de l'image. Celles-ci sont composées une
  fois par os (`bindMatrixInverse · os.matrixWorld · boneInverse · bindMatrix`) au lieu d'une fois par sommet et par
  influence dans `applyBoneTransform`. Les os et l'inverse de liaison en mode attaché sont mis à jour sur place :
  l'`AnimationMixer` doit avoir tourné avant `update`. Le solveur reçoit la pose (`setPose`) ; les gouttes sont
  dessinées sur la surface déformée.
- Ticks : 1/120 s, au plus `maxTicksPerFrame` (4) et `maxStepMs` (4 ms, la limite que le PLAN §7 fixe au live du Studio sur le fil principal, reprise pour le jeu) par
  image. Le temps en retard au-delà est abandonné (`stats.dropped`) : la simulation ralentit au lieu de faire chuter
  la cadence.
- Humidité : `WetMapRasterizer` alimenté par `onDeposit`, dilaté et envoyé au GPU au plus toutes les 50 ms. Le
  temps du matériau est le temps simulé ; la micro-condensation est réglée par preset comme dans le Studio
  (sueur 0,12, condensation 0,6).
- `PosedProxy` et `fillFromSim` passent du Studio (`simBridge.ts`) au paquet ; le Studio les réimporte. Un
  changement en passant : une goutte immobile pointe vers la gravité projetée sur la surface, et non plus vers −Y de
  l'objet (faux dès que l'hôte est tourné). La forme des gouttes posées change à peine (pas de capture à refaire).
- Paquet : `@drop-sweat/core` et `@drop-sweat/bake` rejoignent `format` parmi les dépendances incluses. Le
  `tsconfig.build.json` et `scripts/dts.mjs` réécrivent les trois chemins privés. Le module fait 159 Ko non minifié
  (50 Ko gzip ; 49,8 Ko non minifié au jalon 2.6). Une application qui n'importe que `DropSweatPlayer` reste à 44 Ko après élagage (vérifié
  par un build Vite, ni `DropSim` ni `WetMapRasterizer` dedans).

### Pluie : direction relative

`rainDir` est lu dans le repère de l'objet, et seulement par `buildRain`, qui garde l'exposition en cache. En live,
un hôte qui tourne sous la pluie la recevrait donc de travers. `worldRainDirection` (défaut : `rainDir` des
paramètres, lu comme direction monde) est ramenée dans le repère de l'hôte à la création. Ensuite, quand l'écart
dépasse `rainUpdateAngle` (8°), l'exposition est recalculée.

Un recalcul d'un bloc coûte 99 ms sur LeePerrySmith (4 rayons × 17 684 triangles) : c'est un à-coup inacceptable en
jeu. Il est donc découpé :
- `computeExposureRange` dans le cœur, et `computeExposure` l'appelle sur tout l'intervalle : même ordre
  d'opérations, hachages de référence inchangés ;
- tranches de 256 triangles, au moins une par image, jusqu'à `rainBudgetMs` (2 ms) ;
- bascule d'un coup à la fin.

Un calcul en cours n'est pas relancé par une nouvelle rotation, sinon un hôte qui tourne sans cesse ne verrait jamais
la nouvelle direction. Le test vérifie que l'exposition découpée est égale à celle d'un bloc.

### Tests (`packages/three/test/live.test.ts`, 8)

- Hôte tourné (Euler 0,7 ; 0,2 ; −0,4), 240 ticks : gravité égale au bit près à `(0, −9,81, 0) · q⁻¹`, état des
  gouttes égal au bit près (FNV sur tri, u, v, vol, vel) à un `DropSim` direct avec cette gravité. Les gouttes qui
  coulent descendent dans le monde (cos > 0,8).
- Rotation continue sur 360 images à 60 images/s : gravité exacte à chaque image, 720 ticks, 2 par image.
- `SkinnedMesh` d'un os retourné de 180° et décalé : proxy posé égal à la transformation de l'os (< 1e-6). Dans le
  repère de repos, les gouttes coulent vers +Y (cos > 0,8). Chaque instance est l'image par l'os de la position du
  solveur.
- Deux os, poids mélangés, hôte déplacé et tourné : pose égale à `SkinnedMesh.applyBoneTransform` (< 1e-7, positions
  en Float32).
- Plafond de 4 ticks (1 s demandée : 4 faits, 116 abandonnés), demi-tick gardé en réserve, pause et niveau 2 gelés.
- Inertie : hôte accéléré à 5 m/s² → gravité objet (−5,0 ; −9,81 ; 0) ; téléportation de 10 m → accélération nulle.
- Pluie : direction à la création sur un hôte déjà tourné, pas de recalcul sous 8°, recalcul après 90° en
  ⌈3 008/256⌉ = 12 images (budget nul), exposition égale au calcul d'un bloc, seuls les triangles face à la pluie
  tirés.
- Humidité : texels mouillés après 2 s, temps du matériau = temps simulé, `reset` (tick 0, carte sèche).

Les tests qui comptent les ticks fixent `maxStepMs` très haut : avec le budget par défaut, une machine chargée
abandonnait un tick (719 au lieu de 720).

Suite complète : 69 tests verts, hachages de référence inchangés. `shots:paint` vert (Studio sur le code déplacé).

### Coût CPU

`pnpm bench:live` (Node, un fil, 60 images/s soit 2 ticks par image, 20 s de chauffe puis 1 200 images, budget levé
pour mesurer le coût réel) :

| Cas | Triangles | Gouttes (coulent) | Image | p99 | Pose | Ticks (par tick) | Remplissage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| canette, condensation, balancement | 1 024 | 1 133 (241) | 1,91 ms | 2,66 | 0,004 | 1,69 (0,85) | 0,22 |
| Lee, sueur, tête qui tourne | 17 684 | 3 588 (241) | 4,44 ms | 5,69 | 0,001 | 3,86 (1,93) | 0,58 |
| Lee, pluie légère, tête qui tourne | 17 684 | 1 381 (14) | 2,55 ms | 4,95 | 0,001 | 0,52 (0,26) | 0,25 |
| Lee skinné (2 os), sueur, se penche | 17 684 | 3 471 (234) | 5,33 ms | 6,69 | 0,78 | 3,64 (1,82) | 0,90 |

- Pluie sur la tête qui tourne : 21 recalculs d'exposition en 1 200 images (un toutes les 57), 1,79 ms par image en
  moyenne, pic d'image 4,9 ms au lieu de 100 ms.
- Pose skinnée : 1,37 ms avec `applyBoneTransform` par sommet, 0,78 ms avec les matrices composées une fois par os.
  Le reste est `setPose` et les normales de la pose (17 684 triangles chacun).
- Navigateur (`node tools/shots/live-perf.mjs`, Chrome sans interface, build de production, canette, 600 images
  après 10 s) :
  - WebGPU : 1,54 ms par image (max 3,1) à 127 images/s, soit 0,94 tick par image ;
  - WebGL 2 : 1,73 ms (max 3,5) ;
  - aucun tick abandonné.

  Le tick y coûte environ 1,4 ms contre 0,85 sous Node, sur le même fil que le rendu.
- **Budget de 4 ms par image (limite du live du Studio au PLAN §7, reprise pour le jeu ; pas de ligne au §11) : tenu sur la canette, dépassé sur une
  tête de 17 700 triangles** : 4,4 ms en rigide (+11 %), 5,3 ms en skinné (+33 %). La cause est la même qu'au
  bake : 1,9 ms par tick pour 3 600 gouttes, au-dessus des 1,5 ms du §11, dont `merge` fait plus de la moitié.
  Avec le budget par défaut, les deux ticks passent quand même : le second démarre avant 4 ms. Une image coûte donc
  environ 4,5 ms et la simulation reste en temps réel. L'optimisation de `merge` (étape 4.6) profite directement au
  live.

### Exemple et captures

- `examples/minimal/live.html` (`src/live.ts`) : canette froide (profil de révolution de 66 × 122 mm, métal rouge),
  preset condensation à croissance accélérée (`growthRate` 2,5e-9, sites en 3 s). Commandes :
  - balancement scripté ;
  - inclinaison au curseur ou Maj + glisser ;
  - inertie 0,6 ;
  - « secouer » (ressort amorti de 2,5 Hz) ;
  - reset.

  `?shot=1&t=…` simule t secondes à 60 images/s avec un budget levé, pour un même nombre de ticks sur toute machine.
  Vite construit deux pages (`rolldownOptions.input`).
- `tools/shots/shots.mjs` : champ `page` d'une capture. `tools/shots/live45.json` (`out/s45`), en développement et en
  build de production, avec les mêmes nombres :
  - à 6 s : 919 gouttes et 66 arcs, en WebGPU comme en WebGL 2 ;
  - à 20 s : 1 126 gouttes et 25 arcs, identiques entre les deux moteurs ;
  - `live-tilt` (14 s, debout) : traînées verticales.

  Ce que montrent les images : gouttes et traînées sombres en biais, dans le sens de la pente du moment. Les gouttes
  s'accumulent sous l'épaulement supérieur et sur le bord du couvercle, et des gouttes détachées tombent sous la
  canette.
- Exemple du lecteur (`example26.json`) inchangé sur le build à deux pages. Studio : `45_studio_glb_anim_live` et
  `45_studio_plane_sweat` rendus comme avant.

### Écarts et limites

- La pluie suit la rotation de l'hôte, pas celle des os : sur un `SkinnedMesh`, l'exposition est calculée sur la
  géométrie de repos.
- Les gouttes détachées (arcs) ignorent le reste de la scène : elles traversent le sol de l'exemple.
- Le mode live n'est pas déterministe d'une machine à l'autre dès que le budget abandonne des ticks, ou que les pas
  d'image diffèrent. Il l'est à pas d'image égaux et budget levé : c'est ce qu'utilisent les captures.
- Pas de mode live côté Unreal : l'étape porte sur le jeu web. Un portage du solveur en C++ ou en Rust (étape 4.6)
  en serait la condition.

## 2026-12-09 — Étape 4.6, premier volet : fusion optimisée en TypeScript

Décision (utilisateur) : optimiser `merge` en TypeScript avant tout portage Rust, à résultat identique au bit près.
Le critère du PLAN pour le portage (un bake de plus de 30 s sur un maillage réel) reste à réévaluer après coup.

### Ce qui change dans `merge` (`packages/core/src/sim/sim.ts`)

L'ordre des opérations est le contrat : propriétaires par indice croissant, cellules voisines dans l'ordre (dx, dy, dz),
partenaires par indice croissant dans une cellule. Une fusion dépend de cet ordre (moyenne des vitesses, chaînes de
fusions) et une paire mère–perle se défait quand elle est visitée sans contact. La taille des cellules et l'ensemble
des paires visitées ne peuvent donc pas changer. Ce qui a changé, sans effet sur le résultat :

- grilles rangées par tri par comptage dans des tableaux contigus (indices croissants par alvéole, clés et positions
  recopiées) au lieu de listes chaînées ;
- sous-grille B des seules gouttes mobiles : une grosse goutte immobile hors de sa phase (trois ticks sur quatre) n'a de
  paires qu'avec elles et ne parcourt plus toutes les gouttes de ses 27 cellules ;
- élagage par tranche, rangée et cellule : pour une goutte sans lien mère–perle, une région plus loin que
  (R[i] + rayon maximal courant)·mergeFactor ne peut rien fusionner et n'est pas visitée. Les rayons maximaux courants
  suivent la croissance des survivantes pendant la passe, et une région sautée n'a rien fusionné, donc la portée y est
  restée la même. Marge relative de 1e-6 contre les arrondis des bornes de cellule. Une goutte liée parcourt tout son
  voisinage ;
- préfiltre de distance avant `tryMerge` (hors de portée et sans lien, une paire ne fait rien) ;
- position de repos recalculée seulement si le triangle, (u, v) ou l'identifiant ont changé (le proxy est fixe ;
  `setPose` ne touche que les normales de pose).

### Vérification

- `pnpm test` (69) et hachages de référence inchangés.
- `pnpm bench:merge` (nouveau, `tools/bench-merge.ts`) : empreinte d'état après 1 200 à 3 600 ticks sur
  LeePerrySmith (sueur, condensation, pluie légère, orage), identique avant et après.
- Bakes en ligne de commande (boucle de 20 s, 2 048²) : sha256 identiques à ceux de l'étape 4.4 pour LeePerrySmith
  (`effe9538…`), houdon (`2ef0f938…`) et la tête de Vitruve (`4358ceed…`).

### Mesures

La machine était chargée (environ 70 % de processeur pris par d'autres applications) : les durées d'une même version
varient de 30 % d'un passage à l'autre. Les comparaisons ci-dessous alternent les versions, ou les font tourner pas à
pas dans le même processus.

| Mesure | Avant | Après |
| --- | --- | --- |
| `merge` seule, état figé, sueur à 3 600 ticks (3 121 gouttes) | 0,93 ms | 0,52 ms |
| `merge` seule, état figé, condensation à 2 400 ticks (5 000 gouttes) | 1,71 ms | 0,88 ms |
| tick complet, deux solveurs pas à pas dans le même processus, sueur | 1,69 ms (merge 0,80) | 1,57 ms (merge 0,67) |
| tick complet, idem, condensation | 2,11 ms (merge 1,26) | 1,75 ms (merge 0,89) |
| bake LeePerrySmith 20 s, deux passages alternés | 54,3 et 46,3 s | 35,6 et 32,5 s |
| bake houdon 20 s, deux passages alternés | 107,8 et 95,0 s | 86,8 et 79,9 s |
| live, Lee qui tourne, sueur (`pnpm bench:live`) | 2,10 ms par tick, image 4,83 ms | 1,69 ms par tick, image 3,99 ms |

- Sur un état figé, la fusion va deux fois plus vite. Dans la vraie boucle, le gain tombe à 15–30 % : les autres étapes
  du tick (déplacement, dépôts dans la grille d'humidité) vident les caches, et `merge` paie alors surtout des défauts de
  cache. Le profil restant : parcours des cellules et des candidats (environ la moitié), construction des grilles, puis
  le calcul des positions des gouttes qui ont bougé.
- Variantes écartées, mesurées pas à pas dans le même processus :
  - table des cellules occupées en adressage ouvert (sans collision à filtrer) ;
  - tables plus grandes (quatre alvéoles par goutte) marquées par génération ;
  - enregistrements entrelacés d'une ligne de cache.

  Toutes plus rapides sur un état figé et caches chauds, toutes plus lentes ou égales dans la vraie boucle : leurs
  tables plus grosses coûtent plus de défauts de cache qu'elles n'économisent de calcul.

### Conséquences

- Le bake de LeePerrySmith passe d'environ 46 s à environ 33 s : le critère de l'étape 4.6 (un bake de plus de 30 s sur
  un maillage réel) reste atteint, de peu sur cette tête, nettement sur houdon (environ −17 %, de 88–108 s à 80–87 s). Le budget §11 (bake de 20 s en moins de
  30 s) n'est toujours pas tenu sur ces têtes.
- Le live sur une tête de 17 700 triangles revient sous le budget de 4 ms par image en rigide (3,99 ms mesuré sur la
  machine chargée), pas en skinné (5,6 ms).
- La suite logique de 4.6 est le portage Rust prévu au PLAN (même ordre d'opérations, f64, mêmes hachages), dont
  `tools/bench-merge.ts` donne les empreintes de contrôle sur maillage réel. Il ne profiterait au live web que compilé
  en WebAssembly.

### Démo en ligne

- `examples/minimal/demo.html` (`src/demo.ts`), troisième page de l'exemple : banc d'essai du mode live. On y choisit
  l'objet (canette, sphère de 60 mm, nœud) et l'un des cinq presets, avec croissance accélérée pour la sueur, la
  condensation et le visqueux. Commandes : balancement, inclinaison, inertie, vitesse (`timeScale`), intensité,
  secousse et séchage. Le fragment `#webgl` force WebGL 2 : un fragment plutôt qu'un paramètre, pour une page servie
  dans un cadre.
- Publiée en artefact claude.ai privé (build de production, `--base ./`), avec le lecteur de boucle bakée en seconde
  page. L'hôte ne sert pas les binaires : `ledge.glb` et `ledge-storm.dsweat` y sont publiés en base64, et un
  intercepteur de `fetch` dans la page du lecteur les redécode. Ce montage n'est pas dans le dépôt.
- Captures Playwright du dossier publié, servi en local, après 12 s :
  - canette : 1 092 gouttes, solveur 1,0 ms par image ;
  - sphère en sueur : 1 274 gouttes, 1,2 ms ;
  - nœud sous l'orage : 731 gouttes, 2,3 ms ;
  - WebGL 2 ;
  - format téléphone (400 px) ;
  - lecteur.

  Gouttes, traînées et humidité sont visibles dans tous les cas, et les deux moteurs donnent des nombres voisins.

## 2026-12-10 — Étape 4.6, second volet : portage Rust du solveur (WebAssembly)

Décision (utilisateur) : lancer le portage Rust (PLAN §9, étape 4, point 6 ; critère atteint : bakes de 20 s de plus
de 30 s sur les trois têtes réelles).

### Ce qui a été fait

- `crates/drop-sweat-sim` : le tick complet porté depuis `packages/core` (émission, croissance, accrochage, marche sur
  la surface, détachement, arcs, fusion, nettoyage), avec `detmath`, le générateur, le bruit, la grille d'humidité, les
  requêtes du BVH (rayon, segment, point le plus proche), les sites, la pluie (exposition, table d'alias), la pose
  animée, `stateHash` et `loopHash`. Mêmes opérations flottantes dans le même ordre, en `f64` sans contraction FMA ;
  sémantique JavaScript reproduite là où elle compte (`Math.min`/`Math.max` avec NaN et −0, ToInt32 des stockages,
  `a || b` sur un nombre, `%` flottant). Aucune dépendance.
- Le maillage proxy (soudure, repères, BVH) reste construit par `buildProxy` et est recopié tel quel dans le module :
  un seul code pour la préparation du maillage.
- Cible : WebAssembly (`wasm32-unknown-unknown`, exports C bruts, sans wasm-bindgen), 128 Ko. Un seul module sert au
  bake en ligne de commande (Node) et au Studio (navigateur, worker du bake).
- `packages/sim-wasm` : `initSimWasm()` puis `new WasmDropSim(proxy, params)`, interface de `DropSim` utilisée par le
  bake (tableaux typés lus directement dans la mémoire du module, `position`, `radiusOf`, `arcPosition`, écouteur).
  L'écouteur est appelé depuis le module pendant le pas, comme en TypeScript (la naissance, la mort, la fusion lisent
  l'état au moment de l'événement). La mémoire peut grandir pendant un pas (grille d'humidité) : les vues sont
  recréées quand l'ancien tampon est détaché (`memory.buffer` est un accesseur lent : 2 s sur un bake de Lee).
- `bakeLoop` accepte `createSim` (interface `BakeSim`) ; `pnpm bake-cli --engine wasm|ts` (wasm par défaut) ; le worker du
  Studio bake avec le module et repasse sur TypeScript s'il ne se charge pas (le solveur utilisé est affiché).
- `pnpm build:wasm` recompile et copie le module dans `packages/sim-wasm/wasm/` (versionné : le dépôt reste utilisable
  sans Rust). `pnpm bench:sim` compare TypeScript et WebAssembly en tours alternés ; `cargo run --release --example
  bench` rejoue le même scénario en natif, phase par phase.
- Deux accélérations propres au Rust, sans effet sur le résultat : contrôles de bornes retirés dans les boucles chaudes
  de la fusion et de la grille d'humidité (gardés en debug) ; dans `d_cbrt`, la mise dans [1, 8) par multiplications
  successives par 8 remplacée par le calcul direct sur l'exposant (chaque pas était exact ; test sur 2 millions de
  valeurs contre la version à boucles).

### Vérification

- `packages/sim-wasm/test/parity.test.ts` (4 tests) : hachages de référence des cinq cas de `tools/golden` ; 1 500 ticks
  pas à pas contre `DropSim` (sueur + pluie, arcs, gravité changée en cours de route, rétablissements du forçage) :
  état complet, `loopHash`, rayons, liens, compteurs et bilan de volume identiques ; même suite d'événements de
  l'écouteur, valeurs lues pendant l'événement comprises ; fichiers `.dsweat` identiques à l'octet pour le bake de
  référence, sa variante masquée et un support animé. 73 tests verts au total.
- Bakes en ligne de commande des trois têtes (boucle de 20 s, carte 2048²) : sha256 identiques à ceux de l'étape 4.4
  avec les deux solveurs (Lee `effe9538…`, houdon `2ef0f938…`, Vitruve `4358ceed…`).
- Studio dans Chrome (développement et version construite) : bake de la sphère par le module, résultat affiché.

### Mesures (machine partagée, chargée par d'autres applications : écarts de ±30 % d'un passage à l'autre)

Solveur seul, Lee (17 700 triangles, sueur, 4 800 ticks, ~3 700 gouttes), minimum de 3 tours alternés :

| | ms par tick |
|---|---|
| TypeScript | 0,73 |
| WebAssembly | 0,49 (1,5×) |
| natif (x86-64) | 0,46 |

Natif, par phase : fusion 0,27 (grilles 0,10, recherche des paires 0,145), déplacement 0,10, croissance 0,08 (la
racine cubique de chaque goutte, 7 divisions), le reste négligeable.

Bakes (boucle de 20 s, 2048², passages alternés WebAssembly puis TypeScript) :

| Tête | WebAssembly | TypeScript |
|---|---|---|
| LeePerrySmith (17 700 triangles) | 23,8 s | 42,2 s |
| houdon | 67,2 s | 83,9 s |
| Vitruve | 34,3 s | 37,0 s |

D'autres passages ont donné 30–32 s contre 36–43 s pour Lee : l'écart réel est de 15 à 45 % selon la charge.

### Ce qui a été constaté

- Le natif ne fait guère mieux que WebAssembly (0,46 contre 0,49 ms) : le solveur est limité par les accès mémoire
  (grilles de fusion, grille d'humidité), pas par le code généré. Un module natif pour Node n'apporterait presque rien
  et compliquerait la distribution ; il n'a pas été fait.
- Dans le bake, le gain fond : l'enregistreur, le rasteriseur de la carte (2048², 64 Mo de flottants) et
  `encodeWetMap` restent en TypeScript (environ 8 s sur Lee) et vident les caches entre deux pas.
- Le bake simule ~29 000 ticks sur Lee parce que la boucle ne converge pas exactement : 8 périodes de recherche
  (`maxPeriods`) puis l'enregistrement. Ce nombre de périodes pèse autant que le coût du tick.
- Budget §11 (bake de 20 s ≤ 60 s) : tenu sur Lee et Vitruve, toujours dépassé sur houdon (67 s).

### Suites possibles (non faites)

- Fusion : grilles entretenues d'un tick à l'autre au lieu d'être reconstruites (la taille de cellule A est souvent
  fixée par `pinRadius`), à ordre de visite identique.
- Croissance : racines cubiques par paquets SIMD (`simd128`), identiques voie par voie.
- Enregistreur et carte d'humidité dans le module, pour ne plus traverser la frontière ni vider les caches.
- Mode live : `WasmDropSim` n'expose pas encore ce que `DropSweatLive` utilise en plus (paramètres modifiés à chaud,
  exposition à la pluie recalculée par tranches) ; c'est le gain le plus visible en jeu web (1,5× par tick).

## 2026-12-10 — Transition d'absorption des fusions (rendu) ; démo moins accélérée

Remarque à l'origine : dans la démo, « la fusion des gouttes entre elles paraît un peu rapide ». Le solveur fond deux
gouttes en un tick (PLAN §4.4) : l'absorbée disparaît d'une image à l'autre et la survivante saute à son nouveau
rayon. Choix : ne toucher ni au solveur (ni au portage Rust, ni aux hachages), ni au format ; ralentir au rendu
seulement, dans le live comme dans les clés du bake.

### Ce qui a été fait

- `packages/bake/src/mergeBlend.ts`, `MergeBlend` (branché sur `onMerge`) : une seule loi, partagée par le rendu live,
  le bake et les tests.
  - Fantôme : l'absorbée reste affichée, glisse en ligne droite de son point vers celui de la survivante à la fusion,
    et son rayon décroît linéairement jusqu'à 0.
  - Rampe : la survivante affiche son rayon simulé diminué d'un déficit `d·(1 − f)` ; `d` est l'écart entre son rayon
    simulé après la fusion et son rayon affiché juste avant. Une fusion pendant une rampe repart du rayon affiché.
  - Durée `n = round(mergeBlend × 120 × max(0, 1 − v / 5 cm/s))`, `v` étant la vitesse de la survivante après la
    fusion : 12 ticks à l'arrêt, fusion instantanée (la règle d'avant) à partir de 5 cm/s.
- Paramètre `mergeBlend` (0,1 s ; 0 = instantané) dans `params.ts` et PLAN §4.7 : rendu seul, absent du tableau
  passé au module WebAssembly.
- Live :
  - `fillFromSim(sim, field, intensity, posed, blend)` dessine les fantômes entre les gouttes et les arcs ; leur
    normale est interpolée comme celle de l'évaluateur entre deux clés.
  - `DropSweatLive` installe toujours son écouteur, avec ou sans carte d'humidité, y compris après `reset()` ; la
    transition est exposée par `mergeBlend`.
  - Studio : `createLiveSim` et `fillFromSim`.
- Bake (`loop.ts`) :
  - les rayons échantillonnés sont les rayons affichés (`blend.displayRadius`) ;
  - une absorbée du fichier reçoit une clé à l'instant `m` de la fusion, puis une clé finale à `m + n` au point de la
    survivante, de rayon 0, avec un étirement de 1,6 ; sa piste se ferme à `t1 = m + n + 1` ;
  - `BakeSim.birth` sert à écarter les absorbées nées pendant le pas, qui n'ont jamais été affichées.
- `docs/FORMAT.md` : section « Transition d'absorption » ; les tolérances portent désormais sur le rayon affiché.
- Démo (`examples/minimal/src/demo.ts`) : la croissance passe d'environ ×4 à environ ×2 des presets (sueur 7e-10,
  condensation 6e-10, visqueux 1e-9 m³/s) ; les premières coulées arrivent en une quinzaine de secondes.
- Outillage :
  - `window.__live` du Studio (solveur courant, ticks à la demande, caméra dans le repère du support) ;
  - `tools/shots/merge-shots.mjs` cherche une fusion lente et la capture tick par tick, de m − 1 à m + 13.

### Écarts et décisions en cours de route

1. **Rampe linéaire du rayon affiché vers le rayon vrai, abandonnée.** Le test live/fichier a montré une goutte
   (n° 14219 de la scène de référence) qui absorbe une voisine puis lâche un arc au tick suivant. Son rayon simulé
   tombe de 2,65 à 1,7 mm, mais la rampe l'affichait encore à 2,65 mm pendant 100 ms : le volume parti dans l'arc
   était montré deux fois. Le déficit retranché au rayon simulé suit tout de suite une perte de volume.
2. **Fantôme qui poursuit la survivante, abandonné.** Le fichier ne peut pas représenter une cible qui bouge entre
   deux clés : il visait la position finale de la survivante, le live sa position courante, d'où jusqu'à 13 mm
   d'écart. La cible est donc fixée au point de la survivante à la fusion : deux clés la représentent exactement, et
   le live s'accorde à 0,3 µm.
3. **Transition réservée aux survivantes immobiles, abandonnée.** La première capture (`merge-shots`, sueur sur le
   plan) montrait une goutte rapide passant sur une goutte immobile : le fantôme remontait vers le point de fusion
   pendant que la goutte descendait. La transition a d'abord été réservée aux survivantes qui ne glissent pas, mais
   un comptage sur une minute l'a rendue presque inutile :

   | Sphère de 8 cm | Glissante + immobile | Immobile + immobile |
   |---|---|---|
   | sueur | 20 498 | 405 |
   | condensation | 22 555 | 816 |

   Sur la sphère, environ 90 % des fusions sont une goutte en glisse qui en ramasse une immobile, contre 2 à 4 % de
   coalescences de gouttes immobiles. Une goutte rapide recouvre l'autre en un ou deux ticks : l'absorption
   instantanée ne s'y voit pas. Ce qui se voit, c'est une goutte lente qui touche une voisine, d'où la durée
   décroissante avec la vitesse.
4. **Le format veut `t1` après la dernière clé.** La clé finale (rayon 0) est donc à `m + n` et `t1 = m + n + 1` :
   un instant de rayon nul, invisible, compte en plus dans les instances.
5. **Défaut ancien de la boucle approchée, révélé.** Une piste plus longue que T est recoupée à l'instant `w`, et sa
   première clé reprenait le point de la clé active, sans interpolation. Pour une goutte en mouvement, cela la
   décalait de sa vraie position au premier instant de la fenêtre : jusqu'à 4,6 mm, pendant le fondu d'entrée, donc
   presque invisible. Les pistes allongées par les fantômes ont déplacé `w` et le test l'a vu. Quand `w` tombe entre
   deux clés de points différents, la fenêtre commence maintenant à la clé suivante : elle dure T ou quelques ticks
   de moins (`FORMAT.md`, test ajusté à `> L − 16`).
6. `pose.test` mesurait l'étendue latérale des pistes « en glisse » sur toutes les pistes à au moins deux clés. Une
   goutte immobile absorbée en a maintenant deux (point de fusion, puis cible) : la mesure ne compte plus que les
   clés en glisse, comme le dit son commentaire.

### Vérification

- Tests : 74 verts (73 auparavant, plus `live.test` : solveur identique au bit près avec et sans transition,
  instances = gouttes + fantômes + arcs, rayon affiché ≤ rayon simulé). Typecheck propre.
- `evaluator.test`, live contre fichier, transition comprise :

  | Comparaison | Résultat |
  |---|---|
  | gouttes | 730 117 instants ; écart de position 0,1 mm, de rayon 1,99 % |
  | fantômes | 8 612 instants ; rayon exact, position à 0,3 µm |
  | manquants, doublons | 0 |

- `loop.test` : pistes visibles = gouttes vivantes + fantômes, à chaque instant d'un tour.
- Hachages de référence du solveur inchangés (`fdcd11f0`, `777ca1c0`, `5496644b`, `f3266fff`, `7c8bd365`). Fichiers
  de référence régénérés (`pnpm golden`) : `sphere-sweat.dsweat` passe de 1 762 692 à 1 819 620 octets (+3,2 %) ;
  parité WebAssembly toujours identique à l'octet.
- Unreal (`build.ps1 -Test`) : 15 tests verts, dont `Evaluator.Parity` et `Format.ReadGolden` sur les nouveaux
  fichiers.
- Bakes en ligne de commande (boucle de 20 s, 2048²), mêmes pistes et arcs qu'avant, clés en plus, sha256 nouveaux :

  | Tête | Clés | sha256 | Durée |
  |---|---|---|---|
  | Lee | 103 778 → 106 827 (+2,9 %) | `2e03c76c…` (identique avec `--engine ts`) | 29,9 s |
  | Vitruve | 160 198 → 163 559 (+2,1 %) | `a78df38f…` | 34,8 s |
  | houdon | 442 361 → 448 512 (+1,4 %) | `e65c547e…` | 70,2 s |

  Les durées ont été prises pendant que les tests tournaient : machine chargée, à comparer avec prudence. Houdon
  reste au-dessus du budget §11 de 60 s, comme avant.
- Captures (`tools/shots/out/s47`) :
  - `merge-strip.png` : deux gouttes pendantes au bord du plan ; l'absorbée rétrécit en glissant vers la survivante,
    qui gonfle en 11 ticks, sans escamotage ;
  - `merge-strip-condensation.png` : la survivante se met à glisser à 1,7 cm/s, la transition dure 8 ticks et
    l'absorbée disparaît dans la goutte qui part ;
  - `demo-grid.png` : la démo publiée (canette, sphère, nœud, lecteur).
- Démo republiée (https://claude.ai/artifact/AxbyT1o3aJXhscDkP1NnoL), avec un bake d'orage régénéré pour le
  lecteur.

## 2026-12-10 — Étape 5 ouverte ; jalon 5.1 : forme des gouttes selon la taille

Demande : « du réalisme selon la taille, une scène avec une plante qui a des feuilles, le givre, la condensation ».
Le plan avait fini l'étape 4 ; j'ai écrit l'étape 5 (PLAN §9 et §13) : 5.1 forme, 5.2 plante, 5.3 condensation,
5.4 givre, 5.5 démo, 5.6 portage Unreal. Les jalons 5.1 à 5.5 ne touchent que le rendu : solveur, format, hachages
de référence et portage Rust inchangés.

### Ce qui a été fait

- La forme d'une goutte posée dépend de sa taille par le nombre de Bond `Bo = (a/ℓc)²`, `ℓc = 2,7 mm` :
  - **aplatissement** quand la gravité la plaque : chaque point de la calotte passe de `z` à
    `z / (1 + (z·gn/hp)⁴)^¼`, `hp = 2ℓc·sin(θ/2)` (hauteur d'une flaque), et les anneaux sont tirés vers le bord
    de la part de hauteur perdue ; l'angle de contact reste celui du bord ;
  - **affaissement** sur pente : cisaillement de la goutte vers l'aval, proportionnel à `Bo` et à la pente, borné à
    un déplacement d'apex de `0,35·a` ;
  - **coin** à l'arrière des gouttes rapides (étirement > 1,3) ;
  - le facteur pendant du solveur (`a²·cosβ`) garde son rôle sous les surplombs.
- Référence CPU `dropShapePoint` / `dropShapeConsts` (`packages/three/src/dropShape.ts`), contrat `docs/SHAPE.md` ;
  le vertex shader en est la copie. La gravité vient de l'inverse de la matrice monde du champ de gouttes : le
  lecteur, le live et le Studio (plan incliné) l'ont sans rien faire. En live, la gravité apparente (inertie
  comprise) est passée à la forme : une secousse écrase ou déporte les gouttes.
- Studio : curseurs « long. capillaire » et « affaissement » ; page `apps/studio/ladder.html` (gouttes factices de
  0,2 à 6 mm sur un sol, une pente de 30°, une paroi et un plafond, 60° et 120°, rangée en glisse) et
  `tools/shots/size-ladder.mjs`.

### Écarts et constats

1. Le rayon de contact du solveur est celui d'une calotte sphérique, même pour une grosse goutte. Une vraie flaque
   s'étale plus pour le même volume. Je garde le rayon du solveur (fusions, accrochage et fichier inchangés) et
   j'aplatis la goutte au rendu : une grosse goutte paraît un peu moins volumineuse qu'elle ne l'est pour le
   solveur. C'est sans conséquence visible : sur une pente, les gouttes glissent avant d'atteindre 2,7 mm.
2. Les normales sont exactes pour le profil et le cisaillement ; la bascule, le coin et le col restent approchés
   comme avant (test : écart < 14° à la normale géométrique).
3. L'ancienne déformation était la même au premier ordre : pour les gouttes de moins de 1 mm, rien ne change à
   l'image.
4. Le plugin Unreal garde l'ancienne forme jusqu'au jalon 5.6.

### Vérification

- Tests : 79 verts (5 nouveaux dans `shape.test.ts`). Typecheck propre.
- Captures (`tools/shots/out/s51`), regardées :
  - `profiles-floor.png` : de 0,5 à 6 mm, calotte puis flaque à sommet plat (60°) ; galet aplati pour les gouttes
    perlées (120°) ; l'ancienne forme est une calotte toujours plus haute ;
  - `profiles-wall.png` : à partir de 2,5 mm, le ventre de la goutte descend (forme de larme posée) ; les petites
    sont inchangées ; les gouttes en glisse ont un arrière en pointe ;
  - `profiles-ceiling.png` : pas d'aplatissement, pendantes inchangées ;
  - `51_plane_sweat_close.png`, `51_ledge_storm_under.png`, `51_sphere_condensation_front.png` : scènes du Studio,
    gouttes en glisse en pointe, rien de cassé.

## 2026-12-10 — Jalon 5.2 : plante à feuilles

### Ce qui a été fait

- `apps/studio/src/plant.ts` : plante générée par code, 0,3 m.
  - Tige effilée (4 → 2,4 mm) légèrement courbe, 7 feuilles en spirale à 137,5°, pétioles qui montent.
  - Limbes ovales acuminés (pointe d'égouttement), nervure en gouttière, bords rabattus et ondulés, limbe arqué vers
    la pointe. Les feuilles du bas sont plus grandes.
  - Chaque limbe est une coque fermée en lentille : épaisseur 0,6 mm au centre, nulle au bord. Les deux faces
    partagent les sommets du bord : la coque se referme sans bande de bord, et les gouttes passent d'une face à
    l'autre.
  - Arêtes de 3,5 mm, 15 500 triangles. Attribut `dsLeaf` (position le long de la nervure, en travers, face) pour
    le matériau.
- Scène `plant` du Studio (atlas 2048) :
  - matériau feuille : dessus vert soutenu, dessous plus pâle, nervure médiane et nervures secondaires inclinées
    vers la pointe, vernis de cuticule ;
  - caméra `top` ajoutée.
- Masque procédural `sky` (exposition au ciel, d'après la normale des sommets). C'est le masque par défaut de la
  plante quand le preset émet par sites : la rosée se forme sur les faces tournées vers le haut.
- Presets :
  - `leafRain` : pluie, angle de contact 115°, seuil de glisse 0,8 mm, peu de film, peu d'attirance pour les
    traînées ;
  - `dew` : sites denses (120 000/m²), croissance lente, sans évaporation, 105°.
- Test `plant.test.ts` :
  - maillage soudé sans arête de bord ni arête non manifold, volume positif ;
  - avec `leafRain` en 30 s, plus de 20 gouttes tombent et au moins une pend.

### Écarts et constats

1. **Faces inversées.** Le premier jet avait la face « dessus » en dessous, avec un repère de nervure inversé : la
   gouttière était devenue une arête. Les tubes étaient aussi orientés vers l'intérieur. Je l'ai repéré par le signe
   du volume.
2. **Arêtes non manifold vers la pointe et la base.** La lentille y devient plus fine que la tolérance de soudure, et
   les deux faces se confondaient. Un sommet est désormais commun aux deux faces dès que la demi-épaisseur passe sous
   40 µm, et les triangles en double y sont omis.
3. **Rosée sans fusion.** La rosée grossit sans presque fusionner : avec 120 000 sites/m², les gouttes ne se touchent
   pas avant 2 minutes. Les tailles restent donc assez uniformes. La variété viendra de la buée multi-échelle du
   jalon 5.3, qui remplit l'espace entre les gouttes.
4. **Pluie : seuil de glisse.** Avec un seuil de 1,1 mm, la pluie restait accrochée : aucune goutte ne tombait en
   20 s. À 0,8 mm (une goutte de 10 µl glisse vers 22° de pente, ordre de grandeur d'une feuille cireuse), les gouttes
   roulent vers la nervure, pendent à la pointe et tombent.

### Vérification

- Tests : 81 verts. Typecheck propre.
- Captures (`tools/shots/out/s52`), regardées :
  - `leafRain_front` : gouttes perlées sur le dessus, gouttes pendues à la pointe de quatre feuilles ;
  - `leafRain_close` : grosse goutte pendue à la pointe et goutte en chute ;
  - `leafRain_under` : dessous pâle et veiné, gouttes qui ont contourné le bord ;
  - `dew_close` et `dew_top` : rosée dense sur les faces exposées, goutte pendue à une pointe.
- Coût en live : pluie 0,19 ms par tick (1 150 gouttes), rosée 0,53 ms par tick (4 760 gouttes).

## 2026-12-10 — Jalon 5.3 : condensation (buée)

### Ce qui a été fait

La micro-condensation du jalon 1.9 (une gouttelette par cellule de 1 mm) est remplacée par une buée de figures de
souffle, toujours dans le matériau du support (`wetness.ts`), sans changer le solveur ni le fichier :

- **Gouttelettes sur trois octaves** de cellules hachées en espace UV : 1,4, 0,6 et 0,25 mm (× `fogScale`).
  - Une gouttelette au plus par cellule ; rayon tiré, multiplié par une croissance en √ de l'âge.
  - Les octaves plus grosses n'apparaissent qu'après un temps plus long, comme les fusions : les petites dès 0, les
    moyennes à 0,2 `T`, les grosses à 0,55 `T`.
  - Une gouttelette chasse les plus petites dans 1,3 fois son rayon : c'est la zone sèche autour des grosses.
- **Voile** entre les gouttelettes (gouttelettes sous le pixel) :
  - albédo éclairci, rugosité 0,55, vernis éteint ;
  - il se forme en 0,15 `T` après le passage d'une goutte ;
  - il n'existe que pour une buée dense (`microDensity` > 0,2 → 0,5) : la sueur, clairsemée, n'en a pas.
- **Âge de la buée** = min(`fogAge`, temps depuis le dernier passage). L'ancienneté des quatre texels est bornée à
  4 `T` puis interpolée : les bords des traînées sont lisses (l'ancien minimum des quatre texels faisait des marches).
  Une goutte qui coule laisse une traînée nette, qui se rembue d'abord en voile, puis en gouttelettes qui
  regrossissent.
- **Niveau de détail** : une octave dont la cellule fait moins de 3 à 8 pixels fond dans le voile (dérivées d'écran).
  `microMask` (niveau 1 du lecteur et du live) retire les gouttelettes et garde le voile : de loin, une canette
  embuée reste embuée.
- Uniformes pilotables par le jeu :
  - `condensation` (0 à 1), `fogAge` ;
  - `fogScale`, `fogVeil` pour l'aspect.
- Studio : curseurs « buée », « taille buée », « voile », bouton « Rembuer » ; paramètres d'URL `cond`, `regrow` et
  `fogage` (captures).

### Écarts et constats

1. **Grille de points.** La plus petite octave, avec une cellule pleine à chaque fois, dessinait une grille régulière
   de points (trame d'imprimerie). Sa densité passe à 0,8 et le seuil de niveau de détail est plus strict.
2. **Rosée sur feuille sombre.** Avec un voile plein, la feuille paraissait givrée. Le preset `dew` passe à une buée de
   0,35, et le voile éclaircit moins l'albédo (0,32).
3. **Marches des traînées.** Elles restent visibles en très gros plan, à la résolution de la carte d'humidité (0,3 mm
   par texel sur le plan) : c'est l'humidité elle-même, pas la buée.
4. **Unreal.** Le plugin garde l'ancienne micro-condensation jusqu'au jalon 5.6.

### Vérification

- Tests : 81 verts. Typecheck propre.
- Captures (`tools/shots/out/s53`), regardées :
  - `can_condensation_close` et `can_condensation_front` : canette embuée, gouttelettes de tailles variées, coulures
    nettes ; de loin, buée blanche piquée de grosses gouttelettes sombres ;
  - `can_fog_onset_1s` et `can_fog_onset_3s` : voile d'abord, gouttelettes ensuite ;
  - `plane_condensation_close` : traînées récentes nettes, anciennes à moitié rembuées ;
  - `plant_dew_close` : rosée argentée entre les perles ;
  - `sphere_sweat_close` : sueur sans voile, inchangée.

## 2026-12-10 — Jalon 5.4 : givre

### Réalisé

- **Seuil de gel par sommet** : `frostSeed(proxy, { up, edgeAngle, reach, noiseScale, seed })` dans `core`
  (`mesh/frost.ts`).
  - Le seuil vaut 0,12 + 0,45 · arête + 0,22 · (exposition au sol) + 0,22 · bruit, borné à [0,05 ; 0,95].
  - Arête = distance géodésique (Dijkstra multi-sources le long des arêtes du proxy) aux bords et aux arêtes vives
    (> 60°), rapportée à 15 mm.
  - Une zone gèle quand `frost` dépasse son seuil.
- **Côté Three.js** (`packages/three/src/frost.ts`) :
  - `ProxyVertexGrid` : sommet du proxy le plus proche ;
  - `setFrostSeedAttribute` : attribut `dsFrost` de l'hôte, réécrit sur place s'il existe (valeur d'attente 0,5) ;
  - `objectUp(obj)` : le haut du monde en repère objet ;
  - `FrostHold` : maintien des gouttes gelées après le remplissage du champ (live, lecteur, Studio).
- **`FrostHold`** :
  - une goutte posée que le front atteint est copiée et redessinée telle quelle ; la piste du solveur continue
    dessous mais n'est plus dessinée ;
  - une goutte née après le passage du front reste cachée : dans une zone gelée, la vapeur se dépose en givre ;
  - dégel sous seuil − 0,02 ; les gouttes en vol ne gèlent pas ;
  - encodage sans toucher la trame : `misc.y` = −avancement (0 à 1 : prise en 0,4 s ; 1 à 2 : givre sur la goutte) ;
  - une scène chargée déjà gelée apparaît prise, sans animation.
  - `DropField.ids` porte les identifiants (solveur, fantômes, arcs) pour suivre les gouttes d'une image à l'autre.
- **Goutte gelée** (`dropMaterial`) : volume +9 %, pointe à l'apex (normale inclinée), légère teinte de glace,
  rugosité 0,03 → 0,18 → 0,3 avec le givre, givre plus marqué vers le bord apparent, caustique éteinte.
- **Givre de surface** (`applyWetness`, uniforme `frost`) :
  - front au seuil `dsFrost` (0,5 sans attribut), bord dentelé par bruit ;
  - plumes : bruit « en crête » sur deux échelles (≈ 2 et 0,7 mm) ;
  - épaisseur croissante après le passage du front : d'abord les crêtes, puis un givre ajouré (plaques
    centimétriques, franges plus blanches près des arêtes) où le support transparaît ;
  - buée gelée en grains blancs, traînées encore mouillées en verglas (lisse, vernis) ;
  - scintillement : facettes hachées par cellule de 0,3 mm, allumées selon la direction de vue ;
  - relief de 0,25 mm sur les plumes ; canal bleu de la vue de débogage = givre.
- **Live** : `live.frost` ; le solveur s'arrête à `frost` ≥ 0,999.
- **Lecteur** : `player.frost`, avec seuils calculés au premier givre non nul.
- **Studio** : curseurs « givre » et « vitesse givre /s », paramètres d'URL `frost` et `frostrate`.

### Écarts et constats

1. **Goutte gelée vitreuse, pas laiteuse.** Le plan prévoyait un cœur blanc laiteux. En variante « backdrop », la
   teinte de glace est un mélange vers une couleur claire : à 45 %, chaque perle devenait une bille blanche, même sur
   fond noir (vue de débogage). La perle reste donc vitreuse (10 % de teinte, puis jusqu'à 30 % de givre vers le
   bord), ce qui correspond mieux aux photos de rosée gelée.
2. **Givre trop blanc.** Une couverture pleine à 0,84 d'albédo sur une feuille sombre donnait une plante en plâtre.
   Le givre épais reste ajouré (20 à 80 % selon les plumes et les plaques), avec des plumes plus grosses
   (≈ 2 mm au lieu de 0,7) pour rester lisibles à 10 cm.
3. **Ciel en repère objet.** `frostSeed` lisait le ciel en repère objet ; le plan du Studio (normale +z, incliné à 75°)
   n'avait donc aucune face « exposée ». Le haut du monde est maintenant converti (`objectUp`, rotation de la scène
   dans le Studio). En live, il est lu à la construction : l'hôte doit être placé avant.
4. **Deux défauts trouvés par le test.**
   - Une goutte née derrière le front était cachée, mais notée comme vue ; à l'image suivante, elle gelait et
     apparaissait.
   - Au dégel, les gouttes disparaissaient une image (dégel fait après la passe principale). Le dégel passe en tête.
5. **Saut au dégel.** La piste du solveur a continué sous la glace : une goutte qui dégèle reprend sa position
   courante, qui peut différer de la copie figée. C'est accepté : le dégel est rare et lent dans un jeu.
6. **Coût de chargement du lecteur.** Le lecteur ne construisait pas de proxy. `buildProxy` + `frostSeed` coûtent
   155 ms pour la plante (15 500 triangles) et environ 4,1 s pour 330 000 triangles (icosphère de niveau 7, dont
   3,9 s pour le proxy). Ce budget serait dépassé, d'où le calcul paresseux au premier givre non nul. En live, le
   proxy existe déjà : `frostSeed` ajoute 32 ms (plante) à 200 ms (330 000 triangles) à la construction.
7. **Front du plan.** Sur une surface sans arête ni exposition au ciel, l'intérieur gèle tard (seuil ≈ 0,76) : la
   capture du plan est faite à 0,85. C'est le modèle du givre de rayonnement, pas celui d'une vitre de congélateur.
8. **Unreal.** Rien encore côté plugin (jalon 5.6).

### Vérification

- Tests : 83 verts (+2, `packages/three/test/frost.test.ts` : seuils bords < intérieur et ciel < sol ; gel, gouttes
  cachées, prise progressive, dégel). Typecheck propre.
- Solveur, format et hachages de référence inchangés.
- Captures (`tools/shots/frost54.json`, `tools/shots/out/s54`), regardées :
  - rosée sur la plante à 0, 25, 50, 75 et 100 % : le front part des bords des feuilles et de la tige ; à 50 %, moitié
    de feuille blanche en plumes et moitié verte perlée ; à 100 %, givre ajouré, perles vitreuses à pointe ;
  - `plant_dew_frost100_front` : plante entière givrée ;
  - `can_condensation_frost80` : canette de congélateur, buée gelée, coulures en verglas ;
  - `plane_condensation_frost85` : dentelle de givre, gouttes figées, traînées glacées ;
  - `plant_rain_file_frost70` (lecteur, calcul paresseux) : goutte pendante figée à la pointe d'une feuille.

## 2026-12-10 — Jalon 5.5 : la plante dans la démo

### Réalisé

- **Banc d'essai en ligne** (`examples/minimal/demo.html`, `src/demo.ts`) :
  - quatrième objet, « plante » : générateur du Studio (`apps/studio/src/plant.ts`, importé tel quel, 15 500
    triangles) ;
  - atlas de boîte 2048 fait dans la page ;
  - pied posé sur le sol et pivot du balancement au pied (amplitude 0,12 de celle des autres objets) ;
  - presets « pluie sur feuilles » et « rosée » ; la rosée est environ huit fois plus rapide que le preset
    (`growthRate` 2e-10, sites en 6 s) ;
  - curseur « buée » (`wet.uniforms.condensation`) et curseur « givre » ;
  - boutons « geler » (montée en 20 s) et « dégeler » (descente en 10 s) ;
  - nombre de gouttes gelées affiché.
- **Matériau de la plante** : `plantColorNode()` dans `plant.ts`, partagé entre le Studio et la démo.
- **API**, ajouts :
  - `DropSweatLiveOptions.frostUp` : ciel en repère objet. La démo le fixe à +Y, car l'objet peut être incliné au
    moment où le live est construit.
  - `boxAtlas` réexporté par `@drop-sweat/three`.
- **Gouttes en vol cachées** à `frost` ≥ 0,999 (`FrostHold`). Le live ne fait plus de pas à ce niveau, et les gouttes
  en l'air restaient suspendues : défaut vu sur la démo, ajouté au test du givre.
- **`tools/shots/demo-shots.mjs`** : captures de la démo construite (plante en rosée, rosée puis gel, pluie sur
  feuilles, canette, format téléphone).
- Démo republiée : https://claude.ai/artifact/AxbyT1o3aJXhscDkP1NnoL (version 3).

### Écarts et constats

1. **Studio.** La scène `plant`, les presets et les curseurs de buée et de givre existaient depuis les jalons 5.2 à
   5.4 : rien à ajouter au Studio.
2. **Coût de la rosée.** Environ 5 000 gouttes donnent 1,7 à 2,4 ms par image pour le solveur (2 pas par image) dans
   Chrome sur la machine de développement. Au chargement de l'artefact, mesuré pendant la montée du gel, on a vu
   4,0 ms : c'est la limite du budget de 4 ms. La pluie sur feuilles coûte 0,5 ms.
3. **Givre à 100 % vu de loin.** La dentelle du givre se moyenne en blanc : la plante entière paraît blanche, comme
   sous un vrai givre épais. Le vert transparaît jusqu'à environ 80 %.
4. **Coût du bundle.** Le module de la démo passe de 4 à 9 kB (générateur de plante). Le paquet three gagne
   12 kB (givre, forme).

### Vérification

- Tests : 83 verts. Typecheck propre.
- Captures (`tools/shots/out/s55`) depuis le build de production, regardées :
  - `demo_plant_dew` : rosée sur toute la plante ;
  - `demo_plant_dew_frost` : rosée puis gel pendant 24 s, plante givrée, 4 756 gouttes gelées ;
  - `demo_plant_rain` : pluie sur feuilles, gouttes aux pointes ;
  - `demo_can` : canette inchangée ;
  - `demo_plant_phone` : format téléphone, panneau en bas.
- Les fichiers publiés, servis seuls en local (avec l'intercepteur base64 du lecteur), fonctionnent : la plante gèle
  (3 048 gouttes gelées à 60 %), le lecteur de boucle tourne.

## 2026-12-10 — Jalon 5.6 : Unreal (forme, buée, givre, plante)

### Réalisé

- **Seuils de gel en C++** (`DropSweat/Public/DropSweatFrost.h`, module autonome) : `DropSweatFrost::ComputeSeeds`
  porte `frostSeed` de `core` (soudure, arêtes vives et bords, Dijkstra géodésique, exposition au ciel, bruit de
  valeur `ValueNoise3` aux mêmes hachages `splitmix32` / `hash32`).
- **`FDropSweatFrostHold`** : port de `FrostHold` (gouttes figées par le front, nées après cachées, dégel d'abord,
  gouttes en vol cachées à `Frost` ≥ 0,999, encodage `Misc.Y = −avancement`). Identifiants : `Frame.Source`.
- **Composant** : propriétés `Frost`, `Condensation`, `FogAge`, `CapillaryLength`, `Sag`, `GetFrozenCount()`.
  - Au premier givre non nul, seuils calculés sur les positions du fichier, puis rastérisés à l'UV de la carte dans
    une texture G8 512² transitoire (4 passes de dilatation, 0,5 hors des triangles) : paramètre `DropSweat_FrostSeed`.
  - Le gel avance au temps réel (`FrostDeltaSeconds`), même quand la lecture de la boucle est en pause.
  - Données par instance de l'ISM : 8 flottants (fondu, pendant, graine, asymétrie, étirement, rayon de contact, gel).
- **Matériau des gouttes** : nœud Custom `DropWPO`, copie de `dropShapePoint` (`docs/SHAPE.md`), en décalage de
  position de sommet. Le décalage est calculé en espace d'instance par rapport à la calotte mise à l'échelle par
  `ComputeDropTransform` (inchangée, pour les bornes). Normale de la forme et bord interpolés vers le pixel. Goutte
  gelée : +9 % de hauteur, pointe, aspect vitreux puis givré, rugosité 0,03 → 0,18 → 0,3.
- **`MF_DropSweat_Wetness`** : buée en trois octaves avec voile (`DropSweat_Condensation`, `FogAge`, `FogScale`,
  `FogVeil`), ancienneté bornée à 4 × `RegrowTime` et interpolée, givre (front au seuil, plumes, épaisseur ajourée,
  buée gelée, verglas, scintillement en sortie `Emissive`).
- **Plante pour l'hôte** : `pnpm plant` (`tools/plant/make.ts`) écrit `tools/plant/out/plant.glb` (plante du Studio,
  pied à l'origine, atlas de boîte 2048, 15 874 triangles, 11 314 sommets soudés) et `plant-leafrain.dsweat`
  (preset `leafRain`, boucle approchée de 20 s, 3 959 pistes, 84 arcs, 5,9 Mo, bake en 13 s). Le commandlet
  l'importe dans `/Game/DropSweatDemo/Plant` avec `MI_DropSweat_Leaf` (instance de `M_DropSweat_DemoHost`).
- **Captures** : `build.ps1 -Shots -Scene plant`, options `-Frost`, `-Condensation`, `-FogAge`, `-Close`, `-Times`
  (aussi pour le rebord), sorties dans `tools/shots/out/ue56`.
- **Tests d'automatisation** : `DropSweat.Frost.SeedParity` (seuils et bruit contre la référence TypeScript, à 1e-6)
  et `DropSweat.Frost.Hold` (même scénario que le test TypeScript).

### Écarts et constats

1. **Bruit des plumes de givre.** Three.js utilise `mx_noise_float` (MaterialX) ; l'hôte un bruit de gradient 3D
   haché par pcg3d, ×1,6. Même rôle et même échelle, motif différent : les captures ne se superposent pas au pixel.
2. **Seuil de gel en texture**, pas en couleur de sommet : 512² à l'UV de la carte, pour ne pas imposer de canal de
   couleur au maillage du jeu. Sur un squelettique, la position objet qui pilote les plumes est celle de la pose de
   repos (`LocalPosition`, `ExcludeOffsets`), passée au pixel par un `VertexInterpolator` (la position avant skinning
   n'est pas disponible au pixel).
3. **Couleur de glace en émissif.** Le matériau des gouttes rend déjà le fond lu dans la couleur de scène en émissif ;
   la teinte de glace et le givre de la goutte s'y ajoutent, la rugosité passe par `DropSweatIceRoughness`.
4. **Pont Niagara sans forme.** Le Mesh Renderer ne fournit pas les données par instance : `DropWPO` ne déforme rien
   quand le rayon lu vaut 0. Le gel des gouttes, appliqué à la trame avant le pont, reste valable.
5. **Paramètres retirés** : `DropSweat_MicroRadiusMin` et `DropSweat_MicroRadiusMax` (micro-condensation du §5.3.4,
   remplacée par la buée). Un matériau qui les fixait les perd sans erreur.
6. **Points noirs sur le support** (vus sur le rebord après la régénération, environ 80 points de 1 à 3 pixels, fixes
   sur la surface, absents avant le jalon) : la normale perturbée dégénérait par endroits. La normale retombe
   maintenant sur la normale géométrique si le vecteur est nul ou non fini ; les plumes de givre sont saturées avant
   `pow` (le bruit de gradient dépasse parfois 1 en valeur absolue). Cause exacte non isolée : les marqueurs `isnan`
   posés pour la chercher n'ont rien coloré, mais les points disparaissent avec le repli.
7. **Goutte pendante en pointe de feuille** : larme étirée (étirement 2,6, coin arrière), plus grosse et plus visible
   que dans les captures Three.js de la plante (`s52`, autre bake), mais conforme au contrat : même forme en larme.
8. **Feuille sans nervures** dans Unreal : `MI_DropSweat_Leaf` est une couleur unie (vert du limbe de la démo) ;
   `plantColorNode` n'est pas porté. Les bords des feuilles paraissent ondulés : ce sont des gouttes posées sur le bord,
   comme dans Three.js.
9. **Coût** (2 560 × 1 440, `-NoTrace`, poste plus chargé qu'au jalon 3.8 : fil de jeu sans gouttes 1,26 à 1,56 ms
   au lieu de 1,17 à 1,25) :
   - rebord : composant 0,171 ms (0,162 au jalon 3.8), GPU des gouttes 0,130 ms ;
   - statique à intensité 0,3 (1 540 gouttes) : **0,397 ms**, budget de 0,3 ms dépassé de 32 % (10 % au jalon 3.8),
     médiane 0,363 aussi au-dessus. La part « instances » monte avec les 8 flottants par instance ;
   - personnage : 0,46 à 0,61 ms selon le passage (0,416), sous le budget de 0,8 ms ; GPU des gouttes 0,20 à 0,50 ms,
     peu fiable : le GPU était partagé (temps sans gouttes de 3,0 à 7,0 ms d'un passage à l'autre).
10. **Avertissement transitoire** pendant `-Content` répété : « T_DropSweat_Dry contains no miplevels » (2 fois par
    passage depuis la deuxième régénération). La texture est enregistrée et le contenu compile ; non corrigé.

### Vérification

- `build.ps1 -Build` et `-Content` : réussis, 0 erreur (2 avertissements, point 10).
- `build.ps1 -Test` : 17 tests verts, dont `DropSweat.Frost.SeedParity` et `DropSweat.Frost.Hold` ; isolation du
  module `DropSweat` vérifiée.
- TypeScript : 83 tests verts, typecheck propre.
- Captures regardées (`tools/shots/out/ue56`, `ue35`) :
  - `ue-plant-a`, `-b` : pluie sur feuilles, gouttes perlées (angle de contact 115°), larmes aux pointes ;
  - `ue-plant-close-a` : perles sphériques sur les feuilles, goutte pendante sous le bord ;
  - `ue-plant-frost050-a` : front de gel parti des bords des feuilles et du haut de la tige ;
  - `ue-plant-frost100-a`, `-close-a` : plante givrée, vert visible à travers la dentelle, gouttes gelées vitreuses ;
    comparée à `s55/demo_plant_dew_frost` (Three.js), un peu moins blanche ;
  - `ue-frost050-a` : rebord, givre en plumes le long des arêtes vives, faces planes encore nues ;
  - `ue-micro60-fog100-a` : buée en figures de souffle avec voile, traînées balayées plus sombres ;
  - `ue35/ue-a` comparée à la capture d'avant le jalon : gouttes du rebord inchangées à l’œil, sans points noirs.
- Seuils de gel de la plante calculés en 18,2 ms (7 797 sommets du fichier).

## 2026-12-11 — Optimisation du budget du composant (après l'étape 5)

Demande : « optimise le budget du composant d'abord ». Le budget visé est celui du PLAN §11 : 0,3 ms de fil de jeu pour 1 500 gouttes sur un support statique. Au jalon 5.6, la scène « statique, intensité 0,3 » coûtait 0,397 ms. Ce travail n'est pas un jalon du plan. Seul le composant C++ change ; ni le format, ni le solveur, ni TypeScript ne bougent.

### Constats (trace Insights, 600 images, avant)

Coûts par image :

| Poste | Coût |
| --- | --- |
| Évaluation | 174 µs (594 µs de processeur en une douzaine de blocs parallèles) |
| Instances | 224 µs |
| Matériaux | 30 µs |
| `FISMCInstanceDataSceneProxy_Update` en fin d'image | 110 µs |

- Les instances se répartissent ainsi :
  - attribution des emplacements : 47 µs ;
  - poses : 129 µs de processeur ;
  - `BatchUpdateInstancesTransforms` : 157 µs ;
  - envoi : 116 µs.
- La mise à jour du proxy ISM n'est pas comptée dans le composant.
- Dans `BatchUpdateInstancesTransforms` (lu dans `InstancedStaticMesh.cpp`), chaque instance coûte deux `ToMatrixWithScale` et un `TransformChanged`. Chaque appel coûte en plus `Modify()` et `InvalidateCachedBounds()`. Le coût suit donc le nombre d'instances écrites.
- Entre deux images, 78 à 97 % des gouttes bougent de moins de 0,2 % de leur rayon. Mesure faite en TypeScript sur le fichier de la scène, avec un script jetable supprimé depuis.
- Sur un fil, l'évaluation en jeu est 3,3 fois plus lente que dans `DropSweat.Perf.Evaluator` : 0,54 ms contre 0,165, faute de caches chauds. Le parallélisme ne fait que compenser.

### Changements

1. **Envoi sélectif des instances.**
   - Une goutte suivie (même source qu'à l'image précédente) n'est pas réécrite si trois conditions sont réunies :
     - sa pose a bougé de moins de `DropSweat.UploadTolerance` × son rayon de contact depuis sa dernière écriture (translation et échelle ; rotation : angle d'environ 2 × la tolérance) ;
     - ses 8 flottants d'instance sont à moins de la tolérance ;
     - elle était immobile à cette écriture, Previous ≈ Current. La vitesse de rendu de TSR retombe donc à zéro avant qu'on cesse de l'écrire.
   - À la réécriture, la pose précédente est celle que l'ISM affichait.
   - Les emplacements vides sont mis à l'échelle nulle une seule fois.
   - Les plages modifiées séparées d'au plus `DropSweat.UploadGap` emplacements propres sont fusionnées. Chaque plage fait un appel `BatchUpdateInstancesTransforms` (variante à deux poses) et un appel `SetCustomData`.
   - Tolérance par défaut : 0,005. À 0,002, 350 à 450 instances étaient réécrites par image et la moyenne était plus haute de 0,02 à 0,04 ms qu'à 0,005 (environ 265 réécrites).
   - Avec une goutte de 1 mm de rayon de contact, 0,005 représente 5 µm, invisible.
2. **Parallélisme des instances** (`DropSweat.InstanceParallel`, défaut 3) :
   - les poses sont calculées sur les fils de travail pendant que le fil de jeu attribue les emplacements ;
   - les écritures sont ensuite faites en parallèle, chaque goutte n'écrivant que son emplacement.
   - L'attribution est devenue le chemin critique. Elle est réécrite en pointeurs bruts : `Used` et `Reused` en `TArray<uint8>` au lieu de `TArray<bool>` et `TBitArray`. Sous trace, elle passe de 54 à 27 µs.
   - Les modes 0 à 2 restent disponibles pour comparer.
3. **Cache des paramètres de matériau** par MID :
   - un scalaire, une texture ou la direction de lumière n'est écrit que s'il change ;
   - les valeurs du parent (`MaskMap`, `MicroMask`, `WetOverride`) ne sont lues qu'une fois par parent.
   - Matériaux : de 30 à 9 µs.
4. **Variables console** `DropSweat.UploadTolerance`, `UploadGap`, `InstanceParallel` et `EvalChunks` :
   - le banc les écrit dans son journal, avec le nombre d'instances réécrites et d'appels ISM par image ;
   - `build.ps1 -CVars` les passe au jeu par `-dpcvars`, pour `-Bench` et `-Shots`.

### Essais écartés

- `UploadGap=0` : 258 appels ISM par image, plus lent. `UploadGap=32` : 13,5 appels, sans gain mesurable sur 8.
- `EvalChunks=8` : évaluation plus lente (0,203 ms). `EvalChunks=16` : pas de gain hors du bruit.
- **Évaluation asynchrone**, lancée en début de tick et reprise en fin d'image : non faite.
  - Elle toucherait l'ordre du tick, qui est un contrat du PLAN.
  - Pour un support squelettique, la pose doit être finale.
  - C'est la prochaine piste si le budget statique doit être tenu en moyenne.

### Mesures

Conditions : 2 560 × 1 440, `-NoTrace`, 2 000 images par phase. L'ancien chemin (`InstanceParallel=0,UploadTolerance=0`) a été mesuré en alternance, dans la même session. Durées en ms :

| Scène | Nouveau (moyenne) | Médiane | Ancien (moyenne) | Budget |
| --- | --- | --- | --- | --- |
| rebord, 825 gouttes | 0,172 à 0,194 | 0,158 à 0,186 | 0,235 à 0,237 | 0,3 |
| statique, intensité 0,3, 1 520 à 1 540 gouttes (8 passages) | **0,288 à 0,362, 0,320 en moyenne** | 0,266 à 0,332, 0,294 | 0,409 à 0,426 | 0,3 |
| personnage, 3 000 gouttes | 0,570 à 0,634 | 0,542 à 0,585 | 0,629 à 0,680 | 0,8 |

- **Budget statique : toujours dépassé en moyenne, de 7 %.** 3 passages sur 8 sont dessous et la médiane est dans le budget. Le gain est de 24 % sur l'ancien chemin.
- Le poste reste bruité :
  - un même réglage varie de ±12 % d'un passage à l'autre ;
  - le fil de jeu sans gouttes varie de 1,23 à 1,80 ms.
  - Un passage perturbé (fil de jeu sans gouttes à 1,80 ms, 0,385 et 0,623 ms) est exclu des fourchettes.
- Trace de la configuration finale, par image :
  - évaluation : 164 µs ;
  - instances : 161 µs, dont attribution 27 µs, écriture 38 µs et envoi 57 µs ;
  - matériaux : 9 µs ;
  - proxy ISM en fin d'image : 47 µs au lieu de 110.
- Personnage : les gouttes suivent la peau, donc 600 instances seulement sur 3 000 sont épargnées. Le gain vient surtout du parallélisme.
- GPU des gouttes : 0,20 à 0,25 ms en statique, sous le budget de 0,5 ms.

### Vérification

- `build.ps1 -Build` : réussi.
- `build.ps1 -Test` : 17 tests verts.
- Captures fixes comparées, au pixel, à des captures faites dans le même code avec `DropSweat.UploadTolerance=0` (tout réécrire) :
  - plante `ue-plant-a` et `-b` : écart moyen 0,04 sur 255, 0 à 3 pixels au-delà de 16 ;
  - personnage `ue42/ue-char-a` et `-b` : 0,09 sur 255.
- Images animées : l'écart avec la référence est du même ordre que d'un passage à l'autre avec le même réglage (900 à 1 000 pixels au-delà de 16). Sur le personnage, la différence vient de la pose du bras, liée à l'horloge, et les gouttes sont les mêmes (regardé).
- Captures givre (`ue-plant-frost100-a`) et buée (`ue-micro60-fog100-a`) comparées à celles du jalon 5.6, faites avant le cache des matériaux : écart moyen 0,02 et 0,3 sur 255.
- TypeScript non relancé : aucun fichier TypeScript n'a changé.

## 2026-12-11 — Évaluation en tâche de fond (support statique)

Demande : « oui, tente l'évaluation en tâche de fond », suite de l'optimisation du budget. Seul le composant C++ change.

### Ce qui a été fait

1. **Seconde fonction de tick** `FDropSweatKickTickFunction`, en `TG_PrePhysics`.
   - Elle est enregistrée par `RegisterComponentTickFunctions`. Le tick principal en dépend.
   - En jeu, quand la cible n'est pas un `USkinnedMeshComponent`, elle prépare l'évaluation sur le fil de jeu :
     - pause hors rendu, temps, niveau de détail, repère, surface ;
     - seuils de gel (`EnsureFrostSeeds` crée une texture) ;
     - composants ISM.
   - Elle lance ensuite une tâche `UE::Tasks::Launch` (priorité haute) qui fait l'évaluation, le fondu par taille, `FrostHold.Apply` et la préparation des instances (emplacements, poses, envoi sélectif).
   - La tâche ne touche aucun objet du moteur. Les `ParallelFor` existants tournent dedans.
2. **Le tick principal** (`TG_PostUpdateWork`, inchangé) attend la tâche, diffuse `OnEvaluated`, écrit les ISM (`Flush`) et règle les matériaux.
3. **Découpage** : `Evaluate` devient `BeginEvaluate`, `RunEvaluate` et `EndEvaluate`. `UpdateInstances` devient `PrepareRender`, `PrepareInstances` et `FlushInstances`. Le chemin synchrone appelle les mêmes morceaux à la suite.
4. **Garde-fous** :
   - `Seek` et `Refresh` concluent d'abord l'évaluation lancée, et le tick principal ne refait rien.
   - `GetCurrentFrame()` et `GetFrozenCount()` attendent la tâche.
   - `OnUnregister` et `BeginDestroy` l'attendent aussi.
   - `GetStatInstances()` lit un compteur du fil de jeu, pour que le banc n'attende pas la tâche.
5. **Mesures** :
   - `GetStatAsyncMs()` donne la durée de la tâche, et le banc l'écrit (« tâche de fond »).
   - `GetStatEvalMs()` compte, en tâche de fond, le lancement et l'attente.
   - La diffusion `OnEvaluated` est exclue, comme sur le chemin synchrone. Un premier essai la comptait : la poussée Niagara, déjà mesurée par le pont, était alors comptée deux fois (0,174 ms d'« évaluation » en mode Niagara).
6. **Variable console** `DropSweat.Async`, 1 par défaut ; 0 revient au tick unique.

### Écart au plan

Le PLAN (§8.3, §12) fait de l'ordre du tick un contrat : le composant tique après l'animation de la cible.

- Pour un support skinné (ou tout `USkinnedMeshComponent`), rien ne change : l'évaluation reste synchrone en `TG_PostUpdateWork`, après la pose.
- Pour un support statique, la trame ne dépend d'aucune pose. Elle est maintenant calculée à partir de `TG_PrePhysics`. Deux conséquences :
  - une propriété changée par le jeu entre `TG_PrePhysics` et `TG_PostUpdateWork` (intensité, sécheresse, givre, niveau imposé) ne compte qu'à l'image suivante ;
  - le niveau de détail lit la caméra au lancement.
- Ce retard d'une image sur les commandes du jeu est le prix du gain. `DropSweat.Async=0` revient au comportement d'avant.

### Mesures

Conditions : 2 560 × 1 440, `-NoTrace`, 2 000 images par phase, 2 passages. Durées en ms de fil de jeu :

| Scène | Composant (moyenne) | Médiane | Tâche de fond | Synchrone |
| --- | --- | --- | --- | --- |
| rebord, 822 gouttes | 0,024 à 0,025 | 0,020 à 0,022 | 0,16 à 0,17 | — |
| statique, intensité 0,3, 1 524 gouttes | **0,069 à 0,080** | 0,053 à 0,055 | 0,26 | 0,290 à 0,299 |
| statique, 2 996 gouttes | 0,147 à 0,149 | 0,116 à 0,123 | 0,33 | — |
| statique, intensité 0,3, Niagara | 0,170 à 0,172 (poussée 0,155 comprise) | 0,145 | 0,18 | 0,309 à 0,338 |
| personnage (reste synchrone) | 0,498 à 0,531 | 0,457 à 0,485 | — | — |

- **Budget statique de 0,3 ms tenu**, avec un facteur 4 de marge en ISM. Il est aussi tenu avec le pont Niagara.
- Trace, par image :
  - attente du fil de jeu : 6,6 µs ;
  - tâche : 268 µs ;
  - écriture ISM : 54 µs ;
  - matériaux : 9 µs.
- Fil de jeu entier, gouttes affichées moins cachées : environ 0,15 ms au lieu d'environ 0,34.
- Le banc a peu d'autre travail sur le fil de jeu entre `TG_PrePhysics` et `TG_PostUpdateWork`. La tâche finit pourtant avant la reprise. Dans un jeu dont les fils de travail sont saturés, l'attente pourrait réapparaître : elle est comptée dans le composant.
- GPU partagé pendant ces passages : coûts GPU des gouttes de 0,10 à 0,81 ms, inexploitables. Rien ne change côté GPU : mêmes instances, mêmes données.

### Vérification

- `build.ps1 -Build` : réussi.
- `build.ps1 -Test` : 17 tests verts.
- Captures en tâche de fond comparées au pixel à `DropSweat.Async=0`, avec les mêmes nombres de gouttes :
  - plante `a`, `b` : écart moyen 0,03 sur 255 ;
  - plante givrée `frost100-a`, `-b` : 0,03 ;
  - statique `a`, `b` : 0,10 ;
  - images animées : 0,12 à 0,19, bruit de TSR.
- Captures Niagara du rebord :
  - gouttes : 252 images vérifiées, nombres différents 0 fois, étiquettes fausses 0 ;
  - éclaboussures : 30 gouttelettes pour 5 impacts, images en écart 0.

## 2026-12-11 — Nervures des feuilles et plante dans la carte Unreal

Demande : suite des deux points restants après le jalon 5.6 (nervures des feuilles dans Unreal, plante dans la carte de démonstration).

### Ce qui a été fait

1. **Attribut `dsLeaf` dans `plant.glb`** (`tools/plant/make.ts`) :
   - `dsLeaf` (`s` le long de la nervure, `t` en travers, `face` dessus / dessous / tige) est inclus dans la soudure et exporté en flottants dans `TEXCOORD_1 = (s, t)` et `TEXCOORD_2 = (face, 0)` (l'atlas d'humidité reste en `TEXCOORD_0`).
   - `pnpm plant` regénère `plant.glb` (718 Ko, 15 874 triangles, 11 314 sommets) et `plant-leafrain.dsweat` (5 950 Ko, 3 959 pistes, 84 arcs).
   - Interchange importe bien les 3 canaux d'UV sur `SM_Plant` (vérifié par `DropSweatBuild`).
2. **Matériau de feuille à nervures `M_DropSweat_Leaf`** (`DropSweatMaterialCode::LeafColor`, `DropSweatContent::FillLeafMaterial`, `DropSweatBuildCommandlet`) :
   - Remplace l'instance unie `MI_DropSweat_Leaf` dans `/Game/DropSweatDemo/Plant`, sans ajouter d'asset spécifique à la plante dans le contenu du plugin `/DropSweat`.
   - Portage exact de `plantColorNode()` (`apps/studio/src/plant.ts`) : nervure médiane, nervures secondaires inclinées vers la pointe, dessous plus pâle, tige et pétioles vert-brun, grain 3D en espace objet (même bruit de gradient haché que `Wetness`), rugosité 0,5 et vernis cireux (0,3 / 0,35) branchés sur `MF_DropSweat_Wetness`.
   - `DropSweatShotMode` charge `M_DropSweat_Leaf` pour `-Scene plant`.
3. **Plante dans `L_DropSweat_Demo`** (`DropSweatBuildCommandlet::BuildDemoMap`) :
   - La plante est posée au sol à gauche du rebord (`X = LedgeBox.Min.X − 38 cm`), avec `M_DropSweat_Leaf` et son `UDropSweatComponent` (`DSB_PlantLeafRain`), à côté du rebord et du personnage.
   - `Focus` et `PlayerStart` cadrés sur la boîte englobante des trois supports.

### Vérification

- `pnpm plant`, `pnpm typecheck`, `pnpm test` : 83 tests TS verts.
- `unreal/build.ps1 -Build -Content -Test` : compilation réussie, `M_DropSweat_Leaf` compilé (`PCD3D_SM6`, 0 erreur, jeu de shaders complet), `L_DropSweat_Demo` enregistrée avec rebord, personnage et plante ; 17 tests UE verts.
- Captures regardées :
  - `ue56/ue-plant-a.png` et `ue-plant-close-a.png` : nervure médiane, nervures secondaires, dessous pâle, tige/pétioles et réfraction dans les gouttes conformes à Three.js (`s52/52_plant_leafRain_*`).
  - `ue56/ue-plant-frost100-close-a.png` : givre 100 % et gouttes gelées propres sur la feuille nervurée.
  - `ue36/ue-map-anim.png` : les trois supports (plante, rebord, personnage) cadrés ensemble sur le sol, chacun avec son composant actif (0 cm de retard au squelette sur le personnage).

## 2026-12-13 — Jalon 6.0 : tester la distribution avant les retouches

Demande : exécuter le jalon 6.0 (`PLAN.md` §14.1 et §14.2) à partir de la base `0befc0b` : archiver les références immuables, vérifier la distribution isolée Web (`@drop-sweat/three` en WebGPU et WebGL2 forcé) et la distribution empaquetée Unreal Win64 (`Development`, `Shipping`, Niagara `drops`/`splash`, copie isolée sans Niagara) sur une scène témoin commune (plante + rebord + personnage animé), et ouvrir explicitement tous les défauts réels avant les retouches 6.1–6.3.

### Environnement et archive de référence (§14.1)

- **Commit de base :** `0befc0b` (physique du solveur et `tools/golden/` non modifiés).
- **Outils :** Windows 11, Node `v22.23.4`, pnpm `11.20.0`, Cargo `1.98.0`, Three.js `0.187.0`, Unreal Engine `5.9` (`H:\Unreal_Engine_5.8\UE_5.9`), RTX 4080.
- **Archive locale immuable :** générée par `node tools/dist-check/archive.mjs` dans `tools/archive/0befc0b/` (ignorée par Git) avec manifeste `tools/archive/0befc0b/MANIFEST.json` : **14 fichiers** archivés avec empreintes SHA-256, tailles et commandes de régénération (`tools/golden/*`, `ledge.*`, `plant.*`, `character*.*`).
- **Durées de boucle vérifiées :** `plant-leafrain.dsweat` = 20 s, `ledge-storm.dsweat` = 20 s, `character-sweat.dsweat` = 60 s (`sphere-sweat*.dsweat` = 5 s).

### Scène témoin commune et commandes reproductibles (§14.2.1–§14.2.4)

Scène commune : **plante + rebord + personnage animé** (`L_DropSweat_Demo` côté Unreal, même triptyque dans le consommateur Web isolé), script en 9 phases (> 20 s) couvrant :
`01_dry_overview` (`intensity = 0`) → `02_wet_overview` (`intensity = 1`) → `03_close_plant` → `04_close_ledge` → `05_close_character` → `06_frost_overview` (`frost : 0 → 0,85`) → `07_thaw_overview` (`frost : 0,85 → 0`, premier raccord 20 s plante & rebord) → `08_offscreen_return` (hors champ puis retour, vérification de `bPauseWhenNotRendered`) → `09_wrap_char_60s` (premier raccord 60 s du personnage).

Commandes reproductibles :
- Archive : `node tools/dist-check/archive.mjs`
- Distribution Web (pack tarball, installation hors workspace, `tsc`, `vite build --base ./`, service sous `/sub/drop-sweat/`, Chrome WebGPU + WebGL2 forcé) : `node tools/dist-check/run-web.mjs`
- Distribution Unreal Win64 (détection auto d'UE 5.9, `RunUAT BuildCookRun`, manifeste + témoin autonome sans éditeur ni console de dev) :
  - `powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Package -Witness -Config Development`
  - `powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Package -Witness -Config Shipping`
  - `powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Witness -Config Shipping -Niagara drops`
  - `powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Witness -Config Shipping -Niagara splash`
- Copie isolée Unreal sans `DropSweatNiagara` ni dépendance Niagara dans `.uplugin` :
  - `powershell -ExecutionPolicy Bypass -File tools/dist-check/run-ue-no-niagara.ps1 -Config Development`

### Correctifs minimaux nécessaires pour débloquer la compilation hors éditeur / Shipping

Trois blocages de compilation (sans toucher au solveur ni au comportement fonctionnel) ont dû être levés pour produire les exécutables Win64 :
1. `DropSweatMeshes.cpp:118` : `FStaticMaterial` à 3 arguments n'existe que sous `#if WITH_EDITORONLY_DATA` en UE 5.9 (`C2440` sur la cible Game) → passé à 2 arguments `FStaticMaterial(Material, TEXT("Drop"))`.
2. `DropSweatComponent.cpp:740` et `DropSweatShotMode.cpp:833` : `if (...) INC_DWORD_STAT_BY(...)` et `if (...) TRACE_BEGIN_REGION(...)` déclenchaient `C4390` (instruction contrôlée vide) en `Shipping` → entourés d'accolades `{ ... }`.
3. Configuration de packaging manquante dans `DefaultEngine.ini` (`GameDefaultMap` / `GlobalDefaultGameMode`) et `DefaultGame.ini` (`MapsToCook`, `DirectoriesToAlwaysCook` pour `/Game/DropSweatDemo` et `/DropSweat`), plus garde `WITH_DROPSWEAT_NIAGARA` dans `DropSweatHost.Build.cs` et `DropSweatShotMode`.

### Manifestes et mesures brutes

- **Web (`@drop-sweat/three@0.1.0`) :**
  - Tarball : `drop-sweat-three-0.1.0.tgz` (`209 487` octets, 36 fichiers, `dist/drop-sweat-three.js` = `199,62 Ko` / `62,76 Ko` gzip).
  - Consommateur isolé (`tools/dist-check/web-consumer`, installé via `pnpm install --ignore-workspace`) : `tsc --noEmit` vert (a validé les `.d.ts` publics), `vite build --base ./` vert, servi sous `/sub/drop-sweat/` (racine `/` en 404).
  - **WebGPU :** `actualBackend = webgpu`, `0` erreur console / page / réseau, `bindGapMm = 0` sur les 3 supports, `firstFrostMs = 291,3 ms` (somme des 3 supports).
  - **WebGL2 forcé (`?webgl=1`) :** `actualBackend = webgl2`, `0` erreur console / page / réseau, nombres d'instances rigoureusement identiques à WebGPU sur les 9 phases (`plant` 541–572, `ledge` 792–842, `character` 2 900–3 032), `firstFrostMs = 294,5 ms`.
- **Unreal Win64 Development (`unreal/Packaged/Development/package-manifest.json`) :**
  - `DropSweatHost.exe` (`367 535 104` octets), `DropSweatHost-Windows.pak` (`11 565 364` octets), `DropSweatHost-Windows.ucas` (`240 280 032` octets), `DropSweatHost-Windows.utoc` (`226 824` octets), `global.ucas` (`3 862 624` octets).
  - Témoin ISM (`development-ism/witness-report.json`) : 3 supports chargés depuis le pak/IoStore, `firstFrostMs = 66,91 ms`, `observedOffscreenPaused = true` sur les 3 supports, `evalMs` statique `0,001–0,118 ms` (tâche de fond `0,150–0,448 ms`), `character` `0,279–0,386 ms` eval / `0,176–0,502 ms` update, raccords 20 s et 60 s vérifiés.
- **Unreal Win64 Shipping (`unreal/Packaged/Shipping/package-manifest.json`) :**
  - `DropSweatHost-Win64-Shipping.exe` (`186 915 328` octets), `DropSweatHost-Windows.pak` (`11 556 018` octets), `DropSweatHost-Windows.ucas` (`240 282 112` octets), `DropSweatHost-Windows.utoc` (`226 824` octets).
  - Témoin ISM (`shipping-ism/witness-report.json`) : `firstFrostMs = 53,05 ms`, `observedOffscreenPaused = true` sur les 3 supports, `evalMs` statique `0,001–0,080 ms` (async `0,098–0,222 ms`), `character` `0,159–0,328 ms` eval / `0,156–0,403 ms` update.
  - Témoin Shipping Niagara `drops` (`shipping-niagara-drops/witness-report.json`, ISM coupé sur `ledge`) : `9 867` images vérifiées, jusqu'à `844` gouttes, `countMismatch = 1`, `tagMismatch = 0`, `maxPosCm = 0,0000`, `pushMs = 0,380 ms`.
  - Témoin Shipping Niagara `splash` (`shipping-niagara-splash/witness-report.json`, ISM + éclaboussures sur `ledge`) : `10 566` images, `14` impacts poussés, `84` gouttelettes nées (exactement 6 par impact), `splashMaxParticles = 12`, `splashMismatch = 0`, `pushMs = 0,316 ms`.
- **Copie isolée Unreal sans `DropSweatNiagara` (`tools/dist-check/out/ue/no-niagara/`) :**
  - `DropSweatNiagara` et `Content/Niagara` supprimés, `DropSweat.uplugin` réduit au seul module runtime `DropSweat` sans plugin `Niagara`, `Niagara` mis à `Enabled: false` dans `.uproject`.
  - `BuildCookRun Win64 Development` réussi (`exit = 0`, 268 s), témoin autonome réussi (`withNiagara = false`, `supportCount = 3`, `observedOffscreenPaused = true`, `firstFrostMs = 81,20 ms`).
  - Point d'attention relevé dans les logs : UE 5.9 remonte malgré tout le plugin moteur `Niagara` par dépendance transitive d'autres plugins moteur activés par défaut (`NiagaraToolsets`), ce qui a aussi masqué en phase 1 le couplage dur de `DropSweatEditor.Build.cs` aux modules `Niagara`/`NiagaraEditor` (voir défaut `UE-D6`).

### Matrice d'état par vérification (§14.2)

| Cible / vérification | Statut | Détail |
| --- | --- | --- |
| Archive de référence `0befc0b` (14 fichiers + SHA-256) | **réussi** | `tools/archive/0befc0b/MANIFEST.json` |
| Web tarball + types `.d.ts` + bundle + sous-chemin `/sub/drop-sweat/` | **réussi** | 0 erreur `tsc` / Vite / console / réseau |
| Web Chrome **WebGPU** (9 phases, 3 supports) | **échoué (défaut visuel)** | Rendu fonctionnel sans erreur, mais gouttes gelées détachées du `SkinnedMesh` animé (`WEB-D1`) + pic premier gel `291,3 ms` (`WEB-D2`) |
| Web Chrome **WebGL2 forcé** (9 phases, 3 supports) | **échoué (défaut visuel)** | Parité d'instances exacte avec WebGPU, mais mêmes défauts `WEB-D1` et `WEB-D2` (`294,5 ms`) |
| UE 5.9 Win64 **Development** packaging + témoin autonome ISM | **échoué (défauts runtime/packaging)** | Exécutable autonome et gouttes OK, mais 6 défauts critiques/majeurs ouverts (`UE-D1` à `UE-D6`) |
| UE 5.9 Win64 **Shipping** packaging + témoin autonome ISM | **échoué (défauts runtime/packaging)** | Exécutable Shipping autonome fonctionnel, mais mêmes défauts `UE-D1`, `UE-D2`, `UE-D3`, `UE-D5`, `UE-D6` |
| UE 5.9 Win64 **Shipping** Niagara `drops` | **réussi (pont) / échoué (support)** | Pont Niagara validé en Shipping (`maxPosCm = 0,0000`, `844` gouttes, captures inspectées), défauts matériau hôte inchangés |
| UE 5.9 Win64 **Shipping** Niagara `splash` | **réussi (pont) / échoué (support)** | `14` impacts → `84` gouttelettes (`splashMismatch = 0`), défauts matériau hôte inchangés |
| UE 5.9 copie isolée **sans `DropSweatNiagara`** (runtime `DropSweat` seul) | **réussi (runtime) / échoué (éditeur)** | Runtime compilé, cooké et exécuté avec `withNiagara = false` ; mais `DropSweatEditor` dépend encore en dur de `NiagaraEditor` (`UE-D6`) |
| Lancement autonome Windows sans flag (mode interactif `PlayerStart`) | **non mesuré** | Code en place dans `DropSweatShotMode.cpp` (branche `bInteractiveMode`), non vérifié par lancement interactif manuel avec fermeture UI |
| Non-régression tests unitaires & moteur (`pnpm typecheck`, `pnpm test`, `build.ps1 -Build -Test`) | **réussi** | 83 tests TS (dont `sim-wasm` et `golden`) + 17 tests UE verts |

### Défauts ouverts pour les jalons 6.1–6.3

1. **`UE-D1` (CRITIQUE — C++ `/fp:fast` + `quiet_NaN()` dans `FMaterialCache`, `DropSweatComponent.cpp:473,493`) :**
   UE 5.9 compile `DropSweat` avec `/fp:fast` (`DropSweat.Shared.rsp`). `FMaterialCache::Scalars` étant initialisé à `quiet_NaN()`, `if (C.Scalars[Index] == Value) return;` court-circuite **systématiquement** (en x86-64 `/fp:fast`, `ucomiss` met `ZF = 1` sur `NaN` et `je` saute sans tester la parité). Conséquence mesurée dans `witness-report.json` (Development, Shipping, Niagara, sans-Niagara) : `midIntensity` reste bloqué à `1.00` (même à `01_dry_overview` où `Intensity = 0`), `midLoopTime` reste bloqué à `0.000` (traînées figées à `t = 0` et `LoopSeconds = 0`, toutes allumées en même temps), et `midFrost` reste bloqué à `0.00` (aucun givre de surface à `06_frost_overview` malgré `Frost = 0.85`). **Correctif 6.1 :** remplacer la sentinelle `NaN` par un masque de bits (`uint32 ScalarValidMask`) ou un tableau de booléens.
2. **`UE-D2` (CRITIQUE — Collision de nom de `UTexture2D::CreateTransient` pour `DropSweatFrostSeed`, `DropSweatComponent.cpp:633`) :**
   Tous les `UDropSweatComponent` créent leur texture transitoire avec le nom fixe `TEXT("DropSweatFrostSeed")` dans `/Engine/Transient`. Dans `L_DropSweat_Demo` (3 supports), les composants 2 et 3 écrasent la texture du précédent (`LogUObjectGlobals: Warning: Gamethread hitch waiting for resource cleanup on a UObject (Texture2D /Engine/Transient.DropSweatFrostSeed) overwrite`). **Correctif 6.1 :** utiliser `NAME_None` (nom unique automatique) dans `CreateTransient`.
3. **`UE-D3` (CRITIQUE — Rupture de GUID `MF_DropSweat_Wetness` → `M_DropSweat_Leaf` gris neutre en empaqueté) :**
   `DropSweatContent::BuildWetnessFunction` détruit et recrée toutes les expressions de `MF_DropSweat_Wetness` (`DeleteAllMaterialExpressionsInFunction`), régénérant les `FGuid` de chaque entrée. `MF_DropSweat_Wetness.uasset` ayant été sauvegardé (`01:35:41`) après `M_DropSweat_Leaf.uasset` (`01:31:02`), les entrées de `M_DropSweat_Leaf` se déconnectent au cook et retombent sur le `PreviewValue` gris neutre `(0.5, 0.5, 0.5)` (`03_close_plant.png` : pixels `(88, 88, 88)` au lieu du vert à nervures `(117, 148, 95)`). **Correctif 6.1 :** conserver des `FGuid` stables sur les `UMaterialExpressionFunctionInput`/`Output` de `MF_DropSweat_Wetness` et resynchroniser `M_DropSweat_Leaf`.
4. **`UE-D4` (BLOQUANT EN DEV — `ensure()` `UVChannelData.bInitialized` sur les maillages générés à la volée, `DropSweatMeshes.cpp:118`) :**
   En Development empaqueté, `UStaticMesh::GetUVChannelData()` échoue `ensure(GetStaticMaterials()[MaterialIndex].UVChannelData.bInitialized)` sur `BuiltCapMesh`/`BuiltSphereMesh`, causant un hitch de `0,568 s` au frame 2 (`DropSweatHost.log:1204`). **Correctif 6.1 :** initialiser `UVChannelData = FMeshUVChannelInfo(1.f)` sur le `FStaticMaterial` créé dans `DropSweatMeshes.cpp`.
5. **`WEB-D1` + `UE-D5` (MAJEUR — Gouttes gelées détachées du maillage skinné animé + `MeasureSkeletonLag()` renvoie `DBL_MAX`) :**
   Confirmé visuellement sur `06_frost_overview.png` en Web (WebGPU & WebGL2) et en Unreal (Development & Shipping) : `FrostHold` / `FDropSweatFrostHold` stockent les positions gelées en coordonnées locales figées, si bien que les gouttes gelées flottent dans le vide à côté de la tête quand le squelette oscille (correspond exactement à `PLAN.md §14.3` / 6.1b.2). De plus, `MeasureSkeletonLag()` renvoie `DBL_MAX` dès que `Now.Num != Frame.Num` (pendant le gel : 630 à 885 frames ; et quand le composant est suspendu hors champ `bPaused`).
6. **`WEB-D2` + `UE-D6` (MAJEUR — Blocage au premier gel + dépendance `DropSweatEditor` → Niagara) :**
   - Premier gel synchrone sur les 3 supports : `291,3 ms` (WebGPU), `294,5 ms` (WebGL2), `66,91 ms` (UE Dev), `53,05 ms` (UE Shipping) — à traiter en 6.1b.1.
   - `DropSweatEditor.Build.cs:10` dépend en dur de `Niagara`, `NiagaraCore`, `NiagaraEditor`, `NiagaraShader` (`DropSweatNiagaraBuilder.cpp`, `DropSweatBuildCommandlet.cpp`) : un projet qui désactive complètement Niagara ne peut pas compiler `DropSweatEditor` sans séparer ou conditionner la génération des assets Niagara (6.1a).

## 2026-12-14 — Jalon 6.1 : fiabilité du Studio, du givre et correctifs de distribution 6.0

Demande : exécuter le jalon 6.1 (`PLAN.md` §14.3, lots 6.1a, 6.1b, 6.1c) et solder les défauts de distribution critiques/majeurs ouverts au jalon 6.0 (`UE-D1` à `UE-D5`, `WEB-D1`, `WEB-D2`), sans modifier le format `.dsweat` v1 ni la physique du solveur ni `tools/golden/`.

### Résolution des défauts de distribution 6.0

1. **`UE-D1` (résolu) :** `FMaterialCache` (`DropSweatComponent.h/.cpp`) remplace la sentinelle `quiet_NaN()` (cassée sous `/fp:fast`) par un masque de bits `uint32 ScalarValidMask = 0`. En Win64 Shipping empaqueté, `midIntensity`, `midFrost` et `midLoopTime` suivent désormais exactement l'état du composant sur les 3 supports (`01_dry_overview` sec, `02_wet_overview` animé, `06_frost_overview` givré en surface).
2. **`UE-D2` (résolu) :** `UTexture2D::CreateTransient(..., NAME_None)` dans `DropSweatComponent.cpp` supprime toute collision `/Engine/Transient.DropSweatFrostSeed` entre supports multiples.
3. **`UE-D3` (résolu) :** `DropSweatContentBuilder.cpp` attribue des `FGuid` déterministes (`PinGuid(Kind, Name)`) à toutes les entrées/sorties de `MF_DropSweat_Wetness`. Les assets du plugin (`/DropSweat/Materials/*`) et de la démo (`M_DropSweat_Leaf`, `L_DropSweat_Demo`) ont été régénérés (`build.ps1 -Content`) : en Win64 Shipping, `03_close_plant.png` retrouve des feuilles vertes nervurées avec gouttes réfractées.
4. **`UE-D4` (résolu) :** `DropSweatMeshes.cpp` initialise `Mat.UVChannelData = FMeshUVChannelInfo(1.f)` sur les maillages générés à la volée, éliminant l'`ensure()` et le hitch de 0,57 s en Development empaqueté.
5. **`WEB-D1` + `UE-D5` (résolus via 6.1b.2) :** les gouttes gelées enregistrent leur ancre barycentrique `(tri, u, v)` et leur direction dans le repère tangent du triangle, et sont réévaluées chaque image sur la surface déformée (`SkinnedSampler` / `PosedProxy` côté Three.js, `FDropSweatSkinnedSurface` côté UE). `MeasureSkeletonLag()` gère `bPaused` et vérifie les gouttes gelées/en cours de dégel sur leur ancre barycentrique (`frozenLagInvalid = 0`, `maxSkeletonLagCm = 0,5695 cm` sur `8 776` vérifications en Shipping). Contrôle visuel confirmé sur `06_frost_overview.png` (WebGPU et UE Shipping) : aucune coquille flottante à côté du personnage animé.
6. **`WEB-D2` (résolu via 6.1c) :** base de givre partagée + préparation asynchrone `prepareFrost()` / `PrepareFrost()`. Le pic de premier gel passe sur les 3 supports réunis de `291,3 ms` → **`3,6 ms`** (WebGPU), `294,5 ms` → **`6,3 ms`** (WebGL2) et `53,05 ms` → **`0,75 ms`** (UE Shipping).
7. **`UE-D6` (statut conservé — éditeur seul) :** le module runtime `DropSweat` reste strictement indépendant de Niagara (vérifié par `build.ps1`), tandis que `DropSweatEditor` conserve `NiagaraEditor` uniquement pour le commandlet de génération des systèmes d'exemple `NS_DropSweat_*`.

### Lot 6.1a — Fiabilité de l'export Studio

- **`apps/studio/src/bakeState.ts`** : `computeBakeFingerprint()` hache géométrie, indices, UV, canal UV, `metersPerUV`, échelle, masque, gravité, tous les paramètres de simulation résolus, graine, pose skinnée (`SkinPoseData`) et `wetRes` (en excluant caméra et réglages visuels) ; `bakedFilename()` dérive le nom de fichier `.dsweat` uniquement du snapshot figé au lancement du bake.
- **`apps/studio/src/bakeWorker.ts` & `apps/studio/src/main.ts`** :
  - Identité de `params` préservée sur place (`Object.assign` dans `applyPreset`) et état `aspect` persistant (`syncAspect`) : les curseurs Tweakpane restent reliés après tout changement de preset ou de scène.
  - Bornes de curseurs alignées sur les 7 presets (`siteDensity` jusqu'à `150 000` pour `dew = 120 000`, `contactAngle` jusqu'à `140°` pour `leafRain = 115°`, `dryTime` sans plafond bloquant pour `viscous`).
  - Machine à états explicite du bake (`à calculer`, `en cours`, `prêt`, `obsolète`, `échec`), bouton `Annuler le bake`, filtrage par `id` de révision des réponses tardives du worker, téléchargement désactivé hors état `prêt`, et correction 404 `/favicon.ico` dans `apps/studio/index.html`.
- **Recette Playwright (`tools/dist-check/test-studio-61a.mjs`) :** les 6 groupes de vérification passent (`presets`, `bindings` DOM + persistance réfraction, invalidation de masque pendant le bake, état `échec`, bake + mouvement caméra conservant `prêt` + changement de paramètre passant à `obsolète` + décodage `.dsweat`, changement d'empreinte pour deux GLB de même nom).

### Lot 6.1b — Fiabilité du givre (Three.js & Unreal)

- **Identité stable au raccord (6.1b.1) :** `TrackEvaluator` (`packages/format/src/evaluator.ts`) et `FDropSweatEvaluator` (`DropSweatEvaluator.h/.cpp`) maintiennent `wrapCount` / `stableCopySlot(c)` pour produire un indice dense `source` unique par copie active et invariant au franchissement du raccord de boucle, tout en préservant la parité bit à bit avec `tools/golden/sphere-sweat.eval.json` (`lastDir` et `cursor` inchangés).
- **Ancrage barycentrique & skinning (6.1b.2) :** `InstanceBuffers` (`anchorTri`, `anchorUV`), `FDropSweatFrame` (`AnchorTri`, `AnchorUV`) et `fillFromSim` (`DropSweatLive.ts`) transmettent le triangle et `(u, v)` de chaque goutte posée. `FrostHold` et `FDropSweatFrostHold` échantillonnent le seuil au point d'appui barycentrique (`seedAtAnchor` / `VertexSeeds`) et réévaluent position, normale et direction tangente sur la surface déformée à chaque image.
- **Dégel lisse sans saut (6.1b.3) :** `THAW_SECONDS = 0,3 s` : reprise immédiate si la piste vivante est restée proche (`≤ max(4r, 4 mm)`), sinon fondu sortant local de la copie gelée pendant que la piste vivante remonte en fondu entrant (ou fonte propre si la piste est terminée), dans le respect strict de `maxInstances` / `Capacity`.
- **Séparation des horloges (6.1b.4) :** `DropSweatPlayer.seek()` / `UDropSweatComponent::Seek()` réinitialisent l'évaluateur et `FrostHold` sans émettre d'impacts ; `DropSweatPlayer.syncTime()` synchronise le Studio en mode fichier sans réinitialiser le givre ; la pause préserve les gouttes gelées.

### Lot 6.1c — Partage de base de givre, orientations multiples et préparation hors activation

- **Découpage base / orientation :** `frostGeometryBase` + `frostSeedFromBase` (`packages/core/src/mesh/frost.ts`) et `DropSweatFrost::ComputeBase` + `ComputeSeedsFromBase` (`DropSweatFrost.h/.cpp`) isolent soudure, Dijkstra et bruit de la direction du ciel `up`.
- **Partage & isolation :**
  - Three.js : cache `WeakMap<DsweatFile, SharedFrostCache>` partagé entre toutes les instances d'un même fichier ; `ensureUniqueFrostGeometry()` clone superficiellement la `BufferGeometry` (buffers de positions/UV/indices partagés par référence, seul `dsFrost` isolé) quand deux instances d'orientations distinctes partagent le même maillage ; `prepareFrost()` / `prepareFrostSync()` / `refreshFrostOrientation()` sur `DropSweatPlayer` et `DropSweatLive`.
  - Unreal : `UDropSweatAsset::GetOrBuildFrostBase()` (protégé par mutex, partagé entre toutes les instances) ; `ComputeFrostUpInFileSpace()` calcule `Up` depuis la rotation monde du support ; `UDropSweatComponent::PrepareFrost()` / `bPrewarmFrost` / `RefreshFrostOrientation()` calculent seuils et rastérisation UV en tâche de fond `UE::Tasks::Launch` avec compteur de génération anti-obsolescence, ne laissant sur le fil de jeu que la création de `UTexture2D`.
- **Mesure 1 vs 50 instances sur la plante (`plant-leafrain.dsweat`, 7 797 sommets / 15 534 triangles, Node/Three.js) :**
  - 1re préparation à froid (construction de la `FrostBase` partagée) : **`368,31 ms`** (une seule fois par fichier).
  - 49 instances supplémentaires d'orientations distinctes : **`6,95 ms` au total** = **`0,142 ms / instance`**.
  - Surcoût d'activation préparée (`frost 0 → 0,6`) : **`+1,37 ms / instance`** (`≤ 2 ms`).

### Matrice d'état par vérification (Jalon 6.1)

| Vérification | Statut | Détail |
| --- | --- | --- |
| `pnpm typecheck` | **réussi** | 0 erreur sur l'ensemble du workspace |
| `pnpm test` (Vitest) | **réussi** | **90/90 tests verts** (19 fichiers, incluant `apps/studio/test/bakeState.test.ts`, 7 tests `frost.test.ts` 6.1b/6.1c, `golden` et `sim-wasm`) |
| `node tools/dist-check/test-studio-61a.mjs` (Playwright Studio) | **réussi** | 6/6 groupes 6.1a verts, 0 erreur console/réseau |
| `node tools/dist-check/run-web.mjs` (WebGPU + WebGL2 isolé) | **réussi** | `firstFrostMs` = `3,6 ms` (WebGPU) / `6,3 ms` (WebGL2), `0` erreur, `WEB-D1` vérifié visuellement sur `06_frost_overview.png` |
| `unreal/build.ps1 -Build -Test` | **réussi** | **18/18 tests UE verts** (dont `DropSweat.Frost.SeedParity`, `DropSweat.Frost.Hold`, `DropSweat.Frost.SkinnedAndWrap`, `DropSweat.Evaluator.Parity`, `DropSweat.Skinning.Engine`) |
| `unreal/build.ps1 -Package -Witness -Config Shipping` | **réussi** | `firstFrostMs = 0,75 ms` (3 supports), `maxSkeletonLagCm = 0,5695 cm` (`8 776` vérifications, `frozenLagInvalid = 0`), `midIntensity`/`midFrost`/`midLoopTime` actifs, captures `01`/`02`/`03`/`06`/`07` validées visuellement |
| Non-régression `tools/golden/` et format `.dsweat` v1 | **réussi** | Aucun fichier de `tools/golden/` modifié, parité bit à bit conservée |



## 2026-12-14 — Jalon 6.2 : débit de pluie, éclaboussures physiques et bilan d'eau

Demande : exécuter le jalon 6.2 (`PLAN.md` §14.4, lots 6.2a, 6.2b, 6.2c, 6.2d) sur les deux moteurs du solveur (TS `DropSim` et Rust/WASM `WasmDropSim`), sans casser le format `.dsweat` v1 ni relever silencieusement les débits des presets (`lightRain = 10`, `storm = 60`, `leafRain = 14` mm/h conservés).

### Banc physique reproductible (`pnpm validate:physics` — `tools/validate-physics.ts`)

Un banc local autonome exécute les cas 6.2a, 6.2b et 6.2c sur `DropSim` (TS) et `WasmDropSim` (Rust/WASM) et vérifie la parité exacte TS/WASM :

| Cas | Avant 6.2 (sur `f247484`) | Après 6.2 (TS & WASM identiques) | Statut |
| --- | --- | --- | --- |
| **6.2a** `lightRain` (10 mm/h, 64 graines × 120 ticks) | `12,008 mm/h` (`+20,08 %`) | **`9,938 mm/h` (`-0,62 %`)** | **réussi** (`≤ ±3 %`) |
| **6.2a** `storm` (60 mm/h, 64 graines × 120 ticks) | `74,795 mm/h` (`+24,66 %`) | **`59,904 mm/h` (`-0,16 %`)** | **réussi** (`≤ ±3 %`) |
| **6.2a** `leafRain` (14 mm/h, 64 graines × 120 ticks) | `17,112 mm/h` (`+22,23 %`) | **`13,964 mm/h` (`-0,26 %`)** | **réussi** (`≤ ±3 %`) |
| **6.2a** rayon fixe 1,0 mm (20 mm/h, témoin sans Jensen) | `19,996 mm/h` (`-0,02 %`) | **`19,996 mm/h` (`-0,02 %`)** | **réussi** |
| **6.2a** support incliné 45° (pluie verticale 30 mm/h) | `37,397 mm/h` (`+24,66 %`) | **`29,951 mm/h` (`-0,16 %`)** | **réussi** |
| **6.2a** faible débit long (0,5 mm/h sur 60 s, 4 graines) | `0,6151 mm/h` (`+23,02 %`) | **`0,4915 mm/h` (`-1,70 %`)** | **réussi** |
| **6.2a** masque nul (`storm`) | `0 m³` | **`0 m³`** | **réussi** |
| **6.2b** éclaboussures `1×1` vs `4×4` / `4×4-alt` / `32×32` / `32×32-alt` | `1×1 = 48,43 / 112,10 mm` vs `32×32 = 1,44 / 3,41 mm` (**écart 97,16 % / 97,07 %**) | **`6,0615 / 9,1554 mm` sur les 5 maillages** (`med = 0,00 %`, `p95 = 0,00 %`, `164` naissances et `102` vivants à +120 ticks identiques) | **réussi** |
| **6.2b** bord libre (`freeEdge`), pli 90° (`fold90`), feuille mince (`thinLeaf`) | non borné en mètres | `wrongSide = 0`, `shellJumps = 0`, `relErr ≤ 1,12e-14` sur les 3 géométries | **réussi** |
| **6.2c** impacts sans satellite (`splashBeads=0, evap=0`) | `1,74e-6 m³` imputés à `evaporated` (`impactRemainder = 0`) | `evap = 0`, **`impactRemainder = 1,74e-6 m³`**, `relErr = 2,67e-13` | **réussi** |
| **6.2c** détachement plafond (`detachFraction = 0,999999`) | perte de reliquat `relErr = 1,00e-6` (TS) / `7,79e-7` (WASM) | **`relErr = 0` (spawn direct) / `1,02e-14` (croissance)**, `detached = 1 / 17` | **réussi** |
| **6.2c** bilan tick par tick (stock nul, sueur 2 400 ticks, storm, both, `maxDrops=32`) | `< 1e-9` sauf détachement et attribution | **`0` (stock nul) et `≤ 5,10e-13`** sur tous les cas | **réussi** |
| Parité TS/WASM globale du banc (41 contrôles) | 0 écart | **EXACTE (0 écart)** | **réussi** |

### Détail des corrections (TS `packages/core/src/sim/sim.ts` & Rust `crates/drop-sweat-sim/src/sim.rs`)

- **6.2a — Débit de pluie exact (`emit`) :** remplacement de l'estimation biaisée `rm³` (inégalité de Jensen) par l'espérance exacte pour `r ~ U[a, b]` : `E[V] = (π / 3) · (a³ + a²b + ab² + b³)`, évaluée dans le même ordre flottant en TS et Rust. Ajout du compteur `stats.rejectedRain` lors d'un refus par saturation de capacité.
- **6.2b — Éclaboussures en mètres (`walkSplash` + `land`) :** remplacement du décalage barycentrique `±0,15` par une marche géodésique surfacique en mètres (`walkSplash`, jusqu'à 64 traversées de triangles contigus) à partir d'une base tangente canonique `(t1, t2)` déduite de la seule normale de face (indépendante de la numérotation des sommets et de l'orientation des diagonales). Sur bord libre, la gouttelette sort proprement (`ledger.exited`) ; sur pli marqué (`edgeCos <= 0.3`), la marche s'arrête à l'intérieur de la face d'impact sans jamais déclencher de détachement secondaire ni de saut de coque.
- **6.2c — Bilan de volume et attribution (`detach`, `land`, `cleanup`, `ffi.rs`) :**
  - `VolumeLedger` sépare désormais `evaporated` (évaporation physique dans `grow()`), `culled` (suppressions numériques sous `volMin` dans `cleanup()`) et `impactRemainder` (reste d'impact non réparti en satellites dans `land()`). La FFI WASM (`ds_counters`) passe de 12 à 15 flottants (`packages/sim-wasm/src/index.ts`, `crates/drop-sweat-sim/src/ffi.rs`).
  - Dans `detach()`, lorsque `fraction < 1` mais que le reliquat `vol[i] - fv < 2 * volMin`, le volume complet `vol[i]` est transféré dans l'arc `arcVol[ai]` **avant** `onArcStart` et la goutte mère est marquée morte (`DEAD`), éliminant la fuite mesurée à `detachFraction = 0,999999`.
- **Correction de test révélée par les nouvelles références (`packages/three/test/player.test.ts:51`) :** le test sur 3 tours bouclait jusqu'à `k <= 3 * L + 1` (pour contrôler le 3e raccord) mais comptait aussi les impacts du tick `3 * L + 1` (1er tick du 4e tour), qui coïncidait désormais avec l'arc `id=28933` atterrissant à `te mod L = 1`. Comptage borné à `k <= 3 * L`.

### Lot 6.2d — Explication des différences et nouvelles références locales

1. **Parité TS/WASM avant mise à jour des références :** `pnpm build:wasm` (`drop_sweat_sim.wasm`, `132,7 Ko`) ; tous les contrôles pas à pas, écouteurs, bakes et le nouveau test ciblé `plante (leafRain)` (`packages/sim-wasm/test/parity.test.ts`) sont identiques au bit près entre TS et Rust/WASM.
2. **Impact sur les 5 cas golden (`tools/golden/hashes.json`) :**
   - `sphere-sweat` (`fdcd11f0`), `sphere-condensation` (`777ca1c0`), `sphere-viscous` (`5496644b`) : **strictement inchangés** (preuve que 6.2a n'affecte pas les cas sans pluie et que 6.2b/6.2c ne perturbent pas les cas sans impact ni reliquat dégénéré).
   - `wall-lightRain` (`f3266fff` → `714da6d7`) et `wall-storm` (`7c8bd365` → `3db68176`) : évolution attendue due au seul débit exact 6.2a (`E[r³]`).
3. **Régénération groupée, reproductibilité et plante :**
   - `pnpm golden` : `sphere-sweat.dsweat` (`1 817 044` octets, `6 958` pistes, `91 521` clés, `129` arcs, SHA-256 `f9f938550450e1fe…`), `sphere-sweat.eval.json` (`a303425ea6e53cae…`), `sphere-sweat-mask.dsweat` (`1 488 328` octets, masque 64², `f1042687e0315f0a…`). Différence expliquée par 6.2b (impacts de la sphère sur le sol). Reproductibilité isolée vérifiée **octet pour octet** (3/3 `true`).
   - `pnpm plant` : `tools/plant/out/plant-leafrain.dsweat` (`5 963 856` octets, `4 151` pistes, `63 147` clés, `78` arcs, boucle approx 20,0 s ; évolution expliquée par 6.2a `leafRain` et 6.2b sur feuilles).
   - **Compatibilité v1 archivée (`tools/archive/0befc0b/`) :** les 5 fichiers v1 archivés (`sphere-sweat`, `sphere-sweat-mask`, `plant-leafrain`, `ledge-storm`, `character-sweat`) ainsi que les 3 nouveaux fichiers se décodent et s'évaluent tous proprement (`version = 1`, instances vivantes non nulles à mi-boucle).

### Matrice d'état par vérification (Jalon 6.2)

| Vérification | Statut | Détail |
| --- | --- | --- |
| `pnpm build:wasm` | **réussi** | `packages/sim-wasm/wasm/drop_sweat_sim.wasm` (132,7 Ko, 0 avertissement) |
| `pnpm typecheck` | **réussi** | 0 erreur sur l'ensemble du workspace |
| `pnpm test` (Vitest) | **réussi** | **94/94 tests verts** (19 fichiers, incluant 6.2a/6.2b/6.2c dans `sim.test.ts` et `plante (leafRain)` dans `parity.test.ts`) |
| `pnpm validate:physics` | **réussi** | **41/41 contrôles verts**, parité TS/WASM **EXACTE (0 écart)** |
| Reproductibilité isolée `pnpm golden` + lecture archives v1 `0befc0b` | **réussi** | 3/3 fichiers golden identiques à l'octet ; 5/5 archives v1 + 3/3 nouveaux fichiers décodés et évalués |
| `unreal/build.ps1 -Build -Content -Test` | **réussi** | **18/18 tests UE verts** sur les nouvelles références (`DropSweat.Format.ReadGolden`, `DropSweat.Evaluator.Parity`, `DropSweat.Import.Mask`, `DropSweat.Frost.*`, `DropSweat.Skinning.*`, `DropSweat.Niagara.*`, `DropSweat.Lod`) |

## 2026-12-16 — Feuille de route 6.3 à 6.7 révisée en lots guidés

Demande : améliorer la feuille de route pour qu'un autre agent puisse coder la suite en étant guidé. Aucun code d'application modifié. `PLAN.md` §14 reste le contrat ; les fiches de lots sont dans `docs/etape6/`, l'entrée pour les agents dans `AGENTS.md`.

### Constats qui ont changé le plan

1. **Cible identifiée (lecture seule).** Raider est Kerguéhennec Raider. Version jouée : `H:\Unreal_Engine\Kerguehennec_Raider_Unifiee_V15`, Unreal 5.8. Copie de travail : `H:\Unreal_Engine_5.9_workfiles_sync\Poject_Ninjafluid\RaiderIntegration`, Unreal 5.9, avec directeur météo, abri, humidité de la robe en 4 zones et 171 emplacements de pierre mouillée.
2. **Taille des gouttes à la caméra du jeu (calcul, 2560 × 1440, champ de base 90°).** Goutte de 3 mm : 6,4 px à 0,6 m, 4,5 px à 1,1 m, 2,4 px à 2 m, 1,2 px à 3,5 m (distance normale), 0,5 px à 6,5 m. Les gouttes sous 1,5 px s'effacent, et le niveau 2 commence à 0,5 px/mm. À la distance normale, seuls le mouillé et les traînées se voient. À confirmer en jeu (lot 6.3c).
3. **Ressources périmées.** `ledge-storm.dsweat` (10 décembre) et `tools/character/out/*.dsweat` (9 décembre) datent d'avant 6.2. Le contenu Unreal du 14 décembre et `unreal/Packaged` en découlent.
4. **Banc Unreal incomplet.** `UpdateMaterials()` est hors de `GetStatEvalMs()` et de `GetStatUpdateMs()`. Les coûts publiés les 11 et 14 décembre ne l'incluent pas. La phase « off » passe au niveau 2 et garde le shader d'humidité : son coût GPU n'a jamais été isolé.
5. **Temps GPU dans Chrome sans fenêtre (RTX 4080, WebGPU).** Passe d'essai en 2560 × 1440 : 0,086 / 0,330 / 1,309 ms pour 1 / 4 / 16 dessins, stables à environ 0,001 ms. `EXT_disjoint_timer_query_webgl2` est exposé en WebGL2, sans mesure faite.
6. **Moteur déplacé.** Unreal 5.9 n'existe plus que dans `H:\Unreal_Engine_5.8\UE_5.9`.

### Détachements mesurés dans les boucles

Chaque arc est associé à la piste présente au même tick, à moins de 6 mm. Scripts jetables, non conservés ; l'outil est à écrire en 6.4d.

| Boucle | Arcs | Lancés par-dessus un bord | Pendants avec reliquat | Autres |
| --- | --- | --- | --- | --- |
| `plant-leafrain` | 78 | 75 | 0 | 3 |
| `ledge-storm` (avant 6.2) | 125 | 91 | 6 | 28 |
| `character-sweat`, 60 s (avant 6.2) | 1 081 | 1 | 1 078 | 2 |

Essais de réglages de `leafRain`, en mémoire, boucle de 20 s :

| Réglage | Arcs | Pendants avec reliquat | Rayon médian |
| --- | --- | --- | --- |
| actuel | 78 | 0 | – |
| `edgeEscapeSpeed` 0,5 | 13 | 0 | – |
| `edgeEscapeSpeed` 1 | 2 | 2 | 2,6 mm |
| `edgeEscapeSpeed` 1 et `hangRadius` 1,9 | 17 | 16 | 2,17 mm |
| `edgeAngle` 120 | 57 | 4 | 2,54 mm |

Point ouvert : ces gouttes se détachent presque dès leur arrivée à la pointe (durée médiane sans glissement nulle).

### Contrôles

| Contrôle | Résultat | Détail |
| --- | --- | --- |
| Liens et ancres de `PLAN.md`, `AGENTS.md` et `docs/etape6/` | réussi | 0 lien cassé |
| Noms de code cités dans les fiches | réussi | 38 noms cherchés dans le dépôt ; seul `bWetMapAtLod2` est absent, c'est une propriété à créer |
| Formules de 6.4 (caustique, bord, absorption, col, buée) | non mesuré | points de départ, jamais rendus |
| Exportation GLB depuis Raider, copie du projet | non mesuré | API `UGLTFExporter` lue dans les sources, rien exécuté |

## 2026-12-16 — Lot 6.3a : ressources à jour et chronomètre complet

Fait : ressources régénérées après 6.2 (rebord, personnage et ses variantes masque, animation et UV), ancien état archivé dans `tools/archive/8c83e02/` (14 fichiers et `MANIFEST.json` avec SHA-256). Le composant Unreal mesure maintenant `UpdateMaterials()` à chaque appel (`StatMaterialMs`, `GetStatMaterialMs()`), et le banc l'ajoute au total « composant ». Contenu Unreal réimporté, banc refait, tableau du README du plugin complété.

Constaté :

- **Rebord.** 3 065 → 2 545 pistes (−17 %), 20 996 → 16 594 clés, 125 → 104 arcs (14 → 12 posés), 5 197 104 → 5 112 764 octets. La somme des r³ des premières clés baisse de 21,4 % (13 893,7 → 10 924 mm³), pour −19,8 % attendus par le retrait du biais de +24,66 % sur le débit. `maxConcurrent` 861 → 873. SHA-256 `187ca83b8153…`.
- **Personnage.** Mêmes 32 372 pistes et mêmes identifiants, mêmes 1 081 arcs, aucun posé. Clés 1 383 842 → 1 388 015 (+4 173) : 1 609 pistes finissent plus tard, 1 673 ont plus de clés, aucune n'en a moins. `maxConcurrent` 3 066 → 3 071. La cause n'est pas 6.2 (ni pluie, ni pose, et avec `detachFraction` 0,8 le reliquat ne passe jamais sous 2·volMin) : c'est la transition d'absorption des fusions (`baba60e`, 10 décembre), qui ajoute deux clés et repousse `t1` sur les pistes absorbées. L'ancien fichier datait du 9 décembre. Les variantes suivent le même schéma (masque 887 660 → 890 035 clés, animation 1 365 354 → 1 369 649). SHA-256 : base `d727336eef17…`, masque `5c0b9d7bbef4…`, animation `6ac0e9605091…`, UV `77c279444994…`. Les GLB sont identiques à l'archive.
- **Régénération en parallèle.** Le premier lancement groupé a perdu `pnpm character` (course sur le dossier temporaire). Relancé seul. Effet de bord : le rapport d'alignement de `--anim` a été calculé contre l'ancien `character-sweat.dsweat` ; le fichier animé lui-même ne dépend pas de la base.
- **Test d'abord.** `DropSweat.Perf.MaterialTimer` n'a pas été exécuté seul avant l'implémentation : sans `GetStatMaterialMs()`, il ne compilait pas.
- **Banc.** Le premier passage a été perturbé (fil de rendu de 20 à 40 ms, maxima de 3 à 6 ms, GPU moyen jusqu'à 10 ms) : seul le second sert de référence. Le rebord (0,088 ms) et la surface statique à 0,3 (0,103 ms) sont plus lents qu'au 11 décembre (0,024 et 0,069 à 0,080 ms) d'un écart bien plus grand que les matériaux (9 à 11 µs). Cause non établie ; le p95 du rebord (0,316 ms) indique des pointes.
- Les matériaux tournent aussi gouttes cachées (niveau 2) : composant à 7–30 µs en phase « off ».

Banc, `-NoTrace`, 2 000 images par phase, ms. Composant = évaluation + instances + matériaux + poussée Niagara.

| Scène | Passage | Gouttes | Composant (moyenne) | Médiane | p95 | Matériaux | Fil de jeu on / off | GPU médian on / off |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| rebord | 1 (perturbé) | 829 | 0,177 | 0,082 | 0,611 | 0,017 | 2,73 / 2,37 | 3,081 / 2,938 |
| rebord | 2 | 827 | 0,088 | 0,045 | 0,316 | 0,011 | 1,99 / 1,38 | 2,932 / 2,773 |
| statique 0,3 | 1 (perturbé) | 1 507 | 0,282 | 0,157 | 0,935 | 0,014 | 2,66 / 1,40 | 2,892 / 5,352 |
| statique 0,3 | 2 | 1 521 | 0,103 | 0,083 | 0,203 | 0,009 | 1,56 / 1,37 | 2,603 / 2,427 |
| statique 1 | 1 (perturbé) | 2 989 | 0,266 | 0,244 | 0,497 | 0,010 | 1,94 / 1,65 | 5,475 / 5,232 |
| statique 1 | 2 | 2 999 | 0,207 | 0,188 | 0,433 | 0,009 | 1,65 / 1,28 | 2,651 / 2,415 |
| statique 0,3 Niagara | 1 | 1 465 | 0,207 | 0,174 | 0,394 | 0,008 (poussée 0,175) | 1,88 / 1,73 | 2,529 / 2,418 |
| statique 0,3 Niagara | 2 | 1 528 | 0,190 | 0,165 | 0,308 | 0,007 (poussée 0,161) | 1,80 / 1,49 | 2,523 / 2,302 |
| personnage | 1 (perturbé) | 2 994 | 0,975 | 0,680 | 2,448 | 0,013 | 2,99 / 2,78 | 2,609 / 2,399 |
| personnage | 2 | 2 999 | 0,569 | 0,554 | 0,726 | 0,009 | 2,00 / 1,32 | 2,557 / 2,334 |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm typecheck` | réussi | — |
| `pnpm test` | réussi | 94/94 |
| `unreal/build.ps1 -Build -Content -Test` | réussi | 19/19 tests UE, dont `DropSweat.Perf.MaterialTimer` (18 avant) |
| Captures `ledge` | réussi, regardées | `tools/shots/out/ue35/ue-a.png`, `ue-b.png`, `ue-anim.png` : 845 / 820 / 838 gouttes |
| Captures `character` | réussi, regardées | `ue36/ue-char-a.png`, `ue-char-b.png`, `ue-char-anim.png` : 3 046 / 2 998 gouttes, retard du squelette 0 cm |
| Captures `plant` | réussi, regardées | `ue56/ue-plant-a.png`, `ue-plant-b.png`, `ue-plant-anim.png` : 561 / 591 / 562 gouttes ; gouttes pendantes sombres sur fond noir, comme avant |
| Captures `map` | réussi, regardée | `ue36/ue-map-anim.png` : 1 238 gouttes |
| Budget statique 0,3 ms, 1 500 gouttes | réussi | 0,103 ms (passage 2) ; passage 1 perturbé à 0,282 |
| Budget squelettique 0,8 ms | réussi | 0,569 ms (passage 2) ; passage 1 perturbé à 0,975, non retenu |
| GPU des gouttes ≤ 0,5 ms en 1440p | réussi | 0,159 à 0,236 ms (médianes on − off, passage 2) |
| Coût des matériaux | mesuré | 0,007 à 0,017 ms par image |

Reste ouvert :

- `unreal/Packaged` n'a pas été reconstruit : la fiche ne le demande pas, 6.3g le rejoue.
- Le JSON témoin du banc n'a pas de champ `materialMs` (le total du composant l'inclut déjà).
- Le coût GPU du shader d'humidité au niveau 2 n'est toujours pas isolé.
- L'écart du rebord et de la surface statique avec le 11 décembre est à revoir en 6.3d, sur un poste calme.

## 2026-12-16 — Lot 6.3b : lier n'importe quel maillage, parcours complet

Fait : la liaison d'une boucle à un maillage ne demande plus de code. Trois accès passent par les mêmes fonctions (`DropSweatBindTools`, module `DropSweatEditor`) : le commandlet `-run=DropSweatBind` (`unreal/build.ps1 -Bind`), l'action **Lier à un maillage…** du Content Browser sur un asset DropSweat, et `-run=DropSweatBuild`, réécrit pour s'en servir. Les refus nomment le maillage, la boucle et la cause. `tools/dist-check/run-pipeline.mjs` joue tout le parcours sans fenêtre : Studio → liaison → captures Unreal → relecture Web, avec trois cas valides et trois erreurs volontaires.

Constaté :

- **Test d'abord.** `DropSweat.Binding.Errors` a échoué comme prévu : les messages ne nommaient ni le maillage ni la boucle. Il passe après correction de `DropSweatBindingBuilder::Build`. Le résidu affiché pour un refus est un minimum (recherche du plus proche voisin limitée à deux anneaux de cellules) : le message dit « d'au moins ».
- **Menu.** Générer le vrai menu `ContentBrowser.AssetContextMenu.DropSweatAsset` dans un test plante dans PluginBrowser, qui attend un Content Browser ouvert. Le test `DropSweat.Binding.Menu` vérifie donc que la section est étendue, puis joue la même fonction (`DropSweatEditorMenu::AddBindEntry`) dans un menu propre au test : entrée présente avec un asset sélectionné, absente avec deux. **Non vérifié** : le clic réel et la fenêtre de choix du maillage, faute d'éditeur avec fenêtre.
- **Interchange** range un glb statique importé par l'éditeur dans `<dossier>/<fichier>/StaticMeshes/`. Le commandlet prend le maillage dans le résultat de l'import. Le type (statique ou squelettique) se déduit des `skins` du glb, ou s'impose par `-MeshType`.
- **Capture d'une liaison quelconque.** Nouvelle option `-Shots -Binding /Game/…/DSB_X` : cadrage sur la sphère englobante, instants à 45 et 85 % de la boucle, clip `<maillage>_Anim` joué s'il existe. Les scènes existantes ne changent pas : rebord 845 / 820 / 838 gouttes, personnage 2 965 / 3 046 / 2 995, comme les passages précédents.
- **`-Content` rejoué** avec le commandlet réécrit : les sept liaisons de démonstration retrouvent les mêmes axes, signes, échelles et résidus nuls. Les ressources régénérées du plugin, produites par un code inchangé, ont été remises à leur état de `d5d68f6` pour ne pas alourdir le commit.
- **Consommateur Web** : nouveau point d'entrée `entry.ts`, avec `?pair=<glb>,<dsweat>` pour relire un couple quelconque. La scène témoin des jalons 6.0 et 6.1 (`run-web.mjs`) passe toujours, sans erreur, avec les mêmes nombres de gouttes.
- **Modèle décimé** fabriqué par `pnpm bake-cli:variant` (nouvel outil) : regroupement des sommets par cellules de 6 mm, 11 675 → 4 726 sommets. Le même outil retire `TEXCOORD_1` pour le cas « canal absent ».

Parcours (`node tools/dist-check/run-pipeline.mjs`, 19/19). Bakes du Studio : boucle de 10 s, 1 500 gouttes au plus, masque uniforme à 0,6 pour la sueur.

| Cas | Studio | Liaison Unreal | Captures Unreal | Web WebGPU / WebGL2 |
| --- | --- | --- | --- | --- |
| UV propres (rebord, `lightRain`) | 94 pistes, canal 0, 20 s de bake | statique, × 100, résidu 0,0000 mm, écart d'UV 0, 2 ex æquo | 80 / 78 / 79 gouttes | écart 0 mm, 79 gouttes |
| atlas régénéré (personnage aux UV repliées, sans UV1) | 1 128 pistes, atlas généré dans UV1, 29 s | squelettique, résidu 0,0000 mm, écart d'UV (canal 1) 0, 8 ex æquo | 722 / 712 / 722 | écart 0 mm, 722 gouttes, canal 1 |
| boucle animée (personnage, clip « sway ») | 1 188 pistes, 5 cycles du clip, 31 s | squelettique, résidu 0,0000 mm, 8 ex æquo, clip importé | 778 / 784 / 777 | écart 0 mm, 786 gouttes, clip suivi |

| Erreur volontaire | Refus | Message (début) |
| --- | --- | --- |
| mauvais modèle (boucle du rebord sur le personnage) | réussi | `SK_PipelineAtlas : aucune conversion de repère ne le fait coïncider avec le proxy de DS_clean (meilleur résidu d'au moins 1.7 mm, tolérance 0.5 mm)…` |
| canal d'UV absent | réussi | `SK_PipelineNoUV1 : la carte d'humidité de DS_atlas est bakée dans le canal d'UV 1, absent du maillage (1 canal(aux)) : importer le glb exporté avec l'atlas du bake…` |
| modèle décimé | réussi | `SM_PipelineDecimated : … meilleur résidu d'au moins 7.1 mm…` |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm typecheck` | réussi | — |
| `pnpm test` | réussi | 94/94 |
| `unreal/build.ps1 -Build -Test` | réussi | 21/21 tests UE (nouveaux : `DropSweat.Binding.Errors`, `DropSweat.Binding.Menu`) |
| `unreal/build.ps1 -Content` | réussi | 7 liaisons de démonstration, résidus nuls, 0 erreur |
| `node tools/dist-check/run-pipeline.mjs` | réussi | 19/19 ; rapport `tools/dist-check/out/pipeline/report.json` |
| `node tools/dist-check/run-web.mjs` | réussi | WebGPU et WebGL2, 0 erreur de console, de page ou de réseau |
| Captures regardées | réussi | `tools/shots/out/bind/` (gouttes posées, traînées du cas atlas continues des deux côtés du corps) ; `tools/dist-check/out/pipeline/web-*.png` |
| Action du Content Browser cliquée dans l'éditeur | non mesuré | éditeur sans fenêtre ; section et entrée vérifiées par le test |

Reste ouvert :

- Le cas « UV propres » sous `lightRain` pendant 10 s ne donne que 79 gouttes : suffisant pour vérifier la liaison, trop peu pour juger l'image.
- Le cas atlas est baké au repos, mais son glb exporté contient le clip « sway » : les deux moteurs le jouent, les gouttes suivent la peau. Pas de contrôle de l'écart au squelette sur ce cas (mesuré ailleurs : 0 cm sur le personnage de démonstration).
- `/Game/DropSweatPipeline` est ignoré par Git (`.gitignore`) : il se régénère par le parcours.

## 2026-12-16 — Lot 6.3c : essai dans une copie de Raider (vitre, appui, visage)

Fait : l'effet tourne dans le vrai jeu, sur une copie de `RaiderIntegration` (`unreal/target/Raider`, ignorée par Git), pilotée hors écran par le pont QA du jeu (`-DemoQA`) et un script Python en jeu (`tools/raider-trial/`). Trois supports sont posés à l'exécution, sans toucher la carte : vitrage du vantail F32 (fenêtre du rez-de-chaussée, face à la cour), appui de pierre de la même fenêtre découpé dans la façade, visage MetaHuman du personnage. La météo de Raider pilote les gouttes par un petit composant (`URaiderDropSweatWeather`), copié dans `docs/integration/raider/`. Captures avec et sans effet, taille des gouttes et coût mesurés.

Constaté :

- **Copie.** `Project` sans `Saved`, `Intermediate` ni `DerivedDataCache` : 12,58 Go, 11 807 fichiers. **Écart à la fiche** : DDC racine copié aussi (1,80 Go, 26 210 fichiers), puisque le lanceur du jeu s'en sert. Profils `UserData-Joueur` et `UserDataQA` copiés (27 Mo). L'original n'a jamais été ouvert ; aucun asset d'origine de la copie n'a été réenregistré (dates de la carte et du visage inchangées).
- **Témoin.** **Écart à la fiche** : les binaires copiés (build 60738873) ne correspondent pas au moteur installé `H:\Unreal_Engine_5.8\UE_5.9` (61469031), puisque celui du lanceur (`C:\Program Files\Epic Games\UE_5.9`) n'existe plus. La copie a donc été recompilée **sans** le plugin avant le témoin (`Build.bat KergDemoEditor`, réussi). Elle démarre et joue : carte chargée, personnage, robe simulée, météo claire. Lancement hors écran : arguments du lanceur sans OptiScaler, plus `-RenderOffscreen -unattended -nosound -DisablePlugins=FSR -RaiderNoDLSS5`, comme le banc de Raider.
- **Plugin installé** (sources et contenu, sans binaires) : il se charge, et l'image du lieu de départ reste celle du témoin (écart moyen 0,44 / 255, p99 3, bruit temporel).
- **Exports.** `GLTFExporter` appelé par un commandlet Python (`exporter.py`). Il écrit `(x, z, y) / 100` et l'import Interchange rend les coordonnées de l'asset d'origine : les porteurs se posent à la transformation de l'acteur d'origine, sans correction. Le vantail `SM_F32_Bas_G` (0,72 × 1,91 m) a deux primitives : menuiserie et verre. Le verre seul (`--prim 1`, 20 triangles, 10 carreaux, 1,14 m²) sert de porteur. L'appui est tiré de `SM_K57_chunk_0636_SansAnciensCadres` (7,3 × 3,3 m) par la boîte x 380 à 580, y 380 à 520, z 40 à 140 cm : bloc de 1,77 × 0,20 × 0,09 m, dessus à 1,16 m, 16 triangles. Nouvel outil `pnpm bake-cli:cut`. Le visage (`SKM_MHC_Spring_Youth_FaceMesh`, 5 048 triangles, 7 primitives) est exporté tel quel.
- **Bakes** (2048², Rust/WASM) : vitre `lightRain` 20 s, 15 893 pistes, atlas généré en UV1 (UV0 en mosaïque), 42 s ; appui `storm` 20 s, 17 132 pistes, atlas en UV1, 34 s ; visage `sweat` 60 s, 89 297 pistes, UV0, une seule coque, 130 s.
- **Liaisons** (`lier.ps1`, commandlet de 6.3b) : vitre et appui sur leur porteur importé, résidu max 0,0001 et 0,0003 mm ; visage **sur le maillage MetaHuman d'origine**, sans import, résidu max 0,0001 mm, 875 os, poids lus sur 3 789 sommets.
- **Vitrage de Raider.** `Vitrage_Clair` est **opaque** et le verre est un plan à une face tourné vers l'intérieur : depuis la cour, il est éliminé de dos, d'où la transparence. Le bake pose donc les gouttes côté intérieur, calottes vues de dos : rien à l'image (10 pixels changés). Porteur retourné (échelle Y −1, le plan étant à y = 0) : les gouttes apparaissent.
- **Abri.** `IsSheltered` trace 30 m à la verticale. Devant la fenêtre F32, il touche le cadre du vantail (départ au ras du verre), le porche à 30 cm, puis l'avant-toit à 5,5 m jusqu'à 60 cm devant la façade. Ciel libre à 110 cm devant la vitre et à 60 cm devant l'appui. Au premier passage, vitre et appui étaient « abrités », donc secs (0 goutte). Le raccord a reçu `ShelterProbeOffset`, réglé à ces distances pour l'essai.
- **Éclaircie.** `Intensity` suit la pluie : à 0, toutes les gouttes disparaissent d'un coup (0 instance dès la première capture, 4 s après l'arrêt). Rien ne finit de couler.
- **Personnage.** Sous la pluie, Raider joue une pose « main sur le front » qui couvre le haut du visage. À la caméra par défaut (3,5 m), le visage passe au niveau 2 : aucune goutte. À 1,1 m : 2 300 gouttes environ, grain sombre de 1 à 2 px, visible seulement sur l'image éclaircie. **Mains non testées** : elles sont sur le maillage du corps, pas sur celui du visage.
- **Porteur invisible.** Jamais dessiné, il n'est jamais suspendu (`bPauseWhenNotRendered` attend un premier rendu) : ses gouttes sont évaluées même hors champ, pour 0,01 à 0,02 ms chacune au niveau 2.
- **Porteur visible** : film d'eau translucide d'essai, créé dans la copie seulement (`materiau_film.py`, `MF_DropSweat_Wetness`, opacité Wet × 0,55, éclairage de surface par pixel). Sur l'appui, les traînées apparaissent enfin (847 taches contre 728). Sur la vitre, rien de plus. Ce matériau n'existe pas dans le plugin : l'adopter demanderait son équivalent TSL dans le même lot.
- **Antialiasing.** Dans ces lancements hors écran, l'antialiasing est TSR (`r.AntiAliasingMethod 4`) à 66,7 %, et DLSS n'est pas actif. L'audit de Raider parle de DLSS à 66,7 % : résolution interne identique, reconstruction différente.
- **GPU partagé.** Une autre séance mesurait un autre projet Unreal sur la même machine. Depuis la mesure de coût, le lanceur attend qu'aucun autre Unreal ne tourne. Un recouvrement partiel n'est pas exclu.

Taille des gouttes (2560 × 1440, comparée au calcul du guide § 8) :

| Distance | Support | Champ | px/mm | Gouttes | Taches à l'image |
| --- | --- | --- | --- | --- | --- |
| 0,6 m | appui (`storm`) | 85° | calcul 2,3 ; composant faux (1 397, caméra dans la sphère englobante) | 5 300 à 6 000, niveau 0 | diamètre médian 2,3 px, aire p90 38 px |
| 0,6 m | vitre (`lightRain`), porteur retourné | 85° | idem | 5 300 à 5 500, niveau 0 | 35 taches, diamètre médian 1,1 px |
| 1,1 m | visage (`sweat`) | 75° | 2,34 (composant) | 2 300, niveau 1 | grain diffus |
| 3,5 m | visage | 84° | 0,46 (composant ; calcul 0,4) | 0, niveau 2 | — |

Coût en jeu (2560 × 1440, TSR 66,7 %, pluie 0,7, 12 h 30, `t.MaxFPS 0`, 15 s de `csvprofile` par mesure, sans puis avec dans la même séance ; ms) :

| Vue | Gouttes | Image moy. (p95) | GPU moy. (p95) | Fil de jeu | Fil de rendu | GPU translucide |
| --- | --- | --- | --- | --- | --- | --- |
| audit (0, 10 500, 850), supports hors champ | 0 (niveau 2) | 9,07 (11,23) → 9,05 (10,36) | 8,28 (8,61) → 8,33 (8,66) | 5,55 → 5,57 | 8,80 → 8,88 | 0,21 → 0,21 |
| façade à 0,9 m, vitre et appui | 4 715 + 5 310 (niveau 0) | 8,50 (9,55) → 10,47 (13,08) | 6,53 (6,80) → 6,98 (7,22) | 5,31 → 6,25 | 7,59 → 8,22 | 0,17 → 0,29 |
| personnage à 1,1 m, visage | 1 641 (niveau 1) | 8,56 (9,58) → 8,97 (10,97) | 6,27 (6,54) → 6,43 (6,70) | 5,39 → 6,40 | 7,92 → 8,18 | 0,16 → 0,20 |

Surcoût : à peu près nul hors champ ; +0,45 ms de GPU et +0,94 ms de fil de jeu devant la façade (9 images au-dessus de 16,67 ms, contre 0) ; +0,16 ms de GPU et +1,0 ms de fil de jeu sur le visage. Le composant du visage annonce 0,70 ms de fil de jeu à lui seul, sans tâche de fond (support squelettique). Ceux de la façade annoncent 0,11 à 0,13 ms chacun, plus 0,5 ms de tâche de fond chacun. L'écart restant est à chercher en 6.3d.

Ce qui gêne le plus à l'image, par ordre (fixe l'ordre de 6.4) :

1. **Les gouttes n'accrochent pas la lumière.** Sous ciel couvert ou de nuit, elles réfractent un fond sombre et n'ont ni reflet du ciel ni point brillant. Vitre : presque invisibles. Pierre : anneaux sombres. Peau : grain sombre. → 6.4a d'abord.
2. **Sans porteur visible, il n'y a ni mouillé ni traînée.** Le jeu n'a pas d'équivalent des traînées, et le film d'essai les montre. → 6.4b : matériau de superposition ou film dans le plugin, dans les deux moteurs.
3. **À la distance de jeu (3,5 m), rien sur le personnage** : niveau 2 sans gouttes, et le matériau MetaHuman ne lit pas la carte d'humidité. → 6.4b, peau mouillée à distance.
4. **L'éclaircie efface tout d'un coup.** `Intensity` règle la présence, pas l'arrivée. Il manque une baisse d'émission qui laisse couler ce qui est déjà là. → raccord et composant, avant 6.6.
5. **Abri trop strict pour les façades** (tracé vertical, avant-toit) → raccord : tracé incliné par le vent, ou exposition partielle.
6. **Vitrages à une face vers l'intérieur** → option « retourner » au bake ou au porteur, et note dans le guide (fait).

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Copie et témoin sans plugin | réussi | après recompilation, la carte charge et le jeu tourne ; `tools/raider-trial/out/temoin/` |
| Plugin installé, relance | réussi | image identique au témoin (écart moyen 0,44 / 255) |
| Exports glb (vantail, façade, visage) | réussi | `GLTFExporter`, 29 Ko / 569 Ko / 1,9 Mo |
| Liaisons | réussi | trois, résidus ≤ 0,0003 mm |
| Captures avec / sans, regardées | réussi | vitre, appui, visage à 1,1 m et 3,5 m ; orage, éclaircie, nuit ; porteur invisible et visible ; `tools/raider-trial/out/captures-*`, `vitre-2` |
| Surcoût GPU et fil de jeu | réussi | trois paires ci-dessus ; `tools/raider-trial/out/perf-1/profil.json` |
| `pnpm typecheck`, `pnpm test` | réussi | 94/94 |
| Tests UE du plugin | non relancés | plugin inchangé dans ce lot |
| Mains du personnage | non testé | sur le maillage du corps ; repli prévu par la fiche |
| DLSS réel, HDR, nuit comparée pixel à pixel | non mesuré | lancements hors écran en TSR ; éclairs et exposition automatique entre deux captures de nuit |

Reste ouvert :

- La mesure de coût de la vitre date d'avant le retournement du porteur : même nombre de gouttes, calottes alors vues de dos.
- Les paires ont été prises sans puis avec, dans une seule séance et sans alternance. L'ordre peut biaiser l'écart de quelques centièmes de ms (bruit observé sur la vue de l'audit : 0,05 ms de GPU).
- `GetStatPxPerMm` est faux quand la caméra est dans la sphère englobante. À corriger avec 6.4 ou 6.3d.
- Le matériau de film et le raccord ne vivent que dans la copie et dans `docs/integration/raider/`. Rien n'est livré au jeu.

## 2026-12-16 — Lot 6.3d : banc de charge Unreal et rapport commun

Fait : nouveau mode de jeu `ADropSweatLoadMode` (`DropSweatLoadMode.{h,cpp}`), lancé par `unreal/build.ps1 -Load plant|character|mixed -Count …`. Il pose n plantes, n personnages ou la scène `mixed` de Raider, puis alterne trois états dans le même processus : `full`, `nodrops` (`ForcedLod = 2`) et `bare` (composants retirés, matériau sec). Chaque palier fait 300 images de chauffe, puis trois paires de 2 000 images relevées par état, plus 60 images ignorées à chaque bascule. La caméra suit un travelling fonction du numéro d'image, au pas fixe de 1/60 s, hors écran en 2560 × 1440. Le CSV est écrit à la fin. Rapport commun Unreal / Web : `tools/bench/load-report.mjs`, testé d'abord (`load-report.test.ts`, 10 cas). Matériaux secs du banc générés par `-Content` dans `/Game/DropSweatDemo/Bench` : hôte, peau et feuille identiques à la démonstration, sans `MF_DropSweat_Wetness`.

Constaté :

- **Écart à la fiche, matériaux secs.** La démonstration n'avait aucun matériau sans `MF_DropSweat_Wetness`. Le commandlet de contenu en crée trois (`M_Bench_HostDry`, `MI_Bench_SkinDry`, `M_Bench_LeafDry`). `FillDemoHostMaterial` et `FillLeafMaterial` prennent un drapeau `bDry`. Le rendu du plugin ne change pas : rien à porter en TSL.
- **Effectifs.** Plantes : 30 % proches (niveau 0), 40 % moyennes, 30 % hors champ, soit 15 / 20 / 15 à 50. Personnages : 20 % proches, 40 % intermédiaires, 40 % éloignés, soit 2 / 4 / 4 à 10. `mixed` : deux rebords proches au niveau 0 et un personnage à 1,1 m (niveau 1), comme la vitre, l'appui et le visage de 6.3c. Boucles décalées par `Seek(i × T / n)`, animations décalées de même.
- **Supports hors champ.** Un support jamais dessiné n'est jamais suspendu (6.3c). Chaque passage commence donc par 10 images caméra retournée, dans les images ignorées. À 50 plantes, les 15 plantes hors champ sont bien en pause pendant toute la mesure.
- **Écart du fil de jeu.** À 50 plantes, le fil de jeu prend +1,76 ms en moyenne (full − bare), alors que le composant n'annonce que 0,55 ms. Relevé Insights d'un passage (`load-plant-50-DropSweatLoad_*.csv`, statistiques par région, toutes files confondues) :
  - `SendAllEndOfFrameUpdates` passe de 0,02 à 0,54 ms par image, dont `FISMCInstanceDataSceneProxy_Update` 0,37 ms : c'est la mise à jour des ISM en fin d'image, sur le fil de jeu, hors des chronomètres du composant ;
  - `WaitForTasks` +0,8 ms ;
  - côté rendu, `GPUScene Upload Instances Task` +1,6 ms et `SceneCulling_Post_UpdateInstances` +0,56 ms ;
  - la tâche de fond (`DropSweat_EvalTracks`) occupe 5,8 ms de fils de travail par image pour 50 plantes.

  Les temps de files simultanées ne sont pas additionnés.
- **Personnages.** Pas de tâche de fond sur un support squelettique : tout le coût reste sur le fil de jeu. À 10 personnages, le composant prend 3,0 ms en moyenne (3,6 ms au p95), presque entièrement sur les 6 personnages aux niveaux 0 et 1. Les 4 éloignés, au niveau 2, coûtent moins de 0,01 ms à eux quatre.
- **GPU partagé.** Premiers passages des plantes pollués : l'autre séance lançait des `UnrealEditor-Cmd` pendant mes passages. Elle a libéré une fenêtre, puis la série complète a été relancée. Malgré cela, 4 paliers sur 7 gardent des passages perturbés : des blocs de 1 à 8 s où le temps GPU et celui de l'image doublent ensemble. Un relevé `nvidia-smi pmon` a montré ensuite l'économiseur d'écran 3D de Windows (`ssText3d.scr`) en train de dessiner, et un `v7_hero.exe` passager. Le lien n'est pas prouvé pour chaque bloc. `-Load` maintient désormais l'affichage pendant la série (`SetThreadExecutionState`) et prévient si un économiseur tourne. Le rapport liste les passages perturbés : plus de 5 % des images au-dessus de 1,5 fois la médiane GPU du passage.
- **Fil de rendu.** `GRenderThreadTime` suit la durée de l'image à 0,01 ms près : il compte l'attente. Il n'est pas interprété.
- **Pics.** Le maximum du fil de jeu vaut 19 à 24 ms dans **tous** les états, `bare` compris, et ne dépasse jamais 33 ms. Ce pic ne vient pas de l'effet ; sa cause n'est pas cherchée. Aucun palier n'a planté.

Charge Unreal (2560 × 1440, TSR, pas fixe 1/60 s, `r.VSync=0`, `t.MaxFPS=0`, trois paires ; écarts en ms : moyenne des paires [min ; max]) :

| Scène | Effectif | Gouttes (full) | Composant p95 | Δ fil de jeu p95, full − bare | Seuil | Verdict | Δ GPU gouttes (full − nodrops) | Δ GPU humidité (nodrops − bare) | Passages perturbés |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plant | 1 | 564 | 0,076 | +0,210 [0,175 ; 0,235] | 1 | réussi | +0,241 [0,054 ; 0,502] indéterminé | +0,186 [0,164 ; 0,231] mesuré | 3 / 9 |
| plant | 10 | 2 593 | 0,201 | +0,410 [0,375 ; 0,444] | 1 | réussi | +0,151 [0,137 ; 0,163] mesuré | +0,185 [0,182 ; 0,186] mesuré | 0 / 9 |
| plant | 50 | 13 040 | 0,866 | +2,105 [1,752 ; 2,680] | 1 | **échoué** | indéterminé (médiane +1,3) | indéterminé | 4 / 9 |
| character | 1 | 2 985 | 0,729 | +0,724 [0,470 ; 0,909] | 1,5 | réussi | indéterminé | +0,239 [0,168 ; 0,381] mesuré | 4 / 9 |
| character | 2 | 4 488 | 1,559 | +1,447 [1,007 ; 2,160] | 1,5 | indéterminé | indéterminé | indéterminé | 4 / 9 |
| character | 10 | 11 965 | 3,622 | +3,832 [3,422 ; 4,302] | 1,5 | **échoué** | +0,530 [0,461 ; 0,623] mesuré | +0,215 [0,198 ; 0,226] mesuré | 0 / 9 |
| mixed (Raider) | 3 | 3 576 | 0,833 | +0,998 [0,789 ; 1,211] | 1,5 | réussi | +0,208 [0,202 ; 0,213] mesuré | +0,198 [0,195 ; 0,202] mesuré | 0 / 9 |

Seuils provisoires de la fiche : 1 ms pour les plantes, 1,5 ms pour les personnages. Appliqués à tous les paliers de la scène ; `mixed` prend celui des personnages, puisqu'il en contient un : choix de ce lot.

Image moyenne full / bare : 3,66 / 3,44 ms à 10 plantes, 5,20 / 3,87 ms à 10 personnages, 4,27 / 3,70 ms pour `mixed`.

Limites, d'après ces chiffres :

- **Plantes.** Environ 20 plantes (15 proches) tiennent sous 1 ms de fil de jeu, par interpolation entre 10 et 50, non mesurée.
- **Personnages.** 2 personnages proches ou intermédiaires atteignent déjà le seuil.
- **Ce qui limite.** Pour les personnages, l'évaluation squelettique sur le fil de jeu. Pour les plantes, la mise à jour des ISM en fin d'image, puis le GPU des gouttes. Pas d'optimisation dans ce lot (fiche).
- **Shader d'humidité.** 0,19 à 0,22 ms de GPU sur les paliers propres : plantes 10, personnages 10, `mixed`. Les supports y couvrent une grande part de l'image.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `load-report.test.ts` (centiles exacts, colonne vide, « indéterminé », passage perturbé) | réussi | 10/10 |
| `pnpm typecheck`, `pnpm test` | réussi | 104/104 |
| `unreal/build.ps1 -Build -Content -Test` | réussi | 21/21 ; matériaux secs, 0 erreur |
| Tableau 1, 10, 50 plantes ; 1, 2, 10 personnages ; `mixed` | réussi | `tools/bench/out/load-ue-6.3d.md` et `.json` |
| Coût GPU du shader d'humidité | réussi | 0,19 à 0,22 ms (paliers sans passage perturbé) |
| Relevé Insights d'un passage | réussi | 50 plantes, une paire ; `tools/bench/out/load-plant-50-*.csv` |
| GPU de 50 plantes, 1 et 2 personnages | non mesuré proprement | passages perturbés ; relance à faire, affichage maintenu et sans autre charge GPU |
| Charge Web (6.3e) | non mesuré | lot suivant ; le rapport lit déjà ses CSV |

Reste ouvert :

- Relancer `plant 50`, `character 1` et `character 2` quand le poste est calme : `unreal/build.ps1 -Load plant -Count 50`, puis `-Load character -Count 1,2`.
- Le banc `-Bench` (jalon 3.8) ouvre encore une fenêtre (`-windowed`) : à passer hors écran comme `-Load`.
- La mise à jour des ISM en fin d'image n'est comptée par aucun chronomètre du composant : `GetStat…` sous-estime le coût réel de 0,5 ms environ à 50 plantes.
- `-Content` réenregistre les assets suivis du plugin à l'identique (octets différents) : ils ont été rendus avant commit.

## 2026-12-16 — Lot 6.3e : banc de charge Web avec temps GPU

Fait : page de banc `load.html` / `src/load.ts` dans le consommateur isolé, pilotée par `tools/dist-check/run-load.mjs`. Elle reprend la scène, la disposition, la caméra fonction du numéro d'image et les trois états de 6.3d : `full`, `nodrops` (nouveau champ public `DropSweatPlayer.forceLod = 2`, comme `ForcedLod` d'Unreal) et `bare` (champ retiré, matériau sec). Le pilote sert `dist` sous `/sub/drop-sweat/` et lance Chrome sans fenêtre en 2560 × 1440. Il passe WebGPU puis WebGL2. Chaque palier fait deux passages, avec chauffe de 300 images puis 3 paires × 3 états × (60 ignorées + 2 000 relevées) :

- `cpu` : aucune requête de temps, aucune attente du GPU ;
- `gpu` : `trackTimestamp`, puis `resolveTimestampsAsync('render')` après chaque image.

Le CSV suit le format de 6.3d, avec la colonne `upload_bytes` en plus. `load-report.mjs` accepte cette colonne facultative et ajoute un tableau « Budgets du §11 » (Web : 0,5 ms statique, 2 ms animé, 0,5 ms GPU). Tests : `load-report.test.ts` (12 cas, dont 2 nouveaux) et `player.test.ts` (niveau imposé, champ vide masqué).

Constaté :

- **Compteurs de `renderer.info` faux hors de la boucle d'animation.** Three ne les remet à zéro que dans `setAnimationLoop`. Un banc qui enchaîne ses images lui-même voyait des appels de dessin cumulés (1 400 et plus) ou nuls. Correction : `info.autoReset = false` puis `info.reset()` avant chaque rendu.
- **Temps GPU WebGPU faux avec des gouttes (Three 0.187).** La réfraction des gouttes lit l'image déjà rendue (`viewportSharedTexture`). Pour copier l'image, `copyFramebufferToTexture` termine la passe puis la rouvre avec le même descripteur, donc les mêmes indices de requête. La reprise réécrit le début et la fin, et seul le dernier morceau (les gouttes) était compté. Premier pilote : `full` 0,08 ms, moins que `bare` (0,30 ms). Une sonde a isolé la cause : à matériau égal, la seule présence du champ divisait le temps par huit. Correction dans le banc seulement, sans toucher à Three : à la reprise, la passe n'écrit que la fin. La durée va donc du début de la première passe à la fin de la dernière, copie comprise. Après correction, l'ordre est cohérent : `full` > `nodrops` > `bare`. WebGL2 n'est pas touché : une seule requête `TIME_ELAPSED` encadre le rendu. Défaut à signaler en amont, non fait (aucun envoi extérieur).
- **Champ de gouttes vide (paquet).** Un `DropField` à 0 instance déclenchait encore la copie de l'image entière à chaque rendu : sonde 0,20 → 0,34 ms avec le seul champ vide. `DropField.commit` règle maintenant `visible = n > 0`. Ce n'est pas un changement de rendu : Unreal ne dessine rien non plus à 0 instance. Effet : la copie passe du coût de l'humidité à celui des gouttes, et un champ au niveau 2 ne coûte plus rien au GPU.
- **Pas de pause hors champ sur le Web.** Les 15 plantes hors champ sur 50 sont évaluées et dessinées (niveaux 0 et 1, `frustumCulled = false`). Sur Unreal, elles sont en pause. D'où 28 348 gouttes à 50 plantes contre 13 040 sur Unreal, et 5 669 contre 2 593 à 10.
- **Évaluation.** L'évaluation fait presque tout le coût du lecteur. Le reste de `update` vaut 0,01 à 0,16 ms. Ordre de grandeur sur WebGPU : 0,25 µs par goutte de plante, 0,48 µs par goutte de personnage, sur le fil principal (pas de tâche de fond Web).
- **Envoi.** 109 Mo/s à 50 plantes et 60 images/s (16 · 4 n octets par champ et par image).
- **GPU de WebGL2 inutilisable.** Médianes incohérentes : `bare` dépasse `full` à 1 plante (3,39 contre 2,64 ms) et à 2 personnages. Les écarts sont surtout « indéterminé ». Sous ANGLE / D3D11, `TIME_ELAPSED` ne mesure pas le seul travail de l'image. Les chiffres GPU de WebGL2 sont donnés pour mémoire, sans conclusion.
- **Passages perturbés.** Les états légers (`nodrops`, `bare`, moins de 1 ms de GPU) en ont presque partout, sans autre processus sur le GPU : le RTX 4080 change de fréquence à faible charge. Les écarts restent « mesuré » sur WebGPU dès 10 supports.
- **Gels.** Un gel de 50 à 140 ms par palier sur WebGPU en passage `cpu`. Sur WebGL2, 1 à 71 gels au-dessus de 50 ms : sans attente du GPU, la file de commandes de WebGL2 se remplit. Les p95 n'en dépendent pas.
- **GPU partagé, relances.** Relevé `nvidia-smi pmon` pendant toute la série. Deux processus ont faussé des passages GPU :
  - `v7_hero.exe` (banc d'une autre séance, jusqu'à 91 %) entre 13 h 47 et 13 h 49 ;
  - `vodka.exe` (application de l'utilisateur, jusqu'à 70 %) entre 14 h 12 et 14 h 24.

  Paliers relancés après coup : WebGPU 1 plante ; WebGL2 10 et 50 plantes, 1 personnage. Les trois autres séances avaient suspendu leurs rendus GPU. Pendant les relances, seules restaient l'interface T3 Code (moins de 10 %) et un `before.exe` d'environ 3 % pendant une minute.

Charge WebGPU (Chrome sans fenêtre, RTX 4080 / D3D12, 2560 × 1440, pas fixe 1/60 s, trois paires ; écarts en ms : moyenne des paires [min ; max]) :

| Scène | Effectif | Gouttes (full) | Lecteur p95 | Budget CPU | Verdict CPU | GPU des gouttes (full − nodrops) | Verdict GPU (0,5) | GPU humidité (nodrops − bare) | Médiane GPU full / nodrops / bare | Rendu CPU full / bare |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plant | 1 | 564 | +0,367 [0,300 ; 0,400] | 0,5 | réussi | +0,203 [0,110 ; 0,292] | réussi | +0,127 mesuré | 0,34 / 0,20 / 0,11 | 0,30 / 0,32 |
| plant | 10 | 5 669 | +2,200 [2,100 ; 2,300] | 0,5 | **échoué** | +0,981 [0,916 ; 1,065] | **échoué** | +0,305 mesuré | 1,87 / 0,84 / 0,50 | 0,44 / 0,25 |
| plant | 50 | 28 348 | +11,735 [11,305 ; 12,200] | 0,5 | **échoué** | +5,501 [5,485 ; 5,529] | **échoué** | +0,822 mesuré | 7,04 / 1,55 / 0,79 | 1,91 / 0,55 |
| character | 1 | 2 985 | +2,033 [1,700 ; 2,300] | 2 | indéterminé | +0,434 [0,343 ; 0,528] | indéterminé | +0,450 mesuré | 1,58 / 1,05 / 0,57 | 0,24 / 0,23 |
| character | 2 | 5 981 | +3,200 [3,200 ; 3,200] | 2 | **échoué** | +1,087 [1,028 ; 1,160] | **échoué** | +0,478 mesuré | 2,26 / 1,01 / 0,56 | 0,31 / 0,22 |
| character | 10 | 17 931 | +9,567 [9,500 ; 9,700] | 2 | **échoué** | +4,790 [4,590 ; 5,050] | **échoué** | +0,705 mesuré | 6,09 / 1,30 / 0,64 | 0,75 / 0,32 |
| mixed (Raider) | 3 | 4 663 | +3,233 [3,000 ; 3,400] | 2 | **échoué** | +0,803 [0,716 ; 0,916] | **échoué** | +0,473 mesuré | 1,91 / 1,06 / 0,64 | 0,40 / 0,25 |

Charge WebGL2 (même poste, ANGLE / D3D11) :

| Scène | Effectif | Gouttes (full) | Lecteur p95 | Budget CPU | Verdict CPU | GPU des gouttes (full − nodrops) | Verdict GPU (0,5) | Rendu CPU full / bare |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plant | 1 | 564 | +0,233 [0,200 ; 0,300] | 0,5 | réussi | +0,070 [−1,100 ; 1,412] | indéterminé | 0,31 / 0,18 |
| plant | 10 | 5 669 | +2,700 [2,600 ; 2,800] | 0,5 | **échoué** | +0,499 [0,070 ; 0,845] | indéterminé | 0,73 / 0,45 |
| plant | 50 | 28 348 | +9,100 [7,000 ; 12,900] | 0,5 | **échoué** | +3,035 [2,666 ; 3,539] | **échoué** | 1,51 / 0,41 |
| character | 1 | 2 985 | +2,167 [1,900 ; 2,700] | 2 | indéterminé | +0,352 [−0,459 ; 0,851] | indéterminé | 0,36 / 0,12 |
| character | 2 | 5 981 | +5,835 [5,700 ; 6,100] | 2 | **échoué** | +0,583 [−1,732 ; 1,786] | indéterminé | 0,46 / 0,24 |
| character | 10 | 17 931 | +11,933 [9,300 ; 17,000] | 2 | **échoué** | +0,640 [0,347 ; 0,950] | indéterminé | 0,58 / 0,52 |
| mixed (Raider) | 3 | 4 663 | +3,600 [3,500 ; 3,700] | 2 | **échoué** | +0,282 [0,186 ; 0,362] | réussi, peu fiable | 0,59 / 0,50 |

« Lecteur p95 » : p95 de `eval_ms + update_ms` (tous les lecteurs de l'image) dans l'état `full`, par paire. L'écart full − bare du fil principal au p95 donne les mêmes valeurs à 0,1 ms près ; les mélangeurs d'animation pèsent peu. Budgets du §11 : 0,5 ms pour les plantes, 2 ms pour les personnages et `mixed` (animés). Rapports : `tools/bench/out/load-webgpu-final-20261216.md` et `load-webgl2-final-20261216.md`, établis à partir des CSV propres de chaque palier (la relance remplace le passage faussé).

Mémoire (`info.memory.total`) : 79 Mo à 1 plante, 281 Mo à 50, 85 Mo pour `mixed`.

Seuils d'ouverture des lots 6.5, côté Web :

- **6.5a, supports hors champ : dépassé, estimé.** Environ 30 % de l'évaluation à 50 plantes (15 supports hors champ sur 50, aux niveaux 0 et 1). Pas de chronomètre par support : chiffre estimé, non mesuré.
- **6.5b, envoi des instances : dépassé.** 109 Mo/s à 50 plantes. `update_ms` reste sous 2 % du lecteur.
- **6.5e, humidité : dépassé.** De 0,45 à 0,82 ms sur WebGPU pour les personnages, `mixed` et 50 plantes, contre 0,19 à 0,22 ms sur Unreal. Les supports ne sont pas en plein écran.
- **6.5f, gouttes : dépassé** dès 10 plantes, 2 personnages et `mixed`.
- **6.5g, mémoire : non atteint.** `mixed` reste à 85 Mo.

Ce qui limite : sur le Web, le lecteur seul dépasse le budget CPU dès 10 plantes ou 2 personnages. Seuls 1 plante et 1 personnage tiennent (ce dernier en « indéterminé », autour de 2 ms). En Unreal, 10 plantes et 1 personnage passaient, car l'évaluation des plantes y tourne en tâche de fond et les supports hors champ y sont en pause. Pistes, à ouvrir selon 6.5 et pas dans ce lot :

- pause hors champ (6.5a) ;
- évaluation hors du fil principal ou en Rust/WASM (déjà identique au bit près) ;
- coût GPU des gouttes au-delà de 5 000 (6.5f).

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm typecheck`, `pnpm test` | réussi | 106/106 |
| Typage et construction du consommateur isolé (dans `run-load.mjs`) | réussi | paquet réempaqueté, `pnpm install --force` |
| Tableau WebGPU, 7 paliers, verdicts du §11 | réussi | `load-webgpu-final-20261216.md` |
| Tableau WebGL2, 7 paliers, verdicts du §11 | réussi pour le CPU ; GPU peu fiable | `load-webgl2-final-20261216.md` |
| La scène dessine (passe vide = 0 ns) | réussi | captures des trois états à 1 plante ; contrôle `drawnFrames` et `gpuFrames` dans le pilote |
| `node tools/dist-check/run-web.mjs` | non relancé | `forceLod` et `visible` du champ ne changent rien au témoin ; à rejouer en 6.3g |
| Unreal | non relancé | aucun fichier Unreal modifié |

Reste ouvert :

- Signaler en amont à three.js le défaut des requêtes de temps lors d'une copie en cours de passe, si l'utilisateur le souhaite.
- La mesure GPU de WebGL2 n'est pas exploitable telle quelle : soit l'accepter pour mémoire, soit mesurer WebGL2 par un autre moyen (PIX, ou trace GPU de Chrome).
- Les seuils 6.5 sont dépassés en nombre : les ordonner en 6.3g, d'après ces deux tableaux et celui de 6.3d.

## 2026-12-17 — Lot 6.3f : cycles de chargement et contrôles fonctionnels

Demande : fiche 6.3f (`docs/etape6/6.3-livraison-A.md`) : dix chargements sans reste, aucun événement en trop, chaque contrôle noté « réussi », « échoué » ou « non mesuré » ; corriger au passage la fuite du Studio (`useBaked()` créait un lecteur sans libérer le précédent).

Note de dépôt : l'historique a été réécrit par l'utilisateur avant ce lot (auteur des commits). La branche est maintenant `main` ; 6.3e est `b83eae4`, le jalon 6.8 au plan `9bdee4d`. Ce lot est commité sur `main`, sans envoi.

Fait :

- **Web, contrôles unitaires** : `packages/three/test/cycles.test.ts` (9 cas : 4 de cycles, 5 de contrôles fonctionnels).
- **Web, navigateur** : page `cycles.html` / `src/cycles.ts` dans le consommateur isolé, pilotée par `tools/dist-check/run-cycles.mjs` (Chrome sans fenêtre, `--expose-gc`, WebGPU puis WebGL2 forcé, 1280 × 720). Scène : rebord, plante et personnage de l'application ; dix cycles créer → jouer 60 images → `dispose()` → ramasse-miettes ; instantané du tas par CDP aux cycles 3 et 10. Rapport `tools/bench/out/cycles-web-*.md` et `.json`.
- **Unreal, tests** : `DropSweat.Cycles.Intensity`, `.Dryness`, `.Seek`, `.Loop`, `.AssetSwap` (`DropSweatEditor/Private/Tests/DropSweatCycleTests.cpp`, rebord `DS_LedgeStorm`, niveau 0 forcé).
- **Unreal, en jeu** : mode `ADropSweatCycleMode` (`Source/DropSweatHost`), lancé par `unreal/build.ps1 -Cycles` (hors écran, pas fixe 1/60 s, 1280 × 720, environ 45 s). Phases : dix cycles, vingt destructions pendant la tâche de fond, occultation de 5 s, séchage contre support sec par captures. Rapport `tools/bench/out/cycles-ue-*.json`, verdicts `LogDropSweatCycles`.

Corrigé :

- **`DropSweatPlayer.dispose()` (Web) ne rendait rien au maillage hôte.** Il libérait ses objets mais laissait la copie `MeshPhysicalNodeMaterial` de l'humidité sur le maillage, ou les nœuds modifiés d'un matériau à nœuds, et la géométrie clonée du givre. `applyWetness` renvoie maintenant `restore()` : il remet le matériau d'origine et libère la copie, ou rend les six nœuds sauvegardés. `releaseFrostGeometry` rend la géométrie d'origine quand le lecteur avait cloné celle de l'hôte, puis libère le seul attribut `dsFrost` du clone (les autres tampons sont partagés avec l'original). `dispose()` est idempotent ; `update`, `syncTime`, `frost`, `refreshFrostOrientation` et la fin de `prepareFrost()` ne font plus rien après lui.
- **Studio** : `useBaked()` et `rebuildScene()` appellent `player?.dispose()` avant de remplacer le lecteur.
- **Unreal, asset retiré pendant la lecture** : 840 gouttes restaient affichées quand `Asset` passait à `nullptr` (trouvé par `.AssetSwap`, qui échouait d'abord). `PrepareRender` vide maintenant les deux ISM une fois, et `UpdateMaterials` met `DropSweat_Intensity` à 0 sur les matériaux de l'hôte.
- **Unreal, calotte après changement d'asset** : la calotte construite garde l'angle de contact du premier asset (rebord, 60°), alors que la mise à l'échelle de la hauteur lisait l'angle du nouvel asset (sueur, 65°). `GetDrawnCapContactAngle()` lit maintenant `BuiltCapContactAngle`. Trouvé en lisant le code ; pas de test qui échouait d'abord, le correctif étant déjà en place quand `.AssetSwap` a été étendu (poses comparées à `ComputeDropTransform` à 0,02 cm).
- **Accesseur** `UDropSweatComponent::IsAsyncPending()` (public, lecture seule), pour viser la fenêtre entre `TG_PrePhysics` et `TG_PostUpdateWork`.

Résultats (« réussi si » de la fiche) :

| Contrôle | Unreal | Web | Valeurs |
| --- | --- | --- | --- |
| 10 chargements et déchargements | réussi | réussi | UE : objets 59 590 à chaque cycle, 0 composant, 0 ISM, 0 maillage transitoire, 10 MID (comme au départ) ; mémoire physique +1,41 % du 3ᵉ au 10ᵉ. Web : objets JS du tas +0,25 % (WebGPU) et +0,27 % (WebGL2) du 3ᵉ au 10ᵉ ; `info.memory` identique du 1ᵉʳ au 10ᵉ cycle, 0 reste |
| Destruction pendant une tâche | réussi | réussi | UE : 20 destructions sur 20 avec la tâche lancée (trois variantes), ni plantage ni `ensure`, objets revenus. Web : `dispose()` pendant `prepareFrost()`, aucune écriture tardive dans `dsFrost`, géométrie et matériau rendus, 0 champ |
| Changement d'asset en lecture | réussi | réussi | UE : rebord → `DSB_CharacterStatic` → rebord → aucun → rebord, poses égales à `ComputeDropTransform` à chaque étape, 0 instance visible sans asset. Web : nouveau lecteur sur le même personnage, 1 champ, pas l'ancien, matériau neuf, 2 968 puis 2 945 gouttes |
| Intensité 0, 0,3 et 1 | réussi, avec un constat | réussi, avec un constat | gouttes à 0,3 incluses dans celles à 1 (par identifiant), aucune à 0 ; rampe par pas de 0,01 : fondu des traces au plus 0,200 par pas. Part gardée à 0,3 : 71,6 / 72,1 / 72,4 % (UE), 68,3 / 67,9 / 67,3 % (Web) ; voir constats |
| Séchage | réussi | réussi | sèche à 1 : 0 goutte. UE : écart à l'image du support sec au plus 11 / 255, moyenne 0,104, égal au bruit de deux images sèches (11, 0,103) ; mouillé contre sec 233. Web : 0,06 / 255 au plus contre le matériau d'origine et contre la copie physique ; mouillé contre sec 2 410 (valeurs HDR) |
| Saut temporel | réussi | réussi, avec un constat | UE : 7 impacts sur 600 images en lecture, 0 à l'image qui suit chaque saut. Web : seuls les impacts de `(cible, cible + 2 ticks]`, c'est-à-dire de l'intervalle joué après le saut ; voir constats |
| Tour de boucle | réussi | réussi | 3 tours : UE 12 / 12 / 12 (pas fixe et pas irrégulier) ; Web 129 / 129 / 129 à 60 Hz et à 50 / 70 / 61 / 90 Hz |
| Retour après occultation | réussi | réussi, avec un constat | UE : 287 images en pause sur 300, 0 impact à la première image de retour (1 au plus en régime), trame égale à un évaluateur neuf, 816 gouttes et 816 dessinées. Web : pas de pause ; 3 impacts au plus par image avant, pendant et au retour, trame égale à un lecteur neuf |
| Niagara `drops` et `splash` | réussi | — | `drops` : 250 images, jusqu'à 849 gouttes, 0 nombre différent, 0 étiquette fausse, position 5,1e-7 cm, échelle 5,8e-8, rotation 0,034° (3.7 : 5,2e-7, 6e-8, 0,034°). `splash` : 3 impacts, 18 gouttelettes, 6 par impact, 0 image en écart, 2,8e-7 cm, 25° (≤ 50), 44,9 à 108 cm/s (40 à 110) |

Constaté :

- **Restes du premier chargement Web, constants ensuite.** Après le premier cycle, `info.memory` garde 2 textures et 6 attributs de plus qu'avant tout chargement, puis ne bouge plus. Textures : la copie d'image de la réfraction (`FramebufferTexture` 1280 × 720, interne à Three) et le masque blanc 1 × 1 partagé du module. Attributs : `uv` et `dsFrost` sur les trois géométries glTF que l'application garde en cache, soit 25 682 sommets × 12 o = 308 184 o, exactement l'écart mesuré. `uv` appartient à l'application. `dsFrost` reste sur une géométrie non clonée : l'enlever casserait un autre lecteur qui partagerait la même géométrie et la même orientation. Verdict « réussi » au sens d'aucune croissance d'un cycle à l'autre ; la valeur froide n'est pas retrouvée.
- **Tas JS brut.** `usedJSHeapSize` monte d'environ 3 % du 3ᵉ au 10ᵉ cycle (tas de 16 Mo). L'instantané CDP répartit l'écart : code compilé de V8 +0,53 Mo, natif +0,08 Mo, objets +0,007 Mo, dont les entrées de minutage des ressources du navigateur. Le critère porte donc sur les objets JS de l'instantané.
- **Mémoire physique Unreal.** 2 975 Mo au départ, 3 088 Mo après dix cycles : +23 Mo par cycle aux trois premiers, puis 3 059 à 3 088 Mo sans tendance nette (3 081, 3 069, 3 078, 3 083, 3 088). Les objets UObject sont identiques au compte près. La croissance du début n'est pas expliquée (caches de rendu ou de l'allocateur, supposé) ; non mesurée par `memreport`.
- **Intensité non proportionnelle.** À 0,3, 68 à 72 % des gouttes restent, et non 30 %. Cause : à la fusion, la goutte qui reste prend le plus petit rang des deux (`sim.ts:1161`). Une grosse goutte issue de nombreuses fusions a donc un rang bas et reste visible à faible intensité. C'est voulu (pas de disparition d'une goutte qui a avalé ses voisines), mais la quantité ne suit pas l'intensité. Changer la règle touche le solveur et les boucles déjà cuites : non fait, à décider.
- **Les gouttes en vol n'ont pas de fondu de rang.** Dans les deux moteurs, un arc (goutte qui tombe) apparaît d'un coup quand l'intensité franchit son rang : 9 arcs (UE) et 2 (Web) pendant la rampe. Les traces, elles, apparaissent en 5 pas au moins. À décider avec le point précédent.
- **Saut temporel, Web et Unreal diffèrent.** Unreal remet `bHasPrev` à faux : l'image qui suit `Seek` n'émet aucun impact. Le Web remet l'évaluateur à zéro, puis l'`update` suivant émet les impacts de `(cible, cible + dt]`, comme une lecture normale de cet intervalle. Ni l'un ni l'autre n'émet d'impact pour le temps sauté, ce que demande la fiche ; l'écart d'une image reste.
- **Pas de pause hors champ sur le Web, rafale après un grand pas.** Le lecteur Web n'a pas de notion de champ : il continue de jouer caméra détournée, donc il n'y a pas de rafale au retour. Mais si l'application cesse d'appeler `update` (onglet caché, `requestAnimationFrame` suspendu) puis reprend avec `dt` = 4,5 s, une seule image émet 114 impacts. Unreal ne joue pas ce cas : il se met en pause et repart sans impacts. Plafonner ou supprimer les impacts d'un grand pas changerait les événements émis (GUIDE §7) : question posée à l'utilisateur.
- **`ensure` Niagara du mode capture, antérieur.** `!bEnsureComplete` (`NiagaraSystemInstance.cpp:2557`, `WaitForConcurrentTickDoNotFinalize`) apparaît 248 fois (`drops`) et 636 fois (`splash`) : le mode capture relit les particules juste après le tick, pendant que le tick asynchrone de Niagara tourne. Les journaux du 11 décembre en avaient autant (253 et 607). Il ne vient pas du composant et ne fausse pas la comparaison ; il n'avait pas été noté au 3.7.
- **Captures Niagara sans fenêtre.** `-Shots` ouvre une fenêtre (`-windowed`). Les deux contrôles ont été lancés avec les mêmes arguments, mais `-RenderOffscreen -ForceRes` (sorties `tools/shots/out/ue37-613f`, journaux `DropSweatShot-ledge-drops-613f.log` et `-splash-613f.log`). Ce mode tourne en temps réel : 3 impacts aujourd'hui, 5 au 3.7, sans que les invariants changent. Poussée du pont au plus 0,97 ms (0,22 ms le 11 décembre), poste occupé.
- **Relecture d'une image avec gouttes (Web).** La réfraction copie l'image en `rgba16float` : une cible `UnsignedByte` fait échouer `copyFramebufferToTexture` (WebGPU) et `glCopyTexSubImage2D` (WebGL2). La page de séchage rend dans une cible `HalfFloatType`.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm typecheck`, `pnpm test` | réussi | 115/115 (21 fichiers) |
| `node tools/dist-check/run-cycles.mjs` | réussi | 4 contrôles × WebGPU et WebGL2, 0 erreur de page ; `cycles-web-20261216-235346.md` |
| `unreal/build.ps1 -Build -Test` | réussi | 26 tests, dont les 5 `DropSweat.Cycles.*` |
| `unreal/build.ps1 -Cycles` | réussi | 4 verdicts ; `cycles-ue-20261217-010655.json` |
| Niagara `drops` et `splash`, mode capture hors écran | réussi | voir tableau ; `ensure` antérieur noté |
| `pnpm validate:physics`, `pnpm golden` | non relancé | aucun fichier du solveur modifié |
| `node tools/dist-check/run-web.mjs`, témoin empaqueté UE | non relancé | à rejouer en 6.3g |
| Fuite du Studio corrigée, vérifiée dans le Studio | non mesuré | correction relue ; le même chemin (`dispose` puis nouveau lecteur) est couvert par les tests et la page de cycles, pas par une mesure dans le Studio |

Reste ouvert :

- Impacts d'un grand pas sur le Web (114 en une image après 4,5 s) : plafonner comme Unreal, ou laisser à l'application ? Décision de l'utilisateur (changement d'événements).
- Intensité non proportionnelle et arcs sans fondu : garder, ou revoir la règle de rang à la fusion (solveur, boucles à recuire).
- Écart d'une image entre `seek` Web et `Seek` Unreal.
- `dsFrost` laissé sur une géométrie non clonée après `dispose()`.
- Croissance de la mémoire physique Unreal aux trois premiers cycles, non expliquée.

## 2026-12-17 — Lot 6.3g : décision de livraison A

Demande : fiche 6.3g, un verdict par cible sans nouveau code. Rejouer la distribution Web isolée et le paquet Unreal (Development et Shipping) sur la version finale (`32ce0f3`), remplir le tableau de décision, conclure sur 6.4 et 6.5.

Fait :

- `node tools/dist-check/run-web.mjs` : paquet reconstruit, consommateur isolé construit et servi sous `/sub/drop-sweat/`, Chrome sans fenêtre, WebGPU puis WebGL2 forcé.
- `unreal/build.ps1 -Package -Config Development`, puis `-Config Shipping` : cuisson complète (`FULL COOK`, 594 paquets, 0 erreur, 0 avertissement), 159 s et 73 s.
- Témoin autonome, quatre configurations : Development ISM, Shipping ISM, Shipping Niagara `drops`, Shipping Niagara `splash`. **Écart à la fiche** : `build.ps1 -Witness` ouvre une fenêtre (`-windowed`). Les témoins ont été lancés avec les mêmes arguments, mais `-RenderOffscreen -ForceRes` (script jetable, non versionné). 33 à 38 s chacun, code de sortie 0.
- `pnpm validate:physics` rejoué pour la colonne « Calculs ».
- Captures regardées : `tools/dist-check/out/web/webgpu/*.png`, `webgl2/*.png`, `tools/dist-check/out/ue/*/*.png`.

Mesures de ce lot :

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Web WebGPU, scène témoin (9 phases) | réussi | 0 erreur de console, de page ou de réseau ; plante 520 à 581, rebord 806 à 861, personnage 2 907 à 3 032 gouttes ; `firstFrostMs` 4 ms, `prepareFrost` 543 ms |
| Web WebGL2 forcé | réussi | mêmes nombres de gouttes qu'en WebGPU à chaque phase ; 0 erreur ; `firstFrostMs` 10,5 ms, `prepareFrost` 326 ms |
| Paquet Development, témoin ISM | réussi | 3 supports, assets et matériaux chargés depuis le paquet ; `firstFrostMs` 0,93 ms ; retard au squelette 0,557 cm au plus (6 091 vérifications, 0 invalide) ; pause hors champ observée sur les 3 supports ; `midIntensity` et `midFrost` suivent le composant ; 0 `ensure` dans `DropSweatHost.log` |
| Paquet Shipping, témoin ISM | réussi | `firstFrostMs` 0,88 ms ; retard 0,568 cm (9 067 vérifications, 0 invalide) ; pause hors champ sur les 3 supports. Shipping n'écrit pas de journal |
| Shipping, Niagara `drops` | réussi | 9 158 images, jusqu'à 870 gouttes, 0 nombre différent (1 au jalon 6.0), 0 étiquette fausse, écart de position 0,0000 cm ; poussée 0,47 ms au plus |
| Shipping, Niagara `splash` | réussi | 8 465 images, 12 impacts, 72 gouttelettes (6 par impact), 0 écart ; poussée 0,24 ms au plus |
| `pnpm validate:physics` | réussi | 41/41, parité TS/WASM exacte |

Décision A (règle du PLAN §14.5 : refus si un asset se perd, si une configuration exportée est fausse, si la compatibilité casse ou si un calcul échoue ; si seule la charge dépasse, publier le dernier palier tenu) :

| Cible | Distribution | Calculs | Liaison | Charge tenue | Image | Verdict |
|---|---|---|---|---|---|---|
| Web, WebGPU | réussi : paquet isolé, sous-chemin, 0 erreur (17 décembre) | réussi : 41/41, parité exacte, 115 tests, cycles 6.3f | réussi : parcours 19/19, écart 0 mm (6.3b) | 1 plante (0,37 ms) ; 1 personnage indéterminé (≈ 2 ms) ; échoue dès 10 plantes, 2 personnages et `mixed` (6.3e) | captures justes ; défauts communs de 6.3c (lumière) | **validé sur démonstrateur**, palier publié : 1 plante ou 1 personnage |
| Web, WebGL2 | réussi, mêmes nombres de gouttes que WebGPU | idem | réussi (6.3b) | CPU : 1 plante (0,23 ms) ; 1 personnage indéterminé ; GPU non mesurable sous ANGLE (6.3e) | captures justes | **validé sur démonstrateur**, même palier ; coût GPU inconnu |
| Unreal 5.9, démonstrateur | réussi : Development et Shipping, cuisson sans erreur, 4 témoins | réussi : 26 tests, parité de l'évaluateur, cycles 6.3f | réussi : 3 cas à 0,0000 mm, 3 erreurs refusées (6.3b) | 10 plantes (0,41 ms), 1 personnage (0,72 ms), `mixed` (1,0 ms) ; échoue à 50 plantes et 10 personnages ; 2 personnages indéterminé (6.3d) | captures justes | **validé sur démonstrateur** |
| Unreal 5.9, copie de Raider | plugin installé, image du lieu inchangée (6.3c) ; plugin antérieur aux corrections de 6.3f, non réinstallé | liaisons à 0,0003 mm au plus ; contrôles de calcul non rejoués dans la copie | réussi : vitre, appui, visage MetaHuman d'origine | en jeu : +0,45 ms de GPU et +0,94 ms de fil de jeu devant la façade, +1,0 ms sur le visage ; `mixed` réussi (6.3d) | **échoué** : gouttes sans reflet (vitre presque invisible), rien sur le personnage à 3,5 m, ni mouillé ni traînée sans porteur visible | **à corriger** (image ; raccord limité à la copie) |
| Raider V15, Unreal 5.8 | — | — | — | — | — | non testé (Q2, valeur par défaut) |

Pourquoi « à corriger » pour la copie de Raider, alors qu'aucune cause de refus du §14.5 n'est atteinte : techniquement, tout passe. Mais à la caméra du jeu, l'effet ne se voit presque pas, et le film d'eau comme le raccord (`ShelterProbeOffset`, porteur retourné) n'existent que dans la copie. Le valider sur cible reviendrait à livrer un effet invisible. Le démonstrateur, lui, ne valide pas Raider (§14.5).

Constaté :

- **Traînées en escalier.** Sur le mur du rebord (Unreal, `04_close_ledge`) et sur le personnage (Web, `05_close_character`), les traînées de la carte d'humidité montrent des marches de quelques pixels en gros plan : résolution de la carte. À regarder avec 6.4b, qui touche le mouillé.
- **Sol granuleux** dans les captures Unreal hors écran. C'est le sol de la scène, pas un support ; non comparé à une capture avec fenêtre.
- **Ordre 6.4 / 6.5.** Le tableau du PLAN §14 dit de 6.5 : « seulement si un seuil de 6.3 est dépassé ; passe alors avant 6.4 ». Le §14.5 dit « le traiter en 6.5 avant d'ajouter un effet », et le GUIDE §5 met 6.4a en premier. Des seuils sont dépassés (ci-dessous) : selon le plan, qui prime sur les fiches, 6.5 passerait avant 6.4. Comme 6.4a et 6.4b corrigent plutôt qu'ils n'ajoutent un effet, la question est posée à l'utilisateur. L'ordre du GUIDE n'est pas changé.
- **UE-D6** (éditeur dépendant de Niagara) : état actuel conservé, comme le prévoit la fiche ; Raider utilise Niagara, et le module de jeu reste indépendant (contrôle d'isolation de `build.ps1` réussi à chaque compilation).

Conclusion :

1. **Défauts visuels retenus pour 6.4** : les gouttes n'accrochent pas la lumière (6.4a) ; sans porteur visible, et sur le personnage à 3,5 m, il n'y a ni mouillé ni traînée (6.4b).
2. **Lots de 6.5 dont le seuil est dépassé** : 6.5a (Web hors champ, environ 30 % de l'évaluation à 50 plantes, estimé), 6.5b (envoi Web 109 Mo/s), 6.5c (supports jamais dessinés évalués, 6.3c et 6.3d), 6.5d (10 personnages, 3,6 ms au p95), 6.5e côté Web (humidité 0,45 à 0,82 ms), 6.5f (Unreal 0,53 ms à 10 personnages ; Web dès 10 plantes).
3. **Lots de 6.5 fermés sans travail** : 6.5e côté Unreal, non nécessaire, mesuré à 0,19–0,22 ms (6.3d) ; 6.5g pour la mémoire, non nécessaire, mesuré à 85 Mo pour `mixed` sur le Web (mémoire Unreal non mesurée). Le point « fichiers trop gros » de 6.5g reste à son étape 1, une mesure de la taille compressée, sans code.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `node tools/dist-check/run-web.mjs` | réussi | `tools/dist-check/out/web/report.json` |
| `unreal/build.ps1 -Package` Development et Shipping | réussi | `unreal/Packaged/*/package-manifest.json` |
| Témoins autonomes (4 configurations, hors écran) | réussi | `tools/dist-check/out/ue/*/witness-report.json` |
| `pnpm validate:physics` | réussi | 41/41 |
| `pnpm typecheck`, `pnpm test`, `build.ps1 -Build -Test` | non relancé | aucun code modifié depuis `32ce0f3`, où ils passaient (115/115, 26/26) |
| Copie de Raider avec le plugin de 6.3f | non testé | la fiche ne le demande pas ; à refaire avec 6.4b, qui touche le raccord |
| Charge `plant 50`, `character 1` et `2` sur poste calme (reste de 6.3d) | non mesuré | toujours ouvert |

Reste ouvert :

- Ordre de la suite : 6.4a et 6.4b, ou 6.5 d'abord (voir plus haut).
- Questions de 6.3f, toujours en attente : impacts d'un grand pas sur le Web, et rang à la fusion.


## 2026-12-21 — Lot 6.4a : caustique et bord des gouttes pilotés par la lumière

Fait : porté la même formule de caustique liée au fond et de bord directionnel/angulaire dans les deux moteurs (`packages/three/src/dropMaterial.ts`, `DropSweatMaterialCode.h` / `DropSweatContentBuilder.cpp`), avec contrôle de lumière directe (`player.directLight` et `live.directLight` sur le Web ; `DirectLight`, `bAutoDirectLight`, `CausticGain`, `RimSide`, `RimView` sur `UDropSweatComponent` avec détection du soleil via `ULightComponent::GetDirection()`, rayon `LineTraceSingleByChannel` à 4 Hz au plus ignorant le support, et lissage exponentiel sur 0,3 s). Ajouté `?light=ref|env|off|red|shadow` au Studio, `-DropSweatLight=…` et `-DropSweatRimSide=…` dans `DropSweatShotMode.cpp`, le contrôle automatisé `tools/shots/light-check.mjs` et la liste `tools/shots/lum64.json`. La variante `transmission` de `dropMaterial.ts` n'a pas de `bg` et conserve sa caustique d'origine, coupée par `uDirect`.

Formule de référence retenue (TSL et HLSL identiques) :
- `côté = clamp(dot(side, Lt) / ltLen, −1, 1) × smoothstep(0.02, 0.3, ltLen)` (`−1` opposé à la lumière, `+1` côté lumière)
- `sideEff = uRimSide × uDirect` (`uRimSide = 0` rend exactement le témoin uniforme)
- `bordS = uRimDark × mix(1, mix(0.35, 1, 0.5 + 0.5 × côté), sideEff)`
- `vueF = mix(1, mix(1, uRimView, saturate(N·V)), uRimSide)` (`uRimView = 0,7` par défaut)
- `bord = 1 − bordS × smoothstep(0.55, 1, vRim) × vueF`
- `caustique = fond × uCaustic × uCausticGain × vCaustic × smoothstep(0.45, 0.9, vRim) × uDirect × (1 − gel)` (`uCausticGain = 2,5` calé sur le témoin `ref`)

Constaté :
- **Test avant modification (`tools/shots/light-check.mjs --save-witness`, sphère `mat=stone`, goutte `r = 32,1 px`) :** `1/5` réussi ; `off` brillait à `194,07/255` (image `208,14/255`), `env` présentait un faux croissant (`cres-sun = +10,2`, `max-core = +20,7`), `red` sortait un croissant blanchi `(118,6 ; 59,6 ; 59,1)`, `shadow` gardait le croissant (`195,9` contre `205,9`).
- **Bug préexistant corrigé dans `DropSweatContentBuilder.cpp` (`UMaterialExpressionComponentMask`) :** en UE 5.9, `ComponentMask` initialise `R = 1, G = 1` par défaut. `Frozen->G = true` sans `Frozen->R = false` transmettait `float2(Rim, Frozen)` tronqué en `.x = Rim` : chaque goutte liquide en Unreal recevait `Fz = Rim` (voile de glace bleu-gris `(99, 105, 111)` même dans le noir absolu, caustique éteinte au bord par `1 − Rim`, rugosité montée à `0,18`). Les trois `ComponentMask` (`Rim`, `Frozen`, `WetMask`) fixent désormais explicitement `R, G, B, A`.
- **CDO de `ADirectionalLight` :** `SpawnActor<ADirectionalLight>(Zero, Rot)` compose le `-46°` par défaut du CDO avec `Rot` (trouvé par `DropSweat.Lighting.DirectLight`). Corrigé dans `DropSweatShotMode.cpp` et le test via `SetActorRotation` après `SetMobility(Movable)`.
- **SkyLight en mode `off` / `red` Unreal :** sans `ASkyLight` actif, UE 5.9 replie la réflexion spéculaire translucide sur la cubemap par défaut du moteur. `DropSweatShotMode` pose un `ASkyLight` noir (`1e-5`) en `off` et `red` pour isoler l'éclairage nul et le soleil rouge pur.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `node tools/shots/light-check.mjs` (Chrome WebGPU, sans fenêtre) | réussi | **5/5** : `off` `0,00/255` ; `env` `cres-sun = −1,4`, `max-core = +0,8` ; `red` `(94,2 ; 0,0 ; 0,4)` ; `shadow` `185,9` vs `ref` `210,2` ; `ref` vs témoin `0,24/255` (`≤ 3`) et croissant `+2,1 %` (`≤ 10 %`) |
| `pnpm shots tools/shots/lum64.json --out tools/shots/out/lum64` | réussi | 10 captures WebGPU (face, profil, rasante, `ref`/`witness`/`env`/`off`/`red`/`shadow`, rebord, plante) inspectées |
| Captures Unreal hors écran (`tools/shots/out/ue64a`, `ledge`, `t = 7,3 s`) | réussi | `off` **`maxRGB=(0,0,0)`** (`0,00/255`) ; `red` **`maxRGB=(133,0,8)`** (`meanRGB=(32,0 ; 0,0 ; 0,5)`) ; `env` sans faux croissant ; `shadow` assombri et sans croissant ; `ref` inspectée |
| `pnpm typecheck`, `pnpm test` | réussi | **123/123 tests verts** (23 fichiers, dont test `directLight` dans `player.test.ts`) |
| `unreal/build.ps1 -Build -Content -Test` | réussi | **27/27 tests UE verts** (dont `DropSweat.Lighting.DirectLight`) |
| Surcoût GPU WebGPU (`run-load.mjs --scene plant --count 1 --pairs 3 --frames 1000`, 1440p) | réussi | Δ GPU gouttes **`+0,174 ms`** (contre `+0,203 ms` en 6.3e, écart `−0,029 ms ≤ 0,03 ms` ; 3/9 passages perturbés par l'économiseur d'écran, noté) |
| Surcoût GPU Unreal (`build.ps1 -Load plant -Count 1 -Pairs 3 -LoadFrames 1000`, 1440p) | réussi | Δ GPU gouttes **`+0,016 ms`** (médiane `+0,028 ms`, 0/9 passage perturbé ; composant p95 `0,060 ms`, sous le budget `0,5 ms` et `≤ 0,03 ms` vs 6.3d) |

Reste ouvert : lot suivant **`6.4b`** (pierre, peau et mouillé à distance).

## 2026-12-22 — Solveur Rust : contrôle des bornes rétabli

- `at!` et `put!` (`crates/drop-sweat-sim/src/js.rs`) contrôlent de nouveau les bornes, retirées à l'étape 4.6. Un mauvais
  indice arrête le module avec une erreur au lieu de lire ou d'écrire ailleurs en silence. Module WebAssembly recompilé.
- Coût mesuré sous Node 22 (V8), `LeePerrySmith-m.glb`, 1 200 ticks après 1 200 de chauffe, tours alternés contre la
  version sans contrôle et une copie témoin de celle-ci : `sweat` +0,8 % et +1,5 % (témoin +0,8 % et −0,9 %), `dew` +1,3 %,
  `storm` +0,5 %, `lightRain` +2,0 % et +0,2 %, `condensation` −0,1 %, `viscous` −0,2 %, `leafRain` −0,7 %. États finaux
  identiques au bit près sur les 7 presets. Non mesuré : navigateurs, natif.

## 2026-12-22 — Bilan, corrections, performances et interface

Demande : bilan du projet, chasse aux bugs dans l'esprit de Rattle (invariants et preuves), puis feuille de route,
performances et interface. Méthode : relecture par partie, un test par défaut, échec constaté avant correction.

**Défauts corrigés** (les plus gênants pour le jeu en premier)

- Unreal (`14ae258`) : lecture arrière avec 1 440 impacts en 120 images ; support laissé mouillé ou givré après le
  retrait du composant ; tick espacé de 0,1 s jouant 1,17 s au lieu de 2 ; fondu nul sur un support agrandi ; préparation
  du givre perdue au démarrage ; saut accepté hors de la boucle ; fichiers abîmés acceptés.
- Web et format (`f5812a2`) : le matériau de l'hôte perdait des propriétés à humidité nulle (18 contrôles sur 20 en échec,
  20 sur 20 après, écart 0,12/255 au plus) ; rattachement figeant la page sur un hôte à une autre échelle (93 ms par
  sommet) ; pas de temps non fini rendant l'horloge inutilisable ; fichiers abîmés bloquant la lecture.
- Studio (`19ac925`) : un glb absent tuait la page sans message ; textures jamais rendues (9 → 30, maintenant 9 → 10) ;
  lumière fausse sur un nœud tourné ; chargements concurrents mélangés.
- Contrôle `-Cycles` : le verdict du séchage dépendait d'un seul pixel bruité (échec obtenu : 14 contre 12). Il juge
  maintenant l'écart moyen, stable (0,102 à 0,106 ; mouillé : 0,52).

**Performances**

| Lot | Avant | Après |
| --- | --- | --- |
| Studio, panneau 5 fois par seconde (corniche sous l'orage) | 7,9 % du fil principal | 0,3 % |
| 6.5a, 50 plantes dont 15 derrière la caméra, WebGPU, évaluation moyenne | 8,1 ms | 4,4 ms |
| 6.5a, même scène, WebGL2 | 6,0 ms | 4,2 ms |
| 6.5a, envoi par image | 1,81 Mo | 1,26 Mo |

- 6.5a, essais successifs : sphère de l'hôte agrandie des chutes, 7 supports sautés sur 15 ; boîte découpée en tronçons,
  9 sur 15 ; bornes exactes depuis les vrais points d'accroche, 15 sur 15. Les chutes dans le vide descendent à 12 m.
- Une partie du gain WebGPU tient au bruit du premier passage (7,3 à 9,0 ms selon la paire). WebGL2, plus stable, donne
  30 %, la part des supports hors champ.
- 6.5b fermé sans code : 76 Mo/s à 60 images/s, sous le seuil de 100.
- 6.5c : un support Unreal jamais dessiné s'arrête après 0,5 s (30 images évaluées sur 120 dans le test, contre 120).
  Gain en jeu non mesuré.

**Interface du Studio (6.6d)** : panneau réordonné, bake visible à 1 280 × 720 sans défiler, noms français, unités lisibles
(« film 8 µm » au lieu de `filmThicknes 0.00000`), réglages séparés entre « nouveau bake » et « immédiat », contrôles sans
objet cachés, état du bake en bas à gauche, zone de dépôt, raccourcis clavier, taille des gouttes à l'écran du jeu.

**Rattle** : les trois contrats étaient des copies jamais comparées au code. `formal/link-contracts.ts` les relie au lecteur,
à l'évaluateur et à la grille d'humidité (952 354 comparaisons), avec un quatrième contrat, `copy_slot`. Trois altérations
du code sur quatre sont refusées ; la quatrième est équivalente. La preuve formelle (AnTT) n'est pas lancée : outil non
installé.

| Contrôle | Résultat |
| --- | --- |
| `pnpm typecheck`, `lint`, `verify:rattle`, `verify:rust` | réussi |
| `pnpm test` | 163/163 (123 au 21 décembre) |
| `pnpm validate:physics`, `pnpm golden` | 41/41, parité TS/WASM exacte, références inchangées |
| `unreal/build.ps1 -Build -Test` | 38/38 (27 au 21 décembre) |
| `-Cycles` | réussi ; 40 cycles : mémoire en plateau dès le 13e, pas de fuite |
| Capture Unreal du rebord contre 6.4a | écart moyen 0,26/255, 0,016 % de pixels au-delà de 8 |
| `run-web.mjs`, `run-material.mjs`, `run-studio.mjs`, `test-studio-61a.mjs` | réussis |
| Paquet Shipping et témoins (avant 6.5c) | réussis ; retard au squelette 0,37 à 1,02 cm selon le lancement, même binaire |

Relecture de 6.5a : sur un personnage, le lecteur calculait la sphère du maillage avant la mise à jour des os, et Three.js
l'aurait gardée pour écarter le personnage à tort. Il attend maintenant celle de Three.js (test ajouté, 163 au total).

Échecs et incidents : `test-studio-61a.mjs` échoue si on le lance avec un autre serveur Studio (démarrage trop lent), il
passe seul. Trois versions du test des longues chutes étaient fausses ; la bonne échoue bien sans le découpage.

Non mesuré : paquet Shipping refait après 6.5c, 6.5a sur des personnages, `run-pipeline.mjs`,
Raider, Unreal sans Niagara.

Reste ouvert : 6.4b (pierre, peau, mouillé à distance), puis 6.5h (évaluation Web des supports visibles). Ordre complet et
invariants dans `docs/etape6/GUIDE.md`, §5 et §9.

## 2026-12-22 — Lot 6.4b : pierre, peau et mouillé à distance

Fait : la carte d'humidité porte deux horloges. Le film donne l'éclat et sèche en `dryTime` ; l'eau absorbée donne la
teinte sombre et sèche `absorb` fois plus lentement. Même formule en TypeScript (`wetClocks`), TSL et HLSL. Réglages prêts
pour le calcaire, l'enduit, la peau et la feuille (`HOST_MATERIALS`, Studio « Matière du support », paramètres
`DropSweat_Absorb`, `_AbsorbMin`, `_FilmCoat`). Au niveau 2, la carte peut rester lue (`wetMapAtLod2`, `bWetMapAtLod2`,
faux par défaut), toujours sans évaluer de goutte.

Ajouts à la fiche, chacun parce que l'image de Raider était fausse sans lui :

- `Dryness` retirait la teinte aussi vite que l'éclat. L'eau absorbée a maintenant son propre retard (`absorbedStrength`).
- Le raccord de Raider copiait la pluie dans `Intensity` : tout disparaissait à la dernière goutte. La force de la dernière
  pluie est gardée pendant le séchage (`WetIntensity`).
- L'humidité moyenne du niveau 2 éclaircissait la pierre : la teinte a sa propre moyenne (`absorbedMean`).

Essayé et retiré : la normale de l'hôte aplatie sous le film (`filmFlat`). Aucune différence visible dans Raider au même
instant, et le relief était déjà lisible en lumière rasante.

**Raider** (appui de fenêtre, vrai matériau de façade, boucle figée ; part des pixels de l'appui assombris de plus de 8 %
par rapport à la même vue sans DropSweat)

| Vue | Une horloge (avant) | Calcaire (après) |
| --- | --- | --- |
| orage, 0,6 m | 3,8 % | 17,8 % |
| après la pluie, 0,6 m | 3,4 % | 18,7 % |
| orage, 3,5 m | 6,3 % | 14,7 % |
| après la pluie, 3,5 m | 0,1 % | 3,6 % |

À 0,6 m, les coulures restent nettes après la pluie. À 3,5 m, elles restent discrètes sur ce granit moucheté.
Passage du niveau 1 au niveau 2 à 3,5 m, écart moyen : 0,329 avec la carte gardée, 0,864 avec la moyenne, bruit 0,316.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Shader Web contre référence TypeScript | réussi | 144 valeurs, écart max 4,3e-4, WebGPU et WebGL2 |
| Réglages par défaut contre témoin, Web | réussi | 5 scènes, écart max 1/255 (témoin contre témoin : 1/255) |
| Réglages par défaut contre témoin, Unreal | réussi | écart moyen 0,135 à 0,137, comme témoin contre témoin |
| `pnpm typecheck`, `lint` | réussi | |
| `pnpm test` | 171/171, en deux fois | voir incidents |
| `run-material.mjs`, `run-studio.mjs`, `test-studio-61a.mjs` | réussi | 20/20 et formule ; 21/21 ; tous |
| `unreal/build.ps1 -Test` | réussi | 39/39 |
| `run-cycles.mjs`, `-Cycles` | réussi | séchage 1 = support sec |
| Surcoût GPU Web, 50 plantes | réussi | humidité +1,054 → +1,065 ms, soit +0,011 (budget 0,05) |
| Surcoût GPU Unreal, 1 plante | réussi, au percentile 2 | humidité 0,150, 0,139, 0,150 → 0,149, 0,147, 0,140 ms : écart sous 0,01 |

Méthode du coût Unreal : poste occupé par Chrome, les moyennes GPU ne permettent pas de conclure. Avant : +0,24, −0,09,
+0,28 ms ; après : +0,09, +0,62, +0,76 ms, les deux dernières pendant des passages ralentis dans leur ensemble (8 à 11 ms par
image au lieu de 4 à 6). Le verdict vient du percentile 2 des temps par image. Cet estimateur a été choisi après avoir vu
les premières moyennes, puis fixé d'avance pour une dernière paire, qui confirme (0,150 → 0,140). À 50 plantes, même ce
percentile ne conclut pas. À refaire sur un poste calme si le budget devient serré.

Incidents :

- Un test de parité a dépassé son délai (66 s pour 60) pendant que les tests Unreal tournaient ; relancé seul, il passe
  en 45 s.
- Une capture Unreal s'est écartée du témoin (moyenne 0,26, maximum 64). Trois captures refaites, ancienne et nouvelle version
  croisées, sont au bruit habituel. Cause non établie.
- À 7 h et 17 h, l'exposition de Raider dérive entre deux captures : ces pourcentages ont été écartés.

Non mesuré : travelling continu (saute jugée à caméra fixe, niveau imposé), saute au changement de niveau sur le Web, peau
et enduit dans Raider, paquet Shipping, `run-pipeline.mjs`. Solveur inchangé : `golden` et `validate:physics` non relancés.

Reste ouvert : arrêt obligatoire du §14.6, choix de la suite par l'utilisateur. Ordre prévu : 6.5h.

## 2026-12-22 — Lot 6.4g : pierre assombrie selon la météo

Fait : dans la copie de Raider, la teinte mouillée de toute la façade est devenue réglable (`materiau_facade.py`), puis
comparée à trois forces (mode `meteo` de l'essai). Valeur conseillée : 0,70 au lieu de 0,80.

Constaté : la proposition faite après 6.4b (relier `AbsorbMin` à la pluie) était mauvaise. Raider assombrit déjà 171
emplacements avec l'humidité du sol. `AbsorbMin` aurait rendu l'appui plus sombre que le mur voisin. Le défaut était la force
de l'effet, pas le lien avec la météo. Aucun changement du plugin, du lecteur Web ni du raccord C++.

Luminance du mur mouillé par rapport au mur sec, même caméra, humidité du sol imposée à 0 puis à 1 :

| Vue | 0,80 (Raider actuel) | 0,70 | 0,62 |
| --- | --- | --- | --- |
| après la pluie, 3,5 m, pierre | 0,77 | 0,62 | 0,49 |
| après la pluie, 3,5 m, enduit | 0,80 | 0,67 | 0,56 |
| orage, 3,5 m, pierre | 0,58 | 0,38 | 0,27 |
| après la pluie, façade entière, pierre | 0,77 | 0,64 | 0,53 |
| orage, façade entière, pierre | 0,78 | 0,70 | 0,62 |

L'écart affiché est plus fort que la constante, car la courbe de tons écrase les zones sombres. À 0,62, le mur est presque
noir sous l'orage.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Emplacements repris par l'essai | réussi | 171 sur 171, 5 instances |
| Raccord entre l'appui et le mur à 3,5 m | réussi | aucune limite visible |
| Chaîne sans valeur imposée (temps du sol × 20) | réussi | éclat parti en 3 s, humidité du sol encore à 0,79, puis 0 vers 14 s |

Limites : l'éclairage dérive un peu entre deux captures (0,97 à 1,09 sur un sol qui ne mouille pas), et la dérive ne va pas
dans le sens de l'effet après la pluie. Le porche s'assombrit comme le reste, même à l'abri : c'était déjà le cas dans Raider.
Le sol clair devant la façade ne s'assombrit pas du tout sous la pluie : non traité, c'est maintenant l'écart le plus visible.

Non mesuré : durée réelle (90 s et 300 s), coût GPU (une constante devenue paramètre), image à 0,80 contre le matériau
d'origine de Raider.

Reste ouvert : reporter 0,70 dans le vrai projet Raider, à la main de l'utilisateur. Lot suivant : 6.5h.

## 2026-12-22 — Lot 6.4h : sol mouillé de Raider

Fait : gravier, allées, terre et terrasse suivent l'humidité du sol de Raider. Un seul matériau (`materiau_sol.py`), dupliqué
du parent commun de ces sols. L'éclat part à mi-séchage, la teinte à la fin. Le même script installe le tout dans un projet
(`SOL_INSTALLER=1`), avec la teinte de façade du lot 6.4g. Aucun changement du plugin, du lecteur Web ni du raccord C++.

Luminance du sol trempé par rapport au même sol sec, après la pluie, façade à 0,70 :

| Zone | Avant | Après | À moitié sec |
| --- | --- | --- | --- |
| gravier au soleil | 1,01 | 0,52 | 0,77 |
| gravier à contre-jour | 1,00 | 1,02 | 0,86 |
| terrasse à l'ombre | 0,95 à 1,04 | 0,52 à 0,65 | 0,80 à 0,84 |

Sous l'orage, sol traité contre sol d'origine : 0,33 à 0,63.

Échec corrigé : avec une rugosité × 0,75, le gravier trempé devenait lisse à contre-jour, 2,13 fois plus clair que sec, et le
grain disparaissait (contraste 0,077 à sec, 0,046 trempé). À × 0,92 : 1,02 et 0,086.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Emplacements repris par l'essai | réussi | 26, dont 21 d'allées |
| Humidité 0 = sol d'origine | réussi | gravier 1,00 à 1,01 ; terrasse 1,01 à 1,04, comme l'original recapturé (1,01 à 1,06) |
| Installation dans la copie de Raider | réussi | 6 fichiers modifiés, 3 créés ; mêmes luminances que l'essai à 0,04 près |
| Seconde installation | réussi | refusée, aucun fichier changé |
| Coût GPU, vue large, 8 paires alternées | aucun surcoût décelé | percentile 2 : écarts de −0,62 à +0,14 ms, médiane −0,00 ms, pour 8,3 ms |

Le bruit du coût GPU dépasse 0,1 ms sur la plupart des paires : un surcoût plus petit passerait inaperçu.

Vu sans être étudié : sur deux captures, l'ombre de la tête du personnage manque. La seconde fois, seul l'éclat du gravier
avait changé. Origine inconnue.

Non traité : pelouses et herbe, flaques, endroits abrités (l'humidité est la même partout). Non mesuré : durée réelle du
séchage, autres heures que midi, vrai projet Raider. La copie de Raider a été rétablie après l'essai d'installation.

Reste ouvert : lancer l'installation dans le vrai projet, à la main de l'utilisateur. Lot suivant : 6.5h.

## 2026-12-22 — Lot 6.5h : évaluation des supports visibles sur le Web

Fait : l'évaluateur TypeScript coûte 2,6 à 3 fois moins, et sa sortie est identique au bit près. Trois changements : un index
par seconde évite de parcourir les 4 151 pistes de chaque plante ; le segment courant de chaque goutte est rangé dans une
place à elle ; la surface sous une goutte posée est calculée une fois par segment. L'index et l'échantillonneur au repos sont
partagés entre les lecteurs d'un même fichier.

Constaté : la fiche proposait d'évaluer une image sur deux. Le profil a montré mieux : 95 % des gouttes affichées de la plante
et 93 % de celles du personnage sont posées, et tout était recalculé à chaque image. Ni saut d'image, ni WebAssembly.

50 plantes, 35 visibles, 19 900 gouttes, 2 560 × 1 440, passages avant et après alternés, poste calme :

| Mesure | Avant | Après |
| --- | --- | --- |
| Évaluation moyenne, WebGPU | 4,6 à 5,0 ms | 1,6 à 1,7 ms |
| Évaluation moyenne, WebGL2 | 4,6 à 4,7 ms | 1,5 à 1,6 ms |
| p95, WebGPU | 5,1 à 7,9 ms | 1,9 à 2,0 ms |
| p95, WebGL2 | 5,0 à 5,2 ms | 1,7 à 1,9 ms |
| p99, WebGL2 | 5,5 à 6,9 ms | 1,9 à 2,1 ms |

Passages mis à part : par moments le fil entier tourne environ 1,7 fois plus lentement, et le rendu de three.js ralentit en même
temps. Vu une fois avant (7,8 ms de moyenne) et deux fois après (2,7 ms, p95 de 3,2 et 3,4 ms). Cause non établie.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Ancien et nouveau évaluateur, 9 fichiers | réussi | 21 600 images, 40 millions de gouttes, 0 écart ; sauts, lecture arrière, support animé, tampon trop petit |
| Fichiers altérés au hasard, jusqu'à 16 copies | réussi | 2 508 fichiers joués, 0 écart ; boucles de plus de 256 s : 539, 0 écart |
| `load-report.mjs`, WebGL2, 3 paires | seuil du fil de jeu non tenu | +1,9 ms au p95 pour un seuil de 1,0 ms |
| `load-report.mjs`, WebGPU, 3 paires | indéterminé | +2,6 ms [2,0 ; 3,6], première paire ralentie |
| Tests, Rattle, `run-web`, `run-cycles`, `run-material` | réussi | 172 tests, 952 354 comparaisons |
| 10 personnages animés | gain non établi | médianes de 8,6 à 13,3 ms avant, 7,4 à 12,2 ms après ; dans Node, −28 % |

L'objectif de la fiche (2 ms) est tenu. Le budget de 1 ms du §11 ne l'est pas pour 50 plantes : la règle « réussi, non
indéterminé » n'est donc pas remplie à la lettre. Le changement est gardé, car les plages avant et après ne se touchent pas,
le p99 baisse, et l'image est la même.

Mémoire : un lecteur de plante prend 92 Kio de plus dans l'évaluateur et 183 Kio de moins pour l'échantillonneur, maintenant
partagé. Pour un personnage seul, environ 1,5 Mio de plus, pour un fichier de 24 Mo. Premier lecteur d'un fichier : 1 à 5 ms
de préparation pour la plante, 9 à 17 ms pour le personnage ; les suivants, moins de 1 ms.

Échecs en route : une première table à adresses partagées ne gagnait que 10 à 25 %, car des gouttes s'y chassaient l'une
l'autre. Le premier index triait avec un comparateur : 46 à 72 ms au chargement du personnage. Le test de robustesse lisait un
champ privé supprimé ; il contrôle maintenant les positions. Deux gardes du nouveau cache n'avaient aucun test : un test ajouté.

Non mesuré : scène mixte avec la version finale, effet sur un processeur plus modeste. Lecteur C++ d'Unreal inchangé, tests
Unreal non relancés.

Reste ouvert : la pose des personnages sur le Web (environ 7,5 ms pour 10). Lot suivant : 6.5f.

## 2026-12-23 — Lot 6.5f : coût GPU des gouttes sur le Web

Fait : les gouttes de tous les supports lisent le même nœud de fond (`viewportTexture` partagé, `dropMaterial.ts`). L'image
est copiée une fois par rendu, au lieu d'une fois par support.

Constaté : `viewportSharedTexture` partage la texture, pas la copie. Three.js la refait pour chaque nœud, donc pour chaque
matériau de gouttes : 50 copies de l'écran par image pour 50 plantes, y compris les 15 hors champ. En WebGPU, chaque copie
termine la passe et la rouvre, avec l'anticrénelage résolu puis rechargé : 0,1 à 0,2 ms à 2 560 × 1 440. C'est toute la
différence entre WebGPU et WebGL2 qui ouvrait ce lot.

GPU des gouttes (`full` − `nodrops`), `load-report.mjs`, WebGPU :

| Scène | Avant | Après |
| --- | --- | --- |
| 50 plantes, 19 765 gouttes | +7,4 ms [7,3 ; 7,6] | +1,0 ms [0,8 ; 1,3] |
| 10 plantes | non mesuré | +0,33 ms [0,24 ; 0,40] |
| `mixed` | +0,62 ms [0,60 ; 0,63] | +0,42 ms [0,37 ; 0,47] |

GPU total à 50 plantes, p99 : 12,2 ms avant, 3,6 et 3,7 ms après. `mixed` : 2,4 puis 1,9 ms. Mémoire inchangée (280,8 et 85,1 Mo).

Sonde temporaire, 50 plantes, variantes alternées dans la même session, GPU total médian :

| Variante | WebGPU | WebGL2 |
| --- | --- | --- |
| 50 copies | 7,3 à 14,1 ms | 5,1 à 7,3 ms |
| une copie | 2,0 à 2,5 ms | 2,7 à 3,5 ms |
| aucune copie | 1,9 à 2,2 ms | 2,7 à 3,3 ms |
| aucune copie, gouttes de rayon nul | 1,9 à 2,3 ms | 2,5 à 3,3 ms |
| sans gouttes | 1,4 ms | 2,0 à 2,5 ms |

Le reste vient donc des sommets et des appels de dessin, pas de la surface couverte ni de la lecture du fond. Maillage non
allégé : 50 plantes dépassent encore 0,5 ms, mais 10 plantes et `mixed` passent dessous.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Image avant et après, 3 instants, 2 moteurs | changée, acceptée | 30 à 383 pixels sur 3,7 millions s'écartent de plus de 16 sur 255 |
| Nouveau paquet contre ancien paquet limité à une copie | réussi | écart maximal de 1 sur 255 |
| Test « une seule copie par rendu » | réussi | échoue sur l'ancien code (2 références au lieu de 1) |
| Tests, types, lint, Rattle | réussi | 173 tests, 952 354 comparaisons |
| `run-web`, `run-cycles`, `run-material` | réussi | deux moteurs |
| `load-report.mjs`, fil de jeu, 50 plantes et `mixed` | échoué, avant comme après | seuils de 1,0 et 1,5 ms ; ce lot n'y touche pas |

L'image change : une goutte ne montre plus à travers elle les gouttes d'un autre support, seulement le décor. Unreal fait déjà
ainsi (`SceneColor`). Accord demandé et reçu avant le commit, captures à l'appui. Même effet pour un objet transparent de
l'hôte dessiné entre deux champs de gouttes (`renderOrder` 2 ou plus) : non testé.

Non mesuré : personnages animés seuls, 10 plantes avec l'ancien paquet, autre carte graphique. Unreal n'est pas concerné, ses
tests n'ont pas été relancés. Pendant ces passages, l'évaluation sur le fil principal a varié de 1,7 à 2,9 ms à code égal : le
ralentissement noté en 6.5h, cause toujours inconnue.

Reste ouvert : les supports hors champ dessinent encore leurs gouttes (environ 0,15 ms sur 50 plantes). L'humidité coûte 1,09 ms
à 50 plantes, au-dessus du seuil de 6.5e. Lot suivant : 6.5d.

## 2026-12-23 — Lot 6.5d : personnages d'Unreal évalués en même temps

Fait, dans cet ordre de gain :

1. Une seconde fonction de tick (`SkinnedKickTick`, début de `TG_PostUpdateWork`, `bHighPriority`) lance la tâche de chaque
   personnage quand la pose de l'image est connue. Le tick principal attend et écrit. Les personnages ne se suivent plus.
2. Les matrices des instances (pose courante et précédente) sont préparées dans la tâche. Le fil de jeu ne fait que les copier.
3. Une goutte posée ne relit plus la surface pour sa seconde clé : 93,6 % des gouttes du personnage, 95,4 % pour la plante.

Constaté : les deux expériences de la fiche ne servent pas. Le personnage utilise 2 350 sommets du proxy sur 2 546 à chaque
image : poser les seuls sommets utiles ne gagne rien. Évaluer un personnage éloigné une image sur deux donnerait un retard, et
n'est plus nécessaire. `-Load` attendait la fin des autres Unreal du poste : passages lancés à la main, courts, avec d'autres
séances actives.

Composant (évaluation, instances, matériaux), ancien code puis nouveau, 2 560 × 1 440, 400 à 1 000 images par état :

| Scène | Moyenne | p95 | Fil de jeu p95, full − bare | Fil de jeu p99 |
| --- | --- | --- | --- | --- |
| 1 personnage | 0,58 → 0,49 ms | 0,80 → 0,65 ms | 1,1 → 0,7 ms | 3,1 → 2,6 ms |
| 2 personnages | 1,04 → 0,64 ms | 1,38 → 0,86 ms | 1,8 → 1,2 ms | 3,7 → 3,1 ms |
| 10 personnages | 3,5 → 1,2 ms | 4,4 → 1,6 ms | 5,3 → 2,1 ms | 8,4 → 4,4 ms |
| `mixed` | 0,56 → 0,47 ms | 0,76 → 0,66 ms | 0,7 → 0,8 ms | 2,7 → 2,9 ms |
| 50 plantes | 0,47 → 0,42 ms | 0,71 → 0,55 ms | 1,8 → 1,9 ms | 3,7 → 3,6 ms |

Étapes à 10 personnages, moyenne du composant : 2,9 à 3,5 ms au départ, 1,7 ms avec le lancement groupé seul, 1,2 ms avec les
trois changements. Le premier changement a aussi été comparé dans le même exécutable (`DropSweat.Async` à 0 puis 1, en
alternance) : 3,6 et 5,7 ms contre 1,7 et 1,7 ms.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Tests Unreal | réussi | 40 / 40 |
| Nouveau test `DropSweat.Skinning.Async` | réussi | deux personnages animés : retard 0 cm, 49 242 instances suivies, aucune pose précédente fausse |
| Le test échoue sans la correction | réussi | lancement trop tôt : retard de 1,14 cm ; pose précédente fausse ; prérequis tardif ignoré |
| Captures animées à pas fixe, tâche de fond contre `DropSweat.Async=0` | réussi | identiques au pixel |
| Captures fixes, ancien code contre nouveau (personnage, rebord, plante) | réussi | écart moyen de 0,01 à 0,14 sur 255, comme entre deux lancements |
| `-Cycles`, 10 cycles | échoué | mémoire +2,02 % pour une limite de 2 % |
| `-Cycles`, 40 cycles | réussi | +0,71 % du 21e au dernier, objets revenus : chauffe, pas de fuite |
| Fil de jeu, 10 personnages, seuil de 1,5 ms | échoué | 2,1 ms, dont environ 0,7 ms de mise à jour des instances par le moteur en fin d'image |

Le test ne prouve pas l'utilité de `bHighPriority` : sans lui, les deux lancements passaient quand même en premier. Il reste, car
c'est l'usage prévu par le moteur.

Non mesuré : la règle des trois paires du jalon (une ou deux paires ici), un processeur plus modeste. Paquet Shipping non refait,
copie de Raider non mise à jour. Une pose changée dans `TG_PostUpdateWork` sans prérequis déclaré n'est pas suivie dans la même
image ; l'ordre n'était déjà pas garanti avant. TypeScript inchangé, ses tests n'ont pas été relancés.

Reste ouvert : pose des personnages sur le Web (environ 7,5 ms pour 10). Lot suivant : 6.5e.

## 2026-12-23 — Lot 6.5e : humidité du Web, un seul calcul par pixel

Seuil du lot : 0,4 ms d'humidité en plein écran. Mesuré avant : 1,1 ms à 50 plantes en WebGPU.

Cause trouvée en lisant le WGSL produit, pas prévue par la fiche. Dans three r187, une valeur construite à l'intérieur d'un
`select()` ou d'un `If` n'est visible que dans ce bloc. Chaque usage extérieur la recalcule. Deux `select()` se cumulaient :

- la vue de diagnostic choisissait entre du noir et la couleur finale : toute l'humidité était calculée dans ce bloc, puis une
  seconde fois pour la rugosité et la normale ;
- `wetOverride` choisissait entre une constante et la carte : les quatre texels étaient relus après le bloc.

Total : 16 lectures de la carte par pixel au lieu de 4, et la buée et le givre calculés deux fois, même éteints.

Fait :

1. Le diagnostic multiplie la couleur par 0 ou 1. Les quatre texels sont des variables.
2. Humidité, buée et givre sont calculés sous condition (`If` sur des uniformes). Aucune variante de shader ajoutée.
3. `run-material.mjs` compte les lectures de la carte dans le shader compilé : 4 attendues.

GPU de l'humidité (`nodrops` − `bare`), 2 560 × 1 440, ancien et nouveau code en alternance dans le même navigateur, 80 à 100
images par passage, médiane et étendue de 3 ou 4 passages :

| Scène | Avant | Après |
| --- | --- | --- |
| 50 plantes, WebGPU | 1,1 ms (1,1 à 1,4) | 0,12 ms (0,11 à 0,31) |
| 10 plantes, WebGPU | 0,7 ms (0,3 à 1,0) | 0,10 ms (0,03 à 0,18) |
| `mixed`, WebGPU | 0,8 ms (0,7 à 0,9) | 0,10 ms (0,04 à 0,11) |
| 10 personnages, WebGPU | 1,5 ms (0,6 à 1,5) | 0,2 ms (0,1 à 0,4) |
| 50 plantes, WebGL2 | 3,9 ms (1,4 à 5,7) | 0,5 ms (0,2 à 0,7) |

Une autre séance dessinait avec trois Chrome pendant les mesures. Les valeurs « avant » de 10 plantes et de `mixed` sont donc
plus hautes que celles notées dans la fiche (0,26 et 0,28 ms). Le rapport avant / après, lui, est mesuré en alternance.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Image, ancien contre nouveau, 36 réglages (humidité, buée, givre, séchage, niveau lointain, diagnostic) | réussi | écart max 0,25/255 en WebGPU et 0,31/255 en WebGL2, sur quelques pixels de silhouette |
| Même comparaison en rendu logiciel | réussi | écart max 0,06/255 |
| `run-material.mjs` | réussi | 20/20, formule 144 valeurs, 4 lectures |
| Le nouveau contrôle échoue avec l'ancien shader | réussi | 16 lectures dans les deux moteurs |
| Types, lint, tests | réussi | 173 tests |
| `run-web.mjs`, `run-cycles.mjs` | réussi | deux moteurs, aucune erreur |

Unreal n'est pas modifié : le HLSL de l'humidité coûte 0,19 à 0,27 ms, sous le seuil, et l'image ne change pas.

Échec en route : la première comparaison d'images donnait des écarts partout. `fakeWetTexture` tire ses traînées au hasard ;
avec un tirage fixé, les images sont identiques.

Non mesuré : la part de chaque changement, le coût avec buée et givre allumés, le temps de compilation du shader, un GPU plus
modeste.

Lot suivant : 6.6a.

## 2026-12-23 — Lot 6.6a : projet du Studio enregistré et relu à l'identique

Fait :

1. `project.ts` : écrit, lit et contrôle un `.dsproj.json`, sans accès au navigateur. Tout le fichier est contrôlé, bornes
   comprises, avant d'appliquer quoi que ce soit.
2. `projectIO.ts` : Ctrl+S et Ctrl+O. Le même fichier est réécrit sans redemander, tant que le support affiché est le même.
3. Le modèle est désigné par son SHA-256. S'il manque, le Studio le demande. Un homonyme différent est refusé.
4. Le maillage du solveur est contrôlé avant de retirer l'ancienne scène.
5. Après un nouveau bake, le bilan dit si le fichier est identique à celui noté dans le projet.
6. La mémoire du masque dans le navigateur dépend maintenant du contenu du maillage. Deux modèles homonymes ne partagent plus
   leur masque. Un masque de l'ancienne clé est repris une fois.

Écarts avec la fiche : masque en flottants et non en octets, sinon le bake change ; instant de la simulation non enregistré.
Liste complète dans `6.6-studio.md`.

Défaut plus ancien trouvé par la recette, corrigé dans un commit séparé (`336eef4`) : `pane.refresh()` de Tweakpane arrondit au
pas du curseur toute valeur changée par le programme, la réécrit, puis l'annonce comme un geste. Le projet était écrasé juste
après son ouverture. Un modèle déposé était aussi chargé deux fois.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Tests | réussi | 178, dont 5 nouveaux |
| `run-studio.mjs` | réussi | 34/34, dont 13 nouveaux |
| Peindre, baker, enregistrer, page neuve, rouvrir, rebaker | réussi | même SHA-256, 5 876 020 octets ; caméra à 0 m d'écart |
| Modèle homonyme, projet tronqué, autre version, maillage changé | réussi | refusés, état inchangé |
| Personnage animé (contrôle temporaire) | réussi | même empreinte des entrées |
| Projet et modèle déposés ensemble | réussi | échouait d'abord : le modèle, ouvert seul, remplaçait le projet |
| Contrôle du panneau avec l'ancien code | échoue, comme voulu | réglages réécrits, caméra replacée |
| `test-studio-61a.mjs`, types, lint | réussi | |

Échecs en route : deux passages de `run-studio.mjs` ont dépassé leurs délais pendant qu'un autre Unreal occupait le GPU ; relancés,
ils passent. Une sauvegarde ratée a effacé des modifications non commitées de ce lot, refaites depuis les scripts d'édition.

Non vérifié : les vraies fenêtres d'enregistrement de Chrome (remplacées par un fichier de test, le navigateur étant sans
fenêtre), Firefox et Safari.

Limite : hors projet, la mémoire du navigateur garde le masque arrondi à 1/255. Après un changement de scène et retour, un nouveau
bake diffère un peu. Rouvrir le projet redonne le masque exact.

Granularity (simulateur de grains, GPL-3.0) lu pour ses idées, sans copie de code. Repris ici : contrôle complet et borné avant
d'appliquer, réécriture sans fichier à moitié écrit. Noté pour plus tard : gouttes lointaines en un triangle (`6.5-performance.md`).

Lot suivant : 6.6b.

## 2026-12-23 — Lot 6.6b : annuler et rétablir

Fait : le Studio annule et rétablit les gestes. Ctrl+Z, Ctrl+Maj+Z, Ctrl+Y, et deux boutons dans la barre du bas.

- Un geste donne une entrée : curseur glissé, trait de pinceau, remplissage, inversion, ambiance avec tous ses paramètres.
- Revenir aux réglages d'un bake le repasse de « obsolète » à « prêt », sans recalcul.
- Limites : 200 entrées ou 64 Mo. Changer de modèle, de scène ou d'inclinaison vide l'historique.
- Pendant une frappe dans un champ, Ctrl+Z reste au navigateur.

Écarts avec la fiche : 200 entrées et non 100. Détail dans `6.6-studio.md`.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Tests | réussi | 181, dont 3 nouveaux ; 200 gestes au hasard avec graine, chaque état intermédiaire retrouvé |
| `run-studio.mjs` | réussi | 38/38 deux fois, dont 4 nouveaux ; six gestes réels à la souris et au clavier, empreinte et réglages identiques |
| `test-studio-61a.mjs`, types, lint | réussi | |
| Barre du bas en 1280 × 720 | vue sur capture | boutons lisibles, avis au-dessus |

Échecs en route :

- La graine change deux champs. Un glissé donnait plusieurs entrées. Le contrôle dans le navigateur l'a trouvé, pas les tests. Un
  geste se reconnaît maintenant à la liste de tous les champs changés.
- « Ctrl+O rouvre le projet » a échoué deux fois, et deux passages ont dépassé leurs délais, machine chargée. Seul, Ctrl+O répond en
  0,5 s, quatre fois sur quatre. Les contrôles du 6.6b passent donc après les autres, et le délai de Ctrl+O va de 10 à 30 s.

Non vérifié : le test des 200 gestes utilise des réglages simples, pas le vrai panneau ; dans le navigateur, six gestes seulement.
Le temps d'une annulation sur un grand maillage n'est pas mesuré.

Lot suivant : 6.6c.

## 2026-12-23 — Lot 6.6c : comparaison synchronisée

Fait : un rideau partage l'écran. A, à gauche, est une boucle gardée avec son aspect. B, à droite, est la simulation ou le fichier
courant. Même caméra, même instant, même pose, même lumière. Touche C, dossier « Comparer A | B », ralenti × 0,1 et × 0,25.

Constaté : `setScissor` ne convient pas. Dans Three.js r187, il découpe aussi la passe principale, donc une goutte proche du rideau
lirait un fond vide. Deux rendus complets dans des textures le remplacent.

Deux défauts plus anciens trouvés en route, corrigés dans des commits séparés :

- `603b375` : un fichier affiché prenait l'angle de contact et le séchage du panneau, pas les siens.
- `c1f1554` : un personnage exporté en pause restait en pose de repos à l'écran.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| A contre A, rideau au milieu et aux deux bords, WebGPU | réussi | 0 octet d'écart avec l'image simple |
| Même contrôle, WebGL2 | réussi | aucun écart de plus d'un cran sur 255 |
| Aspect de B changé, puis B en simulation | réussi | 0 à gauche ; 60 230 et 64 822 octets changés à droite (WebGPU) |
| Personnage animé, A contre A (contrôle temporaire) | réussi | 0 octet, WebGPU |
| Export pendant une comparaison | réussi | même image ensuite |
| A remplacée quatre fois | réussi | 17 textures à chaque fois |
| `run-studio.mjs` | réussi | 49/49 deux fois, dont 11 nouveaux |
| Tests, `test-studio-61a.mjs`, types, lint | réussi | 181 tests |

Échecs en route :

- Chaque nouvelle A laissait une texture. Three.js garde une copie du fond par cible de rendu. Les deux cibles servent maintenant
  toute la séance.
- WebGL2 : un ou deux octets bougent d'un cran d'une image à l'autre, en pause, même sans comparaison. Le contrôle l'admet.
- Le contrôle des textures a échoué une fois, lu avant le premier rendu de A. Il attend maintenant six images.

Non mesuré : le coût en temps. La scène est rendue deux fois tant que le rideau est affiché.

Limites : pas de retour en arrière image par image. Changer un réglage du solveur relance la simulation, donc A repart au même
instant qu'elle. La comparaison n'est pas enregistrée dans le projet.

Lot suivant : 6.7.

## 2026-12-23 — Jalon 6.7 : recette finale, EN COURS (mise en pause)

Pause demandée par l'utilisateur. Aucun verdict n'est rendu. Le code du plugin et du lecteur n'a pas changé depuis `56b4f07`.

Outils ajoutés : `pnpm assets`, `tools/film` (films WebGPU, Unreal et WebGL2 côte à côte), option `-DropSweatFilm` de l'hôte, modes
`film` et `eclair` de l'essai Raider. `build.ps1 -Shots`, `-Bench` et `-Witness` n'ouvrent plus de fenêtre.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Clone Web neuf | réussi | 181 tests, types, lint, 41/41, parité exacte, `run-web`, `run-material`, `run-cycles`, `test-studio-61a` |
| `pnpm assets` dans ce clone | réussi | 11 fichiers identiques à l'octet, 7 min 25 s |
| Clone Unreal neuf | réussi après `pnpm assets` | 40 tests, paquets Development et Shipping, 4 témoins, 0 écart Niagara |
| `run-pipeline.mjs` | réussi | 19/19, captures hors écran |
| `run-studio.mjs`, seul | réussi | 49/49 |
| `build.ps1 -Cycles` | terminé, code 0 | rapport `cycles-ue-20261223-221001.json`, à relire |
| `bench:live` | mesuré | canette 2,1 ms ; tête 4,2 ms ; tête skinnée 5,5 ms (budget 4) |
| `-Load plant`, 1, 10, 50 | réussi, réussi, échoué | p95 du composant 0,065, 0,204, 0,916 ms ; fil de jeu +0,16, +0,40, +2,40 ms pour 1,0 |
| `-Load character`, 1 et 10 | réussi, échoué | fil de jeu au p95 : +1,04 et +2,74 ms pour 1,5 |
| `-Load mixed` | non mesuré | arrêté en cours pour la pause |
| `run-load.mjs`, WebGPU et WebGL2 | non mesuré | |
| Films du démonstrateur | regardés | mêmes gouttes aux mêmes instants dans les trois rendus |

Défauts trouvés, non corrigés ici (la fiche l'interdit) :

- Feuille : goutte couchée au bord, dans les trois rendus. Lot 6.4d.
- Canette, Web : trous de la buée étirés et rangés en lignes. Lot 6.4e.
- Raider, visage à 1,1 m : gouttes noires pendant un éclair naturel. Nouvelle fiche 6.4i, cause supposée, non prouvée.
- Raider, vitre : gouttes présentes mais invisibles sous l'orage. Personnage à 3,5 m : rien de visible.
- Vitre sur le Web : gouttes fixes trop rondes, coulures presque droites, trace à peine visible.
- Gel d'une goutte qui court : un saut de 0,58 cm au plus, sur une seule image, dans les deux moteurs. Lot 6.1b.

Échec en route : la course du personnage n'a pas été filmée. Le script envoyait W et A, le jeu attend ZQSD. Corrigé, non rejoué.

Pour reprendre :

1. `bash target/reprise-67/bancs.sh`, seul : charge `mixed`, charge Web, puis film de la course.
2. Vérifier le mode live et les deux README : retirer les vieilles mesures (plugin : « Coûts mesurés » ; racine : coûts de `bench:live`),
   garder les seules configurations vérifiées, écrire la limite de la boucle rejouée dans Unreal.
3. Écrire le dossier de livraison (SHA-256, cadrages de `tools/film/out/cadrages.json`, temps, écarts entre moteurs) et le tableau
   de verdicts avec la colonne « Livraison B ».
4. Cocher le GUIDE et le plan, faire le commit `Jalon 6.7 : décision de livraison B`, supprimer `target/B67` et le clone Web temporaire.

## 2026-12-25 — Feuille de route : audit contrôlé, jalon 6.9 et étape 7

Fait : un second agent a relu le code et proposé une suite. Ses remarques ont été contrôlées une par une, sans carte graphique. Le plan
et les fiches sont à jour. Aucun code n'a changé.

Décision : corriger avant de finir la recette 6.7. Elle a déjà trouvé trois défauts éliminatoires, et toute correction rendrait ses
mesures périmées. Le jalon 6.9 passe donc avant 6.7. Le solveur et la charge vont dans l'étape 7.

| Contrôle (essai temporaire, retiré) | Résultat | Valeur |
| --- | --- | --- |
| Clip, os sous un parent qui n'est pas un os | défaut prouvé | translation 2 au lieu de 11 |
| Clip, enfant listé avant son parent | défaut prouvé | 2 au lieu de 11 |
| `raycast` vertical au-dessus des sommets d'une grille | défaut prouvé | 49 manqués sur 49 ; 0 avec 1e-9 d'inclinaison |
| Fichier de version 0 | défaut prouvé | accepté par le lecteur TypeScript |
| Impacts à l'intensité 0, 5 s de `ledge-storm` | défaut prouvé | 3 impacts, 0 goutte |
| Clés au même tick | non reproduit | 0 dans 36 fichiers |

Constaté : `character.glb` échappe au défaut du clip, ses parents sont calculés d'abord. Le brouillard de hauteur n'explique pas
les gouttes noires de Raider : la copie du fond le contient déjà. La fiche 6.4i commence maintenant par l'ordre de dessin.

Non contrôlé : plusieurs remarques sur le solveur, la carte des traînées et le Studio. Les fiches le disent.

Reste ouvert : questions Q7 (impacts des gouttes invisibles) et Q8 (nouvelle référence du solveur). Lot suivant : 6.9a.

## 2026-12-25 — Lot 6.9a : modèles et fichiers quelconques

Fait : un clip dont les os sont rangés sous une armature donne la bonne pose. Les deux lecteurs refusent la version 0 et les nombres
non finis de `PXPS`, `PXUV` et `ARCS`, avec le même message.

Constaté : le calcul du parent écrasait la matrice locale de l'os (`clip.ts`). Le Studio et la ligne de commande partagent ce calcul :
les deux étaient faux, donc leur accord ne prouvait rien. Le nouveau test compare les deux au squelette joué par Three.js.
Les deux lecteurs acceptaient NaN et l'infini.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Pose contre Three.js : racine, armature, enfant listé d'abord, les deux | réussi | écart < 5e-6 ; trois cas sur quatre échouent sans la correction |
| Version 0 et 2, NaN et infini, lecteur TypeScript | réussi | la version 0 et les nombres non finis étaient acceptés avant |
| `DropSweat.Robust.Format` | réussi | échoue sans la correction |
| Tests, types, lint, `verify:rattle` | réussi | 189 tests, contrat de version ajouté |
| `build.ps1 -Build -Test` | réussi | 40 tests |
| `pnpm assets` | réussi | 10 fichiers `.dsweat` et `.glb` identiques à l'octet |
| Fichiers `.dsweat` déjà présents | réussi | 55 acceptés, aucun refusé |

`pnpm assets` ne lit aucun clip : le personnage animé fabrique sa pose lui-même. C'est le test contre Three.js qui couvre `clip.ts`.

Non mesuré : un vrai modèle exporté de Blender ou de Mixamo. Le test construit un glb avec la même hiérarchie. Une boucle animée
bakée avant ce jour depuis un tel modèle est à refaire.

Lot suivant : 6.9b.

## 2026-12-25 — Lot 6.9b : composant Unreal, reprises et dégel

Fait, premier commit : un abonné d'`OnEvaluated` peut appeler `Seek`, `SyncToClipTime` ou `Refresh`, ou détruire le composant. Un
`Refresh` demandé pendant la diffusion attend la fin de la mise à jour en cours, et n'est fait qu'une fois.

Fait, second commit : la copie gelée d'une goutte a sa propre identité (`Source` négative, `~source` de sa piste). `Id` ne change pas.

Constaté : la fiche ne prévoyait que la relance sans fin. Le test a montré deux autres défauts. Un `Refresh` pendant la diffusion
d'une évaluation en tâche de fond perdait des emplacements déjà préparés : jusqu'à 64 instances ne correspondaient plus à la trame.
Un composant détruit par l'abonné recréait ses deux ISM et remouillait son support.

| Contrôle | Résultat | Avant la correction |
| --- | --- | --- |
| `Robust.Reentry`, `Seek` puis `Refresh` à chaque diffusion | réussi, 2 diffusions au plus (4 si `Refresh` conclut la tâche) | sans fin, débordement de pile |
| `Robust.Reentry`, `Refresh` à chaque tick, 120 images | réussi, 0 instance fausse | 64 au pire |
| `Robust.Reentry`, composant détruit par l'abonné | réussi, 0 ISM, support sec | 2 ISM recréés, support mouillé |
| `Robust.ThawSlots`, boucle arrêtée, 30 images de dégel | réussi, aucun saut | 116 sauts, 5,7 cm au pire, 108 identités en double |
| `build.ps1 -Test` | réussi, 42 tests | |
| `-Cycles` | réussi, objets revenus à 59 594, mémoire + 1,75 % du 3e au 10e cycle | |
| `-Package -Witness` Shipping, ISM puis Niagara `drops` | réussi, 0 écart de compte, d'étiquette ou de position ; retard au squelette 0,57 cm | |

Web : il n'a pas de vecteurs de mouvement, donc pas ce défaut de dégel. Rien à y changer.

Non fait : les impacts des gouttes invisibles (Q7 sans réponse, le comportement actuel reste). Non mesuré : l'effet visible du dégel
sous TSR, et le coût. La table des emplacements double, soit 8 octets de plus par source. Une autre session Unreal tournait pendant
`-Cycles` et le témoin ; leurs verdicts ne dépendent pas du temps.

Lot suivant : 6.9c.

## 2026-12-25 — Lot 6.9c : pont météo de Raider

Fait, dans `docs/integration/raider/` et dans la copie du jeu :

- Un porteur sans matériau ne suspend plus ses gouttes (`bPauseWhenNotRendered` coupé par `SetCarrierMaterial`).
- Au premier relevé, un support sous abri ou sans pluie est sec d'emblée. Avant ce relevé, rien n'est mouillé. Sous abri, une pluie
  qui forcit ne remouille plus le support.
- `AddDropsTo` ne modifie plus `bFollowRain`. Des gouttes posées avec `bRain` faux portent une étiquette que la météo respecte :
  c'est plus court que deux ponts, et un même acteur peut porter sueur et pluie.

Contrôle : nouveau mode `pont` de `essai.py`, joué dans la copie de Raider, hors écran, 1280 × 720, avant puis après.

| Contrôle | Avant | Après |
| --- | --- | --- |
| Porteur sans matériau, 6 s après la pose | suspendu, 0 goutte sur 806 bouge en 1 s | 73 à 80 sur 825 bougent, comme le porteur visible (78 à 80) |
| Support posé sous abri pendant l'orage | mouillé 287 images, 0,97 au pire | 0 image mouillée |
| Sueur réglée à 0,4, puis pluie ajoutée au même visage | sueur à 1,0 | sueur à 0,4, pluie à 1,0 |
| Pluie 0,7 à 1,0 pendant le séchage sous abri | non mesuré | l'eau baisse à chaque image, de 0,70 à 0,20 en 4 s |
| Après la pluie, 5 s | non mesuré | intensité gardée à 1,0, sécheresse 0,175 |

Coût du porteur caché, caméra tournée (médiane de 60 images, 6 000 gouttes, niveau 0) : 0,20 ms de fil de jeu et 0,44 à 0,48 ms de
tâche de fond, contre 0 avant. C'est le prix d'un porteur que le moteur ne dessine pas. Un porteur visible reste suspendu hors champ.

Constaté : une autre session Unreal tournait pendant le premier essai (chargement de 265 s). Les temps ci-dessus sont indicatifs.
Le plugin de la copie est maintenant celui des lots 6.9a et 6.9b.

Non fait : rien n'est livré au vrai projet Raider, que ce lot n'a pas ouvert. Non regardé : un porteur caché au niveau 1.

Lot suivant : 6.4i.

## 2026-12-25 — Lot 6.4i : gouttes sous la brume

Décision : Q7 est fermée, réponse non. L'utilisateur a laissé le choix. Les impacts des gouttes invisibles restent donc remontés.

Défaut reproduit dans la copie de Raider sur un éclair figé, avec le nouveau mode `voile` de `essai.py`. La cause supposée par la
fiche était fausse. La brume n'est pas une nappe translucide, c'est un effet plein écran du ciel, posé avant le flou de profondeur.
Le matériau des gouttes gardait la passe par défaut du moteur, dessinée après. La goutte recouvrait donc la brume par un fond lu
avant elle.

Correction : une ligne, `TranslucencyPass = MTP_BeforeDOF` dans `BuildDropMaterial`, puis ressources régénérées. Elle vaut pour les
ISM et pour Niagara, qui partagent ce matériau. L'hôte gagne `-DropSweatHaze` et `-DropSweatDof` pour reproduire les deux cas.

| Contrôle | Avant | Après |
| --- | --- | --- |
| Raider, éclair figé, visage : pixels plus sombres que la peau voisine (plus de 15/255) | 3 372 | 9, comme sans gouttes |
| Hôte, personnage, brume 0,6 : écart le plus sombre avec le même support sans goutte | 147/255 | 15/255 |
| Hôte, flou de profondeur, netteté loin derrière la peau | gouttes nettes sur peau floue | gouttes floues comme la peau |
| Coût GPU des gouttes, personnage, 2 560 × 1 440, médianes | 0,23 ms | 0,18 et 0,21 ms |

Sans brume, films de 40 images à pas fixe, avant contre après : rebord 0,55/255 en moyenne, pour un bruit de 0,31 à 0,51 entre deux
films identiques ; personnage 0,63, plante 0,34, gel 0,30. Netteté égale à 0,5 % près, pas de traînée sur l'image en mouvement regardée. `build.ps1 -Test` par
filtres : 42 tests réussis.

Web, page temporaire, WebGPU et WebGL2 : brouillard de scène et brume en post-traitement, aucune goutte noire (14/255 au pire en
post-traitement). Une nappe translucide dessinée avant les gouttes laisse leur bord non voilé (44/255 au pire, comme sans nappe) : lui
donner un `renderOrder` supérieur à 2. Rien à changer dans le paquet.

Limites de la mesure : l'éclair d'après est moins fort (clarté du visage 52 contre 84), mais la brume y domine encore (5 sans elle).
La première série de films « brume » était nulle, le matériau de test ne compilait pas ; elle a été refaite.
Constaté, non traité : Niagara lève un `ensure` (`!bEnsureComplete`) quand l'hôte filme des gouttes Niagara, déjà avant ce lot.

Non fait : cycles, paquet Shipping et témoin non rejoués, seul un réglage du matériau change. Le vrai projet Raider n'est pas modifié.
Tests gardés : aucun.

Lot suivant : 6.4d.1.

## 2026-12-25 — Lot 6.4d.1 : goutte couchée au bord d'une feuille

Premier essai, insuffisant : l'allongement `pend` suit la gravité au lieu de la normale, comme la fiche le demandait. L'image a peu
bougé. Lecture des valeurs : les deux gouttes du film ont un `pend` de 0 à 0,16. Leur défaut vient d'ailleurs.

Cause principale : au bord d'un surplomb en pente, le solveur garde la goutte « en glisse » et la fait osciller en travers, sans
qu'elle avance. Le dessin lui donnait une traîne horizontale, étirée jusqu'à 2,7 fois, qui changeait de côté.

| Boucle | Gouttes en glisse relevées | Traîne effacée | dont avançant vraiment (plus de 5 mm en 0,5 s) |
| --- | --- | --- | --- |
| plante | 847 | 464 | 2 |
| personnage | 21 095 | 35 | 1 |
| rebord | 217 | 1 | 0 |

Correction dans la forme seulement, à l'identique en TypeScript, TSL et HLSL (`docs/SHAPE.md`, version 2) : la traîne s'efface
quand la goutte bouge en travers d'un surplomb en pente, et l'allongement pendant suit la gravité. Sol, paroi, plafond et descente
gardent leur traîne. Solveur, fichier et empreintes inchangés.

Film `feuille`, 300 images, autour des deux gouttes du bord : différence moyenne d'une image à la suivante de 3,3 à 3,5 avant, 2,2
après en WebGPU et en WebGL2 ; de 3,1 à 3,6 avant, 1,9 à 2,1 après dans Unreal. Même forme dans les deux moteurs à l'image.
Personnage dans Unreal : écart moyen 0,62/255, du même ordre que le bruit entre deux films. Contrôles : `pnpm typecheck`,
191 tests TypeScript, 42 tests Unreal. Tests gardés : deux, forme pendante et traîne.

Constaté : un test de `packages/three` a échoué une fois, juste après les films, et son nom n'a pas été relevé. Huit passages suivants
ont réussi, dont quatre en même temps. Des tests de ce dossier comparent une durée à un seuil ; c'est une piste, pas une preuve.

Non fait : la position de la goutte tremble encore d'environ 1 mm, c'est le solveur (7.1b). Les facettes de la calotte Web `game`
restent visibles en gros plan (7.3c). Niagara, qui n'a pas la forme par goutte, garde l'ancien allongement. Films `givre` et `lent`
non rejoués avec la version finale.

Lot suivant : 6.4e.0.

## 2026-12-25 — Lot 6.4e.0 : buée ronde sur des UV étirées

Les trous de la buée sont ronds sur la canette, dans les deux moteurs. Une seule échelle, `metersPerUV`, servait aux deux axes des
UV. Il y en a maintenant une par axe.

Premier essai, insuffisant : un rapport moyen par maillage. La canette passait de 3,88 à 2,10 seulement, car ses épaulements et ses
fonds, étirés autrement, faussaient la moyenne. Version gardée : la médiane pondérée par l'aire, pour chaque axe. La zone la plus
étendue est juste.

Mesure : buée seule, vue droite de 2 cm, une centaine de trous par image, médiane de la hauteur sur la largeur. Mêmes valeurs en
WebGPU et en WebGL2.

| Support | Avant | Après |
| --- | --- | --- |
| canette, UV de `LatheGeometry` | 3,88 | 1,00 |
| canette de la démo, UV corrigées | sans objet | 1,00 |
| plan de 40 × 10 cm | 0,25 | 1,00 |
| sphère, à l'équateur | 0,50 | 0,86 |
| plan carré | 1,00 | 1,00, image identique à l'octet |

La taille des trous de la canette est corrigée aussi : les grands font 26 pixels, comme sur le plan (24), au lieu de 20 × 78.

Unreal : canette importée avec les mêmes UV, bouclée par `bake-cli`, liée par `-Bind`. Même image que le Web à l'œil, et trous de
4,0 à 1,1, sur 22 et 12 trous seulement. L'état « avant » vient d'une boucle sans UV, qui garde l'échelle unique. Fichiers d'essai
retirés du projet.

- **Seuil de 10 %.** Un atlas de boîte n'est pas tout à fait carré : jusqu'à 6 % d'écart mesuré sur le personnage et le visage. Sous
  10 %, l'échelle reste exactement 1. Les sept captures `fog53` du Studio ne bougent pas (écart moyen 0,000).
- **Canette de la démo.** `LatheGeometry` donne la même part de V à chaque segment du profil. V suit maintenant la longueur du
  profil, ce qui rend aussi la buée régulière sur les épaulements.
- **Format inchangé.** L'étirement est calculé au chargement, à partir du maillage sur le Web et des UV du fichier dans Unreal.

Contrôles : `pnpm typecheck`, 192 tests TypeScript, 42 tests Unreal. Tests gardés : un en TypeScript, et des lignes ajoutées au test
Unreal `DropSweat.UV.Channel`.

Non fait : coût GPU non mesuré (une multiplication de plus par octave) ; coupure de la buée sur la couture des UV, déjà là avant ;
rangées visibles de la grille, suite du lot 6.4e. La copie de Raider n'a pas reçu ce lot. La démo en ligne n'est pas republiée.

Lot suivant : 6.9d.

## 2026-12-25 — Lot 6.9d : lecteur Web et mode live

**Loupe.** Sur un support agrandi 10 fois et vu 10 fois plus loin, les gouttes n'agrandissaient plus le fond : le rayon était lu dans
le repère du support. Il est maintenant ramené au monde. Dans Unreal, `DropShape` mesure déjà l'axe de la goutte dans le monde :
rien à changer, constaté dans le code, pas par une capture.

| Contrôle `run-material`, WebGPU et WebGL2 | Avant | Après |
| --- | --- | --- |
| support × 10 vu 10 fois plus loin, pixels changés | 7 988 sur 8 865 | 0 |
| gravité nulle, pixels de gouttes | 0 | 9 186 |

Support à l'échelle 1, sept captures du Studio dont une en WebGL2 : cinq identiques, et un écart de 1/255 sur un pixel de la canette et
quatre du givre.

**Gravité nulle.** `normalize(0)` donnait des positions NaN et toutes les gouttes disparaissaient. Elles sont dessinées sans poids.

**`maxStepMs`.** Essai demandé par la fiche : compter la pose et la pluie dans le budget de 4 ms. La simulation ralentit, l'ancien
calcul reste et la documentation dit maintenant ce qu'il compte. Mesure sur 320 images par cas, variantes alternées par blocs de 40.

| Cas | Vitesse actuelle | Budget par image |
| --- | --- | --- |
| tête skinnée, 60 images/s | 99,4 % | 89,5 % |
| tête skinnée, 30 images/s | 62,8 % | 45,8 % |
| pluie légère, 60 images/s | 100 % | 96,9 % |
| pluie légère, 30 images/s | 100 % | 79,2 % |

La tête skinnée est donc déjà au ralenti à 30 images/s. Noté en 7.2.

**Séchage et masque en direct.** `dryness` retire les gouttes et `mask` borne la buée, comme dans le lecteur. Vérifié sur une sphère
masquée à moitié, dans les deux moteurs de rendu : voile de 207 en haut, 6 en bas.

**Pluie.** `worldRainDirection` est normalisée à l'usage. Un vecteur nul est ignoré.

Constaté : en WebGL2, un rendu qui suit une relecture de pixels ne copie plus le fond (Three 0.187). Premier passage du contrôle faussé
pour cette raison. Contourné dans le contrôle, ajouté aux pièges du GUIDE, non signalé à l'extérieur.

Contrôles : `pnpm typecheck`, 195 tests TypeScript, `run-material`, `run-web` et `run-cycles` réussis en WebGPU et WebGL2. Tests
gardés : trois dans `live.test.ts`, deux lignes dans `run-material`. Unreal n'a pas changé, ses tests n'ont pas été rejoués.

Lot suivant : 6.9e.

## 2026-12-25 — Lot 6.9e : Studio, fichiers et reprises

Chaque défaut a d'abord un contrôle qui échoue, puis la correction. Rien ne change dans le solveur, le format ni les shaders.

| Contrôle `run-studio --reprises` | Avant | Après |
| --- | --- | --- |
| boucle illisible pendant un bake | calcul arrêté, « en cours » sans fin | le bake finit |
| givre passé de 0 à 1, gouttes figées à l'image suivante (fichier et A) | 0 et 0 | 820 et 820 |
| `?mask=z+` sur le plan, part émettrice | NaN | 1, avec un message |
| Ctrl+S, modèle de même nom et autre contenu | projet du premier réécrit | nouveau fichier demandé |
| fichier ouvert puis simulation affichée | choix « affichage » caché, pas de retour | choix gardé |
| autre support après un fichier | panneau sur « fichier baké », ancien bilan | simulation, « aucun bake » |
| deux exports glb lancés ensemble | support sans gouttes ni matériau mouillé | intact |
| modèle à 1100 os chargé quatre fois, textures | 13, 14, 15, 16 | 13, 13, 13, 13 |
| erreur du fil de calcul | échec affiché, fil en vie | fil arrêté |

**Non reproduit.** Pose fausse dans un glb exporté pendant l'animation, essayé avec un modèle texturé : GLTFExporter lit les os avant sa
première vraie attente. Non essayé avec des textures KTX2, qu'il décompresse avant de lire les os. L'écran ne dessine plus pendant
l'export, donc la pose ne bouge plus dans aucun cas. La dernière image reste affichée.

**Clé du projet.** Fichier déposé : empreinte SHA-256. Modèle de l'adresse `?glb=` : l'adresse. Le masque mémorisé garde sa clé, déjà
liée au maillage.

**Contrôle plus rapide.** Playwright mettait 35 s à passer une boucle de 5 Mo en tableau de nombres. En base64, `run-studio` passe de
plus de 2 min 30 à 40 s. Trois contrôles lisaient une valeur avant la première image quand la machine était chargée (lumière, projet
rouvert, textures) : ils attendent maintenant trois images.

Captures du Studio : cinq sur sept identiques, 1/255 sur un pixel de la sphère et quatre du givre. Deux passages du même code donnent
le même écart.

Contrôles : `pnpm typecheck`, 195 tests TypeScript, `run-studio` 60 sur 60 deux fois de suite, `test-studio-61a`. Tests gardés : les
contrôles du tableau, dans `run-studio`. Unreal n'a pas changé, ses tests n'ont pas été rejoués. Fenêtres de Chrome pour Ctrl+S : non
essayées à la main, remplacées par un fichier de la page. La démo en ligne ne contient pas le Studio.

Lot suivant : reprise de la recette 6.7.

## 2026-12-26 | Lot 6.7a. Diagnostic du Studio et essais

Départ sur 7eed210. Le Studio ne proposait les vues du matériau que par l'adresse. Le mode pause arrêtait le solveur mais
le givre et le fondu des copies continuaient. À +0,1/s, sur six images en pause, le front avançait de 0,00364 dans Chrome
WebGPU et WebGL2. Après correction, zéro en pause et +0,00083333 pour un pas de 1/120 s. En lecture, le gel garde son horloge réelle.

D ouvre le diagnostic. Les deux vues existantes et le masquage des gouttes s'appliquent aux deux côtés du rideau.
Le rapport local garde les réglages, la caméra, le pas et l'état des champs. Le contrôle des attributs des instances
tourne seulement quand le diagnostic est ouvert ou demandé. Aucun changement de shader, de solveur ou de format.

- Chrome sans fenêtre sur Windows, Node 22.23.4. `pnpm test:diagnostic` réussi deux fois, avec contrôles du masque et du clip ajoutés au second passage.
  Mêmes compteurs dans les deux moteurs Web pour les sept essais. Dans l'ordre du catalogue, 1124, 487, 1072, 1407, 1196, 2212 et 8244 instances.
  Au dégel, 1185 copies tenues au départ. Aucune composante non finie ni rayon non positif. Les compteurs ne mesurent pas la visibilité.
- `node tools/dist-check/run-studio.mjs` réussi, 62/62. Après masquage, A contre A et retour au rendu simple sans écart au seuil du test.
  Au premier passage, titre renommé introuvable et clic sur une case cachée de Tweakpane. Titre rétabli et clic sur son étiquette.
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (195) et `pnpm build` réussis. L'ancien test comptait 13 lignes d'aide.
  Il contrôle maintenant D, la saisie et Ctrl+D. Vite signale encore un fichier JS de plus de 500 ko.
- Captures du panneau au dégel et sur la corniche, vérification du nouvel onglet. Texte tronqué corrigé. Les adresses avec & étaient
  coupées par la commande Windows. `pnpm shots tools/shots/diagnostic.json --out tools/shots/out/67-buee` réussi.
  Sur la carte de buée sans les gouttes, écart absolu moyen WebGPU et WebGL2 de 0,051/255 à 1280 × 800.

Pas de mesure de performance ni de recette Unreal. Le plan divise la suite en lots 6.7b à 6.7f. La copie target/B67, modifiée et restée
à 56b4f07, est conservée. Aucun verdict de livraison B.

## 2026-12-26 | Lot 6.7b. Contrôle du montage des films

Le montage prenait la longueur de la piste la plus courte et toutes les pistes présentes. Reproduction sur des copies de la corniche
dans target/film67-essai, six images WebGPU et cinq Unreal. Le montage initial réussissait avec cinq images.

Le lanceur transmet désormais les moteurs et le nombre d'images attendus. Un échec de capture arrête le montage.
Le monteur vérifie les noms successifs, le décodage et la longueur déclarée du MP4 avant de remplacer le résultat précédent.
Le catalogue des cadrages reste disponible. Le nouveau fichier prises.json distingue les prises réalisées.

- Test local temporaire sur copies des images de pierre-normal. Cinq refus attendus obtenus (piste courte avec et sans arguments,
  trou dans la numérotation à longueurs égales, fichier illisible, piste absente). Le MP4 et la planche précédents restent intacts.
  Une, deux et trois pistes valides donnent six images décodées, de largeur 800, 1600 et 2400 pixels. Pistes non demandées ignorées.
  Le premier script de contrôle a buté sur la console Windows en CP1252. Rejoué avec PYTHONUTF8=1.
- `node tools/film/film.mjs --only pierre --engines webgpu,webgl2 --frames 8 --skip-build` réussi dans Chrome sans fenêtre.
  Sortie tools/film/out/essai-1798243735124. Deux pistes normales de huit images, 835 gouttes à la fin, une piste lente WebGPU de huit images.
  `node --check tools/film/film.mjs` et `pnpm lint` réussis.
- Essai de l'outil avec le consommateur Web déjà construit. Pas de nouvelle exécution Unreal, de film long, ni de mesure GPU.
  Les prises de la vitre et de la canette restent à construire en 6.7d. Prochain lot 6.7c, distribution.

## 2026-12-26 | Lot 6.7c. Versions distribuées

Clone neuf depuis GitHub dans `target/L67`, commit `a924dcdcf05dddf9fb6d8683b87b7da3e5c2742f`. Windows, Node 22.23.4, pnpm 11.20.0,
cargo 1.100.1, three 0.187.0, Chrome 159.0.8154.113, Unreal 5.9.0 (61469031), RTX 4080, pilote 621.47.

| Contrôle dans le clone | Résultat |
| --- | --- |
| `pnpm assets` | dix modèles et boucles identiques à l'octet à ceux de la copie de travail |
| les cinq parties de `pnpm verify`, lancées à part | types, lint, contrats Rattle, Rust, 195 tests : réussis |
| `pnpm validate:physics` | 41 sur 41, parité TypeScript et WASM exacte |
| `pnpm test:diagnostic` | 14 sur 14 |
| `run-studio`, `test-studio-61a` | 62 sur 62, puis réussi |
| `run-web`, `run-material`, `run-cycles` | réussis en WebGPU et WebGL2, aucune erreur de page |
| `run-pipeline` | 19 sur 19 en 377 s |
| `-Build`, `-Content`, `-Test` | 42 tests sur 42, avec les ressources régénérées puis avec celles du commit |
| `-Cycles`, 40 cycles | réussi, mémoire +1,20 % du 21e au dernier, objets revenus |
| paquets Development et Shipping | construits avec les ressources du commit |
| témoins Development et Shipping, chacun en ISM, Niagara `drops`, Niagara `splash` | six sur six, 0 écart de compte, d'étiquette ou de position |
| `run-ue-no-niagara.ps1`, Development | éditeur compilé, paquet construit, témoin réussi, `withNiagara` faux |

Captures regardées : cinq étapes des témoins Development ISM, Shipping ISM et Shipping `drops`. Même aspect dans les trois.

**Défaut trouvé : une goutte qui glisse saute quand elle gèle.** Le témoin notait depuis longtemps un « retard au squelette » de 0,25 à
1,04 cm, alors que le test donne 0. Le rapport liste maintenant les images en retard (`lagFrames`). Dans l'éditeur, 16 images sur 1649, toutes
pendant le gel et le dégel, aucune sans givre. La peau n'est donc pas en cause. J'ai d'abord soupçonné les appels à `Refresh` et `Seek` du
témoin : faux. Entre deux triangles, la position est interpolée, mais le point d'appui est celui de la clé la plus proche. Lu dans les
deux moteurs, mesuré avec l'évaluateur TypeScript : 0,1 à 0,3 % des gouttes, 0,23 à 1,30 mm de médiane, 9,03 mm au plus. Fiche 6.9f.

**`-Cycles` corrigé.** À 10 cycles, il écrivait « échoué » (mémoire +3,79 %, chauffe du processus) et sortait avec le code 0. Il fait
maintenant 40 cycles et s'arrête en erreur si un verdict manque ou échoue. Rejoué : réussi, +1,11 %. Refus contrôlé sur le texte du
passage à 10 cycles, pas par un nouveau lancement.

Erreurs de manipulation, rejouées correctement : `run-cycles` Web avec `--skip-build` ne trouve pas la boucle masquée, que lui seul copie.
Une variable écrasée dans mon script a empêché les premiers témoins de partir.

Limites. Le clone est dans le dossier du projet : Node pourrait y trouver un paquet manquant dans le dossier parent. Les ajouts à l'hôte
Unreal (`lagFrames`) et à `build.ps1` viennent après `a924dcd`, et ne touchent ni le plugin ni le paquet Web. Shipping sans Niagara non testé. Pas de mesure de
charge. `target/L67` et `target/B67` sont gardés.

| Fichier livré | SHA-256 |
| --- | --- |
| `ledge.glb` | `f5310d6e08384f07d40da7a6013cab90aa1e59781fdc60e700f932078776b8bb` |
| `ledge-storm.dsweat` | `187ca83b81530dc1ef1a9fa6921dd8a3b2ea2262415b8ef8b318a755c77b84b6` |
| `plant.glb` | `5ea9b7e6105bc5048f9a72977a8195c8a51e370d0e11158600c4e497f301de2e` |
| `plant-leafrain.dsweat` | `3611d78f6c22fe1a3644fb31dd1306a1f2aadbca1d381381616a3ee0002b6b30` |
| `character-uv.glb` | `83581eba90ad464986e953a3f4ed52bed0e79b22ec34bf775ff84e3ccf152b2e` |
| `character.glb` | `4c902cd6d5640f7556185a563d22f06dfaf32df1964ef28a08a8e9ea3b4c2807` |
| `character-sweat-anim.dsweat` | `6ac0e96050912a8817942400d329a3b519e038e2122da209a140bc28040e57e4` |
| `character-sweat-mask.dsweat` | `5c0b9d7bbef431dd9fedf76259bb735398452a964b67a689c89bd4d206dcaf3f` |
| `character-sweat-uv.dsweat` | `77c279444994b9637a0df63fb0f6aceec54e66e697d9ad9b8b39e1895ae948e0` |
| `character-sweat.dsweat` | `d727336eef17ab2441f2f2adc3fcf9208d9923c10be2f2e69ec82299c57340e7` |
| `drop_sweat_sim.wasm` | `2b22bbc7ef7f544494c6a2ddb719cb906a4bc2ca8b50d6c76ab198f0b5dd228d` |
| `drop-sweat-three-0.1.0.tgz` | `960bf16d87e1dc9b0cb6006bf99fda7f7a560298726c602bbf8390e3f82ba540` |
| `Development, DropSweatHost.exe` | `bab5eb806303471961add886116268fcf5fc849258e8a3cad1535d1c0a0cdaca` |
| `Shipping, DropSweatHost-Win64-Shipping.exe` | `88afbce7987af70dfb6558d3c48ff09878e5e33aec3fec7065fa92e2795392e8` |
| `Development, DropSweatHost-Windows.pak` | `1f1de5bd3099eaaa44c2a8bd5c9db5a587cdaeefd748c8e58aeead2fce15107d` |
| `Development, DropSweatHost-Windows.ucas` | `6f427255eb7b3936c1d417abb7820e5d547cc2a471a42e3b142d6e561943bebe` |
| `Shipping, DropSweatHost-Windows.pak` | `4b006eeb2f0a1da8b8755bc5f4f0c71afb52a525840d0c0f8ea2c591be0bc098` |
| `Shipping, DropSweatHost-Windows.ucas` | `6f427255eb7b3936c1d417abb7820e5d547cc2a471a42e3b142d6e561943bebe` |

Lot suivant : 6.9f, puis les films de 6.7d.

## 2026-12-26 | Lot 6.9f. Goutte qui saute en gelant

Fait : quand une goutte en glisse gèle entre deux triangles, l'écart entre sa position dessinée et son point d'appui barycentrique est
conservé dans le repère orthonormé (T1, T2, N) du triangle (offA, offB, offN), puis rajouté à chaque image dans `packages/three/src/frost.ts`
et `DropSweatFrost.cpp`. Le format `.dsweat` et l'évaluateur ne changent pas. `FDropSweatFrostHold::ExpectedFrozenPosition` expose cette
position attendue pour `UDropSweatComponent::MeasureSkeletonLag`.

Constaté : dans `DropSweatFrost.cpp`, la capture au moment du gel construisait le repère du triangle depuis la normale interpolée alors que la
mise à jour utilisait la normale au point d'appui ; les deux utilisent maintenant la normale au point d'appui pour une reconstruction exacte.
Les deux tests ajoutés ont d'abord échoué sur le code précédent (saut de 32 mm en TypeScript et 0,45 cm en Unreal, sur support immobile et
animé) avant de passer à 0 après correction.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm verify:rattle`, `pnpm test` | réussi | 196 tests (dont 6.9f), 952 359 comparaisons Rattle |
| `unreal/build.ps1 -Build -Test` | réussi | 43 tests (dont `DropSweat.Frost.NoJumpOnFreeze`) |
| Témoin Unreal temps réel (`-DropSweatWitness`, éditeur `-game`) | réussi | `maxSkeletonLagCm = 0,0000`, `lagFrames = []` sur 4 101 contrôles |
| Témoin Unreal à pas fixe (60 Hz), avant (`L67`) contre après | réussi | retard 0,2426 cm avant, 0,0000 cm après (`lagFrames = []`, 1 702 contrôles) ; `09_wrap_char_60s` : même instant 0,8 s et 2 975 gouttes |
| `node tools/dist-check/run-web.mjs` (WebGPU et WebGL2) | réussi | 0 erreur ; 7 captures sans givre + dégel identiques à `L67` (écart moyen 0,0000, max 0 en WebGPU, 1/255 sur un pixel en WebGL2) ; givre : 49 et 54 pixels changés |
| Captures regardées | réussi | `05_close_character.png` et `06_frost_overview.png` du témoin Unreal |

Reste ouvert : les paquets autonomes Development et Shipping ne sont pas reconstruits dans ce lot (à refaire avant la livraison B, étape 6.7c.2/3). Lot suivant : 6.7d (films et captures).

## 2026-12-26 | Lot 6.7d. Films complets, vitre, canette, transitions et course Raider

Fait : ajout de `tools/film/make-scenes.ts` (`pnpm film:assets`, relié à `tools/assets.mjs`) pour générer de façon déterministe deux paires supplémentaires (`can.glb` + `can-condensation.dsweat`, `glass.glb` + `glass-rain.dsweat`). Import de ces deux supports dans `DropSweatBuildCommandlet` (`/Game/DropSweatDemo/Can` et `/Game/DropSweatDemo/Glass`), ajout des scènes `can` et `glass`, des trajectoires de caméra (`-DropSweatCamPath`), du niveau de détail automatique (`-DropSweatAutoLod`, `-DropSweatWetMapAtLod2`) et du relevé par image (`frames.json`) dans `DropSweatShotMode`, `film.ts` et `film.mjs`. Passage des sept ralentis × 0,1 à 3 000 images (10 s à 300 Hz, mêmes courbes que la vitesse normale), ajout de `raccord`, `distance` et `visite` (WebGPU + WebGL2), plus synchronisation de l'image 0 entre Web et Unreal (`dt = 0` à l'image 0). Mise à jour de la copie de Raider (`unreal/target/Raider`) avec le plugin à jour (`6.4d.1`, `6.4e.0`, `6.9f`), recompilation de `KergDemoEditor`, prises `course-3.5m`, `course-1.1m` (ZQSD) et `voile` (éclair figé).

Constaté :
- Premier cadrage de `canette` à 14 cm : tout noir dans Unreal (plan proche à 10 cm, rayon 3,3 cm) ; reculé à 22 cm pour cadrer toute la canette et les gouttes pendantes sous le bord inférieur dans les trois moteurs.
- Premier essai de `vitre` en `lightRain` à 26 cm : trop peu de gouttes et reflet parasite du plafond sur le matériau transmis ; passé en pluie oblique soutenue (13 488 pistes), caméra à 16 cm et reflet spéculaire réduit (`specularIntensity: 0,08`) pour bien lire la réfraction sur le damier.
- Parité `normal` (300 images) contre `lent` (3 000 images) aux 10 secondes communes (0 à 9 s) dans `tools/film/out/67d/verif.json` : en WebGPU, `maxDeltaTau = 0,0000 s` et `maxDeltaDrops = 0` sur les cinq scènes sans givre (`pierre`, `peau`, `feuille`, `vitre`, `canette`) ; en Unreal, `maxDeltaTau <= 0,0020 s` (accumulation float32 sur 3 000 pas) et écart <= 13 gouttes aux frontières de pas. Sur `peau-gel-lent` (3 000 images animées avec gel et dégel), le retard au squelette Unreal culmine à `3,95e-6 cm`.
- Transitions (`tools/film/out/67d/controles/`) : `raccord-normal` franchit la fin de boucle de 20 s à `f0046` dans les trois moteurs sans saut (`799 -> 800/801` gouttes, écart max 0,29 sur la séquence). `distance-normal` traverse les quatre transitions de niveau de détail (`0->1->2->1->0`, mêmes seuils `pxPerMm` `3,822 / 0,497 / 0,581 / 4,919`, décalées de 2 images dans Unreal par l'ordre caméra/tick, sans saut visuel ; carte d'humidité gardée au niveau 2). `visite-normal` est identique au goutte près entre WebGPU et WebGL2 (`maxDeltaTau = 0,0000`, `maxDeltaDrops = 0`, passages LOD `2->1->0->1` aux images `39, 143, 230`).
- **Un seul saut trouvé sur les 17 vidéos MP4 (~49 000 images balayées)** : sur la canette, `canette-normal` `f0134 -> f0135 -> f0136` (WebGPU/WebGL2, pic 1,03) et `canette-lent` `f1347 -> f1348 -> f1349` (WebGPU, pic 0,81 ; Unreal à `f1369 -> f1370 -> f1371`, pic 0,37). Les trames du lecteur sont identiques entre WebGPU et Unreal (`f1347`: τ 9,4900 s, 1 069 gouttes ; `f1348`: τ 9,4933 s, 1 067 gouttes ; `f1349`: τ 9,4967 s, 1 067 gouttes) et la goutte glisse sans saut. Le palier vient de la quantification 8 bits du canal `lastPassageTime` de la carte d'humidité (`121/255 × 20 s = 9,4902 s`, pas de `78,4 ms`), qui efface d'un bloc environ 2 cm de buée derrière une coulure rapide. À renvoyer au lot 7.3 / format si jugé gênant en macro.
- Raider (`tools/raider-trial/out/film-67d` et `voile-67d`) : la course ZQSD (`S+LeftShift` à `f0060`, `Q` à `f0150`, freinage à `f0180`) déplace bien le personnage d'environ 17 m (de la cour vers le hall du château). Prises où les gouttes sont invisibles : `course-3.5m` (visage au niveau 2, `0,55 px/mm`, 0 goutte, puis intérieur sombre), `course-1.1m` après `f0105` (entrée sous porche/hall, `sheltered: true`, séchage à `dryness: 1`, 0 goutte ; dehors de `f0000` à `f0095`, gouttes présentes au niveau 1 à `2,30 px/mm` et collées au visage pendant le sprint, mais peu lisibles sans éclaircissement dans le contre-jour d'orage), et rappel de `vitre-0.6m` sous orage (vitrage d'origine sombre). Sur `voile-67d` (éclair figé, ciel 190/255), 0 pixel sombre (< 25) sur le visage avec gouttes contre 1 sans gouttes : la correction 6.4i tient après mise à jour du plugin.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm film:assets` (`can` et `glass`) | réussi | `can.glb` `de33d688…`, `can-condensation.dsweat` `646be2dd…` (5 186 pistes) ; `glass.glb` `c3337835…`, `glass-rain.dsweat` `0d040b3c…` (13 488 pistes) |
| `unreal/build.ps1 -Build -Content -Test` + `-Package -Config Development` | réussi | 43/43 tests Unreal ; paquet autonome `Development` reconstruit avec `Can` et `Glass` |
| `node tools/film/film.mjs --out tools/film/out/67d` | réussi | 17 prises (10 × 300 images + 7 × 3 000 images), 0 erreur, 17 MP4 + 17 planches + `verif.json` + 12 planches de transition/pic regardées |
| Raider `course-3.5m`, `course-1.1m` (`film-67d`) et `voile-67d` | réussi | 2 × 300 images ZQSD + éclair 190/255 (0 pixel sombre sur le visage) |
| `pnpm typecheck`, `pnpm lint`, `pnpm test` | réussi | 0 erreur, 0 avertissement, 196/196 tests |

Reste ouvert : les paquets `Shipping` ne sont pas reconstruits dans ce lot (à refaire après 6.7e si besoin). Le palier de buée balayée sur `canette` (quantification 8 bits de `lastPassageTime`, 78,4 ms) est relevé pour la décision 6.7f / lot 7.3. Lot suivant : 6.7e (bancs de charge, après accord de l'utilisateur).

## 2026-12-26 | Lot 6.7e. Mesures de charge (Unreal, WebGPU, WebGL2 et live animé)

Fait : exécution isolée sur `61822bd` des bancs de charge complets (`plant` 1/10/50, `character` 1/2/10, `mixed` 3 ; 2560 × 1440, 3 paires × 2 000 images, états `full` / `nodrops` / `bare`, hors diagnostic) dans Unreal (`unreal/build.ps1 -Load`, rapport `tools/bench/out/load-ue-67e.md`), puis sur le consommateur Web empaqueté (`node tools/dist-check/run-load.mjs`, WebGPU et WebGL2, rapports `load-webgpu-20261226-060009.md` et `load-webgl2-20261226-060009.md`). Mesure dédiée du mode live animé (`DropSweatLive`, `maxStepMs = 4 ms`, 10 s à pas fixe de 30 et 60 Hz après chauffe) sur `character.glb` skinné (sueur, ~8 250 gouttes) et `can.glb` rigide (condensation, ~1 170 gouttes) dans `tools/bench/out/live-67e.json`.

Constaté :
- Unreal (`load-ue-67e.md`, 0/9 passages perturbés sur les 7 cas, exécuté avant tout économiseur d'écran) : `character 1` et `character 2` réussissent tous les budgets (fil de jeu p95 `+0,595` et `+0,791 ms`, composant p95 `0,576` et `0,727 ms` < 0,8 ms, GPU gouttes `+0,174` et `+0,228 ms` < 0,5 ms ; gros gain de 6.5d par rapport à 6.3d). `plant 50` (composant `0,701 ms` > 0,3 ms, Δ fil de jeu `+2,093 ms`), `character 10` (composant `1,616 ms` > 0,8 ms, GPU gouttes `+0,600 ms` > 0,5 ms, Δ fil de jeu `+2,361 ms`) et `mixed 3` (composant `1,969 ms` > 0,8 ms, Δ fil de jeu `+2,319 ms`) dépassent les budgets CPU. `plant 1` et `plant 10` passent le budget GPU (`+0,139` et `+0,192 ms`) mais restent `indéterminé` sur le p95 CPU (`+0,264 [-0,549 ; 0,870]` et `+0,736 [0,519 ; 1,074]`). Le shader d'humidité coûte `+0,096` à `+0,304 ms` de GPU selon la scène.
- WebGPU (`load-webgpu-20261226-060009.md`, exécuté avant l'économiseur d'écran) : CPU très reproductible entre paires. `plant 1` réussit tous les budgets (`+0,200 ms` CPU, `+0,083 ms` GPU, 0/9 perturbé). `plant 10` réussit le seuil 1,0 ms (`+0,567 ms`) et le budget GPU (`+0,014 ms`), `indéterminé` sur le budget CPU 0,5 ms (`[0,500 ; 0,600]`). Au-delà, le fil principal JS dépasse les budgets : `plant 50` (`+3,000 ms`), `character 1` (`+2,800 ms`, GPU gouttes `+0,143 ms` réussi), `character 2` (`+4,733 ms`), `character 10` (`+12,000 ms`, GPU `+1,752 ms`), `mixed 3` (`+2,267 ms`, humidité `+0,299 ms`). Quatre cas GPU (`plant 10/50`, `character 2`, `mixed 3`) montrent 2 à 6/9 passages perturbés sur des durées GPU inférieures à la milliseconde.
- WebGL2 (`load-webgl2-20261226-060009.md`) : les verdicts CPU sont nets (`plant 1` `+0,100 ms`, `character 1` `+1,100 ms` et `mixed 3` `+1,300 ms` réussis sur seuils 6.3d et §11 ; `plant 10` `+0,667 ms` réussi sur 1,0 mais > 0,5 ; `plant 50` `+2,867 ms`, `character 2` `+5,567 ms` et `character 10` `+11,468 ms` échoués). Les mesures GPU WebGL2 (ANGLE / D3D11, 5 à 9/9 passages perturbés) ne sont pas cohérentes et ne servent pas de verdict.
- Live animé (`live-67e.json`, `maxStepMs = 4 ms`) : sur `character.glb` skinné (~8 250 gouttes), un seul tick dépasse la borne `4 ms` (`step` ~5,1 ms, `fill` ~3,2 ms, `pose` ~0,33 ms) : le temps simulé tombe à `0,277 s/s` (30 Hz, 867/1 200 ticks abandonnés, p95 `11,6 ms`) et `0,557 s/s` (60 Hz, 532 abandonnés, p95 `10,8 ms`) en WebGPU, et à `0,318` / `0,620 s/s` en WebGL2 (p95 `11,4` / `11,7 ms`). Sur `can.glb` rigide (~1 170 gouttes), le live tient le temps réel à 60 Hz (`0,996 s/s` WebGPU, p95 `4,2 ms` ; `1,000 s/s` WebGL2, p95 `3,6 ms`), mais ralentit à 30 Hz (`0,805` / `0,916 s/s`, p95 `6,0` / `5,6 ms`, car 4 ticks par image butent sur `4 ms`).
- Reprise isolée : l'économiseur d'écran 3D Windows (`ssText3d.scr`) s'est déclenché à 07:39:43 (juste à la fin du dernier passage WebGL2, après toute la série Unreal et WebGPU) et ne peut pas être fermé par un processus utilisateur. La reprise isolée des cas indéterminés a été annulée pour ne pas enregistrer de mesures polluées.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Unreal `-Load` (`plant` 1/10/50, `character` 1/2/10, `mixed`) | mesuré (0/9 perturbé) | `character 1` (`+0,595 ms`) et `2` (`+0,791 ms`) réussis ; `plant 50`, `character 10`, `mixed 3` hors budget CPU ; `plant 1/10` GPU réussi, CPU indéterminé |
| WebGPU `run-load.mjs` (7 cas) | mesuré | `plant 1` réussi (`+0,200 ms`, GPU `+0,083 ms`) ; `plant 10` `+0,567 ms` (seuil 1,0 réussi) ; `plant 50`, `character 1/2/10`, `mixed 3` hors budget CPU |
| WebGL2 `run-load.mjs` (7 cas, CPU) | mesuré | `plant 1` (`+0,100 ms`), `character 1` (`+1,100 ms`), `mixed 3` (`+1,300 ms`) réussis ; `plant 50`, `character 2/10` échoués ; GPU ANGLE non retenu |
| Live animé 30 Hz / 60 Hz (`live-67e.json`) | mesuré | `character` skinné : `0,277`–`0,620 s/s` (p95 `10,8`–`11,7 ms`, ne tient pas le temps réel) ; `can` rigide : `0,996`–`1,000 s/s` à 60 Hz (p95 `3,6`–`4,2 ms`), `0,805`–`0,916 s/s` à 30 Hz |
| Reprise isolée des cas indéterminés | non mesuré | bloqué par `ssText3d.scr` (bureau sécurisé Windows, à relancer session active si besoin) |

Reste ouvert : les facteurs limitants CPU de `plant 50`, `character 10` et du live animé relèvent du jalon 7.2 (et 6.7f pour le verdict de livraison B). Une reprise isolée de `ue plant 1/10`, `ue mixed` et des GPU WebGPU perturbés reste possible session active si nécessaire. Lot suivant : 6.7f (décision B et mise à jour des README).

## 2026-12-26 | Jalon 6.7 (lot 6.7f). Décision de livraison B

Fait : reprise des contrôles de distribution (étapes 2 et 3 de 6.7c) sur la version finale `2cedd38` après les lots 6.9f et 6.7d : paquets autonomes Unreal `Development` et `Shipping` (ISM, Niagara `drops` et `splash`), 40 cycles Unreal (`-Cycles`), paquet Web `@drop-sweat/three@0.1.0` installé hors espace de travail (`run-web`, `run-material`, `run-cycles`), diagnostic Studio (`test:diagnostic`), physique TS/WASM (`validate:physics`), contrats Rattle (`verify:rattle`) et `pnpm verify`. Rédaction du dossier de livraison B et des verdicts par usage dans `docs/etape6/6.7-recette.md`, mise à jour de `README.md`, `unreal/DropSweatHost/Plugins/DropSweat/README.md`, `PLAN.md` et `docs/etape6/GUIDE.md`.

Constaté : tous les contrôles automatiques et distribués passent sur `2cedd38`. Les six témoins autonomes Unreal (`Development` et `Shipping`, ISM + Niagara) affichent tous `maxSkeletonLagCm = 0`, `lagFrames = []` et `0` écart Niagara (8 330 et 4 705 images `drops`, 7 860 et 8 266 images `splash`). Les fichiers `DropSweatHost-Windows.ucas` de `Development` et `Shipping` sont identiques à l'octet près (`c926cf1d…`).

| Contrôle final (`2cedd38`) | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `unreal/build.ps1 -Cycles` | réussi | 40 cycles, 4/4 verdicts réussis, objets constants (`59 596`) |
| Témoins `Development` (ISM, Niagara `drops`, `splash`) | réussi | `lagCm = 0`, `lagFrames = []`, `0` écart Niagara, `firstFrostMs` 0,65 à 1,00 ms |
| `-Package -Witness -Config Shipping` + Niagara `drops`, `splash` | réussi | `lagCm = 0`, `lagFrames = []`, `0` écart Niagara, `firstFrostMs` 0,70 à 0,95 ms |
| `run-web.mjs`, `run-material.mjs`, `run-cycles.mjs` | réussi | WebGPU et WebGL 2, 0 erreur |
| `pnpm test:diagnostic`, `validate:physics`, `verify:rattle`, `verify` | réussi | 7 diagnostics × 2 moteurs, 41 contrôles physiques, contrats Rattle, 196/196 tests, 0 avertissement |

Verdicts de la livraison B (détail et empreintes SHA-256 dans `docs/etape6/6.7-recette.md` §4) :
- **Raider, décor (corniche, abri, météo, séchage, copie UE 5.9) :** validé sur cible (à reporter dans le vrai projet Raider).
- **Raider, décor (vitre mouillée) :** validé sur démonstrateur (vitrage d'origine de Raider trop sombre sous orage).
- **Raider, personnage (visage animé, copie UE 5.9) :** validé sur cible (course ZQSD, éclair sans point noir, retard au squelette nul).
- **Raider, mains du personnage et Raider V15 (UE 5.8) :** non testé.
- **Visite Web (WebGPU et WebGL 2) :** validé sur démonstrateur dans les effectifs tenus (1 à 10 supports statiques, 1 personnage en WebGL 2) ; renvoi au lot **7.2** au-delà et pour le mode live animé lourd.
- **Macro (feuille et givre) :** validé sur démonstrateur (300 et 3 000 images sur 3 moteurs sans saut).
- **Macro (canette, buée balayée sur boucle `.dsweat`) :** à corriger (palier 8 bits de `lastPassageTime`, 78,4 ms sur 20 s, renvoi **7.3** ; mode live 60 Hz validé sur démonstrateur).

Reste ouvert : étape 7, dans l'ordre justifié par la décision B : **7.2** (charge CPU WebGPU, live animé skinné et gros effectifs Unreal), puis **7.3** (palier 8 bits de buée balayée et finitions macro), et le report du plugin et des raccords dans le vrai projet Raider.

## 2026-12-26 | Lot 7.2a. Shader d'humidité Unreal conditionnel et hachage sur UV négatives

Fait : ajout de branches uniformes `[branch]` dans `DropSweatMaterialCode.h` (`Wetness`) autour des 4 lectures `WetMap`, de la buée (3 octaves), du givre (3 bruits 3D + scintillement) et de la normale perturbée quand ils ne servent pas. Passage de `DropSweat_MaskMap` et `DropSweat_FrostSeed` en `UMaterialExpressionTextureObjectParameter` dans `DropSweatContentBuilder.cpp` pour ne plus les échantillonner hors des branches actives, et régénération de `MF_DropSweat_Wetness` et `M_DropSweat_DemoHost`. Correction du hachage sur UV négatives dans les deux moteurs : `asuint(int(Seed))` en HLSL (`H`) et `.toInt()` avant `hash()` en TSL (`packages/three/src/wetness.ts`, buée et scintillement).

Constaté :
- Reproduction sur `UV - 3` avant correction : en WebGPU comme en WebGL 2, `toUint()` sur flottant négatif saturait à `0u` et transformait la buée en grille périodique uniforme. Après `.toInt()`, le motif redevient organique sur `UV - 3` dans les deux moteurs Web, avec un écart strictement nul (`mean = 0,0000`, `max = 0`) sur `UV >= 0`.
- Mesure GPU Unreal sur `plant × 50` (2560 × 1440, 3 paires × 2 000 images, `0/9` passage perturbé sur la référence 6.7e `load-ue-plant-50-20261226-065344.csv` et après 7.2a `load-ue-plant-50-20261226-125743.csv`) : au percentile 2 de `gpu_ms` par paire, `nodrops - bare` passe de `+0,333 / +0,303 / +0,309 ms` (moy. `+0,315 ms`) à `+0,202 / +0,188 / +0,199 ms` (moy. `+0,196 ms`, soit **-38 %**, moyenne globale `-50 %` de `+0,304` à `+0,151 ms`) ; `full - bare` au p2 passe de `+0,868 / +0,934 / +0,941 ms` (moy. `+0,914 ms`) à `+0,788 / +0,833 / +0,830 ms` (moy. `+0,817 ms`). Un premier passage « avant » dans la séance (`120437.csv`) a été perturbé (8/9 passages) et écarté au profit de la référence propre 6.7e et du p2.
- Captures Unreal avant contre après (`ledge`, `plant`, `plant -Frost 0.6`, `can`) : identiques dans le bruit TSR/Lumen (`mean = 0,104` à `0,233 / 255`, `p99 = 2,0`).

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `unreal/build.ps1 -Build -Content -Test` | réussi | `M_DropSweat_DemoHost`, `M_DropSweat_Leaf` : 0 erreur SM6 ; 43/43 tests |
| `unreal/build.ps1 -Load plant -Count 50` (7.2a vs 6.7e, 0/9 perturbé) | réussi | p2 `nodrops - bare` : `+0,315` → `+0,196 ms` (-38 %), moy. `+0,304` → `+0,151 ms` (-50 %) ; p2 `full - bare` : `+0,914` → `+0,817 ms` |
| Captures Unreal avant/après (`ledge`, `plant`, `plant -Frost 0.6`, `can`) | réussi | écart moyen 0,104 à 0,233 / 255 ; `can` et `plant` givre vérifiés à l'œil |
| Web `UV - 3` (WebGPU et WebGL 2) + `run-material.mjs` | réussi | grille périodique disparue sur `UV - 3` ; `UV >= 0` `mean = 0,0000`, `max = 0` ; 20/20 contrôles `run-material`, 4 lectures/pixel |
| `pnpm verify` | réussi | `typecheck`, `lint`, tests Rust et 196/196 tests TypeScript |

Reste ouvert : les paquets autonomes Unreal `Development` et `Shipping` ainsi que la copie Raider n'ont pas encore été recuits avec le nouveau `MF_DropSweat_Wetness`. Lot suivant : **7.2d** (distance à la boîte englobante dans les deux moteurs).

## 2026-12-26 | Lot 7.2d. Distance à la boîte englobante (Three.js et Unreal)

Fait : remplacement de la distance à la sphère englobante par la distance à la boîte englobante dans les deux moteurs (`hostPxPerMm` dans `packages/three/src/DropSweatPlayer.ts`, `DistanceToHostBox` et `GetViewScale` dans `unreal/DropSweatHost/Plugins/DropSweat/Source/DropSweat/Private/DropSweatComponent.cpp`). Pour les maillages statiques, la distance est calculée dans le repère local (boîte locale orientée, exacte avec translation, rotation et échelle non uniforme ou négative comme la vitre retournée de Raider), avec repli sur la boîte monde si la transformation est singulière ou pour un maillage squelettique animé (`WorldBounds.ComputeSquaredDistanceFromBoxToPoint` en Unreal, `SkinnedMesh.boundingBox` si présent ou géométrie sinon en Three.js). Ajout d'un test dédié dans chaque moteur (`player.test.ts` et `DropSweat.LodBoxDistance`).

Constaté :
- Tests écrits avant la correction : sur un appui de fenêtre mince (1,77 × 0,09 × 0,20 m, caméra à 0,60 m devant la face), la sphère englobante donnait `1 268,6 px/mm` en Three.js (attendu `2,114`) et `8,39` à `12,59 px/mm` en Unreal (attendu `1,600`), bloquant le niveau 0. Après correction, aligné, tourné de 45° et retourné (échelle négative) donnent la valeur exacte et le niveau 1.
- Visite Web (`node tools/dist-check/run-web.mjs`, WebGPU et WebGL 2, 0 erreur) : sur `04_close_ledge`, le personnage voisin n'est plus forcé à tort au niveau 0 (`{ plant: 1, ledge: 0, character: 1 }` contre `{ plant: 1, ledge: 0, character: 0 }` avant). Sur `05_close_character` (0,475 m réel de la boîte en 800p, soit 2,67 px/mm < 4), le personnage passe logiquement au niveau 1.
- Séquence `distance-normal` (rebord, 1280 × 800) : les quatre transitions de niveau concordent au millième entre WebGPU, WebGL 2 et Unreal (`0->1` à `3,861`, `1->2` à `0,500`, `2->1` à `0,579`, `1->0` à `4,953 px/mm`), avec le décalage connu de 2 images dans Unreal. `visite-normal` donne les mêmes passages `2->1->0->1->2` en WebGPU et WebGL 2 (`i = 41, 148, 228, 299`).
- Copie de Raider recompilée avec le plugin à jour (`7.2a` + `7.2d`), essai `captures` sous orage en 2560 × 1440 : `vitre-0.6m` passe de `1 397 px/mm` (niveau 0, 5 300 à 5 500 gouttes) à `2,328 px/mm` (niveau 1, 958 gouttes, conforme au calcul `2,3` de 6.3c) ; `appui-0.6m` passe de `1 397 px/mm` (niveau 0, 5 300 à 6 000 gouttes) à `2,669 px/mm` (niveau 1, 3 592 gouttes) ; `perso-1.1m` reste au niveau 1 (`1,848 px/mm`, 2 216 gouttes) et `perso-3.5m` au niveau 2 (`0,432 px/mm`, 0 goutte). Captures `orage-vitre-0.6m-avec`, `orage-appui-0.6m-avec` et `04_close_ledge` vérifiées à l'œil.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `unreal/build.ps1 -Build -Test` | réussi | 44/44 tests (y compris `DropSweat.Lod`, `DropSweat.LodBoxDistance` et `DropSweat.Robust.HostScale`) |
| `node tools/dist-check/run-web.mjs` | réussi | WebGPU et WebGL 2 : 0 erreur ; `04_close_ledge` `character` au niveau 1 |
| `distance-normal` et `visite-normal` (WebGPU, WebGL 2, Unreal éditeur) | réussi | 4 transitions `distance` identiques au millième (`3,861 / 0,500 / 0,579 / 4,953 px/mm`) |
| Raider (`captures`, orage, 2560 × 1440) | réussi | `vitre` `2,328` (LOD 1, 958), `appui` `2,669` (LOD 1, 3 592), `visage` 1,1 m `1,848` (LOD 1), 3,5 m `0,432` (LOD 2) |
| `pnpm verify` | réussi | `typecheck`, `lint`, `verify:rattle`, tests Rust et 197/197 tests TypeScript |

Reste ouvert : les paquets autonomes Unreal `Development` et `Shipping` restent ceux de la recette 6.7f jusqu'au prochain empaquetage groupé ; le vrai projet Raider n'est pas touché. Lot suivant : **7.2b** (tolérance d'envoi des instances selon la distance).

## 2026-12-26 | Lot 7.2b. Tolérance d'envoi des instances selon la distance (Unreal)

Fait : ajout dans `DropSweatComponent.{h,cpp}` d'une tolérance d'envoi bornée en pixels d'écran (`DropSweat.UploadPixels = 0,25`, passée en tâche de fond via `FEvalJob.UploadPxPerCm = GetUploadPxPerCm()`). La condition de saut vérifie la borne combinée `dT + dS + Rmax·dAngle ≤ max(UploadTolerance·A, UploadPixels / UploadPxPerCm)` (angle borné à `0,15 rad` pour les reflets, et seuils bornés sur les données d'instance). Correction des vecteurs de mouvement (`PerInstancePrevTransform`) : quand une goutte en mouvement passe sous la tolérance, sa matrice affichée reste intacte et `PrevMatrices` est recopiée depuis `Matrices` pour remettre exactement la vitesse à zéro (sans appeler `SetCustomData` sur les plages qui ne changent que `PrevMatrices`) ; lors d'une écriture complète, `PrevMatrices` prend la matrice exacte de l'image d'avant si la goutte a bougé, sinon `NewMat`. Ajout du test `DropSweat.Upload.PixelTolerance` dans `DropSweatPerfTests.cpp`.

Constaté :
- Test `DropSweat.Upload.PixelTolerance` sur `ledge` (59 images, niveau 0 forcé) : avant 7.2b (`UploadPixels = 0`), `4 300` écritures identiques à 12 cm et 100 cm, et **19 327** vitesses résiduelles (`PerInstancePrevTransform != Transform`) sur instances immobiles (défaut préexistant quand `Settled` passait à 1 avec un petit écart non nul). Après 7.2b : `1 659` écritures à 12 cm (-61 %), `1 453` à 100 cm (-66 %), erreur écran max mesurée ≤ `0,25 px`, **0** vecteur de mouvement faux et **0** vitesse résiduelle.
- Banc `plant × 50` (2560 × 1440, 3 paires × 2 000 images, `load-ue-plant-50-20261226-142521.csv` contre la référence propre `125743.csv` et la mesure `141402.csv`) : `written` passe de `2 145` (et `2 121` après 7.2d) à `1 594` (-26 %), `update_ms` de `0,286` à `0,244 ms` (-15 %), le total composant de `0,403` à `0,372 ms` (-8 %), et l'écart moyen `game_ms` `full - nodrops` de `+1,313` à `+1,209 ms` (`full - bare` `+1,520 ms` moy., `+1,900 ms` p95, `2/9` passages perturbés). Les plages `runs` restent à `500` par image (contre `512` à `518` avant) : sur `plant`, les gouttes qui oscillent d'environ 1 mm au bord des feuilles (piste 7.1b) dépassent 0,25 px même à distance moyenne et maintiennent les mises à jour ISM de fin d'image (`SendAllEndOfFrameUpdates`), laissant `plant × 50` au-dessus du seuil de 1,0 ms.
- Capture fixe `ue-plant-a.png` (`UploadPixels=0,25` contre `0`, pas fixe 60 Hz) : identique (`mean = 0,021 / 255`, `p99 = 1,0`, `0` pixel > 16), vérifiée à l'œil.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `unreal/build.ps1 -Build -Test` | réussi | 45/45 tests (`DropSweat.Upload.PixelTolerance` : err ≤ 0,25 px, 0 mvt faux, 0 vitesse résiduelle, 4 300 → 1 453 écritures) |
| `unreal/build.ps1 -Load plant -Count 50` | mesuré (seuil 1,0 non atteint) | `written` 2 145 → 1 594 (-26 %), `update_ms` 0,286 → 0,244 ms (-15 %), `game_ms` `full - nodrops` +1,313 → +1,209 ms, `full - bare` +1,520 ms moy. (+1,900 ms p95) |
| Capture `ue-plant-a` (`UploadPixels=0,25` vs `0`) | réussi | `mean = 0,021 / 255`, `p99 = 1,0`, `0` pixel > 16 |
| `pnpm verify` | réussi | `typecheck`, `lint`, `verify:rattle`, tests Rust et 197/197 tests TypeScript |

Reste ouvert : `plant × 50` reste au-dessus du seuil de 1,0 ms sur le fil de jeu (`+1,52 ms` moy., `+1,90 ms` p95), principalement à cause des ~500 plages/image dans `SendAllEndOfFrameUpdates` (alimentées par les gouttes oscillantes de 7.1b) ; le lot 7.2c (niveau 1 à mi-cadence) reste prévu en dernier recours après **7.2e** (mode live Web). Lot suivant : **7.2e**.

## 2026-12-26 | Lot 7.2e. Mode live Web : passe unique sur les triangles et solveur WASM en option

Fait : fusion des deux parcours de triangles par image sur support skinné (`PosedProxy.update` calcule en une seule passe les normales de sommet `vn`, les repères tangents déformés `e1`/`e2` et la gravité de pose `poseG`, passée directement à `DropSim.setPoseGravity` ou écrite sans copie dans le tampon WASM via `WasmDropSim.poseGravityBuffer` + `setPoseGravity`). Optimisation du remplissage (`fillFromSim` lit les vues typées une fois, évalue la position directement sur `posed.pos`, réutilise `e1`/`e2` précalculés et `sim.rad[i]` via `MergeBlend.displayRadius` sans `dCbrt` hors fusion) et de la rastérisation d'humidité (`WetMapRasterizer` range une copie séquentielle par seau pour `deposit` tout en gardant `texIndex` dans son ordre d'origine pour `encodeWetMap`). Ajout de l'option `createSim` sur `DropSweatLive` (solveur WASM optionnel sans coupler `@drop-sweat/three` à `@drop-sweat/sim-wasm`, libéré dans `reset()` et `dispose()`), et des méthodes `setPoseGravity`, `poseGravityBuffer`, `setRain` et `vertexNormal` sur `WasmDropSim` et `crates/drop-sweat-sim` (recompilé, 132,4 Ko). Ajout du test de parité bit à bit dans `packages/three/test/live.test.ts` et de `--wasm` dans `packages/three/bench/live.ts`.

Constaté :
- Parité bit à bit : sur support skinné animé (2 os, 360 ticks) comme sur pluie tournante (recalcul d'exposition), `DropSweatLive` en passe unique (TS) et `DropSweatLive` avec `WasmDropSim` produisent exactement le même `stateHash(true)` et le même `DropField` que le chemin classique `DropSim.setPose`. Les fichiers de référence `golden` (`sphere-sweat` et `sphere-sweat-mask`) restent identiques à l'octet près.
- Banc `pnpm bench:live` (60 Hz, 2 ticks/image, `wetRes = 512`, 1 200 images après chauffe) :
  - `Lee skinné (2 os)` (17 684 tri, 3 520 gouttes) : `7,680 ms` avant (`pose 1,180`, `ticks 4,879`, `fill 1,618`, 1 200/1 200 > 4 ms) → `4,806 ms` en TS (-37 %, `pose 0,623`, `ticks 3,746`, `fill 0,434`) → **`3,366 ms`** en WASM (-56 %, `pose 0,582`, `ticks 2,405` soit `1,202 ms/tick`, `fill 0,378`, p99 `5,067`, 59/1 200 > 4 ms). **Budget de 4 ms tenu.**
  - `Lee, sueur` (rigide, 17 684 tri, 3 583 gouttes) : `7,078 ms` → `4,862 ms` (TS) → **`2,762 ms`** (WASM, p99 `3,881`, 9/1 200 > 4 ms).
  - `Lee, pluie légère` (17 684 tri) : `3,823 ms` → `2,601 ms` (TS) → **`2,223 ms`** (WASM).
  - `canette` (condensation, 1 024 tri) : `3,512 ms` → `2,927 ms` (TS) → **`1,424 ms`** (WASM, p99 `2,022`, 0/1 200 > 4 ms).
- Le premier essai avec `cellSize = 5 mm` dans `WetMapRasterizer` dégradait `deposit` (trop de texels par cellule) ; le maintien du pas de `2 mm` avec des seaux séquentiels et un hachage spatial interne a fait tomber le surcoût de `deposit` tout en gardant les bakes `golden` identiques à l'octet près.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm build:wasm` | réussi | `packages/sim-wasm/wasm/drop_sweat_sim.wasm` : 132,4 Ko |
| `pnpm validate:physics` | réussi | 41/41 contrôles physiques et parité TS / WASM |
| `pnpm verify` | réussi | `typecheck`, `lint`, `verify:rattle`, Rust clippy + tests, 198/198 tests TypeScript (dont `golden` à l'octet) |
| `pnpm bench:live` (TS et `--wasm`) | réussi | `Lee skinné (2 os)` : `7,680` → `4,806` (TS) → `3,366 ms` (WASM, < 4 ms) |
| `node tools/dist-check/run-web.mjs` | réussi | WebGPU et WebGL 2 : 0 erreur |

Reste ouvert : `plant × 50` en Unreal reste au-dessus de 1,0 ms (dernier recours **7.2c** : niveau 1 à mi-cadence) ; le reste de l'étape 7 (7.1 solveur, 7.3 image, 7.6 boue) est ouvert au choix de l'utilisateur.

## 2026-12-26 | Lot 7.2c. Niveau 1 à mi-cadence : essayé, mesuré, refusé

Fait : essai de la mise à jour à mi-cadence du niveau 1 sur supports statiques sans givre dans `UDropSweatComponent` (CVar `DropSweat.Lod1HalfRate`, parité répartie à la construction, accumulation de `DeltaTime` et des impacts sur l'image suivante, test `DropSweat.Lod1HalfRate` vert, 46/46 tests). Après mesure visuelle à 60 Hz (1440p) à 1,1 m et 3,5 m et banc `plant × 50`, le lot est **refusé** selon le critère de `7-suite.md` (« aucune saccade à 1,1 m ni à 3,5 m ; à refuser si visible ») et le code du plugin est retiré pour revenir à l'état propre (45/45 tests).

Constaté :
- Visuel à 60 Hz en 2560 × 1440 (`DropSweat.Lod1HalfRate = 0` contre `1`, 48 images par prise, `-DropSweatAutoLod`) :
  - `ledge` à 1,1 m (`2,341 px/mm`, niveau 1) : saccade nette à l'œil sur les gouttes qui glissent et se détachent (figées une image puis saut d'environ 55 px en chute libre ; `f2f px > 16` alterne `73` / `187` contre `165` / `168` en 60 Hz ; écart à la référence `px > 16 = 258`, `px > 32 = 67`, `maxDiff = 181 / 255`).
  - `plant` à 1,1 m (`2,324 px/mm`, fixe et en travelling) : écart visible sur les deux parités d'images (`px > 16 = 808` fixe / `719` en travelling, `px > 32 = 379` / `342`, `maxDiff = 195` / `206` sur 255). Pendant l'image sautée, `PerInstancePrevTransform` conserve la vitesse de l'image précédente alors que l'instance est immobile, ce qui fausse la reprojection temporelle TSR.
  - `ledge` à 3,5 m (`0,728 px/mm`, niveau 1) : écart plus faible (`px > 16 = 39`, `px > 32 = 10`, `maxDiff = 151 / 255` sur une goutte en chute).
- Charge Unreal `plant × 50` (`load-ue-plant-50-20261226-162724.csv`, 0/9 passage perturbé, comparé à 7.2b `142521.csv`) : `written` baisse de `1 594` à `1 092` (-31 %), `runs` de `500` à `393` (-21 %), `update_ms` de `0,244` à `0,195 ms` (-20 %) et `async_ms` de `8,67` à `6,52 ms` (-25 %). Sur le fil de jeu, `full` ne gagne qu'environ `0,25 ms` en moyenne (`2,620` → `2,374 ms`, p95 `3,357` → `3,032 ms`) et `full - nodrops` passe de `+1,209` à `+0,947 ms` moy. (`+1,277 ms` p95). Sur les deux paires propres (la paire 3 a un pic système isolé de `294 ms` sur `bare`), `full - bare` reste à `+1,23` et `+1,38 ms` moy. (`+1,72 ms` p95), toujours au-dessus du seuil de `1,0 ms`, car les 15 plantes au niveau 0 et les gouttes oscillantes des bords de feuilles (piste 7.1b) restent actives à chaque image.
- Three.js n'a pas été modifié : le même saut d'une image sur deux à 1,1 m s'y produirait à l'identique.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Essai `DropSweat.Lod1HalfRate` (tests) | réussi (essai) | 46/46 tests Unreal dont `DropSweat.Lod1HalfRate` |
| Captures 60 Hz 1440p à 1,1 m et 3,5 m (`hr=0` vs `hr=1`) | **refusé** | saccade nette à 1,1 m (`ledge` saut ~55 px, `maxDiff 181/255` ; `plant` `maxDiff 195 à 206/255`, TSR faussé) |
| `unreal/build.ps1 -Load plant -Count 50` (essai) | mesuré (seuil 1,0 non atteint) | `written` -31 %, `runs` -21 %, `full` `2,62` → `2,37 ms` (-0,25 ms), `full - bare` p95 `+1,72 ms` sur paires propres |
| Retour propre (`unreal/build.ps1 -Build -Test`) | réussi | code 7.2c retiré, 45/45 tests Unreal |

Reste ouvert : jalon **7.2** clos (4 lots livrés : 7.2a, 7.2d, 7.2b, 7.2e ; 7.2c refusé). La baisse restante sur `plant × 50` passe par la correction des gouttes qui oscillent au bord des feuilles (**7.1b**). Lot suivant dans l'ordre : **7.1a** (rayons parallèles à un axe dans `bvh.ts` et Rust).

## 2026-12-29 | Lot 7.1a. Rayons parallèles à un axe dans le BVH (TypeScript et Rust)

Fait : traitement dédié des composantes nulles de la direction dans `Bvh.raycast` (`packages/core/src/mesh/bvh.ts`) et `Proxy::raycast` (`crates/drop-sweat-sim/src/proxy.rs`), avec reconstruction du binaire WebAssembly (`packages/sim-wasm/wasm/drop_sweat_sim.wasm`, 133,0 Ko). Quand une composante vaut `0` (y compris `-0`), la tranche AABB teste `o < min || o > max` sans multiplier par `1 / 0 = ±Infinity`, et une direction `(0, 0, 0)` renvoie aussitôt vide. Ajout de tests dédiés en TypeScript (`packages/core/test/mesh.test.ts`), en Rust (`proxy::tests::raycast_axis_aligned_on_bounds`) et en parité TS / WASM (`packages/sim-wasm/test/parity.test.ts`).

Constaté :
- Avant le correctif, sur un plan horizontal aligné aux axes (`y = 0`, `x, z ∈ [0, 1]`), un rayon vertical sur un bord de boîte (`ox = 0`, `dx = 0`) produisait `(0 - 0) * Infinity = NaN`, faisait échouer le test de tranche `!(tf >= tn)` et renvoyait `null` en TypeScript comme en Rust. Après correction, les deux moteurs renvoient l'impact exact (`t = 1`), y compris pour `-0`, sur une vitre verticale et sur les plans de coupe d'un cube aligné.
- Toutes les empreintes de référence restent strictement identiques : 5 cas `tools/golden/hashes.json`, fichiers `sphere-sweat.dsweat` et `sphere-sweat-mask.dsweat` identiques à l'octet, ainsi que les boucles de démonstration alignées aux axes (`ledge-storm.dsweat`, `glass-rain.dsweat`, `can-condensation.dsweat`, mêmes empreintes SHA-256 avant et après). Le lot est donc livré seul, conformément à `docs/etape6/7-suite.md`.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Tests avant / après (`mesh.test.ts`, Rust `raycast_axis_aligned_on_bounds`) | réussi | échec avant sur `(0, 0.5)` (`null`/`None`), vert après dans les deux moteurs |
| `pnpm build:wasm` | réussi | `packages/sim-wasm/wasm/drop_sweat_sim.wasm` : 133,0 Ko |
| `pnpm validate:physics` | réussi | 41/41 contrôles physiques et parité TS / WASM |
| `pnpm verify` | réussi | `typecheck`, `lint`, `verify:rattle`, Rust clippy + tests, 200/200 tests TypeScript (dont `golden` et parité pluie verticale sur corniche) |
| Boucles `ledge-storm`, `glass-rain`, `can-condensation` | réussi | SHA-256 identiques à l'octet avant et après |

Reste ouvert : lot suivant dans l'ordre, **7.1b** (prouver un à un les défauts du solveur avant toute régénération unique de `golden`, sous réserve de l'accord Q8).

## 2026-12-29 | Lot 7.1b. Corrections groupées du solveur, du bake et des évaluateurs, nouvelle référence unique

Fait : après audit chiffré de chaque piste et accord Q8 de l'utilisateur, les 6 pistes de `docs/etape6/7-suite.md` ont été prouvées par 10 tests qui échouaient d'abord, puis corrigées en TypeScript, Rust/WASM (`packages/sim-wasm/wasm/drop_sweat_sim.wasm`, 136,8 Ko), bake, évaluateurs Web et Unreal C++. Les 16 anciennes boucles et références ont été archivées dans `tools/archive/7f2af59/` avant l'unique régénération de `pnpm golden`, `pnpm assets` et `unreal/build.ps1 -Build -Content -Test`.

Corrections appliquées :
- **Piste 1 (bord libre)** : dans `detach()` (`sim.ts`, `sim.rs`), le décalage initial `arcP0` suit `edgeOut * h` au lieu de `n * h` quand `edgeOut != 0` et `g·edgeOut > g·n`.
- **Piste 2 (détachement partiel)** : dans `move()` (`sim.ts`, `sim.rs`), le rayon `a`, `D` et `pend` du reliquat sont recalculés tout de suite avant le test d'hystérésis (`character` : `45 → 0` faux ticks `RUNNING`).
- **Piste 3 (arête vive et pointe de feuille)** : dans `move()` et `walk()` (`sim.ts`, `sim.rs`), la composante bloquée le long de `edgeOut` est retirée de la force tangente `t` ; une arête vive convexe sous `edgeEscapeSpeed` dont `g_nb · q <= 0` retient la goutte sur la face la plus descendante sans aller-retour dessus/dessous ; deux arêtes bloquantes dans un même pas (`blocked >= 2`, pointe en V) annulent la vitesse ; quand la vitesse restante après `walk()` tombe sous `5 %`, la goutte passe en `HANGING` ou `PINNED` d'après la normale et le `edgeOut` de sa nouvelle face.
- **Piste 4 (feuilles minces)** : normales de coin calculées avec un seuil de pli à 60° (`dot > 0,5`) dans `ProxySampler` (`packages/format/src/evaluator.ts`), `DropSweatLive` (`computeCornerNormals` dans `sim.ts` / `DropSweatLive.ts`) et `FDropSweatProxySurface` (`DropSweatEvaluator.h/.cpp`), sans modifier `SkinnedSampler` ni les maillages lisses (`plant` : 534 sommets à faces opposées, 2 267 / 15 534 triangles redressés).
- **Piste 5 (`parent`, `buildSites`, `merge`)** : `kill()` vide `parent[b] = -1` pour les perles filles (`21/39` plante, `50/77` corniche, `14/24` personnage → `0/0`) ; `buildSites()` calcule `want` sur l'aire masquée `acc` (masque 10 % : densité `1,50× → 1,00×`) ; `merge()` utilise `cell = 2 · rRef · max(1, mergeFactor)`.
- **Piste 6 (boucle approchée et raccord)** : `bakeLoop` (`loop.ts`) ne rastérise que les dépôts des périodes conservées ; `WetMapRasterizer` n'évince pas une vraie traînée par un frôlement plus faible ; `lastDir` et `segTag` (`evaluator.ts`) ainsi que `LastDir` (`DropSweatEvaluator.cpp`) sont indexés par emplacement stable de copie au raccord.

Explication de chaque empreinte `pnpm golden` (2 400 ticks) :
- `sphere-sweat` (`fdcd11f0 → edeba028`) : sphère fermée sans arête vive ni masque (`edgeStop = 0`), modifiée par la piste 2 (143 détachements partiels) et la piste 5a (`parent[b]` vidé à la mort).
- `sphere-condensation` (`777ca1c0 → 0c852565`) : même cause (576 détachements partiels, piste 2, et nettoyage `parent[b]`, piste 5a).
- `sphere-viscous` (`5496644b → 298562b6`) : même cause (56 détachements partiels, piste 2, et nettoyage `parent[b]`, piste 5a).
- `wall-lightRain` (`714da6d7 → 855d7e34`) : mur vertical à bords libres, modifié par les pistes 1, 2, 3 et 5a (26 détachements en bord libre, projection et arrêt sur le bord bas, nettoyage `parent[b]`).
- `wall-storm` (`3db68176 → 0e0bc227`) : même cause sur mur à bords libres (164 détachements en bord libre, pistes 1, 2, 3 et 5a).
- `sphere-sweat.dsweat` (`1 817 044 → 1 900 308` octets) et `sphere-sweat.eval.json` : pistes 2, 5a, 6b (carte) et 6c (raccord).
- `sphere-sweat-mask.dsweat` (`1 488 328 → 1 332 380` octets, -10,5 %) : mêmes pistes plus piste 5b (densité de sites corrigée sur la zone masquée).

Constaté :
- **Plante (`plant-leafrain.dsweat`)** : pistes ping-pong `46 → 0`, clés ping-pong `40 677 (64,4 %) → 0`, bascules dessus/dessous `17 204 → 64` (-99,6 %), clés totales `63 147 → 8 663` (-86,3 %), pistes `4 151 → 568` (-86,3 %, les 3 583 perles parasites des oscillations disparaissent), taille `5 824 → 4 887 Ko` (-16,1 %), sauts de direction au raccord `4 → 0`.
- **Autres boucles** : `character-sweat-mask` passe de `34 235` à `30 399` pistes (`16 235 → 15 517 Ko`, sauts au raccord `1 → 0`) ; `glass-rain` passe de `79 917` à `70 949` clés (sauts au raccord `1 → 0`).
- **Captures Unreal `plant` gros plan (`ue-plant-close-a/b.png`)** : gouttes bien posées sur les faces supérieures (normales redressées près des bords) et gouttes pendantes propres sous les pointes et pétioles (`296` et `304` gouttes visibles).
- **Charge Unreal `plant × 50` (`load-ue-plant-50-20261229-144444.csv`, comparé à 7.2b `142521.csv`)** : les envois d'instances chutent nettement (`written` `1 594 → 394` soit -75 %, `runs` `500 → 183` soit -63 %, `update_ms` `0,244 → 0,14 ms` sur paires 1 et 3 soit -44 %, `drops` `13 038 → 8 786`). En revanche, 5 passages sur 9 ont été perturbés par une charge GPU externe (`nvidia-smi` à 38 % sur le poste), donc le verdict `full − bare` du fil de jeu (`+1,681 ms` moy., `+2,820 ms` p95) reste `indéterminé` et devra être remesuré machine au calme.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| 10 tests 7.1b avant / après (`sim.test.ts`, `dsweat.test.ts`, `wetmap.test.ts`, `DropSweatEvaluatorTests.cpp`) | réussi | 10/10 en échec avant correction, 10/10 verts après |
| `pnpm build:wasm` | réussi | `packages/sim-wasm/wasm/drop_sweat_sim.wasm` : 136,8 Ko |
| `pnpm validate:physics` | réussi | 41/41 contrôles physiques, parité TS / WASM exacte (0 écart) |
| `pnpm verify` | réussi | `typecheck`, `lint`, `verify:rattle` (948 519 comparaisons), Rust clippy + 8 tests, 211/211 tests TS (dont parité WASM 7.1b) |
| `unreal/build.ps1 -Build -Content -Test` | réussi | 46/46 tests Unreal dont `DropSweat.Evaluator.Parity` et `DropSweat.Evaluator.ThinCreaseAndSeam` |
| `node tools/dist-check/run-web.mjs` | réussi | WebGPU et WebGL 2 : 0 erreur, compteurs identiques (`plant` 294 à 306, `ledge` 712 à 788, `char` 2 905 à 3 022) |
| `unreal/build.ps1 -Shots -Scene plant -Close` | réussi | captures `ue-plant-close-a/b.png` contrôlées à l'œil |
| `unreal/build.ps1 -Load plant -Count 50 -Pairs 3 -LoadFrames 2000` | partiel (5/9 perturbés) | `written 1 594 → 394` (-75 %), `runs 500 → 183` (-63 %), `update_ms 0,244 → 0,14 ms` ; `full − bare` fil de jeu indéterminé (charge GPU externe) |
| Archive `tools/archive/7f2af59/` | réussi | 16 fichiers + `MANIFEST.json` |

Reste ouvert : remesurer `plant × 50` machine au calme si l'utilisateur veut trancher le seuil de 1,0 ms ; suites possibles : **7.1c** (vitre), **7.3** (image), **7.4** (poids Web) ou **7.6** (boue).

## 2026-12-29 | Lot 7.1c. Vitre : déviation lente à grande longueur d'onde et preset `glassRain`

Fait : ajout de deux paramètres de déviation lente dans le solveur (`wanderSlowAmp`, défaut `0` ; `wanderSlowFreq`, défaut `18 /m`, graine indépendante `seed ^ 0x51a7`) en TypeScript (`packages/core/src/sim/params.ts`, `sim.ts`), en Rust/WASM (`crates/drop-sweat-sim/src/sim.rs`, `PARAM_COUNT = 53`, `packages/sim-wasm/src/index.ts`, binaire reconstruit `136,9 Ko`) et dans le panneau du Studio (`apps/studio/src/controls.ts`). Ajout du preset `glassRain` (`packages/core/src/sim/presets.ts`, `wanderSlowAmp = 0,85`, `wanderSlowFreq = 20 /m`, `wetAttract = 1,2`, `dryTime = 16 s`, `evaporation = 2e-6`, `beadFraction = 0,55`) utilisé par `tools/film/make-scenes.ts` pour `glass-rain.dsweat`. Dans `packages/bake/src/loop.ts`, `wanderSlowAmp` et `wanderSlowFreq` sont omis de `META.params` quand `wanderSlowAmp === 0` pour laisser tous les fichiers existants identiques à l'octet.

Constaté :
- **Trajectoires sur la vitre (`glass-rain.dsweat`, 30 × 30 cm, coulures >= 40 mm)** : l'écart latéral à la corde passe de `11,65` à `21,07 mm` en médiane (p90 `22,61 → 43,68 mm`), la sinuosité de `1,054` à `1,153` (p90 `1,093 → 1,247`), l'angle médian à la verticale de `17,1°` à `28,4°`, les inversions latérales p90 de `7` à `9` et les gouttes visibles à `τ = 6 s` de `1 468` (19 en glisse) à `1 580` (30 en glisse). Le tracé 2D avant/après montre des coulures en S ramifiées qui rejoignent les sillons existants au lieu de lignes presque verticales.
- **Captures WebGPU (`tools/film/out/71c-check/vitre-normal/webgpu/f0011.jpg`, 12 images)** : les traînées courbes et les gouttes fixes de tailles variées sont nettement plus lisibles qu'en 6.7d (`0` erreur). Les facettes des grosses gouttes posées en gros plan et l'irrégularité de contour relèvent de l'étape **7.3** (non modifiées ici).
- **Invariance** : toutes les empreintes `tools/golden/hashes.json` (5 cas) et les deux fichiers `sphere-sweat.dsweat` / `sphere-sweat-mask.dsweat` restent strictement identiques à l'octet sans aucune régénération.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Test `7.1c` avant / après (`sim.test.ts`, `controls.test.ts`) | réussi | échec avant (`wanderSlowAmp` absent), vert après (amplitude × > 2,5) |
| `pnpm build:wasm` | réussi | `packages/sim-wasm/wasm/drop_sweat_sim.wasm` : 136,9 Ko |
| `pnpm validate:physics` | réussi | 41/41 contrôles physiques, parité TS / WASM exacte (`0` écart) |
| `pnpm verify` | réussi | `typecheck`, `lint`, `verify:rattle`, Rust clippy + 8 tests, 213/213 tests TS (dont `golden` à l'octet et parité WASM `glassRain`) |
| `node tools/film/film.mjs --only vitre --engines webgpu --speeds normal --frames 12` | réussi | 12 images WebGPU, 1 589 gouttes, `0` erreur ; captures regardées |
| Comparaison vidéo réelle de vitre | non mesuré (pas de vidéo locale fournie) | comportement comparé à la physique publiée (méandres S 3 à 6 cm, confluences, perles) |

Reste ouvert : jalon **7.1** terminé (7.1a, 7.1b, 7.1c). Suites possibles : **7.3** (image : formes, buée, relief des traînées, facettes Web), **7.4** (poids Web), **7.6** (boue) ou remesure `plant × 50` machine au calme.

## 2026-12-29 | Lot 6.4d.2. Gouttes pendantes sous les feuilles

Fait : étapes 1 et 2 de la fiche 6.4d. Nouvel outil `tools/plant/detach-stats.ts`, qui classe chaque chute (jetée par-dessus un bord, ou pendante avec reliquat) et mesure l'attente avant la chute. Le preset `leafRain` passe `edgeEscapeSpeed` de 0,25 à 1 et `hangRadius` de 2,3 à 1,9. Le solveur et le format ne changent pas. Boucle de la plante refaite, ancienne archivée dans `tools/archive/8f2d6ae/`. Nouvelle prise de film `pointe` (macro sous un bord de feuille, chute à τ 1,29 s).

Contrôle de l'outil : il retrouve la mesure du 16 décembre (plante d'alors : 78 jetées, 0 pendante ; personnage : 1 050 pendantes sur 1 081, contre 1 078 avec les scripts jetables de l'époque).

Essais sur la plante, boucle de 20 s, solveur d'après 7.1b :

| Réglage | Chutes | Jetées | Pendantes avec reliquat | Rayon médian | Attente médiane |
| --- | --- | --- | --- | --- | --- |
| avant (0,25 et 2,3) | 52 | 49 | 3 | 2,37 mm | 1,3 s |
| `hangRadius` 1,9 seul | 58 | 52 | 6 | 1,98 mm | 14,5 s |
| `edgeEscapeSpeed` 1 seul | 4 | 0 | 4 | 2,44 mm | 0 s |
| **1 et 1,9 (retenu)** | 35 | 7 | **28** | 2,00 mm | 3,1 s |
| 1 et 1,75 | 44 | 2 | 42 | 1,85 mm | 1,6 s |
| 1 et 1,6 | 68 | 3 | 65 | 1,76 mm | 0,2 s |

Constaté :
- Le point ouvert de la fiche (chute dès l'arrivée, sans attente) a disparu avec 7.1b : les gouttes pendent maintenant plusieurs secondes.
- Trois versions de l'outil étaient fausses avant la bonne : une goutte jetée près d'une goutte posée passait pour un reliquat ; le rayon d'un arc est celui de la sphère de même volume, pas le rayon de contact.
- Le test `plant.test.ts` demandait plus de 20 chutes en 30 s. Il y en a 11, plus grosses : seuil abaissé à 5, et nouvelle condition, moins de la moitié des gouttes jetées (30 sur 30 avant).
- Défaut ancien, vu sur la prise `pointe` : pendant un tick, la goutte rétrécit vers son reliquat avant que la partie qui tombe soit dessinée. Noté dans la fiche pour 6.4d.3, non corrigé ici.
- Quatre pistes gardent un petit tremblement au bord (trois avant).

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm test` | réussi | 213/213 tests ; empreintes `golden` inchangées |
| `pnpm validate:physics` | réussi | 41/41, parité TS / WASM exacte |
| `unreal/build.ps1 -Build -Content -Test` | réussi | 46/46 |
| `run-web.mjs` | réussi | WebGPU et WebGL2, 0 erreur ; 375 à 418 gouttes sur la plante |
| `pnpm test:diagnostic`, `test-studio-61a.mjs` | réussi | essais WebGPU et WebGL2 ; tous les contrôles 6.1a |
| Films `feuille` (avant, après) et `pointe` (WebGPU), capture Unreal `plant` gros plan | regardés | gouttes pendantes aux bords, au pétiole et à la pointe dans les deux moteurs |
| Coût du lecteur, une plante | mesuré | 304 → 406 gouttes en moyenne, 6,6 → 8,1 en mouvement par image, évaluation 0,020 → 0,022 ms, fichier 4 887 → 5 012 Ko |
| Unreal, 50 plantes, 1 paire de 1 000 images, aucun passage perturbé | échoué, de peu | fil de jeu `full - bare` p95 +1,11 ms (seuil 1,0 ; +1,90 en 7.2b) ; `written` 394 → 450, `runs` 183 → 250 ; GPU des gouttes +1,00 ms (budget 0,5) |

Non mesuré : part de ce réglage dans le temps GPU des gouttes (une seule paire, ancienne boucle non remesurée dans la même séance ; +0,54 à +0,79 ms sur les passages propres du 26 décembre). Film Unreal de la prise `pointe` non fait.

Reste ouvert : 6.4d.3 (col), 6.4d.4 (lentille).

## 2026-12-29 | Lot 6.4d.3, correction. Goutte qui disparaissait pendant 8 ms à la chute

Fait : entre la clé « goutte entière » et la clé « reliquat », il y a un seul tick. Les deux évaluateurs y interpolaient le rayon, alors que l'arc n'est dessiné qu'à la fin de ce tick. Ils gardent maintenant le rayon et la pendance entiers jusqu'au départ de l'arc (`evaluator.ts`, `DropSweatEvaluator.cpp`). Règle : deux clés séparées d'un tick, avec une perte de rayon de plus de 10 %. Ni le format ni les fichiers ne changent.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Test ajouté dans les deux moteurs | réussi | avant : 1,244 mm au lieu de 2 dans les deux ; après : 2 |
| `pnpm test`, `typecheck`, `lint` | réussi | 214/214, références `golden` et trames de parité inchangées |
| `unreal/build.ps1 -Build -Test` | réussi | 46/46 |
| Film `pointe` au ralenti (WebGPU), images 84 à 90 | regardé | la goutte reste entière jusqu'à la bille |

Constaté : la règle tient aussi des segments sans arc au même tick (11 sur 38 dans la plante, 128 sur 1 236 sur le personnage), en partie des perles laissées par une traînée. L'effet se limite à un tick.

## 2026-12-29 | Lot 6.4d.3. Col d'une goutte qui se détache

Fait : passe facultative après l'évaluation (`pinch.ts`, `DropSweatPinch.cpp`). La goutte s'étire avant le départ de l'arc, un col la relie au reliquat, puis se rompt. `pinchTime` / `PinchTime`, 0 par défaut, 0,04 s conseillé. Ni le format, ni les évaluateurs, ni les shaders ne changent de résultat. Option `--pinch` de `film.mjs`, `-DropSweatPinch=` de l'hôte.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Arcs liés à leur goutte | mesuré | personnage 1 063 sur 1 063, plante 26 sur 35 (les 9 autres sont jetés ou partent en entier) |
| Chutes dessinées avec un col à 0,04 s | mesuré | personnage 408 sur 1 063, plante 4 sur 35 |
| Déplacement de la pointe à 60 Hz, jusqu'au départ | réussi | 0,71 rayon au plus, 0,08 en médiane (limite : 1) |
| Volume constant à 2 % près | **non tenu** | prise `pointe` : 24 mm³ avant, 41 au départ. L'écart existait déjà d'une image à l'autre entre la goutte posée et la bille |
| Poses identiques dans les deux moteurs | réussi | `pinch.test.ts`, `DropSweat.Pinch.Parity`, à 0,001 mm près |
| `pnpm test`, `typecheck`, `lint` | réussi | 216/216 |
| `unreal/build.ps1 -Build -Test` | réussi | 47/47 |
| `run-web.mjs`, `pnpm test:diagnostic` | réussi | 0 erreur, WebGPU et WebGL 2 |
| Film `pointe`, normal et ralenti, WebGPU et Unreal 5.9 ; normal en WebGL 2 | regardé | étirement, col, rupture et rétraction lisibles |
| Coût sur le personnage (2 994 gouttes, Node) | mesuré | 0,032 ms par image pour 0,317 ms d'évaluation ; liens : 24 ms, au premier usage seulement |

Échecs en route :

- Première version : la bille suivait trop lentement sa trajectoire, le col restait caché. Retour à la trajectoire ramené de 5 à 3 durées de col.
- Une goutte qui arrive en courant (1 m/s) et tombe aussitôt faisait sauter la boule de 9 rayons. Elle reste sans col. C'est le cas de la plupart des chutes du personnage.
- La boule entrait de 1,2 mm dans le support et aurait dépassé au-dessus d'une feuille. La pointe descend maintenant pendant l'étirement.

Limites : dans Unreal, le reliquat se voit par-dessus la boule pendant environ 40 ms, car la translucidité n'écrit pas de profondeur. Pour la même raison, avec un col, les gouttes posées d'un support se dessinent par-dessus ses gouttes en vol. Le mode live n'a pas de col. Non mesuré : coût dans Unreal, aspect dans Raider.

## 2026-12-29 | Lot 6.4d.3. Col actif par défaut

Décision de l'utilisateur : `pinchTime` / `PinchTime` passe de 0 à 0,04 s dans les deux moteurs. 0 rend la chute d'avant.

Le col étant toujours là, son coût d'activation compte. Les liens entre chutes et gouttes lisent toutes les clés du fichier. Dans Unreal, chaque composant les calculait sur le fil de jeu, à sa première image. L'asset les calcule maintenant une fois, en tâche de fond, dès le chargement (`FDropSweatPinchLinks`, `UDropSweatAsset::GetPinchLinks`). Le lecteur Web les calcule dans son constructeur, une fois par fichier.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Activation dans Unreal, personnage (1,37 million de clés) | mesuré | 9,4 et 8,8 ms par composant avant ; 0,002 ms après |
| Composant Unreal, 3 014 gouttes, 600 images, col coupé puis actif | mesuré | médiane 0,548 contre 0,581 et 0,626 ms, écart du même ordre que le bruit ; GPU des gouttes 0,255 contre 0,237 et 0,212 ms |
| Liens sur le Web (Node), personnage | mesuré | 33 ms au chargement, après 90 ms de décodage et de préparation |
| `pnpm test`, `typecheck`, `lint` | réussi | 216/216, aucun test à changer |
| `unreal/build.ps1 -Build -Test`, `-Cycles` | réussi | 47/47, quatre verdicts sur quatre |
| `run-web.mjs`, `pnpm test:diagnostic`, `run-studio.mjs` | réussi | 0 erreur, WebGPU et WebGL 2 ; Studio 62/62 |
| Film `pointe`, WebGPU et Unreal 5.9, sans option puis avec `--pinch 0` | regardé | sans option, la goutte est retenue puis rattrape sa trajectoire ; avec 0, chute d'avant |

Échecs en route : un quatrième passage du banc Unreal, col coupé, a été perturbé (médiane 0,988 ms, maximum 72,8 ms) et n'est pas retenu. Le script de mesure écrasait `$P` par `$p` : trois lancements perdus.

À savoir : dans le Studio, le fichier rejoué a un col, la simulation en direct n'en a pas. Non mesuré : aspect dans Raider, coût à plusieurs personnages. La copie de Raider garde l'ancien plugin.

## 2026-12-29 | Lot 6.4d.4. Lentille des gouttes pendantes et en vol

Fait : une goutte pendante ou en vol montre le fond à l'envers. Le décalage de la loupe est multiplié par `lens` (5), selon la pendance de la goutte. Même formule en TSL et en HLSL (`dropMaterial.ts`, `DropSweatMaterialCode.h`), curseur dans le Studio, paramètre `DropSweat_Lens` dans Unreal. Une lecture hors de l'écran est repliée en miroir. Prise de film `lentille` : une pointe de feuille devant un ciel, un sol et un repère rouge.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Force 1, 3, 5 et 8, WebGPU et Unreal 5.9 | regardé | 5 retenu : tout le paysage s'inverse. 3 trop timide, 8 très réduit |
| Gouttes posées, films `peau` et `vitre`, 60 images, force 1 contre 5 | réussi | 0 pixel changé en WebGPU et WebGL 2, 5 au plus dans Unreal (bruit) |
| Films `pierre` et `feuille`, mêmes conditions | regardé | seules les gouttes pendantes et en vol changent, sans scintillement visible |
| Coût GPU Unreal, personnage, 2560 × 1440, ancien et nouveau matériau en alternance, 4 paires | mesuré | médianes 2,510 à 2,523 ms contre 2,521 à 2,551 ms ; une mesure perturbée à 3,013 ms, écartée |
| `pnpm test`, `typecheck`, `lint` | réussi | 216/216 |
| `run-web.mjs`, `pnpm test:diagnostic`, `run-studio.mjs` | réussi | 0 erreur, WebGPU et WebGL 2 ; Studio 62/62 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47 ; seul `M_DropSweat_Drop.uasset` gardé, les autres assets ne changent que d'octets |

Échecs en route :

- Le disque de base des gouttes Web, plat, passait aussi par la lentille : tache de ciel sous la feuille. Il en est exclu. Unreal n'a pas ce disque.
- Premier banc Unreal : 0,8 puis 1,1 ms pour les gouttes, au lieu de 0,2. Le poste était chargé ; la mesure en alternance l'a montré.

Limites : la goutte ne montre que ce que l'écran montre, objets proches de la caméra compris. Devant un fond noir, une partie de la goutte devient noire. Les facettes du maillage Web `game` se voient en gros plan (7.3c). Constaté : pour un même numéro d'image, le film Unreal a une image d'avance sur le film Web. Non mesuré : aspect dans Raider, coût GPU sur le Web.

## 2026-12-29 | Lot 6.4e. Buée sans trame visible

Fait : le centre d'une gouttelette de buée tombe n'importe où dans sa cellule, et le shader regarde les 4 cellules les plus proches (`wetness.ts`, `DropSweatMaterialCode.h`). La recherche est exacte : la zone sèche fait au plus 0,494 cellule. C'est l'étape 4 de la fiche, faite directement : le tirage uniforme efface la trame, les étapes 1 à 3 ne servent plus. Un hachage entier de 32 bits par cellule remplace quatre hachages de nombres à virgule. Rayons et densités inchangés.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Énergie de l'image à la période de la cellule, 1,4, 0,6 et 0,25 mm, en fois le bruit | réussi | avant 78, 760 et 2 770 ; après 2,1, 0,6 et 1,9. Même valeur en WebGPU et WebGL 2 |
| Travelling lent, écart entre images décalées de 0,3 pixel | réussi | 1,18 % avant, 1,12 % après |
| Luminosité moyenne de la buée | réussi | 0,2473 avant, 0,2475 après |
| Coût GPU Web, buée plein écran en 2560 × 1440, trois variantes alternées dans la même page, 20 couches | réussi | WebGPU 0,078 → 0,114 ms, soit +0,036 ; WebGL 2 0,068 → 0,111 ms, soit +0,044. Limite : 0,05 |
| Coût GPU Unreal, `ledge`, micro 0,6, buée 1, 4 paires alternées | réussi | 2,925 à 2,936 ms avant, 2,926 à 2,934 ms après |
| Films `canette` et `vitre`, 24 images, trois rendus | regardé | plus de rangées, mêmes gouttelettes partout, traînées nettes ; vitre sans buée inchangée à l'œil |
| `pnpm test`, `typecheck`, `lint` | réussi | 216/216 |
| `run-material.mjs`, `run-web.mjs`, `pnpm test:diagnostic`, `run-studio.mjs` | réussi | 0 erreur ; Studio 62/62 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47 ; seuls `MF_DropSweat_Wetness` et `M_DropSweat_DemoHost` gardés |

Le contrôle de régularité reste dans `run-material.mjs` : échec au-dessus de 6 fois le bruit.

Échecs en route :

- Première version, `pcg3d` par cellule : +0,073 ms en WebGPU, au-dessus de la limite. Un seul mot haché par cellule, un octet par valeur, des distances au carré et la taille du pixel calculée une fois ont ramené le coût sous la limite.
- Premier banc Unreal inutilisable : un calcul d'un autre projet tenait 11,7 Go de mémoire vidéo, 590 ms par image. Refait poste calme.
- Un commentaire du HLSL est recopié dans l'asset : le changer impose de relancer `-Content`.

Constaté, déjà présent avant ce lot : une grosse goutte prend parfois la couleur d'un seul trou de buée situé derrière elle et devient toute rouge sur la canette. Non mesuré : aspect dans Raider, ralenti complet.

## 2026-12-29 | Lot 7.3a. Relief des traînées

Constat : le relief n'avait jamais été visible. Le repère d'écran était normalisé, donc la pente était multipliée par la taille du pixel, environ 0,0001 m. `filmHeight` à 0, 1 ou 5 changeait au plus 0,01 % des pixels à 0,3, 1,1 et 3,5 m, en WebGPU comme dans Unreal. Buée et givre passaient par le même calcul : ils étaient plats aussi.

Fait, en TSL et en HLSL (`wetness.ts`, `DropSweatMaterialCode.h`) :

1. La pente est réelle, en mètres par mètre, et suit l'échelle du support.
2. La pente du film vient d'une B-spline quadratique sur 9 texels, avec sa dérivée exacte. Sous un texel par pixel, elle est moyennée.
3. `filmHeight` 1 vaut un film de 0,2 mm (l'ancien facteur, 2 mm, aurait donné des bords à plus de 45°).
4. Le film perd son relief là où la buée est revenue.
5. Le relief de la buée disparaît sous 10 pixels par cellule. Celui du givre ne sert qu'en très gros plan.

Choix de l'utilisateur, sur captures à 0,3, 1,1 et 3,5 m avec les forces 0, 1 et 2 : force 1.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Film `distance`, 165 images, forces 0, 1 et 2, écart entre images successives | réussi | force 1 contre 0 : 3,482 contre 3,467 en WebGPU, 3,464 contre 3,454 dans Unreal pendant le recul proche ; identique au-delà de 1 m et caméra fixe |
| Films `pierre`, `canette`, `peau` (deux moteurs), `givre` (WebGPU) | regardé | bords arrondis, reflets humides sur la sueur ; buée et givre inchangés à distance normale |
| Vues macro, buée et givre, WebGPU | regardé | gouttelettes bombées, cristaux en relief |
| Coût GPU Web, plein écran 2560 × 1440, variantes alternées, 20 couches | mesuré | WebGPU 0,156 → 0,229 ms, WebGL 2 0,124 → 0,197 ms, soit +0,073 ms. 0,006 ms seulement avec `filmHeight` 0 |
| Coût GPU Unreal, `ledge`, 4 paires alternées | non concluant | 2,854 à 3,728 ms contre 2,855 à 3,299 ms, poste perturbé. Aucun surcoût net sur la paire la plus calme (2,889 contre 2,854) |
| `run-material.mjs` | réussi | formule, échelle × 10, trame ; 13 lectures de la carte attendues au lieu de 4 |
| `pnpm test`, `typecheck`, `lint` | réussi | 216/216 |
| `run-web.mjs`, `pnpm test:diagnostic`, `run-studio.mjs` | réussi | 0 erreur ; Studio 62/62 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47 ; seuls `MF_DropSweat_Wetness` et `M_DropSweat_DemoHost` gardés |

Essais retirés : interpolation sur 4 texels (bords en escalier) ; relief du givre à distance normale (blocs de 2 × 2 pixels) ; relief des petites gouttelettes de buée (points blancs).

Limites : les marches de la carte elle-même restent visibles sur le bord de certaines traînées en gros plan. Non mesuré : aspect dans Raider, givre et vues macro dans Unreal.

## 2026-12-29 | Lot 7.3c. Facettes des gouttes sur le Web

Fait : de près, une goutte Web a 6 anneaux et 24 secteurs au lieu de 3 et 8. Les deux finesses partagent les mêmes sommets : deux listes de triangles dans un seul index, choisies par `setDrawRange`, sans appel de dessin en plus (`dropGeometry.ts`, `DropField.ts`). Le maillage fin sert dès que la plus grosse goutte dépasse 6 pixels de rayon. Au-dessous, l'octogone s'écarte du cercle de moins d'un demi-pixel. Marge de 15 % au retour. Qualité `studio` : toujours fin (avant, 6 et 14). Unreal n'est pas concerné, il a déjà ses propres maillages.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Films `pointe`, `vitre`, `canette`, avant et après, WebGPU | regardé | contours ronds, reflets et pli de la goutte pendante sans cassure |
| Films `pointe`, `vitre`, `canette`, `givre`, WebGPU et WebGL 2 | réussi | 0 erreur |
| Film `distance`, 165 images, WebGPU | réussi | image identique dès que la caméra est loin (image 60) ; aucun saut au changement de maillage (écart de 0,08 au plus, pour un niveau de 14,9) |
| Coût GPU, 1 600 gouttes en gros plan, 2560 × 1440, les deux maillages en alternance | mesuré | WebGPU 0,07 → 0,17 ms ; WebGL 2 0,37 → 0,49 ms. Budget : 0,5 ms |
| Coût CPU de `commit`, 16 384 gouttes | mesuré | 0,027 ms, recherche de la plus grosse goutte comprise |
| `pnpm test`, `typecheck`, `lint` | réussi | 217/217, un test ajouté : choix du maillage et marge |
| `run-material.mjs`, `run-web.mjs`, `run-cycles.mjs`, `pnpm test:diagnostic`, `run-studio.mjs` | réussi | 0 erreur ; Studio 62/62 |

Le choix vaut pour tout le support : une seule grosse goutte proche affine toutes les autres. Non mesuré : coût sur une carte graphique modeste.

## 2026-12-29 | Lot 7.6a. Générateur de la carte de boue

Fait : `pnpm mud` lance 40 000 paquets de boue sur un panneau d'un mètre et écrit une carte de 1024 × 1024 (`tools/mud`). Chaque paquet a un tir balistique. Sa tache s'allonge selon l'angle d'arrivée et s'élargit avec la vitesse. Un gros paquet projette des éclats et peut couler sur quelques centimètres.

- Rouge, ordre du premier impact : égalisé, donc un réglage `Mud` de 0,25 salit 25 % de la surface. En travers du bord d'une tache, l'ordre monte sur deux texels : le contour reste lisse à tous les réglages.
- Vert, épaisseur : 255 = 4 mm. Le premier paquet donne la forme, les suivants n'ajoutent que 22 % de leur épaisseur.
- Bleu, distance à la fissure : plaques de 34 mm redivisées en plaques de 14 mm, avec des jonctions en T. Les petites fissures s'ouvrent plus tard.

Calcul en `+ − × ÷ √` seulement, avec le générateur aléatoire de `packages/core` : aucune fonction dont le résultat dépend de la machine.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Deux exécutions, graine 1 | réussi | fichiers identiques à l'octet, pixels `bae8cd9e4a260b23` ; graine 2 différente |
| Part salie selon le réglage | réussi | 0 ; 0,051 ; 0,251 ; 0,502 ; 0,753 ; 1 pour 0 ; 0,05 ; 0,25 ; 0,5 ; 0,75 ; 1 |
| Raccord : écart moyen entre colonnes (ou lignes) voisines, au bord et ailleurs | réussi | au plus 1,4 écart-type au-dessus de la moyenne, sur les trois canaux |
| Image répétée 2 × 2 | regardé | aucune couture ; les grosses taches se reconnaissent d'une répétition à l'autre |
| `typecheck`, `lint` | réussi | 0 erreur |

Essai retiré : additionner toutes les épaisseurs. Moyenne de 3,7 mm et 40 % de la carte écrêtée, donc des taches plates aux bords en falaise. Avec 22 %, moyenne de 1,4 mm et 0,5 % écrêtée.

Tests gardés : aucun, l'outil ne sert à aucun code livré pour l'instant. Reste pour 7.6b : cacher la répétition à 3,5 m, et choisir où ranger la carte (2,85 Mo en PNG).

## 2026-12-29 | Lot 7.6b. Matériau de boue

Fait : `applyMud` sur le Web et `MF_DropSweat_Mud` dans Unreal, avec les mêmes formules. Un curseur `Mud` (0 à 1) ajoute les taches une à une, `Dryness` les éclaircit puis les fissure. La couche se pose avant l'humidité : la pluie mouille la boue. Projection en trois axes ou UV, hauteur limite au-dessus du sol, masque facultatif.

- Répétition cachée : plusieurs lancers superposés, un par axe et deux décalages de la carte par zone d'un demi-mètre. Un lancer de poids w reçoit le réglage `1 − (1 − m)^w`, donc leur réunion salit toujours la part demandée.
- Relief : vraie pente, adoucie à 45° au plus, éteinte à trois texels par pixel et sur le dernier pixel avant le contour.
- Carte rangée dans le paquet (`@drop-sweat/three/mud.png`, 2,91 Mo) et importée dans le plugin (`T_DropSweat_Mud`). Générateur ajusté depuis 7.6a : une tache qui grandit part de son centre.
- Films `mur` et `chaussure`, options `--mud`, `--muddry` et `--campath`.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Captures 0, 25, 50, 100 % et sèche, à 0,3, 1,1 et 3,5 m, mur et chaussure, Web et Unreal | regardé | mêmes taches, coulures et fissures dans les deux moteurs ; aucun motif répété visible à 3,5 m (`tools/film/out/76b/planche-*.png`) |
| `Mud` à 0 contre un maillage sans `applyMud`, WebGPU et WebGL 2, mur et chaussure | réussi | identique au pixel |
| Films Unreal `peau` et `canette` sans boue, contre 7.3a | réussi | même part de pixels changés qu'entre deux passages (21 et 16 %, bruit de Lumen). Mesuré avant la dernière retouche du relief, qui ne touche que la branche `Mud` > 0 |
| Carte finale | réussi | même graine, même fichier (`ce5ed2d68bac9107`) ; part salie 0,251, 0,502, 0,753 pour 0,25, 0,5, 0,75 ; raccord au plus 1,4 écart-type |
| Coût GPU Web, plein écran 2560 × 1440 | mesuré | WebGPU 0,06 → 0,14 ms de face, 0,19 ms en coin (trois axes) ; WebGL 2 0,05 → 0,17 et 0,24 ms |
| Coût GPU Unreal, mur plein écran 2560 × 1440, trois essais alternés | mesuré | 3,26 → 3,39 ms, soit +0,13 ms |
| `pnpm test`, `typecheck`, `lint`, `run-material.mjs` | réussi | 217/217 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47 ; seul `M_DropSweat_DemoHost` modifié, deux fichiers ajoutés |

Échecs corrigés en route :

- Relief à distance : scintillement dû aux pentes calculées par blocs de 2 × 2 pixels. Résidu en mouvement 7,01 avec relief, 5,33 sans, 5,35 une fois éteint avec la distance.
- Petites taches au bord noir et blanc sur le Web à 1,1 m : même cause. Pondérer par la couverture ne suffisait pas (pixels noirs restants à l'intérieur) ; éteindre le relief près du contour suffit.
- Trop de boue dans Unreal : l'import du PNG convertissait la carte de sRGB en linéaire.

Limites : `applyMud` avec `Mud` à 0 coûte encore 0,04 ms plein écran, donc ne pas l'appeler sur un objet propre. À 100 %, la boue fraîche brille moins dans Unreal que sur le Web : l'éclairage des deux scènes diffère. Non mesuré : carte graphique modeste, maillage animé, aspect dans Raider (7.6c).

Tests gardés : aucun. Les captures et la comparaison au pixel ont servi de preuve.

## 2026-12-29 | Correction de 7.6b. Boue refusée par certains supports dans Unreal

Défaut trouvé pendant l'essai 7.6c : un matériau dont la couleur ou la rugosité dépend de `PixelNormalWS` (Fresnel, irisation des matériaux glTF) ne compilait plus avec `MF_DropSweat_Mud`. Message : « Invalid node PixelNormalWS used for Normal input ». Cause : un seul nœud Custom calculait la couleur et la normale, donc la normale lisait aussi la couleur du support.

Fait : le nœud ne calcule que la boue. La couleur et la rugosité du support se mêlent dehors, par deux `Lerp`, avec la même formule. Le Web n'est pas concerné : TSL calcule la normale à part.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Pierre de la façade de Raider avec `MF_DropSweat_Mud`, avant et après | réussi | erreur de compilation au commandlet et en jeu, puis aucune |
| Films Unreal `mur` et `chaussure`, 15 vues, contre 7.6b | réussi | écart moyen de 0,31/255 au plus ; entre deux images de suite, 0,46 au plus |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47, aucune erreur de compilation |

Limite : `Mask` et `Normal` entrent toujours dans la normale. Écrit dans la notice du plugin. Coût GPU non remesuré : mêmes calculs. Test gardé : aucun.

## 2026-12-29 | Lot 7.6c. Boue réglée par la météo de Raider

Fait : `URaiderMudWeather` dans le pont (`docs/integration/raider`), essayé dans la copie de Raider. La pluie sur un sol mouillé salit peu à peu, l'orage lave, et sans pluie ou sous abri la boue sèche et se fissure. Salir et laver sont calculés ensemble, vers leur équilibre : pas de saut, et le résultat ne dépend pas du nombre d'images par seconde. Essai sur 25 m de soubassement découpés dans la façade (`materiau_boue.py`, `--mode boue`).

Relevés à chaque image, temps de la météo accéléré 20 fois :

| Phase | Part salie | Séchage |
| --- | --- | --- |
| Pluie (0,70), 26 s | 0 → 0,60, monte toujours | 0,89 → 0 |
| Éclaircie, 18 s | 0,64 → 0,65 (fin de la pluie), puis stable | 0 → 1 |
| Orage (1), 16 s | 0,65 → 0,16 | 0,74 → 0 |
| Orage sous abri, 6 s | 0,46, stable | 0,06 → 0,56 |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Sauts | réussi | 0,21 par seconde au plus en accéléré, soit 0,01 par seconde en jeu |
| Matériau contre composant | réussi | écart de 0,001 au plus |
| Porteur propre contre le mur d'origine, à 3,5 m | réussi | écart moyen 0,50/255 ; 0,37 à 0,40 autour, là où rien ne change. Maximum de 63 sur quelques pixels du porteur |
| Captures à 3,5 m et 1,1 m (`tools/raider-trial/out/boue-4/planche.png`) | regardé | éclaboussures denses au ras du sol, rares à 50 cm |
| Mode `pont` (gouttes), deux fonctions communes déplacées | réussi | mêmes valeurs d'abri, de séchage et de sueur. 3 815 gouttes au lieu de 5 832 : niveau 1 au lieu de 0, effet attendu de 7.2d, absent de la copie jusqu'ici |

Échecs corrigés en route : le matériau de l'asset n'est pas celui du niveau (porteur beige) ; `get_lod_material_slot` indisponible en commandlet ; défaut de compilation de `MF_DropSweat_Mud`, corrigé à part. Au premier lancement, Unreal montre son damier sur le porteur pendant la compilation des shaders.

Limites : les morceaux de façade portent aussi des murs intérieurs, donc la boue demande un maillage à part ou un masque. Personnage non fait (bottes, bas de robe). Non mesuré : coût GPU dans Raider, durées réelles jouées sans accélération. Rien n'a été écrit dans le vrai projet.

Tests gardés : aucun, l'essai `--mode boue` sert de contrôle.

## 2026-12-29 | Correction de 7.6b. Filets autour des taches de boue

Défaut trouvé sur la robe claire de Raider (essai 7.6d) : des filets sombres d'un pixel dessinaient le contour de taches pas encore déposées, les limites entre zones et la limite de hauteur. Il touchait les deux moteurs, mais ne se voyait pas sur la pierre ni sur le cuir sombre. Cause : le lissage du bord divise l'écart au contour par sa variation d'un pixel à l'autre. Un saut de la carte loin de tout contour donne une grande variation, donc une couverture partielle.

Fait : la variation se mesure sur l'écart borné à ± 0,06 (ou à la largeur de lissage au loin, si elle est plus grande). Même formule dans `mud.ts` et `DropSweatMaterialCode.h`.

Formules comparées sur la vraie carte, face à 144 échantillons par pixel, pour 10, 30 et 60 % de boue :

| Texels par pixel | Pixels propres salis à tort, avant | après | Erreur moyenne, avant | après |
| --- | --- | --- | --- | --- |
| 0,3 | 0,12 à 0,47 % | 0,07 à 0,42 % | 0,11 à 0,37 % | 0,09 à 0,35 % |
| 0,6 | 0,41 à 0,60 % | 0,08 à 0,33 % | 0,31 à 0,64 % | 0,23 à 0,76 % |
| 1 | 1,19 à 1,46 % | 0,18 à 0,56 % | 0,63 à 1,25 % | 0,39 à 1,65 % |
| 2 | 1,84 à 3,24 % | 0,22 à 1,23 % | 1,85 à 3,45 % | 1,75 à 4,42 % |

Contrepartie : à un texel par pixel et plus, les bords sont un peu plus nets, d'où une erreur moyenne plus haute sur un support très sale. Essai écarté : mettre tout le lissage à l'intérieur de la tache. Les filets disparaissent, mais l'erreur est multipliée par 1,7 à 6 de près et des trous s'ouvrent entre les taches qui se touchent.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Chaussure recolorée en clair, avant et après, WebGPU et WebGL2 | réussi | filets disparus, mêmes taches, aucune erreur de console |
| `Mud` 0 sur le Web, mur et chaussure, deux moteurs de rendu | réussi | identique au pixel |
| Films Unreal `mur` et `chaussure`, 15 vues, avant et après | réussi | sans boue : bruit entre deux passages (0,20/255). Avec boue : écart moyen de 1,5/255 au plus, à 3,5 m |
| `pnpm test`, `typecheck`, `lint` | réussi | 217/217 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47, aucune erreur de compilation |

Non mesuré : coût GPU (deux opérations de plus, aucune lecture). Test gardé : aucun.

## 2026-12-29 | Correction de 7.6b. Premières taches posées trop tôt

Défaut trouvé au même endroit que les filets : juste sous la limite de hauteur, des taches à demi couvertes, coupées net ou rayées de bandes. Cause : la carte range l'ordre d'impact dans des cases de 1/255 et note le bas de la case. Avec un réglage presque nul, les taches de la première case étaient déjà posées à moitié.

Fait : la comparaison prend le milieu de la case, dans `mud.ts` et `DropSweatMaterialCode.h`. La carte ne change pas.

| Réglage | Part salie avant | après |
| --- | --- | --- |
| 0,0001 | 0,0021 | 0,0001 |
| 0,01 | 0,0120 | 0,0100 |
| 0,25 | 0,2520 | 0,2510 |
| 0,9 | 0,9020 | 0,9035 |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Jupe de Raider, avant et après | réussi | bandes et traits disparus (`tools/raider-trial/out/tenue-2` et `tenue-3`, `ourlet.png`) |
| Chaussure claire sur le Web, WebGPU et WebGL2 | réussi | mêmes taches, écart moyen de 0,12/255 au plus, aucune erreur de console |
| `Mud` 0 sur le Web, mur et chaussure, deux moteurs de rendu | réussi | identique au pixel |
| Films Unreal `mur` et `chaussure`, 15 vues | réussi | écart moyen de 0,72/255 au plus ; entre deux images de suite, 0,48 au plus |
| `pnpm test`, `typecheck`, `lint` | réussi | 217/217 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47, aucune erreur de compilation |

Test gardé : aucun.

## 2026-12-29 | Lot 7.6d. Boue sur le personnage de Raider

Fait : `URaiderMudWeather::AddMudToVisit` salit les chaussures, les collants et le bas de la robe, essayé dans la copie de Raider. La pluie salit comme au pied d'un mur. S'ajoutent la marche sur un sol trempé (90 s à 150 cm/s pour salir aux deux tiers, plus vite en courant) et la boue de la terrasse (15 s). L'eau lave en 5 s. L'abri est celui que le jeu calcule déjà. `materiau_tenue.py` insère `MF_DropSweat_Mud` dans les cinq matériaux de la tenue. `Target` devient `Targets` : la tenue et la jupe partagent le même sol.

Relevés à chaque image, temps de la météo accéléré 10 fois (`--mode tenue`) :

| Phase | Part salie | Séchage |
| --- | --- | --- |
| Immobile sous la pluie, 4 s | 0,01 → 0,09 | 0 |
| Marche, 5 s (10 m) | 0,11 → 0,51 | 0 |
| Course, 5 s (24 m) | 0,52 → 0,76 | 0 |
| Éclaircie, 26 s | 0,76, stable | 0,02 → 1 |
| Marche dans le château, pluie dehors, 3 s | 0,76, stable | 0,06 → 0,18 |
| Marche dans la boue de la terrasse, 4 s | 0,15 → 0,47 | 0 |
| Pieds dans la fontaine, 3 s | 0,02 → 0 | 0 |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Sauts | réussi | 0,15 par seconde au plus en accéléré, soit 0,015 par seconde en jeu |
| Matériaux réglés | réussi | 7 emplacements, aucune erreur de compilation de shader |
| Captures propre, marche, course, sec (`tools/raider-trial/out/tenue-3/planche.png`) | regardé | taches fixes sur la jupe simulée, denses aux pieds, rares en haut ; boue sèche fissurée |
| Mode `boue` (pied du mur) après le passage à `Targets` | réussi | mêmes valeurs que 7.6c à 0,007 près |

Échecs corrigés en route : au premier essai le personnage ne marchait pas, car le jeu avance avec `Z` et non `W`. L'ourlet est à 53 cm du sol : avec 60 cm de portée, la robe n'avait que quelques points, donc 70 cm. Deux défauts de `MF_DropSweat_Mud` vus sur le tissu clair, corrigés à part.

Limites : la boue suit la hauteur, pas les gestes ; elle ne distingue pas la jambe avant de la jambe arrière. Aucune trace n'est laissée sur le sol. Non mesuré : coût GPU dans Raider, durées jouées sans accélération, comparaison au pixel de la tenue propre avec les matériaux d'origine. Après le saut vers la terrasse, le jeu tombe à 8 images par seconde pendant l'essai ; cause non cherchée. Rien n'a été écrit dans le vrai projet.

Tests gardés : aucun, l'essai `--mode tenue` sert de contrôle.

## 2026-12-30 | Lot 7.6e. Boue réaliste, d'après des photos

Demande : plus de photoréalisme, comparé à des photos et vidéos. Références : 24 photos Flickr sous licence Creative Commons (trouvées par Openverse) et les images de la vidéo de départ. Elles ont servi à regarder, rien n'en est repris et aucune n'est dans Git.

Écarts vus sur l'ancienne boue : taches trop grosses et toutes pareilles, aplat opaque, pas de traces d'eau sale, bas de la chaussure pas plus chargé que le haut, boue légère invisible de loin.

Fait, dans `tools/mud` puis à l'identique en TSL et en HLSL :

- Carte de 50 cm à taille réelle (`scale` 0,5 au lieu de 1), 1024 × 1024, 100 000 paquets de 0,6 à 10 mm, groupés en gerbes de même direction. Certains sont de l'eau à peine chargée de terre. Vert = racine de l'épaisseur (255 = 3 mm).
- Opacité selon l'épaisseur : une couche mince teinte, une couche épaisse cache. L'épaisseur augmente là où il y a beaucoup de boue.
- Boue sèche beige et mate (rugosité 0,95), fraîche sombre et luisante (0,28). Teinte un peu différente par tache. Fissures seulement au-dessus de 0,7 mm.
- De loin, la part salie moyenne remplace les taches trop petites pour l'écran : 0,017 à 0,024 à toutes les distances pour une valeur juste de 0,024, contre 0,005 avant à 8 points de carte par pixel.
- Dans le pont de Raider, les éclaboussures montent à 1 m (`ReachCm`), car l'ourlet est à 53 cm du sol.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Photos et jeu côte à côte (`tools/raider-trial/out/tenue-r3/comparaison.png`) | regardé | mêmes points fins en gerbes, traces translucides, chaussure encroûtée beige |
| `Mud` 0 sur le Web, mur et chaussure, WebGPU et WebGL2 | réussi | identique au pixel |
| WebGPU contre WebGL2, chaussure, 12 vues | réussi | écart moyen de 0,38/255 au plus, aucune erreur de console |
| Films Web et Unreal, mur et chaussure, 15 vues chacun à 3,5, 1,1 et 0,3 m (`planche-mur.png` et `planche-chaussure.png`, même dossier) | regardé | mêmes taches aux mêmes endroits dans les deux moteurs ; stable d'une image à la suivante (0,50/255 au plus) |
| `Mud` 0 dans Unreal, contre les films d'avant | réussi | chaussure : 0,01 à 0,86/255. Mur : 0,22 avant toute boue, puis un décalage uniforme de luminosité de 0,7 au plus, du même ordre qu'entre deux anciens passages |
| Essai de Raider, mode `tenue` (`tenue-r3`) | réussi | immobile 0,01 → 0,12 ; marche 0,14 → 0,63 ; course 0,65 → 0,95 ; séchage 0,02 → 1 à salissure stable ; abri stable ; terrasse 0,17 → 0,57 ; fontaine 0,05 → 0 |
| Essai de Raider, mode `boue` (`boue-r2`), avant le réglage de la rugosité | réussi | pluie 0 → 0,59 ; éclaircie 0,64, séchage 0 → 1 ; orage 0,64 → 0,16 ; abri stable |
| Coût GPU Web, 2560 × 1440 | mesuré | WebGPU 0,06 → 0,16 ms de face, 0,22 ms en coin ; WebGL2 0,05 → 0,18 et 0,26 ms. Avant ce lot : 0,14 et 0,19 ; 0,17 et 0,24 |
| Coût GPU Unreal, mur, 2560 × 1440, trois essais alternés | mesuré | 3,25 → 3,39 ms, soit +0,14 ms ; +0,13 ms avant ce lot |
| `pnpm test`, `typecheck`, `lint` | réussi | 217/217 |
| `unreal/build.ps1 -Build -Content -Test`, paquet Development | réussi | 47/47, aucune erreur de compilation |

Échecs corrigés en route : première version trop orange une fois fraîche et trop pâle une fois sèche ; semelle pas assez chargée ; boue légère qui disparaissait de loin. La rugosité fraîche, d'abord à 0,38, donnait une boue mate.

Limites : sous un ciel couvert, la boue fraîche reste assez mate dans Raider ; le reflet demande une lumière directe. Pas de paquets de terre qui dépassent du contour. La boue suit la hauteur, pas les gestes ni les plis. La carte pèse toujours 3 Mo (poids Web : lot 7.4). Une capture de `boue-r2` (« porteur-propre ») montre le damier d'Unreal pendant la compilation des shaders. Non mesuré : coût GPU dans Raider. Les 8 images par seconde après le saut vers la terrasse restent sans explication.

Tests gardés : aucun.

## 2026-12-30 | Lot 7.6f. Croûte de terre autour de la semelle

Demande : des paquets de terre qui dépassent de la chaussure. C'était l'écart le plus visible avec les photos après 7.6e.

Fait, avec la même forme et les mêmes formules dans les deux moteurs :

- `makeMudCrust` (`packages/three/src/mudCrustGeometry.ts`) tire un second maillage du bas de la chaussure : triangles de 2 mm, normales lissées, doublure et dessous retirés. Chaque sommet reçoit un niveau, fort en bas et irrégulier (mottes de 40, 13, 6 et 3,5 mm). La croûte sort quand la boue dépasse ce niveau, de 5 mm environ (`thickness`, `DropSweat_MudCrust`).
- `addMudCrust` (Web) et `M_DropSweat_MudCrust` (Unreal) : mêmes réglages que les taches, qui passent par-dessus. Grains de terre de 1,8 et 0,7 mm, éteints de loin. Un maillage animé garde ses os.
- `pnpm mud:crust` écrit la forme dans un glb. `-run=DropSweatBind -Crust=… -Mesh=…` l'importe sans toucher à ses tangentes. `croute.ps1` le fait pour la copie de Raider, et `AddMudToVisit` attache la croûte à la tenue.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| `Mud` 0 sur le Web, avec et sans croûte, WebGPU et WebGL2 | réussi | identique au pixel |
| WebGPU contre WebGL2, 32 vues | réussi | écart moyen de 0,70/255 au plus, aucune erreur de console |
| Web et Unreal, 15 vues à 3 distances | regardé | mêmes paquets, même contour, reliefs éclairés du même côté ; Unreal plus clair partout, comme avant |
| Essai de Raider, mode `tenue` (`tenue-m3`, `avant-apres.png`) | réussi | 8 matériaux au lieu de 7 ; immobile 0,01 → 0,12 ; marche 0,15 → 0,64 ; course 0,65 → 0,95 ; séchage 0,02 → 1 ; terrasse 0,20 → 0,62 ; fontaine 0,006 → 0 |
| Coût GPU Unreal, chaussure à 0,3 m, 2560 × 1440, trois essais alternés | mesuré | 2,80 → 2,87 ms, soit +0,07 ms (+0,04 ms avant les deux corrections du reflet) |
| Coût GPU Web, même taille | mesuré | WebGPU +0,04 ms de près, +0,03 ms de loin. WebGL2 : +0,08 ms puis +0,14 ms de près selon l'essai, la carte tournant moins vite au second |
| Taille | mesuré | démonstration : 6 144 sommets, 10 267 triangles, 0,4 s ; les deux chaussures de Raider : 28 155 sommets, 45 649 triangles, 4 s |
| `pnpm test`, `typecheck`, `lint` | réussi | 217/217 |
| `unreal/build.ps1 -Build -Content -Test -Package` | réussi | 47/47, aucune erreur de compilation |

Échecs corrigés en route :

- Première croûte trop régulière, comme de la crème : niveau irrégulier ajouté.
- Paquets isolés au-dessus de la semelle : retirés s'ils ne descendent pas à moins de 15 mm du sol.
- Le Web prenait le sol à 0 et l'outil le bas du maillage : deux formes un peu différentes. Le bas du maillage sert partout.
- En jeu, filets clairs sur la boue fraîche : reflet rasant réduit, et rugosité plus forte là où le relief est plus fin qu'un pixel.
- `tenue-m2` s'est arrêté à la fontaine : lecture d'un pointeur nul dans `AV7Environment::HandleMud` (`V7Mud.cpp:50`, code de Raider), à moins d'une image par seconde. Ni `tenue-m1` avant, ni `tenue-m3` après n'ont eu cet arrêt. Cause non cherchée.

Limites : la croûte ne tombe pas et ne laisse rien au sol. Elle ne s'écrase pas sous le pied. Les courbes de niveau visibles à moins de 15 cm viennent de la carte des taches, déjà là avant. Si la chaussure change, refaire la croûte. `Mud` 0 avec croûte n'est pas comparé au pixel dans Unreal. Non mesuré : coût GPU dans Raider. Rien n'a été écrit dans le vrai projet.

Tests gardés : aucun.

## 2026-12-30 | Lot 7.4. Poids Web

Demande : mesurer le téléchargement réel, essayer une carte d'humidité de 512 et son partage entre objets. Aucun changement de format, ni de solveur, ni de shader.

Fait :

- `pnpm weight <fichiers…>` (`tools/weight/weight.ts`) : taille brute, gzip 6, Brotli 5 et 11, bloc par bloc pour un `.dsweat`.
- `loadDropSweat` lit aussi un fichier gzip. Il le reconnaît à ses deux premiers octets, pas à son nom. `pnpm bake-cli … -o x.dsweat.gz` l'écrit. Raison : beaucoup d'hébergeurs ne compressent pas les `.dsweat`.
- Les lecteurs d'un même fichier chargé partagent la carte d'humidité et le masque. La texture est libérée avec le dernier lecteur.
- Carte de boue : la distance aux fissures n'est gardée que là où la boue est assez épaisse pour se fissurer. Le Web reçoit `mud.webp`, sans perte. Unreal garde `mud.png`, allégée elle aussi, et `T_DropSweat_Mud` est régénérée.

| Fichier (Ko) | Brut | gzip 6 | Brotli 5 | Brotli 11 |
| --- | --- | --- | --- | --- |
| Rebord sous l'orage | 4 986 | 588 | 426 | 357 |
| Plante | 5 012 | 395 | 329 | 294 |
| Mur | 5 460 | 570 | 451 | 389 |
| Chaussure | 5 810 | 698 | 603 | 503 |
| Vitre | 6 047 | 1 885 | 1 443 | 1 218 |
| Canette | 5 096 | 1 109 | 780 | 653 |
| Sueur du personnage, 60 s | 23 476 | 12 619 | 10 082 | 9 241 |
| Vitre, carte 512 | 2 975 | 1 209 | 967 | 837 |
| Canette, carte 512 | 2 024 | 615 | 443 | 382 |
| Carte de boue, avant (`mud.png`) | 2 982 | non compressible | | |
| Carte de boue, après (`mud.webp`) | 1 350 | non compressible | | |
| Page d'exemple, three.js compris | 1 029 | 288 | 260 | 232 |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Boue avant et après sur le Web (WebGPU, boucles en gzip après) | réussi | boue fraîche identique au pixel ; boue sèche : 587 pixels au plus sur 1 024 000 changent de plus de 2/255, au bord des fissures |
| Boue avant et après dans Unreal, 12 vues | réussi | écart moyen de 0,15/255 au plus, le même sans boue : c'est le bruit du rendu |
| WebGL2 contre WebGPU, chaussure, 21 vues | réussi | écart moyen de 0,40/255 au plus, aucune erreur |
| `run-web.mjs`, paquet construit, WebGPU et WebGL2 | réussi | aucune erreur de console, de page ni de réseau |
| `bake-cli`, `.dsweat.gz` contre `.dsweat` | réussi | même contenu à l'octet |
| `pnpm test`, `typecheck`, `lint` | réussi | 219/219 |
| `unreal/build.ps1 -Content`, puis `-Test` | réussi | 47/47 ; les 14 autres ressources réécrites sont remises comme avant |

Carte de 512 : refusée par défaut. Sur la vitre, les traînées s'épaississent et deviennent des chaînes de carrés, visibles à 16 cm. Sur la canette, rien de visible à l'œil. `--res 512` reste un choix pour les objets couverts de buée ou vus de loin.

Piste non retenue ici : la sueur longue reste lourde, car ses clés se compressent mal. Rangées par colonnes et différences, elles passent de 2 972 à 1 377 Ko en gzip (essai sur un quart des clés). Il faut un nouveau conteneur de transport, donc l'accord de l'utilisateur.

Échec corrigé en route : le premier essai du partage échouait, car d'autres tests du même fichier ne libèrent pas leurs lecteurs. Il lit maintenant son propre fichier.

Limites : charger deux fois la même adresse crée deux cartes, il faut réutiliser le résultat de `loadDropSweat`. Le partage ne concerne que le Web. `DecompressionStream` demande un navigateur de 2023 ou plus récent. Qui importait `@drop-sweat/three/mud.png` doit passer à `mud.webp`. Non mesuré : temps de téléchargement sur un vrai réseau, temps de décompression, gain de mémoire vidéo relevé sur la carte.

Tests gardés : lecture d'un fichier gzip ; carte partagée puis libérée avec le dernier lecteur (échoue sans le partage).

## 2026-12-30 | Lot 7.4b. Version Web `.dsweatz`

Demande : alléger les longues boucles de sueur, avec un format de téléchargement en plus du `.dsweat` (accord de l'utilisateur). Le `.dsweat` v1 ne change pas d'un octet.

Fait :

- `packDsweat` et `unpackDsweat` (`packages/format/src/transport.ts`) : chaque table est rangée par colonnes d'octets, et chaque valeur par son écart à la ligne d'avant, ou à la pente d'avant pour la position sur le triangle. Même taille avant gzip, magie `DSP1`. Description dans `docs/FORMAT.md`.
- `.dsweatz` : ce rangement, puis gzip 9. `packDsweat` relit son résultat et refuse un fichier qu'il ne rendrait pas à l'octet près.
- `loadDropSweat` et `parseDropSweat` le lisent. `pnpm web-pack` convertit dans les deux sens, sans jamais remplacer un `.dsweat`. `pnpm bake-cli -o x.dsweatz` l'écrit. `pnpm weight` en affiche le poids.

| Boucle (Ko) | Brut | gzip seul | `.dsweatz` | Gain sur le brut |
| --- | --- | --- | --- | --- |
| Sueur du personnage, 60 s | 23 476 | 12 622 | 5 747 | 4,1 |
| Vitre | 6 047 | 1 876 | 1 231 | 4,9 |
| Canette | 5 096 | 1 104 | 723 | 7,0 |
| Chaussure | 5 810 | 692 | 546 | 10,6 |
| Rebord sous l'orage | 4 986 | 583 | 380 | 13,1 |
| Plante | 5 012 | 390 | 282 | 17,8 |
| Mur | 5 460 | 573 | 282 | 19,4 |

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| Aller-retour des 7 boucles | réussi | mêmes octets |
| Chrome, 5 scènes, 2 instants, WebGPU et WebGL2, contre le `.dsweat` | réussi | écart de 1/255 au plus, comme entre deux rendus du même fichier brut |
| Temps de remise en place (Node, PC occupé), en plus de gzip | mesuré | 160 à 340 ms pour les 60 s de sueur, 23 à 39 ms pour les autres boucles essayées |
| `pnpm test`, `typecheck`, `lint` | réussi | 222/222 |

Essais non retenus : prévision selon le temps entre deux clés, ou remise à zéro au changement de triangle (1 à 3 % de mieux, code plus lié au format) ; filtre d'image sur la carte d'humidité (aucun gain net) ; colonnes sur `PXUV` (plus lourd sur la chaussure).

Échecs corrigés en route :

- Première version fausse avec un `Buffer` de Node : `slice` y partage la mémoire au lieu de copier. Le contrôle sur les vraies boucles l'a montré.
- Première comparaison d'images sans valeur pour le personnage, hors du cadre : cadrage corrigé.
- En WebGL2, trois vues différaient de 1/255 alors que le témoin était identique. Vues refaites six fois par version : le fichier brut varie autant.

Limites : la remise en place se fait sur le fil principal, d'où un arrêt court au chargement d'une boucle de 60 s. Unreal et le Studio ne lisent que le `.dsweat`. Non mesuré : temps de chargement sur un vrai réseau et sur téléphone.

Tests gardés : aller-retour sur la référence et 50 fichiers aux octets quelconques ; empreinte du rangement (les fichiers publiés doivent rester lisibles) ; fichier coupé refusé ; lecture par `loadDropSweat`.

## 2026-12-30 | Lot 7.6g. Ralentissement et arrêt pendant l'essai de Raider

Demande : trouver la cause des 8 images par seconde après le saut vers la terrasse (7.6d) et de l'arrêt à la fontaine dans `V7Mud.cpp:50` (`tenue-m2`, 7.6f).

Résultat : une seule cause, et elle est dans notre script d'essai. Ni le jeu, ni la terrasse, ni la boue ne sont en faute.

- Juste avant le saut, `essai.py` écrivait `b.set_editor_property('mud', .1)`. Dans l'éditeur, cette écriture notifie le composant, qui relance la construction de son acteur (`UActorComponent::ConsolidatedPostEditChange`, puis `AActor::RerunConstructionScripts`).
- Le personnage est un Blueprint : tous ses composants sont détruits puis refaits. `ADemoVisit` garde les anciens. Le jeu attend alors le calcul du tissu à chaque image (`EventWait/Cloth` : 21 ms, puis 233 ms).
- Au ramassage de mémoire suivant, `Driver->Body` devient nul et `HandleMud` le lit sans contrôle. `tenue-m1` et `tenue-m3` finissaient sans doute avant ce ramassage.

Correction : `regler()` écrit sans notifier (`PropertyAccessChangeNotifyMode.NEVER`). Elle sert aux deux endroits qui écrivaient sur le personnage (`tenue`, et `pont` phase 4). Aucun code de Raider ni du raccord n'est changé.

| Contrôle | Résultat | Valeur |
| --- | --- | --- |
| Même jeu : écriture sans notifier, puis terrasse et cour (`lieux-preuve`) | réussi | 27,6 et 27,1 ms par image, corps valide |
| Même jeu : écriture avec notification, cour | défaut reproduit | corps détruit, 221 ms par image, puis arrêt à `V7Mud.cpp:50` après `obj gc` |
| `tenue` avant (`tenue-p1` à `p3`) | défaut 3 fois sur 3 | terrasse 4,8 à 8,5 images/s ; fontaine 3,9 à 8,4 |
| `tenue` après (`tenue-corrige`) | réussi, un seul essai | terrasse 32,2 images/s ; fontaine 37,7 ; corps valide partout ; boue 0,57 puis 0 |
| `pont` après (`pont-corrige`) | réussi | sueur 0,4 et pluie 1 sur le même visage |
| Calcul de la boue coupé et remis dans le même jeu (`lieux-ab`) | sans effet visible | allumé 23,0 / 23,5 / 24,0 ms ; coupé 19,0 / 25,9 / 26,9 ms |

Écarté en route : la terrasse, la marche, le sol trempé, le temps accéléré, la visite du château, la limite d'images en arrière-plan et le ramassage de mémoire seul. Le nombre d'images par seconde des anciens essais était faux : l'horloge du script est plafonnée à 0,125 s par image, d'où « 8 images par seconde ». Le vrai chiffre descendait à 0,6.

Limites : la reconstruction est vérifiée dans les sources (sous `WITH_EDITOR`) et par l'essai, pas dans un jeu compilé. Même sans défaut, l'image attend le tissu 12 à 20 ms sur ce PC chargé (3 ms dans `tenue-p3`) : non étudié. Le coût GPU de la boue dans Raider reste non mesuré.

Outils : mode `lieux` (cadence réelle et corps, lieu par lieu) ; `tenue` relève les vraies images par seconde et l'état du corps. Tests gardés : aucun.

## 2026-12-30 | Lot 7.6h. Attente du tissu de la robe dans Raider

Demande : réduire l'attente du tissu vue au lot 7.6g (12 à 20 ms par image sur le PC chargé), dans la copie de Raider.

Cause : la robe (`CA_Spring_Skirt`, 4 704 sommets, 9 216 triangles) a l'option `UseCCD` (collision continue). Le moteur quitte alors sa voie rapide (ISPC) pour `ApplyInternalCCD`, sommet par sommet, à chaque passe. La robe ne touche pourtant que 14 capsules (`PHYS_Spring_SkirtContacts`).

Correction, dans la copie seulement : `It->SetIntPropertyValue("UseCCD",-1,0);` dans `DemoVisit.cpp`, à côté des autres réglages du tissu. À recopier dans le vrai projet par l'utilisateur.

| Mesure, même jeu, relevés alternés | Avec `UseCCD` | Sans |
| --- | --- | --- |
| Attente du tissu (`tissu-2`, 3 relevés) | 13,2 / 13,3 / 16,0 ms | 6,2 / 8,7 / 11,4 ms |
| Image entière (`tissu-2`) | 20,6 / 20,7 / 23,8 ms | 13,8 / 16,4 / 19,0 ms |
| Attente du tissu, ligne C++ compilée (`tissu-3`, 4 relevés) | 18,6 / 18,4 / 18,1 / 18,4 ms | 13,4 / 16,0 / 13,1 / 14,8 ms |
| Image entière (`tissu-3`) | 27,7 / 26,3 / 26,9 / 27,2 ms | 20,8 / 23,5 / 20,6 / 22,3 ms |
| Collision, par passe (trace) | 0,61 ms | 0,08 ms |

Aspect : marche, course et demi-tour, puis 6 courses par réglage à 20 et 30 images par seconde. La jupe garde la même allure et aucune jambe ne la traverse. Les poses ne tombent pas au même instant : comparaison à l'œil, pas au pixel.

Autre constat : le moteur règle le nombre de passes sur la durée de l'image (`60 × durée × 4`, 6 au plus). Une image lente coûte donc plus de calcul.

Essais non retenus :

- 4 passes au plus au lieu de 6 : 1 à 4 ms de moins avec `UseCCD`, rien de net sans lui.
- Moins de découpage entre les cœurs, en pensant que l'attente des fils coûtait plus que le calcul : c'est l'inverse, 33 à 37 ms. Sans aucun découpage, 83 à 114 ms.

Échec en route : premier essai arrêté avant toute mesure, car le script prenait un composant de robe déjà détruit (`TRASH_…`).

Limites : PC partagé avec d'autres programmes, donc temps à comparer dans un même jeu seulement. Non mesuré : jeu compilé, PC au repos, cheval, escalade, nage, glissade. Il reste surtout la raideur en flexion (0,5 ms par passe) : la réduire demande un maillage simulé plus léger, donc un changement d'aspect possible.

Outils : mode `tissu`. Tests gardés : aucun.

## 2026-12-30 | Lot 7.6i. Robe simulée plus légère dans la copie de Raider

Demande : essayer une robe simulée avec moins de sommets, avec des images avant et après pour juger les plis.

Fait :

- `tools/raider-trial/robe_legere.py` : relit la grille du calcul (96 colonnes, 49 rangées), la réduit, recalcule ses normales et refait la robe par le graphe Dataflow d'origine. Il écrit un nouveau fichier. Les trois fichiers d'origine ont la même empreinte avant et après.
- Une ligne dans `DemoVisit.cpp` (copie) charge `CA_Robe_64` si elle existe.
- Variante `robe<colonnes>` dans le mode `tissu`.

| Robe, même jeu, 4 relevés alternés, PC très chargé (`robe-1`) | Sommets | Attente du tissu | Image entière |
| --- | --- | --- | --- |
| Actuelle, sans `UseCCD` | 4 704 | 14,6 / 18,0 / 18,2 / 15,1 ms | 22,3 / 26,3 / 27,0 / 23,0 ms |
| Témoin refait à l'identique | 4 704 | 17,7 / 18,1 / 16,4 / 17,2 ms | 25,5 / 26,1 / 24,9 / 25,3 ms |
| 72 × 37 | 2 664 | 6,6 / 10,9 / 7,6 / 7,5 ms | 14,4 / 20,1 / 15,1 / 14,9 ms |
| 64 × 33 | 2 112 | 4,8 / 4,9 / 4,5 / 4,6 ms | 12,8 / 13,2 / 12,3 / 12,2 ms |
| 48 × 25 | 1 200 | 2,4 / 2,5 / 2,5 / 2,4 ms | 11,3 / 12,1 / 12,0 / 11,3 ms |

| Contrôle de la robe 64 × 33 chargée par le C++ | Résultat | Valeur |
| --- | --- | --- |
| Attente du tissu (`robe-2`) | réussi | 3,4 / 3,5 / 2,8 ms |
| Course à 20 images par seconde (`robe-2`) | réussi à l'œil | aucune jambe ne traverse |
| Boue, essai `tenue` complet (`tenue-robe`) | réussi | 8 matériaux ; immobile 0,12, marche 0,64, course 0,95, à 0,003 près comme `tenue-m3` ; terrasse 0,57, comme `tenue-corrige` (0,57 à 0,70 selon les essais avec l'ancienne robe) ; corps valide |
| Tour de la jupe au repos | réussi | 209,0 cm contre 209,1 cm en bas |

**Le gain dépend de la charge du PC.** Sur un PC calme, l'ancienne robe avec `UseCCD` n'attendait que 3,0 ms (`tenue-p3`) et l'image durait 8,4 ms. Avec la robe légère, l'attente est de 0,7 ms et l'image dure toujours 8,4 ms (`tenue-robe-seul`) : la carte graphique et le fil de rendu limitent déjà. Les gains des lots 7.6h et 7.6i valent donc quand d'autres programmes occupent le processeur, ou sur un processeur plus faible (non essayé).

Mesure `tenue-robe-seul` dérangée deux fois par Discord et T3 Code (code 75) : ces deux valeurs sont indicatives.

Échecs corrigés en route :

- Première série de robes sans normales (0 au lieu de -0,93) : la liaison avec le maillage affiché aurait été fausse. Normales recalculées avant l'import.
- `tenue-robe` tournait à 17 à 30 images par seconde. Refait presque seul sur la carte : 112 à 124. Le ralentissement venait des travaux voisins.

Limites : les CSV bruts de `robe-1` ont été remplacés par ceux de `robe-2`, il ne reste que ce tableau. L'aspect se juge à l'œil, les poses ne tombent pas au même instant. La robe 48 × 25 paraît plus raide en course. Non essayé : cheval, escalade, nage, glissade, jeu compilé. Le choix de la robe revient à l'utilisateur.

Tests gardés : aucun.

## 2026-12-30 | Lot 7.6i, suite. Robe à 2 664 sommets retenue

Réponse de l'utilisateur sur la planche : « la deux ». Comprise comme la deuxième ligne, 72 × 37, soit 2 664 sommets. `robe_legere.py` écrit maintenant cette robe par défaut, et la copie la charge.

| Contrôle dans la copie | Résultat | Valeur |
| --- | --- | --- |
| Robe écrite par l'outil | réussi | 49 × 96 réduite à 37 × 72 ; les trois fichiers d'origine inchangés |
| Robe chargée par le jeu | réussi | `CA_Robe_72` relue sur le composant, réglages 0, 2, 4, 6 |
| Course à 20 images par seconde (`robe-3`) | réussi à l'œil | aucune jambe ne traverse |
| Boue, essai `tenue` complet (`tenue-robe72`) | réussi | 8 matériaux ; 0,12, 0,63, 0,95, terrasse 0,57 ; corps valide ; 88 à 118 images par seconde |

| Relevé alterné (`robe-3`), processeur libre à 16 à 24 % | Attente du tissu | Image entière |
| --- | --- | --- |
| 72 × 37 | 2,9 / 1,6 / 4,5 ms | 19,7 / 10,4 / 24,6 ms |
| 64 × 33 | 1,3 / 0,7 / 3,5 ms | 11,1 / 9,0 / 24,8 ms |

Les durées d'image de cet essai varient du simple au double pour une même robe : d'autres travaux occupaient la carte. Elles ne départagent pas les deux robes. L'attente du tissu est plus longue d'environ 1 ms avec 72 × 37 dans les trois tours.

Non essayé : cheval, escalade, nage, glissade, jeu compilé. Tests gardés : aucun.
