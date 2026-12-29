#include "DropSweatComponent.h"

#include "Async/ParallelFor.h"
#include "GameFramework/Actor.h"
#include "HAL/IConsoleManager.h"
#include "Misc/App.h"
#include "Misc/ScopeExit.h"
#include <limits>
#include "Camera/PlayerCameraManager.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/MeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Animation/AnimSingleNodeInstance.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/SkinnedMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatLog.h"
#include "DropSweatMeshes.h"
#include "Engine/GameViewportClient.h"
#include "Engine/SkinnedAsset.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "HAL/PlatformTime.h"
#include "Materials/MaterialParameters.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "MeshDescription.h"
#include "UObject/StrongObjectPtr.h"
#include "UObject/UObjectIterator.h"

DECLARE_CYCLE_STAT(TEXT("DropSweat Evaluate"), STAT_DropSweatEvaluate, STATGROUP_DropSweat);
DECLARE_CYCLE_STAT(TEXT("DropSweat Instances"), STAT_DropSweatInstances, STATGROUP_DropSweat);
DECLARE_CYCLE_STAT(TEXT("DropSweat Materials"), STAT_DropSweatMaterials, STATGROUP_DropSweat);
DECLARE_DWORD_ACCUMULATOR_STAT(TEXT("DropSweat Drops"), STAT_DropSweatDrops, STATGROUP_DropSweat);

// évaluation en tâche de fond, reprise en TG_PostUpdateWork ; lancée en TG_PrePhysics pour un support non skinné, au début
// de TG_PostUpdateWork (pose de l'image connue) pour un support squelettique : plusieurs personnages en même temps
static int32 GDropSweatAsync = 1;
static FAutoConsoleVariableRef CVarDropSweatAsync(TEXT("DropSweat.Async"), GDropSweatAsync,
	TEXT("1 : évaluation et préparation des instances en tâche de fond pendant l'image (jeu seulement) ; 0 : tout dans le tick du composant."));

namespace
{
	/**
	 * Repère de secours sans liaison : celui de l'import glTF par Interchange (GLTF::ConvertVec3, (X, Z, Y) : réflexion
	 * main droite → main gauche) et du mètre au centimètre. Confirmé par la recherche de liaison sur ledge.glb.
	 */
	FDropSweatSpace FallbackSpace()
	{
		FDropSweatSpace S;
		S.Axis = FIntVector3(0, 2, 1);
		S.Sign = FVector3f(1.f, 1.f, 1.f);
		S.Scale = 100.0;
		return S;
	}

	FVector3d ToD(const FVector4f& V) { return FVector3d(V.X, V.Y, V.Z); }

	const TCHAR* DefaultDropMaterial = TEXT("/DropSweat/Materials/M_DropSweat_Drop.M_DropSweat_Drop");

	bool HasScalar(const UMaterialInterface* M, const TCHAR* Name)
	{
		float V;
		return M && M->GetScalarParameterValue(FHashedMaterialParameterInfo(Name), V);
	}

	// paramètres DropSweat_* des matériaux pilotés : indices de FMaterialCache::Scalars et noms, construits une fois
	enum EScalar { ContactAngle, DrawnContact, CapillaryLen, SagS, DirectLightS, CausticGainS, RimSideS, RimViewS,
		LoopTimeS, LoopSeconds, DryTime, MetersPerUV, UVStretchU, UVStretchV, UVChannel, IntensityS, DrynessS,
		FrostS, CondensationS, FogAgeS, MicroMask, WetOverride, AbsorbMinS, NumScalars };
	const FName& ScalarName(int32 Index)
	{
		static const FName Names[NumScalars] = { TEXT("DropSweat_ContactAngle"), TEXT("DropSweat_DrawnContact"), TEXT("DropSweat_CapillaryLength"),
			TEXT("DropSweat_Sag"), TEXT("DropSweat_DirectLight"), TEXT("DropSweat_CausticGain"), TEXT("DropSweat_RimSide"), TEXT("DropSweat_RimView"),
			TEXT("DropSweat_LoopTime"), TEXT("DropSweat_LoopSeconds"), TEXT("DropSweat_DryTime"), TEXT("DropSweat_MetersPerUV"),
			TEXT("DropSweat_UVStretchU"), TEXT("DropSweat_UVStretchV"), TEXT("DropSweat_UVChannel"), TEXT("DropSweat_Intensity"), TEXT("DropSweat_Dryness"), TEXT("DropSweat_Frost"), TEXT("DropSweat_Condensation"),
			TEXT("DropSweat_FogAge"), TEXT("DropSweat_MicroMask"), TEXT("DropSweat_WetOverride"),
			TEXT("DropSweat_AbsorbMin") };
		return Names[Index];
	}

	/** Rotation dont les axes X, Y, Z sont T, N × T, N (N et T unitaires et orthogonaux). */
	FQuat Basis(const FVector3d& T, const FVector3d& N)
	{
		const FVector3d B = FVector3d::CrossProduct(N, T);
		return FMatrix(T, B, N, FVector3d::ZeroVector).ToQuat();
	}

	/** Une tangente : projection de D dans le plan de N, sinon un axe quelconque perpendiculaire. */
	FVector3d Tangent(const FVector3d& N, const FVector3d& D)
	{
		const FVector3d Tp = D - N * FVector3d::DotProduct(D, N);
		if (Tp.SizeSquared() > 1e-12) return Tp.GetUnsafeNormal();
		const FVector3d Alt = FMath::Abs(N.Z) < 0.9 ? FVector3d(0, 0, 1) : FVector3d(1, 0, 0);
		return FVector3d::CrossProduct(N, Alt).GetSafeNormal();
	}
}

UDropSweatComponent::UDropSweatComponent()
{
	PrimaryComponentTick.bCanEverTick = true;
	PrimaryComponentTick.bStartWithTickEnabled = true;
	PrimaryComponentTick.TickGroup = TG_PostUpdateWork;
	KickTick.bCanEverTick = true;
	KickTick.bStartWithTickEnabled = true;
	KickTick.TickGroup = TG_PrePhysics;
	SkinnedKickTick.bCanEverTick = true;
	SkinnedKickTick.bStartWithTickEnabled = true;
	SkinnedKickTick.TickGroup = TG_PostUpdateWork;
	SkinnedKickTick.bHighPriority = true; // tous les lancements du groupe passent avant la première reprise
	SkinnedKickTick.bAfterPose = true;
	bTickInEditor = true;
	bAutoActivate = true;
}

UMeshComponent* UDropSweatComponent::GetTargetMeshComponent() const
{
	if (UMeshComponent* Mesh = Cast<UMeshComponent>(TargetMesh.GetComponent(GetOwner()))) return Mesh;
	return Cast<UMeshComponent>(GetAttachParent());
}

void UDropSweatComponent::OnRegister()
{
	Super::OnRegister();
	if (bRenderWithInstancedMesh) EnsureRenderComponents();
}

void UDropSweatComponent::OnUnregister()
{
	// évaluation en cours abandonnée : les emplacements sont remis à zéro avec les ISM
	WaitAsync();
	AsyncTask = UE::Tasks::FTask();
	AsyncState = EAsyncState::Idle;
	bRefreshRequested = false;
	CancelFrostPrep();
	DestroyRenderComponents();
	// composant retiré ou détruit : le support ne garde ni eau ni givre (réécrits à la mise à jour qui suit un réenregistrement)
	DryHostMaterials();
	Super::OnUnregister();
}

void UDropSweatComponent::BeginPlay()
{
	Super::BeginPlay();
	if (UMeshComponent* Mesh = GetTargetMeshComponent())
	{
		// la pose de la cible doit être à jour avant l'évaluation (support squelettique, jalon 3.6)
		PrimaryComponentTick.AddPrerequisite(Mesh, Mesh->PrimaryComponentTick);
	}
	bHasPrev = false;
	bSeenRendered = false;
	UnseenSeconds = 0;
	if (bPrewarmFrost) PrepareFrost();
	Refresh();
}

void UDropSweatComponent::Seek(float Seconds)
{
	SettleAsync();
	// boucle de l'asset courant, même remplacé ou réimporté depuis la dernière évaluation
	const double L = EnsureEvaluator() ? Evaluator->GetLoopSeconds() : 0.0;
	if (!FMath::IsFinite(Seconds)) Seconds = 0.f;
	LoopTime = L > 0 ? float(FMath::Fmod(FMath::Fmod(double(Seconds), L) + L, L)) : 0.f;
	bHasPrev = false;
	if (Evaluator) Evaluator->ResetPlayback();
	FrostHold.Reset();
	SlotStamp += 2;
}

void UDropSweatComponent::Refresh()
{
	if (bBroadcasting)
	{
		// demandé par un abonné d'OnEvaluated : la mise à jour en cours s'achève d'abord (ses instances ne sont pas écrites)
		bRefreshRequested = true;
		return;
	}
	SettleAsync();
	UpdateNow();
	RunRequestedRefresh();
}

void UDropSweatComponent::UpdateNow()
{
	Evaluate(0.f, false);
	if (!IsRegistered()) return; // détruit par un abonné : rien à recréer
	UpdateInstances();
	UpdateAutoDirectLight(0.f);
	UpdateMaterials();
}

void UDropSweatComponent::RunRequestedRefresh()
{
	if (!bRefreshRequested) return;
	if (IsRegistered()) UpdateNow();
	// demande répétée pendant cette mise à jour : oubliée, sinon un abonné qui demande toujours bloquerait le jeu
	bRefreshRequested = false;
}

void UDropSweatComponent::BroadcastFrame()
{
	TGuardValue<bool> Guard(bBroadcasting, true);
	OnEvaluated.Broadcast(Frame);
}

void UDropSweatComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
	Super::TickComponent(DeltaTime, TickType, ThisTickFunction);
	const EAsyncState State = AsyncState;
	AsyncState = EAsyncState::Idle;
	if (State == EAsyncState::Launched)
	{
		UpdateAutoDirectLight(DeltaTime);
		FinishAsync();
		return;
	}
	// suspendue au lancement, ou déjà conclue par Seek ou Refresh : le temps a avancé
	if (State != EAsyncState::Idle) return;
	const float Dt = bAutoPlay ? DeltaTime : 0.f;
	if (PauseIfNotRendered(Dt, DeltaTime))
	{
		RunRequestedRefresh();
		return;
	}
	bPaused = false;
	// le gel avance au temps réel, même boucle en pause (captures figées, ralenti)
	FrostDeltaSeconds = DeltaTime;
	Evaluate(Dt, true);
	if (IsRegistered())
	{
		UpdateInstances();
		UpdateAutoDirectLight(DeltaTime);
		UpdateMaterials();
	}
	StatAsyncMs = 0;
	RunRequestedRefresh();
}

