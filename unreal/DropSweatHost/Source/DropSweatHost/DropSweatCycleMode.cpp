#include "DropSweatCycleMode.h"

#include "Animation/AnimSequence.h"
#include "Animation/SkeletalMeshActor.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/SkyLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatFile.h"
#include "Engine/DirectionalLight.h"
#include "Engine/Engine.h"
#include "Engine/GameViewportClient.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/SkyLight.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/TextureCube.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformMemory.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/App.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "ShaderCompiler.h"
#include "UnrealClient.h"
#include "UObject/UObjectIterator.h"

DEFINE_LOG_CATEGORY_STATIC(LogDropSweatCycles, Log, All);

namespace
{
	int32 NumCycles = 10; // -DropSweatCycles=N : passage long, pour séparer une fuite de l'échauffement
	constexpr int32 PlayFrames = 60;
	constexpr int32 DestroyTrials = 20;
	constexpr int32 AwayFrames = 300; // 5 s hors champ

	template <typename T>
	T* LoadAsset(const TCHAR* Path, TArray<TObjectPtr<UObject>>& Keep)
	{
		T* Object = LoadObject<T>(nullptr, Path, nullptr, LOAD_NoWarn);
		if (Object) Keep.Add(Object);
		else
		{
			UE_LOG(LogDropSweatCycles, Error, TEXT("absent : %s (lancer « unreal/build.ps1 -Content »)"), Path);
		}
		return Object;
	}

	FBoxSphereBounds MeshBounds(UDropSweatBinding* Binding)
	{
		UObject* Mesh = Binding ? Binding->Mesh.LoadSynchronous() : nullptr;
		if (const USkeletalMesh* SK = Cast<USkeletalMesh>(Mesh)) return SK->GetBounds();
		if (const UStaticMesh* SM = Cast<UStaticMesh>(Mesh)) return SM->GetBounds();
		return FBoxSphereBounds(FVector::ZeroVector, FVector(10.0), 10.0);
	}

	/** objets vivants d'une classe (hors objets par défaut et archétypes) */
	template <typename T>
	int32 CountLive(TFunctionRef<bool(const T&)> Filter = [](const T&) { return true; })
	{
		int32 N = 0;
		for (TObjectIterator<T> It; It; ++It)
		{
			if (IsValid(*It) && !It->HasAnyFlags(RF_ClassDefaultObject | RF_ArchetypeObject) && Filter(**It)) ++N;
		}
		return N;
	}

	/** instances dessinées (échelle non nulle) des ISM d'un acteur */
	int32 VisibleInstances(const AActor* Actor)
	{
		int32 N = 0;
		TArray<UInstancedStaticMeshComponent*> Isms;
		Actor->GetComponents(Isms);
		for (const UInstancedStaticMeshComponent* Ism : Isms)
		{
			for (int32 I = 0; I < Ism->GetInstanceCount(); ++I)
			{
				FTransform X;
				Ism->GetInstanceTransform(I, X, false);
				N += X.GetScale3D().IsNearlyZero(1e-9) ? 0 : 1;
			}
		}
		return N;
	}

	/** trame identique (nombre, positions et rayons au bit près) à celle d'un évaluateur neuf au même instant */
	bool MatchesFresh(const UDropSweatComponent& D, const FDropSweatFrame& Fr)
	{
		if (!D.Asset || !D.Asset->IsValidFile() || !D.Binding) return false;
		const FDropSweatFile& File = D.Asset->GetFile();
		FDropSweatEvaluator Ref(File);
		const FDropSweatProxySurface Rest(File);
		FDropSweatFrame Out;
		Out.SetCapacity(Fr.Capacity());
		const double Effective = FMath::Clamp(double(D.Intensity) * (1.0 - FMath::Clamp(double(D.Dryness), 0.0, 1.0)), 0.0, 1.0);
		Ref.Evaluate(Fr.LoopTime, Effective, Rest, Out, nullptr, D.Binding->GetSpace());
		return Out.Num == Fr.Num && (Fr.Num == 0 || FMemory::Memcmp(Out.PosRadius.GetData(), Fr.PosRadius.GetData(), Fr.Num * sizeof(FVector4f)) == 0);
	}

