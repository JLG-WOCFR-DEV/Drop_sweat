#include "DropSweatLoadMode.h"

#include "Animation/AnimSequence.h"
#include "Animation/SkeletalMeshActor.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/SkyLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatComponent.h"
#include "DynamicRHI.h"
#include "Engine/DirectionalLight.h"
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
#include "Misc/App.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "ProfilingDebugging/MiscTrace.h"
#include "RenderTimer.h"
#include "RHIStats.h"
#include "ShaderCompiler.h"

#include <limits>

DEFINE_LOG_CATEGORY_STATIC(LogDropSweatLoad, Log, All);

namespace
{
	constexpr int32 WarmupFrames = 300;
	constexpr int32 SkipFrames = 60; // temps GPU en retard, mise en pause des supports hors champ
	constexpr int32 LookBackFrames = 10; // début de passage : la caméra se retourne, les supports hors champ sont vus une fois

	const TCHAR* const StateNames[] = { TEXT("full"), TEXT("nodrops"), TEXT("bare") };
	const TCHAR* const RegionNames[] = { TEXT("DropSweatLoad_full"), TEXT("DropSweatLoad_nodrops"), TEXT("DropSweatLoad_bare") };

	// colonnes relevées après engine, scene, count, pair, state, frame (ordre du CSV)
	enum EColumn
	{
		DtMs, GameMs, RenderMs, GpuMs, EvalMs, UpdateMs, MaterialMs, AsyncMs, PushMs, DropsN, Written, Runs, Visible, Paused,
		Lod0, Lod1, Lod2, DrawCalls, Triangles, MemMb, NumColumns
	};
	static_assert(NumColumns == 20, "FRow::Values");
	const TCHAR* const CsvHeader = TEXT("engine,scene,count,pair,state,frame,dt_ms,game_ms,render_ms,gpu_ms,eval_ms,update_ms,material_ms,async_ms,push_ms,drops,written,runs,visible,paused,lod0,lod1,lod2,draw_calls,triangles,mem_mb");

	template <typename T>
	T* LoadAsset(const TCHAR* Path, TArray<TObjectPtr<UObject>>& Keep)
	{
		T* Object = LoadObject<T>(nullptr, Path, nullptr, LOAD_NoWarn);
		if (Object) Keep.Add(Object);
		else
		{
			UE_LOG(LogDropSweatLoad, Error, TEXT("absent : %s (lancer « unreal/build.ps1 -Content »)"), Path);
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

	/** effectifs par groupe : parts arrondies, au moins un support dans le premier groupe, le reste au dernier */
	TArray<int32> Split(int32 N, const TArray<double>& Shares)
	{
		TArray<int32> Out;
		int32 Used = 0;
		int32 K = 0;
		for (double S : Shares)
		{
			const bool bLast = K == Shares.Num() - 1;
			int32 V = bLast ? N - Used : FMath::RoundToInt(N * S);
			if (K == 0) V = FMath::Max(V, FMath::Min(N, 1));
			V = FMath::Clamp(V, 0, N - Used);
			Out.Add(V);
			Used += V;
			++K;
		}
		return Out;
	}
}

ADropSweatLoadMode::ADropSweatLoadMode()
{
	PrimaryActorTick.bCanEverTick = true;
	DefaultPawnClass = nullptr;
}

void ADropSweatLoadMode::StartPlay()
{
	Super::StartPlay();
	const TCHAR* Cmd = FCommandLine::Get();
	FParse::Value(Cmd, TEXT("DropSweatLoad="), Scene);
	FParse::Value(Cmd, TEXT("DropSweatLoadCount="), Count);
	FParse::Value(Cmd, TEXT("DropSweatLoadPairs="), Pairs);
	FParse::Value(Cmd, TEXT("DropSweatLoadFrames="), PassFrames);
	FParse::Value(Cmd, TEXT("DropSweatLoadOut="), OutDir);
	if (OutDir.IsEmpty()) OutDir = FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectDir(), TEXT("../../tools/bench/out")));
	Pairs = FMath::Max(1, Pairs);
	PassFrames = FMath::Max(100, PassFrames);
	if (Scene == TEXT("mixed")) Count = 3;
	if ((Scene != TEXT("plant") && Scene != TEXT("character") && Scene != TEXT("mixed")) || Count < 1)
	{
		UE_LOG(LogDropSweatLoad, Error, TEXT("scène « %s » ou effectif %d invalide : -DropSweatLoad=plant|character|mixed -DropSweatLoadCount=n"), *Scene, Count);
		FPlatformMisc::RequestExit(false, TEXT("DropSweatLoad"));
		return;
	}
	if (!FApp::UseFixedTimeStep())
	{
		UE_LOG(LogDropSweatLoad, Warning, TEXT("pas fixe absent (-UseFixedTimeStep -FPS=60) : les passages ne verront pas les mêmes images"));
	}
	BuildScene();
	if (!bReady)
	{
		FPlatformMisc::RequestExit(false, TEXT("DropSweatLoad"));
		return;
	}
	Rows.Reserve(Pairs * 3 * PassFrames);
	ApplyState(0);
	UE_LOG(LogDropSweatLoad, Display, TEXT("charge : %s, %d supports, %d paires de %d images (+%d ignorées par passage), chauffe %d images, pas fixe %s (%.4f s)"),
		*Scene, Supports.Num(), Pairs, PassFrames, SkipFrames, WarmupFrames, FApp::UseFixedTimeStep() ? TEXT("oui") : TEXT("non"), FApp::GetFixedDeltaTime());
}

