#include "DropSweatShotMode.h"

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
#include "DropSweatNiagaraBridge.h"
#include "NiagaraComponent.h"
#include "NiagaraDataSetAccessor.h"
#include "NiagaraEmitterInstance.h"
#include "NiagaraSystem.h"
#include "NiagaraSystemInstance.h"
#include "NiagaraSystemInstanceController.h"
#include "Engine/DirectionalLight.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/SkyLight.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/TextureCube.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/PlayerStart.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/CommandLine.h"
#include "Misc/Paths.h"
#include "ShaderCompiler.h"
#include "UnrealClient.h"

DEFINE_LOG_CATEGORY_STATIC(LogDropSweatShot, Log, All);

namespace
{
	constexpr int32 SettleFrames = 90; // TSR et Lumen convergent sur une image fixe
	constexpr int32 MaxWaitFrames = 600;

	/**
	 * Caméra des captures : 1280 × 800, champ vertical 35°, exposition manuelle, sans flou de mouvement. Exposition des
	 * comparaisons avec Three.js : EV100 0 vaut une échelle 1/1,2 ; l'ACES de Three.js multiplie par 1/0,6 :
	 * log2(1,2 / 0,6) = 1. Personnage et carte (albédo de peau 0,53 contre 0,11 pour la pierre, sans référence
	 * Three.js) : 0, sinon la peau sature.
	 */
	UCameraComponent* SpawnShotCamera(UWorld* World, const FVector& Eye, const FRotator& Rotation, float ExposureBias)
	{
		ACameraActor* Cam = World->SpawnActor<ACameraActor>(Eye, Rotation);
		UCameraComponent* CamC = Cam->GetCameraComponent();
		// champ horizontal pour l'image de 1280 × 800 : le jeu maintient par défaut le champ vertical d'un cadre 16:9
		// (BaseEngine.ini, AspectRatio_MaintainYFOV), d'où l'axe imposé et le rapport de l'image
		CamC->SetConstraintAspectRatio(false);
		CamC->SetAspectRatio(1280.f / 800.f);
		CamC->bOverrideAspectRatioAxisConstraint = true;
		CamC->SetAspectRatioAxisConstraint(AspectRatio_MaintainXFOV);
		CamC->SetFieldOfView(FMath::RadiansToDegrees(2.0 * FMath::Atan(FMath::Tan(FMath::DegreesToRadians(17.5)) * 1280.0 / 800.0)));
		FPostProcessSettings& PP = CamC->PostProcessSettings;
		PP.bOverride_AutoExposureMethod = true;
		PP.AutoExposureMethod = AEM_Manual;
		PP.bOverride_AutoExposureApplyPhysicalCameraExposure = true;
		PP.AutoExposureApplyPhysicalCameraExposure = 0;
		PP.bOverride_AutoExposureBias = true;
		PP.AutoExposureBias = ExposureBias;
		PP.bOverride_MotionBlurAmount = true;
		PP.MotionBlurAmount = 0.f;
		CamC->PostProcessBlendWeight = 1.f;
		if (APlayerController* PC = World->GetFirstPlayerController()) PC->SetViewTarget(Cam);
		return CamC;
	}
}

ADropSweatShotMode::ADropSweatShotMode()
{
	PrimaryActorTick.bCanEverTick = true;
	DefaultPawnClass = nullptr;
}

