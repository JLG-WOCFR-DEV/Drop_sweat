// Liaison entre un UDropSweatAsset et un maillage Unreal (PLAN §8.2, §8.4) : conversion de repère trouvée par
// recherche (permutation signée des axes × échelle), résidu, et sommet du maillage le plus proche de chaque sommet
// du proxy (os et poids recopiés de ce sommet pour un maillage squelettique, jalon 3.6).
#pragma once

#include "CoreMinimal.h"
#include "Engine/DataAsset.h"
#include "DropSweatEvaluator.h"
#include "DropSweatBinding.generated.h"

class UDropSweatAsset;

UCLASS(BlueprintType)
class DROPSWEAT_API UDropSweatBinding : public UDataAsset
{
	GENERATED_BODY()

public:
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "DropSweat")
	TObjectPtr<UDropSweatAsset> Asset;

	/** maillage lié (UStaticMesh ou USkeletalMesh) */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "DropSweat")
	TSoftObjectPtr<UObject> Mesh;

	/** axe du fichier lu pour chaque axe Unreal (0 = x, 1 = y, 2 = z) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Repère")
	FIntVector AxisMap = FIntVector(0, 1, 2);

	/** signe appliqué à chaque axe Unreal (±1) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Repère")
	FVector SignMap = FVector(1, 1, 1);

	/** unités Unreal par mètre du fichier (1 ou 100) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Repère")
	float Scale = 100.f;

	/** distance maximale (cm) entre un sommet du proxy converti et le sommet du maillage le plus proche */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Repère")
	float MaxResidualCm = 0.f;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Repère")
	float MeanResidualCm = 0.f;

	/** pour chaque sommet du proxy, sommet du maillage le plus proche (LOD 0, pose de référence) */
	UPROPERTY()
	TArray<int32> ProxyToMeshVertex;

	/** maillage squelettique : jusqu'à 4 os par sommet du proxy (indices du squelette de référence du maillage) */
	UPROPERTY()
	TArray<FIntVector4> ProxyBones;

	/** poids associés, normalisés (somme 1) */
	UPROPERTY()
	TArray<FVector4f> ProxyWeights;

	/** nombre d'os du squelette de référence au moment de la liaison (0 pour un maillage statique) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Squelette")
	int32 SkinBoneCount = 0;

	bool IsSkinned() const { return SkinBoneCount > 0 && ProxyBones.Num() == ProxyWeights.Num() && ProxyBones.Num() > 0; }

	FDropSweatSpace GetSpace() const
	{
		FDropSweatSpace S;
		S.Axis = FIntVector3(AxisMap.X, AxisMap.Y, AxisMap.Z);
		S.Sign = FVector3f(SignMap);
		S.Scale = Scale;
		return S;
	}

	void SetSpace(const FDropSweatSpace& S)
	{
		AxisMap = FIntVector(S.Axis.X, S.Axis.Y, S.Axis.Z);
		SignMap = FVector(S.Sign);
		Scale = float(S.Scale);
	}
};
