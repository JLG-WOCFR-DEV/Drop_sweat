#include "DropSweatBindingBuilder.h"

#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "BoneWeights.h"
#include "Rendering/SkeletalMeshLODRenderData.h"
#include "Rendering/SkeletalMeshRenderData.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "MeshDescription.h"
#include "SkeletalMeshAttributes.h"
#include "StaticMeshAttributes.h"

namespace
{
	/** Grille de hachage pour le plus proche voisin, recherche par anneaux de cellules. */
	struct FGrid
	{
		TConstArrayView<FVector3f> P;
		double Cell = 1;
		FVector3d Min;
		TMap<FIntVector, TArray<int32>> Cells;

		FGrid(TConstArrayView<FVector3f> InP) : P(InP)
		{
			FBox3d Box(ForceInit);
			for (const FVector3f& V : P) Box += FVector3d(V);
			Min = Box.Min;
			// environ 4 sommets par cellule occupée sur une surface : arête ~ diagonale / sqrt(N / 4)
			Cell = FMath::Max(Box.GetSize().Size() / FMath::Max(1.0, FMath::Sqrt(P.Num() / 4.0)), 1e-6);
			for (int32 I = 0; I < P.Num(); ++I) Cells.FindOrAdd(Key(FVector3d(P[I]))).Add(I);
		}

		FIntVector Key(const FVector3d& V) const
		{
			const FVector3d R = (V - Min) / Cell;
			return FIntVector(FMath::FloorToInt32(R.X), FMath::FloorToInt32(R.Y), FMath::FloorToInt32(R.Z));
		}

		/** Plus proche sommet ; au-delà de `MaxRings` anneaux, renvoie -1 et Dist = MaxRings × Cell. */
		int32 Nearest(const FVector3d& Q, double& Dist, int32 MaxRings) const
		{
			const FIntVector K = Key(Q);
			int32 Best = -1;
			double BestD2 = TNumericLimits<double>::Max();
			for (int32 R = 0; R <= MaxRings; ++R)
			{
				for (int32 X = -R; X <= R; ++X)
				for (int32 Y = -R; Y <= R; ++Y)
				for (int32 Z = -R; Z <= R; ++Z)
				{
					if (FMath::Max3(FMath::Abs(X), FMath::Abs(Y), FMath::Abs(Z)) != R) continue;
					const TArray<int32>* L = Cells.Find(K + FIntVector(X, Y, Z));
					if (!L) continue;
					for (const int32 I : *L)
					{
						const double D2 = FVector3d::DistSquared(FVector3d(P[I]), Q);
						if (D2 < BestD2) { BestD2 = D2; Best = I; }
					}
				}
				// tout point hors des anneaux parcourus est à plus de R × Cell
				if (Best >= 0 && FMath::Sqrt(BestD2) <= R * Cell) break;
			}
			Dist = Best >= 0 ? FMath::Sqrt(BestD2) : MaxRings * Cell;
			return Best;
		}
	};

	double UVGap(const TArray<FVector2f, TInlineAllocator<2>>& A, const TArray<FVector2f, TInlineAllocator<2>>& B)
	{
		double Best = TNumericLimits<double>::Max();
		for (const FVector2f& U : A) for (const FVector2f& V : B) Best = FMath::Min(Best, double(FVector2f::Distance(U, V)));
		return Best;
	}
}

TArray<FDropSweatSpace> DropSweatBindingBuilder::Candidates()
{
	static const FIntVector3 Perms[6] = { {0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0} };
	TArray<FDropSweatSpace> Out;
	for (const double Scale : { 100.0, 1.0 })
	for (const FIntVector3& P : Perms)
	for (int32 S = 0; S < 8; ++S)
	{
		FDropSweatSpace C;
		C.Axis = P;
		C.Sign = FVector3f((S & 1) ? -1.f : 1.f, (S & 2) ? -1.f : 1.f, (S & 4) ? -1.f : 1.f);
		C.Scale = Scale;
		Out.Add(C);
	}
	return Out;
}

