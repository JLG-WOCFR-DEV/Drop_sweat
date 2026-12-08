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
| `Materials/M_DropSweat_DemoHost` | exemple de matériau de support utilisant la fonction |
| `Textures/T_DropSweat_Dry` | carte d'humidité nulle, défaut du paramètre `DropSweat_WetMap` |

## Mise en place sur un maillage

1. Importer le `.dsweat` (glisser le fichier dans le Content Browser) : on obtient un `UDropSweatAsset` et sa
   carte d'humidité.
2. Créer la liaison (`UDropSweatBinding`) par `DropSweatBindingBuilder::Build` (module `DropSweatEditor`), comme le
   fait `-run=DropSweatBuild` pour la démonstration. La conversion de repère entre le bake et le maillage importé
   est cherchée automatiquement. Pas encore d'action dans le Content Browser. Sans liaison, le composant suppose la
   conversion glTF d'Interchange, soit (x, z, y) × 100.
3. Ajouter un `UDropSweatComponent` attaché au maillage, et renseigner `Asset` et `Binding`.
4. Rendre le support humide : insérer `MF_DropSweat_Wetness` dans son matériau (ci-dessous). Le composant crée
   lui-même les instances dynamiques des emplacements qui exposent `DropSweat_LoopTime`, et pilote leurs paramètres
   (`bDriveHostMaterials`).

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

## Démonstration

`unreal/build.ps1 -Content` génère `/Game/DropSweatDemo` :

- le rebord sous l'orage (`ledge.glb`, `ledge-storm.dsweat`) ;
- le personnage en sueur : `pnpm character` produit `tools/character/out/character.glb`, capsule à trois os
  balancée en boucle, et `character-sweat.dsweat`, sueur de 60 s ;
- la carte `L_DropSweat_Demo`, qui réunit les deux supports avec leur composant.

`unreal/build.ps1 -Shots [-Scene character|map]` capture ces scènes en jeu. Pour le personnage et la carte, le
journal donne aussi le retard des gouttes au squelette, mesuré après les ticks d'acteurs.

## Insérer `MF_DropSweat_Wetness` dans un matériau existant

1. Ouvrir le matériau du support et poser un nœud *Material Function Call* sur `MF_DropSweat_Wetness`.
2. Brancher les entrées avec les valeurs qui allaient jusqu'ici aux sorties du matériau :
   - `BaseColor`, `Roughness` ;
   - `Normal` : la normale **en espace tangent**, comme celle de l'entrée Normal du matériau (laisser vide pour
     une surface plane) ;
   - `UV` : les coordonnées de texture utilisées au bake (canal 0 si l'entrée reste vide) ;
   - `ClearCoat`, `ClearCoatRoughness` : facultatifs (0 et 0,1 par défaut).
3. Brancher les sorties de même nom sur le matériau : `BaseColor`, `Roughness`, `Normal`.
4. Vernis de l'eau : passer le matériau en modèle d'ombrage **Clear Coat** et brancher `ClearCoat` et
   `ClearCoatRoughness`. Sinon, l'humidité se limite à l'assombrissement, à la rugosité et au relief.
5. La sortie `Wet` (0 à 1) sert à d'autres effets (spéculaire, émissif de débogage, etc.).

Paramètres (groupe `DropSweat`) : le composant écrit `DropSweat_WetMap`, `DropSweat_LoopTime`,
`DropSweat_LoopSeconds`, `DropSweat_DryTime`, `DropSweat_MetersPerUV`, `DropSweat_Intensity` et
`DropSweat_Dryness`. Les réglages de rendu restent dans l'instance de matériau : `DropSweat_Darken` (0,6),
`DropSweat_Porosity` (0,5), `DropSweat_WetRoughness` (0,08), `DropSweat_FilmHeight` (1), micro-condensation
(`DropSweat_MicroDensity`, `DropSweat_MicroRadiusMin`/`Max`, `DropSweat_MicroMask`, `DropSweat_RegrowTime`) et
`DropSweat_WetOverride` (−1 : carte ; 0 à 1 : humidité imposée, pour régler le rendu).

## Matériau des gouttes

`M_DropSweat_Drop` est translucide et **couvrant** (opacité 1). Il lit le fond dans la couleur de scène (nœud
SceneColor) à l'UV d'une loupe proportionnelle à la taille apparente de la goutte. Ce fond, assombri au bord
(`DropSweat_RimDark`) et teinté (`DropSweat_Tint`), passe en émissif. Le matériau ajoute l'éclairage spéculaire de
la surface (`Surface ForwardShading`) et une fausse caustique (`DropSweat_Caustic`, direction `DropSweat_LightDir`
écrite par le composant). Il sort la vélocité de translucidité, ce qui évite les traînées TSR.

- Il n'utilise pas la réfraction d'Unreal : la passe de distorsion relit la couleur de scène *après* la
  translucidité, et elle déplacerait l'éclairage de la goutte hors de sa silhouette.
- Limite : le fond ne contient que les surfaces opaques (une goutte en vol devant une autre ne la voit pas).
- Reflets : ciel et captures par défaut. Les reflets Lumen de premier plan des translucides (réglage de projet
  `r.Lumen.TranslucencyReflections.FrontLayer.EnableForProject`) les affinent un peu, mais restent facultatifs.
- `DropSweat_Debug` : 1 = bord (rouge) et caustique (vert) ; 2 = UV de lecture du fond ; 3 = fond seul.

## Niagara

Recettes (Mesh Renderer sur `SM_DropCap_Lo`, éclaboussures sur `User.Impact*`) : jalon 3.7.
