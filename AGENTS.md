# Drop_sweat — consignes pour les agents

Gouttes, sueur, pluie et givre sur maillages, pour Three.js (WebGPU / WebGL2) et Unreal 5.9. Solveur déterministe, boucles `.dsweat` rejouées dans les deux moteurs.

## Avant de coder

1. Lire `docs/etape6/GUIDE.md` : routine, commandes, pièges, tableau d'avancement.
2. Prendre le premier lot non terminé. Lire **sa** fiche dans `docs/etape6/`, pas les autres.
3. `PLAN.md` §14 est le contrat. `docs/JOURNAL.md` contient les résultats : lire la dernière entrée, chercher le reste par mot-clé.

## Règles fixes

- Ne rien modifier hors de ce dossier. Les projets voisins et le moteur Unreal se lisent seulement.
- Format `.dsweat` v1, unités, ordre du tick et déterminisme sont des contrats. TypeScript et Rust/WASM restent identiques au bit près.
- Tout rendu vit dans deux moteurs : TSL et HLSL changent dans le même lot.
- Vérifier une API dans les sources avant de l'utiliser.
- Navigateur toujours sans fenêtre. Contrôles en local, jamais de GitHub Actions.
- Compiler Unreal par `unreal/build.ps1`. Ne jamais fermer un éditeur ouvert.
- Garder les fins de ligne de chaque fichier. Textes destinés à l'utilisateur en français.
- Un lot, un commit. Écrire le journal, y compris les échecs et ce qui n'a pas été mesuré.
