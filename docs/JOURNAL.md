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
