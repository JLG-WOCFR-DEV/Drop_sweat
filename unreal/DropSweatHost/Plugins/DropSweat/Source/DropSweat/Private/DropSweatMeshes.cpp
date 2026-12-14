#include "DropSweatMeshes.h"

#include "Engine/StaticMesh.h"
#include "MeshDescription.h"
#include "StaticMeshAttributes.h"

namespace
{
	struct FBuilder
	{
		FMeshDescription& MD;
		FStaticMeshAttributes Attr;
		FPolygonGroupID Group;
		TArray<FVertexInstanceID> Instances;

		explicit FBuilder(FMeshDescription& InMD) : MD(InMD), Attr(InMD)
		{
			MD.Empty();
			Attr.Register();
			Attr.GetVertexInstanceUVs().SetNumChannels(1);
			Group = MD.CreatePolygonGroup();
			Attr.GetPolygonGroupMaterialSlotNames()[Group] = TEXT("Drop");
		}

		int32 Vertex(const FVector3f& P, const FVector3f& N, const FVector2f& UV)
		{
			const FVertexID V = MD.CreateVertex();
			Attr.GetVertexPositions()[V] = P;
			const FVertexInstanceID I = MD.CreateVertexInstance(V);
			Attr.GetVertexInstanceNormals()[I] = N;
			Attr.GetVertexInstanceUVs().Set(I, 0, UV);
			return Instances.Add(I);
		}

		/** (A, B, C) dans le sens trigonométrique vu de l'extérieur : Unreal calcule la normale d'un triangle comme
		 *  (c − a) × (b − a), on écrit donc (A, C, B). */
		void Triangle(int32 A, int32 B, int32 C)
		{
			const FVertexInstanceID Corners[3] = { Instances[A], Instances[C], Instances[B] };
			MD.CreateTriangle(Group, MakeArrayView(Corners, 3));
		}
	};
}

double DropSweatMeshes::CapHeight(double ContactAngleDeg)
{
	const double T = FMath::DegreesToRadians(FMath::Clamp(ContactAngleDeg, 5.0, 175.0));
	return (1 - FMath::Cos(T)) / FMath::Sin(T);
}

void DropSweatMeshes::BuildCap(FMeshDescription& Out, int32 Rings, int32 Sectors, double ContactAngleDeg)
{
	FBuilder B(Out);
	const double Theta = FMath::DegreesToRadians(FMath::Clamp(ContactAngleDeg, 5.0, 175.0));
	const double R = 1 / FMath::Sin(Theta);
	Rings = FMath::Max(1, Rings);
	Sectors = FMath::Max(3, Sectors);
	// apex puis anneaux ; colonne Sectors dupliquée pour la couture d'UV
	const int32 Apex = B.Vertex(FVector3f(0, 0, float(R * (1 - FMath::Cos(Theta)))), FVector3f(0, 0, 1), FVector2f(0, 0));
	TArray<int32> Ring;
	for (int32 I = 1; I <= Rings; ++I)
	{
		const double S = double(I) / Rings, Phi = S * Theta;
		const double Rho = R * FMath::Sin(Phi), Z = R * (FMath::Cos(Phi) - FMath::Cos(Theta));
		for (int32 J = 0; J <= Sectors; ++J)
		{
			const double A = 2 * PI * J / Sectors, Ca = FMath::Cos(A), Sa = FMath::Sin(A);
			Ring.Add(B.Vertex(FVector3f(float(Rho * Ca), float(Rho * Sa), float(Z)),
				FVector3f(float(FMath::Sin(Phi) * Ca), float(FMath::Sin(Phi) * Sa), float(FMath::Cos(Phi))),
				FVector2f(float(S), float(double(J) / Sectors))));
		}
	}
	const int32 W = Sectors + 1;
	for (int32 J = 0; J < Sectors; ++J) B.Triangle(Apex, Ring[J], Ring[J + 1]);
	for (int32 I = 0; I + 1 < Rings; ++I)
	{
		for (int32 J = 0; J < Sectors; ++J)
		{
			const int32 A = Ring[I * W + J], A1 = Ring[I * W + J + 1], C = Ring[(I + 1) * W + J], C1 = Ring[(I + 1) * W + J + 1];
			B.Triangle(A, C, C1);
			B.Triangle(A, C1, A1);
		}
	}
}

void DropSweatMeshes::BuildSphere(FMeshDescription& Out, int32 Rings, int32 Sectors)
{
	FBuilder B(Out);
	Rings = FMath::Max(2, Rings);
	Sectors = FMath::Max(3, Sectors);
	TArray<int32> Grid;
	for (int32 I = 0; I <= Rings; ++I)
	{
		const double Phi = PI * I / Rings; // 0 au pôle +Z
		for (int32 J = 0; J <= Sectors; ++J)
		{
			const double A = 2 * PI * J / Sectors;
			const FVector3f N(float(FMath::Sin(Phi) * FMath::Cos(A)), float(FMath::Sin(Phi) * FMath::Sin(A)), float(FMath::Cos(Phi)));
			Grid.Add(B.Vertex(N, N, FVector2f(float(double(I) / Rings), float(double(J) / Sectors))));
		}
	}
	const int32 W = Sectors + 1;
	for (int32 I = 0; I < Rings; ++I)
	{
		for (int32 J = 0; J < Sectors; ++J)
		{
			const int32 A = Grid[I * W + J], A1 = Grid[I * W + J + 1], C = Grid[(I + 1) * W + J], C1 = Grid[(I + 1) * W + J + 1];
			if (I > 0) B.Triangle(A, C, A1);
			if (I + 1 < Rings) B.Triangle(A1, C, C1);
		}
	}
}

UStaticMesh* DropSweatMeshes::CreateStaticMesh(UObject* Outer, FName Name, EObjectFlags Flags, FMeshDescription& Description,
	UMaterialInterface* Material, bool bCommit)
{
	UStaticMesh* Mesh = NewObject<UStaticMesh>(Outer, Name, Flags);
	FStaticMaterial Mat(Material, TEXT("Drop"));
	Mat.UVChannelData = FMeshUVChannelInfo(1.f);
	Mesh->GetStaticMaterials().Add(Mat);
	UStaticMesh::FBuildMeshDescriptionsParams Params;
	Params.bMarkPackageDirty = bCommit;
	Params.bUseHashAsGuid = true;
	Params.bBuildSimpleCollision = false;
	Params.bCommitMeshDescription = bCommit;
	Params.bFastBuild = !bCommit;
	Mesh->BuildFromMeshDescriptions({ &Description }, Params);
	return Mesh;
}
