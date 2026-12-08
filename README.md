# Drop_sweat

Gouttes d'eau crédibles sur n'importe quel maillage (sueur, condensation, pluie, rigoles, surplombs), pour le jeu :
Three.js r187 (`WebGPURenderer`) et Unreal Engine 5.9. Le plan complet est dans [PLAN.md](PLAN.md),
le journal des mesures et décisions dans [docs/JOURNAL.md](docs/JOURNAL.md).

## Démarrage

```powershell
pnpm i
pnpm dev        # Studio sur http://localhost:5177
pnpm test       # tests unitaires (vitest)
pnpm bench      # banc de mesure du solveur
pnpm shots      # captures automatiques (Chrome + WebGPU) dans tools/shots/out
pnpm golden     # régénère tools/golden/hashes.json (changement de comportement voulu seulement)
pnpm bake sweat sphere out.dsweat   # bake de boucle en ligne de commande (preset, sphere|wall, sortie facultative)
```

Paramètres d'URL du Studio : `scene` (`plane`, `sphere`, `torus`, `ledge`, `can`), `cam` (`front`, `close`, `side`, `under`),
`preset`, `seed`, `t` (secondes simulées avant la première image), `webgl=1` (repli WebGL2), `shot=1` (interface masquée).

## Organisation

| Dossier | Rôle |
|---|---|
| `packages/core` | maillage proxy, BVH, solveur déterministe, grille d'humidité (sans dépendance) |
| `packages/format` | fichier `.dsweat` et évaluateur de référence (sans dépendance) |
| `packages/bake` | enregistrement de boucle, clés, carte de traînées |
| `packages/three` | `@drop-sweat/three` : gouttes instanciées, matériau mouillé, lecteur |
| `apps/studio` | outil d'édition web |
| `tools/shots` | captures automatiques |
| `unreal/` | projet hôte et plugin UE 5.9 |