	/** écart entre deux captures : maximum et moyenne par canal (0..255), pixels à plus de 2 niveaux */
	FString ImageDiff(const TArray<FColor>& A, const TArray<FColor>& B, int32& OutMax, double& OutMean)
	{
		OutMax = -1;
		OutMean = 0;
		if (A.Num() != B.Num() || A.Num() == 0) return TEXT("{\"max\":-1}");
		int64 Sum = 0, Over2 = 0;
		int32 Max = 0;
		for (int32 I = 0; I < A.Num(); ++I)
		{
			const int32 D[3] = { FMath::Abs(A[I].R - B[I].R), FMath::Abs(A[I].G - B[I].G), FMath::Abs(A[I].B - B[I].B) };
			const int32 M = FMath::Max3(D[0], D[1], D[2]);
			Max = FMath::Max(Max, M);
			Sum += D[0] + D[1] + D[2];
			Over2 += M > 2 ? 1 : 0;
		}
		OutMax = Max;
		OutMean = double(Sum) / (3.0 * A.Num());
		return FString::Printf(TEXT("{\"max\":%d,\"mean\":%.5f,\"over2\":%lld}"), Max, OutMean, Over2);
	}
}

FString ADropSweatCycleMode::FMem::ToJson() const
{
	return FString::Printf(TEXT("{\"usedMb\":%.2f,\"objects\":%d,\"components\":%d,\"isms\":%d,\"mids\":%d,\"transientMeshes\":%d}"), UsedMb, Objects, Components, Isms, Mids, Meshes);
}

ADropSweatCycleMode::ADropSweatCycleMode()
{
	PrimaryActorTick.bCanEverTick = true;
	// entre le lancement de l'évaluation en tâche de fond (TG_PrePhysics) et sa reprise (TG_PostUpdateWork)
	PrimaryActorTick.TickGroup = TG_PostPhysics;
	DefaultPawnClass = nullptr;
}

