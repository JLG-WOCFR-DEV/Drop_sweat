#include "DropSweatComponent.h"

#include "Async/ParallelFor.h"
#include "Camera/PlayerCameraManager.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/MeshComponent.h"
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
#include "HAL/PlatformTime.h"
#include "Materials/MaterialParameters.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "MeshDescription.h"

DECLARE_CYCLE_STAT(TEXT("DropSweat Evaluate"), STAT_DropSweatEvaluate, STATGROUP_DropSweat);
DECLARE_CYCLE_STAT(TEXT("DropSweat Instances"), STAT_DropSweatInstances, STATGROUP_DropSweat);
DECLARE_CYCLE_STAT(TEXT("DropSweat Materials"), STAT_DropSweatMaterials, STATGROUP_DropSweat);
DECLARE_DWORD_ACCUMULATOR_STAT(TEXT("DropSweat Drops"), STAT_DropSweatDrops, STATGROUP_DropSweat);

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
	DestroyRenderComponents();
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
	Refresh();
}

void UDropSweatComponent::Seek(float Seconds)
{
	const double L = Evaluator ? Evaluator->GetLoopSeconds() : (Asset ? Asset->LoopDuration : 0.0);
	LoopTime = L > 0 ? float(FMath::Fmod(FMath::Fmod(double(Seconds), L) + L, L)) : 0.f;
	bHasPrev = false;
}

void UDropSweatComponent::Refresh()
{
	Evaluate(0.f, false);
	UpdateInstances();
	UpdateMaterials();
}

void UDropSweatComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
	Super::TickComponent(DeltaTime, TickType, ThisTickFunction);
	const float Dt = bAutoPlay ? DeltaTime : 0.f;
	const UWorld* World = GetWorld();
	const UMeshComponent* Mesh = GetTargetMeshComponent();
	if (bPauseWhenNotRendered && World && World->IsGameWorld() && Mesh)
	{
		// hors champ ou caché : le temps avance, rien n'est évalué ni réécrit (reprise sans rafale d'impacts)
		const bool bRendered = Mesh->WasRecentlyRendered(0.25f);
		bSeenRendered |= bRendered;
		if (bSeenRendered && !bRendered)
		{
			AdvanceTime(Dt);
			bHasPrev = false;
			bPaused = true;
			StatEvalMs = StatUpdateMs = 0;
			return;
		}
	}
	bPaused = false;
	Evaluate(Dt, true);
	UpdateInstances();
	UpdateMaterials();
}

void UDropSweatComponent::AdvanceTime(float DeltaSeconds)
{
	const double L = Evaluator ? Evaluator->GetLoopSeconds() : 0.0;
	if (L <= 0) return;
	// support animé : le temps suit l'horloge de l'animation (lecture en cours seulement ; Seek et Refresh gardent la main)
	double Clip = 0.0;
	if (DeltaSeconds != 0.f && bFollowAnimation && GetAnimationClipTime(Clip))
	{
		LoopTime = float(LoopTimeFromClip(Clip, LoopTime, Asset->PoseDuration, Asset->PoseCycles, GetForcingSeconds(), L));
		return;
	}
	LoopTime = float(FMath::Fmod(FMath::Fmod(double(LoopTime) + double(DeltaSeconds) * TimeScale, L) + L, L));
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
	const double L = Evaluator ? Evaluator->GetLoopSeconds() : (Asset ? Asset->LoopDuration : 0.0);
	if (!Asset || Asset->PoseCycles < 1 || !(L > 0)) return;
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
		}
		F.Misc[Out].X *= S;
		++Out;
	}
	F.Num = Out;
}

