# Étape 6 — guide de l'exécutant

Ce dossier découpe les jalons 6.3 à 6.7, 6.9 et l'étape 7 en lots courts. Le contrat reste le [§14 du plan](../../PLAN.md#etape-6) : s'il contredit une fiche, le plan gagne, et l'écart se note dans le journal.

| Fichier | Contenu | Précision |
|---|---|---|
| [6.3-livraison-A.md](6.3-livraison-A.md) | ressources, liaison, essai dans Raider, charge, décision A | complète, à suivre telle quelle |
| [6.4-image.md](6.4-image.md) | lumière, pierre et peau, ombre de contact, pointe de feuille, buée | formules de départ, les captures décident |
| [6.5-performance.md](6.5-performance.md) | optimisations conditionnelles | un lot ne s'ouvre que si son seuil est dépassé en 6.3 |
| [6.6-studio.md](6.6-studio.md) | projet enregistré, annulation, comparaison | complète pour les trois premiers lots |
| [6.9-corrections.md](6.9-corrections.md) | défauts à corriger **avant** la recette, relevé de l'audit | complète |
| [6.7-recette.md](6.7-recette.md) | recette finale et décision B | liste de contrôle |
| [7-suite.md](7-suite.md) | après la livraison B : solveur, charge, image | directions, à préciser après 6.7 |

## 1. Routine d'une séance

