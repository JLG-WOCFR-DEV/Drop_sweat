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
pnpm shots:paint  # contrôle du pinceau de masque du Studio (Playwright)
pnpm golden     # régénère tools/golden (hachages, sphere-sweat.dsweat + .eval.json ; changement voulu seulement)
pnpm bench:player [fichier.dsweat]  # coût CPU du lecteur (statique, niveaux de détail, squelettique)
pnpm bake sweat sphere out.dsweat   # bake de boucle en ligne de commande (preset, sphere|wall, sortie facultative)
pnpm example    # exemple minimal hors Studio sur http://localhost:5179 (ajouter ?webgl=1 pour WebGL 2)
pnpm --filter @drop-sweat/three build   # paquet : packages/three/dist (module ES + déclarations de types)
```

Paramètres d'URL du Studio : `scene` (`plane`, `sphere`, `torus`, `ledge`, `can`), `cam` (`front`, `close`, `side`, `under`),
`preset`, `seed`, `t` (secondes simulées avant la première image), `webgl=1` (repli WebGL2), `shot=1` (interface masquée),
`bake=1` (bake de boucle au démarrage), `periodic=1` (forçage périodique du live, comme le bake), `src=file` (lecture du
fichier baké au même instant que le live, via `DropSweatPlayer`), `mask=y+` (masque d'émission procédural pour les
captures : rampe le long d'un axe `x`, `y` ou `z`, sens `+` ou `-`), `showmask` (affiche le masque).

Masque d'émission (panneau **Masque** du Studio) : cocher **pinceau**, puis peindre au clic gauche. La vue tourne au
clic droit et zoome à la molette. Le rayon et la force se règlent, le mode efface au besoin. L'affichage colore le
support en bleu là où il émet et en rouge ailleurs.
- Le masque est stocké par sommet du proxy soudé, donc sans couture d'UV.
- Le solveur live est reconstruit à chaque fin de trait.
- Le masque est gardé dans la mémoire du navigateur, par scène.
- Au bake, il est rendu dans l'atlas (bloc `MASK`, `docs/FORMAT.md`). Les sites de sueur et la pluie n'apparaissent
  que là où le masque est non nul ; la micro-condensation est bornée au masque, dans Three.js comme dans Unreal.
- `pnpm character --mask` produit la variante masquée du personnage de démonstration.

Lecteur Three.js :

```ts
const player = new DropSweatPlayer(await loadDropSweat(url), mesh, { renderer });
player.intensity = 0.6; player.dryness = 0; player.timeScale = 1;
renderer.setAnimationLoop(() => { player.update(timer.getDelta(), camera); renderer.render(scene, camera); });
```

Exemple minimal (`examples/minimal`) : une page, un GLB, un `.dsweat`, sur le paquet construit (`packages/three/dist`)
et non sur ses sources. `pnpm example` construit le paquet et, s'ils manquent, génère `public/ledge.glb` et
`public/ledge-storm.dsweat` (rebord en pierre sous l'orage, environ 5 s) ; `pnpm --filter example-minimal assets` les
régénère (à faire après un changement du solveur ou du format). Le bake est fait dans le repère du maillage avec la
gravité vers −Y : le support doit rester dans cette orientation.

Paquet publié : `three@0.187.0` en dépendance pair ; `@drop-sweat/format` est inclus dans le module (il n'est pas
publié) et ses types utiles sont réexportés (`DsweatMeta`, `ImpactEvent`, …).

## Organisation

| Dossier | Rôle |
|---|---|
| `packages/core` | maillage proxy, BVH, solveur déterministe, grille d'humidité (sans dépendance) |
| `packages/format` | fichier `.dsweat` et évaluateur de référence (sans dépendance) |
| `packages/bake` | enregistrement de boucle, clés, carte de traînées |
| `packages/three` | `@drop-sweat/three` : gouttes instanciées, matériau mouillé, lecteur |
| `apps/studio` | outil d'édition web |
| `examples/minimal` | exemple minimal du lecteur (paquet construit, WebGPU et WebGL 2) |
| `tools/shots` | captures automatiques |
| `unreal/` | projet hôte et plugin UE 5.9 |
