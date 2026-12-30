# Plugin DropSweat (Unreal Engine 5.9)

Gouttes, ruissellement et humidité précalculés (`.dsweat`), rejoués sur un maillage statique ou squelettique.
Le module `DropSweat` est autonome ; `DropSweatNiagara` (pont Niagara) et `DropSweatEditor` (import, liaison,
contenu) sont facultatifs en jeu.

## Contenu du plugin

Tout est généré par le commandlet (`unreal/build.ps1 -Content`), rien n'est fait à la main dans l'éditeur.

| Asset | Rôle |
| --- | --- |
| `Meshes/SM_DropCap_Hi`, `SM_DropCap_Lo` | calottes unité à 90° (6 × 12 et 3 × 8), mises à l'échelle par instance |
| `Meshes/SM_DropSphere` | gouttes en vol |
| `Materials/M_DropSweat_Drop` | matériau des gouttes (défaut de `UDropSweatComponent::DropMaterial`) |
| `Materials/MF_DropSweat_Wetness` | fonction d'humidité à insérer dans le matériau du support |
| `Materials/MF_DropSweat_Mud` | boue en taches, à insérer avant `MF_DropSweat_Wetness` (lot 7.6b) |
| `Materials/M_DropSweat_MudCrust` | croûte de terre en relief autour d'une semelle (lot 7.6f) |
| `Materials/M_DropSweat_DemoHost` | exemple de matériau de support utilisant la fonction |
| `Materials/MI_DropSweat_DropFalling` | instance de `M_DropSweat_Drop` pour les gouttes en vol (`DropSweat_Falling` = 1) |
| `Textures/T_DropSweat_Dry` | carte d'humidité nulle, défaut du paramètre `DropSweat_WetMap` |
| `Textures/T_DropSweat_FullMask` | masque d'émission plein (G8 255), défaut du paramètre `DropSweat_MaskMap` |
| `Textures/T_DropSweat_FrostSeed` | seuil de gel neutre (G8 128), défaut de `DropSweat_FrostSeed` avant le premier givre |
| `Textures/T_DropSweat_Mud` | carte de boue répétable (1024, RGBA8), importée de `packages/three/assets/mud.png` |
| `Niagara/NS_DropSweat_Drops` | système d'exemple : gouttes dessinées par Niagara (mode Niagara seul) |
| `Niagara/NS_DropSweat_Splash` | système d'exemple : éclaboussures sur les impacts (mode hybride) |

## Mise en place sur un maillage

Il faut deux fichiers issus du **même** bake : le `.dsweat` et le glb du support. Avec le Studio, prendre le glb
de **Exporter le glb** : il porte l'atlas des traînées s'il en a généré un, et le clip joué pendant le bake. Avec
`pnpm bake-cli`, prendre le glb de `--glb-out` si un atlas a été écrit, sinon le modèle d'origine.

### Dans l'éditeur

1. Importer le glb (Interchange) et le `.dsweat` (glisser les fichiers dans le Content Browser). Le `.dsweat` donne
   un `UDropSweatAsset`, sa carte d'humidité (`_Wet`) et, si le fichier a un bloc `MASK` (masque peint dans le
   Studio), son masque d'émission (`_Mask`, G8 filtré, `UDropSweatAsset::MaskTexture`). Un glb skinné doit devenir
   un maillage **squelettique** : le pipeline par défaut d'Interchange peut en faire un statique.
2. Clic droit sur l'asset DropSweat, **Lier à un maillage…**, choisir le maillage. La conversion de repère entre le
   bake et le maillage est cherchée parmi 96 candidats (axes, signes, échelle 1 ou 100). La liaison `DSB_<nom>` est
   enregistrée à côté de la boucle, et un message donne le résidu. Sans liaison, le composant suppose la conversion
   glTF d'Interchange, soit (x, z, y) × 100.
3. Ajouter un `UDropSweatComponent` attaché au maillage, et renseigner `Asset` et `Binding`.
4. Rendre le support humide : insérer `MF_DropSweat_Wetness` dans son matériau (ci-dessous). Le composant crée
   lui-même les instances dynamiques des emplacements qui exposent `DropSweat_LoopTime`, et pilote leurs paramètres
   (`bDriveHostMaterials`).

### En ligne de commande

`-run=DropSweatBind` fait les étapes 1 et 2 sans ouvrir l'éditeur (module `DropSweatEditor`, mêmes fonctions que
l'action du menu et que `-run=DropSweatBuild`) :

```powershell
powershell -ExecutionPolicy Bypass -File unreal/build.ps1 -Bind `
  -Dsweat tools/dist-check/out/pipeline/clean.dsweat `
  -Glb tools/dist-check/out/pipeline/clean.glb `
  -Mesh /Game/DropSweatPipeline/clean/SM_PipelineClean `
  -Dest /Game/DropSweatPipeline/clean -Report clean-bind.json
```

| Option | Rôle |
| --- | --- |
| `-Dsweat` | fichier `.dsweat` (importé dans `-Dest` sous le nom `DS_<fichier>`) ou asset existant `/Game/…` |
| `-Mesh` | maillage existant ; avec `-Glb`, chemin de destination du glb importé |
| `-Glb` | glb à importer ; squelettique s'il a un squelette (`skins`), sinon statique |
| `-MeshType static\|skeletal` | impose le type à l'import |
| `-Dest` | dossier de la boucle importée et de la liaison (défaut : celui du maillage) |
| `-Binding` | paquet de la liaison (défaut : `DSB_<nom de la boucle>` dans `-Dest`) |
| `-Report` | résultat en JSON : maillage, boucle, liaison, échelle, résidus, écart d'UV, ex æquo, os, clip importé |

Directement : `UnrealEditor-Cmd.exe <projet> -run=DropSweatBind -Dsweat=… -Mesh=… [-Glb=…]`. La commande écrit une
ligne `DropSweatBind : liaison … ; échelle …, résidu max … mm, écart d'UV …, … candidats ex aequo`. Code de retour 1
en cas d'échec. Un glb statique importé dont les matériaux n'ont pas l'usage Nanite perd Nanite (sinon : matériau
par défaut en jeu).

`unreal/build.ps1 -Shots -Binding /Game/…/DSB_X` capture n'importe quelle liaison, cadrée sur son maillage, à 45 et
85 % de la boucle, puis en lecture (`tools/shots/out/bind`). Un maillage squelettique joue son clip `<maillage>_Anim`
s'il existe.

### Refus

La liaison échoue, sans toucher à une liaison existante, et le message nomme le maillage et la boucle :

