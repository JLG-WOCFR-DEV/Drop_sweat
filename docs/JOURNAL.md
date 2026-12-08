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