void DropSweatBindingBuilder::ProxyVertexUVs(const FDropSweatFile& File, TArray<TArray<FVector2f, TInlineAllocator<2>>>& Out)
{
	Out.Reset();
	Out.SetNum(File.NumVerts());
	if (File.CornerUV.Num() != File.Indices.Num()) return;
	for (int32 C = 0; C < File.Indices.Num(); ++C) Out[File.Indices[C]].AddUnique(File.CornerUV[C]);
}

bool DropSweatBindingBuilder::FindSpace(TConstArrayView<FVector3f> Proxy, TConstArrayView<TArray<FVector2f, TInlineAllocator<2>>> ProxyUVs,
	const FDropSweatMeshSample& Mesh, double Tolerance, FDropSweatSpaceMatch& Out, int32 Samples)
{
	if (Proxy.IsEmpty() || Mesh.Positions.IsEmpty()) return false;
	const FGrid Grid(Mesh.Positions);
	const int32 Step = FMath::Max(1, Proxy.Num() / FMath::Max(1, Samples));
	const bool bUV = ProxyUVs.Num() == Proxy.Num() && Mesh.UVs.Num() == Mesh.Positions.Num();

	TArray<FDropSweatSpaceMatch> Scores;
	for (const FDropSweatSpace& C : Candidates())
	{
		FDropSweatSpaceMatch M;
		M.Space = C;
		double Sum = 0, UvSum = 0;
		int32 N = 0, UvN = 0;
		for (int32 I = 0; I < Proxy.Num(); I += Step)
		{
			const FVector3d Q = C.Point(Proxy[I].X, Proxy[I].Y, Proxy[I].Z);
			double D;
			const int32 J = Grid.Nearest(Q, D, 2);
			M.MaxResidual = FMath::Max(M.MaxResidual, D);
			Sum += D;
			++N;
			if (bUV && J >= 0 && ProxyUVs[I].Num() && Mesh.UVs[J].Num())
			{
				UvSum += UVGap(ProxyUVs[I], Mesh.UVs[J]);
				++UvN;
			}
			if (M.MaxResidual > Tolerance * 100) break; // candidat écarté : inutile de finir
		}
		M.MeanResidual = Sum / FMath::Max(1, N);
		M.UVMismatch = UvN ? UvSum / UvN : -1;
		Scores.Add(M);
	}
	// meilleurs résidus, puis départage par les UV parmi les candidats sous la tolérance
	Scores.Sort([](const FDropSweatSpaceMatch& A, const FDropSweatSpaceMatch& B) { return A.MaxResidual < B.MaxResidual; });
	const FDropSweatSpaceMatch* Best = &Scores[0];
	int32 Ties = 0;
	for (const FDropSweatSpaceMatch& S : Scores)
	{
		if (S.MaxResidual > Tolerance) break;
		++Ties;
		if (S.UVMismatch >= 0 && (Best->UVMismatch < 0 || S.UVMismatch < Best->UVMismatch - 1e-9)) Best = &S;
	}
	Out = *Best;
	Out.Ties = Ties;
	return Out.MaxResidual <= Tolerance;
}