bool UDropSweatComponent::GetViewScale(double& OutPxPerMm, double& OutDistance) const
{
	const UWorld* World = GetWorld();
	if (!World) return false;
	const UMeshComponent* Mesh = GetTargetMeshComponent();
	const FBoxSphereBounds B = Mesh ? Mesh->Bounds : Bounds;
	// vue : caméra du premier joueur (jeu), sinon la vue dessinée la plus proche (éditeur), champ supposé de 90°
	FVector View;
	double Fov = 90.0;
	const APlayerController* PC = World->GetFirstPlayerController();
	if (PC && PC->PlayerCameraManager)
	{
		View = PC->PlayerCameraManager->GetCameraLocation();
		Fov = PC->PlayerCameraManager->GetFOVAngle();
	}
	else if (World->ViewLocationsRenderedLastFrame.Num())
	{
		View = World->ViewLocationsRenderedLastFrame[0];
		for (const FVector& V : World->ViewLocationsRenderedLastFrame)
		{
			if (FVector::DistSquared(V, B.Origin) < FVector::DistSquared(View, B.Origin)) View = V;
		}
	}
	else
	{
		return false;
	}
	FVector2D Size(1920.0, 1080.0);
	if (UGameViewportClient* Viewport = World->GetGameViewport()) Viewport->GetViewportSize(Size);
	if (Size.X <= 0) Size.X = 1920.0;
	// champ horizontal d'Unreal : pixels par cm = largeur / (2 d tan(champ / 2)), d jusqu'à la sphère englobante
	OutDistance = FMath::Max(0.1, FVector::Dist(View, B.Origin) - B.SphereRadius);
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
	if (HostMaterialsOwner.Get() == Mesh && (HostMaterials.Num() || !Mesh)) return;
	HostMaterials.Reset();
	HostMaterialsOwner = Mesh;
	if (!Mesh || !bDriveHostMaterials) return;
	for (int32 Slot = 0; Slot < Mesh->GetNumMaterials(); ++Slot)
	{
		UMaterialInterface* M = Mesh->GetMaterial(Slot);
		if (!HasScalar(M, TEXT("DropSweat_LoopTime"))) continue;
		UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(M);
		if (!Mid) Mid = Mesh->CreateAndSetMaterialInstanceDynamic(Slot);
		if (Mid) HostMaterials.AddUnique(Mid);
	}
}

void UDropSweatComponent::UpdateMaterials()
{
	SCOPE_CYCLE_COUNTER(STAT_DropSweatMaterials);
	const FVector L = LightDirection.GetSafeNormal(UE_SMALL_NUMBER, FVector::UpVector);
	for (UMaterialInstanceDynamic* Mid : { CapMaterial.Get(), SphereMaterial.Get() })
	{
		if (Mid) Mid->SetVectorParameterValue(TEXT("DropSweat_LightDir"), FLinearColor(L.X, L.Y, L.Z, 0.f));
	}
	if (!bDriveHostMaterials || !Asset || !Asset->IsValidFile()) return;
	BindHostMaterials();
	const FDropSweatMeta& Meta = Asset->GetFile().Meta;
	for (UMaterialInstanceDynamic* Mid : HostMaterials)
	{
		if (!Mid) continue;
		if (Asset->WetTexture) Mid->SetTextureParameterValue(TEXT("DropSweat_WetMap"), Asset->WetTexture);
		// masque d'émission : micro-condensation limitée aux zones qui transpirent ; sans masque, défaut du parent (plein)
		UTexture* MaskTex = Asset->MaskTexture;
		if (!MaskTex && Mid->Parent) Mid->Parent->GetTextureParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_MaskMap")), MaskTex);
		if (MaskTex) Mid->SetTextureParameterValue(TEXT("DropSweat_MaskMap"), MaskTex);
		Mid->SetScalarParameterValue(TEXT("DropSweat_LoopTime"), LoopTime);
		Mid->SetScalarParameterValue(TEXT("DropSweat_LoopSeconds"), Evaluator ? float(Evaluator->GetLoopSeconds()) : Asset->LoopDuration);
		if (Meta.DryTime > 0) Mid->SetScalarParameterValue(TEXT("DropSweat_DryTime"), float(Meta.DryTime));
		if (Meta.MetersPerUV > 0) Mid->SetScalarParameterValue(TEXT("DropSweat_MetersPerUV"), float(Meta.MetersPerUV));
		// canal d'UV de la carte (étape 4.3) : lu par l'entrée UV de MF_DropSweat_Wetness laissée débranchée
		Mid->SetScalarParameterValue(TEXT("DropSweat_UVChannel"), float(Meta.UVChannel));
		Mid->SetScalarParameterValue(TEXT("DropSweat_Intensity"), Intensity);
		Mid->SetScalarParameterValue(TEXT("DropSweat_Dryness"), Dryness);
		// niveaux de détail : micro-condensation au seul niveau 0, humidité moyenne imposée au niveau 2 ; ailleurs, la
		// valeur du parent (réglage de l'artiste) est rendue
		auto Parent = [Mid](const TCHAR* Name, float Default)
		{
			float V = Default;
			if (Mid->Parent) Mid->Parent->GetScalarParameterValue(FHashedMaterialParameterInfo(Name), V);
			return V;
		};
		Mid->SetScalarParameterValue(TEXT("DropSweat_MicroMask"), Lod == 0 ? Parent(TEXT("DropSweat_MicroMask"), 1.f) : 0.f);
		Mid->SetScalarParameterValue(TEXT("DropSweat_WetOverride"), Lod == 2 ? float(Meta.WetMean) : Parent(TEXT("DropSweat_WetOverride"), -1.f));
	}
}