void ADropSweatShotMode::StartPlay()
{
	Super::StartPlay();
	UWorld* World = GetWorld();
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatShot="), OutDir);
	FString Scene = TEXT("ledge");
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatScene="), Scene);
	const bool bCharacter = Scene == TEXT("character");
	FString TimesArg = bCharacter ? TEXT("20,45") : TEXT("7.3,15.9");
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatTimes="), TimesArg);
	TArray<FString> Parts;
	TimesArg.ParseIntoArray(Parts, TEXT(","));
	for (const FString& P : Parts) Times.Add(FCString::Atof(*P));
	bAnim = FParse::Param(FCommandLine::Get(), TEXT("DropSweatAnim"));
	Prefix = bCharacter ? TEXT("ue-char") : TEXT("ue");

	if (Scene == TEXT("map"))
	{
		// carte de démonstration ouverte telle quelle (L_DropSweat_Demo) : composants de la carte, vue du PlayerStart,
		// capture en lecture après convergence, retard au squelette mesuré sur le personnage
		bMapScene = true;
		Prefix = TEXT("ue-map");
		Times.Reset();
		int32 Count = 0;
		for (TActorIterator<AActor> It(World); It; ++It)
		{
			TInlineComponentArray<UDropSweatComponent*> Found(*It);
			for (UDropSweatComponent* D : Found)
			{
				++Count;
				USkeletalMeshComponent* SK = Cast<USkeletalMeshComponent>(D->GetTargetMeshComponent());
				UE_LOG(LogDropSweatShot, Display, TEXT("carte : %s, %s sur %s (%s)"), *It->GetActorNameOrLabel(), *GetPathNameSafe(D->Asset),
					*GetNameSafe(D->GetTargetMeshComponent()), SK ? TEXT("squelettique") : TEXT("statique"));
				if (SK || !Drops) { Drops = D; Body = SK; }
			}
		}
		APlayerStart* Start = nullptr;
		for (TActorIterator<APlayerStart> It(World); It && !Start; ++It) Start = *It;
		if (!Drops || !Start)
		{
			UE_LOG(LogDropSweatShot, Error, TEXT("carte sans composant DropSweat (%d) ou sans PlayerStart : lancer « unreal/build.ps1 -Content »"), Count);
			FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
			return;
		}
		SpawnShotCamera(World, Start->GetActorLocation(), Start->GetActorRotation(), 0.f);
		if (Body) PostTickHandle = FWorldDelegates::OnWorldPostActorTick.AddUObject(this, &ADropSweatShotMode::PostActorTick);
		bAnimRunning = true;
		AnimStart = Drops->LoopTime;
		Frames = 0;
		bRequested = false;
		return;
	}

	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, bCharacter
		? TEXT("/Game/DropSweatDemo/Character/DSB_Character.DSB_Character") : TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"));
	UObject* MeshObject = Binding ? Binding->Mesh.LoadSynchronous() : nullptr;
	UAnimSequence* Anim = bCharacter ? LoadObject<UAnimSequence>(nullptr, TEXT("/Game/DropSweatDemo/Character/SK_Character_Anim.SK_Character_Anim")) : nullptr;
	if (!Binding || !MeshObject || !Binding->Asset || (bCharacter ? (!Anim || !Cast<USkeletalMesh>(MeshObject)) : !Cast<UStaticMesh>(MeshObject)))
	{
		UE_LOG(LogDropSweatShot, Error, TEXT("contenu absent : lancer « unreal/build.ps1 -Content »"));
		FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
		return;
	}

	// support à l'origine (rebord, ou personnage animé en boucle), gouttes figées à l'instant demandé
	AActor* Ledge = nullptr;
	UMeshComponent* HostMesh = nullptr;
	if (bCharacter)
	{
		ASkeletalMeshActor* Actor = World->SpawnActor<ASkeletalMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
		Body = Actor->GetSkeletalMeshComponent();
		Body->SetSkeletalMeshAsset(Cast<USkeletalMesh>(MeshObject));
		Body->PlayAnimation(Anim, true);
		// pose figée des captures fixes : écart maximal du balancement, au quart de la période
		Body->SetPosition(StillPose, false);
		Body->SetPlayRate(0.f);
		Ledge = Actor;
		HostMesh = Body;
	}
	else
	{
		AStaticMeshActor* Actor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
		Actor->SetMobility(EComponentMobility::Movable);
		Actor->GetStaticMeshComponent()->SetStaticMesh(Cast<UStaticMesh>(MeshObject));
		Ledge = Actor;
		HostMesh = Actor->GetStaticMeshComponent();
	}
	Drops = NewObject<UDropSweatComponent>(Ledge, TEXT("DropSweat"));
	Drops->Asset = Binding->Asset;
	Drops->Binding = Binding;
	Drops->bAutoPlay = false;
	// support : matériau hôte d'exemple (fonction d'humidité), piloté par le composant
	if (UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost")))
	{
		// personnage : instance à la couleur de peau générée par le commandlet
		UMaterialInterface* Skin = bCharacter ? LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/DropSweatDemo/Character/MI_DropSweat_Skin.MI_DropSweat_Skin"), nullptr, LOAD_NoWarn) : nullptr;
		HostMesh->SetMaterial(0, Skin ? Skin : Host);
	}
	// lumière de l'exemple : soleil en (0,4 ; 0,8 ; 0,5) vers l'origine, glTF → Unreal (x, z, y)
	const FDropSweatSpace Space = Binding->GetSpace();
	auto ToUE = [&](double X, double Y, double Z) { return Space.Point(X, Y, Z); };
	Drops->LightDirection = ToUE(0.4, 0.8, 0.5).GetSafeNormal();
	if (FParse::Param(FCommandLine::Get(), TEXT("DropSweatCapLo")))
	{
		// rendu ISM avec la calotte du système Niagara d'exemple (demi-sphère 3 × 8 aplatie) au lieu de la calotte
		// construite à l'angle de contact de l'asset : isole l'effet du maillage dans la comparaison ISM / Niagara
		Drops->CapMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/DropSweat/Meshes/SM_DropCap_Lo.SM_DropCap_Lo"));
		Drops->CapMeshContactAngle = 90.f;
		Prefix += TEXT("-caplo");
	}
	Drops->SetupAttachment(Ledge->GetRootComponent());
	Drops->RegisterComponent();
	float DebugMode = 0.f;
	if (FParse::Param(FCommandLine::Get(), TEXT("DropSweatDebug"))) DebugMode = 1.f;
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatDebug="), DebugMode);
	if (DebugMode > 0.f)
	{
		// diagnostic du matériau des gouttes : DropSweat_Debug sur les instances de matériau des ISM (1 : bord et
		// caustique, 2 : UV de lecture du fond, 3 : fond seul à mi-intensité)
		TArray<UActorComponent*> Isms;
		Ledge->GetComponents(UInstancedStaticMeshComponent::StaticClass(), Isms);
		for (UActorComponent* C : Isms)
		{
			UInstancedStaticMeshComponent* Ism = Cast<UInstancedStaticMeshComponent>(C);
			UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(Ism->GetMaterial(0));
			float Value = -1.f;
			if (Mid)
			{
				Mid->SetScalarParameterValue(TEXT("DropSweat_Debug"), DebugMode);
				Mid->GetScalarParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_Debug")), Value);
			}
			UE_LOG(LogDropSweatShot, Display, TEXT("diagnostic : %s, matériau %s (parent %s), DropSweat_Debug %g"), *Ism->GetName(),
				*GetPathNameSafe(Ism->GetMaterial(0)), Mid ? *GetPathNameSafe(Mid->Parent) : TEXT("-"), Value);
		}
		Prefix += DebugMode > 1.5f ? FString::Printf(TEXT("-debug%d"), int32(DebugMode)) : FString(TEXT("-debug"));
	}
	UE_LOG(LogDropSweatShot, Display, TEXT("gouttes : %s ; support : %s"), Drops->DropMaterial ? *Drops->DropMaterial->GetPathName() : TEXT("aucun"),
		*GetNameSafe(HostMesh->GetMaterial(0)));
	FString NiagaraMode;
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatNiagara="), NiagaraMode);
	if (!NiagaraMode.IsEmpty())
	{
		// jalon 3.7 : système Niagara d'exemple généré par le commandlet, alimenté par le pont
		const bool bSplash = NiagaraMode == TEXT("splash");
		UNiagaraSystem* System = LoadObject<UNiagaraSystem>(nullptr, bSplash
			? TEXT("/DropSweat/Niagara/NS_DropSweat_Splash.NS_DropSweat_Splash") : TEXT("/DropSweat/Niagara/NS_DropSweat_Drops.NS_DropSweat_Drops"));
		if (!System)
		{
			UE_LOG(LogDropSweatShot, Error, TEXT("système Niagara absent : lancer « unreal/build.ps1 -Content »"));
			FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
			return;
		}
		bNiagaraDrops = !bSplash;
		if (bNiagaraDrops) Drops->bRenderWithInstancedMesh = false;
		Niagara = NewObject<UNiagaraComponent>(Ledge, TEXT("Niagara"));
		Niagara->SetAsset(System);
		Niagara->SetupAttachment(Ledge->GetRootComponent());
		Niagara->RegisterComponent();
		Bridge = NewObject<UDropSweatNiagaraBridge>(Ledge, TEXT("DropSweatNiagara"));
		Bridge->RegisterComponent(); // BeginPlay (partie en cours) : Bind
		if (!Bridge->HasBegunPlay()) Bridge->Bind();
		Prefix += bSplash ? TEXT("-splash") : TEXT("-ns");
		// les impacts sont rares sur le rebord (environ un par seconde) : lecture plus longue avant la capture animée
		if (bSplash) AnimSeconds = 6.f;
		UE_LOG(LogDropSweatShot, Display, TEXT("Niagara : %s, rendu ISM %s"), *System->GetPathName(), Drops->bRenderWithInstancedMesh ? TEXT("actif") : TEXT("coupé"));
	}
	ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(FVector::ZeroVector, (-ToUE(0.4, 0.8, 0.5)).Rotation());
	Sun->GetLightComponent()->SetMobility(EComponentMobility::Movable);
	// Three.js : luminance = intensité × albédo / π × cos, comme une lumière directionnelle Unreal en lux
	Sun->GetLightComponent()->SetIntensity(2.2f);
	Sun->GetLightComponent()->SetCastShadows(false); // l'exemple Three.js ne projette pas d'ombres
	ASkyLight* Sky = World->SpawnActor<ASkyLight>(FVector::ZeroVector, FRotator::ZeroRotator);
	USkyLightComponent* SkyC = Sky->GetLightComponent();
	SkyC->SetMobility(EComponentMobility::Movable);
	SkyC->SourceType = SLS_SpecifiedCubemap;
	// environnement de l'exemple : RoomEnvironment de Three.js exporté (tools/envmap), intensité 0,9
	// (scene.environmentIntensity) ; à défaut, cubemap du moteur
	UTextureCube* Room = LoadObject<UTextureCube>(nullptr, TEXT("/Game/DropSweatDemo/T_RoomEnvironment.T_RoomEnvironment"), nullptr, LOAD_NoWarn);
	SkyC->SetCubemap(Room ? Room : LoadObject<UTextureCube>(nullptr, TEXT("/Engine/MapTemplates/Sky/DaylightAmbientCubemap.DaylightAmbientCubemap")));
	SkyC->bLowerHemisphereIsBlack = false; // la pièce éclaire aussi par le bas
	SkyC->SetIntensity(Room ? 0.9f : 1.f);
	UE_LOG(LogDropSweatShot, Display, TEXT("ciel : %s"), *GetPathNameSafe(SkyC->Cubemap));
	SkyC->RecaptureSky();

	// caméra de l'exemple : (0,12 ; 0,04 ; 0,25) vers (0 ; 0 ; 0,02), champ vertical 35° à 1280 × 800 ; personnage
	// (capsule de 0,74 m) : vu de trois quarts à 1,3 m
	const FVector Eye = bCharacter ? ToUE(0.55, 0.55, 1.15) : ToUE(0.12, 0.04, 0.25);
	const FVector Target = bCharacter ? ToUE(0, 0.37, 0) : ToUE(0, 0, 0.02);
	UCameraComponent* CamC = SpawnShotCamera(World, Eye, (Target - Eye).Rotation(), bCharacter ? 0.f : 1.f);
	UE_LOG(LogDropSweatShot, Display, TEXT("caméra %s → %s, champ horizontal %.2f°"), *Eye.ToString(), *Target.ToString(), CamC->FieldOfView);
	if (Body || Niagara)
	{
		// retard au squelette, mesuré après tous les ticks d'acteurs : trame du composant contre une réévaluation sur la
		// pose finale de l'image
		PostTickHandle = FWorldDelegates::OnWorldPostActorTick.AddUObject(this, &ADropSweatShotMode::PostActorTick);
	}
	Begin(0);
}

void ADropSweatShotMode::Begin(int32 Index)
{
	Shot = Index;
	Frames = 0;
	bRequested = false;
	if (Shot == Times.Num() && bAnim && Times.Num())
	{
		// lecture : depuis le premier instant, capture 1 s plus tard (gouttes en mouvement, vecteurs de mouvement)
		Drops->Seek(Times[0]);
		Drops->bAutoPlay = true;
		if (Body) Body->SetPlayRate(1.f);
		bAnimRunning = true;
		AnimStart = Drops->LoopTime;
		return;
	}
	if (!Times.IsValidIndex(Shot))
	{
		LogNiagara();
		FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
		return;
	}
	Drops->Seek(Times[Shot]);
	Drops->Refresh();
	if (Body) UE_LOG(LogDropSweatShot, Display, TEXT("pose %.2f s, gouttes sur le squelette : %s"), Body->GetPosition(), Drops->IsFollowingSkeleton() ? TEXT("oui") : TEXT("non"));
	UE_LOG(LogDropSweatShot, Display, TEXT("τ %.2f s : %d gouttes"), Drops->LoopTime, Drops->GetStatInstances());
}

void ADropSweatShotMode::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	if (!Drops || !(Times.IsValidIndex(Shot) || bAnimRunning)) return;
	// le jeu lancé depuis l'éditeur compile à la demande les shaders absents du cache : tant qu'ils compilent, les
	// maillages concernés ne sont pas dessinés (gouttes absentes de la première capture après une régénération)
	if (!bRequested && GShaderCompilingManager && GShaderCompilingManager->IsCompiling())
	{
		if (Frames >= 0) UE_LOG(LogDropSweatShot, Display, TEXT("attente des shaders (%d tâches)"), GShaderCompilingManager->GetNumRemainingJobs());
		Frames = -1;
		return;
	}
	if (Frames < 0) Frames = 0;
	++Frames;
	const FString File = FPaths::Combine(OutDir.IsEmpty() ? FPaths::ProjectSavedDir() / TEXT("Shots") : OutDir,
		bAnimRunning ? Prefix + TEXT("-anim.png") : FString::Printf(TEXT("%s-%c.png"), *Prefix, TCHAR('a' + Shot)));
	if (bAnimRunning && !bMapScene && !bRequested)
	{
		if (Drops->LoopTime - AnimStart < AnimSeconds) return; // la lecture continue pendant la capture
	}
	if (!bRequested && ((bAnimRunning && !bMapScene) || Frames >= SettleFrames))
	{
		IFileManager::Get().Delete(*File, false, true, true);
		FScreenshotRequest::RequestScreenshot(File, false, false);
		bRequested = true;
		UE_LOG(LogDropSweatShot, Display, TEXT("capture %s (%d gouttes)"), *File, Drops->GetStatInstances());
	}
	else if (bRequested && ((!FScreenshotRequest::IsScreenshotRequested() && IFileManager::Get().FileSize(*File) > 0) || Frames > MaxWaitFrames))
	{
		if (Frames > MaxWaitFrames) UE_LOG(LogDropSweatShot, Error, TEXT("capture %s : délai dépassé"), *File);
		if (bAnimRunning)
		{
			bAnimRunning = false;
			LogNiagara();
			if (Body)
			{
				// déplacement proportionnel à la durée d'image : ramené à 60 images par seconde
				const double MeanDt = LagFrames ? DeltaSum / LagFrames : 0.0;
				UE_LOG(LogDropSweatShot, Display, TEXT("lecture : %d images (%.1f ms en moyenne), gouttes sur le squelette %d ; retard max %.3g cm, pour un déplacement max du sommet de la tête de %.3g cm par image (%.3g cm à 60 i/s) ; évaluation %.3f ms en moyenne (max %.3f), instances %.3f ms"),
					LagFrames, MeanDt * 1e3, SkinnedFrames, MaxLag, MaxStep, MeanDt > 0 ? MaxStep / (MeanDt * 60.0) : 0.0,
					LagFrames ? EvalMsSum / LagFrames : 0.0, EvalMsMax, LagFrames ? UpdateMsSum / LagFrames : 0.0);
			}
			FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
			return;
		}
		Begin(Shot + 1);
	}
}