| Cas | Message (extrait) |
| --- | --- |
| autre modèle | `SK_X : aucune conversion de repère ne le fait coïncider avec le proxy de DS_Y (meilleur résidu d'au moins 1.7 mm, tolérance 0.5 mm) : ce n'est pas le maillage du bake, ou il a été modifié depuis (décimé, déplacé, remis à l'échelle)` |
| modèle décimé après le bake | même message, résidu d'au moins 7.1 mm pour une décimation à 6 mm |
| canal d'UV absent | `SK_X : la carte d'humidité de DS_Y est bakée dans le canal d'UV 1, absent du maillage (1 canal(aux)) : importer le glb exporté avec l'atlas du bake` |

### Parcours vérifié

`node tools/dist-check/run-pipeline.mjs` joue le parcours entier sans fenêtre : Studio (glb chargé, masque, bake,
export), liaison par `-Bind`, captures Unreal, relecture par le paquet `@drop-sweat/three` en WebGPU et WebGL2. Trois
cas valides (UV propres, atlas régénéré dans UV1, boucle animée) et les trois refus ci-dessus. Rapport :
`tools/dist-check/out/pipeline/report.json`.

## Maillage squelettique

La liaison d'un `USkeletalMesh` stocke, pour chaque sommet du proxy, les quatre os les plus lourds et leurs poids.
Ils sont lus dans le **tampon de rendu du LOD 0**, c'est-à-dire avec les poids quantifiés que le moteur utilise
(8 bits par défaut). Les poids flottants de la description du maillage décaleraient les gouttes de la surface
affichée : 0,3 mm mesuré sur une pose marquée. Ils ne servent qu'en repli.

Le composant fait lui-même le skinning des seuls sommets utilisés par les gouttes visibles. Il part des
transformations `GetComponentSpaceTransforms()` du composant cible et des inverses de la pose de référence, avec un
cache par image. Il ne lit aucun tampon de rendu : pas d'option *Allow CPU Access*, et ça marche en build cuisiné.
Il se met à jour après l'animation de la cible (groupe `TG_PostUpdateWork` et prérequis de tick sur le maillage),
donc les gouttes n'ont pas une image de retard.

- Écart au skinning du moteur (`DropSweat.Skinning.Engine`) : 1e-4 mm.
- Limites de la v1 :
  - morph targets ignorés ;
  - un composant qui suit la pose d'un autre (`LeaderPoseComponent`) n'est pas pris en charge (gouttes au repos) ;
  - les sommets à plus de quatre influences sont tronqués aux quatre plus lourdes, renormalisées.
- Import d'un glTF skinné par Interchange : le pipeline par défaut en fait un maillage statique. Le commandlet force
  `ForceAllMeshAsType = IFMT_SkeletalMesh` et coupe la création du physics asset, qui échoue en commandlet faute
  de rendu squelettique.

### Boucle bakée sur un support animé (étape 4.2)

Le Studio et `bakeLoop` peuvent jouer un clip pendant le bake. Le fichier porte alors `META.pose`, que l'asset expose
(`PoseClip`, `PoseDuration`, `PoseCycles`). Les gouttes y coulent selon la gravité de la pose de chaque instant, et
non selon l'axe du corps au repos. L'animation de l'hôte doit montrer, à chaque instant de boucle, la pose du bake.
- `bFollowAnimation` (vrai par défaut) : si la cible joue un asset d'animation (mode *Use Animation Asset*), le temps
  de boucle suit l'horloge de l'animation. Le composant prend l'instant de boucle qui montre la position du clip, au
  plus près du précédent.
  - Écart mesuré entre l'instant du clip des gouttes et la position de l'animation : 1e-6 s (`build.ps1 -Shots
    -Scene character -Posed`).
- Avec un Animation Blueprint : `SyncToClipTime(ClipSeconds)` à chaque image. À l'inverse, `GetClipTime()` donne
  l'instant du clip à montrer pour le temps de boucle courant.
- Un asset sans `pose` n'est pas concerné : son temps avance de `DeltaTime × TimeScale`.

## Support sans UV propres (étape 4.3)

La carte d'humidité et le masque demandent un atlas sans chevauchement. Quand les UV de texture ne conviennent pas
(symétrie repliée, motif répété), le Studio écrit un atlas dédié dans le second canal et le fichier porte
`META.uvChannel = 1`, exposé par `UDropSweatAsset::UVChannel`.
- Importer le glb exporté par le Studio (**Exporter le glb**), pas le modèle d'origine : il porte l'atlas dans
  `TEXCOORD_1` et ses sommets sont dédoublés aux coutures. Interchange garde les deux canaux.
- Maillage statique : si la génération des UV de lightmap est active, vérifier qu'elle n'écrit pas dans le canal 1.
  L'atlas, sans chevauchement et avec une marge de 4 texels, peut lui-même servir de lightmap.
- La liaison lit les UV du canal du bake pour départager les symétries ; un maillage sans ce canal est refusé avec
  un message explicite.
- `MF_DropSweat_Wetness` dont l'entrée `UV` reste vide lit le bon canal (`DropSweat_UVChannel`). Une entrée `UV`
  branchée doit l'être sur `TexCoord[1]`.
- Démonstration : `SK_CharacterUV` et `DS_CharacterSweatUV` (`build.ps1 -Shots -Scene character -UV`). Même
  simulation que `DS_CharacterSweat` : écart moyen des captures 0,7/255.

## Démonstration

`unreal/build.ps1 -Content` génère `/Game/DropSweatDemo` :

- le rebord sous l'orage (`ledge.glb`, `ledge-storm.dsweat`) ;
- le personnage en sueur : `pnpm character` produit `tools/character/out/character.glb`, capsule à trois os
  balancée en boucle, et `character-sweat.dsweat`, sueur de 60 s ;
- la plante à feuilles sous la pluie (jalon 5.6) : `pnpm plant` produit `tools/plant/out/plant.glb` (plante du
  Studio, 15 900 triangles, atlas de boîte en `TEXCOORD_0`, attribut `dsLeaf` en `TEXCOORD_1`/`TEXCOORD_2`) et
  `plant-leafrain.dsweat` (preset `leafRain`, boucle de 20 s), importés dans `/Game/DropSweatDemo/Plant` avec le
  matériau à nervures `M_DropSweat_Leaf` (port de `plantColorNode` branché sur `MF_DropSweat_Wetness`) ;
- la carte `L_DropSweat_Demo`, qui réunit le rebord, le personnage et la plante avec leur composant.

`unreal/build.ps1 -Shots [-Scene character|map|plant]` capture ces scènes en jeu. Givre et buée en option, sur toute
scène : `-Frost 0.5`, `-Condensation 1` (avec `-Micro 0.6` pour une buée dense), `-FogAge 20` ; `-Close` rapproche la
vue de la plante ; `-Times 7.3` choisit les instants (captures dans `tools/shots/out/ue56`). Pour le personnage et la carte, le
journal donne aussi le retard des gouttes au squelette, mesuré après les ticks d'acteurs.

## Guide d'intégration en jeu

### Réglages du composant

| Propriété | Défaut | Effet |
| --- | --- | --- |
| `Intensity` | 1 | Part des gouttes visibles, choisie par rang : à 0,3, seules les pistes de rang < 0,3 sont évaluées. Pilote aussi la force de l'humidité (`DropSweat_Intensity`). Les gouttes entrent et sortent en fondu de rang : pas d'apparition brutale. |
| `Dryness` | 0 | Séchage forcé (abri, sortie de la pluie). Intensité effective des gouttes = `Intensity × (1 − Dryness)`. Le matériau atténue le film d'eau du même facteur ; l'eau absorbée suit avec retard, selon `DropSweat_Absorb` du matériau. |
| `AbsorbMin` | 0 | Plancher de l'eau absorbée, 0 à 1, partout sur le maillage : assombrit sans faire briller (pierre restée humide entre deux averses). Le plus grand de cette valeur et de `DropSweat_AbsorbMin` du matériau l'emporte. |
| `TimeScale` | 1 | Vitesse de lecture de la boucle. |
| `MaxDrawDistance` | 0 | Distance (cm) au-delà de laquelle le composant passe au niveau 2. Règle aussi la distance de disparition des instances. |
| `bRenderWithInstancedMesh` | vrai | Faux pour un rendu par Niagara seul. |
| `bDriveHostMaterials` | vrai | Écrit les paramètres `DropSweat_*` des matériaux du support. |
| `Frost` | 0 | Givre (étape 5), piloté par le jeu. Un front de gel part des bords et des arêtes vives, puis des faces tournées vers le ciel du fichier. Les gouttes atteintes se figent en perles de glace (0,4 s), celles nées après le front sont cachées, les gouttes en vol aussi à 1. Le support se couvre de givre. Dégel en redescendant. Les seuils sont calculés au premier givre non nul (`DropSweatFrost::ComputeSeeds`, 18 ms pour la plante de démonstration : 7 800 sommets, 15 900 triangles) et rastérisés dans une texture 512² à l'UV de la carte. Le gel avance au temps réel, même boucle en pause. `GetFrozenCount()` donne le nombre de gouttes gelées. |
| `Condensation` | 1 | Buée du support (0 à 1) : multiplie la densité des gouttelettes (`DropSweat_MicroDensity` de l'instance, 0 par défaut : pas de buée). |
| `FogAge` | 1e6 | Secondes depuis l'apparition de la buée : les gouttelettes grossissent avec elle ; grand = buée établie. |
| `CapillaryLength` | 2,7 mm | Longueur capillaire de la forme des gouttes selon leur taille (`docs/SHAPE.md`) : au-delà, aplatissement en flaque et affaissement sur pente. |
| `Sag` | 1 | Force de l'affaissement des grosses gouttes sur pente (0 = aucun). |

`Intensity` et `Dryness` peuvent changer à chaque image (Blueprint ou C++), sans coût de reconstruction. Pour une
averse qui monte, animer `Intensity`. Pour un personnage qui s'abrite, animer `Dryness` de 0 à 1 sur la durée de
séchage voulue. Le composant n'anime pas `Dryness` lui-même : c'est un facteur appliqué tel quel, et la durée de
séchage du bake (`DropSweat_DryTime`) ne règle que la traîne humide à l'intérieur de la boucle.

### Niveaux de détail

Le niveau dépend des pixels d'écran par millimètre de surface, au point du support le plus proche de la vue. Avec un
champ horizontal de 53,5° et 1 280 pixels de large, cela fait environ 1,27 px/mm divisé par la distance en mètres.

| Niveau | Condition | Contenu |
| --- | --- | --- |
| 0 | au-dessus de `Lod1PxPerMm` (4) | gouttes, humidité, micro-condensation |
| 1 | sous `Lod1PxPerMm` | Sans micro-condensation (`DropSweat_MicroMask` = 0). Les gouttes dont le diamètre à l'écran passe sous `DropMinPixels` (1,5 px) fondent, les plus petites d'abord. |
| 2 | sous `Lod2PxPerMm` (0,5) | Plus aucune évaluation ni instance. Humidité constante, égale à la moyenne du bake (`DropSweat_WetOverride`), ou carte toujours lue avec `bWetMapAtLod2`. |

- `LodHysteresis` (0,15) : marge relative entre l'entrée et la sortie d'un niveau, pour éviter le battement.
- `bWetMapAtLod2` (faux) : au niveau 2, garder la carte d'humidité. Les traînées restent visibles de loin et ne
  disparaissent pas d'un coup ; toujours aucune goutte évaluée. À cocher pour une pierre vue à la caméra du jeu.
- `ForcedLod` : impose un niveau (−1 = calculé).
- `bPauseWhenNotRendered` : hors champ, ou jamais apparu après 0,5 s, le temps de boucle avance mais rien n'est évalué. Au retour dans le champ,
  la trame est juste, puisque la lecture est déterministe.

Exemple mesuré sur le personnage, en 1 280 × 800 (`build.ps1 -Shots -LodSweep -Scene character`) :

| Sens du balayage | Passage | Distance | px/mm |
| --- | --- | --- | --- |
| aller | 0 → 1 | 0,88 m | 2,69 |
| aller | 1 → 2 | 3,35 m | 0,43 |
| retour | 2 → 1 | 2,15 m | 0,73 |
| retour | 1 → 0 | 0,56 m | 8,2 |

Le nombre de gouttes passe de 2 965 au niveau 0 à 1 765 à 0,88 m, puis à 717 à 2,68 m. Les seuils se règlent par
support : un visage en gros plan peut garder le niveau 0 plus loin.

### Rendu ISM ou pont Niagara

- **ISM** (défaut) : deux `UInstancedStaticMeshComponent` transitoires, attachés au support. Les calottes et les
  gouttes en vol restent sur un même emplacement d'instance d'une image à l'autre, ce qui donne des vélocités justes
  au TSR. Les calottes prennent les bornes du support (`bUseAttachParentBound`), car elles reposent dessus.
- **Niagara** : voir la section Niagara ci-dessous. Coût de jeu du même ordre (mesures plus bas). Les particules,
  recréées à chaque image, n'ont pas de vélocité.
- **Hybride** : ISM pour les gouttes (vélocités justes), Niagara pour les éclaboussures.

Pour la logique de jeu, `GetCurrentFrame()` et l'événement `OnEvaluated` donnent la trame de l'image en repère local
du support, en cm. On y trouve les positions, les rayons et les impacts de l'image, par exemple pour jouer un son de
goutte.

**Évaluation en tâche de fond.** En jeu, une fonction de tick à part lance dans une tâche l'évaluation de la trame, le
gel et la préparation des instances. Support statique : elle part en `TG_PrePhysics`. Support skinné : elle part au
début de `TG_PostUpdateWork`, quand la pose de l'image est connue, et tous les personnages s'évaluent en même temps. Le tick principal (`TG_PostUpdateWork`, inchangé) attend la tâche, diffuse `OnEvaluated`,
écrit les ISM et règle les matériaux. Le fil de jeu ne paie que le lancement, l'attente et l'écriture ISM.

- Support statique : une propriété changée par le jeu après `TG_PrePhysics` (`Intensity`, `Dryness`, `Frost`,
  `ForcedLod`…) compte à l'image suivante.
- `Seek` et `Refresh` concluent d'abord l'évaluation en cours.
- Un abonné d'`OnEvaluated` peut appeler `Seek`, `SyncToClipTime` ou `Refresh`, ou détruire le composant. `Refresh` attend
  alors la fin de la mise à jour en cours et n'est fait qu'une fois : la nouvelle trame n'est pas encore là à son retour.
- `GetCurrentFrame()` appelé pendant l'évaluation attend la tâche.
- Support skinné : aucun retard sur la pose. Si le jeu corrige la pose dans un tick de `TG_PostUpdateWork`, déclarer ce
  tick comme prérequis du composant (`AddTickPrerequisite…`) : l'évaluation passe alors après lui, dans le tick principal.
- `DropSweat.Async=0` remet tout dans le tick principal, comme avant.

### Mesurer

- `stat DropSweat` en jeu donne quatre compteurs :
  - `DropSweat Evaluate` : pistes, arcs et skinning des sommets utiles ;
  - `DropSweat Instances` : poses et mise à jour ISM ;
  - `DropSweat Materials` ;
  - `DropSweat Drops` : nombre de gouttes.
  
  Le pont ajoute `DropSweat Niagara Push`.
- **Unreal Insights** (`-trace=cpu,frame -statnamedevents`) : les mêmes compteurs y apparaissent comme minuteurs.
  Sans `-statnamedevents`, les compteurs `stat` n'émettent rien dans la trace. Sous-portées :
  - `DropSweat_EvalTracks` (morceaux parallèles) ;
  - `DropSweat_SkinAll` ;
  - `DropSweat_DropTransforms` et `DropSweat_WriteDrops` (parallèles) ;
  - `DropSweat_Slots`, `DropSweat_Write`, `DropSweat_Flush`.
  
  Côté moteur, la mise à jour du proxy ISM se fait en fin d'image (`FISMCInstanceDataSceneProxy_Update`, dans
  `DeferredRenderUpdates_GameThread`) et n'est pas comptée dans `DropSweat Instances`.
- **Banc** :

  ```
  build.ps1 -Bench [-Scene ledge|static|character] [-Intensity x] [-Niagara drops] [-NoTrace] [-BenchFrames n] [-CVars 'a=1,b=2']
  ```

  - Lance le jeu en 2 560 × 1 440 et joue deux phases de 600 images : composant actif (`DropSweat_on`), puis caché
    (`DropSweat_off`).
  - Le journal donne, par phase : composant moyen, médiane, 95e centile, fil de jeu, fil de rendu et GPU. Le coût GPU
    des gouttes est la différence des médianes entre les deux phases.
  - Avec trace, les statistiques de minuteurs Insights de chaque région sont exportées dans `tools/bench/out`.
  - `-NoTrace` donne les chiffres sans le surcoût de la trace.
  - Le journal donne aussi le nombre d'instances réécrites par image et d'appels ISM.
  - `-CVars` passe des variables console au jeu (`-dpcvars`), aussi avec `-Shots`.
- **Variables console** (réglages de mesure ; valeurs par défaut de l'optimisation du 11 décembre 2026) :

  | Variable | Défaut | Rôle |
  | --- | --- | --- |
  | `DropSweat.UploadTolerance` | 0,005 | Une goutte suivie dont la pose a bougé de moins de cette fraction de son rayon de contact (données d'instance : 0,005 en absolu, rotation : 0,01 rad environ) depuis sa dernière écriture, et qui y était immobile, n'est pas réécrite dans l'ISM. 0 : tout réécrire à chaque image. |
  | `DropSweat.UploadGap` | 8 | Deux plages réécrites séparées d'au plus ce nombre d'emplacements propres sont fusionnées en un appel. |
  | `DropSweat.InstanceParallel` | 3 | 0 : un fil ; 1 : poses en parallèle pendant l'attribution des emplacements, écriture sur un fil ; 2 : attribution, puis poses et écriture en parallèle ; 3 : comme 1, écriture en parallèle. |
  | `DropSweat.EvalChunks` | −1 | Blocs de l'évaluation des pistes : −1 automatique (jusqu'à 4 par fil), 1 un seul fil. |
  | `DropSweat.Async` | 1 | Évaluation en tâche de fond, en jeu (voir plus haut). 0 : tout dans le tick du composant. |
- **Balayage des niveaux** : `build.ps1 -Shots -LodSweep -Scene character`. La caméra recule de 0,45 à 20 m puis
  revient. Le journal donne une ligne par palier (px/mm, niveau, gouttes, `WetOverride`, `MicroMask`), et une capture
  est prise à l'entrée de chaque niveau (`tools/shots/out/ue38/ue-char-lod*.png`).

### Coûts mesurés

Mesures en 2 560 × 1 440 et en Development, dans l'éditeur lancé en `-game`, sur 16 cœurs, avec `-NoTrace`.
Toutes les durées sont en ms. Le budget est celui du PLAN §11.

| Scène | Gouttes | Composant (moyenne) | Médiane | p95 | Fil de jeu (on / off) | GPU des gouttes | Budget |
| --- | --- | --- | --- | --- | --- | --- | --- |
| rebord, ISM | 811 | 0,162 | 0,138 | 0,390 | 1,34 / 1,17 | 0,116 | 0,3 |
| statique, intensité 0,3, ISM | 1 531 | **0,329** | 0,290 | 0,543 | 1,58 / 1,17 | 0,153 | 0,3 |
| statique, ISM | 3 004 | 0,386 | 0,341 | 0,643 | 1,62 / 1,20 | 0,198 | — |
| personnage, ISM | 2 998 | 0,416 | 0,378 | 0,677 | 1,77 / 1,25 | 0,201 | 0,8 |
| rebord, Niagara | 812 | 0,194 | 0,157 | 0,437 | 1,51 / 1,29 | 0,214 | 0,3 |
| statique, intensité 0,3, Niagara | 1 526 | 0,299 | 0,263 | 0,503 | 1,63 / 1,26 | 0,234 | 0,3 |
| personnage, Niagara | 3 003 | 0,460 | 0,421 | 0,696 | 1,84 / 1,33 | 0,238 | 0,8 |

- Le budget GPU des gouttes, 0,5 ms en 1440p, est tenu partout.
- Le budget squelettique, 0,8 ms, est tenu avec deux fois plus de gouttes que prévu.
- Le budget statique de 0,3 ms pour 1 500 gouttes est dépassé de 10 % en moyenne avec le rendu ISM. La médiane est
  dans le budget. Le dépassement vient de l'API ISM du moteur (détails dans `docs/JOURNAL.md`, jalon 3.8). Avec le
  pont Niagara, la même scène tient le budget.

Depuis le jalon 5.6, chaque instance porte 8 flottants de données (forme selon la taille, gel) au lieu de 4. Mesures
du 10 décembre 2026, ISM, `-NoTrace`, sur un poste plus chargé (fil de jeu sans gouttes 1,26 à 1,56 ms au lieu de
1,17 à 1,25) :

| Scène | Gouttes | Composant (moyenne) | Médiane | GPU des gouttes |
| --- | --- | --- | --- | --- |
| rebord | 817 | 0,171 | 0,163 | 0,130 |
| statique, intensité 0,3 | 1 540 | **0,397** | 0,363 | 0,240 |
| personnage (3 passages) | 3 011 à 3 027 | 0,46 à 0,61 | 0,42 à 0,55 | 0,20 à 0,50 |

- Le budget statique de 0,3 ms est maintenant dépassé de 32 % en moyenne et la médiane le dépasse aussi. Le pont
  Niagara (sans forme, voir plus bas) reste la parade.
- Le GPU était partagé pendant ces mesures (temps sans gouttes de 3,0 à 7,0 ms selon le passage) : les coûts GPU du
  personnage sont peu fiables. Le plus élevé atteint le budget de 0,5 ms.

Optimisation du budget du composant (11 décembre 2026, après l'étape 5). Trois changements :

- **Envoi sélectif** : une goutte immobile n'est plus réécrite dans l'ISM. Environ 265 instances réécrites par image sur 1 540 au lieu de toutes.
- **Poses et écriture en parallèle**, avec une attribution des emplacements plus courte (27 µs au lieu de 54 sous trace).
- **Cache des paramètres de matériau** : un paramètre n'est écrit que s'il change.

Mesures du 11 décembre 2026, ISM, `-NoTrace`, 2 000 images par phase. L'ancien chemin (`DropSweat.InstanceParallel=0,DropSweat.UploadTolerance=0`) a été mesuré en alternance dans la même session :

| Scène | Gouttes | Composant (moyenne) | Médiane | Ancien chemin (moyenne) | Budget |
| --- | --- | --- | --- | --- | --- |
| rebord (2 passages) | 825 | 0,172 à 0,194 | 0,158 à 0,186 | 0,235 à 0,237 | 0,3 |
| statique, intensité 0,3 (8 passages) | 1 520 à 1 540 | **0,288 à 0,362** (0,320 en moyenne) | 0,266 à 0,332 (0,294) | 0,409 à 0,426 | 0,3 |
| personnage (2 passages) | 2 990 à 3 000 | 0,570 à 0,634 | 0,542 à 0,585 | 0,629 à 0,680 | 0,8 |

Points à retenir :

- Le composant statique coûte 24 % de moins qu'avec l'ancien chemin.
- Sur ce chemin synchrone, le budget statique de 0,3 ms reste dépassé en moyenne, de 7 % (3 passages sur 8 sont dessous). La médiane est dans le budget. L'évaluation en tâche de fond, plus bas, règle ce point.
- La mise à jour du proxy ISM en fin d'image (`FISMCInstanceDataSceneProxy_Update`, hors du compteur du composant) passe de 110 à 47 µs par image sous trace.
- Sur la surface statique, l'évaluation en jeu (0,15 à 0,19 ms) reste la plus grosse part. Elle est en parallèle, mais pas plus rapide que le test de performance sur un seul fil (0,165 ms, caches chauds).
- Le personnage bouge : 600 gouttes environ sur 3 000 sont épargnées.
- Les captures fixes sont identiques à celles faites avec `DropSweat.UploadTolerance=0` (écart moyen 0,04 sur 255).

Évaluation en tâche de fond (11 décembre 2026, même poste, 2 000 images par phase, `-NoTrace`, 2 passages par ligne).
Le composant compte le temps du fil de jeu : lancement, attente, écriture ISM et poussée Niagara. La tâche tourne hors
du fil de jeu.

| Scène | Gouttes | Composant (moyenne) | Médiane | Tâche de fond | Synchrone (`DropSweat.Async=0`) | Budget |
| --- | --- | --- | --- | --- | --- | --- |
| rebord | 822 | **0,024 à 0,025** | 0,020 à 0,022 | 0,16 à 0,17 | — | 0,3 |
| statique, intensité 0,3 | 1 524 | **0,069 à 0,080** | 0,053 à 0,055 | 0,26 | 0,290 à 0,299 | 0,3 |
| statique | 2 996 | 0,147 à 0,149 | 0,116 à 0,123 | 0,33 | — | — |
| statique, intensité 0,3, Niagara | 1 526 | 0,170 à 0,172 | 0,145 à 0,146 | 0,18 | 0,309 à 0,338 | 0,3 |
| personnage (synchrone) | 2 998 | 0,498 à 0,531 | 0,457 à 0,485 | — | — | 0,8 |

- Le budget statique de 0,3 ms est tenu, avec une marge d'un facteur 4.
- Sous trace, l'attente du fil de jeu est de 7 µs par image : la tâche est finie avant le tick principal.
- Ce qui reste sur le fil de jeu :
  - écriture ISM : 54 µs ;
  - matériaux : 9 µs ;
  - avec Niagara, poussée des paramètres : 0,155 ms.
- Le fil de jeu entier, gouttes affichées moins gouttes cachées, passe d'environ 0,34 à 0,15 ms.
- Les captures en tâche de fond et en synchrone sont identiques (plante, plante givrée, statique : écart moyen au
  plus 0,2 sur 255, mêmes nombres de gouttes).
- Le contrôle Niagara (gouttes et éclaboussures) ne trouve aucun écart.
- Le GPU était partagé pendant ces mesures : les coûts GPU des gouttes vont de 0,10 à 0,81 ms selon le passage et ne
  sont pas exploitables. Les mesures précédentes, plus calmes, donnaient 0,20 à 0,25 ms.

Personnages en tâche de fond (23 décembre 2026, lot 6.5d, banc `-Load`, poste occupé). Composant, moyenne / p95 en ms,
matériaux compris :

| Personnages | Gouttes | Avant | Après |
| --- | --- | --- | --- |
| 1 | 2 991 | 0,58 / 0,80 | 0,49 / 0,65 |
| 2 | 4 522 | 1,04 / 1,38 | 0,64 / 0,86 |
| 10 (4 au niveau 2) | 11 986 | 3,5 / 4,4 | 1,2 / 1,6 |

Matériaux comptés (16 décembre 2026, lot 6.3a). Jusqu'ici, `UpdateMaterials()` tournait hors des compteurs du
composant : **les tableaux précédents n'incluent pas les matériaux**. Le composant compte maintenant évaluation,
instances, matériaux et poussée Niagara. Ressources régénérées après 6.2 (le rebord a perdu sa pluie en trop).
ISM sauf mention, `-NoTrace`, 2 000 images par phase, second passage (le premier était perturbé : fil de rendu de
20 à 40 ms, voir `docs/JOURNAL.md`).

| Scène | Gouttes | Composant (moyenne) | Médiane | p95 | dont matériaux | Fil de jeu (on / off) | GPU des gouttes | Budget |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| rebord | 827 | 0,088 | 0,045 | 0,316 | 0,011 | 1,99 / 1,38 | 0,159 | 0,3 |
| statique, intensité 0,3 | 1 521 | **0,103** | 0,083 | 0,203 | 0,009 | 1,56 / 1,37 | 0,177 | 0,3 |
| statique | 2 999 | 0,207 | 0,188 | 0,433 | 0,009 | 1,65 / 1,28 | 0,236 | — |
| statique, intensité 0,3, Niagara | 1 528 | 0,190 | 0,165 | 0,308 | 0,007 | 1,80 / 1,49 | 0,221 | 0,3 |
| personnage (synchrone) | 2 999 | **0,569** | 0,554 | 0,726 | 0,009 | 2,00 / 1,32 | 0,223 | 0,8 |

- Les matériaux coûtent 7 à 17 µs par image. Ils tournent aussi gouttes cachées (niveau 2) : le composant y coûte
  encore 7 à 30 µs.
- Les budgets du §11 sont tenus : 0,103 ms pour 0,3 en statique, 0,569 ms pour 0,8 sur le personnage. Au premier
  passage, perturbé, le personnage montait à 0,975 ms en moyenne : résultat non retenu.
- Le GPU des gouttes reste sous 0,5 ms partout (0,16 à 0,24 ms).

### Configurations vérifiées (livraison B, 26 décembre 2026)

- **Moteur et cible :** Unreal Engine **5.9.0-61469031**, Windows Win64, DX12 SM6. Paquets autonomes `Development` et
  `Shipping` vérifiés en modes ISM, Niagara gouttes (`NS_DropSweat_Drops`) et Niagara éclaboussures
  (`NS_DropSweat_Splash`) : 43/43 tests d'automatisation, 40 cycles sans fuite (`-Cycles`), retard au squelette
  `0,0000 cm` (`lagFrames` vide sur les 6 témoins), 0 écart Niagara. **Unreal 5.8 : non testé.**
- **Charge mesurée en 2 560 × 1 440** (`unreal/build.ps1 -Load`, 3 paires × 2 000 images, 0/9 passage perturbé) :
  - **Tenus dans les budgets §11 :** 1 personnage (`+0,595 ms` fil de jeu p95, composant `0,576 ms` < 0,8, GPU gouttes
    `+0,174 ms` < 0,5) et 2 personnages (`+0,791 ms`, composant `0,727 ms`, GPU gouttes `+0,228 ms`).
  - **GPU tenu, CPU à disperser ou hors budget au-delà :** 1 et 10 plantes (GPU `+0,139` et `+0,192 ms`, CPU
    indéterminé autour de `+0,26` et `+0,74 ms`) ; 50 plantes (composant `0,701 ms`), 10 personnages (composant
    `1,616 ms`, GPU `+0,600 ms`) et scène mixte à 3 supports (composant `1,969 ms`) dépassent les budgets CPU.
  - **Humidité seule (GPU `nodrops - bare`) :** `+0,096` à `+0,304 ms` selon la scène.
- **Limites connues :**
  - Dans Unreal, la boucle `.dsweat` est rejouée : une accélération imprévue du personnage ne dévie pas les gouttes
    (seul le mode live Web recalcule les trajectoires).
  - Sur une boucle `.dsweat` avec buée dense balayée (`canette`), la quantification 8 bits de `lastPassageTime`
    (pas de `loopDuration / 255`, soit 78,4 ms sur 20 s) fait apparaître par paliers la trace derrière une coulure
    rapide (suivi en étape 7).
  - Dans la copie de Raider (UE 5.9), l'appui/corniche (abri, météo, séchage) et le visage animé (course ZQSD, éclair
    sans point noir) sont vérifiés ; les mains du personnage ne sont pas testées et le vitrage d'origine reste sombre
    sous orage.

## Insérer `MF_DropSweat_Wetness` dans un matériau existant

1. Ouvrir le matériau du support et poser un nœud *Material Function Call* sur `MF_DropSweat_Wetness`.
2. Brancher les entrées avec les valeurs qui allaient jusqu'ici aux sorties du matériau :
   - `BaseColor`, `Roughness` ;
   - `Normal` : la normale **en espace tangent**, comme celle de l'entrée Normal du matériau (laisser vide pour
     une surface plane) ;
   - `UV` : les coordonnées de texture utilisées au bake. Laissée vide, l'entrée lit le canal du bake :
     `lerp(UV0, UV1, DropSweat_UVChannel)`, paramètre réglé par le composant depuis `UDropSweatAsset::UVChannel`
     (étape 4.3) ;
   - `ClearCoat`, `ClearCoatRoughness` : facultatifs (0 et 0,1 par défaut).
3. Brancher les sorties de même nom sur le matériau : `BaseColor`, `Roughness`, `Normal`.
4. Vernis de l'eau : passer le matériau en modèle d'ombrage **Clear Coat** et brancher `ClearCoat` et
   `ClearCoatRoughness`. Sinon, l'humidité se limite à l'assombrissement, à la rugosité et au relief.
5. La sortie `Wet` (0 à 1) sert à d'autres effets (spéculaire, émissif de débogage, etc.).
6. Givre : brancher la sortie `Emissive` (scintillement des facettes) sur l'émissif du matériau.

Paramètres (groupe `DropSweat`) : le composant écrit `DropSweat_WetMap`, `DropSweat_MaskMap` (masque de l'asset, ou
défaut plein), `DropSweat_LoopTime`,
`DropSweat_LoopSeconds`, `DropSweat_DryTime`, `DropSweat_MetersPerUV`, `DropSweat_UVStretchU`
et `DropSweat_UVStretchV` (étirement des UV par axe, 1 = carrées), `DropSweat_UVChannel`, `DropSweat_Intensity` et
`DropSweat_Dryness`. Les réglages de rendu restent dans l'instance de matériau : `DropSweat_Darken` (0,6),
`DropSweat_Porosity` (0,5), `DropSweat_WetRoughness` (0,08), `DropSweat_FilmHeight` (1 = film de 0,2 mm), buée
(`DropSweat_MicroDensity`, `DropSweat_FogScale`, `DropSweat_FogVeil`, `DropSweat_MicroMask`, `DropSweat_RegrowTime` ;
elle est multipliée par `DropSweat_MaskMap`, lu à l'UV du support ; `DropSweat_Condensation` et `DropSweat_FogAge`
viennent du composant), givre (`DropSweat_Frost` et `DropSweat_FrostSeed`, écrits par le composant ; l'entrée
`LocalPosition` de la fonction suppose un maillage statique ou la pose de repos d'un squelettique) et
`DropSweat_WetOverride` (−1 : carte ; 0 à 1 : humidité imposée, pour régler le rendu).

**Matière du support** (lot 6.4b). Un passage laisse deux choses : un film brillant, sec en `DropSweat_DryTime`, et de
l'eau absorbée, qui assombrit et part en `DropSweat_DryTime × DropSweat_Absorb`. Une pierre perd donc son éclat bien avant
de s'éclaircir. Points de départ, les mêmes que `HOST_MATERIALS` côté Three.js :

| Support | `Porosity` | `Darken` | `Absorb` | `FilmCoat` |
| --- | --- | --- | --- | --- |
| défaut (une seule horloge) | 0,5 | 0,6 | 1 | 0,4 |
| pierre calcaire | 0,85 | 0,55 | 4 | 0,15 |
| enduit | 0,9 | 0,6 | 6 | 0,05 |
| peau | 0,1 | 0,8 | 1 | 0,6 |
| feuille cireuse | 0,12 | 0,6 | 1 | 0,4 |

`FilmCoat` est le vernis ajouté par le film : sans effet si la sortie `ClearCoat` n'est pas branchée. L'âge d'un passage est
compté modulo la boucle : au-delà de sa durée, augmenter `Absorb` ne fait que relever le minimum. Pour un support qui ne
sèche jamais tout à fait, utiliser `AbsorbMin`.

## Boue : `MF_DropSweat_Mud`

Brancher la couleur, la rugosité et la normale tangente du support sur `MF_DropSweat_Mud`, puis ses sorties sur
`MF_DropSweat_Wetness` : l'eau mouille alors la boue. L'entrée `Mask` (1 par défaut) reçoit une texture qui dit où la boue
peut tenir. La sortie `Cover` (0 à 1) sert à éteindre le métal ou le vernis du support sous la boue. Aucun composant n'est
nécessaire : le jeu écrit les paramètres dans l'instance de matériau.

| Paramètre | Défaut | Effet |
| --- | --- | --- |
| `DropSweat_Mud` | 0 | part salie, 0 à 1. À 0, le support est rendu tel quel |
| `DropSweat_MudDryness` | 0 | séchage : la boue s'éclaircit ; les couches épaisses se fissurent |
| `DropSweat_MudReach`, `DropSweat_MudGround` | 0, 0 | hauteur où la boue s'arrête au-dessus du sol (dense en bas, vite rare), et hauteur du sol, en mètres, dans le repère du maillage au repos. `Reach` 0 : pas de limite |
| `DropSweat_MudScale` | 0,5 | côté de la carte sur l'objet, en mètres ; 0,5 = taille réelle des taches |
| `DropSweat_MudThickness` | 1 | épaisseur : mince, la boue teinte le support ; épaisse, elle le cache et prend du relief |
| `DropSweat_MudColor` | brun | couleur de la boue sèche ; fraîche, elle est plus sombre et plus saturée |
| `DropSweat_MudUV` | 0 | 1 : projection par l'entrée `UV` et `DropSweat_MetersPerUV`, au lieu des trois axes |

`Mask` et `Normal` entrent dans le calcul de la normale : ne pas y brancher `PixelNormalWS` ni `Fresnel` (Unreal refuse de
compiler) ; prendre `VertexNormalWS`. La couleur et la rugosité n'ont pas cette limite.

La projection suit la pose de repos : la boue ne glisse pas sur un maillage animé. Le relief s'éteint avec la distance.

### Croûte en relief : `M_DropSweat_MudCrust`

Un second maillage, posé sur la semelle, sort de 5 mm environ quand la boue monte. Il change le contour de la chaussure.

1. Écrire la forme : `pnpm mud:crust <chaussure.glb> <croute.glb> [--material n]`. Le glb doit contenir la pose de repos et,
   pour un personnage, ses os.
2. L'importer : `-run=DropSweatBind -Crust=<croute.glb> -Mesh=/Game/…/SK_Croute`. L'import garde les tangentes du fichier (elles portent
   le relief), n'active pas Nanite et pose `M_DropSweat_MudCrust`.
3. L'attacher au modèle : `SetLeaderPoseComponent(<modèle>)` pour un personnage, simple attache sinon.
4. Écrire les mêmes `DropSweat_Mud…` sur la croûte et sur le support.

`DropSweat_MudCrust` (0,005) est l'épaisseur en mètres. Sans boue, la croûte est rentrée sous la surface et ne se voit pas.

## Matériau des gouttes

`M_DropSweat_Drop` est translucide et **couvrant** (opacité 1). Il lit le fond dans la couleur de scène (nœud
SceneColor) à l'UV d'une loupe proportionnelle à la taille apparente de la goutte. Ce fond, assombri au bord
(`DropSweat_RimDark`) et teinté (`DropSweat_Tint`), passe en émissif. Le matériau ajoute l'éclairage spéculaire de
la surface (`Surface ForwardShading`) et une fausse caustique (`DropSweat_Caustic`, direction `DropSweat_LightDir`
écrite par le composant). Il sort la vélocité de translucidité, ce qui évite les traînées TSR.

- Il est dessiné **avant le flou de profondeur** (`Translucency Pass` = Before DOF). Garder ce réglage dans un matériau
  de remplacement qui lit SceneColor : sinon la goutte recouvre la brume plein écran et le flou de son support.

- Il n'utilise pas la réfraction d'Unreal : la passe de distorsion relit la couleur de scène *après* la
  translucidité, et elle déplacerait l'éclairage de la goutte hors de sa silhouette.
- Limite : le fond ne contient que les surfaces opaques (une goutte en vol devant une autre ne la voit pas).
- Reflets : ciel et captures par défaut. Les reflets Lumen de premier plan des translucides (réglage de projet
  `r.Lumen.TranslucencyReflections.FrontLayer.EnableForProject`) les affinent un peu, mais restent facultatifs.
- `DropSweat_Debug` : 1 = bord (rouge) et caustique (vert) ; 2 = UV de lecture du fond ; 3 = fond seul.

## Niagara

Le module `DropSweatNiagara` est facultatif : `DropSweat` n'inclut aucun en-tête Niagara et fonctionne seul (rendu
ISM). Le pont `UDropSweatNiagaraBridge` s'abonne à l'évaluation d'un `UDropSweatComponent` et pousse chaque trame
dans les paramètres `User.*` d'un `UNiagaraComponent`. Trois usages, sans changer l'asset :

1. **Niagara seul** : `bRenderWithInstancedMesh = false` sur le composant DropSweat, un Mesh Renderer Niagara dessine
   les gouttes (exemple : `NS_DropSweat_Drops`).
2. **Hybride** : rendu ISM conservé, Niagara ne consomme que les impacts d'arcs pour des éclaboussures (exemple :
   `NS_DropSweat_Splash`).
3. **Sans Niagara** : le module n'est pas utilisé.

En mode Niagara seul, les gouttes gardent la calotte mise à l'échelle des étapes 1 à 4 : la forme selon la taille et
l'aspect des gouttes gelées (étape 5) lisent les données par instance de l'ISM, que le Mesh Renderer ne fournit pas
(le nœud `DropWPO` ne déforme rien quand le rayon de contact lu vaut 0). Le maintien des gouttes gelées, lui, agit sur
la trame avant le pont : les gouttes figées et cachées le sont aussi dans Niagara.

### Branchement

1. Sur l'acteur qui porte le `UDropSweatComponent`, ajouter un `UNiagaraComponent` (système ci-dessous) et un
   `UDropSweatNiagaraBridge`. Les champs `DropSweat` et `Niagara` du pont désignent les composants ; vides, il prend
   les premiers de l'acteur.
2. `Space` : `World` (défaut) pour des émetteurs en espace monde ; `TargetMesh` pour des émetteurs en espace local,
   le composant Niagara étant alors attaché au maillage support.
3. `bPushDrops`, `bPushImpacts` : ce que le pont écrit. Il ne touche qu'aux paramètres que le système déclare, avec le
   bon type ; les autres sont ignorés sans erreur.
4. `bForceNiagaraTickLast` (défaut vrai) : le système tique en dernier et consomme la trame de l'image courante, sans
   image de retard.

### Contrat des paramètres `User.*`

| Paramètre | Type | Contenu |
| --- | --- | --- |
| `User.DropCount` | `int` | nombre de gouttes de la trame |
| `User.DropPosition` | `Array<Position>` | position de la goutte (centre de la base de la calotte, ou de la sphère) |
| `User.DropRotation` | `Array<Quat>` | orientation du maillage unité |
| `User.DropScale` | `Array<Vector>` | échelle du maillage unité (cm) |
| `User.DropKind` | `Array<int>` | 0 posée (calotte), 1 en vol (sphère) |
| `User.ImpactCount` | `int` | impacts d'arcs de l'image |
| `User.ImpactPosition` | `Array<Position>` | point d'impact |
| `User.ImpactDirection` | `Array<Vector>` | normale unité au point d'impact |
| `User.LightDir` | `Vector` | direction de la lumière du composant DropSweat, normalisée |
| `User.DropPosRadius`, `DropNormalStretch`, `DropDirPend`, `DropMisc` | `Array<Vector4>` | trame brute (`FDropSweatFrame`) |
| `User.ImpactPosRadius`, `ImpactVelocity`, `ImpactNormal` | `Array<Vector4>` | impacts bruts (rayon en w ; rang en w) |
| `User.Intensity`, `User.LoopTime`, `User.Dryness` | `float` | réglages du composant |

Les poses des gouttes (`DropPosition`, `DropRotation`, `DropScale`) sont celles du rendu ISM, calculées par
`UDropSweatComponent::ComputeDropTransform` : un système n'a qu'à les recopier. Les tableaux bruts servent à qui
veut reconstruire la forme lui-même. Positions en cm, dans le repère choisi par `Space`.

### Recette 1 : gouttes dessinées par Niagara (Mesh Renderer sur `SM_DropCap_Lo`)

C'est la construction de `NS_DropSweat_Drops` (`DropSweatNiagaraBuilder.cpp`). Chaque image, l'émetteur fait naître
une particule par goutte, la pose à l'indice de la goutte, puis la tue à l'image suivante.

1. Nouveau système, un émetteur vide. Réglages de l'émetteur : **Sim Target** `CPUSim`, **Local Space** décoché
   (avec `Space = World`), **Interpolated Spawning** à `No Interpolation` (une particule née dans l'image n'est pas
   mise à jour dans cette image, sa pose reste celle de la trame).
2. Paramètres utilisateur : `DropCount` (int), `DropPosition` (Array Position), `DropRotation` (Array Quat),
   `DropScale` (Array Vector, classe *Array Float3*), `DropKind` (Array Int32), `LightDir` (Vector).
3. **Emitter Update** : `Emitter State` (défaut), puis `Spawn Per Frame` avec `Spawn Count` lié à `User.DropCount`.
4. **Particle Spawn** : un module *Set Parameters* sur `Particles.Position`, `Particles.MeshOrientation`,
   `Particles.Scale`, `Particles.VisibilityTag`. Chaque entrée reçoit l'entrée dynamique `Select*FromArray`
   correspondante (`SelectPositionFromArray`, `SelectQuaternionFromArray`, `SelectVectorFromArray`,
   `SelectIntFromArray`) réglée ainsi :
   - `Array Sampling Mode` = `Direct Set` ;
   - le tableau lié au paramètre utilisateur ;
   - `Direct Array Index` = entrée dynamique `Return Exec Index` (indice de la particule dans sa vague de naissance,
     donc indice de la goutte).
5. **Particle Update** : `Kill Particles` avec `Kill Particles` = vrai. Les particules vivent une image ; pas de
   `Particle State`, sans quoi elles s'accumulent.
6. Deux **Mesh Renderers** :
   - calottes : maillage `SM_DropCap_Lo`, matériau `M_DropSweat_Drop`, **Renderer Visibility** 0 ;
   - gouttes en vol : `SM_DropSphere`, `MI_DropSweat_DropFalling`, **Renderer Visibility** 1.

   Dans chacun : *Cast Shadows* décoché, **Material Parameter Bindings** `DropSweat_LightDir` ← `User.LightDir`. Le
   matériau doit avoir l'usage *Niagara Mesh Particles* (c'est le cas des matériaux du plugin).
7. Sur le composant DropSweat : `bRenderWithInstancedMesh = false`. Sur le pont : `NiagaraCapContactAngle` = angle de
   contact de la calotte du Mesh Renderer (90 pour `SM_DropCap_Lo`, `SM_DropCap_Hi`).

Vérification (`build.ps1 -Shots -Niagara drops`) : à chaque image, particules et poses ISM sont comparées par indice.
Sur 256 images (jusqu'à 836 gouttes) : nombre identique à chaque image, étiquettes justes, écart de position 5e-7 cm,
d'échelle 6e-8, de rotation 0,03° (quaternions en flottants simples) ; poussée 0,2 ms au plus.

Différences de rendu avec l'ISM :

- **Calotte** : le rendu ISM dessine une calotte construite à l'angle de contact de l'asset (6 × 16), alors que la
  recette dessine `SM_DropCap_Lo`, demi-sphère aplatie par l'échelle : profil et normales diffèrent, le bord est moins
  sombre. Pour un rendu identique, générer une calotte à l'angle de contact de l'asset
  (`DropSweatContent::BuildCapMesh`) et régler `NiagaraCapContactAngle` sur cet angle. Mesure : avec la même
  calotte des deux côtés (`-DropSweatCapLo` en mode capture), l'écart d'image ISM / Niagara tombe de 8 357 à 1 519
  pixels sur 1 024 000 (deux captures ISM successives : 11).
- **Ordre de dessin** : là où des gouttes translucides se chevauchent (dessus du rebord), l'ordre diffère de celui
  des instances ISM.
- **Vecteurs de mouvement** : une particule recréée à chaque image n'a pas de position précédente ; la goutte qui
  glisse sort une vélocité nulle (traînée TSR possible sur une goutte rapide). Le rendu ISM n'a pas cette limite.

### Recette 2 : éclaboussures sur `User.Impact*` (mode hybride)

C'est la construction de `NS_DropSweat_Splash` : six gouttelettes par impact, lancées dans un cône autour de la
normale, soumises à la gravité, mortes en 0,25 à 0,5 s.

1. Nouveau système, un émetteur vide, mêmes réglages qu'à la recette 1 (CPU, espace monde, pas d'interpolation).
2. Paramètres utilisateur : `ImpactCount` (int), `ImpactPosition` (Array Position), `ImpactDirection` (Array Vector),
   `LightDir` (Vector).
3. **Emitter Update** : `Emitter State`, puis `Spawn Per Frame` avec `Spawn Count` = entrée dynamique `Multiply_Int`
   (`A` lié à `User.ImpactCount`, `B` = 6).
4. **Particle Spawn** :
   - *Set Parameters* : `Particles.Position` = `SelectPositionFromArray` (`Direct Set`, `Position Array` lié à
     `User.ImpactPosition`, `Direct Array Index` = `Divide_Int` (`A` = `Return Exec Index`, `B` = 6)) : la
     gouttelette k appartient à l'impact k / 6 ;
   - `Particles.Lifetime` = `UniformRangedFloat` (0,25 à 0,5) ; `Particles.Scale` = (0,05, 0,05, 0,05) (sphère
     unité : gouttelettes de 0,5 mm) ;
   - `Add Velocity in Cone` : `Cone Axis` = `SelectVectorFromArray` (mêmes réglages, tableau `User.ImpactDirection`),
     `Cone Angle` = 50 (le module le traite comme l'ouverture totale : 24,8° au plus de la normale mesurés sur 30
     gouttelettes), `Velocity Strength` = `UniformRangedFloat`
     (40 à 110 cm/s).
5. **Particle Update** : `Particle State`, `Gravity Force`, `Solve Forces and Velocity`.
6. Un Mesh Renderer : `SM_DropSphere`, `MI_DropSweat_DropFalling`, liaison `DropSweat_LightDir` ← `User.LightDir`.
7. Pont : `bPushDrops` peut rester vrai (le système ne déclare pas les paramètres de gouttes, rien n'est écrit) ;
   rendu ISM conservé.

Vérification (`build.ps1 -Shots -Niagara splash`, lecture de 6 s) : 5 impacts, 30 gouttelettes nées (six par impact
à chaque image), sur le point d'impact à 3e-7 cm, à 24,8° au plus de la normale, vitesses de 42 à 104 cm/s. Limites :
pas de collision des gouttelettes (elles traversent le support), pas de trace d'humidité à leur arrivée.

### Contenu généré

Les deux systèmes sont produits par le commandlet comme les matériaux (`DropSweatNiagaraBuilder.cpp`), par les API
d'édition de pile de `NiagaraEditor` (`AddScriptModuleToStack`, `SetLinkedParameterValueForFunctionInput`,
`SetDynamicInputForFunctionInput`, broches de surcharge), puis compilés et vérifiés : 4/4 scripts VM valides, sans
erreur ni avertissement. `-run=DropSweatBuild -NiagaraInputs` liste les entrées de chaque module et les valeurs
écrites. Le test `DropSweat.Niagara.Assets` relit les deux systèmes : scripts compilés, paramètres du contrat
déclarés, poses poussées identiques à `ComputeDropTransform`.