void ADropSweatCycleMode::StartPlay()
{
	Super::StartPlay();
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatCyclesOut="), OutDir);
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatCycles="), NumCycles)) NumCycles = FMath::Max(3, NumCycles);
	if (OutDir.IsEmpty()) OutDir = FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectDir(), TEXT("../../tools/bench/out")));
	UWorld* World = GetWorld();

	FKind Ledge, Plant, Char;
	Ledge.Binding = LoadAsset<UDropSweatBinding>(TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"), Keep);
	Ledge.Wet = LoadAsset<UMaterialInterface>(TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"), Keep);
	Ledge.Dry = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Bench/M_Bench_HostDry.M_Bench_HostDry"), Keep);
	Plant.Binding = LoadAsset<UDropSweatBinding>(TEXT("/Game/DropSweatDemo/Plant/DSB_PlantLeafRain.DSB_PlantLeafRain"), Keep);
	Plant.Wet = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Plant/M_DropSweat_Leaf.M_DropSweat_Leaf"), Keep);
	Char.Binding = LoadAsset<UDropSweatBinding>(TEXT("/Game/DropSweatDemo/Character/DSB_Character.DSB_Character"), Keep);
	Char.Wet = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Character/MI_DropSweat_Skin.MI_DropSweat_Skin"), Keep);
	Char.Anim = LoadAsset<UAnimSequence>(TEXT("/Game/DropSweatDemo/Character/SK_Character_Anim.SK_Character_Anim"), Keep);
	if (!Ledge.Binding || !Ledge.Binding->Asset || !Ledge.Wet || !Ledge.Dry || !Plant.Binding || !Plant.Binding->Asset || !Plant.Wet
		|| !Char.Binding || !Char.Binding->Asset || !Char.Wet || !Char.Anim)
	{
		FPlatformMisc::RequestExit(false, TEXT("DropSweatCycles"));
		return;
	}
	// caméra à l'origine, regard vers +X ; supports posés au sol par le centre de leurs bornes
	auto Place = [](FKind& K, const FVector& At)
	{
		const FBoxSphereBounds B = MeshBounds(K.Binding);
		K.Location = FVector(At.X - B.Origin.X, At.Y - B.Origin.Y, 0.0);
		K.Center = FVector(At.X, At.Y, B.Origin.Z);
	};
	Place(Ledge, FVector(70.0, -30.0, 0.0));
	Place(Plant, FVector(90.0, 25.0, 0.0));
	Place(Char, FVector(170.0, 0.0, 0.0));
	Kinds = { Ledge, Plant, Char };

	const FVector Sun = Ledge.Binding->GetSpace().Point(0.4, 0.8, 0.5).GetSafeNormal();
	ADirectionalLight* Light = World->SpawnActor<ADirectionalLight>(FVector::ZeroVector, (-Sun).Rotation());
	Light->GetLightComponent()->SetMobility(EComponentMobility::Movable);
	Light->GetLightComponent()->SetIntensity(2.2f);
	ASkyLight* Sky = World->SpawnActor<ASkyLight>(FVector::ZeroVector, FRotator::ZeroRotator);
	USkyLightComponent* SkyC = Sky->GetLightComponent();
	SkyC->SetMobility(EComponentMobility::Movable);
	SkyC->SourceType = SLS_SpecifiedCubemap;
	UTextureCube* Room = LoadObject<UTextureCube>(nullptr, TEXT("/Game/DropSweatDemo/T_RoomEnvironment.T_RoomEnvironment"), nullptr, LOAD_NoWarn);
	SkyC->SetCubemap(Room ? Room : LoadObject<UTextureCube>(nullptr, TEXT("/Engine/MapTemplates/Sky/DaylightAmbientCubemap.DaylightAmbientCubemap")));
	SkyC->bLowerHemisphereIsBlack = false;
	SkyC->SetIntensity(0.9f);
	SkyC->RecaptureSky();
	if (UStaticMesh* Plane = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Plane.Plane")))
	{
		AStaticMeshActor* Floor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
		Floor->GetStaticMeshComponent()->SetStaticMesh(Plane);
		Floor->SetActorScale3D(FVector(40.0, 40.0, 1.0));
	}
	ACameraActor* Cam = World->SpawnActor<ACameraActor>(FVector::ZeroVector, FRotator::ZeroRotator);
	Camera = Cam->GetCameraComponent();
	Camera->SetConstraintAspectRatio(false);
	Camera->SetFieldOfView(60.f);
	FPostProcessSettings& PP = Camera->PostProcessSettings;
	PP.bOverride_AutoExposureMethod = true;
	PP.AutoExposureMethod = AEM_Manual;
	PP.bOverride_AutoExposureApplyPhysicalCameraExposure = true;
	PP.AutoExposureApplyPhysicalCameraExposure = 0;
	PP.bOverride_AutoExposureBias = true;
	PP.AutoExposureBias = 0.f;
	Camera->PostProcessBlendWeight = 1.f;
	if (APlayerController* PC = World->GetFirstPlayerController()) PC->SetViewTarget(Cam);
	Look(FVector(-40.0, 0.0, 60.0), FVector(100.0, 0.0, 20.0));
	bReady = true;
	UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : départ, pas fixe %s, tâche de fond %s"), FApp::UseFixedTimeStep() ? TEXT("oui") : TEXT("non"),
		FApp::ShouldUseThreadingForPerformance() ? TEXT("oui") : TEXT("non"));
}

void ADropSweatCycleMode::Look(const FVector& Eye, const FVector& Target)
{
	if (Camera) Camera->GetOwner()->SetActorLocationAndRotation(Eye, (Target - Eye).Rotation());
}

ADropSweatCycleMode::FSpawned ADropSweatCycleMode::Spawn(int32 Kind, bool bDrops)
{
	UWorld* World = GetWorld();
	const FKind& K = Kinds[Kind];
	FSpawned S;
	UObject* MeshObject = K.Binding->Mesh.LoadSynchronous();
	if (USkeletalMesh* SkMesh = Cast<USkeletalMesh>(MeshObject))
	{
		ASkeletalMeshActor* Actor = World->SpawnActor<ASkeletalMeshActor>(K.Location, FRotator::ZeroRotator);
		USkeletalMeshComponent* SK = Actor->GetSkeletalMeshComponent();
		SK->SetSkeletalMeshAsset(SkMesh);
		if (K.Anim) SK->PlayAnimation(K.Anim, true);
		S.Actor = Actor;
		S.Mesh = SK;
	}
	else if (UStaticMesh* StMesh = Cast<UStaticMesh>(MeshObject))
	{
		AStaticMeshActor* Actor = World->SpawnActor<AStaticMeshActor>(K.Location, FRotator::ZeroRotator);
		Actor->SetMobility(EComponentMobility::Movable);
		Actor->GetStaticMeshComponent()->SetStaticMesh(StMesh);
		S.Actor = Actor;
		S.Mesh = Actor->GetStaticMeshComponent();
	}
	UMeshComponent* Mesh = S.Mesh.Get();
	if (!Mesh) return S;
	for (int32 Slot = 0; Slot < Mesh->GetNumMaterials(); ++Slot) Mesh->SetMaterial(Slot, K.Wet);
	if (bDrops)
	{
		AActor* MeshOwner = Mesh->GetOwner();
		UDropSweatComponent* D = NewObject<UDropSweatComponent>(MeshOwner, MakeUniqueObjectName(MeshOwner, UDropSweatComponent::StaticClass(), TEXT("DropSweat")));
		D->Asset = K.Binding->Asset;
		D->Binding = K.Binding;
		D->SetupAttachment(Mesh);
		D->RegisterComponent();
		D->Seek(0.37f * K.Binding->Asset->LoopDuration);
		S.Drops = D;
	}
	Live.Add(S);
	return S;
}

void ADropSweatCycleMode::DestroyAll()
{
	for (FSpawned& S : Live)
	{
		if (AActor* A = S.Actor.Get()) A->Destroy();
	}
	Live.Reset();
}

ADropSweatCycleMode::FMem ADropSweatCycleMode::Measure() const
{
	FMem M;
	M.UsedMb = double(FPlatformMemory::GetStats().UsedPhysical) / (1024.0 * 1024.0);
	M.Objects = GUObjectArray.GetObjectArrayNumMinusAvailable();
	M.Components = CountLive<UDropSweatComponent>();
	M.Isms = CountLive<UInstancedStaticMeshComponent>();
	M.Mids = CountLive<UMaterialInstanceDynamic>();
	M.Meshes = CountLive<UStaticMesh>([](const UStaticMesh& Mesh) { return Mesh.HasAnyFlags(RF_Transient); });
	return M;
}

void ADropSweatCycleMode::Next(EPhase To)
{
	Phase = To;
	Step = 0;
	F = -1; // ramené à 0 à la fin de l'image
}

void ADropSweatCycleMode::Watch(UDropSweatComponent* D)
{
	Evals.Reset();
	EvalHandle = D->OnEvaluated.AddLambda([this, W = TWeakObjectPtr<UDropSweatComponent>(D)](const FDropSweatFrame& Fr)
	{
		FEval E;
		E.Frame = GFrameCounter;
		E.Impacts = Fr.Impacts.Num();
		E.Num = Fr.Num;
		// première évaluation après une suspension : trame comparée à celle d'un évaluateur neuf au même instant
		if (Evals.Num() && GFrameCounter > Evals.Last().Frame + 1 && W.IsValid()) E.bMatchesFresh = MatchesFresh(*W, Fr);
		Evals.Add(E);
	});
}

bool ADropSweatCycleMode::Capture(TArray<FColor>& Into)
{
	if (Into.Num()) return true;
	if (!ShotHandle.IsValid())
	{
		ShotHandle = UGameViewportClient::OnScreenshotCaptured().AddLambda([this](int32 W, int32 H, const TArray<FColor>& Bitmap)
		{
			if (ShotTarget) *ShotTarget = Bitmap;
			ShotTarget = nullptr;
		});
	}
	if (!ShotTarget && !FScreenshotRequest::IsScreenshotRequested())
	{
		ShotTarget = &Into;
		FScreenshotRequest::RequestScreenshot(false);
	}
	return false;
}

void ADropSweatCycleMode::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	if (!bReady || Phase == EPhase::Done) return;
	// compilations de shaders à la demande : la séquence attend
	if (GShaderCompilingManager && GShaderCompilingManager->IsCompiling()) return;

	switch (Phase)
	{
	case EPhase::Warmup:
		// les trois supports une fois, pour que tout ce qui se charge une seule fois soit chargé
		if (F == 0) for (int32 K = 0; K < Kinds.Num(); ++K) Spawn(K, true);
		if (F == 120) DestroyAll();
		if (F == 121) CollectGarbage(GARBAGE_COLLECTION_KEEPFLAGS, true);
		if (F == 130)
		{
			Baseline = Measure();
			UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : départ %s"), *Baseline.ToJson());
			Next(EPhase::Cycles);
			Step = 1;
		}
		break;

	case EPhase::Cycles:
		if (F == 0) for (int32 K = 0; K < Kinds.Num(); ++K) Spawn(K, true);
		if (F == PlayFrames)
		{
			int32 Drops = 0;
			for (const FSpawned& S : Live) if (const UDropSweatComponent* D = S.Drops.Get()) Drops += D->GetStatInstances();
			CycleDrops.Add(Drops);
			DestroyAll();
		}
		if (F == PlayFrames + 1) CollectGarbage(GARBAGE_COLLECTION_KEEPFLAGS, true);
		if (F == PlayFrames + 10)
		{
			CycleMem.Add(Measure());
			UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : cycle %d, %d gouttes, %s"), Step, CycleDrops.Last(), *CycleMem.Last().ToJson());
			if (++Step > NumCycles) Next(EPhase::Destroy);
			else F = -1;
		}
		break;

	case EPhase::Destroy:
		if (Step < DestroyTrials)
		{
			if (F == 0) Spawn(0, true);
			UDropSweatComponent* D = Live.Num() ? Live[0].Drops.Get() : nullptr;
			// essai k : destruction à la 3 + (k mod 5)-ième image où l'évaluation est lancée et pas encore reprise
			if (D && F >= 3 + Step % 5 && D->IsAsyncPending())
			{
				++DestroyedPending;
				switch (Step % 3)
				{
				case 0: Live[0].Actor->Destroy(); break;
				case 1: D->DestroyComponent(); Live[0].Actor->Destroy(); break;
				default: D->DestroyComponent(); GEngine->ForceGarbageCollection(true); Live[0].Actor->Destroy(); break;
				}
				Live.Reset();
			}
			if (!Live.Num() || F > 40)
			{
				++DestroyTries;
				DestroyAll();
				++Step;
				F = -1;
			}
		}
		else
		{
			if (F == 5) CollectGarbage(GARBAGE_COLLECTION_KEEPFLAGS, true);
			if (F == 15)
			{
				AfterDestroy = Measure();
				UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : destruction pendant la tâche, %d essais dont %d pendant la tâche ; après : %s"), DestroyTries, DestroyedPending, *AfterDestroy.ToJson());
				Next(EPhase::Occlusion);
			}
		}
		break;

	case EPhase::Occlusion:
	{
		const FVector Target = Kinds[0].Center;
		const FVector Eye = Target + FVector(-45.0, 0.0, 12.0);
		if (F == 0)
		{
			FSpawned S = Spawn(0, true);
			if (UDropSweatComponent* D = S.Drops.Get())
			{
				D->ForcedLod = 0;
				Watch(D);
			}
			Look(Eye, Target);
		}
		UDropSweatComponent* D = Live.Num() ? Live[0].Drops.Get() : nullptr;
		if (!D) { Next(EPhase::Dry); break; }
		if (F == 150) Look(Eye, Eye + (Eye - Target)); // demi-tour : support hors champ
		if (F > 150 && F <= 150 + AwayFrames) { ++OffFrames; PausedFrames += D->IsPaused() ? 1 : 0; }
		if (F == 150 + AwayFrames) { Look(Eye, Target); BackStartFrame = GFrameCounter; }
		if (BackStartFrame && BackDrawn < 0)
		{
			// instances dessinées à la première image de retour : relevées à l'image suivante, avant la reprise suivante
			for (int32 I = 1; I < Evals.Num(); ++I)
			{
				if (Evals[I].Frame >= BackStartFrame && Evals[I].Frame > Evals[I - 1].Frame + 1 && GFrameCounter > Evals[I].Frame)
				{
					BackNum = Evals[I].Num;
					BackDrawn = VisibleInstances(Live[0].Actor.Get());
					break;
				}
			}
		}
		if (F == 150 + AwayFrames + 60)
		{
			D->OnEvaluated.Remove(EvalHandle);
			DestroyAll();
			Next(EPhase::Dry);
		}
		break;
	}

	case EPhase::Dry:
	{
		const FVector Target = Kinds[0].Center;
		if (F == 0 && Step == 0)
		{
			Spawn(0, true);
			Look(Target + FVector(-32.0, -6.0, 10.0), Target);
		}
		UDropSweatComponent* D = Live.Num() ? Live[0].Drops.Get() : nullptr;
		UMeshComponent* Mesh = Live.Num() ? Live[0].Mesh.Get() : nullptr;
		if (!Mesh) { Next(EPhase::Done); Finish(); break; }
		// chaque état est tenu 120 images (rendu temporel convergé) avant sa capture
		if (Step == 0 && F >= 120 && Capture(ShotWet)) { if (D) D->Dryness = 1.f; Step = 1; F = -1; }
		else if (Step == 1 && F >= 120 && Capture(ShotDry1))
		{
			if (D) D->DestroyComponent();
			for (int32 Slot = 0; Slot < Mesh->GetNumMaterials(); ++Slot) Mesh->SetMaterial(Slot, Kinds[0].Dry);
			Step = 2;
			F = -1;
		}
		else if (Step == 2 && F >= 120 && Capture(ShotBare1)) { Step = 3; F = -1; }
		else if (Step == 3 && F >= 60 && Capture(ShotBare2)) { Finish(); Phase = EPhase::Done; }
		else if (F > 2000) { UE_LOG(LogDropSweatCycles, Error, TEXT("cycles : capture sans réponse")); Finish(); Phase = EPhase::Done; }
		break;
	}

	default:
		break;
	}
	++F;
}

