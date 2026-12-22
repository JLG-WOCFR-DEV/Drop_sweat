#include "DropSweatNiagaraBridge.h"

#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatLog.h"
#include "NiagaraComponent.h"
#include "NiagaraDataInterfaceArrayFloat.h"
#include "NiagaraDataInterfaceArrayFunctionLibrary.h"
#include "NiagaraDataInterfaceArrayInt.h"
#include "NiagaraTypes.h"

namespace DropSweatNiagara
{
	const FName DropCount(TEXT("User.DropCount"));
	const FName DropPosRadius(TEXT("User.DropPosRadius"));
	const FName DropNormalStretch(TEXT("User.DropNormalStretch"));
	const FName DropDirPend(TEXT("User.DropDirPend"));
	const FName DropMisc(TEXT("User.DropMisc"));
	const FName ImpactCount(TEXT("User.ImpactCount"));
	const FName ImpactPosRadius(TEXT("User.ImpactPosRadius"));
	const FName ImpactVelocity(TEXT("User.ImpactVelocity"));
	const FName ImpactNormal(TEXT("User.ImpactNormal"));
	const FName Intensity(TEXT("User.Intensity"));
	const FName LoopTime(TEXT("User.LoopTime"));
	const FName Dryness(TEXT("User.Dryness"));
	const FName DropPosition(TEXT("User.DropPosition"));
	const FName DropRotation(TEXT("User.DropRotation"));
	const FName DropScale(TEXT("User.DropScale"));
	const FName DropKind(TEXT("User.DropKind"));
	const FName ImpactPosition(TEXT("User.ImpactPosition"));
	const FName ImpactDirection(TEXT("User.ImpactDirection"));
	const FName LightDir(TEXT("User.LightDir"));
}

namespace
{
	bool Has(const UNiagaraComponent* Niagara, const FNiagaraTypeDefinition& Type, FName Name)
	{
		return Niagara->GetOverrideParameters().FindParameterOffset(FNiagaraVariableBase(Type, Name)) != nullptr;
	}

	// tableaux de travail du changement de repère (fil de jeu)
	TArray<FVector4f> ScratchA, ScratchB, ScratchC, ScratchD;
	TArray<FVector> ScratchPos;
	TArray<FQuat4f> ScratchRot;
	TArray<FVector3f> ScratchScale;
	TArray<int32> ScratchKind;

	TConstArrayView<FVector4f> Positions(const TArray<FVector4f>& In, int32 Num, const FTransform& T, bool bIdentity, double RadiusScale, TArray<FVector4f>& Out)
	{
		if (bIdentity) return TConstArrayView<FVector4f>(In.GetData(), Num);
		Out.SetNumUninitialized(Num, EAllowShrinking::No);
		for (int32 I = 0; I < Num; ++I)
		{
			const FVector P = T.TransformPosition(FVector(In[I].X, In[I].Y, In[I].Z));
			Out[I] = FVector4f(float(P.X), float(P.Y), float(P.Z), float(In[I].W * RadiusScale));
		}
		return Out;
	}

	/** direction unité portée par la surface ou la vitesse : transformation du support, échelle comprise */
	FVector Direction(const FTransform& T, const FVector& D) { return T.TransformVector(D).GetSafeNormal(); }

	/** normale unité : inverse transposée (support à l'échelle inégale ou en miroir) */
	FVector Normal(const FTransform& T, const FVector& N) { return T.TransformVectorNoScale(N * FTransform::GetSafeScaleReciprocal(T.GetScale3D())).GetSafeNormal(); }

	/** `Kind` : une valeur nulle marque une normale (goutte posée) ; sans lui, toutes sont des directions */
	TConstArrayView<FVector4f> Directions(const TArray<FVector4f>& In, int32 Num, const FTransform& T, bool bIdentity, TArray<FVector4f>& Out, const uint8* Kind = nullptr)
	{
		if (bIdentity) return TConstArrayView<FVector4f>(In.GetData(), Num);
		Out.SetNumUninitialized(Num, EAllowShrinking::No);
		for (int32 I = 0; I < Num; ++I)
		{
			const FVector S(In[I].X, In[I].Y, In[I].Z);
			const FVector D = Kind && !Kind[I] ? Normal(T, S) : Direction(T, S);
			Out[I] = FVector4f(float(D.X), float(D.Y), float(D.Z), In[I].W);
		}
		return Out;
	}
}