1. `git status --short` doit être vide, sinon demander à qui sont les modifications. Lire la dernière entrée de [JOURNAL.md](../JOURNAL.md).
2. Prendre **un seul lot**, le premier non terminé dans l'ordre du [tableau d'avancement](#5-avancement). Lire sa fiche, puis les fichiers de sa ligne « Lire ».
3. Écrire d'abord le test ou la mesure initiale. Le voir échouer, ou noter la valeur de départ.
4. Coder le minimum. Une correction, un changement d'aspect et une optimisation ne vont jamais dans le même commit.
5. Passer les contrôles du lot, puis les contrôles communs (§2).
6. Regarder les captures. Un test vert ne prouve pas qu'une goutte ressemble à une goutte.
7. Écrire l'entrée du journal (modèle au §6), cocher le tableau d'avancement, faire un commit sur `main`, puis s'arrêter ou passer au lot suivant si l'utilisateur l'a demandé.

Un lot qui échoue deux fois pour la même raison s'arrête : noter ce qui a été essayé, laisser le témoin en place, passer au repli de la fiche.

## 2. Commandes

| But | Commande |
|---|---|
| Types, tests | `pnpm typecheck` puis `pnpm test` (94 tests à `f71168b`, 104 après 6.3d, 106 après 6.3e, 115 après 6.3f, 123 après 6.4a, 163 au 22 décembre, 171 après 6.4b, 172 après 6.5h, 173 après 6.5f, 178 après 6.6a, 181 après 6.6b, 189 après 6.9a, 191 après 6.4d.1, 192 après 6.4e.0, 195 après 6.9d, 196 après 6.9f, 197 après 7.2d, 198 après 7.2e, 200 après 7.1a, 211 après 7.1b, 213 après 7.1c, 216 après 6.4d.3, 217 après 7.3c). Avant un envoi : `pnpm verify` |
| Physique, parité TS / WASM | `pnpm validate:physics` (41 contrôles) ; `pnpm build:wasm` après tout changement dans `crates/` |
| Captures du Studio | `pnpm shots tools/shots/<liste>.json --out tools/shots/out/<lot>` |
| Consommateur Web isolé | `node tools/dist-check/run-web.mjs` |
| Matériau de l'hôte conservé (Web) | `node tools/dist-check/run-material.mjs [--skip-build]` (20 contrôles, écart ≤ 1/255 à humidité nulle, puis shader comparé à la référence TypeScript : 144 valeurs ; 13 lectures de la carte par pixel ; buée sans trame, 6 fois le bruit au plus) |
| Studio : fichiers, panneau, clavier | `node tools/dist-check/run-studio.mjs` (62 contrôles, `--reprises` pour les seuls contrôles de 6.9e, à lancer seul, délais dépassés si Unreal charge le GPU) ; bakes : `node tools/dist-check/test-studio-61a.mjs`, à lancer seul |
| Détachements d'une boucle | `node --experimental-strip-types --no-warnings tools/plant/detach-stats.ts <f.dsweat>` : gouttes jetées, pendantes avec reliquat, attente avant la chute ; `--essai '{"hangRadius":1.9}'` bake la plante en mémoire |
| Diagnostic Studio | `pnpm test:diagnostic` après `pnpm assets`. Sept essais en pause, WebGPU puis WebGL2. [Mode d’emploi](6.7-recette.md#essais) |
| Carte de boue | `pnpm mud [--seed 1] [--size 1024] [--out f.png]` : `mud.png` (Unreal) et `mud.webp` (Web, mêmes pixels, demande Python et Pillow) dans `packages/three/assets`, 18 s ; relancer ensuite `unreal/build.ps1 -Content` ; rouge = ordre du premier impact, vert = racine de l'épaisseur (255 = 3 mm), bleu = distance à la fissure |
| Poids Web | `pnpm weight <fichiers…> [--json f.json]` : brut, gzip et Brotli, bloc par bloc pour un `.dsweat` ; environ 1 min pour 60 s de sueur. `pnpm web-pack <f.dsweat…>` écrit la version Web `.dsweatz`, ou l'inverse |
| Croûte de boue | `pnpm mud:crust <modèle.glb> <croute.glb> [--material n]` : forme en relief d'une semelle, 0,4 s ; pour la chaussure de démonstration, `pnpm film:assets shoe` l'écrit aussi ; import dans la copie de Raider : `tools/raider-trial/croute.ps1 -Glb <croute.glb>` |
| Contrats Rattle | `pnpm verify:rattle` : contrats, puis comparaison au code réel (`formal/link-contracts.ts`) |
| Compiler, régénérer, tester UE | `powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Build -Content -Test` (18 tests à `f71168b`, 21 après 6.3b, 26 après 6.3f, 27 après 6.4a, 38 au 22 décembre, 39 après 6.4b, 40 après 6.5d, 42 après 6.9b, 43 après 6.9f, 44 après 7.2d, 45 après 7.2b, 46 après 7.1b, 47 après 6.4d.3) |
| Captures UE | `unreal/build.ps1 -Shots -Scene ledge\|character\|static\|plant\|map [-Close] [-Frost 0.5] [-Condensation 1] [-Times 7.3]` ; options de l'exécutable : `-DropSweatHostScalars=Porosity:0.85,Darken:0.55,Absorb:4,FilmCoat:0.15`, `-DropSweatDryness=0.7`, `-DropSweatHaze=0.6` (brume plein écran, éditeur seulement), `-DropSweatDof=1.4,300` |
| Banc UE | `unreal/build.ps1 -Bench -NoTrace -BenchFrames 2000 -Scene static -Intensity 0.3` |
| Paquet et témoin | `unreal/build.ps1 -Package -Witness -Config Shipping` |
| Lier une boucle à un maillage | `unreal/build.ps1 -Bind -Dsweat <f.dsweat> -Glb <f.glb> -Mesh /Game/…/SM_X [-Report f.json]` |
| Capturer une liaison quelconque | `unreal/build.ps1 -Shots -Binding /Game/…/DSB_X` |
| Parcours glb → Studio → Unreal → Web | `node tools/dist-check/run-pipeline.mjs` (19 contrôles, une dizaine de minutes) |
| Essai dans la copie de Raider (6.3c) | `node tools/raider-trial/lancer.mjs <out> --mode temoin\|captures\|perf\|abri\|vitre\|pierre\|meteo\|sol\|installe\|pont\|voile\|boue\|tenue\|lieux\|tissu` (`tissu` : attente de la robe selon ses réglages, variantes dans `ESSAI_TISSU`, captures dans `ESSAI_VUES`, `robe64` pour une robe de `robe_legere.py`, avec `--arg -csvCategories=Animation` ; `lieux` : cadence réelle et état du corps, lieu par lieu, liste dans `ESSAI_LIEUX` ; en jeu, écrire un réglage d'un composant du personnage par `regler()`, jamais par `set_editor_property` seul ; `tenue` : boue sur le personnage, marche, course, séchage, intérieur, terrasse et fontaine, 3 min 30 avec le chargement, après `materiau_tenue.py` ; `boue` : pluie, éclaircie, orage, abri au pied du mur, 4 min avec le chargement, après `materiau_boue.py` ; `voile` : éclair figé à 1,1 m du visage, 4 min avec le chargement ; `pont` : raccord météo, 5 contrôles en 1 min 20 de jeu, `--res 1280x720` ; `pierre` : après `tools/raider-trial/materiau_pierre.py` ; `meteo` : après `materiau_facade.py` puis `materiau_pierre.py` ; `sol` : après `materiau_facade.py` et `materiau_sol.py` ; `installe` : après `materiau_sol.py` avec `SOL_INSTALLER=1` ; scripts lancés avec `-AllowCommandletRendering`) ; export glb : `tools/raider-trial/exporter.ps1` ; liaison : `tools/raider-trial/lier.ps1` ; CSV : `node tools/raider-trial/profil.mjs` |
| Découper un glb exporté d'Unreal | `pnpm bake-cli:cut <in.glb> <out.glb> [--prim 1] [--box-ue x0,y0,z0,x1,y1,z1]` |
| Banc de charge UE (6.3d) | `unreal/build.ps1 -Load plant\|character\|mixed -Count 1,10,50 [-Pairs 3] [-LoadFrames 2000] [-Insights]` ; CSV et rapport dans `tools/bench/out/load-ue-*` ; matériaux secs par `-Content` |
| Banc de charge Web (6.3e) | `node tools/dist-check/run-load.mjs [--scene plant,character,mixed] [--count 1,10,50] [--pairs 3] [--frames 2000] [--backends webgpu,webgl2] [--skip-build] [--no-pause]` (`--no-pause` : supports hors champ évalués, pour comparer) ; CSV et rapports séparés dans `tools/bench/out/load-webgpu-*` et `load-webgl2-*` |
| Rapport de charge (UE et Web) | `node tools/bench/load-report.mjs <a.csv> [b.csv …] --out <base> [--seuil plant=1,character=1.5]` |
| Cycles et contrôles Web (6.3f) | `node tools/dist-check/run-cycles.mjs [--cycles 10] [--backends webgpu,webgl2] [--skip-build]` ; rapport `tools/bench/out/cycles-web-*.md` et `.json` ; contrôles unitaires dans `packages/three/test/cycles.test.ts` |
| Cycles et contrôles UE (6.3f) | `unreal/build.ps1 -Cycles` (40 cycles, hors écran, environ 1 min 40 ; à lancer seul ; en dessous de 20 cycles, la chauffe passe pour une fuite ; un verdict « échoué » arrête la commande) ; verdicts `LogDropSweatCycles`, rapport `tools/bench/out/cycles-ue-*.json` ; tests `DropSweat.Cycles.*` dans `-Test` |

**Contrôles communs avant commit**

- Code TypeScript modifié : `pnpm typecheck` et `pnpm test`.
- Solveur modifié (`packages/core`, `crates/`) : en plus `pnpm build:wasm`, `pnpm validate:physics`, et l'explication de toute différence de `pnpm golden`.
- Plugin modifié : `unreal/build.ps1 -Build -Test`. Ajouter `-Content` si un matériau ou une ressource change.
- Forme ou matériau modifié : les deux moteurs dans le même lot, avec `docs/SHAPE.md` à jour si la forme change.

## 3. Règles qui ne se discutent pas

- Ne rien modifier hors de `I:\03_Code\07_Clone\Drop_sweat`. Les projets voisins se lisent, ils ne s'ouvrent pas dans l'éditeur : l'éditeur y écrit.
- Ne jamais modifier le moteur Unreal ni fermer un éditeur ouvert par l'utilisateur. Compiler uniquement par `unreal/build.ps1`.
- Navigateur toujours sans fenêtre : `headless: true`, `channel: 'chrome'`, `--enable-unsafe-webgpu`, `--ignore-gpu-blocklist`. L'option `--headed` de `shots.mjs` est interdite, sauf demande explicite.
- Contrôles sur la machine locale uniquement, jamais de GitHub Actions.
- Format `.dsweat` v1, unités, ordre du tick et déterminisme inchangés. Aucun nouveau bloc sans accord.
- Vérifier chaque API dans les sources avant de l'écrire : `node_modules/three/src`, et pour Unreal `H:\Unreal_Engine_5.8\UE_5.9\Engine\Source`.
- Aucune ressource de Raider dans le dépôt Git. Aucune information du projet envoyée à un service extérieur.
- Code tiers : `webgpu.toys` et `pixel-nets-demos` servent d'inspiration, sans copie. Vérifier la licence de tout le reste.

## 4. Pièges déjà rencontrés

| Piège | Parade |
|---|---|
| Fins de ligne mélangées dans le dépôt | Garder celles du fichier. CRLF : `docs/JOURNAL.md`, `README.md`, `DropSweatEvaluator.cpp`. LF : `PLAN.md`, `docs/etape6/`, `build.ps1`, `DropSweatComponent.*`, `DropSweatShotMode.*`. Compter en binaire, pas avec `grep` sous Git Bash |
| Sentinelle `quiet_NaN()` supprimée par `/fp:fast` | Utiliser un masque de bits de validité |
| `UMaterialInstanceDynamic` ou texture transitoire à nom fixe | `NAME_None`, sinon collision entre instances |
| Matériau cuisiné cassé après régénération de `MF_DropSweat_Wetness` | Garder les `PinGuid` déterministes et régénérer tout le contenu ensemble (`-Content`) |
| Maillage créé à l'exécution | Initialiser `UVChannelData` ; le constructeur à 3 arguments de `FStaticMaterial` n'existe que dans l'éditeur |
| Macros `SCOPE_CYCLE_COUNTER` sans accolades | Erreur C4390 en Shipping : toujours un bloc |
| `pow` d'un nombre négatif en HLSL | NaN : `saturate` avant |
| Passages GPU bruités | Alterner les états dans la même session, comparer des paires, ne jamais comparer deux sessions |
| Témoin après `Seek(0)` | Appeler `Refresh()` |
| `-Micro` | Fraction : 0,6 et non 60 |
| `GetStatEvalMs() + GetStatUpdateMs()` | N'inclut pas les matériaux tant que 6.3a n'est pas fait |
| `UE_LOG` seul dans un `if` / `else` | Erreur C3878 : accolades, comme pour les compteurs |
| Interchange range un glb statique dans `<dossier>/<fichier>/StaticMeshes/` | Prendre le maillage dans le résultat de l'import, pas par son chemin |
| Générer le vrai menu contextuel du Content Browser dans un test | Plantage dans PluginBrowser (contexte incomplet) : jouer la section dans un menu propre au test |
| `-Bench` « off » | Passe au niveau 2 : le shader d'humidité tourne encore, son coût GPU n'est donc **pas** mesuré |
| Binaires de la copie de Raider (build 60738873) et moteur installé (61469031) | Recompiler `KergDemoEditor` par `Build.bat` avant tout lancement, sinon `-game` refuse les modules |
| Vitrages de Raider | Plans à une face tournés vers l'intérieur, matériau opaque : un bake y pose les gouttes côté intérieur. Retourner le porteur (échelle Y −1) |
| `AV17Weather::IsSheltered` devant une façade | Le tracé vertical touche cadre, porche ou avant-toit : point d'essai décalé devant la façade (`ShelterProbeOffset`) |
| `pane.refresh()` de Tweakpane | Arrondit, réécrit et relance les actions pour toute valeur changée par le programme. Passer par `buildPanel`, qui bloque les trois |
| TSL : valeur construite dans un `select()` ou un `If` | three la recalcule pour chaque usage hors du bloc, sans avertir. La mettre avant dans une variable (`.toVar()`) et relire le shader produit (`renderer.debug.getShaderAsync`) |
| Chemin `/Game/…` passé depuis Git Bash | Converti en `C:/Program Files/Git/Game/…` : lancer `lier.ps1` depuis PowerShell |
| `BeginDeferredActorSpawnFromClass` en Python | Non exposé : passer par une fonction C++ (`ARaiderDropSweatSupport::SpawnSupport`) |
| CSV de `csvprofile` | Colonnes ajoutées en cours de capture : l'en-tête complet est la ligne `EVENTS` de la fin |
| `-Content` réenregistre les assets suivis du plugin | Octets différents, graphe identique : `git checkout -- unreal/DropSweatHost/Plugins/DropSweat/Content` si aucun matériau du plugin n'a changé |
| `FindOrCreate` du constructeur de contenu | Refuse tout chemin hors de `/DropSweat` : pour `/Game`, créer l'objet dans le commandlet et appeler la fonction `Fill…` |
| `film.mjs --frames 1` | Refusé (2 au moins), et la page Web n'est alors pas reconstruite : un `--skip-build` suivant filme l'ancienne |
| Variables PowerShell | Insensibles à la casse : un `$trace` local écrase le commutateur `-Trace` (d'où `-Insights` pour `-Load`), un `$p` de processus écrase le chemin `$P` |
| `WasRecentlyRendered` en pas fixe | La date de rendu arrive une à deux images plus tard : tolérance de 0,1 s, pas 0,02 |
| `renderer.info` de Three hors de `setAnimationLoop` | Remis à zéro seulement par la boucle d'animation : compteurs cumulés d'une image à l'autre. `info.autoReset = false` puis `info.reset()` avant chaque rendu |
| Temps GPU WebGPU de Three 0.187 avec des gouttes | La réfraction (`viewportTexture`) coupe la passe pour copier l'image ; la reprise réécrit les mêmes requêtes et seul le dernier morceau est compté. Le banc (`load.ts`) fait écrire à la reprise la seule fin. WebGL2 n'est pas touché |
| Passe d'un matériau translucide Unreal | Par défaut après le flou de profondeur, donc par-dessus les effets plein écran d'avant (brume du ciel). Un matériau qui recopie la scène doit être en `MTP_BeforeDOF`. Avec un flou, `r.Translucency.AutoBeforeDOF` cache le défaut derrière la distance de netteté |
| `viewportSharedTexture` dans plusieurs matériaux | Une copie de l'écran par matériau et par rendu, malgré son nom : la texture est partagée, pas la copie. Un seul nœud `viewportTexture` et `.sample(uv)` dans chaque matériau |
| Attente d'une tâche par le fil de jeu, un composant après l'autre | Les coûts s'additionnent. Lancer toutes les tâches d'abord : fonction de tick à part, `bHighPriority`, prérequis du tick qui reprend |
| `BatchUpdateInstancesTransforms` à deux poses | Convertit chaque pose en matrice sur le fil de jeu. Préparer les matrices dans la tâche, copier `PerInstancePrevTransform`, puis `BatchUpdateInstancesData` |
| `-Load` quand un autre Unreal tourne | Attend jusqu'à 30 min. Pour une mesure bruitée assumée, lancer `UnrealEditor.exe` avec les mêmes arguments |
| Captures `-Shots` animées comparées entre deux lancements | L'instant varie : ajouter `-UseFixedTimeStep -FPS=60` |
| Champ de gouttes vide | Il déclenchait quand même la copie de l'image entière : `DropField.commit` règle maintenant `visible` |
| Vite 8 | `build.rollupOptions` est déprécié : `build.rolldownOptions` |
| Consommateur isolé après un changement du paquet | Même version, donc même nom d'archive : `pnpm install --force`, sinon l'ancienne archive reste installée |
| `dispose()` du lecteur Web | Rend depuis 6.3f le matériau, les nœuds et la géométrie d'origine du maillage. Appeler `dispose()` avant de créer un autre lecteur sur le même maillage (le Studio le fait dans `useBaked`) |
| Relire une image avec gouttes dans une cible de rendu Three | La réfraction copie l'image en rgba16float : cible `HalfFloatType`, sinon la copie échoue (`copyFramebufferToTexture`, formats différents) |
| Dessiner des gouttes juste après `readRenderTargetPixelsAsync`, en WebGL2 | Three 0.187 laisse son tampon de lecture branché : la copie du fond échoue (`Invalid copy texture format combination`) et la goutte garde un ancien fond, ou un fond noir. Faire un rendu dans la page entre les deux, comme `drops()` de `material.ts` |
| `usedJSHeapSize` au fil de cycles | Croît par le code compilé de V8 et les entrées de minutage des ressources : juger sur les objets JS d'un instantané du tas (CDP), comme `run-cycles.mjs` |
| Asset retiré d'un composant UE | Depuis 6.3f, `PrepareRender` vide les ISM et `UpdateMaterials` met l'intensité de l'hôte à 0 ; avant, les gouttes restaient affichées |
| `-Shots -Niagara`, `-Witness` | Ouvrent une fenêtre : lancer `UnrealEditor.exe` (ou l'exécutable empaqueté) avec les mêmes arguments et `-RenderOffscreen -ForceRes` au lieu de `-windowed`. L'`ensure` Niagara `!bEnsureComplete` (particules relues pendant le tick asynchrone) existait déjà au 3.7 ; il ne fausse pas la comparaison |
| Mesures GPU partagées avec une autre séance | Un processus lancé **pendant** un passage double le GPU par blocs. Le rapport liste les passages perturbés ; prévenir l'autre séance et relancer |
| `UMaterialExpressionComponentMask` créé en C++ | En UE 5.9, `R` et `G` valent `1` par défaut : toujours mettre explicitement les 4 drapeaux `R, G, B, A` (sinon `Frozen->G = true` laisse `R = true` et lit `Rim` sur `.x`) |
| `SpawnActor<ADirectionalLight>(Zero, Rot)` | Le CDO de `ADirectionalLight` porte `-46°` de tangage, composé par `SpawnActor` : appeler `SetActorRotation` après `SetMobility(Movable)` |
| `sed -i` sous Git Bash sur un fichier CRLF | Convertit tout le fichier en LF : éditer par Python en binaire, puis contrôler avec `file` |
| Test Unreal dans un monde sans rendu | Le support n'est jamais dessiné, donc suspendu après 0,5 s : `bPauseWhenNotRendered = false` (fait par `FLedgeScene`) |
| Boîte de gouttes d'un seul bloc contre le tronc de vue | Les chutes dans le vide font 12 m : la boîte n'est presque jamais écartée. `boxInFrustum` la découpe |
| Verdict sur l'écart maximal entre deux captures | Un seul pixel bruité décide (6 à 15 sur 255 d'un lancement à l'autre) : juger sur la moyenne, garder le maximum en garde-fou |
| Listes du panneau du Studio dans un test | Leur valeur dans la page est le texte affiché (« rosée »), pas le nom du solveur (`dew`) |
| Dupliquer en commandlet un asset d'un plugin du moteur (`/InterchangeAssets/…`) | Pas encore indexé : `scan_paths_synchronous` d'abord |
| Chaîne HLSL de plus de 16 Ko dans `DropSweatMaterialCode.h` | MSVC C2026 : couper en deux chaînes brutes qui se suivent |
| Compiler un matériau avec `-nullrhi` | Impossible : `-AllowCommandletRendering` |
| Pluie du jeu copiée dans `Intensity` | À la fin de la pluie, l'intensité tombe à 0 et tout le mouillé avec elle : garder l'intensité et faire monter `Dryness` |
| Captures Unreal comparées à un témoin | Une seule à la fois. Un lancement isolé peut s'écarter (moyenne 0,26 au lieu de 0,14, cause non établie) : refaire trois captures, ancienne et nouvelle version croisées, avant de conclure |
| Coût GPU Unreal sur le poste occupé | Les moyennes ne concluent pas : comparer le percentile 2 de `gpu_ms` par paire dans les CSV de `-Load`, ancien et nouveau contenu en alternance |
| Captures de Raider à 7 h et 17 h | L'exposition dérive d'une capture à l'autre : comparer à 12 h ou 19 h |
| Contrat formel sur une copie du code | Ne prouve rien du vrai code : le relier par une comparaison (`formal/link-contracts.ts`), et vérifier qu'une altération du code le fait échouer |

## 5. Avancement

Cocher ici, détailler dans le journal.

| Lot | État |
|---|---|
| 6.3a Ressources à jour, chronomètre complet | fait (16 décembre) |
| 6.3b Lier n'importe quel maillage, parcours complet | fait (16 décembre) |
| 6.3c Essai dans Raider | fait (16 décembre) |
| 6.3d Charge Unreal | fait (16 décembre) |
| 6.3e Charge Web | fait (16 décembre) |
| 6.3f Cycles et contrôles fonctionnels | fait (17 décembre) |
| 6.3g Décision A | fait (17 décembre) : démonstrateurs validés, copie de Raider à corriger (image) |
| 6.4a Lumière sur la goutte | fait (21 décembre) : caustique liée au fond, `directLight` / `bAutoDirectLight`, bord directionnel + vue, correctif `ComponentMask` |
| Bilan et corrections (Web, Unreal, Studio) | fait (22 décembre) : défauts et preuves au journal, invariants au §9 |
| 6.5a Web, supports hors champ | fait (22 décembre) : 50 plantes, évaluation 8,1 → 4,4 ms |
| 6.5b Web, envoi des instances | fermé, non nécessaire : 76 Mo/s à 60 images/s après 6.5a (seuil 100), écriture 4 % du lecteur |
| 6.5c Unreal, objet jamais vu | fait (22 décembre) |
| 6.6d Interface du Studio | fait (22 décembre), « Matière du support » comprise |
| 6.4b Pierre, peau et mouillé à distance | fait (22 décembre) : arrêt obligatoire, captures envoyées |
| 6.4g Pierre assombrie selon la météo | fait (22 décembre) dans la copie de Raider : teinte 0,70 conseillée, à reporter dans le vrai projet |
| 6.4h Sol mouillé de Raider | fait (22 décembre) dans la copie : `materiau_sol.py`, installation à lancer dans le vrai projet |
| 6.5h Web, évaluation des supports visibles | fait : 5,1 → 1,9 ms au p95 pour 35 plantes visibles, sortie identique au bit près |
| 6.5f GPU, gouttes | fait (23 décembre) : une copie du fond par rendu au lieu d'une par support, 7,4 → 1,0 ms pour 50 plantes en WebGPU |
| 6.5d Unreal, pose | fait (23 décembre) : personnages évalués en même temps, en tâche de fond. Composant à 10 personnages, 3,5 → 1,2 ms ; image identique |
| 6.5e Web, humidité | fait (23 décembre) : calcul recopié quatre fois par three, puis buée et givre calculés sans servir. 50 plantes, 1,1 → 0,12 ms de GPU en WebGPU ; image identique |
| 6.6a Projet enregistré | fait (23 décembre) : `.dsproj.json`, Ctrl+S et Ctrl+O ; même fichier baké après réouverture, à l'octet près |
| 6.4c à 6.4f Effets optionnels | 6.4e fait ; 6.4c et 6.4f si la recette le demande |
| 6.6b Annuler et rétablir | fait (23 décembre) : Ctrl+Z, Ctrl+Maj+Z, Ctrl+Y ; un geste, une entrée |
| 6.6c Comparaison A/B | fait (23 décembre) : rideau A \| B, touche C ; A contre A nul au pixel près |
| 6.9a Modèles et fichiers quelconques | fait (25 décembre) : os sous une armature, version 0 et nombres non finis refusés |
| 6.9b Composant Unreal : reprises, dégel | fait (25 décembre) : commandes d'un abonné pendant la diffusion, copie gelée à identité propre ; impacts inchangés (Q7 : non) |
| 6.9c Pont météo de Raider | fait (25 décembre) : porteur caché jamais figé, support sous abri sec d'emblée, sueur et pluie sur un même acteur |
| 6.4i Gouttes noires sous la brume | fait (25 décembre) : gouttes dessinées avant le flou de profondeur, plus aucun point noir pendant un éclair |
| 6.4d.1 Goutte couchée au bord d'une feuille | fait (25 décembre) : plus de traîne horizontale au bord, goutte pendante allongée vers la gravité |
| 6.4e.0 Buée étirée, une échelle par axe | fait le 25 décembre |
| 6.9d Lecteur Web et mode live | fait le 25 décembre |
| 6.9e Studio | fait le 25 décembre : neuf défauts corrigés, un contrôle pour chacun |
| 6.7a Diagnostic et scènes de test | fait le 26 décembre. Touche D, pas à pas, sept essais, rapport JSON |
| 6.7b Fiabilité des films | fait le 26 décembre. Contrôle du nombre et de l'ordre des images, essais courts avec `--frames` |
| 6.7c Distribution | fait le 26 décembre sur `a924dcd` : clone neuf, paquet Web, Unreal Development et Shipping, avec et sans Niagara |
| 6.9f Goutte qui saute en gelant | fait le 26 décembre : écart au point d'appui gardé dans le repère du triangle (Web et Unreal) ; `lagFrames` vide dans le témoin |
| 6.7d Films et captures | fait le 26 décembre : 17 prises complètes (`tools/film/out/67d`, 300 images normal et 3 000 au ralenti × 0,1), vitre, canette, raccord, distance, visite Web, course ZQSD et éclair dans Raider |
| 6.7e Charge | fait le 26 décembre : bancs Unreal (`load-ue-67e`), WebGPU, WebGL2 (3 paires × 2 000 images) et live animé à 30 et 60 Hz (`live-67e.json`) |
| 6.7f Décision B | fait le 26 décembre (`2cedd38`) : paquets finaux vérifiés (Web, UE 5.9 Dev + Shipping, ISM + Niagara), verdicts et dossier dans [6.7-recette.md](6.7-recette.md#4-dossier-de-livraison-b-26-décembre-2026), README mis à jour |
| 7.2a Shader Unreal et hachage UV négatives | fait le 26 décembre : `[branch]` uniformes dans `MF_DropSweat_Wetness` (`plant × 50` p2 humidité `+0,315` → `+0,196 ms`, moy. `-50 %`), `asuint(int(Seed))` HLSL et `.toInt()` TSL (`UV - 3` sans grille périodique) |
| 7.2d Distance à la boîte englobante | fait le 26 décembre : boîte locale orientée pour les supports statiques (et boîte monde pour les squelettiques) en Three.js et Unreal ; visite Web, `distance-normal` (3 moteurs identiques au millième) et Raider (`vitre` `2,328`, `appui` `2,669 px/mm`, niveau 1) |
| 7.2b Envoi des instances selon la distance | fait le 26 décembre : `DropSweat.UploadPixels = 0,25` px dans `DropSweatComponent`, vecteurs de mouvement exacts (0 vitesse résiduelle contre 19 327 avant), `-66 %` d'écritures sur `ledge` à 100 cm, `-26 %` sur `plant × 50` (`update_ms` `-15 %`, `full - bare` `+1,52 ms` moy. encore > 1,0 ms) |
| 7.2e Mode live Web (passe unique et WASM) | fait le 26 décembre : passe unique sur les triangles (`PosedProxy.update` + `setPoseGravity`), `fillFromSim` / `MergeBlend` / `WetMapRasterizer` accélérés sans changer un bit, solveur WASM optionnel (`createSim`). `Lee skinné (2 os)` : `7,68` → `4,81 ms` TS et **`3,37 ms`** WASM (< 4 ms) |
| 7.2c Niveau 1 à mi-cadence | refusé le 26 décembre (code retiré) : saccade visible à 1,1 m en 60 Hz 1440p (gouttes en glisse/chute figées une image puis saut ~55 px sur `ledge`, divergence TSR sur `plant` jusqu'à `206/255`) et gain insuffisant sur `plant × 50` (`full` `2,62` → `2,37 ms`, `full - bare` p95 `+1,72 ms` sur paires propres, toujours > 1,0 ms) |
| 7.1a Rayons parallèles à un axe | fait le 29 décembre : direction nulle traitée à part dans `raycast` (`bvh.ts` et `proxy.rs`, WASM reconstruit). Empreintes `golden` et boucles `ledge`/`glass`/`can` identiques à l'octet, parité TS / WASM exacte, 200 tests |
| 7.1b Défauts du solveur et nouvelle référence unique | fait le 29 décembre : 6 pistes prouvées et corrigées en TS, Rust/WASM (`136,8 Ko`) et Unreal C++ (bord libre, reliquat, arêtes vives de feuilles sans ping-pong, normales de coin 60°, `parent`/`buildSites`/`merge`, boucle approchée et raccord). Anciennes boucles archivées dans `tools/archive/7f2af59/`. `plant-leafrain` : clés `-86,3 %` (`63 147 → 8 663`), ping-pong `46 → 0` ; `plant × 50` UE : `written 1 594 → 394` (-75 %), `runs 500 → 183` (-63 %), `update_ms 0,244 → 0,14 ms` (-44 %, GPU machine chargée 5/9). 211 tests TS, 41/41 physique, 46/46 UE, WebGPU et WebGL 2 sans erreur |
| 7.1c Vitre : méandres lents et preset `glassRain` | fait le 29 décembre : `wanderSlowAmp` (défaut `0`) et `wanderSlowFreq` (`18 /m`) en TS, Rust/WASM (`136,9 Ko`) et Studio, preset `glassRain` dans `presets.ts` et `make-scenes.ts`. Toutes les références `golden` restent identiques à l'octet. Sur `glass-rain.dsweat`, écart à la corde `11,65 → 21,07 mm` (p90 `22,61 → 43,68 mm`), sinuosité `1,054 → 1,153`. 213 tests TS, 41/41 physique, parité TS / WASM exacte |
| 6.4d.2 Gouttes pendantes sous les feuilles | fait le 29 décembre : `leafRain` avec `edgeEscapeSpeed` 1 et `hangRadius` 1,9. Chutes pendantes de 3 sur 52 à 28 sur 35, attente médiane 3,1 s. Outil `tools/plant/detach-stats.ts`, prise de film `pointe` |
| 6.4d.3 Col d'une goutte qui se détache | fait le 29 décembre : la goutte reste entière jusqu'à la chute (toujours actif), puis étirement, col et rupture (`pinchTime` / `PinchTime`, 0,04 s par défaut, 0 pour le couper). Passe sur les instances, aucun shader modifié. Liens calculés au chargement du fichier. Option `--pinch` de `film.mjs` |
| 6.4d.4 Lentille des gouttes pendantes et en vol | fait le 29 décembre : le fond s'inverse dans la goutte (`lens` / `DropSweat_Lens`, 5 par défaut, 1 pour le couper). Gouttes posées inchangées. Prise de film `lentille`, option `--lens` |
| 6.4e Buée sans quadrillage | fait le 29 décembre : centre libre dans la cellule, 4 cellules lues, mêmes gouttelettes dans les trois rendus. Mesure dans `run-material.mjs` |
| 7.3a Relief des traînées | fait le 29 décembre : le relief n'avait jamais été visible, il suit maintenant la vraie pente (`filmHeight` / `DropSweat_FilmHeight`, 1 = 0,2 mm). Buée et givre : relief en très gros plan seulement. Options de film `--relief` et `--cam` |
| 7.3c Facettes des gouttes sur le Web | fait le 29 décembre : maillage fin de près (`COARSE_RANGE` / `FINE_RANGE`, mêmes sommets), choisi par `DropField.commit`. 1 600 gouttes en gros plan : 0,07 → 0,17 ms en WebGPU |
| 7.6a Générateur de boue | fait le 29 décembre : `pnpm mud`, 40 000 paquets, carte 1024 × 1024 répétable d'un mètre ; la part salie vaut exactement le réglage |
| 7.6b Matériau de boue | fait le 29 décembre : `applyMud` (Web) et `MF_DropSweat_Mud` (Unreal), à poser avant l'humidité. Films `mur` et `chaussure` (`pnpm film:assets wall,shoe`), options `--mud`, `--muddry`, `--campath` |
| 7.6c Boue dans le jeu | fait le 29 décembre dans la copie de Raider : `URaiderMudWeather` salit sous la pluie, sèche, lave à l'orage. Essai au pied du mur de la cour (`--mode boue`). À reporter dans le vrai projet par l'utilisateur |
| 7.6d Boue sur le personnage | fait le 29 décembre dans la copie de Raider : `AddMudToVisit` et `materiau_tenue.py`. Essai `--mode tenue`. À reporter dans le vrai projet par l'utilisateur |
| 7.6e Boue réaliste | fait le 30 décembre, d'après des photos : gerbes de points de 1 à 30 mm, eau sale presque transparente, semelle encroûtée, boue sèche beige. Carte de 50 cm (`scale` 0,5) |
| 7.6f Croûte de terre | fait le 30 décembre : `addMudCrust` (Web), `M_DropSweat_MudCrust` (Unreal), croûte de la tenue de Raider importée par `croute.ps1`. Relief de 5 mm autour de la semelle, suit les os |
| 7.6g Essai de Raider | fait le 30 décembre : le ralentissement et l'arrêt venaient du script d'essai, qui faisait reconstruire le personnage par l'éditeur. Corrigé par `regler()` |
| 7.6h Attente du tissu de Raider | fait le 30 décembre dans la copie : `UseCCD` coupé sur la robe, environ 5 ms de moins par image quand le processeur est chargé. Une ligne à recopier dans `ADemoVisit` |
| 7.6i Robe simulée plus légère | essayé le 30 décembre dans la copie : `robe_legere.py` écrit une robe à 2 112 sommets simulés au lieu de 4 704. Le choix de l'aspect revient à l'utilisateur |
| 7.4 Poids Web | fait le 30 décembre : version Web `.dsweatz` (4 à 19 fois plus légère, lue par `loadDropSweat`), carte d'humidité partagée entre les lecteurs d'un même fichier, carte de boue de 3 à 1,3 Mo. `wetRes` reste à 1024 |
| **7.5** | **suite possible, facultative.** Voir [7-suite.md](7-suite.md) |

## 6. Modèle d'entrée de journal

```markdown
## AAAA-MM-JJ — Lot 6.xy : titre

Fait : deux ou trois phrases.
Constaté : ce qui a surpris, ce qui a été changé par rapport à la fiche, et pourquoi.

| Contrôle | Résultat | Valeur ou sortie |
| --- | --- | --- |
| … | réussi / échoué / non mesuré | … |

Reste ouvert : …
```

Message de commit : `Lot 6.xy : <ce qui change>`, suivi de la ligne d'attribution demandée par l'outil en cours.

## 7. S'arrêter et demander

S'arrêter avant d'agir dans ces cas :

- le format `.dsweat`, un événement ou l'ordre du tick devrait changer ;
- une référence `pnpm golden` change sans explication complète ;
- un budget du §11 est dépassé et le remède change l'image ;
- le travail demande d'écrire hors du dossier du projet, ou d'ouvrir un projet voisin dans l'éditeur ;
- un téléchargement, un service payant ou un outil à installer est nécessaire ;
- deux variantes visuelles se valent : envoyer les deux captures, proposer un choix.

Sans réponse, appliquer la valeur par défaut du [tableau des décisions](../../PLAN.md#etape-6-decisions) et le signaler.

## 8. La cible : ce qui a été constaté

Relevé le 16 décembre 2026, en lecture seule.

| | Version jouée | Copie de travail **retenue par défaut** |
|---|---|---|
| Dossier | `H:\Unreal_Engine\Kerguehennec_Raider_Unifiee_V15` | `H:\Unreal_Engine_5.9_workfiles_sync\Poject_Ninjafluid\RaiderIntegration` |
| Moteur | Unreal **5.8** | Unreal **5.9**, comme le plugin |
| Carte | `/Game/Kerguehennec_UnifieeV14/L_Unifiee_V14` | la même |
| Déjà présent | humidité de la robe en 4 zones, flaques, boue | en plus : directeur météo, pluie, abri, 171 emplacements de pierre mouillée |
| Taille utile | — | environ 13 Go (contenu 11 Go, plugins 1,6 Go) ; 475 Go libres sur I: |

**Conséquence de la caméra.** Réglages lus dans `DemoVisit.cpp` : 3,5 m par défaut, de 1,1 à 6,5 m, avec un champ qui s'élargit en reculant. Le personnage est masqué quand la caméra passe à moins de 1,05 m. En 2560 × 1440, avec un champ de base de 90°, cela donne par calcul (à confirmer en 6.3c) :

| Distance à la surface | Champ | px/mm | Goutte de 3 mm de diamètre |
|---|---|---|---|
| 0,6 m (vue première personne, devant une vitre) | 90° | 2,1 | 6,4 px |
| 1,1 m | 75° | 1,5 | 4,5 px |
| 2 m | 78° | 0,8 | 2,4 px |
| 3,5 m (défaut) | 84° | 0,4 | 1,2 px |
| 6,5 m | 95° | 0,2 | 0,5 px |

**Mesuré en 6.3c** (hors écran : TSR à 66,7 %, DLSS non actif) : à 3,5 m, 0,46 px/mm sur le visage, niveau 2, aucune goutte (calcul confirmé) ; à 1,1 m, 2,3 px/mm relevés par le composant (distance prise à la sphère englobante, plus proche que la caméra), niveau 1, 2 300 gouttes environ ; à 0,6 m, taches médianes de 2,3 px sur l'appui (`storm`) et 1,1 px sur la vitre (`lightRain`) : les gouttes réelles sont plus petites que celle de 3 mm du tableau. Le px/mm du composant devient faux (1 397) quand la caméra est dans la sphère englobante.

**Mesuré en 6.3d** (banc de charge, scène de démonstration, 2560 × 1440, pas fixe, trois paires full / nodrops / bare) : surcoût du fil de jeu au p95, 0,2 ms pour 1 plante, 0,4 ms pour 10, 2,1 ms pour 50 (échoué, seuil 1 ms) ; 0,7 ms pour 1 personnage, 1,4 ms pour 2 (indéterminé), 3,8 ms pour 10 (échoué, seuil 1,5 ms) ; 1,0 ms pour la scène `mixed` de Raider (réussi). Le shader d'humidité coûte 0,19 à 0,22 ms de GPU sur les paliers propres. Au-delà des chronomètres du composant, la mise à jour des ISM en fin d'image (`SendAllEndOfFrameUpdates`) ajoute environ 0,5 ms au fil de jeu à 50 plantes. Détail et passages perturbés : journal du 16 décembre.

**Mesuré en 6.3e** (banc Web, Chrome sans fenêtre, 2560 × 1440, mêmes scènes et états que 6.3d) : le lecteur Web tient le budget CPU du §11 à 1 plante (0,37 ms) ; il échoue dès 10 plantes (2,2 ms WebGPU) et dès 2 personnages (3,2 ms) ; 1 personnage est indéterminé, autour de 2 ms. Presque tout est de l'évaluation sur le fil principal, sans pause hors champ. GPU des gouttes sur WebGPU : 0,2 ms à 1 plante, 1 ms à 10, 5,5 ms à 50, 0,8 ms pour `mixed`. Humidité : 0,13 à 0,82 ms. La mesure GPU de WebGL2 (ANGLE / D3D11) n'est pas cohérente et ne sert pas de verdict. Détail, corrections du banc et seuils 6.5 dépassés : journal du 16 décembre, lot 6.3e.

**Mesuré en 6.3f** (cycles et contrôles fonctionnels) : dix chargements sans reste dans les deux moteurs, destruction pendant la tâche et `dispose()` pendant `prepareFrost()` sans accès tardif, aucun impact après un saut ni au retour d'occultation dans Unreal. Côté Web, `maxImpactStepSeconds` (défaut `0,25 s`) coupe les rafales d'impacts au retour d'une pause ou d'un onglet caché ; la mise en pause hors champ relève de `6.5a`. La règle de rang à la fusion (plus petit rang conservé, qui privilégie les coulures principales à faible intensité) est conservée sans modifier le solveur. Détail : journal du 17 décembre, lot 6.3f.

Les gouttes de moins de 1,5 px s'effacent (`DropMinPixels`). Sous 0,5 px/mm, le composant passe au niveau 2 : plus aucune goutte, humidité uniforme. Il mesure la distance jusqu'à la sphère englobante du support, donc un personnage à 3,5 m se trouve tout près de ce seuil. À la distance normale, le joueur ne verra donc que **le mouillé et les traînées**. Les gouttes comptent en vue première personne, près d'une pierre ou d'une vitre. C'est ce qui fixe l'ordre des lots 6.4.

**Points d'accroche du code de Raider** (`Project/Source/KergDemo`) :

- Pluie : `AV17Weather::State().Rain` (0 à 1, 0,70 pour le préréglage pluie) ; abri : `AV17Weather::IsSheltered(position)` ; `ADemoVisit::Weather` donne l'acteur.
- Personnage : `ADemoVisit::Body`, `Outfit`, `Cloth`, plus un composant nommé `Face`. La robe est un `UChaosClothComponent`, simulé : nos gouttes ne peuvent pas la suivre. Supports possibles : visage et mains.
- `Outfit->SetBoundsScale(5)` : sa sphère englobante est cinq fois trop grande, or `GetViewScale` mesure la distance jusqu'à cette sphère. Un composant posé sur `Outfit` resterait au niveau 0 à toute distance.
- `SpringWetness::Tick` remplace les matériaux de la tenue au premier passage. Attacher `DropSweat` après, ou relier à nouveau les matériaux.
- `Visual->SetActorHiddenInGame` cache l'acteur du personnage : créer le composant dans cet acteur, sinon les gouttes restent en l'air.
- Image : Lumen, DLSS à 66,7 %, sortie HDR possible. Mesures existantes dans `Audit/performance_analysis.md` : 8,94 ms de GPU sous la pluie en 2560 × 1440, 5,17 ms de fil de jeu.
- Le lanceur `launch_player.py` cherche le moteur dans `C:\Program Files\Epic Games\UE_5.9`, qui n'existe plus sur ce poste. Utiliser `H:\Unreal_Engine_5.8\UE_5.9`.

## 9. Invariants à garder

Chacun vient d'un défaut réel et possède un test. Un lot qui en touche un relance son test ; un défaut nouveau ajoute une ligne. Pour savoir si un test protège vraiment, retirer la correction et le voir échouer.

| Invariant | Test |
|---|---|
| Projet rouvert : mêmes octets bakés, même caméra ; projet ou modèle refusé : rien ne change | `project.test.ts`, `run-studio.mjs` |
| Un geste du panneau ou du pinceau = une entrée d'historique ; annulé puis rétabli, même empreinte | `history.test.ts`, `run-studio.mjs` |
| A contre A = image simple au pixel près ; B change sans toucher à A | `run-studio.mjs` (`comparer`) |
| Un fichier affiché garde son angle de contact et son séchage | `run-studio.mjs` |
| Humidité nulle = matériau d'origine de l'hôte | `run-material.mjs`, `DropSweat.Robust.HostMaterial` |
| Réglages de matière par défaut = image d'avant 6.4b | `wetness.test.ts`, captures contre un témoin |
| Shader d'humidité = référence TypeScript, raccord de boucle compris | `run-material.mjs` (`clocks`) |
| Calcul de l'humidité présent une seule fois dans le shader Web | `run-material.mjs` (`mapReads`) |
| Au séchage, l'éclat part avant la teinte ; sec = matériau d'origine | `wetness.test.ts`, `run-material.mjs` |
| Niveau 2 avec carte gardée : aucune goutte, traînées présentes | `player.test.ts`, `DropSweat.Robust.FarWetness` |
| Pose bakée = pose du squelette de Three.js, quels que soient le parent des os et leur ordre | `gltf.test.ts` |
| Un fichier accepté se joue sans blocage ni accès hors bornes, sinon il est refusé avec un message | `packages/format/test`, `DropSweat.Robust.Format` |
| Le contrat et le code acceptent et refusent les mêmes entrées | `formal/link-contracts.ts` |
| Un support invisible ne coûte rien, n'émet rien, et revient avec la même image | `robustness.test.ts` (6.5a), `DropSweat.Robust.Pause`, `NeverRendered` |
| Un évaluateur déjà utilisé donne la même image qu'un neuf (surfaces gardées, 6.5h) | `packages/format/test/robustness.test.ts`, `cycles.test.ts` |
| Une seule copie du fond par rendu, quel que soit le nombre de supports | `robustness.test.ts` (6.5f) |
| Un personnage évalué en tâche de fond suit la pose de l'image, sans retard ; ses vecteurs de mouvement partent de l'image d'avant | `DropSweat.Skinning.Async` |
| Aucune goutte visible n'est sautée | `robustness.test.ts` : 1 500 orientations de caméra |
| Un abonné d'`OnEvaluated` peut commander ou détruire le composant : pas de relance sans fin, instances = trame, support sec | `DropSweat.Robust.Reentry` |
| Chaque goutte dessinée a sa propre `Source` ; au dégel, aucune instance ne saute | `DropSweat.Robust.ThawSlots` |
| Lecture arrière, saut, grand pas : pas d'impacts en rafale | `DropSweat.Robust.Reverse`, `Cycles.Seek` |
| Support agrandi k fois et vu k fois plus loin = même image | `robustness.test.ts`, `DropSweat.Robust.HostScale` |
| Support plat, tourné ou retourné : la caméra dans la sphère englobante garde la vraie distance à la boîte | `player.test.ts`, `DropSweat.LodBoxDistance` |
| Tolérance d'envoi des instances : erreur écran ≤ 0,25 px et vecteurs de mouvement exacts (0 vitesse résiduelle sur instance immobile) | `DropSweat.Upload.PixelTolerance` |
| Mode live : passe unique `setPoseGravity` et solveur WASM optionnel identiques au bit près à `DropSim.setPose` sur support skinné et pluie | `live.test.ts` (7.2e) |
| Rayons parallèles à un axe sur plans alignés : aucun `NaN` sur bord de boîte AABB en TS et en Rust | `mesh.test.ts`, `proxy::tests::raycast_axis_aligned_on_bounds`, `parity.test.ts` (7.1a) |
| Arêtes vives de feuille mince sans ping-pong dessus/dessous, reliquat après détachement, `parent[b]` vidé, densité sous masque étroit, `mergeFactor > 1`, normales de coin 60°, dépôts filtrés et direction continue au raccord | `sim.test.ts`, `dsweat.test.ts`, `wetmap.test.ts`, `parity.test.ts`, `DropSweat.Evaluator.ThinCreaseAndSeam` (7.1b) |
| Déviation lente (`wanderSlowAmp`) nulle par défaut sans effet sur les boucles existantes, active sur `glassRain`, identique au bit près en TS et WASM | `sim.test.ts`, `controls.test.ts`, `golden.test.ts`, `parity.test.ts` (7.1c) |
| Une goutte garde son rayon entier jusqu'au départ de son arc | `dsweat.test.ts` (6.4d.3), `DropSweat.Evaluator.ThinCreaseAndSeam` |
| Col : mêmes poses dans les deux moteurs, aucun effet à 0, identité gardée à travers le raccord | `pinch.test.ts`, `DropSweat.Pinch.Parity` |
| Un réimport remplace le contenu, même pour un nom identique | `DropSweat.Robust.AssetChange` |
| Pause et pas à pas du givre, mêmes compteurs sur les deux moteurs Web, retour au rendu normal des deux côtés du rideau | `pnpm test:diagnostic`, `run-studio.mjs` |
| Un fichier refusé n'arrête rien ; un autre support efface l'ancien fichier du panneau | `run-studio.mjs --reprises` |
| Après n reconstructions, autant de textures et d'objets qu'avant | `run-studio.mjs`, `run-cycles.mjs`, `-Cycles` |
| Remettre un réglage à sa valeur redonne la même empreinte de bake | `controls.test.ts`, `run-studio.mjs` |
| TypeScript et Rust identiques au bit près | `pnpm validate:physics` |

**Ce que Rattle apporte ici.** Les contrats (`formal/contracts.rt`) portent sur des entiers `u32`. Leurs préconditions sont contrôlées à la compilation et à l'exécution, et le code réel leur est comparé. La preuve formelle (AnTT) n'est pas lancée : l'outil n'est pas installé. Les nombres à virgule du solveur restent hors de portée ; pour eux, la parité au bit près et les bilans de `validate:physics` font foi.

## 10. Limites connues, non planifiées

Une remarque de relecture, même détaillée, est une piste. La contrôler dans le code ou par un essai avant de l'écrire ici ou dans une fiche.

- Unreal en écran partagé : la vue du premier joueur choisit le niveau de détail.
- Unreal n'a pas d'équivalent de `maxImpactStepSeconds` (Web, 0,25 s) : un pas de plusieurs secondes remonte tous ses impacts.
- Web : un support givré reste évalué hors champ, car le gel dépend du chemin suivi.
- Au premier affichage après une pause Unreal, une image montre encore les gouttes d'avant.
