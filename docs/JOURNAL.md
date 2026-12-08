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