void ADropSweatShotMode::EndPlay(const EEndPlayReason::Type Reason)
{
	FWorldDelegates::OnWorldPostActorTick.Remove(PostTickHandle);
	Super::EndPlay(Reason);
}

void ADropSweatShotMode::PostActorTick(UWorld* InWorld, ELevelTick, float DeltaSeconds)
{
	if (InWorld != GetWorld() || !Drops) return;
	if (Niagara) VerifyNiagara();
	if (!bAnimRunning || !Body) return;
	++LagFrames;
	SkinnedFrames += Drops->IsFollowingSkeleton() ? 1 : 0;
	MaxLag = FMath::Max(MaxLag, Drops->MeasureSkeletonLag());
	EvalMsSum += Drops->GetStatEvalMs();
	EvalMsMax = FMath::Max(EvalMsMax, Drops->GetStatEvalMs());
	UpdateMsSum += Drops->GetStatUpdateMs();
	DeltaSum += DeltaSeconds;
	// ordre de grandeur d'un retard d'une image : déplacement, d'une image à l'autre, du sommet de la tête (pôle haut de
	// la capsule au repos), porté par le dernier os
	const TArray<FTransform>& Pose = Body->GetComponentSpaceTransforms();
	const TArray<FMatrix44f>& RefInv = Body->GetSkinnedAsset()->GetRefBasesInvMatrix();
	if (Pose.Num() && Pose.Num() >= RefInv.Num() && RefInv.Num())
	{
		const int32 Top = RefInv.Num() - 1;
		const FVector Head = (FMatrix(RefInv[Top]) * Pose[Top].ToMatrixWithScale()).TransformPosition(Body->GetSkinnedAsset()->GetBounds().GetBox().Max * FVector(0, 0, 1));
		if (bHasPrevHead) MaxStep = FMath::Max(MaxStep, FVector::Dist(Head, PrevHead));
		PrevHead = Head;
		bHasPrevHead = true;
	}
}