bool UDropSweatComponent::PauseIfNotRendered(float Dt, float RealDt)
{
	const UWorld* World = GetWorld();
	const UMeshComponent* Mesh = GetTargetMeshComponent();
	if (!bPauseWhenNotRendered || !World || !World->IsGameWorld() || !Mesh) return false;
	// hors champ ou caché : le temps avance, rien n'est évalué ni réécrit (reprise sans rafale d'impacts)
	const bool bRendered = Mesh->WasRecentlyRendered(0.25f);
	bSeenRendered |= bRendered;
	if (bRendered) return false;
	if (!bSeenRendered)
	{
		// jamais vu : quelques images pour que les gouttes soient en place si le support apparaît, puis suspendu aussi
		UnseenSeconds += RealDt;
		if (UnseenSeconds < UnseenGraceSeconds) return false;
	}
	AdvanceTime(Dt);
	bHasPrev = false;
	const bool bWasPaused = bPaused;
	bPaused = true;
	StatEvalMs = StatUpdateMs = StatAsyncMs = StatMaterialMs = 0;
	if (!bWasPaused)
	{
		// la dernière trame reste lisible et poussée (pont Niagara) : sans ses impacts, sinon l'éclaboussure se répète
		Frame.Impacts.Reset();
		if (bFrameLive) BroadcastFrame();
	}
	return true;
}

bool UDropSweatComponent::IsTargetSkinned() const
{
	// support squelettique : pose de l'image (et horloge de l'animation) connues seulement après sa mise à jour
	return Cast<USkinnedMeshComponent>(GetTargetMeshComponent()) != nullptr;
}

void UDropSweatComponent::RegisterComponentTickFunctions(bool bRegister)
{
	Super::RegisterComponentTickFunctions(bRegister);
	for (FDropSweatKickTickFunction* Kick : { &KickTick, &SkinnedKickTick })
	{
		if (bRegister)
		{
			if (!Kick->IsTickFunctionRegistered() && SetupActorComponentTickFunction(Kick))
			{
				Kick->Target = this;
				// la reprise suit toujours le lancement de la même image
				PrimaryComponentTick.AddPrerequisite(this, *Kick);
			}
		}
		else if (Kick->IsTickFunctionRegistered())
		{
			PrimaryComponentTick.RemovePrerequisite(this, *Kick);
			Kick->UnRegisterTickFunction();
		}
	}
}

void UDropSweatComponent::BeginDestroy()
{
	WaitAsync();
	AsyncTask = UE::Tasks::FTask();
	CancelFrostPrep();
	Super::BeginDestroy();
}

void FDropSweatKickTickFunction::ExecuteTick(float DeltaTime, ELevelTick TickType, ENamedThreads::Type CurrentThread, const FGraphEventRef& MyCompletionGraphEvent)
{
	FActorComponentTickFunction::ExecuteTickHelper(Target, Target && Target->bTickInEditor, DeltaTime, TickType, [this](float DilatedTime)
	{
		Target->KickAsync(DilatedTime, bAfterPose);
	});
}

FString FDropSweatKickTickFunction::DiagnosticMessage()
{
	return Target ? Target->GetFullName() + TEXT("[KickAsync]") : TEXT("<null>[KickAsync]");
}

FName FDropSweatKickTickFunction::DiagnosticContext(bool bDetailed)
{
	return FName(TEXT("DropSweatKickAsync"));
}

bool UDropSweatComponent::HasLatePrerequisite()
{
	for (const FTickPrerequisite& P : PrimaryComponentTick.GetPrerequisites())
	{
		const FTickFunction* F = P.Get();
		if (F && F != &KickTick && F != &SkinnedKickTick && FMath::Max(F->TickGroup, F->EndTickGroup) >= TG_PostUpdateWork) return true;
	}
	return false;
}

void UDropSweatComponent::KickAsync(float DeltaTime, bool bAfterPose)
{
	const UWorld* World = GetWorld();
	if (AsyncState != EAsyncState::Idle || GDropSweatAsync <= 0 || !FApp::ShouldUseThreadingForPerformance() || !World || !World->IsGameWorld()) return;
	if (!PrimaryComponentTick.IsTickFunctionEnabled() || IsTargetSkinned() != bAfterPose) return;
	// le jeu a placé ce composant derrière un tick du même groupe (pose corrigée tard) : le tick principal l'attend, seul
	if (bAfterPose && HasLatePrerequisite()) return;
	// tick espacé : la reprise ne suit plus chaque lancement, une seule image de temps serait jouée par intervalle
	if (PrimaryComponentTick.TickInterval > 0.f) return;
	const double T0 = FPlatformTime::Seconds();
	const float Dt = bAutoPlay ? DeltaTime : 0.f;
	if (PauseIfNotRendered(Dt, DeltaTime))
	{
		AsyncState = EAsyncState::Paused;
		RunRequestedRefresh();
		return;
	}
	bPaused = false;
	FrostDeltaSeconds = DeltaTime;
	AsyncJob = FEvalJob();
	// sans fichier : le tick principal suit le chemin synchrone (trame vide)
	if (!BeginEvaluate(Dt, true, AsyncJob)) return;
	AsyncJob.bInstances = PrepareRender();
	AsyncJob.Contact = GetContactAngle();
	AsyncJob.DrawnContact = GetDrawnCapContactAngle();
	AsyncJob.UploadPxPerCm = GetUploadPxPerCm();
	AsyncState = EAsyncState::Launched;
	// la tâche n'écrit que la trame, l'évaluateur, le maintien du gel et les emplacements : aucun objet du moteur
	AsyncTask = UE::Tasks::Launch(TEXT("DropSweat_Async"), [this]()
	{
		TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Async);
		const double S = FPlatformTime::Seconds();
		RunEvaluate(AsyncJob);
		if (AsyncJob.bInstances) PrepareInstances(AsyncJob.Contact, AsyncJob.DrawnContact, AsyncJob.UploadPxPerCm);
		AsyncJob.TaskMs = (FPlatformTime::Seconds() - S) * 1e3;
	}, UE::Tasks::ETaskPriority::High);
	AsyncKickMs = (FPlatformTime::Seconds() - T0) * 1e3;
}

void UDropSweatComponent::FinishAsync()
{
	const double T0 = FPlatformTime::Seconds();
	{
		SCOPE_CYCLE_COUNTER(STAT_DropSweatEvaluate);
		TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Wait);
		AsyncTask.Wait();
		AsyncTask = UE::Tasks::FTask();
	}
	// lancement et attente ; OnEvaluated (pont Niagara) a sa propre mesure, comme sur le chemin synchrone
	StatEvalMs = AsyncKickMs + (FPlatformTime::Seconds() - T0) * 1e3;
	StatAsyncMs = AsyncJob.TaskMs;
	EndEvaluate(AsyncJob);
	if (!IsRegistered()) return; // détruit par un abonné : plus d'ISM, support déjà sec
	const double T1 = FPlatformTime::Seconds();
	if (AsyncJob.bInstances)
	{
		SCOPE_CYCLE_COUNTER(STAT_DropSweatInstances);
		FlushInstances();
		StatUpdateMs = (FPlatformTime::Seconds() - T1) * 1e3;
	}
	else
	{
		StatUpdateMs = 0;
	}
	UpdateMaterials();
	RunRequestedRefresh();
}

void UDropSweatComponent::SettleAsync()
{
	if (AsyncState != EAsyncState::Launched) return;
	// conclue avant la diffusion : un abonné qui rappelle Seek ou SyncToClipTime ne la relance pas
	AsyncState = EAsyncState::Consumed;
	FinishAsync();
}

double UDropSweatComponent::AdvanceTime(float DeltaSeconds)
{
	const double L = Evaluator ? Evaluator->GetLoopSeconds() : 0.0;
	if (L <= 0) return 0.0;
	// support animé : le temps suit l'horloge de l'animation (lecture en cours seulement ; Seek et Refresh gardent la main)
	double Clip = 0.0;
	if (DeltaSeconds != 0.f && bFollowAnimation && GetAnimationClipTime(Clip))
	{
		const double Previous = LoopTime;
		LoopTime = float(LoopTimeFromClip(Clip, Previous, Asset->PoseDuration, Asset->PoseCycles, GetForcingSeconds(), L));
		// avance la plus courte, signée (clip joué à l'envers : pas d'impacts)
		return FMath::Fmod(FMath::Fmod(LoopTime - Previous, L) + 1.5 * L, L) - 0.5 * L;
	}
	double Advance = double(DeltaSeconds) * TimeScale;
	if (!FMath::IsFinite(Advance)) Advance = 0.0;
	LoopTime = float(FMath::Fmod(FMath::Fmod(double(LoopTime) + Advance, L) + L, L));
	return Advance;
}

double UDropSweatComponent::ClipTimeAt(double Tau, double ClipDuration, int32 Cycles, double ForcingSeconds)
{
	if (!(ClipDuration > 0) || Cycles < 1 || !(ForcingSeconds > 0)) return -1.0;
	const double X = Tau / ForcingSeconds * Cycles;
	return (X - FMath::FloorToDouble(X)) * ClipDuration;
}

double UDropSweatComponent::LoopTimeFromClip(double Clip, double Previous, double ClipDuration, int32 Cycles, double ForcingSeconds, double LoopSeconds)
{
	if (!(ClipDuration > 0) || Cycles < 1 || !(ForcingSeconds > 0) || !(LoopSeconds > 0)) return Previous;
	// le clip revient toutes les ForcingSeconds / Cycles secondes de boucle : copie la plus proche de l'instant précédent
	const double S = ForcingSeconds / Cycles;
	const double T0 = FMath::Clamp(Clip, 0.0, ClipDuration) / ClipDuration * S;
	const double K = FMath::FloorToDouble((Previous - T0) / S + 0.5); // Math.round de TypeScript
	const double T = T0 + K * S;
	return FMath::Fmod(FMath::Fmod(T, LoopSeconds) + LoopSeconds, LoopSeconds);
}

double UDropSweatComponent::GetForcingSeconds() const
{
	if (!Asset || !Asset->IsValidFile()) return 0.0;
	const FDropSweatMeta& M = Asset->GetFile().Meta;
	return M.TickRate > 0 ? double(M.ForcingPeriod > 0 ? M.ForcingPeriod : M.LoopTicks) / M.TickRate : 0.0;
}

bool UDropSweatComponent::GetAnimationClipTime(double& OutClip) const
{
	if (!Asset || Asset->PoseCycles < 1 || !(Asset->PoseDuration > 0)) return false;
	const USkeletalMeshComponent* SK = Cast<USkeletalMeshComponent>(GetTargetMeshComponent());
	const UAnimSingleNodeInstance* Single = SK && SK->GetAnimationMode() == EAnimationMode::AnimationSingleNode ? SK->GetSingleNodeInstance() : nullptr;
	if (!Single) return false;
	OutClip = Single->GetCurrentTime();
	return true;
}

