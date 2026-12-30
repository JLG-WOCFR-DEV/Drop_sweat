# Raccord de DropSweat dans Raider (lot 6.3c)

Code écrit pour l'essai dans une copie de Raider (`unreal/target/Raider`, jamais versionnée), gardé ici pour référence.
Rien d'autre du projet Raider n'est copié dans ce dépôt.

## Fichiers

- `RaiderDropSweat.h`, `RaiderDropSweat.cpp` : à poser dans `Project/Source/KergDemo/`. Ajouter dans
  `KergDemo.Build.cs` : `PublicDependencyModuleNames.Add("DropSweat");` et copier le plugin dans `Project/Plugins/DropSweat`
  (sans `Binaries` ni `Intermediate`), puis recompiler `KergDemoEditor`.

## Ce qu'ils font

- `URaiderDropSweatWeather` (composant) pilote les `UDropSweatComponent` de son acteur depuis `AV17Weather` :
  `Intensity = Rain × RainToIntensity`, gardée tant que la surface sèche (6.4b) ; `Dryness` monte en `DryUnderShelterSeconds` (6 s) sous abri, en
  `DryAfterRainSeconds` (30 s) quand la pluie passe sous `RainThreshold`, et redescend en `WetSeconds` (1,5 s).
  L'abri est `AV17Weather::IsSheltered`, interrogé toutes les 0,5 s au-dessus des bornes du support, décalé de
  `ShelterProbeOffset`. Au premier relevé, un support sous abri est sec d'emblée ; ensuite, une pluie qui forcit ne le
  remouille pas (6.9c).
- `URaiderDropSweatWeather::AddDropsTo(Mesh, Asset, Binding, bRain)` pose des gouttes sur un maillage déjà dans le monde
  (le visage `Face` de `BP_Spring_PlayableVisual`) et le raccord sur son acteur. `bRain` faux (sueur) : la météo ne touche
  pas à ces gouttes, le jeu règle leur `Intensity`. Un même acteur peut porter sueur et pluie. `bFollowRain` coupe la
  météo pour tout l'acteur ; `AddDropsTo` ne le modifie pas.
- `URaiderMudWeather` (lot 7.6c) règle la boue d'un maillage dont un matériau contient `MF_DropSweat_Mud`. À ajouter à l'acteur
  dans l'éditeur, ou en jeu par `AddMudTo(Mesh)`. Aucune goutte n'est nécessaire.
  - La pluie sur un sol mouillé (`State().Rain × GroundWetness`) salit peu à peu : `SplashSeconds` (240 s), jusqu'à `MaxMud` (0,8).
  - Au-dessus de `WashRain` (0,75), elle lave plus qu'elle ne salit : `WashSeconds` (60 s). Préréglages de Raider : la bruine
    (0,25) et la pluie (0,70) salissent, l'orage (1) lave et laisse environ un cinquième de `MaxMud`.
  - Sans pluie ou sous abri, la boue garde sa surface, sèche et se fissure : `DrySeconds` (240 s). La pluie la remouille en 8 s.
  - `ReachCm` (50) est la hauteur des éclaboussures au-dessus du bas du maillage, plus `GroundOffsetCm`.
  - `Mud` et `Dryness` peuvent être écrits par le jeu, pour un objet déjà sale ou nettoyé.
  - `kerg.Weather.TimeScale` accélère la boue comme le sol. L'abri suit la même règle que les gouttes (`ShelterProbeOffset`).
- `URaiderMudWeather::AddMudToVisit(ADemoVisit*)` (lot 7.6d) salit le personnage : chaussures, collants et bas de la robe.
  Dans `ADemoVisit`, après `Ready=true;` : `URaiderMudWeather::AddMudToVisit(this);`. Les matériaux de la tenue
  doivent d'abord recevoir la boue (voir « Boue de la tenue » plus bas).
  - Marcher sur un sol trempé salit en `StepSeconds` (90 s à 150 cm/s), courir plus vite, la boue de la terrasse en
    `MudWalkSeconds` (15 s). Dans l'eau, `WaterSeconds` (5 s) lave. À l'abri, rien ne salit et la boue sèche.
  - Les éclaboussures montent à 1 m (`ReachCm`), denses aux pieds et vite rares : l'ourlet est à 53 cm du sol.
- `ARaiderDropSweatSupport::SpawnSupport(…)` pose un porteur : maillage statique sans collision ni ombre, gouttes, raccord.
  Matériau nul : porteur invisible (gouttes seules) ; sinon porteur visible (film d'eau translucide de l'essai).