void ADropSweatCycleMode::Finish()
{
	if (ShotHandle.IsValid()) UGameViewportClient::OnScreenshotCaptured().Remove(ShotHandle);
	FString Json = TEXT("{\n");
	// 1. cycles : mémoire du processus stable à 2 % près du 3e au dernier (sur la seconde moitié d'un passage d'au moins 20
	// cycles, l'échauffement du processus en prend une quinzaine), objets revenus au départ après chaque cycle
	const int32 FirstCycle = NumCycles >= 20 ? NumCycles / 2 : 2;
	double Lo = TNumericLimits<double>::Max(), Hi = 0;
	bool bObjects = CycleMem.Num() == NumCycles;
	FString Mem;
	for (int32 I = 0; I < CycleMem.Num(); ++I)
	{
		const FMem& M = CycleMem[I];
		if (I >= FirstCycle) { Lo = FMath::Min(Lo, M.UsedMb); Hi = FMath::Max(Hi, M.UsedMb); }
		bObjects &= M.Components == Baseline.Components && M.Isms == Baseline.Isms && M.Mids == Baseline.Mids && M.Meshes == Baseline.Meshes;
		Mem += (I ? TEXT(",") : TEXT("")) + M.ToJson();
	}
	const double Spread = Hi > 0 ? (Hi - Lo) / Lo : -1;
	const bool bCycles = bObjects && Spread >= 0 && Spread <= 0.02 && !CycleDrops.Contains(0);
	FString Drops;
	for (int32 I = 0; I < CycleDrops.Num(); ++I) Drops += FString::Printf(TEXT("%s%d"), I ? TEXT(",") : TEXT(""), CycleDrops[I]);
	Json += FString::Printf(TEXT("\"cycles\":{\"verdict\":\"%s\",\"baseline\":%s,\"after\":[%s],\"drops\":[%s],\"usedSpread\":%.5f,\"objectsBack\":%s},\n"),
		bCycles ? TEXT("réussi") : TEXT("échoué"), *Baseline.ToJson(), *Mem, *Drops, Spread, bObjects ? TEXT("true") : TEXT("false"));
	// 2. destruction pendant la tâche : on est encore là ; objets revenus au départ
	const bool bDestroyBack = AfterDestroy.Components == Baseline.Components && AfterDestroy.Isms == Baseline.Isms && AfterDestroy.Mids == Baseline.Mids && AfterDestroy.Meshes == Baseline.Meshes;
	const bool bDestroy = DestroyedPending >= DestroyTrials / 2 && bDestroyBack;
	Json += FString::Printf(TEXT("\"destroy\":{\"verdict\":\"%s\",\"tries\":%d,\"duringTask\":%d,\"after\":%s,\"objectsBack\":%s},\n"),
		bDestroy ? TEXT("réussi") : TEXT("échoué"), DestroyTries, DestroyedPending, *AfterDestroy.ToJson(), bDestroyBack ? TEXT("true") : TEXT("false"));
	// 3. retour après occultation : suspendu hors champ ; première image de retour sans impact, trame neuve, tout dessiné
	int32 SteadyMax = 0, BackMax = 0, BackFirst = -1;
	bool bFresh = false;
	for (int32 I = 0; I < Evals.Num(); ++I)
	{
		const FEval& E = Evals[I];
		if (!BackStartFrame || E.Frame + AwayFrames < BackStartFrame) SteadyMax = FMath::Max(SteadyMax, E.Impacts);
		if (BackStartFrame && E.Frame >= BackStartFrame && E.Frame < BackStartFrame + 30)
		{
			BackMax = FMath::Max(BackMax, E.Impacts);
			if (BackFirst < 0 && I > 0 && E.Frame > Evals[I - 1].Frame + 1) { BackFirst = E.Impacts; bFresh = E.bMatchesFresh; }
		}
	}
	const bool bOcclusion = PausedFrames > 0 && BackFirst == 0 && bFresh && BackMax <= FMath::Max(SteadyMax, 2) * 2 && BackDrawn == BackNum && BackNum > 0;
	Json += FString::Printf(TEXT("\"occlusion\":{\"verdict\":\"%s\",\"offFrames\":%d,\"pausedFrames\":%d,\"steadyMaxImpacts\":%d,\"firstBackImpacts\":%d,\"firstBackMatchesFresh\":%s,\"backMaxImpacts\":%d,\"firstBackDrops\":%d,\"firstBackDrawn\":%d},\n"),
		bOcclusion ? TEXT("réussi") : TEXT("échoué"), OffFrames, PausedFrames, SteadyMax, BackFirst, bFresh ? TEXT("true") : TEXT("false"), BackMax, BackNum, BackDrawn);
	// 4. séchage 1 contre le matériau sec : même écart que deux captures du sec entre elles. L'écart moyen est stable d'un
	// lancement à l'autre (0,102 à 0,106 ; mouillé : 0,52) ; le maximum est celui d'un seul pixel bruité (6 à 15)
	int32 MaxDry = -1, MaxNoise = -1, MaxWet = -1;
	double MeanDry = 0, MeanNoise = 0, MeanWet = 0;
	const FString DryJ = ImageDiff(ShotDry1, ShotBare1, MaxDry, MeanDry);
	const FString NoiseJ = ImageDiff(ShotBare1, ShotBare2, MaxNoise, MeanNoise);
	const FString WetJ = ImageDiff(ShotWet, ShotBare1, MaxWet, MeanWet);
	const bool bDry = MaxDry >= 0 && MeanDry <= MeanNoise + 0.01 && MaxDry <= 2 * FMath::Max(MaxNoise, 1);
	Json += FString::Printf(TEXT("\"dryness\":{\"verdict\":\"%s\",\"dry1VsBare\":%s,\"bareVsBare\":%s,\"wetVsBare\":%s,\"pixels\":%d}\n}\n"),
		bDry ? TEXT("réussi") : TEXT("échoué"), *DryJ, *NoiseJ, *WetJ, ShotBare1.Num());

	const FString Path = FPaths::Combine(OutDir, FString::Printf(TEXT("cycles-ue-%s.json"), *FDateTime::Now().ToString(TEXT("%Y%m%d-%H%M%S"))));
	IFileManager::Get().MakeDirectory(*OutDir, true);
	const bool bSaved = FFileHelper::SaveStringToFile(Json, *Path, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
	UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : %d chargements %s (mémoire %.2f %% du %de au dernier, objets revenus : %s)"), NumCycles, bCycles ? TEXT("réussi") : TEXT("échoué"), Spread * 100, FirstCycle + 1, bObjects ? TEXT("oui") : TEXT("non"));
	UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : destruction pendant la tâche %s (%d / %d pendant la tâche)"), bDestroy ? TEXT("réussi") : TEXT("échoué"), DestroyedPending, DestroyTries);
	UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : retour après occultation %s (%d images suspendues sur %d, impacts à la première image %d, trame neuve %s, au plus %d impacts au retour contre %d en régime, %d gouttes, %d dessinées)"),
		bOcclusion ? TEXT("réussi") : TEXT("échoué"), PausedFrames, OffFrames, BackFirst, bFresh ? TEXT("oui") : TEXT("non"), BackMax, SteadyMax, BackNum, BackDrawn);
	UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : séchage 1 contre sec %s (écart max %d, moyen %.4f ; bruit sec/sec max %d ; mouillé/sec max %d)"),
		bDry ? TEXT("réussi") : TEXT("échoué"), MaxDry, MeanDry, MaxNoise, MaxWet);
	if (bSaved)
	{
		UE_LOG(LogDropSweatCycles, Display, TEXT("cycles : %s"), *Path);
	}
	else
	{
		UE_LOG(LogDropSweatCycles, Error, TEXT("cycles : écriture impossible de %s"), *Path);
	}
	FPlatformMisc::RequestExit(false, TEXT("DropSweatCycles"));
}