void FDropSweatNiagaraParams::Resolve(const UNiagaraComponent* Niagara)
{
	*this = FDropSweatNiagaraParams();
	if (!Niagara) return;
	using namespace DropSweatNiagara;
	const FNiagaraTypeDefinition Array(UNiagaraDataInterfaceArrayFloat4::StaticClass());
	const FNiagaraTypeDefinition Int = FNiagaraTypeDefinition::GetIntDef();
	const FNiagaraTypeDefinition Float = FNiagaraTypeDefinition::GetFloatDef();
	bDropCount = Has(Niagara, Int, DropCount);
	bDropPosRadius = Has(Niagara, Array, DropPosRadius);
	bDropNormalStretch = Has(Niagara, Array, DropNormalStretch);
	bDropDirPend = Has(Niagara, Array, DropDirPend);
	bDropMisc = Has(Niagara, Array, DropMisc);
	bImpactCount = Has(Niagara, Int, ImpactCount);
	bImpactPosRadius = Has(Niagara, Array, ImpactPosRadius);
	bImpactVelocity = Has(Niagara, Array, ImpactVelocity);
	bImpactNormal = Has(Niagara, Array, ImpactNormal);
	bIntensity = Has(Niagara, Float, Intensity);
	bLoopTime = Has(Niagara, Float, LoopTime);
	bDryness = Has(Niagara, Float, Dryness);
	const FNiagaraTypeDefinition Positions(UNiagaraDataInterfaceArrayPosition::StaticClass());
	const FNiagaraTypeDefinition Vectors(UNiagaraDataInterfaceArrayFloat3::StaticClass());
	bDropPosition = Has(Niagara, Positions, DropPosition);
	bDropRotation = Has(Niagara, FNiagaraTypeDefinition(UNiagaraDataInterfaceArrayQuat::StaticClass()), DropRotation);
	bDropScale = Has(Niagara, Vectors, DropScale);
	bDropKind = Has(Niagara, FNiagaraTypeDefinition(UNiagaraDataInterfaceArrayInt32::StaticClass()), DropKind);
	bImpactPosition = Has(Niagara, Positions, ImpactPosition);
	bImpactDirection = Has(Niagara, Vectors, ImpactDirection);
	bLightDir = Has(Niagara, FNiagaraTypeDefinition::GetVec3Def(), LightDir);
}

int32 FDropSweatNiagaraParams::Num() const
{
	return int32(bDropCount) + bDropPosRadius + bDropNormalStretch + bDropDirPend + bDropMisc + bImpactCount + bImpactPosRadius
		+ bImpactVelocity + bImpactNormal + bIntensity + bLoopTime + bDryness + bDropPosition + bDropRotation + bDropScale + bDropKind
		+ bImpactPosition + bImpactDirection + bLightDir;
}

UDropSweatNiagaraBridge::UDropSweatNiagaraBridge()
{
	PrimaryComponentTick.bCanEverTick = false;
}

UDropSweatComponent* UDropSweatNiagaraBridge::GetDropSweatComponent() const
{
	if (UDropSweatComponent* C = Cast<UDropSweatComponent>(DropSweat.GetComponent(GetOwner()))) return C;
	return GetOwner() ? GetOwner()->FindComponentByClass<UDropSweatComponent>() : nullptr;
}

UNiagaraComponent* UDropSweatNiagaraBridge::GetNiagaraComponent() const
{
	if (UNiagaraComponent* C = Cast<UNiagaraComponent>(Niagara.GetComponent(GetOwner()))) return C;
	return GetOwner() ? GetOwner()->FindComponentByClass<UNiagaraComponent>() : nullptr;
}

void UDropSweatNiagaraBridge::BeginPlay()
{
	Super::BeginPlay();
	Bind();
}

void UDropSweatNiagaraBridge::EndPlay(const EEndPlayReason::Type Reason)
{
	Unbind();
	Super::EndPlay(Reason);
}

void UDropSweatNiagaraBridge::Bind()
{
	Unbind();
	UDropSweatComponent* Source = GetDropSweatComponent();
	if (!Source) return;
	BoundDropSweat = Source;
	Handle = Source->OnEvaluated.AddUObject(this, &UDropSweatNiagaraBridge::OnEvaluated);
	if (UNiagaraComponent* Target = GetNiagaraComponent(); Target && bForceNiagaraTickLast)
	{
		Target->SetTickBehavior(ENiagaraTickBehavior::ForceTickLast);
	}
}

void UDropSweatNiagaraBridge::Unbind()
{
	if (UDropSweatComponent* Source = BoundDropSweat.Get()) Source->OnEvaluated.Remove(Handle);
	BoundDropSweat.Reset();
	Handle.Reset();
}

DECLARE_CYCLE_STAT(TEXT("DropSweat Niagara Push"), STAT_DropSweatNiagaraPush, STATGROUP_DropSweat);

