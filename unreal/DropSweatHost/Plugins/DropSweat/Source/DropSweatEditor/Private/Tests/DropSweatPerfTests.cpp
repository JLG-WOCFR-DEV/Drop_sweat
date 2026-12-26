// Jalon 3.8 : mesure isolée de l'évaluateur sur l'asset de sueur du personnage de démonstration (60 s, ~3 000 gouttes)
// pour situer le coût par goutte et par piste. Rien n'est exigé : le test journalise, il ne compare pas à un budget
// (les budgets du §11 se mesurent en jeu, build.ps1 -Bench).
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatFile.h"
#include "DropSweatLog.h"
#include "DropSweatSceneUtil.h"
#include "HAL/IConsoleManager.h"
#include "Misc/AutomationTest.h"
#include "Engine/Engine.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	/** surface sans calcul : isole le coût de la boucle des pistes et de l'écriture */
	struct FFlatSurface final : IDropSweatSurface
	{
		virtual void Position(uint32 Tri, double U, double V, double Out[3]) const override { Out[0] = U; Out[1] = V; Out[2] = 0; }
		virtual void Normal(uint32 Tri, double U, double V, double Out[3]) const override { Out[0] = 0; Out[1] = 0; Out[2] = 1; }
	};
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatPerfEvaluatorTest, "DropSweat.Perf.Evaluator", TestFlags)
bool FDropSweatPerfEvaluatorTest::RunTest(const FString& Parameters)
{
	const UDropSweatAsset* Asset = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/Character/DS_CharacterSweat.DS_CharacterSweat"));
	if (!Asset || !Asset->IsValidFile())
	{
		AddInfo(TEXT("DS_CharacterSweat absent (build.ps1 -Content) : mesure sautée"));
		return true;
	}
	const FDropSweatFile& File = Asset->GetFile();
	const FDropSweatProxySurface Rest(File);
	const FFlatSurface Flat;
	FDropSweatSpace Space;
	Space.Axis = FIntVector3(0, 2, 1);
	Space.Scale = 100;

	constexpr int32 Frames = 600;
	auto Run = [&](const IDropSweatSurface& Surface, double Intensity, int32& OutMean, bool bIndex = true, bool bParallel = false)
	{
		FDropSweatEvaluator Eval(File);
		Eval.bShortcuts = bIndex;
		Eval.bParallel = bParallel;
		FDropSweatFrame Frame;
		Frame.SetCapacity(FMath::Max(1024, FMath::CeilToInt32(File.Meta.MaxConcurrent * 1.25) + File.Arcs.Num()));
		int64 Drops = 0;
		double Best = TNumericLimits<double>::Max(), Total = 0;
		for (int32 I = 0; I < Frames; ++I)
		{
			const double Tau = 20.0 + I / 60.0;
			const double T0 = FPlatformTime::Seconds();
			const double Prev = Tau - 1 / 60.0;
			Eval.Evaluate(Tau, Intensity, Surface, Frame, &Prev, Space);
			const double Ms = (FPlatformTime::Seconds() - T0) * 1e3;
			Total += Ms;
			Best = FMath::Min(Best, Ms);
			Drops += Frame.Num;
		}
		OutMean = int32(Drops / Frames);
		return Total / Frames;
	};
	// raccourcis (index des tranches, rang minimal) et blocs parallèles contre le parcours complet sur un fil : trames
	// identiques bit à bit, sur une boucle entière par pas irréguliers (passage de la fin de boucle compris), à pleine
	// intensité et à 0,3
	for (const double Intensity : { 1.0, 0.3 })
	{
		FDropSweatEvaluator Indexed(File), Full(File);
		Full.bShortcuts = false;
		Full.bParallel = false;
		const int32 Cap = FMath::Max(1024, FMath::CeilToInt32(File.Meta.MaxConcurrent * 1.25) + File.Arcs.Num());
		FDropSweatFrame A, B;
		A.SetCapacity(Cap);
		B.SetCapacity(Cap);
		int32 Mismatch = 0, Checked = 0;
		const double Loop = Indexed.GetLoopSeconds();
		for (double Tau = 0; Tau < Loop + 2.0; Tau += 0.0137 + 0.05 * FMath::Frac(Tau * 7.3), ++Checked)
		{
			Indexed.Evaluate(Tau, Intensity, Rest, A, nullptr, Space);
			Full.Evaluate(Tau, Intensity, Rest, B, nullptr, Space);
			const int32 Bytes = A.Num * sizeof(FVector4f);
			const bool bSame = A.Num == B.Num && FMemory::Memcmp(A.PosRadius.GetData(), B.PosRadius.GetData(), Bytes) == 0
				&& FMemory::Memcmp(A.NormalStretch.GetData(), B.NormalStretch.GetData(), Bytes) == 0
				&& FMemory::Memcmp(A.DirPend.GetData(), B.DirPend.GetData(), Bytes) == 0
				&& FMemory::Memcmp(A.Misc.GetData(), B.Misc.GetData(), Bytes) == 0
				&& FMemory::Memcmp(A.Id.GetData(), B.Id.GetData(), A.Num * sizeof(uint32)) == 0
				&& FMemory::Memcmp(A.Time.GetData(), B.Time.GetData(), A.Num * sizeof(double)) == 0
				&& FMemory::Memcmp(A.Source.GetData(), B.Source.GetData(), A.Num * sizeof(int32)) == 0;
			if (!bSame && Mismatch++ == 0) AddError(FString::Printf(TEXT("raccourcis : trame différente à τ = %.4f s, intensité %.1f (%d / %d gouttes)"), Tau, Intensity, A.Num, B.Num));
		}
		TestEqual(FString::Printf(TEXT("raccourcis : %d trames identiques au parcours complet (intensité %.1f)"), Checked, Intensity), Mismatch, 0);
	}

	int32 DropsRest = 0, DropsFlat = 0, DropsHalf = 0, DropsFull = 0, DropsPar = 0, DropsLow = 0;
	const double MsLowFull = Run(Rest, 0.3, DropsLow, false);
	const double MsLow = Run(Rest, 0.3, DropsLow);
	UE_LOG(LogDropSweat, Display, TEXT("Perf.Evaluator : intensité 0,3, %d gouttes : parcours complet %.3f ms, raccourcis %.3f ms (un fil)"), DropsLow, MsLowFull, MsLow);
	const double MsFull = Run(Rest, 1.0, DropsFull, false);
	const double MsRest = Run(Rest, 1.0, DropsRest);
	const double MsFlat = Run(Flat, 1.0, DropsFlat);
	const double MsHalf = Run(Rest, 0.5, DropsHalf);
	const double MsPar = Run(Rest, 1.0, DropsPar, true, true);
	UE_LOG(LogDropSweat, Display, TEXT("Perf.Evaluator : %d pistes, %d clés, %d arcs, %d copies ; un fil : toutes les pistes %.3f ms, index des tranches %.3f ms pour %d gouttes (%.0f ns/goutte), surface plate %.3f ms, intensité 0,5 %.3f ms pour %d gouttes ; blocs parallèles %.3f ms (fil appelant)"),
		File.Tracks.Num(), File.Keys.Num(), File.Arcs.Num(), FDropSweatEvaluator(File).GetCopies(), MsFull, MsRest, DropsRest, MsRest * 1e6 / FMath::Max(1, DropsRest),
		MsFlat, MsHalf, DropsHalf, MsPar);
	AddInfo(FString::Printf(TEXT("%.3f ms pour %d gouttes"), MsRest, DropsRest));
	return true;
}