- `DescribeDrops` et `SetDropsVisible` servent aux relevés et aux captures « avec / sans ».

## À savoir avant de s'en servir

- **Abri des façades.** `IsSheltered` trace 30 m à la verticale. Devant la fenêtre F32, le tracé touche le cadre du
  vantail (0 cm), le porche (30 cm), puis l'avant-toit à 5,5 m (60 cm) ; le ciel n'est libre qu'à 110 cm devant la vitre
  et 60 cm devant l'appui. Sans `ShelterProbeOffset`, toute façade sous l'avant-toit sèche aussitôt.
- **Fin de la pluie.** Jusqu'à 6.4b, `Intensity` suivait la pluie du moment et effaçait tout d'un coup. La force de la
  dernière pluie est maintenant gardée pendant `DryAfterRainSeconds` : gouttes et film partent, puis la teinte.
- **Pierre.** `tools/raider-trial/materiau_pierre.py` duplique le matériau de façade et y insère `MF_DropSweat_Wetness` :
  c'est le modèle à suivre pour un vrai support, à la place du film translucide.
- **Boue (7.6c).** `tools/raider-trial/materiau_boue.py` montre l'insertion : `MF_DropSweat_Mud` entre la fin du matériau et ses
  sorties, avant `MF_DropSweat_Wetness` s'il est là. Ne pas l'ajouter au matériau de façade commun : les mêmes morceaux portent
  les murs intérieurs, qui se saliraient aussi. Prendre un maillage à part au pied du mur, ou brancher `Mask`. Découpe de l'essai :
  `pnpm bake-cli:cut K57_chunk_0640.glb pied-mur.glb --prim=3 --box-ue=-1250,464,0,1250,466,90`, puis `BOUE_GLB` = ce fichier.
- **Boue de la tenue (7.6d).** `tools/raider-trial/materiau_tenue.py` insère `MF_DropSweat_Mud` à la fin des cinq matériaux
  `/Game/RaiderHumidite_v13/W13_M_Spring_*` (`Lace`, `Mint`, `Ribbon`, `SoftBlackLeather`, `Tights`). Éditeur fermé, projet
  sauvegardé, même commande que `materiau_sol.py` ci-dessous, sans `SOL_INSTALLER`. Il s'arrête sans rien changer si un
  fichier manque ou s'il a déjà été lancé. Pour revenir en arrière : remettre les cinq fichiers sauvegardés.
- **Ne pas modifier un composant du personnage dans l'éditeur pendant le jeu.** Le panneau Détails ou `set_editor_property` en
  Python relance la construction de `BP_Spring_PlayableVisual` : ses composants sont détruits puis refaits, mais `ADemoVisit`
  garde les anciens (`Body`, `Cloth`). Le jeu tombe à 4 images par seconde, puis s'arrête dans `HandleMud` (`V7Mud.cpp:50`).
  En C++ et en Blueprint, l'écriture directe (`Mud=.1f`) est sans danger. Un jeu compilé n'a pas ce mécanisme. En Python :
  `set_editor_property(nom, valeur, unreal.PropertyAccessChangeNotifyMode.NEVER)`.
- **Tissu de la robe plus rapide (7.6h).** Dans `DemoVisit.cpp`, après `It->SetIntPropertyValue("MaxNumIterations",-1,6);`, ajouter
  `It->SetIntPropertyValue("UseCCD",-1,0);`. La collision continue force un calcul lent, sommet par sommet. Sans elle, le jeu
  attend le tissu environ 4 ms de moins par image quand le processeur est chargé. La robe ne touche que des capsules : aucune jambe ne la traverse en course,
  même à 20 images par seconde. À regarder en jeu : cheval, escalade, nage, glissade (non essayés).
- **Robe simulée plus légère (7.6i, au choix).** `tools/raider-trial/robe_legere.py` écrit `/Game/DropSweatEssai/CA_Robe_72` : 2 664
  sommets simulés au lieu de 4 704. Le maillage affiché et la robe d'origine ne changent pas. Éditeur fermé, même commande que
  `materiau_sol.py`, avec `-NullRHI`. Puis dans `DemoVisit.cpp`, avant `if(auto It=Cloth->GetClothOutfitInteractor())` :
  `if(auto* Light=LoadObject<UChaosClothAssetBase>(nullptr,TEXT("/Game/DropSweatEssai/CA_Robe_72.CA_Robe_72"),nullptr,LOAD_NoWarn|LOAD_Quiet))Cloth->SetAsset(Light);`
  et `#include "ChaosClothAsset/ClothAssetBase.h"`. Sans le fichier, la robe d'origine reste. Pour un jeu compilé, ajouter le dossier
  aux dossiers à inclure (chargement par nom). Le gain se voit quand le processeur est chargé : sur un PC calme, la carte graphique limite déjà.
  `ROBE_COLONNES=64` écrit une robe encore plus légère (2 112 sommets) : mettre alors `CA_Robe_64` dans la ligne C++.
