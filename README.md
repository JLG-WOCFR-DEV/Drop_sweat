# Drop_sweat

Gouttes d'eau crédibles sur n'importe quel maillage (sueur, condensation, pluie, rigoles, surplombs), pour le jeu :
Three.js r187 (`WebGPURenderer`) et Unreal Engine 5.9. Le plan complet est dans [PLAN.md](PLAN.md),
le journal des mesures et décisions dans [docs/JOURNAL.md](docs/JOURNAL.md).

## Démarrage

Il faut Node 22, pnpm 11 et Chrome. Unreal Engine 5.9 sert au plugin : `unreal/build.ps1` le trouve seul, ou prend
`-Engine <dossier>`. Rust et sa cible `wasm32-unknown-unknown` servent seulement à recompiler ou à vérifier le solveur
WebAssembly, déjà présent dans le dépôt. Python avec OpenCV sert seulement au montage des films (`tools/film`).

Les modèles et boucles d'exemple ne sont pas dans Git. Après un clone, `pnpm assets` les fabrique, toujours à l'octet
près. Sans eux, la scène `glb` du Studio, les contrôles `tools/dist-check/run-*` et `unreal/build.ps1 -Content` s'arrêtent.

```powershell
pnpm i
pnpm assets     # modèles et boucles d'exemple (5 à 8 min, une fois après le clone)
pnpm dev        # Studio sur http://localhost:5177
pnpm test       # tests unitaires (vitest)
pnpm bench      # banc de mesure du solveur
pnpm shots      # captures automatiques (Chrome + WebGPU) dans tools/shots/out
pnpm shots:paint  # contrôle du pinceau de masque du Studio (Playwright)
pnpm golden     # régénère tools/golden (hachages, sphere-sweat.dsweat + .eval.json ; changement voulu seulement)
pnpm bench:player [fichier.dsweat]  # coût CPU du lecteur (statique, niveaux de détail, squelettique)
pnpm bake sweat sphere out.dsweat   # bake de boucle en ligne de commande (preset, sphere|wall, sortie facultative)
pnpm bake-cli modele.glb --preset sweat -o modele.dsweat   # bake d'un glTF / GLB en ligne de commande (étape 4.4)
pnpm plant      # plante de démonstration pour Unreal : tools/plant/out/plant.glb et plant-leafrain.dsweat (jalon 5.6)
pnpm build:wasm  # recompile le solveur Rust (crates/drop-sweat-sim) en WebAssembly ; Rust + cible wasm32-unknown-unknown
pnpm bench:sim   # solveur seul : TypeScript, WebAssembly (et scénario du banc natif : cargo run --release --example bench)
pnpm example    # exemple minimal hors Studio sur http://localhost:5179 (ajouter ?webgl=1 pour WebGL 2)
pnpm --filter @drop-sweat/three build   # paquet : packages/three/dist (module ES + déclarations de types)
```

**Diagnostic du Studio.** Appuyer sur **D**. Choisir un essai et cliquer sur **Ouvrir dans un nouvel onglet**.
L'essai démarre en pause, sans lire ni écrire le masque du navigateur. **Espace** relance la lecture.
**→** avance d'un pas de 1/120 s, givre compris. Les réglages de diagnostic s'appliquent aux deux côtés de la comparaison.
Cocher **masquer gouttes** pour voir le support seul. Décocher la case et choisir **Rendu normal** pour revenir à l'image initiale.