// Lot 6.3a : le temps de mise à jour des matériaux du support est mesuré (il ne l'était pas : UpdateMaterials restait
// hors de GetStatEvalMs et de GetStatUpdateMs, donc hors du banc).
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatPerfMaterialTimerTest, "DropSweat.Perf.MaterialTimer", TestFlags)
bool FDropSweatPerfMaterialTimerTest::RunTest(const FString& Parameters)
{
	UDropSweatAsset* Asset = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/DS_LedgeStorm.DS_LedgeStorm"));
	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"));
	UStaticMesh* Ledge = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/DropSweatDemo/ledge/StaticMeshes/SM_Ledge.SM_Ledge"));
	UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
	if (!Asset || !Binding || !Ledge || !Host)
	{
		AddError(TEXT("contenu de démonstration absent (build.ps1 -Content)"));
		return false;
	}
	UWorld* World = UWorld::CreateWorld(EWorldType::Game, false);
	FWorldContext& Context = GEngine->CreateNewWorldContext(EWorldType::Game);
	Context.SetCurrentWorld(World);
	AStaticMeshActor* Actor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
	Actor->SetMobility(EComponentMobility::Movable);
	Actor->GetStaticMeshComponent()->SetStaticMesh(Ledge);
	Actor->GetStaticMeshComponent()->SetMaterial(0, Host);
	UDropSweatComponent* Drops = NewObject<UDropSweatComponent>(Actor, NAME_None);
	Drops->Asset = Asset;
	Drops->Binding = Binding;
	Drops->SetupAttachment(Actor->GetStaticMeshComponent());
	Drops->RegisterComponent();

	Drops->Refresh();
	const double First = Drops->GetStatMaterialMs();
	TestTrue(FString::Printf(TEXT("matériaux mesurés au premier passage (%.4f ms)"), First), First > 0.0 && FMath::IsFinite(First));
	// niveau 2, rien ne change d'un passage à l'autre : mesure finie, positive ou nulle
	Drops->ForcedLod = 2;
	Drops->Refresh();
	Drops->Refresh();
	const double Lod2 = Drops->GetStatMaterialMs();
	TestTrue(FString::Printf(TEXT("niveau 2 : mesure finie (%.4f ms)"), Lod2), Lod2 >= 0.0 && FMath::IsFinite(Lod2));

	Drops->DestroyComponent();
	GEngine->DestroyWorldContext(World);
	World->DestroyWorld(false);
	return true;
}

