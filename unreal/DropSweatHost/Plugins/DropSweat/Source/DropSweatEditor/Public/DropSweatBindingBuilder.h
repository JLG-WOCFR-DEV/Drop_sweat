// Construction de la liaison (PLAN §8.4) : la conversion de repère est cherchée, jamais supposée.
#pragma once

#include "CoreMinimal.h"
#include "DropSweatEvaluator.h"

class UDropSweatAsset;
class UDropSweatBinding;

/** Sommets d'un maillage Unreal (LOD 0, pose de référence) : position (unités Unreal) et UV du canal choisi. */
struct DROPSWEATEDITOR_API FDropSweatMeshSample
{
	TArray<FVector3f> Positions;
	/** UV de chaque sommet (plusieurs le long des coutures) */
	TArray<TArray<FVector2f, TInlineAllocator<2>>> UVs;
	/** canaux d'UV de la description du maillage */
	int32 UVChannels = 0;
	/** identifiant du sommet dans la description du maillage */
	TArray<int32> VertexIds;
	/** maillage squelettique : 4 os les plus lourds de chaque sommet et leurs poids, lus dans le tampon de rendu du LOD 0
	 *  (poids quantifiés, ceux du moteur) ou à défaut dans la description (renormalisés) ; vides pour un statique */
	TArray<FIntVector4> Bones;
	TArray<FVector4f> Weights;
	/** os du squelette de référence (0 pour un maillage statique) */
	int32 NumBones = 0;
	/** sommets dont les poids viennent du tampon de rendu, et ceux restés sur les poids de la description */
	int32 RenderWeightHits = 0;
	int32 RenderWeightMisses = 0;
};

struct DROPSWEATEDITOR_API FDropSweatSpaceMatch
{
	FDropSweatSpace Space;
	/** distance au sommet le plus proche, sur l'échantillon (unités Unreal) */
	double MaxResidual = 0;
	double MeanResidual = 0;
	/** écart moyen d'UV au sommet le plus proche (départage les maillages symétriques), −1 sans UV */
	double UVMismatch = -1;
	/** candidats de même résidu que la solution retenue (symétries du maillage) */
	int32 Ties = 0;
	/** Build, maillage squelettique : sommets du maillage aux poids du tampon de rendu / de la description */
	int32 RenderWeights = 0;
	int32 DescriptionWeights = 0;
};

namespace DropSweatBindingBuilder
{
	/** Les 96 candidats : 6 permutations × 8 signes × échelles 1 et 100. */
	DROPSWEATEDITOR_API TArray<FDropSweatSpace> Candidates();

	/**
	 * Cherche la conversion du proxy (m) vers le maillage : sur `Samples` sommets du proxy, distance au sommet du
	 * maillage le plus proche ; parmi les candidats au résidu maximal ≤ `Tolerance`, le plus petit écart d'UV.
	 * `ProxyUVs` (UV par sommet du proxy, facultatif) vient du bloc PXUV.
	 */
	DROPSWEATEDITOR_API bool FindSpace(TConstArrayView<FVector3f> Proxy, TConstArrayView<TArray<FVector2f, TInlineAllocator<2>>> ProxyUVs,
		const FDropSweatMeshSample& Mesh, double Tolerance, FDropSweatSpaceMatch& Out, int32 Samples = 500);

	/** UV par sommet du proxy à partir des UV par coin (PXUV). */
	DROPSWEATEDITOR_API void ProxyVertexUVs(const FDropSweatFile& File, TArray<TArray<FVector2f, TInlineAllocator<2>>>& Out);

	/** Sommets d'un UStaticMesh (description du LOD 0 × échelle de build) ou d'un USkeletalMesh (description du LOD 0,
	 *  pose de référence, avec les os et poids de chaque sommet). */
	DROPSWEATEDITOR_API bool SampleMesh(UObject* Mesh, int32 UVChannel, FDropSweatMeshSample& Out, FString& OutError);

	/**
	 * Liaison complète : recherche du repère (tolérance 0,05 cm, soit 0,5 mm), puis sommet du maillage le plus proche
	 * de chaque sommet du proxy. Échec explicite si le maillage n'est pas celui du bake.
	 */
	DROPSWEATEDITOR_API bool Build(UDropSweatAsset* Asset, UObject* Mesh, UDropSweatBinding* Binding, FString& OutError, FDropSweatSpaceMatch* OutMatch = nullptr);
}