bool DropSweatBindingBuilder::SampleMesh(UObject* MeshObject, int32 UVChannel, FDropSweatMeshSample& Out, FString& OutError)
{
	Out = FDropSweatMeshSample();
	if (UStaticMesh* SM = Cast<UStaticMesh>(MeshObject))
	{
		const FMeshDescription* MD = SM->GetMeshDescription(0);
		if (!MD)
		{
			OutError = TEXT("UStaticMesh sans description de maillage au LOD 0");
			return false;
		}
		const FVector3f BuildScale = SM->GetNumSourceModels() ? FVector3f(SM->GetSourceModel(0).BuildSettings.BuildScale3D) : FVector3f::OneVector;
		FStaticMeshConstAttributes Attr(*MD);
		TVertexAttributesConstRef<FVector3f> Pos = Attr.GetVertexPositions();
		TVertexInstanceAttributesConstRef<FVector2f> UV = Attr.GetVertexInstanceUVs();
		const bool bUV = UV.IsValid() && UVChannel < UV.GetNumChannels();
		Out.UVChannels = UV.IsValid() ? UV.GetNumChannels() : 0;
		TMap<int32, int32> Compact;
		for (const FVertexID V : MD->Vertices().GetElementIDs())
		{
			Compact.Add(V.GetValue(), Out.Positions.Num());
			Out.Positions.Add(Pos[V] * BuildScale);
			Out.VertexIds.Add(V.GetValue());
			Out.UVs.AddDefaulted();
		}
		if (bUV)
		{
			for (const FVertexInstanceID I : MD->VertexInstances().GetElementIDs())
			{
				const int32 C = Compact[MD->GetVertexInstanceVertex(I).GetValue()];
				Out.UVs[C].AddUnique(UV.Get(I, UVChannel));
			}
		}
		return Out.Positions.Num() > 0;
	}
	if (USkeletalMesh* SK = Cast<USkeletalMesh>(MeshObject))
	{
		const FMeshDescription* MD = SK->GetMeshDescription(0);
		if (!MD)
		{
			OutError = TEXT("USkeletalMesh sans description de maillage au LOD 0");
			return false;
		}
		FSkeletalMeshConstAttributes Attr(*MD);
		TVertexAttributesConstRef<FVector3f> Pos = Attr.GetVertexPositions();
		TVertexInstanceAttributesConstRef<FVector2f> UV = Attr.GetVertexInstanceUVs();
		FSkinWeightsVertexAttributesConstRef Skin = Attr.GetVertexSkinWeights();
		const bool bUV = UV.IsValid() && UVChannel < UV.GetNumChannels();
		Out.UVChannels = UV.IsValid() ? UV.GetNumChannels() : 0;
		Out.NumBones = SK->GetRefSkeleton().GetRawBoneNum();
		TMap<int32, int32> Compact;
		for (const FVertexID V : MD->Vertices().GetElementIDs())
		{
			Compact.Add(V.GetValue(), Out.Positions.Num());
			Out.Positions.Add(Pos[V]);
			Out.VertexIds.Add(V.GetValue());
			Out.UVs.AddDefaulted();
			// 4 influences les plus lourdes, renormalisées (Interchange en importe jusqu'à 8 ou plus)
			TArray<TPair<float, int32>, TInlineAllocator<8>> W;
			for (const UE::AnimationCore::FBoneWeight BW : Skin.Get(V)) W.Emplace(BW.GetWeight(), int32(BW.GetBoneIndex()));
			W.Sort([](const TPair<float, int32>& A, const TPair<float, int32>& B) { return A.Key > B.Key; });
			FIntVector4 Bones(0, 0, 0, 0);
			FVector4f Weights(0, 0, 0, 0);
			float Sum = 0;
			for (int32 K = 0; K < FMath::Min(4, W.Num()); ++K) { Bones[K] = W[K].Value; Weights[K] = W[K].Key; Sum += W[K].Key; }
			if (Sum > 0) Weights /= Sum;
			else Weights.X = 1; // sans poids : os 0 (racine)
			Out.Bones.Add(Bones);
			Out.Weights.Add(Weights);
		}
		// Poids effectivement rendus : le tampon du LOD 0 quantifie les poids (8 bits par défaut, 16 en haute précision) ;
		// les gouttes doivent suivre cette surface-là, pas celle des poids flottants de la description (écart de 0,3 mm
		// mesuré sur une pose marquée du personnage de démonstration).
		const FSkeletalMeshRenderData* Render = SK->GetResourceForRendering();
		const FSkeletalMeshLODRenderData* LOD = Render && Render->LODRenderData.Num() ? &Render->LODRenderData[0] : nullptr;
		const FPositionVertexBuffer* RP = LOD ? &LOD->StaticVertexBuffers.PositionVertexBuffer : nullptr;
		if (LOD && RP->GetNumVertices() > 0 && RP->GetVertexData() && LOD->SkinWeightVertexBuffer.GetNumVertices() == RP->GetNumVertices())
		{
			TArray<FVector3f> RenderPositions;
			TArray<int32> RenderSection;
			RenderPositions.SetNumUninitialized(RP->GetNumVertices());
			RenderSection.Init(INDEX_NONE, RP->GetNumVertices());
			for (uint32 R = 0; R < RP->GetNumVertices(); ++R) RenderPositions[R] = RP->VertexPosition(R);
			for (int32 S = 0; S < LOD->RenderSections.Num(); ++S)
			{
				const FSkelMeshRenderSection& Section = LOD->RenderSections[S];
				for (uint32 K = 0; K < Section.NumVertices; ++K) RenderSection[Section.BaseVertexIndex + K] = S;
			}
			const FGrid RenderGrid(RenderPositions);
			const FSkinWeightVertexBuffer& SW = LOD->SkinWeightVertexBuffer;
			const int32 MaxInf = int32(SW.GetMaxBoneInfluences());
			for (int32 C = 0; C < Out.Positions.Num(); ++C)
			{
				double D;
				const int32 R = RenderGrid.Nearest(FVector3d(Out.Positions[C]), D, 1 << 20);
				if (R < 0 || D > 1e-3 || RenderSection[R] == INDEX_NONE) { ++Out.RenderWeightMisses; continue; }
				const TArray<FBoneIndexType>& BoneMap = LOD->RenderSections[RenderSection[R]].BoneMap;
				TArray<TPair<float, int32>, TInlineAllocator<12>> W;
				for (int32 K = 0; K < MaxInf; ++K)
				{
					const float Wt = float(SW.GetBoneWeight(R, K)) * UE::AnimationCore::InvMaxRawBoneWeightFloat;
					const int32 Local = int32(SW.GetBoneIndex(R, K));
					if (Wt > 0 && BoneMap.IsValidIndex(Local)) W.Emplace(Wt, int32(BoneMap[Local]));
				}
				if (W.IsEmpty()) { ++Out.RenderWeightMisses; continue; }
				W.Sort([](const TPair<float, int32>& A, const TPair<float, int32>& B) { return A.Key > B.Key; });
				FIntVector4 Bones(0, 0, 0, 0);
				FVector4f Weights(0, 0, 0, 0);
				// pas de renormalisation (quatre influences au plus) : même somme que le moteur
				for (int32 K = 0; K < FMath::Min(4, W.Num()); ++K) { Bones[K] = W[K].Value; Weights[K] = W[K].Key; }
				Out.Bones[C] = Bones;
				Out.Weights[C] = Weights;
				++Out.RenderWeightHits;
			}
		}
		if (bUV)
		{
			for (const FVertexInstanceID I : MD->VertexInstances().GetElementIDs())
			{
				const int32 C = Compact[MD->GetVertexInstanceVertex(I).GetValue()];
				Out.UVs[C].AddUnique(UV.Get(I, UVChannel));
			}
		}
		return Out.Positions.Num() > 0;
	}
	OutError = FString::Printf(TEXT("type de maillage non pris en charge : %s"), MeshObject ? *MeshObject->GetClass()->GetName() : TEXT("nul"));
	return false;
}