// Lot 7.2b : la tolérance d'envoi grandit avec la distance (au plus 0,25 pixel d'erreur), avec des vecteurs de
// mouvement (PerInstancePrevTransform) toujours exacts par rapport aux poses affichées.
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatUploadPixelToleranceTest, "DropSweat.Upload.PixelTolerance", TestFlags)
bool FDropSweatUploadPixelToleranceTest::RunTest(const FString& Parameters)
{
	IConsoleVariable* TolVar = IConsoleManager::Get().FindConsoleVariable(TEXT("DropSweat.UploadTolerance"));
	IConsoleVariable* PxVar = IConsoleManager::Get().FindConsoleVariable(TEXT("DropSweat.UploadPixels"));
	if (!TestNotNull(TEXT("CVar DropSweat.UploadTolerance présente"), TolVar)
		|| !TestNotNull(TEXT("CVar DropSweat.UploadPixels présente"), PxVar)) return false;
	const float SavedTol = TolVar->GetFloat();
	const float SavedPx = PxVar->GetFloat();

	auto MeasureAt = [&](double DistCm, float OverrideTol, float OverridePx, int64& OutWritten, int32& OutWrongMotion, int32& OutStaleVelocity, TArray<TArray<FTransform>>& OutPoses) -> bool
	{
		DropSweatTest::FLedgeScene S;
		if (!S.Init(*this)) return false;
		UStaticMeshComponent* Mesh = S.Actor->GetStaticMeshComponent();
		const FBox Box = Mesh->GetStaticMesh()->GetBoundingBox();
		const FVector Center = Box.GetCenter();
		const FVector View = FVector(Box.Max.X + DistCm, Center.Y, Center.Z);
		S.Drops->ForcedLod = 0;
		S.Drops->Seek(3.0f);
		S.World->ViewLocationsRenderedLastFrame = { View };
		TolVar->Set(OverrideTol);
		PxVar->Set(OverridePx);

		OutWritten = 0;
		OutWrongMotion = 0;
		OutStaleVelocity = 0;
		OutPoses.Reset();

		auto FindCaps = [&]() -> UInstancedStaticMeshComponent*
		{
			TArray<UInstancedStaticMeshComponent*> Isms;
			S.Actor->GetComponents(Isms);
			UInstancedStaticMeshComponent* Best = nullptr;
			for (UInstancedStaticMeshComponent* Ism : Isms)
			{
				if (!Best || Ism->GetInstanceCount() > Best->GetInstanceCount()) Best = Ism;
			}
			return Best;
		};

		constexpr int32 Frames = 60;
		TArray<FInstancedStaticMeshInstanceData> Before;
		for (int32 F = 0; F < Frames; ++F)
		{
			S.Tick(1 / 60.f);
			UInstancedStaticMeshComponent* Caps = FindCaps();
			if (!TestNotNull(TEXT("ISM calottes présent"), Caps)) return false;
			if (F >= 1)
			{
				OutWritten += S.Drops->GetStatWritten();
				const int32 N = FMath::Min(Before.Num(), Caps->PerInstanceSMData.Num());
				for (int32 K = 0; K < N; ++K)
				{
					const FMatrix& Now = Caps->PerInstanceSMData[K].Transform;
					const FMatrix& Prev = Caps->PerInstancePrevTransform[K];
					if (Now.GetScaleVector().IsNearlyZero(1e-9)) continue;
					if (Now == Before[K].Transform)
					{
						if (Prev != Now) ++OutStaleVelocity;
					}
					else
					{
						const bool bWasHidden = Before[K].Transform.GetScaleVector().IsNearlyZero(1e-9);
						const bool bOk = bWasHidden ? (Prev == Now) : (Prev == Before[K].Transform || Prev == Now);
						if (!bOk) ++OutWrongMotion;
					}
				}
			}
			Before = Caps->PerInstanceSMData;
			TArray<FTransform>& Row = OutPoses.AddDefaulted_GetRef();
			Row.SetNumUninitialized(Caps->GetInstanceCount());
			for (int32 K = 0; K < Row.Num(); ++K) Caps->GetInstanceTransform(K, Row[K], false);
		}
		return true;
	};

	int64 WrittenRef = 0, WrittenNoPx = 0, WrittenClose = 0, WrittenFar = 0;
	int32 WrongRef = 0, StaleRef = 0, WrongNoPx = 0, StaleNoPx = 0, WrongClose = 0, StaleClose = 0, WrongFar = 0, StaleFar = 0;
	TArray<TArray<FTransform>> PosesRef, PosesNoPx, PosesClose, PosesFar;

	const bool bOk = MeasureAt(100.0, 0.f, 0.f, WrittenRef, WrongRef, StaleRef, PosesRef)
		&& MeasureAt(100.0, SavedTol, 0.f, WrittenNoPx, WrongNoPx, StaleNoPx, PosesNoPx)
		&& MeasureAt(12.0, SavedTol, SavedPx, WrittenClose, WrongClose, StaleClose, PosesClose)
		&& MeasureAt(100.0, SavedTol, SavedPx, WrittenFar, WrongFar, StaleFar, PosesFar);
	TolVar->Set(SavedTol);
	PxVar->Set(SavedPx);
	if (!bOk) return false;

	// à 100 cm, 1920 px / (2 × 100 × tan 45°) = 9,6 px/cm (0,96 px/mm)
	const double PxPerCmFar = 1920.0 / (2.0 * 100.0 * FMath::Tan(FMath::DegreesToRadians(45.0)));
	double MaxErrPx = 0.0;
	for (int32 F = 0; F < FMath::Min(PosesRef.Num(), PosesFar.Num()); ++F)
	{
		const int32 N = FMath::Min(PosesRef[F].Num(), PosesFar[F].Num());
		for (int32 K = 0; K < N; ++K)
		{
			const FTransform& A = PosesRef[F][K];
			const FTransform& B = PosesFar[F][K];
			if (A.GetScale3D().IsNearlyZero(1e-9) || B.GetScale3D().IsNearlyZero(1e-9)) continue;
			const double dT = FVector::Dist(A.GetTranslation(), B.GetTranslation());
			const FVector dSv = (A.GetScale3D() - B.GetScale3D()).GetAbs();
			const double dS = FMath::Max3(dSv.X, dSv.Y, dSv.Z);
			const double CosHalf = FMath::Clamp(FMath::Abs(A.GetRotation() | B.GetRotation()), 0.0, 1.0);
			const double dR = A.GetScale3D().GetAbsMax() * (2.0 * FMath::Acos(CosHalf));
			MaxErrPx = FMath::Max(MaxErrPx, (dT + dS + dR) * PxPerCmFar);
		}
	}

	AddInfo(FString::Printf(TEXT("écritures (59 images) : ref %lld, sans px %lld, proche (12 cm) %lld, loin (100 cm) %lld ; erreur max %.3f px ; mvts faux %d/%d, vitesses figées %d/%d"),
		WrittenRef, WrittenNoPx, WrittenClose, WrittenFar, MaxErrPx, WrongClose, WrongFar, StaleClose, StaleFar));
	TestTrue(FString::Printf(TEXT("erreur écran ≤ 0,25 px (mesurée %.4f px)"), MaxErrPx), MaxErrPx <= 0.25 + 1e-3);
	TestEqual(TEXT("aucun vecteur de mouvement faux (proche)"), WrongClose, 0);
	TestEqual(TEXT("aucun vecteur de mouvement faux (loin)"), WrongFar, 0);
	TestEqual(TEXT("aucune vitesse résiduelle sur instance immobile (proche)"), StaleClose, 0);
	TestEqual(TEXT("aucune vitesse résiduelle sur instance immobile (loin)"), StaleFar, 0);
	TestTrue(FString::Printf(TEXT("beaucoup moins d'écritures avec tolérance écran (%lld) que sans (%lld)"), WrittenFar, WrittenNoPx),
		WrittenFar < WrittenNoPx / 2);
	TestTrue(FString::Printf(TEXT("moins d'écritures à 100 cm (%lld) qu'à 12 cm (%lld)"), WrittenFar, WrittenClose),
		WrittenFar < WrittenClose);
	return true;
}

#endif