float UDropSweatComponent::GetClipTime() const
{
	if (!Asset || Asset->PoseCycles < 1) return -1.f;
	return float(ClipTimeAt(LoopTime, Asset->PoseDuration, Asset->PoseCycles, GetForcingSeconds()));
}

void UDropSweatComponent::SyncToClipTime(float ClipSeconds)
{
	SettleAsync();
	if (!EnsureEvaluator() || Asset->PoseCycles < 1 || !FMath::IsFinite(ClipSeconds)) return;
	const double L = Evaluator->GetLoopSeconds();
	LoopTime = float(LoopTimeFromClip(ClipSeconds, LoopTime, Asset->PoseDuration, Asset->PoseCycles, GetForcingSeconds(), L));
}

int32 UDropSweatComponent::SelectLod(double PxPerMm, int32 Current, double Lod1, double Lod2, double Hysteresis)
{
	// entrée dans un niveau plus grossier sous le seuil, retour au-dessus du seuil × (1 + marge) (DropSweatPlayer)
	const double K = 1.0 + FMath::Max(0.0, Hysteresis);
	int32 L = FMath::Clamp(Current, 0, 2);
	if (L == 0 && PxPerMm < Lod1) L = 1;
	if (L == 1 && PxPerMm >= Lod1 * K) L = 0;
	if (L == 1 && PxPerMm < Lod2) L = 2;
	if (L == 2 && PxPerMm >= Lod2 * K) L = PxPerMm >= Lod1 * K ? 0 : 1;
	return L;
}

void UDropSweatComponent::FadeBySize(FDropSweatFrame& F, double PxPerCm, double DropMinPixels)
{
	// rayon × smoothstep(min, 2 min, diamètre en pixels) ; les gouttes éteintes sortent de la trame (tableaux compactés)
	const double Lo = FMath::Max(DropMinPixels, 1e-6);
	int32 Out = 0;
	for (int32 I = 0; I < F.Num; ++I)
	{
		const double X = FMath::Clamp((2.0 * F.PosRadius[I].W * PxPerCm - Lo) / Lo, 0.0, 1.0);
		const float S = float(X * X * (3.0 - 2.0 * X));
		if (S * F.Misc[I].X <= 0.f) continue;
		if (Out != I)
		{
			F.PosRadius[Out] = F.PosRadius[I];
			F.NormalStretch[Out] = F.NormalStretch[I];
			F.DirPend[Out] = F.DirPend[I];
			F.Misc[Out] = F.Misc[I];
			F.Id[Out] = F.Id[I];
			F.Kind[Out] = F.Kind[I];
			F.Time[Out] = F.Time[I];
			F.Source[Out] = F.Source[I];
			if (F.AnchorTri.Num() >= F.Num && F.AnchorUV.Num() >= F.Num)
			{
				F.AnchorTri[Out] = F.AnchorTri[I];
				F.AnchorUV[Out] = F.AnchorUV[I];
			}
		}
		F.Misc[Out].X *= S;
		++Out;
	}
	F.Num = Out;
}

namespace
{
	// Distance (cm) entre un point monde et la boîte englobante du support : boîte locale orientée pour un maillage
	// statique (évite le gonflement en rotation et le blocage dans la sphère des supports plats ou longs), boîte
	// monde sinon (maillage squelettique animé).
	double DistanceToHostBox(const UMeshComponent* Mesh, const FBoxSphereBounds& WorldBounds, const FVector& Point)
	{
		if (const UStaticMeshComponent* SM = Cast<UStaticMeshComponent>(Mesh))
		{
			if (const UStaticMesh* StaticMesh = SM->GetStaticMesh())
			{
				const FBox LocalBox = StaticMesh->GetBoundingBox();
				const FTransform& T = SM->GetComponentTransform();
				if (LocalBox.IsValid && T.GetScale3D().GetAbsMin() > UE_SMALL_NUMBER)
				{
					const FVector LocalPt = T.InverseTransformPosition(Point);
					const FVector Closest = T.TransformPosition(LocalBox.GetClosestPointTo(LocalPt));
					return FVector::Dist(Point, Closest);
				}
			}
		}
		return FMath::Sqrt(FMath::Max(0.0, WorldBounds.ComputeSquaredDistanceFromBoxToPoint(Point)));
	}
}

bool UDropSweatComponent::GetViewScale(double& OutPxPerMm, double& OutDistance) const
{
	const UWorld* World = GetWorld();
	if (!World) return false;
	const UMeshComponent* Mesh = GetTargetMeshComponent();
	const FBoxSphereBounds B = Mesh ? Mesh->Bounds : Bounds;
	// vue : caméra du premier joueur (jeu), sinon la vue dessinée la plus proche (éditeur), champ supposé de 90°
	double Dist = 0.0;
	double Fov = 90.0;
	const APlayerController* PC = World->GetFirstPlayerController();
	if (PC && PC->PlayerCameraManager)
	{
		Dist = DistanceToHostBox(Mesh, B, PC->PlayerCameraManager->GetCameraLocation());
		Fov = PC->PlayerCameraManager->GetFOVAngle();
	}
	else if (World->ViewLocationsRenderedLastFrame.Num())
	{
		Dist = DistanceToHostBox(Mesh, B, World->ViewLocationsRenderedLastFrame[0]);
		for (int32 I = 1; I < World->ViewLocationsRenderedLastFrame.Num(); ++I)
		{
			Dist = FMath::Min(Dist, DistanceToHostBox(Mesh, B, World->ViewLocationsRenderedLastFrame[I]));
		}
	}
	else
	{
		return false;
	}
	FVector2D Size(1920.0, 1080.0);
	if (UGameViewportClient* Viewport = World->GetGameViewport()) Viewport->GetViewportSize(Size);
	if (Size.X <= 0) Size.X = 1920.0;
	// champ horizontal d'Unreal : pixels par cm = largeur / (2 d tan(champ / 2)), d jusqu'à la boîte englobante
	OutDistance = FMath::Max(0.1, Dist);
	const double Tan = FMath::Tan(FMath::DegreesToRadians(FMath::Clamp(Fov, 1.0, 170.0)) * 0.5);
	OutPxPerMm = Size.X / (2.0 * OutDistance * Tan) * 0.1;
	return true;
}

int32 UDropSweatComponent::ComputeLod()
{
	double Px = 0, Distance = 0;
	const bool bView = GetViewScale(Px, Distance);
	StatPxPerMm = bView ? Px : 0.0;
	if (ForcedLod >= 0) return FMath::Clamp(ForcedLod, 0, 2);
	if (!bView) return 0;
	int32 L = SelectLod(Px, Lod, Lod1PxPerMm, Lod2PxPerMm, LodHysteresis);
	if (MaxDrawDistance > 0 && Distance > MaxDrawDistance) L = 2;
	return L;
}

void UDropSweatComponent::BindHostMaterials()
{
	UMeshComponent* Mesh = GetTargetMeshComponent();
	const int32 Num = Mesh ? Mesh->GetNumMaterials() : 0;
	if (HostMaterialsOwner.Get() == Mesh)
	{
		// mêmes matériaux qu'à la dernière liaison (le jeu peut en changer en cours de lecture) : rien à faire
		bool bSame = HostSlots.Num() == Num;
		for (int32 Slot = 0; Slot < Num && bSame; ++Slot) bSame = HostSlots[Slot].Get() == Mesh->GetMaterial(Slot);
		if (bSame) return;
	}
	else
	{
		DryHostMaterials(); // l'ancien support ne garde pas l'eau de la boucle
	}
	HostMaterials.Reset();
	HostSlots.Reset();
	HostMaterialsOwner = Mesh;
	for (int32 Slot = 0; Slot < Num; ++Slot)
	{
		UMaterialInterface* M = Mesh->GetMaterial(Slot);
		if (HasScalar(M, TEXT("DropSweat_LoopTime")))
		{
			UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(M);
			if (!Mid) Mid = Mesh->CreateAndSetMaterialInstanceDynamic(Slot);
			if (Mid) HostMaterials.AddUnique(Mid);
		}
		HostSlots.Add(Mesh->GetMaterial(Slot));
	}
}

void UDropSweatComponent::DryHostMaterials()
{
	for (UMaterialInstanceDynamic* Mid : HostMaterials)
	{
		if (!Mid) continue;
		FMaterialCache& C = CacheFor(Mid);
		SetScalar(C, IntensityS, 0.f);
		SetScalar(C, FrostS, 0.f);
	}
}

void UDropSweatComponent::SetScalar(FMaterialCache& C, int32 Index, float Value)
{
	const uint32 Bit = 1u << Index;
	if ((C.ScalarValidMask & Bit) && C.Scalars[Index] == Value) return;
	C.ScalarValidMask |= Bit;
	C.Scalars[Index] = Value;
	C.Mid->SetScalarParameterValue(ScalarName(Index), Value);
}

UDropSweatComponent::FMaterialCache& UDropSweatComponent::CacheFor(UMaterialInstanceDynamic* Mid)
{
	for (FMaterialCache& C : MaterialCaches) if (C.Mid == Mid) return C;
	// instances disparues (composants de rendu recréés) : entrées retirées
	MaterialCaches.RemoveAll([](const FMaterialCache& C) { return !C.Mid.IsValid(); });
	FMaterialCache& C = MaterialCaches.AddDefaulted_GetRef();
	C.Mid = Mid;
	C.ScalarValidMask = 0;
	return C;
}

void UDropSweatComponent::UpdateAutoDirectLight(float DeltaSeconds)
{
	if (!bAutoDirectLight)
	{
		bAutoDirectInitialized = false;
		return;
	}
	UWorld* World = GetWorld();
	if (!World) return;
	AutoDirectCooldown -= FMath::Max(0.f, DeltaSeconds);
	// au plus 4 traces par seconde (0,25 s) ; immédiat à la première évaluation ou lors d'un Refresh (DeltaSeconds == 0)
	if (!bAutoDirectInitialized || AutoDirectCooldown <= 0.f || DeltaSeconds == 0.f)
	{
		AutoDirectCooldown = 0.25f;
		const UDirectionalLightComponent* ActiveSun = nullptr;
		// composants, pas acteurs ADirectionalLight : le soleil peut être porté par un Blueprint (SunSky) ; la plus forte
		for (TObjectIterator<UDirectionalLightComponent> It; It; ++It)
		{
			if (It->GetWorld() != World || !It->IsRegistered() || !It->IsVisible() || !It->bAffectsWorld || !(It->Intensity > 0.f)) continue;
			if (!ActiveSun || It->Intensity > ActiveSun->Intensity) ActiveSun = *It;
		}
		if (!ActiveSun)
		{
			AutoDirectTarget = 0.f;
		}
		else
		{
			// direction vers le soleil = inverse de ULightComponent::GetDirection()
			const FVector ToSun = (-ActiveSun->GetDirection()).GetSafeNormal(UE_SMALL_NUMBER, FVector::UpVector);
			LightDirection = ToSun;
			const USceneComponent* Target = GetTargetMeshComponent();
			const FVector Center = Target ? Target->Bounds.Origin : GetComponentLocation();
			FHitResult Hit;
			FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(DropSweatDirectLight), false);
			if (const AActor* Owner = GetOwner()) QueryParams.AddIgnoredActor(Owner);
			if (const AActor* TargetOwner = Target ? Target->GetOwner() : nullptr) QueryParams.AddIgnoredActor(TargetOwner);
			const bool bBlocked = World->LineTraceSingleByChannel(Hit, Center, Center + ToSun * 50000.0, ECC_Visibility, QueryParams);
			AutoDirectTarget = bBlocked ? 0.f : 1.f;
		}
	}
	if (!bAutoDirectInitialized || DeltaSeconds <= 0.f)
	{
		SmoothedDirectLight = AutoDirectTarget;
		bAutoDirectInitialized = true;
	}
	else
	{
		// lissage exponentiel sur 0,3 s (lot 6.4a)
		const float Alpha = 1.f - FMath::Exp(-DeltaSeconds / 0.3f);
		SmoothedDirectLight = FMath::Lerp(SmoothedDirectLight, AutoDirectTarget, Alpha);
	}
}