void ADropSweatShotMode::VerifyNiagara()
{
	FNiagaraSystemInstanceControllerPtr Controller = Niagara->GetSystemInstanceController();
	FNiagaraSystemInstance* Instance = Controller.IsValid() ? Controller->GetSystemInstance_Unsafe() : nullptr;
	if (!Instance || Instance->GetEmitters().IsEmpty()) return;
	Instance->WaitForConcurrentTickDoNotFinalize(true);
	const FNiagaraDataSet& Data = Instance->GetEmitters()[0]->GetParticleData();
	const FNiagaraDataBuffer* Buffer = Data.GetCurrentData();
	const int32 Count = Buffer ? int32(Buffer->GetNumInstances()) : 0;
	if (Bridge) NiagaraPushMs = FMath::Max(NiagaraPushMs, Bridge->GetStatPushMs());
	if (!bNiagaraDrops)
	{
		// éclaboussures : particules vivantes, impacts poussés, gouttelettes nées dans l'image
		SplashMaxParticles = FMath::Max(SplashMaxParticles, Count);
		SplashImpacts += Bridge ? Bridge->GetStatImpacts() : 0;
		++NiagaraFrames;
		VerifySplash(Data, Count, *Instance);
		return;
	}
	const FDropSweatFrame& Frame = Drops->GetCurrentFrame();
	++NiagaraFrames;
	NiagaraMaxDrops = FMath::Max(NiagaraMaxDrops, Frame.Num);
	if (Count != Frame.Num) ++NiagaraCountMismatch;
	FNiagaraDataSetAccessor<FNiagaraPosition> PosA;
	FNiagaraDataSetAccessor<FQuat4f> RotA;
	FNiagaraDataSetAccessor<FVector3f> ScaleA;
	FNiagaraDataSetAccessor<int32> TagA;
	PosA.Init(Data, TEXT("Position"));
	RotA.Init(Data, TEXT("MeshOrientation"));
	ScaleA.Init(Data, TEXT("Scale"));
	TagA.Init(Data, TEXT("VisibilityTag"));
	const auto Pos = PosA.GetReader(Data);
	const auto Rot = RotA.GetReader(Data);
	const auto Scale = ScaleA.GetReader(Data);
	const auto Tag = TagA.GetReader(Data);
	if (!Pos.IsValid() || !Rot.IsValid() || !Scale.IsValid() || !Tag.IsValid())
	{
		UE_LOG(LogDropSweatShot, Error, TEXT("Niagara : attributs Position, MeshOrientation, Scale ou VisibilityTag absents"));
		return;
	}
	const UMeshComponent* Mesh = Drops->GetTargetMeshComponent();
	const FTransform ToWorld = Mesh ? Mesh->GetComponentTransform() : Drops->GetComponentTransform();
	const FNiagaraLWCConverter Lwc = Instance->GetLWCConverter(false);
	const double Contact = Drops->GetContactAngle();
	if (NiagaraFrames <= 3 || (NiagaraFrames % 100) == 0)
	{
		// diagnostic : nombre, particule 0 et goutte la plus proche
		double Best = TNumericLimits<double>::Max();
		int32 BestI = -1;
		const FVector P0 = Count ? Lwc.ConvertSimulationPositionToWorld(Pos.Get(0)) : FVector::ZeroVector;
		for (int32 I = 0; I < Frame.Num; ++I)
		{
			const double D = FVector::Dist(P0, (UDropSweatComponent::ComputeDropTransform(Frame, I, Contact, 90.0) * ToWorld).GetTranslation());
			if (D < Best) { Best = D; BestI = I; }
		}
		UE_LOG(LogDropSweatShot, Display, TEXT("Niagara image %d : %d particules pour %d gouttes (τ %.3f) ; particule 0 à %s, goutte la plus proche %d à %.3g cm"),
			NiagaraFrames, Count, Frame.Num, Frame.LoopTime, *P0.ToString(), BestI, Best);
	}
	for (int32 I = 0; I < FMath::Min(Count, Frame.Num); ++I)
	{
		const FTransform X = UDropSweatComponent::ComputeDropTransform(Frame, I, Contact, Bridge ? Bridge->NiagaraCapContactAngle : 90.f) * ToWorld;
		const FVector P = Lwc.ConvertSimulationPositionToWorld(Pos.Get(I));
		NiagaraMaxPos = FMath::Max(NiagaraMaxPos, FVector::Dist(P, X.GetTranslation()));
		NiagaraMaxScale = FMath::Max(NiagaraMaxScale, (FVector(Scale.Get(I)) - X.GetScale3D()).GetAbsMax());
		NiagaraMaxAngle = FMath::Max(NiagaraMaxAngle, FMath::RadiansToDegrees(FQuat(Rot.Get(I)).AngularDistance(X.GetRotation())));
		if (Tag.Get(I) != (Frame.Kind[I] ? 1 : 0)) ++NiagaraTagMismatch;
	}
}