void ADropSweatLoadMode::BuildScene()
{
	UWorld* World = GetWorld();
	const bool bPlant = Scene == TEXT("plant");
	const bool bChar = Scene == TEXT("character");
	UDropSweatBinding* PlantB = nullptr;
	UDropSweatBinding* CharB = nullptr;
	UDropSweatBinding* LedgeB = nullptr;
	UMaterialInterface *LeafWet = nullptr, *LeafDry = nullptr, *SkinWet = nullptr, *SkinDry = nullptr, *HostWet = nullptr, *HostDry = nullptr;
	UAnimSequence* Anim = nullptr;
	bool bOk = true;
	if (bPlant)
	{
		PlantB = LoadAsset<UDropSweatBinding>(TEXT("/Game/DropSweatDemo/Plant/DSB_PlantLeafRain.DSB_PlantLeafRain"), Keep);
		LeafWet = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Plant/M_DropSweat_Leaf.M_DropSweat_Leaf"), Keep);
		LeafDry = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Bench/M_Bench_LeafDry.M_Bench_LeafDry"), Keep);
		bOk = PlantB && PlantB->Asset && LeafWet && LeafDry;
	}
	if (bChar || Scene == TEXT("mixed"))
	{
		CharB = LoadAsset<UDropSweatBinding>(TEXT("/Game/DropSweatDemo/Character/DSB_Character.DSB_Character"), Keep);
		SkinWet = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Character/MI_DropSweat_Skin.MI_DropSweat_Skin"), Keep);
		SkinDry = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Bench/MI_Bench_SkinDry.MI_Bench_SkinDry"), Keep);
		Anim = LoadAsset<UAnimSequence>(TEXT("/Game/DropSweatDemo/Character/SK_Character_Anim.SK_Character_Anim"), Keep);
		bOk = CharB && CharB->Asset && SkinWet && SkinDry && Anim;
	}
	if (Scene == TEXT("mixed"))
	{
		LedgeB = LoadAsset<UDropSweatBinding>(TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"), Keep);
		HostWet = LoadAsset<UMaterialInterface>(TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"), Keep);
		HostDry = LoadAsset<UMaterialInterface>(TEXT("/Game/DropSweatDemo/Bench/M_Bench_HostDry.M_Bench_HostDry"), Keep);
		bOk &= LedgeB && LedgeB->Asset && HostWet && HostDry;
	}
	if (!bOk) return;

	// repère : caméra à l'origine, regard vers +X, sol en z = 0 ; chaque support posé par le centre de ses bornes
	UDropSweatBinding* Main = bPlant ? PlantB : CharB;
	const FBoxSphereBounds MainB = MeshBounds(Main);
	const double R = MainB.SphereRadius;
	auto Polar = [](double D, double YawDeg, double Z) { const double Y = FMath::DegreesToRadians(YawDeg); return FVector(D * FMath::Cos(Y), D * FMath::Sin(Y), Z); };
	int32 Index = 0;
	auto Grid = [&](int32 N, double D0, double D1, double Yaw0, double Yaw1, UDropSweatBinding* B, UMaterialInterface* Wet, UMaterialInterface* Dry, UAnimSequence* A, const TCHAR* Group)
	{
		if (N <= 0) return;
		const FBoxSphereBounds BB = MeshBounds(B);
		const int32 RowsN = FMath::Max(1, FMath::RoundToInt(FMath::Sqrt(N / 3.0)));
		const int32 Cols = FMath::DivideAndRoundUp(N, RowsN);
		for (int32 K = 0; K < N; ++K)
		{
			const int32 Row = K / Cols, Col = K % Cols;
			const double D = RowsN > 1 ? D0 + (D1 - D0) * Row / (RowsN - 1) : (D0 + D1) * 0.5;
			// rangs décalés d'une demi-colonne : les supports du rang suivant passent entre ceux du premier
			const double Shift = (Row % 2) ? 0.5 : 0.0;
			const double Yaw = Cols > 1 ? Yaw0 + (Yaw1 - Yaw0) * FMath::Min(1.0, (Col + Shift) / (Cols - 1)) : (Yaw0 + Yaw1) * 0.5;
			const FVector Center = Polar(D, Yaw, BB.Origin.Z);
			AddSupport(Center - BB.Origin, FRotator::ZeroRotator, B, Wet, Dry, A, Group, Index++, Count);
		}
	};
	if (bPlant)
	{
		// 30 % proches (niveau 0 : moins de 57 cm de la sphère englobante à 2560 px de large), 40 % moyennes, 30 % hors champ
		const TArray<int32> G = Split(Count, { 0.3, 0.4, 0.3 });
		Grid(G[0], R + 20.0, R + 45.0, -26.0, 26.0, PlantB, LeafWet, LeafDry, nullptr, TEXT("proche"));
		Grid(G[1], R + 180.0, R + 400.0, -24.0, 24.0, PlantB, LeafWet, LeafDry, nullptr, TEXT("moyenne"));
		Grid(G[2], R + 60.0, R + 150.0, 150.0, 210.0, PlantB, LeafWet, LeafDry, nullptr, TEXT("hors champ"));
		Focus = Polar(R + 32.0, 0.0, MainB.Origin.Z);
	}
	else if (bChar)
	{
		// 20 % proches, 40 % intermédiaires (niveau 1), 40 % éloignés (niveau 2 au-delà de 4,6 m de la sphère)
		const TArray<int32> G = Split(Count, { 0.2, 0.4, 0.4 });
		Grid(G[0], R + 40.0, R + 40.0, -18.0, 18.0, CharB, SkinWet, SkinDry, Anim, TEXT("proche"));
		Grid(G[1], R + 150.0, R + 300.0, -22.0, 22.0, CharB, SkinWet, SkinDry, Anim, TEXT("intermédiaire"));
		Grid(G[2], R + 700.0, R + 1000.0, -24.0, 24.0, CharB, SkinWet, SkinDry, Anim, TEXT("éloigné"));
		Focus = Polar(R + 40.0, 0.0, MainB.Origin.Z);
	}
	else
	{
		// effectifs de l'essai Raider (6.3c) : vitre et appui proches au niveau 0, visage à 1,1 m au niveau 1
		const double RL = MeshBounds(LedgeB).SphereRadius;
		Count = 3;
		Grid(2, RL + 25.0, RL + 25.0, -14.0, 14.0, LedgeB, HostWet, HostDry, nullptr, TEXT("proche"));
		Grid(1, 110.0, 110.0, 0.0, 0.0, CharB, SkinWet, SkinDry, Anim, TEXT("intermédiaire"));
		Focus = Polar(RL + 25.0, 0.0, MeshBounds(LedgeB).Origin.Z);
	}
	ViewDistance = Focus.Size2D();

	// lumière de l'exemple (soleil en (0,4 ; 0,8 ; 0,5) du glTF), ombres actives comme en jeu, ciel de la pièce
	const FVector Sun = Main->GetSpace().Point(0.4, 0.8, 0.5).GetSafeNormal();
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
	// sol de 40 m
	if (UStaticMesh* Plane = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Plane.Plane")))
	{
		AStaticMeshActor* Floor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
		Floor->GetStaticMeshComponent()->SetStaticMesh(Plane);
		Floor->SetActorScale3D(FVector(40.0, 40.0, 1.0));
	}

	// caméra : champ vertical de 35° comme les captures, image 16:9 (champ horizontal 58,6°), exposition manuelle
	ACameraActor* Cam = World->SpawnActor<ACameraActor>(FVector::ZeroVector, FRotator::ZeroRotator);
	Camera = Cam->GetCameraComponent();
	Camera->SetConstraintAspectRatio(false);
	Camera->bOverrideAspectRatioAxisConstraint = true;
	Camera->SetAspectRatioAxisConstraint(AspectRatio_MaintainXFOV);
	Camera->SetFieldOfView(FMath::RadiansToDegrees(2.0 * FMath::Atan(FMath::Tan(FMath::DegreesToRadians(17.5)) * 16.0 / 9.0)));
	FPostProcessSettings& PP = Camera->PostProcessSettings;
	PP.bOverride_AutoExposureMethod = true;
	PP.AutoExposureMethod = AEM_Manual;
	PP.bOverride_AutoExposureApplyPhysicalCameraExposure = true;
	PP.AutoExposureApplyPhysicalCameraExposure = 0;
	PP.bOverride_AutoExposureBias = true;
	PP.AutoExposureBias = 0.f;
	Camera->PostProcessBlendWeight = 1.f;
	if (APlayerController* PC = World->GetFirstPlayerController()) PC->SetViewTarget(Cam);
	PlaceCamera(SkipFrames);

	TMap<FString, int32> Groups;
	for (const FSupport& S : Supports) Groups.FindOrAdd(S.Group)++;
	for (const TPair<FString, int32>& G : Groups)
	{
		UE_LOG(LogDropSweatLoad, Display, TEXT("charge : groupe %s, %d supports"), *G.Key, G.Value);
	}
	UE_LOG(LogDropSweatLoad, Display, TEXT("charge : rayon englobant %.1f cm, visée à %.1f cm, champ horizontal %.1f°"), R, ViewDistance, Camera->FieldOfView);
	bReady = Supports.Num() > 0;
}

void ADropSweatLoadMode::AddSupport(const FVector& Location, const FRotator& Rotation, UDropSweatBinding* Binding, UMaterialInterface* Wet, UMaterialInterface* Dry,
	UAnimSequence* Anim, const TCHAR* Group, int32 Index, int32 Total)
{
	UWorld* World = GetWorld();
	FSupport S;
	S.Binding = Binding;
	S.Wet = Wet;
	S.Dry = Dry;
	S.Anim = Anim;
	S.Group = Group;
	S.Light = Binding->GetSpace().Point(0.4, 0.8, 0.5).GetSafeNormal();
	// boucles et animations décalées : Seek(i × T / n)
	S.LoopOffset = float(Binding->Asset->LoopDuration * Index / FMath::Max(1, Total));
	S.AnimOffset = Anim ? float(Anim->GetPlayLength() * Index / FMath::Max(1, Total)) : 0.f;
	UObject* MeshObject = Binding->Mesh.LoadSynchronous();
	if (USkeletalMesh* SkMesh = Cast<USkeletalMesh>(MeshObject))
	{
		ASkeletalMeshActor* Actor = World->SpawnActor<ASkeletalMeshActor>(Location, Rotation);
		USkeletalMeshComponent* SK = Actor->GetSkeletalMeshComponent();
		SK->SetSkeletalMeshAsset(SkMesh);
		if (Anim) SK->PlayAnimation(Anim, true);
		S.Body = SK;
		S.Mesh = SK;
	}
	else if (UStaticMesh* StMesh = Cast<UStaticMesh>(MeshObject))
	{
		AStaticMeshActor* Actor = World->SpawnActor<AStaticMeshActor>(Location, Rotation);
		Actor->SetMobility(EComponentMobility::Movable);
		Actor->GetStaticMeshComponent()->SetStaticMesh(StMesh);
		S.Mesh = Actor->GetStaticMeshComponent();
	}
	else
	{
		return;
	}
	Supports.Add(S);
}

void ADropSweatLoadMode::EnsureDrops(FSupport& S)
{
	UMeshComponent* Mesh = S.Mesh.Get();
	if (S.Drops.IsValid() || !Mesh) return;
	// matériau d'origine (le composant y pose ses instances dynamiques)
	for (int32 Slot = 0; Slot < Mesh->GetNumMaterials(); ++Slot) Mesh->SetMaterial(Slot, S.Wet);
	AActor* MeshOwner = Mesh->GetOwner();
	UDropSweatComponent* D = NewObject<UDropSweatComponent>(MeshOwner, MakeUniqueObjectName(MeshOwner, UDropSweatComponent::StaticClass(), TEXT("DropSweat")));
	D->Asset = S.Binding->Asset;
	D->Binding = S.Binding;
	D->LightDirection = S.Light;
	D->SetupAttachment(Mesh);
	D->RegisterComponent();
	S.Drops = D;
}

void ADropSweatLoadMode::ApplyState(int32 State)
{
	for (FSupport& S : Supports)
	{
		UMeshComponent* Mesh = S.Mesh.Get();
		if (!Mesh) continue;
		if (State == 2)
		{
			// bare : composants retirés (leurs ISM avec eux), matériau sec
			if (UDropSweatComponent* D = S.Drops.Get()) D->DestroyComponent();
			S.Drops = nullptr;
			for (int32 Slot = 0; Slot < Mesh->GetNumMaterials(); ++Slot) Mesh->SetMaterial(Slot, S.Dry);
		}
		else
		{
			EnsureDrops(S);
			if (UDropSweatComponent* D = S.Drops.Get()) D->ForcedLod = State == 1 ? 2 : -1;
		}
	}
	SeekAll();
}

void ADropSweatLoadMode::SeekAll()
{
	for (FSupport& S : Supports)
	{
		if (USkeletalMeshComponent* Body = S.Body.Get())
		{
			Body->SetPosition(S.AnimOffset, false);
		}
		if (UDropSweatComponent* D = S.Drops.Get()) D->Seek(S.LoopOffset);
	}
}

void ADropSweatLoadMode::PlaceCamera(int32 F)
{
	if (!Camera) return;
	AActor* Cam = Camera->GetOwner();
	const double Height = Focus.Z + 0.15 * ViewDistance;
	if (F < LookBackFrames)
	{
		// les supports hors champ sont vus une fois, puis suspendus par le composant (comme dans un jeu)
		Cam->SetActorLocationAndRotation(FVector(0, 0, Height), FRotator(-8.0, 180.0, 0.0));
		return;
	}
	// travelling latéral et léger tangage, une période par passage mesuré : fonction du seul numéro d'image
	const double Phase = 2.0 * PI * double(F - SkipFrames) / double(PassFrames);
	const double Amp = 0.3 * ViewDistance;
	const FVector Eye(0.0, Amp * FMath::Sin(Phase), Height + 0.05 * ViewDistance * FMath::Sin(2.0 * Phase));
	const FVector Look = Focus + FVector(0.0, 0.5 * Amp * FMath::Sin(Phase), 0.0);
	Cam->SetActorLocationAndRotation(Eye, (Look - Eye).Rotation());
}

void ADropSweatLoadMode::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	if (!bReady) return;
	const double Now = FPlatformTime::Seconds();
	const double DtMs = LastTime > 0 ? (Now - LastTime) * 1000.0 : 0.0;
	LastTime = Now;
	// compilations de shaders à la demande : l'image ne compte pas, la séquence attend
	if (GShaderCompilingManager && GShaderCompilingManager->IsCompiling()) return;

	if (Pass < 0)
	{
		// chauffe à l'état full, caméra du passage
		PlaceCamera(Frame % (SkipFrames + PassFrames));
		if (++Frame < WarmupFrames) return;
		Pass = 0;
		Frame = 0;
		ApplyState(0);
		PlaceCamera(0);
		TRACE_BEGIN_REGION(RegionNames[0]);
		return;
	}
	const int32 State = Pass % 3;
	// valeurs lues à l'image F : celles de l'image F − 1 (GPU : une à trois images plus tôt), d'où les images ignorées
	if (Frame >= SkipFrames)
	{
		if (!bLoggedView)
		{
			bLoggedView = true;
			FVector2D Size(0, 0);
			if (UGameViewportClient* V = GetWorld()->GetGameViewport()) V->GetViewportSize(Size);
			UE_LOG(LogDropSweatLoad, Display, TEXT("charge : vue %.0f × %.0f"), Size.X, Size.Y);
		}
		Record(State, DtMs);
	}
	if (++Frame < SkipFrames + PassFrames)
	{
		PlaceCamera(Frame);
		return;
	}
	// fin de passage
	TRACE_END_REGION(RegionNames[State]);
	++Pass;
	Frame = 0;
	if (Pass >= Pairs * 3)
	{
		Finish();
		return;
	}
	ApplyState(Pass % 3);
	PlaceCamera(0);
	TRACE_BEGIN_REGION(RegionNames[Pass % 3]);
}

void ADropSweatLoadMode::Record(int32 State, double FrameMs)
{
	FRow& Row = Rows.AddDefaulted_GetRef();
	Row.Pair = Pass / 3 + 1;
	Row.State = State;
	Row.Frame = Frame;
	double* V = Row.Values;
	for (int32 I = 0; I < NumColumns; ++I) V[I] = std::numeric_limits<double>::quiet_NaN();
	V[DtMs] = FrameMs;
	V[GameMs] = FPlatformTime::ToMilliseconds(GGameThreadTime);
	V[RenderMs] = FPlatformTime::ToMilliseconds(GRenderThreadTime);
	V[GpuMs] = FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles(0));
	V[DrawCalls] = GNumDrawCallsRHI[0];
	V[Triangles] = GNumPrimitivesDrawnRHI[0];
	V[MemMb] = double(FPlatformMemory::GetStats().UsedPhysical) / (1024.0 * 1024.0);
	double NumVisible = 0;
	for (const FSupport& S : Supports)
	{
		// dessiné dans les 6 dernières images (la date de rendu est posée par le fil de rendu, une à deux images plus tard)
		if (const UMeshComponent* Mesh = S.Mesh.Get()) NumVisible += Mesh->WasRecentlyRendered(0.1f) ? 1 : 0;
	}
	V[Visible] = NumVisible;
	if (State == 2) return; // bare : colonnes du composant sans objet
	double Sum[NumColumns] = {};
	for (const FSupport& S : Supports)
	{
		const UDropSweatComponent* D = S.Drops.Get();
		if (!D) continue;
		Sum[EvalMs] += D->GetStatEvalMs();
		Sum[UpdateMs] += D->GetStatUpdateMs();
		Sum[MaterialMs] += D->GetStatMaterialMs();
		Sum[AsyncMs] += D->GetStatAsyncMs();
		Sum[DropsN] += D->GetStatInstances();
		Sum[Written] += D->GetStatWritten();
		Sum[Runs] += D->GetStatRuns();
		Sum[Paused] += D->IsPaused() ? 1 : 0;
		const int32 L = FMath::Clamp(D->GetLod(), 0, 2);
		Sum[Lod0 + L] += 1;
	}
	for (int32 I : { EvalMs, UpdateMs, MaterialMs, AsyncMs, DropsN, Written, Runs, Paused, Lod0, Lod1, Lod2 }) V[I] = Sum[I];
	// PushMs : pas de pont Niagara dans ce banc, colonne vide
}

void ADropSweatLoadMode::Finish()
{
	const FString Date = FDateTime::Now().ToString(TEXT("%Y%m%d-%H%M%S"));
	const FString Path = FPaths::Combine(OutDir, FString::Printf(TEXT("load-ue-%s-%d-%s.csv"), *Scene, Count, *Date));
	FString Csv;
	Csv.Reserve(Rows.Num() * 160);
	Csv += CsvHeader;
	Csv += TEXT("\n");
	for (const FRow& Row : Rows)
	{
		Csv += FString::Printf(TEXT("ue,%s,%d,%d,%s,%d"), *Scene, Count, Row.Pair, StateNames[Row.State], Row.Frame);
		for (int32 I = 0; I < NumColumns; ++I)
		{
			const double X = Row.Values[I];
			if (FMath::IsNaN(X)) Csv += TEXT(",");
			else if (I == DtMs || I == GameMs || I == RenderMs || I == GpuMs || I == EvalMs || I == UpdateMs || I == MaterialMs || I == AsyncMs || I == PushMs)
				Csv += FString::Printf(TEXT(",%.4f"), X);
			else if (I == MemMb) Csv += FString::Printf(TEXT(",%.1f"), X);
			else Csv += FString::Printf(TEXT(",%.0f"), X);
		}
		Csv += TEXT("\n");
	}
	IFileManager::Get().MakeDirectory(*OutDir, true);
	const bool bSaved = FFileHelper::SaveStringToFile(Csv, *Path, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
	// résumé au journal : moyennes par état, toutes paires confondues
	for (int32 S = 0; S < 3; ++S)
	{
		double N = 0, Game = 0, Gpu = 0, Dt = 0, Drops = 0;
		for (const FRow& Row : Rows)
		{
			if (Row.State != S) continue;
			N += 1;
			Game += Row.Values[GameMs];
			Gpu += Row.Values[GpuMs];
			Dt += Row.Values[DtMs];
			Drops += FMath::IsNaN(Row.Values[DropsN]) ? 0 : Row.Values[DropsN];
		}
		if (N > 0)
		{
			UE_LOG(LogDropSweatLoad, Display, TEXT("charge %s : %.0f images, image %.3f ms, fil de jeu %.3f ms, GPU %.3f ms, %.0f gouttes (moyennes)"),
				StateNames[S], N, Dt / N, Game / N, Gpu / N, Drops / N);
		}
	}
	if (bSaved)
	{
		UE_LOG(LogDropSweatLoad, Display, TEXT("charge : CSV %s (%d lignes)"), *Path, Rows.Num());
	}
	else
	{
		UE_LOG(LogDropSweatLoad, Error, TEXT("charge : écriture impossible de %s"), *Path);
	}
	FPlatformMisc::RequestExit(false, TEXT("DropSweatLoad"));
}