void UDropSweatComponent::UpdateMaterials()
{
	SCOPE_CYCLE_COUNTER(STAT_DropSweatMaterials);
	// temps du fil de jeu, toutes sorties comprises (lot 6.3a)
	const double MaterialT0 = FPlatformTime::Seconds();
	ON_SCOPE_EXIT { StatMaterialMs = (FPlatformTime::Seconds() - MaterialT0) * 1e3; };
	// paramètres réécrits seulement quand leur valeur change (une écriture coûte une recherche de nom et une commande au
	// fil de rendu)
	static_assert(NumScalars <= FMaterialCache::MaxScalars && NumScalars <= 32, "FMaterialCache::Scalars trop court");
	static const FName LightDirName(TEXT("DropSweat_LightDir")), WetMapName(TEXT("DropSweat_WetMap")), MaskMapName(TEXT("DropSweat_MaskMap")),
		FrostSeedName(TEXT("DropSweat_FrostSeed"));
	auto Scalar = [](FMaterialCache& C, int32 Index, float Value) { SetScalar(C, Index, Value); };
	auto Texture = [](FMaterialCache& C, int32 Index, FName Name, UTexture* Value)
	{
		if (!Value || C.Textures[Index] == Value) return;
		C.Textures[Index] = Value;
		C.Mid->SetTextureParameterValue(Name, Value);
	};

	const FVector L = LightDirection.GetSafeNormal(UE_SMALL_NUMBER, FVector::UpVector);
	const FLinearColor Light(L.X, L.Y, L.Z, 0.f);
	const float EffDirect = GetEffectiveDirectLight();
	const float EffRimSide = FMath::Clamp(RimSide, 0.f, 1.f);
	const float EffRimView = FMath::Clamp(RimView, 0.f, 1.f);
	const float EffCausticGain = FMath::Max(0.f, CausticGain);
	const double FileScale = (Binding ? Binding->GetSpace() : FallbackSpace()).Scale;
	for (UMaterialInstanceDynamic* Mid : { CapMaterial.Get(), SphereMaterial.Get() })
	{
		if (!Mid) continue;
		FMaterialCache& C = CacheFor(Mid);
		if (!C.bLightSet || C.Light != Light)
		{
			C.Light = Light;
			C.bLightSet = true;
			Mid->SetVectorParameterValue(LightDirName, Light);
		}
		// forme selon la taille : longueur capillaire dans les unités de la trame (mètres du fichier × échelle)
		Scalar(C, ContactAngle, float(GetContactAngle()));
		Scalar(C, DrawnContact, float(GetDrawnCapContactAngle()));
		Scalar(C, CapillaryLen, float(CapillaryLength * FileScale));
		Scalar(C, SagS, Sag);
		// lumière sur la goutte (lot 6.4a)
		Scalar(C, DirectLightS, EffDirect);
		Scalar(C, CausticGainS, EffCausticGain);
		Scalar(C, RimSideS, EffRimSide);
		Scalar(C, RimViewS, EffRimView);
	}
	if (!bDriveHostMaterials) return;
	if (!Asset || !Asset->IsValidFile())
	{
		// asset retiré en cours de lecture (lot 6.3f) : le support sèche au lieu de garder l'humidité figée de l'ancien
		DryHostMaterials();
		return;
	}
	BindHostMaterials();
	const FDropSweatMeta& Meta = Asset->GetFile().Meta;
	for (UMaterialInstanceDynamic* Mid : HostMaterials)
	{
		if (!Mid) continue;
		FMaterialCache& C = CacheFor(Mid);
		if (!C.bParentRead || C.Parent != Mid->Parent)
		{
			// réglages de l'artiste lus une fois sur le parent : masque plein par défaut, micro-condensation, humidité imposée
			C.bParentRead = true;
			C.Parent = Mid->Parent;
			C.ParentMask = nullptr;
			C.ParentWet = nullptr;
			C.ParentFrostSeed = nullptr;
			C.ParentMicroMask = 1.f;
			C.ParentWetOverride = -1.f;
			C.ParentAbsorbMin = 0.f;
			if (Mid->Parent)
			{
				auto Read = [Mid](const FName& Name)
				{
					UTexture* T = nullptr;
					Mid->Parent->GetTextureParameterValue(FHashedMaterialParameterInfo(Name), T);
					return T;
				};
				C.ParentMask = Read(MaskMapName);
				C.ParentWet = Read(WetMapName);
				C.ParentFrostSeed = Read(FrostSeedName);
				Mid->Parent->GetScalarParameterValue(FHashedMaterialParameterInfo(ScalarName(MicroMask)), C.ParentMicroMask);
				Mid->Parent->GetScalarParameterValue(FHashedMaterialParameterInfo(ScalarName(WetOverride)), C.ParentWetOverride);
				Mid->Parent->GetScalarParameterValue(FHashedMaterialParameterInfo(ScalarName(AbsorbMinS)), C.ParentAbsorbMin);
			}
		}
		// textures absentes de cet asset : celles du parent, jamais celles de l'asset précédent
		Texture(C, 0, WetMapName, Asset->WetTexture ? Asset->WetTexture.Get() : C.ParentWet.Get());
		// masque d'émission : micro-condensation limitée aux zones qui transpirent ; sans masque, défaut du parent (plein)
		Texture(C, 1, MaskMapName, Asset->MaskTexture ? Asset->MaskTexture.Get() : C.ParentMask.Get());
		Texture(C, 2, FrostSeedName, FrostSeedTexture ? FrostSeedTexture.Get() : C.ParentFrostSeed.Get());
		Scalar(C, LoopTimeS, LoopTime);
		Scalar(C, LoopSeconds, Evaluator ? float(Evaluator->GetLoopSeconds()) : Asset->LoopDuration);
		if (Meta.DryTime > 0) Scalar(C, DryTime, float(Meta.DryTime));
		if (Meta.MetersPerUV > 0) Scalar(C, MetersPerUV, float(Meta.MetersPerUV));
		Scalar(C, UVStretchU, Asset->UVStretch.X);
		Scalar(C, UVStretchV, Asset->UVStretch.Y);
		// canal d'UV de la carte (étape 4.3) : lu par l'entrée UV de MF_DropSweat_Wetness laissée débranchée
		Scalar(C, UVChannel, float(Meta.UVChannel));
		Scalar(C, IntensityS, Intensity);
		Scalar(C, DrynessS, Dryness);
		Scalar(C, FrostS, FMath::Clamp(Frost, 0.f, 1.f));
		Scalar(C, CondensationS, FMath::Clamp(Condensation, 0.f, 1.f));
		Scalar(C, FogAgeS, FogAge);
		Scalar(C, AbsorbMinS, FMath::Max(C.ParentAbsorbMin, FMath::Clamp(AbsorbMin, 0.f, 1.f)));
		// niveaux de détail : micro-condensation au seul niveau 0, humidité moyenne imposée au niveau 2 (sauf
		// bWetMapAtLod2, lot 6.4b) ; ailleurs, la valeur du parent (réglage de l'artiste) est rendue
		Scalar(C, MicroMask, Lod == 0 ? C.ParentMicroMask : 0.f);
		Scalar(C, WetOverride, Lod == 2 && !bWetMapAtLod2 ? float(Meta.WetMean) : C.ParentWetOverride);
	}
}

FVector3d UDropSweatComponent::ComputeFrostUpInFileSpace() const
{
	const USceneComponent* Target = GetTargetMeshComponent();
	if (!Target) Target = this;
	return FrostUpInFileSpace(Target->GetComponentTransform(), Binding ? Binding->GetSpace() : FallbackSpace());
}

FVector3d UDropSweatComponent::FrostUpInFileSpace(const FTransform& Target, const FDropSweatSpace& Space)
{
	// une normale suit l'inverse transposée : n monde · haut ∝ n local · (inverse de la transformation, échelle comprise) haut
	const FVector3d FileUp = Space.InverseDirection(Target.InverseTransformVector(FVector::UpVector).GetSafeNormal());
	return FileUp.SizeSquared() > 1e-12 ? FileUp.GetUnsafeNormal() : FVector3d(0.0, 1.0, 0.0);
}

void UDropSweatComponent::CancelFrostPrep()
{
	++FrostPrepGen;
	if (FrostPrepTask.IsValid())
	{
		FrostPrepTask.Wait();
		FrostPrepTask = UE::Tasks::FTask();
	}
	FrostPrepResult.Reset();
}

void UDropSweatComponent::ApplyFrostPrepResult(FFrostPrepResult& R)
{
	UTexture2D* Tex = UTexture2D::CreateTransient(R.Res, R.Res, PF_G8, NAME_None);
	if (Tex)
	{
		Tex->SRGB = false;
		Tex->Filter = TF_Bilinear;
		Tex->AddressX = Tex->AddressY = TA_Clamp;
		FTexture2DMipMap& Mip = Tex->GetPlatformData()->Mips[0];
		void* Data = Mip.BulkData.Lock(LOCK_READ_WRITE);
		FMemory::Memcpy(Data, R.Pixels.GetData(), R.Pixels.Num());
		Mip.BulkData.Unlock();
		Tex->UpdateResource();
	}
	FrostSeedTexture = Tex;
	FrostVertexSeeds = R.Seeds;
	FrostHold.SetSeeds(MoveTemp(R.Points), MoveTemp(R.Seeds));
}