void ADropSweatShotMode::VerifySplash(const FNiagaraDataSet& Data, int32 Count, FNiagaraSystemInstance& Instance)
{
	// une gouttelette née dans l'image n'a pas encore été mise à jour : âge nul, position de l'impact, vitesse du cône
	FNiagaraDataSetAccessor<FNiagaraPosition> PosA;
	FNiagaraDataSetAccessor<FVector3f> VelA;
	FNiagaraDataSetAccessor<float> AgeA;
	PosA.Init(Data, TEXT("Position"));
	VelA.Init(Data, TEXT("Velocity"));
	AgeA.Init(Data, TEXT("Age"));
	const auto Pos = PosA.GetReader(Data);
	const auto Vel = VelA.GetReader(Data);
	const auto Age = AgeA.GetReader(Data);
	if (!Pos.IsValid() || !Vel.IsValid() || !Age.IsValid())
	{
		UE_LOG(LogDropSweatShot, Error, TEXT("éclaboussures : attributs Position, Velocity ou Age absents"));
		return;
	}
	const TArray<FDropSweatImpact>& Impacts = Drops->GetCurrentFrame().Impacts;
	const UMeshComponent* Mesh = Drops->GetTargetMeshComponent();
	const FTransform ToWorld = Mesh ? Mesh->GetComponentTransform() : Drops->GetComponentTransform();
	const FNiagaraLWCConverter Lwc = Instance.GetLWCConverter(false);
	int32 Born = 0;
	for (int32 I = 0; I < Count; ++I)
	{
		if (Age.Get(I) != 0.f) continue;
		++Born;
		const FVector P = Lwc.ConvertSimulationPositionToWorld(Pos.Get(I));
		double Best = TNumericLimits<double>::Max();
		FVector Normal = FVector::UpVector;
		for (const FDropSweatImpact& Im : Impacts)
		{
			const double D = FVector::Dist(P, ToWorld.TransformPosition(Im.Position));
			if (D < Best) { Best = D; Normal = ToWorld.TransformVectorNoScale(Im.Normal).GetSafeNormal(); }
		}
		if (Impacts.IsEmpty()) continue;
		SplashMaxPos = FMath::Max(SplashMaxPos, Best);
		const FVector V(Vel.Get(I));
		const double Speed = V.Length();
		SplashMinSpeed = FMath::Min(SplashMinSpeed, Speed);
		SplashMaxSpeed = FMath::Max(SplashMaxSpeed, Speed);
		if (Speed > 0) SplashMaxConeAngle = FMath::Max(SplashMaxConeAngle, FMath::RadiansToDegrees(FMath::Acos(FMath::Clamp(V.Dot(Normal) / Speed, -1.0, 1.0))));
	}
	SplashBorn += Born;
	if (Born != Impacts.Num() * 6) ++SplashCountMismatch;
}

