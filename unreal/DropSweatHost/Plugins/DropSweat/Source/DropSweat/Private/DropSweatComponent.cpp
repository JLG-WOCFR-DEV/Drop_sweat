#include "DropSweatComponent.h"

#include "Components/InstancedStaticMeshComponent.h"
#include "Components/MeshComponent.h"
#include "Components/SkinnedMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatLog.h"
#include "DropSweatMeshes.h"
#include "Engine/SkinnedAsset.h"
#include "Engine/StaticMesh.h"
#include "HAL/PlatformTime.h"
#include "Materials/MaterialParameters.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "MeshDescription.h"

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
	Evaluate(bAutoPlay ? DeltaTime : 0.f, true);
	UpdateInstances();
	UpdateMaterials();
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
		Mid->SetScalarParameterValue(TEXT("DropSweat_LoopTime"), LoopTime);
		Mid->SetScalarParameterValue(TEXT("DropSweat_LoopSeconds"), Evaluator ? float(Evaluator->GetLoopSeconds()) : Asset->LoopDuration);
		if (Meta.DryTime > 0) Mid->SetScalarParameterValue(TEXT("DropSweat_DryTime"), float(Meta.DryTime));
		if (Meta.MetersPerUV > 0) Mid->SetScalarParameterValue(TEXT("DropSweat_MetersPerUV"), float(Meta.MetersPerUV));
		Mid->SetScalarParameterValue(TEXT("DropSweat_Intensity"), Intensity);
		Mid->SetScalarParameterValue(TEXT("DropSweat_Dryness"), Dryness);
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
	if (!EnsureEvaluator())
	{
		Frame.Num = 0;
		Frame.Impacts.Reset();
		return;
	}
	const double L = Evaluator->GetLoopSeconds();
	const double Prev = LoopTime;
	LoopTime = float(FMath::Fmod(FMath::Fmod(double(LoopTime) + double(DeltaSeconds) * TimeScale, L) + L, L));
	const double Effective = FMath::Clamp(double(Intensity) * (1.0 - FMath::Clamp(double(Dryness), 0.0, 1.0)), 0.0, 1.0);
	const FDropSweatSpace Space = Binding ? Binding->GetSpace() : FallbackSpace();
	const double T0 = FPlatformTime::Seconds();
	const bool bImpacts = bCollectImpacts && bHasPrev;
	Evaluator->Evaluate(LoopTime, Effective, CurrentSurface(), Frame, bImpacts ? &Prev : nullptr, Space);
	StatEvalMs = (FPlatformTime::Seconds() - T0) * 1e3;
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
	Make(SphereInstances, SphereMesh ? SphereMesh.Get() : BuiltSphereMesh.Get(), TEXT("DropSweatSpheres"), SphereMaterial ? SphereMaterial.Get() : DropMaterial.Get());
	CapSlots = FSlots();
	SphereSlots = FSlots();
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
}

void UDropSweatComponent::UpdateInstances()
{
	if (!bRenderWithInstancedMesh)
	{
		if (CapInstances || SphereInstances) DestroyRenderComponents();
		return;
	}
	if (!CapInstances || !SphereInstances) EnsureRenderComponents();
	if (!CapInstances || !SphereInstances || !Evaluator) return;
	const double T0 = FPlatformTime::Seconds();

	const double Rate = Evaluator->GetTickRate(), L = Evaluator->GetLoopTicks();
	const double Tt = double(Frame.LoopTime) * Rate;
	const double Contact = GetContactAngle();
	// calotte unité dessinée : CapMesh (CapMeshContactAngle) ou la calotte construite
	const double DrawnContact = GetDrawnCapContactAngle();

	for (FSlots* S : { &CapSlots, &SphereSlots })
	{
		S->Next.Reset();
		S->Used.Init(false, S->Current.Num());
	}
	// clé stable d'une goutte : nature, copie, identifiant
	auto KeyOf = [&](int32 I)
	{
		const uint64 Copy = uint64(FMath::Max<int64>(0, FMath::RoundToInt64((Frame.Time[I] - Tt) / L)));
		return (uint64(Frame.Kind[I]) << 63) | ((Copy & 0x7fffffff) << 32) | uint64(Frame.Id[I]);
	};
	// 1. gouttes déjà présentes : même emplacement
	TArray<int32> Pending;
	TArray<int32> SlotOf;
	SlotOf.Init(-1, Frame.Num);
	TBitArray<> Reused(false, Frame.Num);
	for (int32 I = 0; I < Frame.Num; ++I)
	{
		FSlots& S = Frame.Kind[I] ? SphereSlots : CapSlots;
		const uint64 Key = KeyOf(I);
		if (const int32* Slot = S.Prev.Find(Key); Slot && !S.Used[*Slot])
		{
			SlotOf[I] = *Slot;
			Reused[I] = true;
			S.Used[*Slot] = true;
			S.Next.Add(Key, *Slot);
		}
		else
		{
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
		S.Next.Add(KeyOf(I), Slot);
	}

	// 3. transformations : précédentes = celles de l'image d'avant pour une goutte suivie, sinon les nouvelles
	for (FSlots* S : { &CapSlots, &SphereSlots })
	{
		S->Previous = S->Current;
		S->Custom.SetNumZeroed(S->Current.Num() * 4);
	}
	for (int32 I = 0; I < Frame.Num; ++I)
	{
		const bool bFalling = Frame.Kind[I] != 0;
		FSlots& S = bFalling ? SphereSlots : CapSlots;
		const int32 Slot = SlotOf[I];
		const FVector4f& Dp = Frame.DirPend[I];
		const FVector4f& M = Frame.Misc[I];
		const FTransform X = ComputeDropTransform(Frame, I, Contact, DrawnContact);
		S.Current[Slot] = X;
		if (!Reused[I]) S.Previous[Slot] = X;
		float* C = &S.Custom[Slot * 4];
		C[0] = M.X; C[1] = Dp.W; C[2] = M.Z; C[3] = M.W;
	}
	// emplacements inutilisés : échelle nulle
	for (FSlots* S : { &CapSlots, &SphereSlots })
	{
		for (int32 K = 0; K < S->Current.Num(); ++K)
		{
			if (S->Used[K]) continue;
			S->Current[K].SetScale3D(FVector::ZeroVector);
			S->Previous[K] = S->Current[K];
		}
		S->Prev = MoveTemp(S->Next);
	}
	Flush(CapInstances, CapSlots);
	Flush(SphereInstances, SphereSlots);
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
	Ism->BatchUpdateInstancesTransforms(0, Slots.Current, Slots.Previous, false, false, false);
	Ism->SetCustomData(0, Need - 1, Slots.Custom, true);
}