bool UDropSweatComponent::ConsumePreparedFrost(bool bWait)
{
	if (!FrostPrepResult.IsValid()) return FrostHold.HasSeeds();
	if (FrostPrepTask.IsValid())
	{
		if (!bWait && !FrostPrepTask.IsCompleted()) return false;
		FrostPrepTask.Wait();
		FrostPrepTask = UE::Tasks::FTask();
	}
	TSharedPtr<FFrostPrepResult, ESPMode::ThreadSafe> R = MoveTemp(FrostPrepResult);
	if (!R.IsValid() || R->Generation != FrostPrepGen || !IsCurrentFile(R->File)) return false;
	ApplyFrostPrepResult(*R);
	return true;
}

void UDropSweatComponent::PrepareFrost()
{
	if (!Asset || !Asset->IsValidFile()) return;
	if (FrostHold.HasSeeds() && IsCurrentFile(EvaluatedFile)) return;
	if (FrostPrepResult.IsValid() && IsCurrentFile(FrostPrepResult->File) && FrostPrepResult->Generation == FrostPrepGen) return;
	CancelFrostPrep();
	const uint32 Gen = ++FrostPrepGen;
	const FDropSweatSpace Space = Binding ? Binding->GetSpace() : FallbackSpace();
	const FVector3d FileUp = ComputeFrostUpInFileSpace();
	TStrongObjectPtr<const UDropSweatAsset> StrongAsset(Asset);
	TSharedPtr<FFrostPrepResult, ESPMode::ThreadSafe> Out = MakeShared<FFrostPrepResult, ESPMode::ThreadSafe>();
	Out->Generation = Gen;
	Out->File = Asset->GetSharedFile();
	FrostPrepResult = Out;
	FrostPrepTask = UE::Tasks::Launch(TEXT("DropSweat_PrepareFrost"), [StrongAsset, Space, FileUp, Out]()
	{
		Out->Compute(*StrongAsset, Space, FileUp);
	}, UE::Tasks::ETaskPriority::BackgroundNormal);
}

bool UDropSweatComponent::IsFrostPrepared() const
{
	if (FrostHold.HasSeeds() && IsCurrentFile(EvaluatedFile)) return true;
	return FrostPrepResult.IsValid()
		&& FrostPrepResult->Generation == FrostPrepGen
		&& IsCurrentFile(FrostPrepResult->File)
		&& (!FrostPrepTask.IsValid() || FrostPrepTask.IsCompleted());
}

void UDropSweatComponent::RefreshFrostOrientation()
{
	SettleAsync(); // l'évaluation en cours lit les seuils
	if (!EnsureEvaluator()) return;
	CancelFrostPrep();
	BuildFrostSeeds();
}

bool UDropSweatComponent::BuildFrostSeeds()
{
	FFrostPrepResult R;
	R.File = Asset->GetSharedFile();
	if (!R.Compute(*Asset, Binding ? Binding->GetSpace() : FallbackSpace(), ComputeFrostUpInFileSpace())) return false;
	ApplyFrostPrepResult(R);
	return true;
}

bool UDropSweatComponent::FFrostPrepResult::Compute(const UDropSweatAsset& Source, const FDropSweatSpace& Space, const FVector3d& FileUp)
{
	const TSharedPtr<const DropSweatFrost::FFrostBase, ESPMode::ThreadSafe> Base = Source.GetOrBuildFrostBase(File.ToSharedRef());
	if (!Base.IsValid() || !Base->IsValid()) return false;
	Seeds = DropSweatFrost::ComputeSeedsFromBase(*Base, FileUp);
	Points.Reserve(File->Positions.Num());
	for (const FVector3f& P : File->Positions) Points.Add(FVector3f(Space.Point(P.X, P.Y, P.Z)));
	Pixels = DropSweatFrost::RasterizeSeedsToUV(File->Indices, File->CornerUV, Seeds, Res);
	return true;
}

bool UDropSweatComponent::IsCurrentFile(const TSharedPtr<const FDropSweatFile, ESPMode::ThreadSafe>& File) const
{
	return Asset && Asset->IsValidFile() && File == Asset->GetSharedFile();
}

void UDropSweatComponent::EnsureFrostSeeds()
{
	if (FrostHold.HasSeeds() || !Asset || !Asset->IsValidFile()) return;
	const double T0 = FPlatformTime::Seconds();
	if (ConsumePreparedFrost(true))
	{
		UE_LOG(LogDropSweat, Log, TEXT("%s : seuils de gel pré-calculés activés en %.2f ms"), *GetPathName(), (FPlatformTime::Seconds() - T0) * 1e3);
		return;
	}
	if (!BuildFrostSeeds()) return;
	UE_LOG(LogDropSweat, Log, TEXT("%s : seuils de gel (%d sommets) en %.1f ms"), *GetPathName(), Asset->GetFile().NumVerts(), (FPlatformTime::Seconds() - T0) * 1e3);
}

bool UDropSweatComponent::EnsureEvaluator()
{
	if (!Asset || !Asset->IsValidFile())
	{
		Evaluator.Reset();
		RestSurface.Reset();
		EvaluatedFile.Reset();
		return false;
	}
	// contenu, et non asset : un réimport garde le même objet
	if (Evaluator && IsCurrentFile(EvaluatedFile)) return true;
	const FDropSweatFile& File = Asset->GetFile();
	Pinch.Reset();
	Evaluator = MakeUnique<FDropSweatEvaluator>(File);
	SkinnedSurface.Reset(); // tient une référence sur la surface de repos
	RestSurface = MakeUnique<FDropSweatProxySurface>(File);
	EvaluatedFile = Asset->GetSharedFile(); // tient le contenu que l'évaluateur et la surface référencent
	SlotStamp += 2; // sources d'un autre fichier : rien de suivi
	// préparation d'un autre contenu abandonnée ; celle de ce fichier (bPrewarmFrost, PrepareFrost) est gardée
	if (!FrostPrepResult.IsValid() || !IsCurrentFile(FrostPrepResult->File)) CancelFrostPrep();
	FrostHold = FDropSweatFrostHold(); // seuils d'un autre fichier
	FrostVertexSeeds.Reset();
	FrostSeedTexture = nullptr;
	// META annonce le nombre de gouttes simultanées ; borné par ce que les pistes peuvent donner (fichier abîmé)
	const int64 MostDrops = FMath::Clamp<int64>(FMath::CeilToInt64(File.Meta.MaxConcurrent * 1.25), 0, int64(File.Tracks.Num()) * Evaluator->GetCopies());
	Frame.SetCapacity(FMath::Max(1024, int32(MostDrops) + File.Arcs.Num()));
	bHasPrev = false;
	if (!Binding)
	{
		UE_LOG(LogDropSweat, Warning, TEXT("%s : aucune liaison, repère supposé glTF → Unreal par Interchange (x, z, y) × 100"), *GetPathName());
	}
	return true;
}

void UDropSweatComponent::Evaluate(float DeltaSeconds, bool bCollectImpacts)
{
	SCOPE_CYCLE_COUNTER(STAT_DropSweatEvaluate);
	FEvalJob Job;
	if (!BeginEvaluate(DeltaSeconds, bCollectImpacts, Job)) return;
	const double T0 = FPlatformTime::Seconds();
	RunEvaluate(Job);
	StatEvalMs = Job.bLod2 ? 0 : (FPlatformTime::Seconds() - T0) * 1e3;
	EndEvaluate(Job);
}

bool UDropSweatComponent::BeginEvaluate(float DeltaSeconds, bool bCollectImpacts, FEvalJob& Job)
{
	if (!EnsureEvaluator())
	{
		Frame.Num = 0;
		Frame.Impacts.Reset();
		StatDrops = 0;
		bHasPrev = false;
		if (bFrameLive)
		{
			// asset retiré : une trame vide aux consommateurs (pont Niagara), qui garderaient les dernières gouttes
			bFrameLive = false;
			BroadcastFrame();
		}
		return false;
	}
	Job.Prev = LoopTime;
	const double Advance = AdvanceTime(DeltaSeconds);
	Job.LoopTime = LoopTime;
	Lod = ComputeLod();
	// niveau 2 : aucune piste évaluée, trame vide (le support garde une humidité constante, UpdateMaterials)
	Job.bLod2 = Lod == 2;
	if (Job.bLod2) return true;
	Job.Effective = FMath::Clamp(double(Intensity) * (1.0 - FMath::Clamp(double(Dryness), 0.0, 1.0)), 0.0, 1.0);
	Job.Space = Binding ? Binding->GetSpace() : FallbackSpace();
	// lecture arrière ou saut d'une boucle entière : aucun impact (l'évaluateur lirait le tour complémentaire)
	Job.bImpacts = bCollectImpacts && bHasPrev && Advance > 0 && Advance < Evaluator->GetLoopSeconds();
	Job.Surface = &CurrentSurface();
	// sans vue (niveau imposé) : pas de fondu
	Job.FadePxPerCm = GetFadePxPerCm();
	Job.DropMinPixels = DropMinPixels;
	// consomme silencieusement une préparation asynchrone déjà achevée (zéro coût sur le premier front de givre)
	if (!FrostHold.HasSeeds() && FrostPrepResult.IsValid()) ConsumePreparedFrost(false);
	// givre (PLAN §13.4, §14.3) : gouttes figées par le front de gel, attachées au skinning, dégel lisse
	if (Frost > 0.f || FrostHold.ActiveCount() > 0)
	{
		EnsureFrostSeeds();
		FrostHold.Frost = FMath::Clamp(Frost, 0.f, 1.f);
		Job.bFrost = true;
		Job.FrostContext.Surface = Job.Surface;
		Job.FrostContext.Space = Job.Space;
		Job.FrostContext.Indices = Asset->GetFile().Indices;
		Job.FrostContext.VertexSeeds = FrostVertexSeeds;
	}
	Job.Pinch = CurrentPinch();
	Job.FrostDeltaSeconds = FrostDeltaSeconds;
	FrostDeltaSeconds = 0.f;
	return true;
}

FDropSweatPinch* UDropSweatComponent::CurrentPinch()
{
	if (!(PinchTime > 0.f) || !Evaluator || !IsCurrentFile(EvaluatedFile) || Frost > 0.f || FrostHold.ActiveCount() > 0) return nullptr;
	if (!Pinch) Pinch = MakeUnique<FDropSweatPinch>(*Evaluator, Asset->GetPinchLinks());
	Pinch->Seconds = PinchTime;
	Pinch->ContactAngle = FMath::DegreesToRadians(GetContactAngle());
	Pinch->CapillaryLength = CapillaryLength;
	Pinch->Sag = Sag;
	return Pinch.Get();
}