- **Croûte des semelles (7.6f).** Relief de terre autour des chaussures. `AddMudToVisit` prend le maillage
  `/Game/DropSweatEssai/SK_Croute` s'il existe, ou celui donné en second argument ; sans lui, la boue reste à plat.
  Copier l'asset dans le vrai projet, ou l'écrire de nouveau : exporter `SK_Spring_Outfit_Fitted` en glb (`exporter.ps1`),
  `pnpm mud:crust tenue.glb croute.glb --material 4`, puis `croute.ps1 -Glb croute.glb` (il vise la copie de Raider). La
  croûte suit la pose de la tenue. Si la tenue change, l'écrire de nouveau.
- **Façade mouillée (6.4g).** Raider assombrit déjà pierre et enduit avec l'humidité du sol, mais peu. Pour que cela se
  voie à 3,5 m : ouvrir `/Game/RaiderV17/Meteo/ExteriorWetness/M_Exterieur_BandesPierre_R1_Wet`, nœud « Base color wet
  scale », entrée `B` : remplacer 0,80 par 0,70, puis enregistrer. Les 5 instances et les 171 emplacements suivent. Reporter
  aussi la valeur dans `COLOR_SCALE` de `Tools/FluidWeather/build_raider_wet_materials.py`, dont le contrôle refuse sinon le
  matériau modifié. Un support DropSweat dont le matériau vient de cette façade suit la même teinte : laisser `AbsorbMin`
  à 0, sinon il devient plus sombre que le mur.
- **Sol mouillé (6.4h).** `tools/raider-trial/materiau_sol.py` installe d'un coup le sol et la teinte de façade ci-dessus,
  sans toucher au niveau ni aux acteurs. Éditeur fermé, projet sauvegardé, dans PowerShell :

  ```powershell
  $env:SOL_INSTALLER = '1'
  & '<moteur>\Engine\Binaries\Win64\UnrealEditor-Cmd.exe' '<projet>\KergDemo.uproject' -run=pythonscript `
    "-script=<Drop_sweat>\tools\raider-trial\materiau_sol.py" -unattended -AllowCommandletRendering
  Remove-Item Env:SOL_INSTALLER
  ```

  Le script s'arrête sans rien changer si un fichier manque ou s'il a déjà été lancé. Il modifie 6 fichiers :
  `Gravier_reference_PCRS_008`, `Gravier_reference_PCRS_011`, `Cour_terre_001`, `Terrasse_blanche` (dossier `Kerguehennec_v57`),
  `M_Chemin_Gravier` et `M_Exterieur_BandesPierre_R1_Wet`. Il crée 3 matériaux dans `/Game/RaiderV17/Meteo/SolMouille`.
  Pour revenir en arrière : remettre les 6 fichiers sauvegardés et supprimer ce dossier. Réglage ensuite dans chaque
  instance : `GroundTint` et `GroundRough`.
- **Vitrages.** Les vitres de Raider sont des plans à une face tournés vers l'intérieur, en matériau opaque (invisibles
  depuis la cour). Un bake du vitrage pose les gouttes côté intérieur : retourner le porteur (échelle Y −1, le plan
  étant à y = 0 dans le repère du vantail).
- **Porteur invisible.** Le moteur ne le dessine jamais, donc `SetCarrierMaterial` coupe `bPauseWhenNotRendered` : sinon ses
  gouttes se figent après 0,5 s. Elles sont donc évaluées même hors champ. Pour l'appui, 6 000 gouttes au niveau 0, caméra
  tournée : 0,20 ms de fil de jeu et 0,44 ms de tâche de fond à chaque image. Au loin, le niveau 2 n'évalue rien. Pour
  éviter ce coût, donner un matériau au porteur.
- **Exports glTF.** `GLTFExporter` écrit `(x, z, y) / 100` ; l'import Interchange rend les coordonnées de l'asset
  d'origine, d'où un porteur posé à la transformation de l'acteur d'origine, sans correction.