- `wetdebug=1` montre le film en rouge, la buée en vert et le givre en bleu. Avec `wetdebug=2`, le vert indique l'eau absorbée.
- [Dégel](http://localhost:5177/?essai=givre), [corniche](http://localhost:5177/?essai=pierre), [buée seule sur le support](http://localhost:5177/?essai=buee&sansgouttes=1). Les [sept essais](docs/etape6/6.7-recette.md#essais) fonctionnent avec `pnpm dev`, après `pnpm assets` pour la peau animée.
- Le diagnostic JSON décrit l'instant courant. Joindre le projet et les fichiers source pour reproduire une retouche.
  L'empreinte porte sur les entrées du bake du Studio. Elle n'identifie pas une boucle importée.
- `pnpm test:diagnostic` contrôle les sept essais dans Chrome sans fenêtre en WebGPU et WebGL2.

Paramètres d'URL du Studio : `scene` (`plane`, `sphere`, `uvsphere`, `torus`, `ledge`, `can`, `plant`, `glb`), `cam` (`front`, `close`, `side`, `under`, `top`),
`preset`, `seed`, `t` (secondes simulées avant la première image), `webgl=1` (repli WebGL2), `shot=1` (interface masquée),
`bake=1` (bake de boucle au démarrage), `periodic=1` (forçage périodique du live, comme le bake), `src=file` (lecture du
fichier baké au même instant que le live, via `DropSweatPlayer`), `mask=y+` (masque d'émission procédural pour les
captures : rampe le long d'un axe `x`, `y` ou `z`, sens `+` ou `-`), `showmask` (affiche le masque), `glb=<url>` (fichier
de la scène `glb` ; défaut `/repo/tools/character/out/character.glb`, le serveur de développement sert le dépôt sous
`/repo/`), `clip=<nom>` (clip joué, défaut le premier), `anim=0` (support au repos), `uv=0|1` (canal d'UV de la carte
imposé, sans contrôle), `campos=x,y,z` (caméra libre), `p={"maxDrops":3000}` (paramètres du solveur imposés par-dessus
le preset), `dsweat=<url>` (fichier déjà baké, par exemple par `pnpm bake-cli`, joué sur la scène avec `src=file`).

Scène `glb` : choisir `glb`, ou glisser-déposer un fichier `.glb` sur la page.
- Le support est un maillage skinné s'il y en a, et parmi eux celui de plus grande aire (pas de plus grand nombre de
  sommets : sur une tête, l'intérieur de la bouche en compte souvent plus que la peau). Il doit être en mètres : une
  échelle de nœud différente de 1 est signalée. Les attributs entrelacés ou quantifiés sont convertis au chargement.
- UV (étape 4.3) : la carte des traînées demande un atlas sans chevauchement, dans [0, 1]. Les UV de texture (canal 0)
  sont contrôlées (`auditUVs`) : UV superposées (symétrie repliée), hors de [0, 1] (motif répété, UDIM), triangles
  sans aire UV. Si elles conviennent, elles servent ; sinon le second canal, s'il convient ; sinon un atlas par
  projection de boîte (`atlasChannel`) est écrit dans le second canal (le premier s'il n'y a pas d'UV), les sommets
  dédoublés aux coutures de l'atlas. Le panneau **Scène** dit lequel et pourquoi. Le fichier porte `META.uvChannel`.
  - **Exporter le glb (atlas de traînées)** : le support tel que baké (géométrie dédoublée, atlas dans son canal, peau,
    clip, matériau d'origine), à utiliser dans le moteur avec le `.dsweat`. Les UV de texture restent dans le canal 0.
- Support animé (étape 4.2) : le premier clip est joué pendant le live et pendant le bake.
  - Avant chaque tick, la pose du clip, issue du skinning linéaire des sommets du proxy, est appliquée au solveur
    (`setPose`).
  - Le clip est calé sur la période de forçage : il est joué un nombre entier de fois, avec un temps légèrement étiré
    si la durée de boucle n'en est pas un multiple. Le panneau **Scène** l'indique.
  - Les gouttes live sont dessinées sur la pose courante. Le fichier porte `META.pose`.

Le panneau montre d'abord le support, l'ambiance et le bake. Les réglages repliés sont séparés en deux : ceux qui
demandent un nouveau bake, dans leurs unités (µm, mm³/s, mm/h), et l'aspect, immédiat. L'état du bake reste affiché en
bas à gauche. **Taille à l'écran du jeu** : entrer la distance, le champ et l'écran du jeu donne la taille des gouttes
en pixels, et **Voir à cette échelle** place la caméra en conséquence. Raccourcis : touche `?`.

**Ctrl+Z** annule un geste (curseur, ambiance, trait de pinceau), **Ctrl+Maj+Z** ou **Ctrl+Y** le rétablit. Changer de support
vide cet historique.

Comparer : la touche **C** garde la boucle affichée à gauche d'un rideau (A). L'ambiance et l'aspect ne changent plus que la
droite (B), simulation ou nouveau bake, au même instant et sous le même angle. Dossier **Comparer A | B** : choisir A sur le
disque, ralenti × 0,1 et × 0,25.

Projet : **Ctrl+S** enregistre tout le réglage dans un fichier `.dsproj.json` (paramètres, masque peint, aspect, caméra,
lumière), **Ctrl+O** ou un glisser-déposer le rouvre. Rebaker un projet rouvert redonne le même fichier, à l'octet près,
et le Studio le confirme dans le bilan. Le modèle n'est pas dans le projet : garder le `.glb`. Un modèle de même nom mais
de contenu différent est refusé, sans rien changer à l'écran.

Masque d'émission (panneau **Masque** du Studio) : cocher **pinceau**, puis peindre au clic gauche. La vue tourne au
clic droit et zoome à la molette. Le rayon et la force se règlent, le mode efface au besoin. L'affichage colore le
support en bleu là où il émet et en rouge ailleurs.
- Le masque est stocké par sommet du proxy soudé, donc sans couture d'UV.
- Le solveur live est reconstruit à chaque fin de trait.
- Le masque est gardé dans la mémoire du navigateur, par scène.
- Au bake, il est rendu dans l'atlas (bloc `MASK`, `docs/FORMAT.md`). Les sites de sueur et la pluie n'apparaissent
  que là où le masque est non nul ; la micro-condensation est bornée au masque, dans Three.js comme dans Unreal.
- `pnpm character --mask` produit la variante masquée du personnage de démonstration.

Support animé pendant le bake (étape 4.2) :
- `pnpm character --anim` bake le personnage pendant son balancement (`character-sweat-anim.dsweat`).
- Il mesure ensuite l'écart des gouttes qui glissent à la gravité, le personnage étant joué en balancement, pour le
  bake au repos et pour le bake animé. `pnpm character --align` refait cette mesure seule.
- En code : `bakeLoop(px, params, { pose: new SkinPose(data, px) })`, avec les matrices d'os du clip en repère objet ;
  toute source qui implémente `PoseSource` convient.

Supports sans UV propres (étape 4.3) :
- `pnpm character --uv` écrit `character-uv.glb` (UV de texture repliées par symétrie, atlas dédié dans
  `TEXCOORD_1`) et bake `character-sweat-uv.dsweat` dessus ; il vérifie que pistes, clés et arcs sont identiques au
  bake au repos.
- `pnpm uv:eval [fichiers.glb]` compare, sur des modèles, les UV d'origine, `boxAtlas` et `unwrapUVs` de three
  (chevauchement, débordement, couverture, dispersion de densité, coutures, temps).
- En code : `auditUVs(buildProxy({ positions, indices, uvs }))` donne le verdict et ses raisons ;
  `atlasChannel(positions, indices)` donne l'atlas et la table de dédoublement des sommets (`remap`).
- Lecteur : `uvChannel` vaut par défaut celui du fichier ; l'hôte qui n'a pas ce canal est signalé (`onWarning`).

Bake en ligne de commande (étape 4.4) : `pnpm bake-cli <fichier.glb|.gltf> [options]` (`--help` pour la liste).
- Sans navigateur ni three : lecture par `@gltf-transform/core`, extensions officielles et Draco compris.
- Mêmes règles que la scène `glb` du Studio : support (skinné d'abord, puis la plus grande aire ; `--mesh` pour en
  choisir un autre), canal d'UV (`--uv auto|0|1`), gravité −Y monde ramenée dans le repère du maillage
  (`--gravity x,y,z` pour l'imposer), premier clip joué pendant le bake (`--clip`, `--static`). Pour les mêmes
  entrées, le fichier est identique au bit près à celui du Studio (`tools/bake-cli/parity.mjs`).
- Paramètres : `--preset`, `--seed`, `--params fichier.json`, `--set clé=valeur` (répétable), `--res` (carte n²,
  défaut 1024).
- Solveur : `--engine wasm` (défaut, portage Rust compilé en WebAssembly, étape 4.6) ou `--engine ts` ; même fichier
  au bit près. Le Studio bake aussi avec le module WebAssembly (repli sur TypeScript s'il ne se charge pas).
- Masque d'émission : `--mask COLOR_0.r` (ou tout attribut de sommet, composante `r|g|b|a`), peint dans le logiciel
  3D. Le masque peint dans le Studio reste propre au Studio.
- Si aucun canal d'UV ne convient, l'atlas est généré et le glb réécrit avec lui (`<nom>-uv.glb`, ou `--glb-out`) :
  c'est ce fichier qu'il faut importer dans le moteur.
- `node --experimental-strip-types --no-warnings tools/bake-cli/parity.mjs` vérifie l'identité avec le Studio (repos,
  animé, atlas) ; `sh tools/bake-cli/bench.sh` mesure les durées sur les têtes de `test-meshes/`.
- `--info` décrit le fichier (maillages, clips, contrôle des UV, boîte englobante) sans baker ; `--report f.json`
  écrit le rapport complet (choix faits, durées par phase, rapport de bake).
- Le solveur travaille en mètres dans le repère du maillage ; une boîte englobante de plus de 5 m ou de moins de
  2 cm est signalée. `pnpm bake-cli:rescale <entrée.glb> <k> <sortie.glb>` remet un modèle à l'échelle (positions,
  translations, matrices de liaison, clips) ; c'est alors le fichier mis à l'échelle qu'on bake et qu'on importe.

Lecteur Three.js :

```ts
const player = new DropSweatPlayer(await loadDropSweat(url), mesh, { renderer });
player.intensity = 0.6; player.dryness = 0; player.timeScale = 1;
renderer.setAnimationLoop(() => { player.update(timer.getDelta(), camera); renderer.render(scene, camera); });
```

Poids au téléchargement : sur le Web, servir les boucles en `.dsweatz`, 4 à 19 fois plus légères et sans perte.
`pnpm web-pack boucle.dsweat` les convertit, dans les deux sens, et `pnpm bake-cli modele.glb -o modele.dsweatz` les écrit
directement. `loadDropSweat` les lit comme un `.dsweat`, et accepte aussi un simple gzip. Unreal et le Studio lisent
seulement le `.dsweat`. `pnpm weight <fichiers…>` donne le poids réel. Pour poser la même boucle sur plusieurs
objets, charger le fichier une fois et donner le même résultat à chaque lecteur : la carte d'humidité (4 Mo en mémoire
vidéo) n'existe alors qu'une fois.

Un support que `camera` ne voit pas n'est pas évalué : l'horloge avance, `player.impacts` reste vide, et au retour
l'image est celle qu'on aurait eue (`stats.offscreen` le signale). Passer `pauseOffscreen: false` si une seconde caméra
(miroir, écran partagé) voit ce support, ou si ses impacts servent hors champ, pour le son par exemple. Un support
givré reste évalué.

Matière du support : un passage laisse un film brillant, vite sec, et de l'eau absorbée qui assombrit plus longtemps.
`HOST_MATERIALS` donne quatre points de départ (`limestone`, `plaster`, `skin`, `waxyLeaf`), réglables dans le Studio sous
« Matière du support » :

```ts
new DropSweatPlayer(asset, mesh, { renderer, wetness: { ...HOST_MATERIALS.limestone }, wetMapAtLod2: true });
```

`wetMapAtLod2` garde les traînées de loin, sans évaluer de gouttes (par défaut, le support prend son humidité moyenne).

Quand une goutte se détache, elle gonfle, s'étire, puis son col se rompt. C'est un effet artistique, actif par défaut (0,04 s).
`player.pinchTime = 0` (ou l'option `pinchTime`) le coupe. Dans Unreal : propriété `PinchTime` du composant.
Une goutte pendante ou en vol montre le fond à l'envers, comme une lentille. `player.field.material.dropUniforms.lens.value = 1`
coupe l'effet (5 par défaut). Dans Unreal : paramètre `DropSweat_Lens` du matériau des gouttes.
`player.wet.uniforms.absorbMin` (0 à 1) garde un support sombre entre deux averses. `player.dryness` retire d'abord le film,
puis la teinte. Sans ces réglages, l'image est celle d'avant.

Fichier baké sur un support animé (`META.pose`) : l'animation de l'hôte doit montrer, à chaque instant de boucle, la
pose du bake. Deux possibilités :
- animer depuis les gouttes : `mixer.setTime(player.clipTime)` ;
- faire suivre aux gouttes l'horloge de l'animation : `player.followClip = () => action.time`.

Exemple minimal (`examples/minimal`) : une page, un GLB, un `.dsweat`, sur le paquet construit (`packages/three/dist`)
et non sur ses sources. `pnpm example` construit le paquet et, s'ils manquent, génère `public/ledge.glb` et
`public/ledge-storm.dsweat` (rebord en pierre sous l'orage, environ 5 s) ; `pnpm --filter example-minimal assets` les
régénère (à faire après un changement du solveur ou du format). Le bake est fait dans le repère du maillage avec la
gravité vers −Y : le support doit rester dans cette orientation.

Mode live (`DropSweatLive`) : le solveur tourne dans le jeu, sans fichier. C'est pour les supports dont la gravité
relative change en continu (objet qu'on tourne ou qu'on secoue, véhicule, personnage qui se penche), là où une boucle
bakée coule toujours dans la direction du bake.

```ts
const live = new DropSweatLive(mesh, { preset: 'condensation', renderer, inertia: 0.6 });
live.setLightDirection(sun.position);
renderer.setAnimationLoop(() => {
  mixer?.update(dt); // support skinné : la pose de l'image avant live.update
  live.update(dt, camera);
  renderer.render(scene, camera);
});
```

- La gravité monde (`worldGravity`, défaut −9,81 en Y) est ramenée à chaque image dans le repère de l'hôte. Avec
  `inertia` (0..1), l'accélération de l'hôte en est retranchée : une canette qu'on secoue fait glisser ses gouttes.
  Un saut de plus d'un mètre en une image (téléportation) remet l'accélération à zéro.
- Support skinné (`SkinnedMesh`) : la pose des os de l'image est appliquée au proxy, transmise au solveur, et les
  gouttes sont dessinées sur la surface déformée.
- Ticks fixes de 1/120 s, au plus `maxTicksPerFrame` (4) et `maxStepMs` (4 ms, ticks seuls) par image : au-delà,
  le temps en retard est abandonné et la simulation ralentit au lieu de faire chuter la cadence. La pose d'un support
  skinné et la pluie s'ajoutent à cette durée.
- Pluie : `worldRainDirection` est une direction monde. Quand l'hôte a tourné de plus de `rainUpdateAngle` (8°),
  l'exposition est recalculée par tranches de `rainBudgetMs` (2 ms) par image, puis remplace l'ancienne.
- Humidité rastérisée au fil des dépôts, envoyée au GPU au plus toutes les 50 ms ; `wetness: false` la retire.
- `stats` donne, pour la dernière image, les ticks simulés et abandonnés et les durées (pose, pluie, ticks,
  remplissage). `reset()` repart d'un support sec ; `paused` et le niveau de détail 2 gèlent le solveur.
- Fusions : le solveur fond deux gouttes en un tick ; le rendu montre l'absorption sur `mergeBlend` (0,1 s) quand la
  survivante est immobile, moins quand elle glisse, instantanément à partir de 5 cm/s. La goutte absorbée glisse vers
  la survivante en rétrécissant, la survivante gonfle en rampe. Même transition dans les clés du bake
  (`MergeBlend` de `@drop-sweat/bake`, voir `docs/FORMAT.md`). `node tools/shots/merge-shots.mjs` capture une fusion
  tick par tick dans le Studio.
- Forme selon la taille (`docs/SHAPE.md`, dans le Studio comme dans le lecteur) : au-delà de la longueur capillaire
  (2,7 mm pour l'eau), les grosses gouttes s'aplatissent en flaque au sol et s'affaissent vers le bas d'une pente ;
  les petites restent des calottes sphériques ; les gouttes rapides se resserrent en coin à l'arrière. La gravité
  vient de la matrice monde du champ de gouttes (`dropUniforms.gravity`, en unités de g) ; en live, l'inertie s'y
  ajoute. `node tools/shots/size-ladder.mjs` capture l'échelle des tailles (`apps/studio/ladder.html`).
- Buée (condensation, PLAN §13.3) dans le matériau du support : gouttelettes sur trois échelles (0,25, 0,6 et 1,4 mm)
  qui grossissent avec l'âge de la buée, voile laiteux entre elles quand la buée est dense (`microDensity` > 0,3), traînées
  balayées nettes qui se rembuent en `regrowTime`. Le jeu pilote `wet.uniforms.condensation` (0 à 1) et `fogAge`
  (secondes depuis l'apparition de la buée) ; `fogScale` et `fogVeil` règlent la taille et le voile. Au-delà de
  quelques mètres, les gouttelettes fondent dans le voile.
- Givre (PLAN §13.4) : `live.frost` ou `player.frost` (0 à 1, piloté par le jeu) fait passer un front de gel qui part
  des bords et des arêtes vives, puis des faces tournées vers le ciel (`frostSeed` de `@drop-sweat/core`, seuil par
  sommet porté par l'attribut `dsFrost` de l'hôte ; le haut du monde est lu à la construction du live et au premier
  givre du lecteur, l'hôte doit donc être placé avant). Les gouttes atteintes se figent (perle vitreuse, volume +9 %,
  pointe à l'apex), celles nées après le front sont cachées, et tout dégèle quand `frost` redescend. Dans le matériau du
  support : givre en plumes ajouré, scintillement, buée gelée en grains, traînées mouillées en verglas. Sans live ni
  lecteur, `wet.uniforms.frost` pilote le matériau seul. En live, le solveur s'arrête à `frost` = 1.
- Boue (lot 7.6b) : couche à part, à poser avant le lecteur pour que la pluie mouille la boue. Le jeu pilote `mud` (part
  salie, 0 à 1 : les taches s'ajoutent une à une) et `dryness` (0 à 1 : elle s'éclaircit, et les
  couches épaisses se fissurent). `reach` la limite à une hauteur au-dessus de `ground` : dense en bas, vite rare. Sans boue sur un objet, ne pas appeler `applyMud`.

  ```ts
  const map = await new THREE.TextureLoader().loadAsync(mudUrl); // fichier '@drop-sweat/three/mud.webp' (1,3 Mo, sans perte)
  const mud = applyMud(mesh, map, { reach: 0.24 });
  mud.uniforms.mud.value = 0.5;
  ```

  La carte est produite par `pnpm mud`. Même couche dans Unreal : `MF_DropSweat_Mud`.
- Croûte de terre (lot 7.6f) : vrai relief de 5 mm environ autour de la semelle, qui change le contour. Elle suit les mêmes
  réglages que la boue et les os du modèle. À réserver aux chaussures et aux pieds d'objets vus de près.

  ```ts
  const crust = addMudCrust(shoe, map, mud); // `mud` : résultat de applyMud ; crust.thickness.value : épaisseur en mètres
  ```

  Le calcul de la forme prend quelques dixièmes de seconde : le garder avec `mudCrustGeometry` et `opts.geometry`. Pour
  Unreal, `pnpm mud:crust <modèle.glb> <croute.glb>` écrit la même forme (matériau `M_DropSweat_MudCrust`).
- Unreal (jalon 5.6) : même forme selon la taille (nœud Custom `DropWPO`, décalage de sommet des calottes), même buée
  et même givre (`MF_DropSweat_Wetness`), gel des gouttes sur le composant (`Frost`, `Condensation`, `FogAge`) ;
  voir `unreal/DropSweatHost/Plugins/DropSweat/README.md`. `pnpm plant` exporte la plante pour l'hôte.
- Coût mesuré (`pnpm bench:live`, 60 images/s, 2 ticks par image) :
  - canette de l'exemple (1 024 triangles, 1 130 gouttes) : 1,9 ms par image ;
  - tête de 17 700 triangles avec 3 600 gouttes : 4,0 ms (1,7 ms par tick) depuis l'optimisation de la fusion
    (étape 4.6), à la limite du budget de 4 ms ; 5,6 ms en skinné, au-dessus.

  Sur une tête, le mode live reste réservé aux plans rapprochés ou au solveur porté (étape 4.6).

Exemple : `examples/minimal/live.html` (canette froide qui se balance ; Maj + glisser pour l'incliner, « secouer »
pour l'inertie). `node tools/shots/live-perf.mjs [--webgl]` mesure son coût dans Chrome. Banc d'essai :
`examples/minimal/demo.html` (canette, sphère, nœud ou plante, sept presets dont la pluie sur feuilles et la rosée,
inclinaison, inertie, vitesse, buée, givre avec « geler » en 20 s et « dégeler » ; `#webgl` force WebGL 2).
`node tools/shots/demo-shots.mjs` la capture depuis le build de production (`vite build --base ./`). Le live accepte
`frostUp` (ciel en repère objet) pour un objet qui bouge à la construction ; `boxAtlas` est réexporté pour donner des
UV à un maillage qui n'en a pas.

Paquet publié : `three@0.187.0` en dépendance pair. `@drop-sweat/format`, et pour le mode live `@drop-sweat/core` et
`@drop-sweat/bake`, sont inclus dans le module (ils ne sont pas publiés). Les types utiles de format sont réexportés
(`DsweatMeta`, `ImpactEvent`, …). Le module fait 251 Ko non minifié (78 Ko gzip). Grâce à `sideEffects: false`, une
application qui n'importe que le lecteur n'embarque pas le solveur : 79 Ko minifiés, 26 Ko gzip.

## Configurations vérifiées (livraison B, 26 décembre 2026)

Dossier complet, empreintes SHA-256 et verdicts détaillés dans [docs/etape6/6.7-recette.md](docs/etape6/6.7-recette.md#4-dossier-de-livraison-b-26-décembre-2026).

- **Environnement vérifié :** Windows 11, Node 22, pnpm 11, Chrome sans fenêtre (WebGPU et WebGL 2, RTX 4080), Three.js `0.187.0` (`@drop-sweat/three@0.1.0`), Unreal Engine **5.9.0-61469031** (DX12 SM6, `Development` et `Shipping`, ISM et Niagara). Unreal 5.8 : **non testé**.
- **Contrôles distribués réussis :** paquet Web isolé (`run-web`, `run-material`, `run-cycles`), 7 diagnostics Studio (`pnpm test:diagnostic`), 41 contrôles physiques TS/WASM (`pnpm validate:physics`), contrats Rattle (`pnpm verify:rattle`), 196 tests unitaires (`pnpm verify`), 43 tests Unreal, 40 cycles Unreal (`-Cycles`) et 6 témoins autonomes Unreal (`maxSkeletonLagCm = 0`).
- **Charge tenue en 2 560 × 1 440 (boucle rejouée) :**
  - **WebGPU :** 1 plante (`+0,200 ms` CPU, `+0,083 ms` GPU) dans tous les budgets ; 10 plantes sous le seuil 1,0 ms (`+0,567 ms`). Au-delà (`plant 50`, `character 1/2/10`, `mixed 3`), le fil principal JS dépasse le budget CPU (renvoi étape 7.2).
  - **WebGL 2 (CPU) :** 1 plante (`+0,100 ms`), 1 personnage (`+1,100 ms`) et scène mixte à 3 supports (`+1,300 ms`) dans les budgets ; 50 plantes et 2 à 10 personnages dépassent le budget CPU (mesures GPU ANGLE non retenues).
  - **Unreal 5.9 :** 1 personnage (`+0,595 ms`, composant `0,576 ms`, GPU `+0,174 ms`) et 2 personnages (`+0,791 ms`, composant `0,727 ms`, GPU `+0,228 ms`) dans tous les budgets ; 50 plantes, 10 personnages et scène mixte à 3 supports dépassent le budget CPU (renvoi étape 7.2).
- **Mode live animé (`DropSweatLive`, `maxStepMs = 4 ms`) :** sur un petit support rigide (`can.glb`, ~1 170 gouttes), le temps réel est tenu à 60 Hz (`0,996` WebGPU / `1,000 s/s` WebGL 2, p95 `4,2` / `3,6 ms`), mais ralentit à 30 Hz (`0,805` / `0,916 s/s`). Sur un personnage skinné complet (`character.glb`, ~8 250 gouttes), le solveur ne tient pas le temps réel (`0,277` à 30 Hz et `0,557 s/s` à 60 Hz en WebGPU ; `0,318` et `0,620 s/s` en WebGL 2, p95 `10,8` à `11,7 ms`, renvoi étape 7.2).
- **Limites connues :** dans Unreal, la boucle `.dsweat` est rejouée (une accélération imprévue du personnage ne dévie pas les gouttes ; seul le mode live Web recalcule les trajectoires). Sur une boucle `.dsweat` avec buée dense balayée (`canette`), la quantification 8 bits de `lastPassageTime` (`loopDuration / 255`, soit 78,4 ms sur 20 s) crée des paliers derrière les coulures rapides (marqué « à corriger », renvoi étape 7.3).

## Organisation

| Dossier | Rôle |
|---|---|
| `packages/core` | maillage proxy, BVH, solveur déterministe, grille d'humidité (sans dépendance) |
| `packages/format` | fichier `.dsweat` et évaluateur de référence (sans dépendance) |
| `packages/bake` | enregistrement de boucle, clés, carte de traînées |
| `packages/three` | `@drop-sweat/three` : gouttes instanciées, matériau mouillé, lecteur, mode live |
| `packages/sim-wasm` | `WasmDropSim` : le solveur porté en Rust, compilé en WebAssembly (module versionné dans `wasm/`), interface de `DropSim` |
| `crates/drop-sweat-sim` | source Rust du solveur, identique au bit près à `packages/core` (`pnpm build:wasm` ; banc `pnpm bench:sim`) |
| `apps/studio` | outil d'édition web |
| `examples/minimal` | exemple minimal du lecteur et du mode live (`live.html`, banc d'essai `demo.html`), sur le paquet construit, en WebGPU et WebGL 2 |
| `tools/shots` | captures automatiques |
| `tools/bake-cli` | bake en ligne de commande d'un glTF / GLB (`@gltf-transform`, sans three) |
| `unreal/` | projet hôte et plugin UE 5.9 |