void UDropSweatComponent::RunEvaluate(const FEvalJob& Job)
{
	if (Job.bLod2)
	{
		Frame.Num = 0;
		Frame.Impacts.Reset();
		Frame.LoopTime = Job.LoopTime;
		return;
	}
	Evaluator->Evaluate(Job.LoopTime, Job.Effective, *Job.Surface, Frame, Job.bImpacts ? &Job.Prev : nullptr, Job.Space);
	if (Job.Pinch) Job.Pinch->Apply(Frame, Job.Effective, *Job.Surface, Job.Space);
	if (Job.FadePxPerCm > 0) FadeBySize(Frame, Job.FadePxPerCm, Job.DropMinPixels);
	if (Job.bFrost) FrostHold.Apply(Frame, Job.FrostDeltaSeconds, &Job.FrostContext);
}

void UDropSweatComponent::EndEvaluate(const FEvalJob& Job)
{
	StatDrops = Frame.Num;
	if (!Job.bLod2) { INC_DWORD_STAT_BY(STAT_DropSweatDrops, Frame.Num); }
	bHasPrev = true;
	bFrameLive = true;
	BroadcastFrame();
}

double UDropSweatComponent::GetUploadPxPerCm() const
{
	if (!(StatPxPerMm > 0)) return 0.0;
	// rayons et positions de la trame dans le repère du support : son échelle les agrandit à l'écran
	const USceneComponent* Target = GetTargetMeshComponent();
	return StatPxPerMm * 10.0 * (Target ? Target : this)->GetComponentTransform().GetMaximumAxisScale();
}

double UDropSweatComponent::GetFadePxPerCm() const
{
	return Lod == 1 ? GetUploadPxPerCm() : 0.0;
}

const IDropSweatSurface& UDropSweatComponent::CurrentSurface()
{
	bSkinnedFrame = false;
	USkinnedMeshComponent* Skinned = Cast<USkinnedMeshComponent>(GetTargetMeshComponent());
	if (!Skinned || !Binding || !Binding->IsSkinned() || Binding->ProxyBones.Num() != RestSurface->GetPositions().Num()) return *RestSurface;
	const USkinnedAsset* Mesh = Skinned->GetSkinnedAsset();
	// pose propre du composant (un composant qui suit la pose d'un autre, LeaderPoseComponent, n'est pas pris en
	// charge : il reste au repos)
	const TArray<FTransform>& Pose = Skinned->GetComponentSpaceTransforms();
	if (!Mesh) return *RestSurface;
	const TArray<FMatrix44f>& RefInv = Mesh->GetRefBasesInvMatrix();
	const int32 NumBones = Binding->SkinBoneCount;
	if (RefInv.Num() != NumBones || Pose.Num() < NumBones)
	{
		static bool bWarned = false;
		if (!bWarned)
		{
			bWarned = true;
			UE_LOG(LogDropSweat, Warning, TEXT("%s : squelette différent de celui de la liaison (%d os liés, %d os de référence, pose de %d os) : gouttes au repos"),
				*GetPathName(), NumBones, RefInv.Num(), Pose.Num());
		}
		return *RestSurface;
	}
	if (!SkinnedSurface || SkinnedBinding.Get() != Binding)
	{
		SkinnedSurface = MakeUnique<FDropSweatSkinnedSurface>(*RestSurface, Binding->GetSpace(), Binding->ProxyBones, Binding->ProxyWeights);
		SkinnedBinding = Binding;
	}
	// palette d'Unreal (vecteurs lignes) : d'abord l'inverse de la pose de référence, puis la pose courante
	Palette.SetNumUninitialized(NumBones);
	for (int32 B = 0; B < NumBones; ++B) Palette[B] = FMatrix(RefInv[B]) * Pose[B].ToMatrixWithScale();
	SkinnedSurface->BeginFrame(Palette);
	bSkinnedFrame = true;
	return *SkinnedSurface;
}

double UDropSweatComponent::MeasureSkeletonLag()
{
	SettleAsync(); // la réévaluation partage l'évaluateur et la surface skinnée
	if (bPaused || !bSkinnedFrame || !Evaluator || Frame.Num == 0) return 0;
	const FDropSweatSpace Space = Binding ? Binding->GetSpace() : FallbackSpace();
	const IDropSweatSurface& Surf = CurrentSurface();
	const double Effective = FMath::Clamp(double(Intensity) * (1.0 - FMath::Clamp(double(Dryness), 0.0, 1.0)), 0.0, 1.0);
	FDropSweatFrame Now;
	Now.SetCapacity(Frame.Capacity());
	Evaluator->Evaluate(LoopTime, Effective, Surf, Now, nullptr, Space);
	if (FDropSweatPinch* Neck = CurrentPinch()) Neck->Apply(Now, Effective, Surf, Space);
	if (const double Px = GetFadePxPerCm(); Px > 0) FadeBySize(Now, Px, DropMinPixels); // même trame que Evaluate
	// Sous givre ou en cours de dégel (6.1b / UE-D5) : les gouttes gelées/dégelées (Misc.Y < 0) sont comparées à leur
	// ancre barycentrique sur la pose courante ; les gouttes liquides sont appariées par Source sur la trame réévaluée.
	if (Frost > 0.f || FrostHold.ActiveCount() > 0)
	{
		TMap<int32, int32> NowBySource;
		NowBySource.Reserve(Now.Num);
		for (int32 J = 0; J < Now.Num; ++J) NowBySource.Add(Now.Source[J], J);
		const bool bHasAnchors = Frame.AnchorTri.Num() >= Frame.Num && Frame.AnchorUV.Num() >= Frame.Num;
		double Max = 0;
		for (int32 I = 0; I < Frame.Num; ++I)
		{
			if (Frame.Kind[I] != 0) continue;
			if (Frame.Misc[I].Y < 0.f)
			{
				FVector3d Expected;
				if (!FrostHold.ExpectedFrozenPosition(Frame.Source[I], Surf, Space, Expected))
				{
					if (!bHasAnchors || Frame.AnchorTri[I] < 0) continue;
					double P[3];
					Surf.Position(uint32(Frame.AnchorTri[I]), Frame.AnchorUV[I].X, Frame.AnchorUV[I].Y, P);
					Expected = Space.IsIdentity() ? FVector3d(P[0], P[1], P[2]) : Space.Point(P[0], P[1], P[2]);
				}
				Max = FMath::Max(Max, FVector3d::Dist(Expected, ToD(Frame.PosRadius[I])));
			}
			else if (const int32* Ji = NowBySource.Find(Frame.Source[I]))
			{
				Max = FMath::Max(Max, FVector3d::Dist(ToD(Now.PosRadius[*Ji]), ToD(Frame.PosRadius[I])));
			}
		}
		return Max;
	}
	double Max = 0;
	for (int32 I = 0; I < FMath::Min(Now.Num, Frame.Num); ++I)
	{
		Max = FMath::Max(Max, FVector3d::Dist(ToD(Now.PosRadius[I]), ToD(Frame.PosRadius[I])));
	}
	return Now.Num == Frame.Num ? Max : TNumericLimits<double>::Max();
}

void UDropSweatComponent::EnsureRenderComponents()
{
	AActor* Owner = GetOwner();
	if (!Owner) return;
	USceneComponent* Parent = GetTargetMeshComponent();
	if (!Parent) Parent = this;

	const double Contact = (Asset && Asset->IsValidFile()) ? Asset->GetFile().Meta.ContactAngle : 70.0;
	if (!DropMaterial) DropMaterial = LoadObject<UMaterialInterface>(nullptr, DefaultDropMaterial, nullptr, LOAD_NoWarn | LOAD_Quiet);
	// une instance par nature de goutte : DropSweat_Falling distingue les gouttes en vol (bord, caustique)
	if (DropMaterial && HasScalar(DropMaterial, TEXT("DropSweat_Falling")))
	{
		if (!CapMaterial || CapMaterial->Parent != DropMaterial) CapMaterial = UMaterialInstanceDynamic::Create(DropMaterial, this);
		if (!SphereMaterial || SphereMaterial->Parent != DropMaterial)
		{
			SphereMaterial = UMaterialInstanceDynamic::Create(DropMaterial, this);
			SphereMaterial->SetScalarParameterValue(TEXT("DropSweat_Falling"), 1.f);
		}
	}
	if (!CapMesh && !BuiltCapMesh)
	{
		FMeshDescription MD;
		DropSweatMeshes::BuildCap(MD, 6, 16, Contact);
		BuiltCapMesh = DropSweatMeshes::CreateStaticMesh(this, TEXT("DropCap"), RF_Transient, MD, DropMaterial, false);
		BuiltCapContactAngle = Contact;
	}
	if (!SphereMesh && !BuiltSphereMesh)
	{
		FMeshDescription MD;
		DropSweatMeshes::BuildSphere(MD, 8, 12);
		BuiltSphereMesh = DropSweatMeshes::CreateStaticMesh(this, TEXT("DropSphere"), RF_Transient, MD, DropMaterial, false);
	}
	auto Make = [&](TObjectPtr<UInstancedStaticMeshComponent>& Ism, UStaticMesh* Mesh, const TCHAR* Name, UMaterialInterface* Material)
	{
		if (Ism) return;
		Ism = NewObject<UInstancedStaticMeshComponent>(Owner, MakeUniqueObjectName(Owner, UInstancedStaticMeshComponent::StaticClass(), Name), RF_Transient | RF_TextExportTransient);
		Ism->SetupAttachment(Parent);
		Ism->SetStaticMesh(Mesh);
		if (Material) Ism->SetMaterial(0, Material);
		Ism->SetCollisionEnabled(ECollisionEnabled::NoCollision);
		Ism->SetCanEverAffectNavigation(false);
		Ism->SetCastShadow(false);
		Ism->SetNumCustomDataFloats(8);
		Ism->SetHasPerInstancePrevTransforms(true);
		if (MaxDrawDistance > 0) Ism->SetCullDistances(0, int32(MaxDrawDistance));
		Ism->RegisterComponent();
	};
	Make(CapInstances, CapMesh ? CapMesh.Get() : BuiltCapMesh.Get(), TEXT("DropSweatCaps"), CapMaterial ? CapMaterial.Get() : DropMaterial.Get());
	// les calottes reposent sur la surface du support : ses bornes les couvrent, ce qui épargne le parcours de toutes les
	// instances à chaque image (CalcBounds, ~0,1 ms à 3 000 gouttes). Les gouttes en vol peuvent quitter le support et
	// gardent leurs propres bornes.
	if (CapInstances && Parent != this) CapInstances->bUseAttachParentBound = true;
	Make(SphereInstances, SphereMesh ? SphereMesh.Get() : BuiltSphereMesh.Get(), TEXT("DropSweatSpheres"), SphereMaterial ? SphereMaterial.Get() : DropMaterial.Get());
	CapSlots = FSlots();
	SphereSlots = FSlots();
	SlotStamp += 2; // aucune source ne passe pour suivie
	bInstancesEmpty = false;
}

