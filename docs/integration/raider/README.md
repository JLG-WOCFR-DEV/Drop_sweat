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