bool UDropSweatComponent::EnsureEvaluator()
{
	if (!Asset || !Asset->IsValidFile())
	{
		Evaluator.Reset();
		RestSurface.Reset();
		EvaluatedAsset = nullptr;
		return false;
	}
	if (Evaluator && EvaluatedAsset.Get() == Asset) return true;
	const FDropSweatFile& File = Asset->GetFile();
	Evaluator = MakeUnique<FDropSweatEvaluator>(File);
	SkinnedSurface.Reset(); // tient une référence sur la surface de repos
	RestSurface = MakeUnique<FDropSweatProxySurface>(File);
	EvaluatedAsset = Asset;
	SlotStamp += 2; // sources d'un autre fichier : rien de suivi
	Frame.SetCapacity(FMath::Max(1024, FMath::CeilToInt32(File.Meta.MaxConcurrent * 1.25) + File.Arcs.Num()));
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
	if (!EnsureEvaluator())
	{
		Frame.Num = 0;
		Frame.Impacts.Reset();
		return;
	}
	const double Prev = LoopTime;
	AdvanceTime(DeltaSeconds);
	Lod = ComputeLod();
	if (Lod == 2)
	{
		// niveau 2 : aucune piste évaluée, trame vide (le support garde une humidité constante, UpdateMaterials)
		Frame.Num = 0;
		Frame.Impacts.Reset();
		Frame.LoopTime = LoopTime;
		StatEvalMs = 0;
		bHasPrev = true;
		OnEvaluated.Broadcast(Frame);
		return;
	}
	const double Effective = FMath::Clamp(double(Intensity) * (1.0 - FMath::Clamp(double(Dryness), 0.0, 1.0)), 0.0, 1.0);
	const FDropSweatSpace Space = Binding ? Binding->GetSpace() : FallbackSpace();
	const double T0 = FPlatformTime::Seconds();
	const bool bImpacts = bCollectImpacts && bHasPrev;
	Evaluator->Evaluate(LoopTime, Effective, CurrentSurface(), Frame, bImpacts ? &Prev : nullptr, Space);
	if (Lod == 1 && StatPxPerMm > 0) FadeBySize(Frame, StatPxPerMm * 10.0, DropMinPixels); // sans vue (niveau imposé) : pas de fondu
	StatEvalMs = (FPlatformTime::Seconds() - T0) * 1e3;
	INC_DWORD_STAT_BY(STAT_DropSweatDrops, Frame.Num);
	bHasPrev = true;
	OnEvaluated.Broadcast(Frame);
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
	if (!bSkinnedFrame || !Evaluator || Frame.Num == 0) return 0;
	const double Effective = FMath::Clamp(double(Intensity) * (1.0 - FMath::Clamp(double(Dryness), 0.0, 1.0)), 0.0, 1.0);
	const FDropSweatSpace Space = Binding ? Binding->GetSpace() : FallbackSpace();
	FDropSweatFrame Now;
	Now.SetCapacity(Frame.Capacity());
	Evaluator->Evaluate(LoopTime, Effective, CurrentSurface(), Now, nullptr, Space);
	if (Lod == 1 && StatPxPerMm > 0) FadeBySize(Now, StatPxPerMm * 10.0, DropMinPixels); // même trame que Evaluate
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
		Ism->SetNumCustomDataFloats(4);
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

void UDropSweatComponent::UpdateInstances()
{
	SCOPE_CYCLE_COUNTER(STAT_DropSweatInstances);
	if (!bRenderWithInstancedMesh)
	{
		if (CapInstances || SphereInstances) DestroyRenderComponents();
		StatUpdateMs = 0;
		return;
	}
	if (!CapInstances || !SphereInstances) EnsureRenderComponents();
	if (!CapInstances || !SphereInstances || !Evaluator) return;
	if (Frame.Num == 0 && bInstancesEmpty)
	{
		// trame vide déjà écrite (niveau 2, intensité nulle) : rien à réécrire
		StatUpdateMs = 0;
		return;
	}
	const double T0 = FPlatformTime::Seconds();

	const double Contact = GetContactAngle();
	// calotte unité dessinée : CapMesh (CapMeshContactAngle) ou la calotte construite
	const double DrawnContact = GetDrawnCapContactAngle();

	// identité d'une goutte : sa source (nature, piste ou arc, copie), suivie d'une mise à jour à la suivante
	const int32 Sources = Evaluator->GetSourceCount();
	if (SlotTable.Num() != Sources) SlotTable.Init(FSlotEntry(), Sources);
	const uint32 Stamp = ++SlotStamp;
	SlotOf.SetNumUninitialized(Frame.Num);
	Reused.Init(false, Frame.Num);
	DropTransforms.SetNumUninitialized(Frame.Num);

	// transformations de chaque goutte sur les fils de travail, pendant que le fil appelant affecte les emplacements
	// (les deux ne partagent que la trame, en lecture)
	auto AssignSlots = [&]()
	{
		TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Slots);
		for (FSlots* S : { &CapSlots, &SphereSlots }) S->Used.Init(false, S->Current.Num());
		// 1. gouttes déjà présentes : même emplacement
		Pending.Reset();
		for (int32 I = 0; I < Frame.Num; ++I)
		{
			FSlots& S = Frame.Kind[I] ? SphereSlots : CapSlots;
			const int32 Src = Frame.Source[I];
			FSlotEntry* E = SlotTable.IsValidIndex(Src) ? &SlotTable[Src] : nullptr;
			if (E && E->Stamp == Stamp - 1 && S.Used.IsValidIndex(E->Slot) && !S.Used[E->Slot])
			{
				SlotOf[I] = E->Slot;
				Reused[I] = true;
				S.Used[E->Slot] = true;
				E->Stamp = Stamp;
			}
			else
			{
				SlotOf[I] = INDEX_NONE;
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
				S.Used.Add(false);
			}
			SlotOf[I] = Slot;
			S.Used[Slot] = true;
			if (SlotTable.IsValidIndex(Frame.Source[I])) SlotTable[Frame.Source[I]] = FSlotEntry{ Stamp, Slot };
		}
	};
	ParallelForWithPreWork(TEXT("DropSweat_DropTransforms"), Frame.Num, 128,
		[&](int32 I) { DropTransforms[I] = ComputeDropTransform(Frame, I, Contact, DrawnContact); }, AssignSlots);

	// 3. emplacements : précédentes = celles de l'image d'avant pour une goutte suivie (échange des tableaux, sans
	// copie), sinon les nouvelles
	TRACE_CPUPROFILER_EVENT_SCOPE(DropSweat_Transforms);
	for (FSlots* S : { &CapSlots, &SphereSlots })
	{
		S->Previous.SetNum(S->Current.Num());
		Swap(S->Previous, S->Current);
		S->Custom.SetNumZeroed(S->Current.Num() * 4);
	}
	for (int32 I = 0; I < Frame.Num; ++I)
	{
		FSlots& S = Frame.Kind[I] ? SphereSlots : CapSlots;
		const int32 Slot = SlotOf[I];
		const FVector4f& Dp = Frame.DirPend[I];
		const FVector4f& M = Frame.Misc[I];
		S.Current[Slot] = DropTransforms[I];
		if (!Reused[I]) S.Previous[Slot] = DropTransforms[I];
		float* C = &S.Custom[Slot * 4];
		C[0] = M.X; C[1] = Dp.W; C[2] = M.Z; C[3] = M.W;
	}
	// emplacements inutilisés : échelle nulle, à la dernière position (Previous, après l'échange) pour ne pas étendre les
	// bornes de l'ISM
	for (FSlots* S : { &CapSlots, &SphereSlots })
	{
		for (int32 K = 0; K < S->Current.Num(); ++K)
		{
			if (S->Used[K]) continue;
			S->Previous[K].SetScale3D(FVector::ZeroVector);
			S->Current[K] = S->Previous[K];
		}
	}
	Flush(CapInstances, CapSlots);
	Flush(SphereInstances, SphereSlots);
	bInstancesEmpty = Frame.Num == 0;
	StatUpdateMs = (FPlatformTime::Seconds() - T0) * 1e3;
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
	// d'image, sans marquer tout l'état de rendu (qui recréerait le proxy)
	Ism->BatchUpdateInstancesTransforms(0, Slots.Current, Slots.Previous, false, false, false);
	Ism->SetCustomData(0, Need - 1, Slots.Custom, false);
}