void UDropSweatNiagaraBridge::OnEvaluated(const FDropSweatFrame& Frame)
{
	SCOPE_CYCLE_COUNTER(STAT_DropSweatNiagaraPush);
	UNiagaraComponent* Target = GetNiagaraComponent();
	UDropSweatComponent* Source = BoundDropSweat.Get();
	if (!Target || !Source)
	{
		StatParams = StatDrops = StatImpacts = 0;
		return;
	}
	// paramètres du système relus quand le composant ou son système change
	if (ResolvedFor.Get() != Target || ResolvedAsset.Get() != Target->GetAsset())
	{
		Params.Resolve(Target);
		ResolvedFor = Target;
		ResolvedAsset = Target->GetAsset();
	}
	FDropSweatNiagaraPush Args;
	if (Space == EDropSweatNiagaraSpace::World)
	{
		const USceneComponent* Mesh = Source->GetTargetMeshComponent();
		Args.ToSpace = Mesh ? Mesh->GetComponentTransform() : Source->GetComponentTransform();
	}
	Args.bDrops = bPushDrops;
	Args.bImpacts = bPushImpacts;
	Args.Intensity = Source->Intensity;
	Args.Dryness = Source->Dryness;
	Args.ContactAngle = Source->GetContactAngle();
	Args.CapContactAngle = NiagaraCapContactAngle;
	Args.LightDir = Source->LightDirection;
	const double T0 = FPlatformTime::Seconds();
	StatParams = PushFrame(Target, Frame, Args, &Params);
	StatPushMs = (FPlatformTime::Seconds() - T0) * 1e3;
	StatDrops = bPushDrops ? Frame.Num : 0;
	StatImpacts = bPushImpacts ? Frame.Impacts.Num() : 0;
}

int32 UDropSweatNiagaraBridge::PushFrame(UNiagaraComponent* Target, const FDropSweatFrame& Frame, const FTransform& ToSpace, bool bDrops, bool bImpacts,
	float Intensity, float Dryness, FDropSweatNiagaraParams* Cache)
{
	FDropSweatNiagaraPush Args;
	Args.ToSpace = ToSpace;
	Args.bDrops = bDrops;
	Args.bImpacts = bImpacts;
	Args.Intensity = Intensity;
	Args.Dryness = Dryness;
	return PushFrame(Target, Frame, Args, Cache);
}