bool DropSweatBindingBuilder::Build(UDropSweatAsset* Asset, UObject* Mesh, UDropSweatBinding* Binding, FString& OutError, FDropSweatSpaceMatch* OutMatch)
{
	if (!Asset || !Asset->IsValidFile() || !Binding)
	{
		OutError = TEXT("asset .dsweat invalide");
		return false;
	}
	const FDropSweatFile& File = Asset->GetFile();
	FDropSweatMeshSample Sample;
	// UV du canal de la carte (étape 4.3) : départagent les symétries ; le maillage doit porter l'atlas du bake
	const int32 Channel = File.Meta.UVChannel;
	if (!SampleMesh(Mesh, Channel, Sample, OutError))
	{
		OutError = FString::Printf(TEXT("%s : %s"), *GetNameSafe(Mesh), *OutError);
		return false;
	}
	if (Channel > 0 && Sample.UVChannels <= Channel)
	{
		OutError = FString::Printf(TEXT("%s : la carte d'humidité de %s est bakée dans le canal d'UV %d, absent du maillage (%d canal(aux)) : importer le glb exporté avec l'atlas du bake (Studio : « Exporter le glb », bake-cli : --glb-out)"),
			*GetNameSafe(Mesh), *Asset->GetName(), Channel, Sample.UVChannels);
		return false;
	}
	TArray<TArray<FVector2f, TInlineAllocator<2>>> ProxyUVs;
	ProxyVertexUVs(File, ProxyUVs);

	constexpr double TolCm = 0.05; // 0,5 mm (en unités Unreal, cm ; l'échelle 1 n'est retenue que si elle colle aussi)
	FDropSweatSpaceMatch Match;
	if (!FindSpace(File.Positions, ProxyUVs, Sample, TolCm, Match))
	{
		// résidu borné par la recherche du plus proche voisin (deux anneaux de cellules) : c'est un minimum
		OutError = FString::Printf(TEXT("%s : aucune conversion de repère ne le fait coïncider avec le proxy de %s (meilleur résidu d'au moins %.1f mm, tolérance %.1f mm) : ce n'est pas le maillage du bake, ou il a été modifié depuis (décimé, déplacé, remis à l'échelle)"),
			*GetNameSafe(Mesh), *Asset->GetName(), Match.MaxResidual * 10.0, TolCm * 10.0);
		if (OutMatch) *OutMatch = Match;
		return false;
	}
	// sommet le plus proche de chaque sommet du proxy (recherche exacte)
	const FGrid Grid(Sample.Positions);
	const bool bSkinned = Sample.NumBones > 0 && Sample.Bones.Num() == Sample.Positions.Num();
	Binding->ProxyToMeshVertex.SetNumUninitialized(File.NumVerts());
	Binding->ProxyBones.Reset();
	Binding->ProxyWeights.Reset();
	Binding->SkinBoneCount = bSkinned ? Sample.NumBones : 0;
	double Max = 0, Sum = 0;
	for (int32 I = 0; I < File.NumVerts(); ++I)
	{
		const FVector3f& P = File.Positions[I];
		double D;
		const int32 J = Grid.Nearest(Match.Space.Point(P.X, P.Y, P.Z), D, 1 << 20);
		Binding->ProxyToMeshVertex[I] = J >= 0 ? Sample.VertexIds[J] : INDEX_NONE;
		if (bSkinned)
		{
			// os et poids recopiés du sommet le plus proche (PLAN §8.4, comme bindProxyToHost côté Three.js)
			Binding->ProxyBones.Add(J >= 0 ? Sample.Bones[J] : FIntVector4(0, 0, 0, 0));
			Binding->ProxyWeights.Add(J >= 0 ? Sample.Weights[J] : FVector4f(1, 0, 0, 0));
		}
		Max = FMath::Max(Max, D);
		Sum += D;
	}
	Binding->Asset = Asset;
	Binding->Mesh = Mesh;
	Binding->SetSpace(Match.Space);
	Binding->MaxResidualCm = float(Max);
	Binding->MeanResidualCm = float(Sum / FMath::Max(1, File.NumVerts()));
	Binding->MarkPackageDirty();
	Match.RenderWeights = Sample.RenderWeightHits;
	Match.DescriptionWeights = bSkinned ? Sample.Positions.Num() - Sample.RenderWeightHits : 0;
	if (OutMatch) *OutMatch = Match;
	return true;
}
