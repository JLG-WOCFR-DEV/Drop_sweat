// Jalon 3.6 : surface skinnée (FDropSweatSkinnedSurface) sur le fichier de référence sphere-sweat.dsweat.
#include "Components/SkeletalMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatEvaluator.h"
#include "DropSweatFile.h"
#include "DropSweatTestUtil.h"
#include "Engine/SkeletalMesh.h"
#include "Misc/AutomationTest.h"
#include "Rendering/SkeletalMeshLODRenderData.h"
#include "Rendering/SkeletalMeshRenderData.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	FDropSweatSpace InterchangeSpace()
	{
		FDropSweatSpace S;
		S.Axis = FIntVector3(0, 2, 1);
		S.Scale = 100.0;
		return S;
	}

	FVector3d Pos(const FDropSweatFrame& F, int32 I) { return FVector3d(F.PosRadius[I].X, F.PosRadius[I].Y, F.PosRadius[I].Z); }
	FVector3d Nor(const FDropSweatFrame& F, int32 I) { return FVector3d(F.NormalStretch[I].X, F.NormalStretch[I].Y, F.NormalStretch[I].Z); }
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatSkinningTest, "DropSweat.Skinning.Surface", TestFlags)
bool FDropSweatSkinningTest::RunTest(const FString& Parameters)
{
	TArray<uint8> Bytes;
	FString Error;
	FDropSweatFile File;
	if (!TestTrue(TEXT("sphere-sweat.dsweat lu"), DropSweatTest::LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes))) return false;
	if (!TestTrue(TEXT("décodage"), FDropSweatFile::Decode(Bytes, File, Error))) return false;

	const FDropSweatSpace Space = InterchangeSpace();
	const FDropSweatProxySurface Rest(File);
	const int32 NV = File.NumVerts();
	constexpr double Tau = 7.3;

	FDropSweatFrame RestFrame;
	RestFrame.SetCapacity(20000);
	FDropSweatEvaluator(File).Evaluate(Tau, 1.0, Rest, RestFrame, nullptr, Space);
	TestTrue(TEXT("des gouttes à l'instant de test"), RestFrame.Num > 100);

	// 1. un seul os, transformation rigide : chaque goutte posée suit exactement la transformation
	{
		TArray<FIntVector4> Bones;
		TArray<FVector4f> Weights;
		Bones.Init(FIntVector4(0, 0, 0, 0), NV);
		Weights.Init(FVector4f(1, 0, 0, 0), NV);
		FDropSweatSkinnedSurface Skinned(Rest, Space, Bones, Weights);
		const FMatrix M = FTransform(FRotator(15, 40, -20), FVector(10, -5, 30)).ToMatrixWithScale();
		Skinned.BeginFrame({ M });
		FDropSweatFrame Frame;
		Frame.SetCapacity(20000);
		FDropSweatEvaluator(File).Evaluate(Tau, 1.0, Skinned, Frame, nullptr, Space);
		TestEqual(TEXT("rigide : même nombre d'instances"), Frame.Num, RestFrame.Num);
		double MaxP = 0, MaxN = 0, MaxR = 0;
		int32 Tracks = 0;
		for (int32 I = 0; I < FMath::Min(Frame.Num, RestFrame.Num); ++I)
		{
			if (RestFrame.Kind[I] != 0) continue; // arcs : balistique dans le repère du fichier, hors du test
			++Tracks;
			MaxP = FMath::Max(MaxP, FVector3d::Dist(Pos(Frame, I), M.TransformPosition(Pos(RestFrame, I))));
			MaxN = FMath::Max(MaxN, FVector3d::Dist(Nor(Frame, I), M.TransformVector(Nor(RestFrame, I))));
			MaxR = FMath::Max(MaxR, double(FMath::Abs(Frame.PosRadius[I].W - RestFrame.PosRadius[I].W)));
		}
		AddInfo(FString::Printf(TEXT("rigide : %d gouttes posées, écarts position %.2g cm, normale %.2g, rayon %.2g cm"), Tracks, MaxP, MaxN, MaxR));
		TestTrue(TEXT("rigide : positions transformées (< 1e-3 cm)"), MaxP < 1e-3);
		TestTrue(TEXT("rigide : normales tournées (< 1e-5)"), MaxN < 1e-5);
		TestTrue(TEXT("rigide : rayons inchangés"), MaxR < 1e-5);
	}

	// 2. palette identité : trame identique à celle du repos
	{
		TArray<FIntVector4> Bones;
		TArray<FVector4f> Weights;
		Bones.Init(FIntVector4(1, 0, 0, 0), NV);
		Weights.Init(FVector4f(0.25f, 0.75f, 0, 0), NV);
		FDropSweatSkinnedSurface Skinned(Rest, Space, Bones, Weights);
		Skinned.BeginFrame({ FMatrix::Identity, FMatrix::Identity });
		FDropSweatFrame Frame;
		Frame.SetCapacity(20000);
		FDropSweatEvaluator(File).Evaluate(Tau, 1.0, Skinned, Frame, nullptr, Space);
		double Max = 0;
		for (int32 I = 0; I < FMath::Min(Frame.Num, RestFrame.Num); ++I) Max = FMath::Max(Max, FVector3d::Dist(Pos(Frame, I), Pos(RestFrame, I)));
		TestEqual(TEXT("identité : même nombre d'instances"), Frame.Num, RestFrame.Num);
		TestTrue(FString::Printf(TEXT("identité : trame inchangée (écart %.2g cm)"), Max), Max < 1e-4);
	}

	// 3. mélange de deux os : un sommet pondéré (0,5 ; 0,5) entre l'identité et une translation T se déplace de T / 2 ;
	//    un sommet sans os valide reste au repos
	{
		TArray<FIntVector4> Bones;
		TArray<FVector4f> Weights;
		Bones.Init(FIntVector4(0, 1, 0, 0), NV);
		Weights.Init(FVector4f(0.5f, 0.5f, 0, 0), NV);
		Bones[1] = FIntVector4(7, 0, 0, 0);
		Weights[1] = FVector4f(1, 0, 0, 0);
		FDropSweatSkinnedSurface Skinned(Rest, Space, Bones, Weights);
		const FVector T(20, -8, 4);
		Skinned.BeginFrame({ FMatrix::Identity, FTranslationMatrix(T) });
		const FVector3f& P0 = File.Positions[0];
		const FVector3f& P1 = File.Positions[1];
		const FVector3d Expected0 = Space.Point(P0.X, P0.Y, P0.Z) + T / 2;
		const FVector3d Expected1 = Space.Point(P1.X, P1.Y, P1.Z);
		TestTrue(TEXT("mélange : sommet déplacé de T / 2"), FVector3d::Dist(Skinned.SkinnedVertex(0), Expected0) < 1e-6);
		TestTrue(TEXT("os absent de la palette : sommet au repos"), FVector3d::Dist(Skinned.SkinnedVertex(1), Expected1) < 1e-6);
		// cache par image : une nouvelle palette est prise en compte
		Skinned.BeginFrame({ FMatrix::Identity, FMatrix::Identity });
		TestTrue(TEXT("nouvelle image : cache invalidé"), FVector3d::Dist(Skinned.SkinnedVertex(0), Space.Point(P0.X, P0.Y, P0.Z)) < 1e-6);
	}
	return true;
}