void UDropSweatComponent::DestroyRenderComponents()
{
	for (TObjectPtr<UInstancedStaticMeshComponent>* Ism : { &CapInstances, &SphereInstances })
	{
		if (*Ism)
		{
			(*Ism)->DestroyComponent();
			*Ism = nullptr;
		}
	}
	CapSlots = FSlots();
	SphereSlots = FSlots();
	SlotStamp += 2;
}

// mise à jour sélective des instances : une goutte suivie dont la pose et les données ont bougé de moins de
// Tolérance × son rayon de contact depuis la dernière écriture (et qui y était immobile) n'est pas réécrite. 0 :
// toutes les instances à chaque image (comportement d'avant l'optimisation du budget, décembre 2026).
static float GDropSweatUploadTolerance = 0.005f;
static FAutoConsoleVariableRef CVarDropSweatUploadTolerance(TEXT("DropSweat.UploadTolerance"), GDropSweatUploadTolerance,
	TEXT("Écart relatif au rayon sous lequel une goutte suivie n'est pas réécrite dans l'ISM (0 : toutes réécrites)."));
// erreur maximale à l'écran (pixels) sous laquelle une goutte suivie n'est pas réécrite dans l'ISM (lot 7.2b) :
// la tolérance en cm grandit avec la distance ; 0 : tolérance relative au rayon seul
static float GDropSweatUploadPixels = 0.25f;
static FAutoConsoleVariableRef CVarDropSweatUploadPixels(TEXT("DropSweat.UploadPixels"), GDropSweatUploadPixels,
	TEXT("Erreur écran maximale (pixels) pour sauter la réécriture d'une goutte suivie (0 : tolérance relative seule)."));
// plages réécrites : deux plages séparées d'au plus ce nombre d'emplacements propres sont fusionnées (un appel de
// l'API ISM coûte plus que quelques instances)
static int32 GDropSweatUploadGap = 8;
static FAutoConsoleVariableRef CVarDropSweatUploadGap(TEXT("DropSweat.UploadGap"), GDropSweatUploadGap,
	TEXT("Emplacements propres au plus entre deux plages fusionnées de la mise à jour sélective."));
// répartition du calcul des poses et de l'écriture des emplacements (voir UpdateInstances)
static int32 GDropSweatInstanceParallel = 3;
static FAutoConsoleVariableRef CVarDropSweatInstanceParallel(TEXT("DropSweat.InstanceParallel"), GDropSweatInstanceParallel,
	TEXT("Instances : 0 un fil, 1 transformations en parallèle puis écriture sur un fil, 2 attribution puis calcul et écriture en parallèle, 3 transformations en parallèle puis écriture en parallèle."));

namespace
{
	// deux poses de goutte à moins de Tol près (translation et échelle en unités du monde, rotation en radians environ)
	bool NearPose(const FTransform& A, const FTransform& B, double Tol)
	{
		if (FVector::DistSquared(A.GetTranslation(), B.GetTranslation()) > Tol * Tol) return false;
		const FVector Ds = A.GetScale3D() - B.GetScale3D();
		if (FMath::Abs(Ds.X) > Tol || FMath::Abs(Ds.Y) > Tol || FMath::Abs(Ds.Z) > Tol) return false;
		return true;
	}
}

void UDropSweatComponent::UpdateInstances()
{
	SCOPE_CYCLE_COUNTER(STAT_DropSweatInstances);
	const double T0 = FPlatformTime::Seconds();
	if (!PrepareRender()) return;
	PrepareInstances(GetContactAngle(), GetDrawnCapContactAngle(), GetUploadPxPerCm());
	FlushInstances();
	StatUpdateMs = (FPlatformTime::Seconds() - T0) * 1e3;
}

bool UDropSweatComponent::PrepareRender()
{
	if (!bRenderWithInstancedMesh)
	{
		if (CapInstances || SphereInstances) DestroyRenderComponents();
		StatUpdateMs = 0;
		return false;
	}
	if (!CapInstances || !SphereInstances) EnsureRenderComponents();
	if (!Evaluator)
	{
		// plus de fichier (asset retiré ou invalide, lot 6.3f) : les dernières gouttes ne restent pas figées à l'écran
		if (!bInstancesEmpty)
		{
			for (UInstancedStaticMeshComponent* Ism : { CapInstances.Get(), SphereInstances.Get() })
			{
				if (Ism) Ism->ClearInstances();
			}
			CapSlots = FSlots();
			SphereSlots = FSlots();
			SlotStamp += 2;
			bInstancesEmpty = true;
		}
		StatUpdateMs = 0;
		return false;
	}
	if (!CapInstances || !SphereInstances) return false;
	// avec un col, la boule naît dans la goutte posée : les gouttes posées se dessinent par-dessus (la translucidité n'écrit pas
	// de profondeur)
	if (const int32 Order = PinchTime > 0.f ? 1 : 0; CapInstances->TranslucencySortPriority != Order) CapInstances->SetTranslucentSortPriority(Order);
	return true;
}

void UDropSweatComponent::PrepareInstances(double Contact, double DrawnContact, double UploadPxPerCm)
{
	// trame vide déjà écrite (niveau 2, intensité nulle) : rien à réécrire
	bFlushPending = !(Frame.Num == 0 && bInstancesEmpty);
	if (!bFlushPending) return;

	// identité d'une goutte : sa source (nature, piste ou arc, copie), suivie d'une mise à jour à la suivante
	// (copie gelée : source négative, rangée après toutes les autres)
	const int32 Sources = Evaluator->GetSourceCount();
	if (SlotTable.Num() != 2 * Sources) SlotTable.Init(FSlotEntry(), 2 * Sources);
	auto KeyOf = [Sources](int32 Source) { return uint32(Source < 0 ? Sources + ~Source : Source); };
	const uint32 Stamp = ++SlotStamp;
	SlotOf.SetNumUninitialized(Frame.Num);
	Reused.SetNumUninitialized(Frame.Num);
	DropTransforms.SetNumUninitialized(Frame.Num);

	// transformations de chaque goutte sur les fils de travail, pendant que le fil appelant affecte les emplacements
	// (les deux ne partagent que la trame, en lecture)
	auto AssignSlots = [&]()
	{
		TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Slots);
		for (FSlots* S : { &CapSlots, &SphereSlots })
		{
			S->Used.SetNumUninitialized(S->Current.Num());
			if (S->Used.Num()) FMemory::Memzero(S->Used.GetData(), S->Used.Num());
		}
		// 1. gouttes déjà présentes : même emplacement (pointeurs bruts : boucle sur un fil, chemin critique)
		Pending.Reset();
		FSlotEntry* const Table = SlotTable.GetData();
		const uint32 TableNum = uint32(SlotTable.Num());
		uint8* const UsedOf[2] = { CapSlots.Used.GetData(), SphereSlots.Used.GetData() };
		const uint32 UsedNum[2] = { uint32(CapSlots.Used.Num()), uint32(SphereSlots.Used.Num()) };
		const int32* const Src = Frame.Source.GetData();
		const uint8* const Kind = Frame.Kind.GetData();
		int32* const Slots = SlotOf.GetData();
		uint8* const Re = Reused.GetData();
		for (int32 I = 0; I < Frame.Num; ++I)
		{
			const uint32 Si = KeyOf(Src[I]);
			const int32 Ki = Kind[I] ? 1 : 0;
			FSlotEntry* E = Si < TableNum ? &Table[Si] : nullptr;
			const uint32 Slot = E ? uint32(E->Slot) : ~0u;
			if (E && E->Stamp == Stamp - 1 && Slot < UsedNum[Ki] && !UsedOf[Ki][Slot])
			{
				Slots[I] = int32(Slot);
				Re[I] = 1;
				UsedOf[Ki][Slot] = 1;
				E->Stamp = Stamp;
			}
			else
			{
				Slots[I] = INDEX_NONE;
				Re[I] = 0;
				Pending.Add(I);
			}
		}
		// 2. nouvelles gouttes : emplacements libres, puis nouveaux
		for (FSlots* S : { &CapSlots, &SphereSlots })
		{
			S->Free.Reset();
			for (int32 K = S->Current.Num() - 1; K >= 0; --K) if (!S->Used[K]) S->Free.Add(K);
		}
		for (const int32 I : Pending)
		{
			FSlots& S = Frame.Kind[I] ? SphereSlots : CapSlots;
			int32 Slot;
			if (S.Free.Num()) Slot = S.Free.Pop(EAllowShrinking::No);
			else
			{
				Slot = S.Current.Add(FTransform(FQuat::Identity, FVector::ZeroVector, FVector::ZeroVector));
				S.Used.Add(0);
			}
			SlotOf[I] = Slot;
			S.Used[Slot] = 1;
			if (const uint32 Si = KeyOf(Src[I]); Si < TableNum) Table[Si] = FSlotEntry{ Stamp, Slot };
		}
	};
	// 3. emplacements. Current, Matrices, PrevMatrices et Custom sont ce que l'ISM a reçu. Une goutte suivie est réécrite si sa pose
	// ou ses données ont bougé de plus de la tolérance (relative au rayon ou bornée par GDropSweatUploadPixels à l'écran),
	// ou si sa dernière écriture la montrait en mouvement (la vitesse de rendu, Matrices − PrevMatrices, retombe exactement à
	// zéro sur place) ; sa pose précédente est alors celle que l'ISM affiche. Une nouvelle goutte part immobile. Chaque goutte
	// n'écrit que son emplacement : passe parallélisable.
	const double Tol = FMath::Max(0.0, double(GDropSweatUploadTolerance));
	const double PixelTolCm = (GDropSweatUploadPixels > 0.f && UploadPxPerCm > 0.0) ? double(GDropSweatUploadPixels) / UploadPxPerCm : 0.0;
	auto PrepareSlots = [this]()
	{
		for (FSlots* S : { &CapSlots, &SphereSlots })
		{
			const int32 Num = S->Current.Num();
			S->Matrices.SetNumZeroed(Num);
			S->PrevMatrices.SetNumZeroed(Num);
			S->Custom.SetNumZeroed(Num * 8);
			S->Settled.SetNumZeroed(Num);
			S->Hidden.SetNumZeroed(Num);
			S->Dirty.SetNumUninitialized(Num);
			if (Num) FMemory::Memzero(S->Dirty.GetData(), Num);
		}
	};
	auto WriteDrop = [&](int32 I, const FTransform& X)
	{
		FSlots& S = Frame.Kind[I] ? SphereSlots : CapSlots;
		const int32 Slot = SlotOf[I];
		const FVector4f& Dp = Frame.DirPend[I];
		const FVector4f& M = Frame.Misc[I];
		// forme selon la taille (DropWPO du matériau) : étirement, rayon de contact × fondu, gel (−Misc.Y, 0..2)
		const float C[8] = { M.X, Dp.W, M.Z, M.W, Frame.NormalStretch[I].W,
			Frame.Kind[I] ? 0.f : FMath::Max(Frame.PosRadius[I].W * M.X, 1e-7f), Frame.Kind[I] ? 0.f : FMath::Clamp(-M.Y, 0.f, 2.f), 0.f };
		float* Up = &S.Custom[Slot * 8];
		const bool bWasHidden = S.Hidden[Slot] != 0;
		const bool bReused = Reused[I] != 0;
		S.Hidden[Slot] = 0;
		const double A = FMath::Max(double(Frame.PosRadius[I].W) * M.X, 1e-7);
		const double BaseTol = Tol * A;
		if (Tol > 0 && bReused && !bWasHidden)
		{
			const double PoseTol = FMath::Max(BaseTol, PixelTolCm);
			const FTransform& Cur = S.Current[Slot];
			const double dT = FVector::Dist(X.GetTranslation(), Cur.GetTranslation());
			const FVector dSv = (X.GetScale3D() - Cur.GetScale3D()).GetAbs();
			const double dS = FMath::Max3(dSv.X, dSv.Y, dSv.Z);
			bool bNear = (dT + dS) <= PoseTol && FMath::Abs(Up[5] - C[5]) <= PoseTol;
			if (bNear)
			{
				const double CosHalf = FMath::Clamp(FMath::Abs(X.GetRotation() | Cur.GetRotation()), 0.0, 1.0);
				const double dAngle = 2.0 * FMath::Acos(CosHalf);
				const double Rmax = FMath::Max(X.GetScale3D().GetAbsMax(), Cur.GetScale3D().GetAbsMax());
				// erreur combinée translation + échelle + rotation bornée par PoseTol (≤ 0,25 px) ; angle ≤ 0,15 rad pour les reflets
				bNear = (dT + dS + Rmax * dAngle) <= PoseTol && dAngle <= FMath::Max(2.0 * Tol, 0.15);
			}
			if (bNear)
			{
				const double ShapeTol = FMath::Clamp(PixelTolCm / A, Tol, 0.05);
				const double FrostTol = FMath::Min(0.02, ShapeTol);
				bNear = ((Up[0] > 0.f) == (C[0] > 0.f))
					&& FMath::Abs(Up[0] - C[0]) <= ShapeTol
					&& FMath::Abs(Up[1] - C[1]) <= ShapeTol
					&& FMath::Abs(Up[2] - C[2]) <= Tol
					&& FMath::Abs(Up[3] - C[3]) <= Tol
					&& FMath::Abs(Up[4] - C[4]) <= ShapeTol
					&& FMath::Abs(Up[6] - C[6]) <= FrostTol
					&& FMath::Abs(Up[7] - C[7]) <= Tol;
			}
			if (bNear)
			{
				if (S.Settled[Slot]) return;
				// pose affichée inchangée, vitesse de rendu remise exactement à zéro
				S.PrevMatrices[Slot] = S.Matrices[Slot].Transform;
				S.Settled[Slot] = 1;
				S.Dirty[Slot] = 1;
				return;
			}
		}
		// mouvement réel par rapport à la dernière pose affichée ; sous le seuil relatif, vitesse nulle bit à bit
		const FMatrix NewMat = X.ToMatrixWithScale();
		const bool bMoved = bReused && !bWasHidden
			&& (!NearPose(S.Current[Slot], X, BaseTol)
				|| 1.0 - FMath::Abs(X.GetRotation() | S.Current[Slot].GetRotation()) > 0.5 * Tol * Tol);
		S.PrevMatrices[Slot] = bMoved ? S.Matrices[Slot].Transform : NewMat;
		S.Matrices[Slot].Transform = NewMat;
		S.Current[Slot] = X;
		FMemory::Memcpy(Up, C, sizeof(C));
		S.Settled[Slot] = !bMoved;
		S.Dirty[Slot] = 2;
	};
	// 0 : un fil ; 1 : transformations en parallèle pendant l'attribution des emplacements, puis écriture sur un fil ;
	// 2 : attribution, puis calcul et écriture en parallèle ; 3 (défaut) : comme 1, écriture en parallèle
	const int32 Mode = FApp::ShouldUseThreadingForPerformance() ? GDropSweatInstanceParallel : 0;
	if (Mode == 1 || Mode == 3)
	{
		ParallelForWithPreWork(TEXT("DropSweat_DropTransforms"), Frame.Num, 128,
			[&](int32 I) { DropTransforms[I] = ComputeDropTransform(Frame, I, Contact, DrawnContact); }, AssignSlots);
		TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Write);
		PrepareSlots();
		if (Mode == 3) ParallelFor(TEXT("DropSweat_WriteDrops"), Frame.Num, 256, [&](int32 I) { WriteDrop(I, DropTransforms[I]); });
		else for (int32 I = 0; I < Frame.Num; ++I) WriteDrop(I, DropTransforms[I]);
	}
	else
	{
		AssignSlots();
		PrepareSlots();
		TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Write);
		if (Mode == 2) ParallelFor(TEXT("DropSweat_WriteDrops"), Frame.Num, 128, [&](int32 I) { WriteDrop(I, ComputeDropTransform(Frame, I, Contact, DrawnContact)); });
		else for (int32 I = 0; I < Frame.Num; ++I) WriteDrop(I, ComputeDropTransform(Frame, I, Contact, DrawnContact));
	}
	// emplacements inutilisés : échelle nulle, à leur dernière position pour ne pas étendre les bornes de l'ISM ; écrits
	// une fois
	for (FSlots* S : { &CapSlots, &SphereSlots })
	{
		for (int32 K = 0; K < S->Current.Num(); ++K)
		{
			if (S->Used[K] || S->Hidden[K]) continue;
			S->Current[K].SetScale3D(FVector::ZeroVector);
			S->Matrices[K].Transform = S->PrevMatrices[K] = S->Current[K].ToMatrixWithScale();
			S->Hidden[K] = 1;
			S->Settled[K] = 0;
			S->Dirty[K] = 1;
		}
	}
}