int32 UDropSweatNiagaraBridge::PushFrame(UNiagaraComponent* Target, const FDropSweatFrame& Frame, const FDropSweatNiagaraPush& Args, FDropSweatNiagaraParams* Cache)
{
	if (!Target) return 0;
	FDropSweatNiagaraParams Local;
	if (!Cache)
	{
		Local.Resolve(Target);
		Cache = &Local;
	}
	const FDropSweatNiagaraParams& P = *Cache;
	using namespace DropSweatNiagara;
	using Lib = UNiagaraDataInterfaceArrayFunctionLibrary;
	const FTransform& ToSpace = Args.ToSpace;
	const bool bIdentity = ToSpace.Equals(FTransform::Identity, 0.0);
	const double RadiusScale = ToSpace.GetMaximumAxisScale();
	int32 Written = 0;

	if (Args.bDrops)
	{
		const int32 N = FMath::Min(Frame.Num, Frame.PosRadius.Num());
		if (P.bDropCount) { Target->SetVariableInt(DropCount, N); ++Written; }
		if (P.bDropPosRadius) { Lib::SetNiagaraArrayVector4(Target, DropPosRadius, Positions(Frame.PosRadius, N, ToSpace, bIdentity, RadiusScale, ScratchA)); ++Written; }
		if (P.bDropNormalStretch) { Lib::SetNiagaraArrayVector4(Target, DropNormalStretch, Directions(Frame.NormalStretch, N, ToSpace, bIdentity, ScratchB, Frame.Kind.GetData())); ++Written; }
		if (P.bDropDirPend) { Lib::SetNiagaraArrayVector4(Target, DropDirPend, Directions(Frame.DirPend, N, ToSpace, bIdentity, ScratchC)); ++Written; }
		if (P.bDropMisc) { Lib::SetNiagaraArrayVector4(Target, DropMisc, TConstArrayView<FVector4f>(Frame.Misc.GetData(), N)); ++Written; }
		if (P.bDropPosition || P.bDropRotation || P.bDropScale)
		{
			// pose du maillage unité, comme le rendu ISM, puis changement de repère (A * B : A d'abord)
			ScratchPos.SetNumUninitialized(N, EAllowShrinking::No);
			ScratchRot.SetNumUninitialized(N, EAllowShrinking::No);
			ScratchScale.SetNumUninitialized(N, EAllowShrinking::No);
			for (int32 I = 0; I < N; ++I)
			{
				const FTransform X = UDropSweatComponent::ComputeDropTransform(Frame, I, Args.ContactAngle, Args.CapContactAngle) * ToSpace;
				ScratchPos[I] = X.GetTranslation();
				ScratchRot[I] = FQuat4f(X.GetRotation());
				ScratchScale[I] = FVector3f(X.GetScale3D());
			}
			if (P.bDropPosition) { Lib::SetNiagaraArrayPosition(Target, DropPosition, ScratchPos); ++Written; }
			if (P.bDropRotation) { Lib::SetNiagaraArrayQuat(Target, DropRotation, ScratchRot); ++Written; }
			if (P.bDropScale) { Lib::SetNiagaraArrayVector(Target, DropScale, ScratchScale); ++Written; }
		}
		if (P.bDropKind)
		{
			ScratchKind.SetNumUninitialized(N, EAllowShrinking::No);
			for (int32 I = 0; I < N; ++I) ScratchKind[I] = Frame.Kind[I] ? 1 : 0;
			Lib::SetNiagaraArrayInt32(Target, DropKind, ScratchKind);
			++Written;
		}
	}
	if (Args.bImpacts)
	{
		const int32 N = Frame.Impacts.Num();
		if (P.bImpactCount) { Target->SetVariableInt(ImpactCount, N); ++Written; }
		if (P.bImpactPosRadius || P.bImpactVelocity || P.bImpactNormal || P.bImpactPosition || P.bImpactDirection)
		{
			TArray<FVector4f>& Pos = ScratchA;
			TArray<FVector4f>& Vel = ScratchB;
			TArray<FVector4f>& Nor = ScratchC;
			Pos.SetNumUninitialized(N, EAllowShrinking::No);
			Vel.SetNumUninitialized(N, EAllowShrinking::No);
			Nor.SetNumUninitialized(N, EAllowShrinking::No);
			ScratchPos.SetNumUninitialized(N, EAllowShrinking::No);
			ScratchScale.SetNumUninitialized(N, EAllowShrinking::No);
			for (int32 I = 0; I < N; ++I)
			{
				const FDropSweatImpact& Im = Frame.Impacts[I];
				const FVector X = ToSpace.TransformPosition(Im.Position);
				// vitesse : rotation et échelle (cm/s dans le repère cible) ; normale : inverse transposée
				const FVector V = ToSpace.TransformVector(Im.Velocity);
				const FVector Nm = Normal(ToSpace, Im.Normal);
				Pos[I] = FVector4f(float(X.X), float(X.Y), float(X.Z), float(Im.Radius * RadiusScale));
				Vel[I] = FVector4f(float(V.X), float(V.Y), float(V.Z), Im.Rank);
				Nor[I] = FVector4f(float(Nm.X), float(Nm.Y), float(Nm.Z), 0.f);
				ScratchPos[I] = X;
				ScratchScale[I] = FVector3f(Nm.GetSafeNormal(UE_SMALL_NUMBER, FVector::UpVector));
			}
			if (P.bImpactPosRadius) { Lib::SetNiagaraArrayVector4(Target, ImpactPosRadius, Pos); ++Written; }
			if (P.bImpactVelocity) { Lib::SetNiagaraArrayVector4(Target, ImpactVelocity, Vel); ++Written; }
			if (P.bImpactNormal) { Lib::SetNiagaraArrayVector4(Target, ImpactNormal, Nor); ++Written; }
			if (P.bImpactPosition) { Lib::SetNiagaraArrayPosition(Target, ImpactPosition, ScratchPos); ++Written; }
			if (P.bImpactDirection) { Lib::SetNiagaraArrayVector(Target, ImpactDirection, ScratchScale); ++Written; }
		}
	}
	if (P.bIntensity) { Target->SetVariableFloat(DropSweatNiagara::Intensity, Args.Intensity); ++Written; }
	if (P.bLoopTime) { Target->SetVariableFloat(LoopTime, Frame.LoopTime); ++Written; }
	if (P.bDryness) { Target->SetVariableFloat(DropSweatNiagara::Dryness, Args.Dryness); ++Written; }
	if (P.bLightDir) { Target->SetVariableVec3(DropSweatNiagara::LightDir, Args.LightDir.GetSafeNormal(UE_SMALL_NUMBER, FVector::UpVector)); ++Written; }
	return Written;
}
