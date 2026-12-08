#include "DropSweatBindingBuilder.h"

#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "Engine/StaticMesh.h"
#include "MeshDescription.h"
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
	if (!SampleMesh(Mesh, 0, Sample, OutError)) return false;
	TArray<TArray<FVector2f, TInlineAllocator<2>>> ProxyUVs;
	ProxyVertexUVs(File, ProxyUVs);

	constexpr double TolCm = 0.05; // 0,5 mm (en unités Unreal, cm ; l'échelle 1 n'est retenue que si elle colle aussi)
	FDropSweatSpaceMatch Match;
	if (!FindSpace(File.Positions, ProxyUVs, Sample, TolCm, Match))
	{
		OutError = FString::Printf(TEXT("aucune conversion de repère ne fait coïncider le proxy et le maillage (meilleur résidu %.3f cm > %.2f cm) : maillage différent de celui du bake ?"),
			Match.MaxResidual, TolCm);
		if (OutMatch) *OutMatch = Match;
		return false;
	}
	// sommet le plus proche de chaque sommet du proxy (recherche exacte)
	const FGrid Grid(Sample.Positions);
	Binding->ProxyToMeshVertex.SetNumUninitialized(File.NumVerts());
	double Max = 0, Sum = 0;
	for (int32 I = 0; I < File.NumVerts(); ++I)
	{
		const FVector3f& P = File.Positions[I];
		double D;
		const int32 J = Grid.Nearest(Match.Space.Point(P.X, P.Y, P.Z), D, 1 << 20);
		Binding->ProxyToMeshVertex[I] = J >= 0 ? Sample.VertexIds[J] : INDEX_NONE;
		Max = FMath::Max(Max, D);
		Sum += D;
	}
	Binding->Asset = Asset;
	Binding->Mesh = Mesh;
	Binding->SetSpace(Match.Space);
	Binding->MaxResidualCm = float(Max);
	Binding->MeanResidualCm = float(Sum / FMath::Max(1, File.NumVerts()));
	Binding->MarkPackageDirty();
	if (OutMatch) *OutMatch = Match;
	return true;
}
