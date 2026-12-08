// Systèmes Niagara d'exemple (PLAN §8.3, jalon 3.7), générés par -run=DropSweatBuild avec l'API de pile de
// l'éditeur Niagara : ils sont la recette du README, construite pas à pas comme on le ferait à la main.
//   NS_DropSweat_Drops  : mode Niagara seul, une particule par goutte et par image, posée par les tableaux natifs
//                         User.DropPosition / DropRotation / DropScale / DropKind du pont ;
//   NS_DropSweat_Splash : mode hybride, gouttelettes projetées aux points d'impact (User.ImpactPosition / Direction).
#pragma once

#include "CoreMinimal.h"
#include "DropSweatContentBuilder.h"

class UMaterialInterface;
class UNiagaraSystem;
class UStaticMesh;

namespace DropSweatNiagaraContent
{
	struct FDropMeshes
	{
		UStaticMesh* Cap = nullptr;
		UStaticMesh* Sphere = nullptr;
		UMaterialInterface* CapMaterial = nullptr;
		UMaterialInterface* SphereMaterial = nullptr;
	};

	/** journal des entrées de chaque module ou entrée dynamique posé (-NiagaraInputs) */
	inline bool bListInputs = false;

	/** Gouttelettes d'éclaboussure par impact. */
	inline constexpr int32 SplashPerImpact = 6;

	UNiagaraSystem* BuildDropsSystem(const FString& Path, const FDropMeshes& Meshes, DropSweatContent::FReport& Report);
	UNiagaraSystem* BuildSplashSystem(const FString& Path, const FDropMeshes& Meshes, DropSweatContent::FReport& Report);
}
