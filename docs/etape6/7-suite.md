# Étape 7 : après la livraison B

Contrat : [PLAN §15](../../PLAN.md#etape-7). Règles et pièges : [GUIDE.md](GUIDE.md).

Rien ici ne bloque la livraison B. Chaque lot s'ouvre après la décision 6.7, dans l'ordre ci-dessous, sauf avis contraire de l'utilisateur.

## 7.1 : solveur, une seule nouvelle référence

**Principe.** Toute correction du solveur change des empreintes `pnpm golden`, donc toutes les boucles. On les groupe : on prouve chaque défaut à part, puis on régénère une seule fois. **Demander l'accord avant de régénérer** (question Q8). TypeScript et Rust changent ensemble.

**7.1a, sans changer d'empreinte.** fait le 29 décembre : direction nulle traitée à part dans `raycast` (`packages/core/src/mesh/bvh.ts` et `crates/drop-sweat-sim/src/proxy.rs`, module WASM reconstruit) pour éviter `0 × Infinity = NaN` sur les bords des boîtes alignées aux axes, et sortie rapide sur direction `(0, 0, 0)`. Toutes les empreintes `golden` (5 cas + 2 `.dsweat`) et les boucles de démonstration (`ledge-storm`, `glass-rain`, `can-condensation`) restent identiques à l'octet ; parité TS / WASM exacte vérifiée sur pluie verticale et plans alignés. Livré seul.

**7.1b, avec changement.** fait le 29 décembre (accord Q8, anciennes boucles archivées dans `tools/archive/7f2af59/`). Les 6 pistes sont prouvées par un test qui échoue d'abord, implémentées en TypeScript, Rust/WASM (`136,8 Ko`) et Unreal C++, puis vérifiées par `pnpm validate:physics` (41/41, parité TS / WASM exacte), `pnpm verify` (211 tests), `unreal/build.ps1 -Build -Content -Test` (46/46) et `run-web.mjs` (WebGPU et WebGL 2, 0 erreur).

| Piste | État |
|---|---|
| Goutte qui tombe d'un bord libre : décalage initial de l'arc le long de `edgeOut` plutôt que `n` quand `g·edgeOut > g·n` (`sim.ts`, `sim.rs`) | fait (test `sim.test.ts`) |
| Détachement partiel : recalcul immédiat de `a`, `D` et `pend` avant l'hystérésis du même tick (`sim.ts`, `sim.rs`) | fait (`character` : 45 → 0 faux ticks `RUNNING`) |
| Goutte retenue sur une arête vive ou une pointe : projection de la composante bloquée hors de `t`, blocage sur la face la plus descendante sans aller-retour, arrêt net sur pointe en V (`blocked >= 2`) et passage en `HANGING` / `PINNED` d'après la nouvelle face (`sim.ts`, `sim.rs`) | fait (`plant-leafrain.dsweat` : pistes ping-pong `46 → 0`, clés ping-pong `40 677 (64,4 %) → 0`, bascules dessus/dessous `17 204 → 64`, clés totales `63 147 → 8 663` (-86,3 %), pistes `4 151 → 568`, poids `5 824 → 4 887 Ko` ; `plant × 50` UE : `written 1 594 → 394` (-75 %), `runs 500 → 183` (-63 %), `update_ms 0,244 → 0,14 ms` (-44 %)) |
| Normales de coin avec seuil de pli à 60° (`dot > 0,5`) sur les feuilles minces (`ProxySampler`, `DropSweatLive`, `FDropSweatProxySurface`) | fait (`plant` : 534 sommets à faces opposées, 2 267 / 15 534 triangles redressés) |
| `parent[b]` vidé dans `kill()`, `buildSites` calé sur la surface masquée `acc`, `merge()` à pas `2 · rRef · max(1, mergeFactor)` (`sim.ts`, `sim.rs`) | fait (`parent` périmé/réutilisé `21/39` plante, `50/77` corniche, `14/24` personnage → `0/0` ; masque 10 % : densité `1,50× → 1,00×` ; `character-sweat-mask` `-718 Ko`, `sphere-sweat-mask` `-152 Ko`) |
| Boucle approchée : dépôts des périodes supprimées filtrés avant rastérisation (`loop.ts`), règle des frôlements conservant les vraies traînées (`WetMapRasterizer.ts`), `lastDir` et `segTag` indexés par emplacement stable au raccord (`evaluator.ts`, `DropSweatEvaluator.cpp`) | fait (sauts de direction au raccord : `plant 4 → 0`, `character-sweat-mask 1 → 0`, `glass-rain 1 → 0`) |

**7.1c, vitre.** fait le 29 décembre : ajout de la déviation lente à grande longueur d'onde (`wanderSlowAmp`, défaut `0` ; `wanderSlowFreq`, défaut `18 /m`, graine indépendante `seed ^ 0x51a7`) en TypeScript (`sim.ts`, `params.ts`), Rust/WASM (`sim.rs`, `PARAM_COUNT = 53`, binaire `136,9 Ko`) et panneau du Studio (`controls.ts`), avec un preset dédié `glassRain` (`wanderSlowAmp = 0,85`, `wanderSlowFreq = 20 /m`, `wetAttract = 1,2`, `dryTime = 16 s`, `evaporation = 2e-6`) utilisé par `tools/film/make-scenes.ts`. Quand `wanderSlowAmp = 0`, le calcul et la sérialisation `META.params` (`loop.ts`) ne changent aucun octet : les 5 hachages et les 2 fichiers `golden` restent identiques à l'octet. Sur `glass-rain.dsweat` (vitre 30 × 30 cm), l'écart à la corde passe de `11,65` à `21,07 mm` (médiane, p90 `22,61 → 43,68 mm`), la sinuosité de `1,054` à `1,153` (p90 `1,093 → 1,247`) et l'angle médian de `17,1°` à `28,4°`, formant des méandres en S ramifiés. Contrôlé sur captures WebGPU (`tools/film/out/71c-check/vitre-normal`), 41/41 `validate:physics`, 213/213 tests TS (dont parité WASM `glassRain`). Les aspects forme/facettes des gouttes restent dans 7.3.

**Fini quand** `validate:physics` passe, que chaque différence de `golden` a sa phrase d'explication, et que les anciennes boucles sont dans `tools/archive/`.

## 7.2 : charge

Point de départ, 23 décembre : 50 plantes, fil de jeu +2,40 ms (seuil 1,0) ; 10 personnages, +2,74 ms (seuil 1,5) ; tête skinnée en live, 5,5 ms (budget 4) ; à 30 images/s, elle ne simule que 63 % du temps réel (25 décembre). Reprendre les chiffres de la recette 6.7 s'ils sont plus récents.

| Lot | Changement | Preuve |
|---|---|---|
| 7.2a Shader Unreal | fait le 26 décembre : branches uniformes `[branch]` autour de `WetMap`, buée (+ `MaskMap`), givre (+ `FrostSeed`, scintillement) et normale ; `asuint(int(Seed))` en HLSL et `.toInt()` avant `hash()` en TSL (`UV - 3` corrigé sur les 2 moteurs). `plant × 50` p2 `nodrops - bare` : `+0,315` → `+0,196 ms` (-38 %, moy. `+0,304` → `+0,151 ms`), `full - bare` p2 : `+0,914` → `+0,817 ms`, captures identiques | percentile 2 de `gpu_ms` par paire ; capture identique |
| 7.2b Envoi des instances | fait le 26 décembre : tolérance bornée à l'écran (`DropSweat.UploadPixels = 0,25` px) dans `DropSweatComponent.cpp`, combinant translation, échelle et rotation (`dT + dS + Rmax·dAngle ≤ PoseTol`), remise à zéro exacte de `PerInstancePrevTransform` sur place (0 vitesse résiduelle contre 19 327 avant), et saut de `SetCustomData` quand seule la vitesse change. `ledge` : `-66 %` d'écritures à 100 cm (`4 300` → `1 453`) ; `plant × 50` : écritures `2 145` → `1 594` (-26 %), `update_ms` `0,286` → `0,244 ms` (-15 %), fil de jeu `full - nodrops` `+1,313` → `+1,209 ms`, `full - bare` `+1,520 ms` moy. (`+1,900 ms` p95, encore > 1,0 ms car ~500 plages/image restent ouvertes par les gouttes qui oscillent au bord des feuilles). Capture `ue-plant-a` identique (`mean = 0,021 / 255`) | fil de jeu à 50 plantes ; vecteurs de mouvement corrects |
| 7.2c Niveau 1 à mi-cadence | refusé le 26 décembre (code retiré) : essayé sur supports statiques sans givre dans `DropSweatComponent` (parité répartie, `DropSweat.Lod1HalfRate`, 46/46 tests). Séquences 60 Hz 1440p (`ledge` et `plant` à 1,1 m et 3,5 m) : à 1,1 m (`2,33 px/mm`), saccade nette à 30 Hz sur les gouttes en glisse et en chute (figées une image puis saut d'environ 55 px sur `ledge`, `maxDiff = 181/255` ; divergence TSR sur `plant` `px > 32 = 379`, `maxDiff = 195/255`, `206/255` en travelling) car `PerInstancePrevTransform` garde l'ancienne vitesse pendant l'image sautée. En charge (`plant × 50`, `load-ue-plant-50-20261226-162724.csv`), les écritures baissent de 31 % (`1 594` → `1 092`) et les plages de 21 % (`500` → `393`), mais le fil de jeu `full` ne gagne qu'environ `0,25 ms` (`2,620` → `2,374 ms`, paires propres `full - bare` `+1,23` / `+1,38 ms` moy., `+1,72 ms` p95, toujours > 1,0 ms car les 15 plantes au niveau 0 et les gouttes oscillantes de 7.1b dominent) | aucune saccade à 1,1 m ni à 3,5 m ; à refuser si visible |
| 7.2d Distance à la boîte | fait le 26 décembre : boîte englobante locale orientée pour les maillages statiques (`hostPxPerMm` en Three.js, `DistanceToHostBox` dans `DropSweatComponent.cpp` en Unreal) et boîte monde sinon (squelettique animé). Visite Web (`run-web.mjs`) : sur `04_close_ledge`, le personnage voisin reste au niveau 1 au lieu de passer à tort au niveau 0 ; `distance-normal` : 4 transitions identiques au millième entre WebGPU, WebGL 2 et Unreal (`3,861 / 0,500 / 0,579 / 4,953 px/mm`) ; Raider (2560 × 1440) : `vitre-0.6m` `1 397` → `2,328 px/mm` (niveau 1, 958 gouttes), `appui-0.6m` `1 397` → `2,669 px/mm` (niveau 1, 3 592 gouttes), `perso-1.1m` `1,848 px/mm` (niveau 1), `perso-3.5m` `0,432 px/mm` (niveau 2) | niveaux attendus sur la visite Web et dans Raider |
| 7.2e Mode live | fait le 26 décembre : un seul parcours des triangles par image (`PosedProxy.update` calcule normales de sommet, repères tangents déformés et gravité de pose `poseG`, passée sans copie à `DropSim.setPoseGravity` / `WasmDropSim.setPoseGravity`), remplissage direct (`fillFromSim`, `MergeBlend.displayRadius` sur `sim.rad`), seaux séquentiels dans `WetMapRasterizer.deposit`, et solveur WASM en option (`opts.createSim` sur `DropSweatLive`, `setRain` + `vertexNormal` ajoutés à `WasmDropSim`). `Lee skinné (2 os)` (17 684 tri, 3 520 gouttes, 60 Hz) : `7,680` → `4,806 ms` en TS (-37 %) et **`3,366 ms`** en WASM (-56 %, `pose 0,582`, `ticks 2,405` soit `1,202 ms/tick`, `fill 0,378`), sous le budget de 4 ms ; états et `DropField` identiques au bit près, `golden` identiques à l'octet | tête skinnée sous 4 ms ; mêmes états au bit près |

Ordre : 7.2a, 7.2d, 7.2b, puis 7.2e, et 7.2c en dernier recours. S'arrêter dès que les seuils sont tenus.

**Grain des graines, à traiter avec 7.2a.** `uint(Seed)` d'un nombre négatif n'est pas défini en HLSL. Un support aux UV négatives peut avoir une buée uniforme. Reproduire avec des UV décalées de −3, puis comparer au Web.

## 7.3 : image

| Lot | Changement |
|---|---|
| 6.4d, étapes 2 à 4 | fait le 29 décembre : gouttes pendantes (6.4d.2), col (6.4d.3), lentille (6.4d.4) |
| 6.4e | fait le 29 décembre : buée sans quadrillage, par l'étape 4 seule |
| 7.3a Relief des traînées | fait le 29 décembre : pente réelle en mètres par mètre dans les deux moteurs, film de 0,2 mm pour `filmHeight` 1. Force 1 choisie par l'utilisateur sur captures à 0,3, 1,1 et 3,5 m |
| 7.3b Saut au gel | fait le 26 décembre en [6.9f](6.9-corrections.md#69f--goutte-qui-saute-en-gelant) |
| 7.3c Facettes Web | fait le 29 décembre : 6 anneaux et 24 secteurs dès qu'une goutte dépasse 6 pixels de rayon, l'ancien maillage (3 et 8) sinon |
| 6.4c, 6.4f | Ombre de contact, rides : seulement si la recette 6.7 le demande |

## 7.4 : poids Web

Lot 6.5g : mesurer d'abord le téléchargement réel, compressé (br et gzip). Essayer `wetRes` 512 et le partage de la carte entre supports. Aucun changement de format.

**Fait le 30 décembre.** `pnpm weight` mesure le poids. `loadDropSweat` lit les `.dsweat.gz`, que `pnpm bake-cli` sait écrire. Les lecteurs d'un même fichier partagent la carte d'humidité. La carte de boue passe de 3 à 1,3 Mo. `wetRes` reste à 1024 : à 512, les traînées de la vitre deviennent des chaînes de carrés visibles à 16 cm. `--res 512` convient aux objets couverts de buée ou vus de loin.

**7.4b, fait le 30 décembre (accord de l'utilisateur).** Les tables se rangent par colonnes avant gzip : c'est le `.dsweatz`, décrit dans [FORMAT.md](../FORMAT.md). La sueur de 60 s passe de 23,5 à 5,7 Mo, contre 12,6 Mo avec gzip seul. Le `.dsweat` v1 ne change pas et revient à l'octet près.

## 7.5 : étalonnage

Jalon 6.8, facultatif, inchangé. À faire avant 7.1b si on touche aux réglages d'accrochage, sinon les boucles seraient refaites deux fois.

## 7.6 : boue

Demande de l'utilisateur du 25 décembre. Référence : [vidéo](https://x.com/iagooar/status/2136426890030137652) et [étapes](https://x.com/iagooar/status/2136427148705689688). Idée seulement, aucun code n'est publié avec ces messages.

**But.** Salir un objet peu à peu : chaussures, bas de robe, pied d'un mur, roues. Un seul curseur `Mud`, de 0 à 1. La boue sèche, craquelle, et la pluie peut la laver.

**Principe de la référence.** Environ 40 000 paquets de boue sont lancés sur un panneau, une seule fois, hors du jeu. Le résultat tient dans une texture de 1024 × 1024.

| Canal | Contenu | Usage |
|---|---|---|
| Rouge | ordre du premier impact | le point est sale si `Mud × masque` dépasse cette valeur : les taches arrivent une à une |
| Vert | épaisseur | relief et normale |
| Bleu | craquelures | visibles quand la boue sèche |

**Ce que nous avons déjà.** Un tirage déterministe, des chutes calculées, une météo et un séchage reliés à Raider, et une fonction de matériau commune aux deux moteurs.

| Lot | Changement | Preuve |
|---|---|---|
| 7.6a Générateur (fait le 29 décembre, `pnpm mud`) | `tools/mud` : lancers à graine fixe, trajectoire, tache étalée selon la vitesse et l'angle, coulure courte, éclats autour. Texture répétable sans raccord | même graine, même fichier à l'octet ; part couverte croissante avec l'ordre ; image répétée 2 × 2 sans couture |
| 7.6b Matériau (fait le 29 décembre, `applyMud` et `MF_DropSweat_Mud`) | Fonction `Mud` en TSL et en HLSL : couverture, couleur, rugosité, relief, séchage. Projection en trois axes ou UV, au choix. Masque : hauteur au-dessus du sol, plus une texture facultative | captures à 0, 25, 50 et 100 %, à 0,3, 1,1 et 3,5 m ; `Mud` à 0 identique au pixel ; coût GPU mesuré |
| 7.6c Jeu (fait le 29 décembre dans la copie de Raider, `URaiderMudWeather`) | Réglage par support dans le pont météo : monte sous la pluie près d'un sol mouillé, sèche ensuite, se lave sous une pluie forte | essai dans la copie de Raider, valeurs qui montent et descendent sans saut |
| 7.6d Personnage (fait le 29 décembre dans la copie de Raider, `AddMudToVisit`) | Chaussures, collants et bas de la robe : la pluie, la marche et la boue de la terrasse salissent, l'eau lave, l'abri sèche | essai en jeu : immobile, marche, course, séchage, intérieur, terrasse, fontaine ; taches fixes sur la jupe simulée |
| 7.6e Réalisme (fait le 30 décembre) | Carte et matériau refaits d'après des photos : taille, gerbes, transparence des couches minces, accumulation en bas, couleurs fraîche et sèche | comparaison aux photos, essai en jeu, teinte moyenne juste à toutes les distances, coût GPU |
| 7.6f Croûte de terre (fait le 30 décembre, `addMudCrust` et `M_DropSweat_MudCrust`) | Vrai relief autour de la semelle, tiré du maillage de la chaussure : paquets irréguliers, grain de la terre, mêmes réglages et mêmes os que le modèle | contour changé sur les captures, `Mud` à 0 identique, mêmes formes dans les deux moteurs, essai en jeu, coût GPU |
| 7.6g Essai de Raider (fait le 30 décembre) | Ralentissement et arrêt pendant l'essai : le script faisait reconstruire le personnage par l'éditeur. Le jeu n'est pas en cause | défaut reproduit puis absent, corps valide jusqu'à la fontaine |
| 7.6h Attente du tissu de Raider (fait le 30 décembre dans la copie) | La collision continue de la robe (`UseCCD`) empêchait le calcul rapide du moteur. Une ligne la coupe | attente du tissu mesurée avec et sans dans le même jeu, robe comparée en course à 20 et 30 images/s |
| 7.6i Robe simulée plus légère (essayé le 30 décembre dans la copie, `robe_legere.py`) | Grille du calcul réduite de 96 × 49 à 72 × 37, maillage affiché inchangé | quatre robes comparées dans le même jeu ; boue et course à 20 images/s contrôlées ; robe choisie par l'utilisateur sur images |

**Limites choisies.** Pas de solveur ni de format `.dsweat` modifiés : la boue est une couche à part. Pas de boue qui coule en temps réel ni de sol déformé. Les gouttes ne transportent pas de boue dans une première version. Avec un maillage animé, la projection suit la pose de repos, sinon la boue glisse sur la peau.

**Ordre.** 7.6a, puis 7.6b sur la pierre et la chaussure. Montrer les captures à l'utilisateur avant 7.6c. Ce jalon ne dépend pas des autres lots de l'étape 7 : il peut passer devant si l'utilisateur le veut.

**Fini quand** le passage de 0 à 1 montre des taches qui s'ajoutent sans fondu, sans motif répété visible à 3,5 m, et que l'image est la même dans les deux moteurs.