// PLAN §8.7 : skinning interne contre celui du moteur (USkinnedMeshComponent::ComputeSkinnedPositions, mêmes matrices
// que GetSkinnedVertexPosition) sur le personnage de démonstration (3 os, mélanges à deux os), pose fléchie.
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatSkinningEngineTest, "DropSweat.Skinning.Engine", TestFlags)
bool FDropSweatSkinningEngineTest::RunTest(const FString& Parameters)
{
	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/Character/DSB_Character.DSB_Character"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	USkeletalMesh* Mesh = Binding ? Cast<USkeletalMesh>(Binding->Mesh.LoadSynchronous()) : nullptr;
	if (!TestTrue(TEXT("DSB_Character et SK_Character présents (unreal/build.ps1 -Content)"), Binding && Mesh && Binding->Asset && Binding->Asset->IsValidFile())) return false;
	if (!TestTrue(TEXT("liaison squelettique"), Binding->IsSkinned())) return false;
	const FSkeletalMeshRenderData* Render = Mesh->GetResourceForRendering();
	if (!TestTrue(TEXT("données de rendu du LOD 0"), Render && Render->LODRenderData.Num() > 0)) return false;
	const FSkeletalMeshLODRenderData& LOD = Render->LODRenderData[0];
	const FPositionVertexBuffer& RenderPos = LOD.StaticVertexBuffers.PositionVertexBuffer;
	if (!TestTrue(TEXT("positions du LOD 0 lisibles"), RenderPos.GetNumVertices() > 0 && RenderPos.GetVertexData() != nullptr)) return false;

	// pose : chaque os tourné autour de son parent (axes différents), plus un décalage de la racine
	const FReferenceSkeleton& Ref = Mesh->GetRefSkeleton();
	const int32 NumBones = Ref.GetRawBoneNum();
	TArray<FTransform> Pose;
	Pose.SetNum(NumBones);
	for (int32 B = 0; B < NumBones; ++B)
	{
		FTransform Local = Ref.GetRefBonePose()[B];
		Local.ConcatenateRotation(FQuat(FRotator(12.0 + 9.0 * B, -7.0 * B, 18.0 - 4.0 * B)));
		if (B == 0) Local.AddToTranslation(FVector(3, -2, 1));
		const int32 Parent = Ref.GetParentIndex(B);
		Pose[B] = Parent >= 0 ? Local * Pose[Parent] : Local;
	}
	const TArray<FMatrix44f>& RefInv = Mesh->GetRefBasesInvMatrix();
	TArray<FMatrix44f> RefToLocal;
	TArray<FMatrix> Palette;
	for (int32 B = 0; B < NumBones; ++B)
	{
		RefToLocal.Add(RefInv[B] * FMatrix44f(Pose[B].ToMatrixWithScale()));
		Palette.Add(FMatrix(RefInv[B]) * Pose[B].ToMatrixWithScale());
	}

	// moteur : positions skinnées des sommets de rendu
	USkeletalMeshComponent* Component = NewObject<USkeletalMeshComponent>(GetTransientPackage());
	Component->SetSkeletalMeshAsset(Mesh);
	TArray<FVector3f> EnginePos;
	USkinnedMeshComponent::ComputeSkinnedPositions(Component, EnginePos, RefToLocal, LOD, LOD.SkinWeightVertexBuffer);
	if (!TestEqual(TEXT("une position par sommet de rendu"), EnginePos.Num(), int32(RenderPos.GetNumVertices()))) return false;

	// DropSweat : sommets du proxy, appariés au sommet de rendu le plus proche au repos
	const FDropSweatFile& File = Binding->Asset->GetFile();
	const FDropSweatSpace Space = Binding->GetSpace();
	const FDropSweatProxySurface Rest(File);
	FDropSweatSkinnedSurface Skinned(Rest, Space, Binding->ProxyBones, Binding->ProxyWeights);
	Skinned.BeginFrame(Palette);
	double MaxErr = 0, MaxPair = 0, MaxMove = 0;
	for (int32 V = 0; V < File.NumVerts(); ++V)
	{
		const FVector3f& P = File.Positions[V];
		const FVector3d RestUE = Space.Point(P.X, P.Y, P.Z);
		int32 Best = 0;
		double BestD = TNumericLimits<double>::Max();
		for (uint32 R = 0; R < RenderPos.GetNumVertices(); ++R)
		{
			const double D = FVector3d::DistSquared(RestUE, FVector3d(RenderPos.VertexPosition(R)));
			if (D < BestD) { BestD = D; Best = int32(R); }
		}
		const FVector3d Ours = Skinned.SkinnedVertex(V);
		MaxPair = FMath::Max(MaxPair, FMath::Sqrt(BestD));
		MaxErr = FMath::Max(MaxErr, FVector3d::Dist(Ours, FVector3d(EnginePos[Best])));
		MaxMove = FMath::Max(MaxMove, FVector3d::Dist(Ours, RestUE));
	}
	AddInfo(FString::Printf(TEXT("%d sommets du proxy, %d sommets de rendu, %d os ; appariement au repos %.2g cm ; déplacement max %.2f cm ; écart au moteur %.3g mm"),
		File.NumVerts(), int32(RenderPos.GetNumVertices()), NumBones, MaxPair, MaxMove, MaxErr * 10.0));
	TestTrue(TEXT("appariement exact au repos (< 1e-3 cm)"), MaxPair < 1e-3);
	TestTrue(TEXT("la pose déplace réellement les sommets (> 5 cm)"), MaxMove > 5.0);
	TestTrue(TEXT("écart au skinning du moteur < 0,1 mm"), MaxErr < 0.01);
	return true;
}

#endif
