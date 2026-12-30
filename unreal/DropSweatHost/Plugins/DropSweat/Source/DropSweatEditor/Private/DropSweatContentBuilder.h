// Contenu autonome du plugin (PLAN §8.5), généré par -run=DropSweatBuild : maillages de gouttes, matériaux de goutte,
// fonction d'humidité, matériau hôte d'exemple. Rien n'est fait à la main dans l'éditeur.
#pragma once

#include "CoreMinimal.h"

class UMaterial;
class UMaterialInstanceConstant;
class UMaterialInterface;
class UMaterialFunction;
class UStaticMesh;
class UTexture2D;

namespace DropSweatContent
{
	/** Dossier du contenu du plugin. */
	inline const TCHAR* Root = TEXT("/DropSweat");

	struct FReport
	{
		TArray<FString> Notes;
		TArray<FString> Errors;
		TArray<UObject*> Assets;
	};

	/** Calotte unité (rayon de contact 1) à 90° et sphère unité, comme les construit le composant. */
	UStaticMesh* BuildCapMesh(const FString& Path, int32 Rings, int32 Sectors, double ContactAngleDeg, FReport& Report);
	UStaticMesh* BuildSphereMesh(const FString& Path, int32 Rings, int32 Sectors, FReport& Report);

	/** Texture 1 × 1 nulle (surface sèche) : défaut du paramètre DropSweat_WetMap, même format que les cartes importées. */
	UTexture2D* BuildDryTexture(const FString& Path, FReport& Report);

	/** Texture 1 × 1 pleine (émet partout) : défaut du paramètre DropSweat_MaskMap, même format que les masques importés. */
	UTexture2D* BuildFullMaskTexture(const FString& Path, FReport& Report, uint8 Value = 255);

	/** Goutte translucide couvrante : fond lu dans la couleur de scène à l'UV de la loupe (émissif) + spéculaire. */
	UMaterial* BuildDropMaterial(const FString& Path, bool bCompile, FReport& Report);
	/** Instance du matériau des gouttes pour les gouttes en vol (DropSweat_Falling = 1), pour Niagara. */
	UMaterialInstanceConstant* BuildFallingDropInstance(const FString& Path, UMaterialInterface* Drop, FReport& Report);
	UMaterialFunction* BuildWetnessFunction(const FString& Path, UTexture2D* Dry, UTexture2D* FullMask, UTexture2D* NoFrost, FReport& Report);
	/** Carte de boue (lot 7.6a) lue dans le PNG de `pnpm mud`, et fonction de matériau à placer avant MF_DropSweat_Wetness. */
	UTexture2D* BuildMudTexture(const FString& Path, const FString& Png, FReport& Report);
	UMaterialFunction* BuildMudFunction(const FString& Path, UTexture2D* MudMap, FReport& Report);
	/** Croûte de boue autour d'une semelle (lot 7.6f), pour les maillages écrits par `pnpm mud:crust` */
	UMaterial* BuildMudCrustMaterial(const FString& Path, UMaterialFunction* Mud, bool bCompile, FReport& Report);
	UMaterial* BuildDemoHostMaterial(const FString& Path, UMaterialFunction* Wetness, UMaterialFunction* Mud, bool bCompile, FReport& Report);
	/** Remplit le matériau hôte d'exemple ; bDry (lot 6.3d) : sans MF_DropSweat_Wetness (état « bare » du banc de charge). */
	bool FillDemoHostMaterial(UMaterial* Material, UMaterialFunction* Wetness, UMaterialFunction* Mud, bool bCompile, FReport& Report, bool bDry = false);
	/** Remplit un matériau de feuille à nervures (port de plantColorNode) branché sur MF_DropSweat_Wetness (bDry : sans). */
	bool FillLeafMaterial(UMaterial* Material, UMaterialFunction* Wetness, bool bCompile, FReport& Report, bool bDry = false);

	bool Save(UObject* Asset, FReport& Report);
}