void UDropSweatComponent::FlushInstances()
{
	StatRuns = 0;
	StatWritten = 0;
	if (!bFlushPending) return;
	bFlushPending = false;
	if (!CapInstances || !SphereInstances) return; // retirés par un abonné pendant la diffusion
	Flush(CapInstances, CapSlots);
	Flush(SphereInstances, SphereSlots);
	bInstancesEmpty = Frame.Num == 0;
}

double UDropSweatComponent::GetContactAngle() const
{
	return Asset && Asset->IsValidFile() ? double(Asset->GetFile().Meta.ContactAngle) : 90.0;
}

FTransform UDropSweatComponent::ComputeDropTransform(const FDropSweatFrame& Frame, int32 I, double Contact, double DrawnContact)
{
	const FVector4f& Pr = Frame.PosRadius[I];
	const FVector4f& Ns = Frame.NormalStretch[I];
	const FVector4f& Dp = Frame.DirPend[I];
	const FVector4f& M = Frame.Misc[I];
	const double A = FMath::Max(double(Pr.W) * M.X, 1e-7);
	const double Stretch = FMath::Max(1.0, double(Ns.W));
	const FVector3d N = ToD(Ns).GetSafeNormal(UE_SMALL_NUMBER, FVector3d(0, 0, 1));
	FTransform X;
	if (Frame.Kind[I] == 0)
	{
		// calotte : arrière allongé (centre reculé), largeur variée par la graine, hauteur selon l'angle de
		// contact de la goutte (θ × (1 + (graine − ½)/4)) et le facteur pendant, rapportée à la calotte dessinée
		const FVector3d T = Tangent(N, ToD(Dp));
		const double Seed = M.Z;
		const double Hr = DropSweatMeshes::CapHeight(Contact * (1 + (Seed - 0.5) * 0.25)) / DropSweatMeshes::CapHeight(DrawnContact);
		X.SetRotation(Basis(T, N));
		X.SetScale3D(FVector3d(A * (1 + Stretch) * 0.5, A * (1 + (Seed - 0.5) * 0.12), A * Hr * (1 + 1.2 * Dp.W)));
		X.SetTranslation(ToD(Pr) - T * (A * (Stretch - 1) * 0.5));
	}
	else
	{
		// en vol : sphère de rayon a, étirée le long de la vitesse (N)
		const FVector3d T = Tangent(N, FVector3d(1, 0, 0));
		X.SetRotation(Basis(T, N));
		X.SetScale3D(FVector3d(A, A, A * Stretch));
		X.SetTranslation(ToD(Pr));
	}
	return X;
}

void UDropSweatComponent::Flush(UInstancedStaticMeshComponent* Ism, FSlots& Slots)
{
	TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Flush);
	const int32 Need = Slots.Current.Num();
	const int32 Have = Ism->GetInstanceCount();
	if (Need > Have)
	{
		TArray<FTransform> Added;
		Added.Init(FTransform(FQuat::Identity, FVector::ZeroVector, FVector::ZeroVector), Need - Have);
		Ism->PreAllocateInstancesMemory(Need - Have);
		Ism->AddInstances(Added, false, false, false);
	}
	if (Need == 0) return;
	// changements suivis par instance (FPrimitiveInstanceDataManager) : mise à jour des instances du proxy en fin
	// d'image, sans marquer tout l'état de rendu (qui recréerait le proxy). Plages d'emplacements réécrits, fusionnées
	// à travers de courts trous (réécrire un emplacement propre avec ce que l'ISM a déjà ne change rien).
	const int32 Gap = FMath::Max(0, GDropSweatUploadGap);
	int32 K = 0;
	while (K < Need)
	{
		while (K < Need && !Slots.Dirty[K]) ++K;
		if (K >= Need) break;
		const int32 First = K;
		int32 Last = K;
		for (int32 Q = K + 1; Q < Need && Q <= Last + Gap + 1; ++Q) if (Slots.Dirty[Q]) Last = Q;
		K = Last + 1;
		const int32 Count = Last - First + 1;
		// même effet que BatchUpdateInstancesTransforms à deux poses, sans la conversion des poses en matrices : la
		// pose précédente n'a pas d'autre accès, et BatchUpdateInstancesData signale l'emplacement modifié
		if (Ism->PerInstancePrevTransform.Num() >= First + Count)
		{
			FMemory::Memcpy(&Ism->PerInstancePrevTransform[First], &Slots.PrevMatrices[First], Count * sizeof(FMatrix));
		}
		Ism->BatchUpdateInstancesData(First, Count, &Slots.Matrices[First], false, false);
		bool bCustomDirty = false;
		for (int32 Q = First; Q <= Last; ++Q)
		{
			if (Slots.Dirty[Q]) ++StatWritten;
			if (Slots.Dirty[Q] > 1) bCustomDirty = true;
		}
		if (bCustomDirty) Ism->SetCustomData(First, Last, MakeArrayView(&Slots.Custom[First * 8], Count * 8), false);
		++StatRuns;
	}
}