void ADropSweatShotMode::LogNiagara() const
{
	if (!Niagara) return;
	if (bNiagaraDrops)
	{
		UE_LOG(LogDropSweatShot, Display, TEXT("Niagara seul : %d images vérifiées, jusqu'à %d gouttes ; nombres différents %d fois, étiquettes fausses %d ; écart max position %.3g cm, échelle %.3g, rotation %.3g° ; poussée max %.3f ms"),
			NiagaraFrames, NiagaraMaxDrops, NiagaraCountMismatch, NiagaraTagMismatch, NiagaraMaxPos, NiagaraMaxScale, NiagaraMaxAngle, NiagaraPushMs);
	}
	else
	{
		UE_LOG(LogDropSweatShot, Display, TEXT("éclaboussures : %d images, %d impacts poussés, %d gouttelettes nées (6 par impact attendues, images en écart %d), jusqu'à %d vivantes ; écart max à l'impact %.3g cm, angle max au cône %.3g° (≤ 50), vitesse %.3g à %.3g cm/s (40 à 110) ; poussée max %.3f ms"),
			NiagaraFrames, SplashImpacts, SplashBorn, SplashCountMismatch, SplashMaxParticles, SplashMaxPos, SplashMaxConeAngle,
			SplashBorn ? SplashMinSpeed : 0.0, SplashMaxSpeed, NiagaraPushMs);
	}
}
