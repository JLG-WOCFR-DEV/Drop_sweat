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
