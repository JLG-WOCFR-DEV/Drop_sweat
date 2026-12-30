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
#if WITH_DROPSWEAT_NIAGARA
#include "DropSweatNiagaraBridge.h"
#include "NiagaraComponent.h"
#include "NiagaraDataSetAccessor.h"
#include "NiagaraEmitterInstance.h"
#include "NiagaraSystem.h"
#include "NiagaraSystemInstance.h"
#include "NiagaraSystemInstanceController.h"
#endif
#include "Engine/DirectionalLight.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/SkyLight.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/TextureCube.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "HAL/IConsoleManager.h"
#include "GameFramework/PlayerStart.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "Materials/MaterialInstanceDynamic.h"
#if WITH_EDITOR
#include "Materials/Material.h"
#include "Materials/MaterialExpressionConstant.h"
#include "Materials/MaterialExpressionConstant4Vector.h"
#include "Materials/MaterialExpressionLinearInterpolate.h"
#include "Materials/MaterialExpressionSceneTexture.h"
#endif
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "ShaderCompiler.h"
#include "UnrealClient.h"
#include "DynamicRHI.h"
#include "Engine/GameViewportClient.h"
#include "ProfilingDebugging/MiscTrace.h"
#include "RenderTimer.h"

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

	/**
	 * Paysage schématique face à la caméra, 25 cm derrière la cible (lentille, 6.4d.4) : ciel, sol, repère rouge à gauche.
	 * Mêmes dimensions que `fond` dans film.ts.
	 */
	void SpawnLandscape(UWorld* World, const FVector& Eye, const FVector& Target)
	{
		UStaticMesh* Plane = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Plane.Plane"));
		UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
		if (!Plane || !Host) return;
		const FVector Fwd = (Target - Eye).GetSafeNormal();
		const FRotationMatrix View(Fwd.Rotation());
		const FVector Right = View.GetUnitAxis(EAxis::Y), Up = View.GetUnitAxis(EAxis::Z);
		struct FPanel { FColor Color; double X, Y, Z, W, H; }; // cm ; Z vers la caméra
		for (const FPanel& P : { FPanel{ FColor(0x7f, 0xb2, 0xe5), 0, 50, 0, 200, 100 }, FPanel{ FColor(0x9a, 0x7b, 0x4f), 0, -50, 0, 200, 100 }, FPanel{ FColor(0xc8, 0x20, 0x1e), -6, 3, 0.2, 2, 6 } })
		{
			AStaticMeshActor* A = World->SpawnActor<AStaticMeshActor>(Target + Fwd * (25.0 - P.Z) + Right * P.X + Up * P.Y, FRotationMatrix::MakeFromZX(-Fwd, Up).Rotator());
			A->SetMobility(EComponentMobility::Movable);
			UStaticMeshComponent* C = A->GetStaticMeshComponent();
			C->SetStaticMesh(Plane);
			C->SetWorldScale3D(FVector(P.H / 100.0, P.W / 100.0, 1.0)); // plan du moteur : 100 cm
			C->SetMaterial(0, Host);
			if (UMaterialInstanceDynamic* Mid = C->CreateAndSetMaterialInstanceDynamic(0)) Mid->SetVectorParameterValue(TEXT("HostColor"), FLinearColor::FromSRGBColor(P.Color));
		}
	}

#if WITH_EDITOR
	/** Brume plein écran posée avant le flou de profondeur, comme celle du ciel de Raider (lot 6.4i) : clarté unie 0,8. */
	UMaterial* MakeHazeMaterial(float Amount)
	{
		UMaterial* M = NewObject<UMaterial>(GetTransientPackage(), TEXT("M_DropSweatHaze"));
		M->MaterialDomain = MD_PostProcess;
		M->BlendableLocation = BL_SceneColorBeforeDOF;
		auto Add = [M](UMaterialExpression* E) { E->Material = M; M->GetExpressionCollection().AddExpression(E); };
		UMaterialExpressionSceneTexture* Scene = NewObject<UMaterialExpressionSceneTexture>(M);
		Scene->SceneTextureId = PPI_PostProcessInput0;
		UMaterialExpressionConstant4Vector* Haze = NewObject<UMaterialExpressionConstant4Vector>(M);
		Haze->Constant = FLinearColor(0.8f, 0.8f, 0.8f, 0.f);
		UMaterialExpressionConstant* Alpha = NewObject<UMaterialExpressionConstant>(M);
		Alpha->R = Amount;
		UMaterialExpressionLinearInterpolate* Mix = NewObject<UMaterialExpressionLinearInterpolate>(M);
		Mix->A.Connect(0, Scene);
		Mix->B.Connect(0, Haze);
		Mix->Alpha.Connect(0, Alpha);
		Add(Scene);
		Add(Haze);
		Add(Alpha);
		Add(Mix);
		M->GetEditorOnlyData()->EmissiveColor.Connect(0, Mix);
		M->PostEditChange();
		return M;
	}
#endif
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
	bWitnessMode = FParse::Param(FCommandLine::Get(), TEXT("DropSweatWitness"));
	if (bWitnessMode)
	{
		StartWitness();
		return;
	}
	FString Scene = TEXT("ledge");
	const bool bHasSceneArg = FParse::Value(FCommandLine::Get(), TEXT("DropSweatScene="), Scene);
	const bool bHasBench = FParse::Param(FCommandLine::Get(), TEXT("DropSweatBench")) || FParse::Value(FCommandLine::Get(), TEXT("DropSweatBench="), BenchFrames);
	const bool bHasLodSweepArg = FParse::Param(FCommandLine::Get(), TEXT("DropSweatLodSweep"));
	// Lancement autonome sans option de capture ni de banc : rester ouvert sur L_DropSweat_Demo à la vue du PlayerStart
	if (OutDir.IsEmpty() && !bHasSceneArg && !bHasBench && !bHasLodSweepArg)
	{
		bInteractiveMode = true;
		for (TActorIterator<APlayerStart> It(World); It; ++It)
		{
			SpawnShotCamera(World, It->GetActorLocation(), It->GetActorRotation(), 0.f);
			break;
		}
		return;
	}
	const bool bCharacter = Scene == TEXT("character");
	// static (jalon 3.8) : la capsule du personnage en maillage statique, même boucle (mesures sur support statique)
	const bool bStaticChar = Scene == TEXT("static");
	const bool bCharLook = bCharacter || bStaticChar;
	// plant (jalon 5.6) : plante à feuilles sous la pluie (pnpm plant), givre et buée en option
	const bool bPlant = Scene == TEXT("plant");
	// can / glass (lot 6.7d) : canette avec buée balayée, vitre verticale devant fond contrasté
	const bool bCan = Scene == TEXT("can");
	const bool bGlass = Scene == TEXT("glass");
	// wall / shoe (lot 7.6b) : supports de la boue
	const bool bWall = Scene == TEXT("wall");
	const bool bShoe = Scene == TEXT("shoe");
	// -DropSweatBinding=/Game/…/DSB_X (lot 6.3b) : n'importe quelle liaison, cadrée sur son maillage ; instants par défaut
	// à 45 et 85 % de la boucle
	FString BindingArg;
	const bool bBindingScene = FParse::Value(FCommandLine::Get(), TEXT("DropSweatBinding="), BindingArg) && !BindingArg.IsEmpty();
	FString TimesArg = bCharLook ? TEXT("20,45") : TEXT("7.3,15.9");
	const bool bTimesGiven = FParse::Value(FCommandLine::Get(), TEXT("DropSweatTimes="), TimesArg);
	TArray<FString> Parts;
	TimesArg.ParseIntoArray(Parts, TEXT(","));
	for (const FString& P : Parts) Times.Add(FCString::Atof(*P));
	bAnim = FParse::Param(FCommandLine::Get(), TEXT("DropSweatAnim"));
	Prefix = bCharacter ? TEXT("ue-char") : bStaticChar ? TEXT("ue-static") : bPlant ? TEXT("ue-plant") : bCan ? TEXT("ue-can") : bGlass ? TEXT("ue-glass") : bWall ? TEXT("ue-wall") : bShoe ? TEXT("ue-shoe") : TEXT("ue");
	if (bBindingScene) Prefix = TEXT("ue-bind-") + FPackageName::GetShortName(FPackageName::ObjectPathToPackageName(BindingArg));
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatBench="), BenchFrames);
	if (FParse::Param(FCommandLine::Get(), TEXT("DropSweatBench")) && BenchFrames <= 0) BenchFrames = 600;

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

	// -DropSweatMasked : variante masquée du personnage (étape 4.1, seul le haut du tronc transpire)
	const bool bMasked = bCharacter && FParse::Param(FCommandLine::Get(), TEXT("DropSweatMasked"));
	if (bMasked) Prefix += TEXT("-mask");
	// -DropSweatPosed : variante animée (étape 4.2, balancement joué pendant le bake) ; -DropSweatAnimSeconds=x : durée
	// de la lecture avant la capture animée (mesure d'alignement sur plusieurs balancements)
	bPosed = bCharacter && !bMasked && FParse::Param(FCommandLine::Get(), TEXT("DropSweatPosed"));
	if (bPosed) Prefix += TEXT("-posed");
	// -DropSweatUV : variante aux UV de texture repliées (étape 4.3), carte des traînées dans le second canal
	const bool bUVVariant = bCharacter && !bMasked && !bPosed && FParse::Param(FCommandLine::Get(), TEXT("DropSweatUV"));
	if (bUVVariant) Prefix += TEXT("-uv");
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatAnimSeconds="), AnimSeconds);
	UDropSweatBinding* Binding = bBindingScene ? LoadObject<UDropSweatBinding>(nullptr, *(BindingArg.Contains(TEXT(".")) ? BindingArg
		: BindingArg + TEXT(".") + FPackageName::GetShortName(BindingArg)), nullptr, LOAD_NoWarn) : LoadObject<UDropSweatBinding>(nullptr, bUVVariant ? TEXT("/Game/DropSweatDemo/Character/DSB_CharacterUV.DSB_CharacterUV")
		: bPosed ? TEXT("/Game/DropSweatDemo/Character/DSB_CharacterAnim.DSB_CharacterAnim")
		: bMasked ? TEXT("/Game/DropSweatDemo/Character/DSB_CharacterMask.DSB_CharacterMask")
		: bCharacter ? TEXT("/Game/DropSweatDemo/Character/DSB_Character.DSB_Character")
		: bStaticChar ? TEXT("/Game/DropSweatDemo/Character/DSB_CharacterStatic.DSB_CharacterStatic")
		: bPlant ? TEXT("/Game/DropSweatDemo/Plant/DSB_PlantLeafRain.DSB_PlantLeafRain")
		: bCan ? TEXT("/Game/DropSweatDemo/Can/DSB_CanCondensation.DSB_CanCondensation")
		: bGlass ? TEXT("/Game/DropSweatDemo/Glass/DSB_GlassRain.DSB_GlassRain")
		: bWall ? TEXT("/Game/DropSweatDemo/Wall/DSB_WallRain.DSB_WallRain")
		: bShoe ? TEXT("/Game/DropSweatDemo/Shoe/DSB_ShoeRain.DSB_ShoeRain")
		: TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"));
	UObject* MeshObject = Binding ? Binding->Mesh.LoadSynchronous() : nullptr;
	// liaison quelconque : squelettique si son maillage l'est, clip <maillage>_Anim facultatif (nom donné par Interchange)
	const bool bSkeletal = bCharacter || (bBindingScene && Cast<USkeletalMesh>(MeshObject));
	UAnimSequence* Anim = bCharacter ? LoadObject<UAnimSequence>(nullptr, bUVVariant ? TEXT("/Game/DropSweatDemo/Character/SK_CharacterUV_Anim.SK_CharacterUV_Anim")
		: TEXT("/Game/DropSweatDemo/Character/SK_Character_Anim.SK_Character_Anim"))
		: bSkeletal ? LoadObject<UAnimSequence>(nullptr, *(MeshObject->GetOutermost()->GetName() + TEXT("_Anim.") + MeshObject->GetName() + TEXT("_Anim")), nullptr, LOAD_NoWarn | LOAD_Quiet)
		: nullptr;
	if (!Binding || !MeshObject || !Binding->Asset || (bCharacter ? (!Anim || !Cast<USkeletalMesh>(MeshObject)) : !bSkeletal && !Cast<UStaticMesh>(MeshObject)))
	{
		UE_LOG(LogDropSweatShot, Error, TEXT("contenu absent (%s) : lancer « unreal/build.ps1 -Content »%s"), bBindingScene ? *BindingArg : TEXT("démonstration"),
			bBindingScene ? TEXT(" ou « unreal/build.ps1 -Bind »") : TEXT(""));
		FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
		return;
	}
	if (bBindingScene)
	{
		if (!bTimesGiven)
		{
			Times = { Binding->Asset->LoopDuration * 0.45f, Binding->Asset->LoopDuration * 0.85f };
		}
		UE_LOG(LogDropSweatShot, Display, TEXT("liaison %s : %s sur %s (%s%s), boucle %.1f s, résidu max %.4f mm"), *Binding->GetPathName(), *Binding->Asset->GetName(),
			*MeshObject->GetPathName(), bSkeletal ? TEXT("squelettique") : TEXT("statique"), Anim ? *FString::Printf(TEXT(", clip %s"), *Anim->GetName()) : TEXT(""),
			Binding->Asset->LoopDuration, Binding->MaxResidualCm * 10.f);
	}

	// support à l'origine (rebord, ou personnage animé en boucle), gouttes figées à l'instant demandé
	AActor* Ledge = nullptr;
	UMeshComponent* HostMesh = nullptr;
	if (bSkeletal)
	{
		ASkeletalMeshActor* Actor = World->SpawnActor<ASkeletalMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
		Body = Actor->GetSkeletalMeshComponent();
		Body->SetSkeletalMeshAsset(Cast<USkeletalMesh>(MeshObject));
		if (Anim)
		{
			Body->PlayAnimation(Anim, true);
			// pose figée des captures fixes : écart maximal du balancement, au quart de la période
			Body->SetPosition(StillPose, false);
			Body->SetPlayRate(0.f);
		}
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
		// personnage : instance à la couleur de peau ; plante : matériau à nervures ; canette : rouge métallique
		UMaterialInterface* Skin = bCharLook ? LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/DropSweatDemo/Character/MI_DropSweat_Skin.MI_DropSweat_Skin"), nullptr, LOAD_NoWarn)
			: bPlant ? LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/DropSweatDemo/Plant/M_DropSweat_Leaf.M_DropSweat_Leaf"), nullptr, LOAD_NoWarn)
			: bCan ? LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/DropSweatDemo/Can/MI_DropSweat_Can.MI_DropSweat_Can"), nullptr, LOAD_NoWarn)
			: bShoe ? LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/DropSweatDemo/Shoe/MI_DropSweat_Shoe.MI_DropSweat_Shoe"), nullptr, LOAD_NoWarn) : nullptr;
		HostMesh->SetMaterial(0, Skin ? Skin : Host);
	}
	// -DropSweatCrust (lot 7.6f) : croûte de boue autour de la semelle, au même endroit que la chaussure
	if (bShoe && FParse::Param(FCommandLine::Get(), TEXT("DropSweatCrust")))
	{
		Crust = NewObject<UStaticMeshComponent>(Ledge, TEXT("MudCrust"));
		Crust->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Game/DropSweatDemo/Shoe/SM_ShoeCrust.SM_ShoeCrust")));
		Crust->SetupAttachment(HostMesh);
		Crust->RegisterComponent();
		if (!Crust->GetStaticMesh()) UE_LOG(LogDropSweatShot, Error, TEXT("croûte de boue absente"));
	}
	if (bCan)
	{
		if (UMaterialInstanceDynamic* Mid = HostMesh->CreateAndSetMaterialInstanceDynamic(0))
		{
			Mid->SetScalarParameterValue(TEXT("DropSweat_MicroDensity"), 0.6f);
			Mid->SetScalarParameterValue(TEXT("DropSweat_Porosity"), 0.1f);
		}
		Drops->Condensation = 1.f;
		Drops->FogAge = 20.f;
	}
	if (bGlass)
	{
		// vitre : panneau opaque caché pour laisser voir le fond damier contrasté à travers la réfraction des gouttes
		HostMesh->SetVisibility(false, false);
		Drops->bPauseWhenNotRendered = false;
	}
	// -DropSweatMicro=densité : micro-condensation du support (MID repris par le composant), pour voir le masque
	float Micro = -1.f;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatMicro="), Micro) && Micro >= 0.f)
	{
		if (UMaterialInstanceDynamic* Mid = HostMesh->CreateAndSetMaterialInstanceDynamic(0)) Mid->SetScalarParameterValue(TEXT("DropSweat_MicroDensity"), Micro);
		Prefix += FString::Printf(TEXT("-micro%02d"), FMath::RoundToInt(Micro * 100.f));
	}
	// -DropSweatHostScalars=Nom:valeur,… (lot 6.4b) : paramètres DropSweat_* du support (Absorb:4,FilmCoat:0.15,…)
	FString HostScalars;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatHostScalars="), HostScalars, false))
	{
		TArray<FString> Pairs;
		HostScalars.ParseIntoArray(Pairs, TEXT(","));
		for (UMeshComponent* Mesh : { HostMesh, static_cast<UMeshComponent*>(Crust.Get()) })
		{
			UMaterialInstanceDynamic* Mid = Mesh ? Mesh->CreateAndSetMaterialInstanceDynamic(0) : nullptr;
			for (const FString& Pair : Pairs)
			{
				FString Name, Value;
				if (Mid && Pair.Split(TEXT(":"), &Name, &Value)) Mid->SetScalarParameterValue(FName(*(TEXT("DropSweat_") + Name)), FCString::Atof(*Value));
			}
		}
	}
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatDryness="), Drops->Dryness);
	// -DropSweatPinch=s : durée du col des gouttes qui se détachent (lot 6.4d.3)
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatPinch="), Drops->PinchTime);
	// -DropSweatFrost=x, -DropSweatCondensation=x, -DropSweatFogAge=s (étape 5) : givre et buée du composant ; le gel
	// progresse au temps réel pendant l'attente de la capture (0,4 s par goutte, largement couvert)
	float FrostArg = -1.f, CondArg = -1.f, FogAgeArg = -1.f;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatFrost="), FrostArg) && FrostArg >= 0.f)
	{
		Drops->Frost = FMath::Clamp(FrostArg, 0.f, 1.f);
		Prefix += FString::Printf(TEXT("-frost%03d"), FMath::RoundToInt(Drops->Frost * 100.f));
	}
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatCondensation="), CondArg) && CondArg >= 0.f)
	{
		Drops->Condensation = FMath::Clamp(CondArg, 0.f, 1.f);
		Prefix += FString::Printf(TEXT("-fog%03d"), FMath::RoundToInt(Drops->Condensation * 100.f));
	}
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatFogAge="), FogAgeArg) && FogAgeArg >= 0.f)
	{
		Drops->FogAge = FogAgeArg;
		Prefix += FString::Printf(TEXT("-age%g"), FogAgeArg);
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
	HostMeshComponent = HostMesh;
	// captures de comparaison et banc : niveau 0 imposé (toutes les gouttes) ; le balayage laisse le composant choisir
	bLodSweep = FParse::Param(FCommandLine::Get(), TEXT("DropSweatLodSweep"));
	Drops->ForcedLod = bLodSweep ? -1 : 0;
	// -DropSweatLens=x : lentille des gouttes pendantes et en vol (lot 6.4d.4), sur les instances de matériau des ISM
	if (float Lens = 0.f; FParse::Value(FCommandLine::Get(), TEXT("DropSweatLens="), Lens))
	{
		Ledge->ForEachComponent<UInstancedStaticMeshComponent>(false, [Lens](UInstancedStaticMeshComponent* Ism)
		{
			if (UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(Ism->GetMaterial(0))) Mid->SetScalarParameterValue(TEXT("DropSweat_Lens"), Lens);
		});
	}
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
#if WITH_DROPSWEAT_NIAGARA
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
		UNiagaraComponent* NiagaraComp = NewObject<UNiagaraComponent>(Ledge, TEXT("Niagara"));
		NiagaraComp->SetAsset(System);
		NiagaraComp->SetupAttachment(Ledge->GetRootComponent());
		NiagaraComp->RegisterComponent();
		Niagara = NiagaraComp;
		UDropSweatNiagaraBridge* BridgeComp = NewObject<UDropSweatNiagaraBridge>(Ledge, TEXT("DropSweatNiagara"));
		BridgeComp->RegisterComponent(); // BeginPlay (partie en cours) : Bind
		if (!BridgeComp->HasBegunPlay()) BridgeComp->Bind();
		Bridge = BridgeComp;
		Prefix += bSplash ? TEXT("-splash") : TEXT("-ns");
		// les impacts sont rares sur le rebord (environ un par seconde) : lecture plus longue avant la capture animée
		if (bSplash) AnimSeconds = 6.f;
		UE_LOG(LogDropSweatShot, Display, TEXT("Niagara : %s, rendu ISM %s"), *System->GetPathName(), Drops->bRenderWithInstancedMesh ? TEXT("actif") : TEXT("coupé"));
#else
		UE_LOG(LogDropSweatShot, Error, TEXT("Niagara demandé mais compilé sans DropSweatNiagara (WITH_DROPSWEAT_NIAGARA=0)"));
		FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
		return;
#endif
	}
	// -DropSweatLight=ref|env|off|red|shadow (lot 6.4a) et -DropSweatRimSide=0..1
	FString LightArg = TEXT("ref");
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatLight="), LightArg) && LightArg != TEXT("ref"))
	{
		Prefix += TEXT("-light-") + LightArg;
	}
	float RimSideArg = -1.f;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatRimSide="), RimSideArg) && RimSideArg >= 0.f)
	{
		Drops->RimSide = FMath::Clamp(RimSideArg, 0.f, 1.f);
		Prefix += FString::Printf(TEXT("-rim%02d"), FMath::RoundToInt(Drops->RimSide * 100.f));
	}
	const FVector SunDirUE = ToUE(0.4, 0.8, 0.5).GetSafeNormal();
	if (LightArg != TEXT("off") && LightArg != TEXT("env"))
	{
		ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator::ZeroRotator);
		Sun->GetLightComponent()->SetMobility(EComponentMobility::Movable);
		Sun->SetActorRotation((-SunDirUE).Rotation()); // ADirectionalLight compose -46° dans SpawnActor sinon
		// Three.js : luminance = intensité × albédo / π × cos, comme une lumière directionnelle Unreal en lux
		if (LightArg == TEXT("red")) Sun->GetLightComponent()->SetLightColor(FLinearColor(1.f, 0.03f, 0.03f));
		Sun->GetLightComponent()->SetIntensity(2.2f);
		Sun->GetLightComponent()->SetCastShadows(LightArg == TEXT("shadow")); // l'exemple Three.js ne projette pas d'ombres hors mode shadow
	}
	if (LightArg == TEXT("shadow"))
	{
		// occulteur devant le soleil : bloque l'ombre portée ET le rayon de bAutoDirectLight (ECC_Visibility)
		if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
		{
			AStaticMeshActor* Blocker = World->SpawnActor<AStaticMeshActor>(SunDirUE * 120.f, (-SunDirUE).Rotation());
			Blocker->SetMobility(EComponentMobility::Movable);
			Blocker->GetStaticMeshComponent()->SetStaticMesh(Cube);
			Blocker->GetStaticMeshComponent()->SetWorldScale3D(FVector(0.2f, 3.f, 3.f));
			Blocker->GetStaticMeshComponent()->SetCollisionEnabled(ECollisionEnabled::QueryOnly);
			Blocker->GetStaticMeshComponent()->SetCollisionResponseToChannel(ECC_Visibility, ECR_Block);
		}
	}
	ASkyLight* Sky = World->SpawnActor<ASkyLight>(FVector::ZeroVector, FRotator::ZeroRotator);
	USkyLightComponent* SkyC = Sky->GetLightComponent();
	SkyC->SetMobility(EComponentMobility::Movable);
	SkyC->SourceType = SLS_SpecifiedCubemap;
	// environnement de l'exemple : RoomEnvironment de Three.js exporté (tools/envmap), intensité 0,9
	// (scene.environmentIntensity) ; à défaut, cubemap du moteur. En modes off/red, on garde un SkyLight noir non nul
	// (1e-5) : sans SkyLight actif, UE 5.9 replie la réflexion spéculaire translucide sur la cubemap par défaut du moteur.
	UTextureCube* Room = LoadObject<UTextureCube>(nullptr, TEXT("/Game/DropSweatDemo/T_RoomEnvironment.T_RoomEnvironment"), nullptr, LOAD_NoWarn);
	SkyC->SetCubemap(Room ? Room : LoadObject<UTextureCube>(nullptr, TEXT("/Engine/MapTemplates/Sky/DaylightAmbientCubemap.DaylightAmbientCubemap")));
	SkyC->bLowerHemisphereIsBlack = false; // la pièce éclaire aussi par le bas
	if (LightArg == TEXT("off") || LightArg == TEXT("red"))
	{
		SkyC->SetLightColor(FLinearColor::Black);
		SkyC->SetIntensity(1e-5f);
	}
	else
	{
		SkyC->SetIntensity(Room ? 0.9f : 1.f);
	}
	UE_LOG(LogDropSweatShot, Display, TEXT("ciel : %s ; éclairage : %s"), *GetPathNameSafe(SkyC->Cubemap), *LightArg);
	SkyC->RecaptureSky();
	// mettre à jour bAutoDirectLight après création des lumières (lot 6.4a)
	Drops->Refresh();

	// caméra de l'exemple : (0,12 ; 0,04 ; 0,25) vers (0 ; 0 ; 0,02), champ vertical 35° à 1280 × 800 ; personnage
	// (capsule de 0,74 m) : vu de trois quarts à 1,3 m
	// plante : vue « front » du Studio (pied en y = 0 ici, la scène du Studio est abaissée de 0,16 m) ; -DropSweatClose :
	// vue « close » sur les feuilles basses
	const bool bClose = bPlant && FParse::Param(FCommandLine::Get(), TEXT("DropSweatClose"));
	if (bClose) Prefix += TEXT("-close");
	FVector Eye = bCharLook ? ToUE(0.55, 0.55, 1.15) : bClose ? ToUE(0.08, 0.22, 0.2) : bPlant ? ToUE(0.1, 0.42, 0.46)
		: bCan ? ToUE(0.0, 0.01, 0.14) : bGlass ? ToUE(0.0, 0.0, 0.26) : ToUE(0.12, 0.04, 0.25);
	FVector Target = bCharLook ? ToUE(0, 0.37, 0) : bPlant ? ToUE(0, 0.18, 0) : (bCan || bGlass) ? ToUE(0, 0, 0) : ToUE(0, 0, 0.02);
	if (bGlass)
	{
		// fond contrasté damier 22 cm derrière la vitre pour lire la réfraction des gouttes
		if (UStaticMesh* Plane = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Plane.Plane")))
		{
			const FVector BackPos = ToUE(0.0, 0.0, -0.22);
			const FRotator BackRot = FQuat::FindBetweenNormals(FVector::UpVector, (Eye - BackPos).GetSafeNormal()).Rotator();
			AStaticMeshActor* Backdrop = World->SpawnActor<AStaticMeshActor>(BackPos, BackRot);
			Backdrop->SetMobility(EComponentMobility::Movable);
			UStaticMeshComponent* BC = Backdrop->GetStaticMeshComponent();
			BC->SetStaticMesh(Plane);
			BC->SetWorldScale3D(FVector(0.9f, 0.9f, 1.f));
			if (UMaterialInterface* Grid = LoadObject<UMaterialInterface>(nullptr, TEXT("/Engine/EngineMaterials/WorldGridMaterial.WorldGridMaterial")))
			{
				BC->SetMaterial(0, Grid);
			}
		}
	}
	if (bBindingScene)
	{
		// liaison quelconque : sphère englobante du maillage vue de trois quarts (repère du bake : +y en haut, +z devant),
		// entière dans le champ vertical de 35°
		const FBoxSphereBounds Bounds = bSkeletal ? Cast<USkeletalMesh>(MeshObject)->GetBounds() : Cast<UStaticMesh>(MeshObject)->GetBounds();
		Target = Bounds.Origin;
		Eye = Target + ToUE(0.45, 0.35, 1.0).GetSafeNormal() * (Bounds.SphereRadius * 1.1 / FMath::Tan(FMath::DegreesToRadians(17.5)));
	}
	// -DropSweatCamera=ex,ey,ez,tx,ty,tz (jalon 6.7) : œil et cible, en mètres dans le repère du modèle glTF
	FString CameraArg;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatCamera="), CameraArg, false))
	{
		TArray<FString> C;
		CameraArg.ParseIntoArray(C, TEXT(","));
		if (C.Num() == 6)
		{
			Eye = ToUE(FCString::Atod(*C[0]), FCString::Atod(*C[1]), FCString::Atod(*C[2]));
			Target = ToUE(FCString::Atod(*C[3]), FCString::Atod(*C[4]), FCString::Atod(*C[5]));
		}
	}
	if (FParse::Param(FCommandLine::Get(), TEXT("DropSweatLandscape"))) SpawnLandscape(World, Eye, Target);
	UCameraComponent* CamC = SpawnShotCamera(World, Eye, (Target - Eye).Rotation(), bCharLook || bBindingScene ? 0.f : 1.f);
	UE_LOG(LogDropSweatShot, Display, TEXT("caméra %s → %s, champ horizontal %.2f°"), *Eye.ToString(), *Target.ToString(), CamC->FieldOfView);
	// -DropSweatDof=ouverture,distance en cm (lot 6.4i) : flou de profondeur, coupé par défaut
	FString DofArg;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatDof="), DofArg, false))
	{
		FString Fstop, Focus;
		if (DofArg.Split(TEXT(","), &Fstop, &Focus))
		{
			FPostProcessSettings& PP = CamC->PostProcessSettings;
			PP.bOverride_DepthOfFieldFstop = true;
			PP.DepthOfFieldFstop = FCString::Atof(*Fstop);
			PP.bOverride_DepthOfFieldFocalDistance = true;
			PP.DepthOfFieldFocalDistance = FCString::Atof(*Focus);
		}
	}
#if WITH_EDITOR
	// -DropSweatHaze=0..1 (lot 6.4i, éditeur seulement) : brume plein écran, les gouttes doivent s'éclaircir avec leur support
	float HazeArg = 0.f;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatHaze="), HazeArg) && HazeArg > 0.f)
	{
		CamC->PostProcessSettings.AddBlendable(MakeHazeMaterial(FMath::Min(HazeArg, 1.f)), 1.f);
		Prefix += FString::Printf(TEXT("-haze%02d"), FMath::RoundToInt(HazeArg * 100.f));
	}
#endif
	CameraActor = CamC->GetOwner();
	FilmTarget = Target;
	SweepTarget = Target;
	SweepAxis = (Eye - Target).GetSafeNormal();
	bFilmAutoLod = FParse::Param(FCommandLine::Get(), TEXT("DropSweatAutoLod"));
	bFilmWetLod2 = FParse::Param(FCommandLine::Get(), TEXT("DropSweatWetMapAtLod2"));
	// -DropSweatCamPath=t:ex,ey,ez,tx,ty,tz;… (lot 6.7d) : trajectoire de caméra en mètres glTF
	FString CamPathArg;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatCamPath="), CamPathArg, false))
	{
		TArray<FString> Entries;
		CamPathArg.ParseIntoArray(Entries, TEXT(";"));
		for (const FString& E : Entries)
		{
			FString Ts, Vs;
			if (!E.Split(TEXT(":"), &Ts, &Vs)) continue;
			TArray<FString> V;
			Vs.ParseIntoArray(V, TEXT(","));
			if (V.Num() != 6) continue;
			FFilmCamKey K;
			K.T = FCString::Atof(*Ts);
			K.Eye = ToUE(FCString::Atod(*V[0]), FCString::Atod(*V[1]), FCString::Atod(*V[2]));
			K.Target = ToUE(FCString::Atod(*V[3]), FCString::Atod(*V[4]), FCString::Atod(*V[5]));
			FilmCamPath.Add(K);
		}
	}
	if (Body || Niagara)
	{
		// retard au squelette, mesuré après tous les ticks d'acteurs : trame du composant contre une réévaluation sur la
		// pose finale de l'image
		PostTickHandle = FWorldDelegates::OnWorldPostActorTick.AddUObject(this, &ADropSweatShotMode::PostActorTick);
	}
	float IntensityArg = -1.f;
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatIntensity="), IntensityArg)) Drops->Intensity = FMath::Clamp(IntensityArg, 0.f, 1.f);
	if (BenchFrames > 0)
	{
		StartBench();
		return;
	}
	if (FParse::Value(FCommandLine::Get(), TEXT("DropSweatFilm="), FilmFrames) && FilmFrames > 0)
	{
		StartFilm();
		return;
	}
	if (bLodSweep)
	{
		// paliers de 0,45 m à ~20 m (× 1,25), puis retour : les seuils de sortie sont relevés de la marge d'hystérésis
		Drops->Seek(Times.Num() ? Times[0] : 0.f);
		for (double D = 45.0; D < 2000.0; D *= 1.25) SweepDistances.Add(D);
		for (int32 K = SweepDistances.Num() - 2; K >= 0; --K)
		{
			const double Back = SweepDistances[K]; // copie : Add réalloue le tableau
			SweepDistances.Add(Back);
		}
		UE_LOG(LogDropSweatShot, Display, TEXT("niveaux de détail : %d paliers, seuils %.2f et %.2f px/mm, marge %.2f, diamètre minimal %.1f px"),
			SweepDistances.Num(), Drops->Lod1PxPerMm, Drops->Lod2PxPerMm, Drops->LodHysteresis, Drops->DropMinPixels);
		return;
	}
	Begin(0);
}

void ADropSweatShotMode::TickLodSweep()
{
	if (GShaderCompilingManager && GShaderCompilingManager->IsCompiling()) return;
	if (!SweepPending.IsEmpty())
	{
		if (FScreenshotRequest::IsScreenshotRequested() || IFileManager::Get().FileSize(*SweepPending) <= 0) return;
		SweepPending.Empty();
	}
	if (!SweepDistances.IsValidIndex(SweepStep))
	{
		FPlatformMisc::RequestExit(false, TEXT("DropSweatLodSweep"));
		return;
	}
	const double D = SweepDistances[SweepStep];
	if (SweepFrames == 0 && CameraActor.IsValid()) CameraActor->SetActorLocation(SweepTarget + SweepAxis * D);
	// tenue de 40 images par palier : niveau stable, convergence TSR des captures
	if (++SweepFrames < 40) return;
	SweepFrames = 0;

	const int32 Lod = Drops->GetLod();
	float WetOverride = -2.f, Micro = -2.f;
	if (UMaterialInstanceDynamic* Mid = HostMeshComponent ? Cast<UMaterialInstanceDynamic>(HostMeshComponent->GetMaterial(0)) : nullptr)
	{
		Mid->GetScalarParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_WetOverride")), WetOverride);
		Mid->GetScalarParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_MicroMask")), Micro);
	}
	UE_LOG(LogDropSweatShot, Display, TEXT("palier %2d %s : caméra à %.2f m, %.3f px/mm, niveau %d%s, %d gouttes, humidité imposée %.3f, micro-condensation %.2f"),
		SweepStep, SweepStep < SweepDistances.Num() / 2 + 1 ? TEXT("aller ") : TEXT("retour"), D / 100.0, Drops->GetStatPxPerMm(), Lod,
		Lod != SweepLastLod && SweepLastLod >= 0 ? TEXT(" (changement)") : TEXT(""), Drops->GetStatInstances(), WetOverride, Micro);
	SweepLastLod = Lod;
	++SweepStep;
	if (!(SweepCaptured & (1 << Lod)))
	{
		SweepCaptured |= 1 << Lod;
		SweepPending = FPaths::Combine(OutDir.IsEmpty() ? FPaths::ProjectSavedDir() / TEXT("Shots") : OutDir, FString::Printf(TEXT("%s-lod%d.png"), *Prefix, Lod));
		IFileManager::Get().Delete(*SweepPending, false, true, true);
		FScreenshotRequest::RequestScreenshot(SweepPending, false, false);
		UE_LOG(LogDropSweatShot, Display, TEXT("capture %s"), *SweepPending);
	}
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
		// boucle bakée sur le clip : l'animation part de la pose du bake à cet instant, puis le composant suit son horloge
		if (Body && Drops->GetClipTime() >= 0.f) Body->SetPosition(Drops->GetClipTime(), false);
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
	// boucle bakée sur le clip : pose figée à l'instant du clip de τ (sinon l'écart maximal du balancement)
	if (Body && Drops->GetClipTime() >= 0.f) Body->SetPosition(Drops->GetClipTime(), false);
	Drops->Refresh();
	if (Body) UE_LOG(LogDropSweatShot, Display, TEXT("pose %.2f s (clip du bake %.2f s), gouttes sur le squelette : %s"), Body->GetPosition(), Drops->GetClipTime(), Drops->IsFollowingSkeleton() ? TEXT("oui") : TEXT("non"));
	UE_LOG(LogDropSweatShot, Display, TEXT("τ %.2f s : %d gouttes"), Drops->LoopTime, Drops->GetStatInstances());
}

void ADropSweatShotMode::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	if (bInteractiveMode) return;
	if (bWitnessMode)
	{
		TickWitness(DeltaSeconds);
		return;
	}
	if (BenchFrames > 0)
	{
		TickBench();
		return;
	}
	if (FilmFrames > 0)
	{
		if (Drops) TickFilm(DeltaSeconds);
		return;
	}
	if (bLodSweep)
	{
		if (Drops) TickLodSweep();
		return;
	}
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
		Frames = 0; // délai d'attente de l'écriture, compté depuis la demande (la lecture a pu durer plusieurs secondes)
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
				UE_LOG(LogDropSweatShot, Display, TEXT("alignement (%s) : %lld échantillons de gouttes en glisse (haut du corps), écart moyen à la gravité %.1f°, au-delà de 20° : %.1f %% ; écart max entre le clip des gouttes et la pose %.3g s"),
					*GetPathNameSafe(Drops->Asset), AlignCount, AlignCount ? AlignSum / AlignCount : 0.0, AlignCount ? 100.0 * AlignOver20 / AlignCount : 0.0,
					Drops->GetClipTime() >= 0.f ? MaxClipGap : -1.0);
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
#if WITH_DROPSWEAT_NIAGARA
	// vérification particule par particule : relit tout le jeu de données à chaque image (≈ 12 ms de fil de jeu à
	// 3 000 gouttes), coupée pendant le banc qui ne fait que mesurer
	if (Niagara && BenchFrames <= 0) VerifyNiagara();
#endif
	if (bWitnessMode)
	{
		for (const FWitnessSupport& S : WitnessSupports)
		{
			if (S.bSkinned && S.Comp.IsValid() && S.Comp->IsFollowingSkeleton())
			{
				const double Lag = S.Comp->MeasureSkeletonLag();
				if (Lag > 0.01 && WitnessLagFrames.Num() < 20) WitnessLagFrames.Add(FString::Printf(TEXT("[%d,%d,%.3f]"), WitnessPhase + 1, WitnessPhaseFrames, FMath::Min(Lag, 1e6)));
				if (S.Comp->Frost > 0.f || S.Comp->GetFrozenCount() > 0 || S.Comp->GetThawingCount() > 0)
				{
					if (Lag > 1e6) ++WitnessFrozenLagInvalid;
					else WitnessMaxSkeletonLagCm = FMath::Max(WitnessMaxSkeletonLagCm, Lag);
					++WitnessSkinnedChecks;
				}
				else
				{
					WitnessMaxSkeletonLagCm = FMath::Max(WitnessMaxSkeletonLagCm, Lag);
					++WitnessSkinnedChecks;
				}
			}
		}
		return;
	}
	if (FilmFrames > 0 && Body && Frames >= SettleFrames)
	{
		if (const double Lag = Drops->MeasureSkeletonLag(); Lag > MaxLag)
		{
			MaxLag = Lag;
			SkinnedFrames = Frames - SettleFrames; // film : image du plus grand retard
		}
		return;
	}
	if (!bAnimRunning || !Body) return;
	++LagFrames;
	SkinnedFrames += Drops->IsFollowingSkeleton() ? 1 : 0;
	MaxLag = FMath::Max(MaxLag, Drops->MeasureSkeletonLag());
	EvalMsSum += Drops->GetStatEvalMs();
	EvalMsMax = FMath::Max(EvalMsMax, Drops->GetStatEvalMs());
	UpdateMsSum += Drops->GetStatUpdateMs();
	DeltaSum += DeltaSeconds;
	MeasureAlignment();
	// support animé pendant le bake : l'instant du clip des gouttes doit être celui de l'animation (écart circulaire)
	if (Drops->GetClipTime() >= 0.f && Drops->Asset && LagFrames > 2)
	{
		const double D = Drops->Asset->PoseDuration, Gap = FMath::Abs(double(Drops->GetClipTime()) - double(Body->GetPosition()));
		MaxClipGap = FMath::Max(MaxClipGap, FMath::Min(Gap, D - Gap));
	}
	// ordre de grandeur d'un retard d'une image : déplacement, d'une image à l'autre, du sommet de la tête (pôle haut de
	// la capsule au repos), porté par le dernier os
	const TArray<FTransform>& Pose = Body->GetComponentSpaceTransforms();
	const TArray<FMatrix44f>& RefInv = Body->GetSkinnedAsset()->GetRefBasesInvMatrix();
	if (Pose.Num() && Pose.Num() >= RefInv.Num() && RefInv.Num())
	{
		const int32 Top = RefInv.Num() - 1;
		const FVector Head = (FMatrix(RefInv[Top]) * Pose[Top].ToMatrixWithScale()).TransformPosition(Body->GetSkinnedAsset()->GetBounds().GetBox().Max * FVector(0, 0, 1));
		// les deux premières images suivent la pose de départ imposée (SetPosition) : pas de déplacement d'animation
		if (bHasPrevHead && LagFrames > 2) MaxStep = FMath::Max(MaxStep, FVector::Dist(Head, PrevHead));
		PrevHead = Head;
		bHasPrevHead = true;
	}
}

void ADropSweatShotMode::MeasureAlignment()
{
	// gouttes en glisse (étirement > 1,3) du haut du corps (plus de 30 cm au-dessus du pied de la capsule) : angle entre
	// leur direction et la gravité projetée sur le plan tangent, repère du maillage (acteur à l'origine, z vers le haut)
	const FDropSweatFrame& F = Drops->GetCurrentFrame();
	for (int32 I = 0; I < F.Num; ++I)
	{
		if (F.Kind[I] != 0 || F.NormalStretch[I].W < 1.3f || F.PosRadius[I].Z < 30.f) continue;
		const FVector3d N(F.NormalStretch[I].X, F.NormalStretch[I].Y, F.NormalStretch[I].Z);
		FVector3d G = FVector3d(0, 0, -1) - N * (-N.Z);
		const double Gl = G.Length();
		if (Gl < 0.3) continue;
		G /= Gl;
		const double D = FVector3d(F.DirPend[I].X, F.DirPend[I].Y, F.DirPend[I].Z).Dot(G);
		const double Ang = FMath::RadiansToDegrees(FMath::Acos(FMath::Clamp(D, -1.0, 1.0)));
		AlignSum += Ang;
		++AlignCount;
		AlignOver20 += Ang > 20.0 ? 1 : 0;
	}
}

#if WITH_DROPSWEAT_NIAGARA
void ADropSweatShotMode::VerifyNiagara()
{
	UNiagaraComponent* NiagaraComp = Cast<UNiagaraComponent>(Niagara);
	UDropSweatNiagaraBridge* BridgeComp = Cast<UDropSweatNiagaraBridge>(Bridge);
	if (!NiagaraComp) return;
	FNiagaraSystemInstanceControllerPtr Controller = NiagaraComp->GetSystemInstanceController();
	FNiagaraSystemInstance* Instance = Controller.IsValid() ? Controller->GetSystemInstance_Unsafe() : nullptr;
	if (!Instance || Instance->GetEmitters().IsEmpty()) return;
	Instance->WaitForConcurrentTickDoNotFinalize(true);
	const FNiagaraDataSet& Data = Instance->GetEmitters()[0]->GetParticleData();
	const FNiagaraDataBuffer* Buffer = Data.GetCurrentData();
	const int32 Count = Buffer ? int32(Buffer->GetNumInstances()) : 0;
	if (BridgeComp) NiagaraPushMs = FMath::Max(NiagaraPushMs, BridgeComp->GetStatPushMs());
	if (!bNiagaraDrops)
	{
		// éclaboussures : particules vivantes, impacts poussés, gouttelettes nées dans l'image
		SplashMaxParticles = FMath::Max(SplashMaxParticles, Count);
		SplashImpacts += BridgeComp ? BridgeComp->GetStatImpacts() : 0;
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
		const FTransform X = UDropSweatComponent::ComputeDropTransform(Frame, I, Contact, BridgeComp ? BridgeComp->NiagaraCapContactAngle : 90.f) * ToWorld;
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
#endif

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

// ---------------------------------------------------------------- film image par image (jalon 6.7)

float ADropSweatShotMode::FilmValue(const TArray<FVector2f>& Keys, float T)
{
	for (int32 K = 1; K < Keys.Num(); ++K)
	{
		if (T < Keys[K].X) return FMath::GetMappedRangeValueClamped(FVector2f(Keys[K - 1].X, Keys[K].X), FVector2f(Keys[K - 1].Y, Keys[K].Y), T);
	}
	return Keys.Last().Y;
}

void ADropSweatShotMode::ApplyFilmCam(float T)
{
	if (!FilmCamPath.Num() || !CameraActor.IsValid()) return;
	FVector Eye = FilmCamPath[0].Eye, Target = FilmCamPath[0].Target;
	if (T >= FilmCamPath.Last().T) { Eye = FilmCamPath.Last().Eye; Target = FilmCamPath.Last().Target; }
	else
	{
		for (int32 I = 1; I < FilmCamPath.Num(); ++I)
		{
			if (T <= FilmCamPath[I].T)
			{
				const FFilmCamKey& A = FilmCamPath[I - 1];
				const FFilmCamKey& B = FilmCamPath[I];
				const float F = FMath::Clamp((T - A.T) / FMath::Max(B.T - A.T, 1e-6f), 0.f, 1.f);
				Eye = FMath::Lerp(A.Eye, B.Eye, F);
				Target = FMath::Lerp(A.Target, B.Target, F);
				break;
			}
		}
	}
	FilmTarget = Target;
	CameraActor->SetActorLocationAndRotation(Eye, (Target - Eye).Rotation());
}

void ADropSweatShotMode::StartFilm()
{
	auto Read = [](const TCHAR* Name, TArray<FVector2f>& Keys)
	{
		FString Arg;
		if (!FParse::Value(FCommandLine::Get(), Name, Arg, false)) return;
		TArray<FString> Parts;
		Arg.ParseIntoArray(Parts, TEXT(","));
		for (const FString& P : Parts)
		{
			FString T, V;
			if (P.Split(TEXT(":"), &T, &V)) Keys.Add(FVector2f(FCString::Atof(*T), FCString::Atof(*V)));
		}
	};
	Read(TEXT("DropSweatFilmFrost="), FilmFrost);
	Read(TEXT("DropSweatFilmDryness="), FilmDryness);
	Read(TEXT("DropSweatFilmMud="), FilmMud);
	Read(TEXT("DropSweatFilmMudDryness="), FilmMudDryness);
	GNearClippingPlane = 0.5f; // les gros plans passent sous les 10 cm du réglage par défaut
	Drops->ForcedLod = bFilmAutoLod ? -1 : 0;
	Drops->bWetMapAtLod2 = bFilmWetLod2;
	Drops->PrepareFrost();
	Drops->bAutoPlay = false;
	Drops->Seek(Times.Num() ? Times[0] : 0.f);
	if (Body && Drops->GetClipTime() >= 0.f) Body->SetPosition(Drops->GetClipTime(), false);
	if (FilmFrost.Num()) Drops->Frost = FilmValue(FilmFrost, 0.f);
	if (FilmDryness.Num()) Drops->Dryness = FilmValue(FilmDryness, 0.f);
	ApplyFilmMud(0.f);
	ApplyFilmCam(0.f);
	FilmLog.Reset();
}

void ADropSweatShotMode::ApplyFilmMud(float T)
{
	if (!FilmMud.Num() && !FilmMudDryness.Num()) return;
	for (UMeshComponent* Mesh : { static_cast<UMeshComponent*>(HostMeshComponent), static_cast<UMeshComponent*>(Crust.Get()) })
	{
		UMaterialInstanceDynamic* Mid = Mesh ? Mesh->CreateAndSetMaterialInstanceDynamic(0) : nullptr;
		if (!Mid) continue;
		if (FilmMud.Num()) Mid->SetScalarParameterValue(TEXT("DropSweat_Mud"), FilmValue(FilmMud, T));
		if (FilmMudDryness.Num()) Mid->SetScalarParameterValue(TEXT("DropSweat_MudDryness"), FilmValue(FilmMudDryness, T));
	}
}

void ADropSweatShotMode::TickFilm(float DeltaSeconds)
{
	if (GShaderCompilingManager && GShaderCompilingManager->IsCompiling()) return;
	// convergence sur la première image, puis une capture par image du jeu : pas fixe imposé par -benchmark -fps=N
	if (++Frames < SettleFrames) return;
	const int32 Index = Frames - SettleFrames;
	if (Index == 0)
	{
		Drops->bAutoPlay = true;
		if (Body) Body->SetPlayRate(1.f);
		UE_LOG(LogDropSweatShot, Display, TEXT("film : %d images au pas de %.5f s, depuis τ %.3f s"), FilmFrames, DeltaSeconds, Drops->LoopTime);
	}
	if (Index >= FilmFrames)
	{
		const FString Json = TEXT("[\n") + FString::Join(FilmLog, TEXT(",\n")) + TEXT("\n]\n");
		FFileHelper::SaveStringToFile(Json, *(OutDir / TEXT("frames.json")), FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
		UE_LOG(LogDropSweatShot, Display, TEXT("film : fin à τ %.3f s, %d gouttes, retard max au squelette %.3g cm (image %d)"), Drops->LoopTime, Drops->GetStatInstances(), MaxLag, SkinnedFrames);
		FilmFrames = 0;
		Drops = nullptr;
		FPlatformMisc::RequestExit(false, TEXT("DropSweatFilm"));
		return;
	}
	const float T = Index * DeltaSeconds;
	if (FilmFrost.Num()) Drops->Frost = FilmValue(FilmFrost, T);
	if (FilmDryness.Num()) Drops->Dryness = FilmValue(FilmDryness, T);
	ApplyFilmMud(T);
	ApplyFilmCam(T);
	const double DistM = CameraActor.IsValid() ? FVector::Dist(CameraActor->GetActorLocation(), FilmTarget) * 0.01 : 0.0;
	FilmLog.Add(FString::Printf(TEXT("  {\"i\":%d,\"t\":%.4f,\"tau\":%.4f,\"drops\":%d,\"lod\":%d,\"pxPerMm\":%.3f,\"dist\":%.3f}"),
		Index, T, Drops->LoopTime, Drops->GetStatInstances(), Drops->GetLod(), Drops->GetStatPxPerMm(), DistM));
	FScreenshotRequest::RequestScreenshot(FPaths::Combine(OutDir, FString::Printf(TEXT("f%04d.png"), Index)), false, false);
}

// ---------------------------------------------------------------- banc de mesure (jalon 3.8)

void ADropSweatShotMode::StartBench()
{
	// lecture continue depuis le premier instant, niveau 0 imposé (la caméra rapprochée resterait de toute façon au 0)
	Drops->Seek(Times.Num() ? Times[0] : 0.f);
	Drops->bAutoPlay = true;
	Drops->ForcedLod = 0;
	if (Body) Body->SetPlayRate(1.f);
	BenchPhase = 0;
	BenchCount = 0;
	UE_LOG(LogDropSweatShot, Display, TEXT("banc : %d images par phase, intensité %.2f, rendu %s"), BenchFrames, Drops->Intensity, Niagara ? (Drops->bRenderWithInstancedMesh ? TEXT("ISM + Niagara") : TEXT("Niagara")) : TEXT("ISM"));
	// réglages de mesure du plugin (-dpcvars de build.ps1 -CVars)
	for (const TCHAR* Name : { TEXT("DropSweat.Async"), TEXT("DropSweat.EvalChunks"), TEXT("DropSweat.UploadTolerance"), TEXT("DropSweat.UploadGap"), TEXT("DropSweat.InstanceParallel") })
	{
		IConsoleVariable* V = IConsoleManager::Get().FindConsoleVariable(Name);
		UE_LOG(LogDropSweatShot, Display, TEXT("banc : %s = %s"), Name, V ? *V->GetString() : TEXT("absent"));
	}
}

void ADropSweatShotMode::TickBench()
{
	// phases : 0 chauffe (gouttes), 1 mesure « on », 2 chauffe sans gouttes (niveau 2), 3 mesure « off »
	if (GShaderCompilingManager && GShaderCompilingManager->IsCompiling()) return;
	static const TCHAR* Names[] = { TEXT("chauffe"), TEXT("DropSweat_on"), TEXT("chauffe off"), TEXT("DropSweat_off") };
	const int32 Length = (BenchPhase == 0) ? 120 : (BenchPhase == 2) ? 60 : BenchFrames;
	if (BenchPhase == 1 || BenchPhase == 3)
	{
		// valeurs de l'image précédente (le composant tique après le mode de jeu, en TG_PostUpdateWork)
		double PushMs = 0.0;
#if WITH_DROPSWEAT_NIAGARA
		if (UDropSweatNiagaraBridge* BridgeComp = Cast<UDropSweatNiagaraBridge>(Bridge)) PushMs = BridgeComp->GetStatPushMs();
#endif
		// matériaux du support comptés depuis le lot 6.3a (auparavant hors de toute mesure)
		const double Component = Drops->GetStatEvalMs() + Drops->GetStatUpdateMs() + Drops->GetStatMaterialMs() + PushMs;
		Bench.Component.Add(float(Component));
		Bench.Eval += Drops->GetStatEvalMs();
		Bench.Update += Drops->GetStatUpdateMs();
		Bench.Material += Drops->GetStatMaterialMs();
		Bench.Push += PushMs;
		Bench.Drops += Drops->GetStatInstances();
		Bench.Written += Drops->GetStatWritten();
		Bench.Runs += Drops->GetStatRuns();
		Bench.Async += Drops->GetStatAsyncMs();
		Bench.Gpu.Add(float(FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles())));
		Bench.Game += FPlatformTime::ToMilliseconds(GGameThreadTime);
		Bench.Render += FPlatformTime::ToMilliseconds(GRenderThreadTime);
	}
	if (++BenchCount < Length) return;

	// fin de phase
	if (BenchPhase == 1 || BenchPhase == 3)
	{
		TRACE_END_REGION(Names[BenchPhase]);
		const int32 N = FMath::Max(1, Bench.Component.Num());
		auto Percentile = [](TArray<float> V, double P) { if (V.IsEmpty()) return 0.0; V.Sort(); return double(V[FMath::Clamp(int32(P * (V.Num() - 1)), 0, V.Num() - 1)]); };
		double GpuMean = 0;
		for (float G : Bench.Gpu) GpuMean += G;
		GpuMean /= N;
		// taille de vue lue ici : au démarrage du mode de jeu, le viewport n'a pas encore sa taille
		FVector2D Size(0, 0);
		if (UGameViewportClient* V = GetWorld()->GetGameViewport()) V->GetViewportSize(Size);
		UE_LOG(LogDropSweatShot, Display, TEXT("banc %s : vue %.0f × %.0f"), Names[BenchPhase], Size.X, Size.Y);
		UE_LOG(LogDropSweatShot, Display, TEXT("banc %s : %d images, %.0f gouttes en moyenne ; composant %.3f ms en moyenne (évaluation %.3f, instances %.3f, matériaux %.3f, poussée Niagara %.3f), médiane %.3f, 95e centile %.3f, max %.3f ; fil de jeu %.2f ms, fil de rendu %.2f ms, GPU %.3f ms en moyenne (médiane %.3f)"),
			Names[BenchPhase], N, double(Bench.Drops) / N, (Bench.Eval + Bench.Update + Bench.Material + Bench.Push) / N, Bench.Eval / N, Bench.Update / N, Bench.Material / N, Bench.Push / N,
			Percentile(Bench.Component, 0.5), Percentile(Bench.Component, 0.95), Percentile(Bench.Component, 1.0), Bench.Game / N, Bench.Render / N, GpuMean,
			Percentile(Bench.Gpu, 0.5));
		UE_LOG(LogDropSweatShot, Display, TEXT("banc %s : %.0f instances réécrites par image en moyenne, %.1f appels ISM ; tâche de fond %.3f ms (hors fil de jeu)"), Names[BenchPhase],
			double(Bench.Written) / N, double(Bench.Runs) / N, Bench.Async / N);
		if (BenchPhase == 1) BenchGpuOn = Percentile(Bench.Gpu, 0.5);
		else UE_LOG(LogDropSweatShot, Display, TEXT("banc : coût GPU des gouttes (médianes on − off) %.3f ms"), BenchGpuOn - Percentile(Bench.Gpu, 0.5));
	}
	++BenchPhase;
	BenchCount = 0;
	Bench = FBench();
	if (BenchPhase == 2) Drops->ForcedLod = 2;
	if (BenchPhase == 4)
	{
		LogNiagara();
		FPlatformMisc::RequestExit(false, TEXT("DropSweatBench"));
		return;
	}
	if (BenchPhase == 1 || BenchPhase == 3) { TRACE_BEGIN_REGION(Names[BenchPhase]); }
}

// ---------------------------------------------------------------- scène témoin autonome (jalon 6.0)

namespace
{
	FString JsonEscape(const FString& S)
	{
		FString Out;
		Out.Reserve(S.Len() + 8);
		for (TCHAR C : S)
		{
			if (C == TEXT('\\')) Out += TEXT("\\\\");
			else if (C == TEXT('"')) Out += TEXT("\\\"");
			else if (C == TEXT('\n')) Out += TEXT("\\n");
			else if (C == TEXT('\r')) Out += TEXT("\\r");
			else Out.AppendChar(C);
		}
		return Out;
	}
}

void ADropSweatShotMode::StartWitness()
{
	UWorld* World = GetWorld();
	if (OutDir.IsEmpty()) OutDir = FPaths::ProjectSavedDir() / TEXT("Witness");
	IFileManager::Get().MakeDirectory(*OutDir, true);
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatNiagara="), WitnessNiagaraMode);

	WitnessSupports.Reset();
	for (TActorIterator<AActor> It(World); It; ++It)
	{
		TInlineComponentArray<UDropSweatComponent*> Found(*It);
		for (UDropSweatComponent* D : Found)
		{
			UMeshComponent* Mesh = D->GetTargetMeshComponent();
			FWitnessSupport S;
			S.Comp = D;
			S.Mesh = Mesh;
			S.bSkinned = Cast<USkeletalMeshComponent>(Mesh) != nullptr;
			const FString AssetName = D->Asset ? D->Asset->GetName() : FString();
			if (S.bSkinned) S.Name = TEXT("character");
			else if (AssetName.Contains(TEXT("Plant"))) S.Name = TEXT("plant");
			else if (AssetName.Contains(TEXT("Ledge"))) S.Name = TEXT("ledge");
			else S.Name = FString::Printf(TEXT("support_%d"), WitnessSupports.Num());
			if (Mesh) S.Bounds = Mesh->Bounds.GetBox();
			D->Intensity = 0.f;
			D->Frost = 0.f;
			D->bAutoPlay = true;
			D->bPauseWhenNotRendered = true;
			D->Seek(0.f);
			D->Refresh();
			if (!FParse::Param(FCommandLine::Get(), TEXT("DropSweatColdFrost"))) D->PrepareFrost();
			WitnessSupports.Add(S);
			if (S.Name == TEXT("ledge") || !Drops) Drops = D;
		}
	}
	WitnessSupports.Sort([](const FWitnessSupport& A, const FWitnessSupport& B) { return A.Name < B.Name; });

#if WITH_DROPSWEAT_NIAGARA
	if (!WitnessNiagaraMode.IsEmpty() && Drops && Drops->GetOwner())
	{
		const bool bSplash = WitnessNiagaraMode == TEXT("splash");
		UNiagaraSystem* System = LoadObject<UNiagaraSystem>(nullptr, bSplash
			? TEXT("/DropSweat/Niagara/NS_DropSweat_Splash.NS_DropSweat_Splash")
			: TEXT("/DropSweat/Niagara/NS_DropSweat_Drops.NS_DropSweat_Drops"));
		if (System)
		{
			bNiagaraDrops = !bSplash;
			if (bNiagaraDrops) Drops->bRenderWithInstancedMesh = false;
			AActor* DropOwner = Drops->GetOwner();
			UNiagaraComponent* NiagaraComp = NewObject<UNiagaraComponent>(DropOwner, TEXT("WitnessNiagara"));
			NiagaraComp->SetAsset(System);
			NiagaraComp->SetupAttachment(DropOwner->GetRootComponent());
			NiagaraComp->RegisterComponent();
			Niagara = NiagaraComp;
			UDropSweatNiagaraBridge* BridgeComp = NewObject<UDropSweatNiagaraBridge>(DropOwner, TEXT("WitnessNiagaraBridge"));
			BridgeComp->RegisterComponent();
			if (!BridgeComp->HasBegunPlay()) BridgeComp->Bind();
			Bridge = BridgeComp;
		}
	}
#endif

	APlayerStart* Start = nullptr;
	for (TActorIterator<APlayerStart> It(World); It && !Start; ++It) Start = *It;
	WitnessOverviewEye = Start ? Start->GetActorLocation() : FVector(0.f, 200.f, 40.f);
	WitnessOverviewRot = Start ? Start->GetActorRotation() : FRotator(-10.f, -90.f, 0.f);
	UCameraComponent* CamC = SpawnShotCamera(World, WitnessOverviewEye, WitnessOverviewRot, 0.f);
	CameraActor = CamC ? CamC->GetOwner() : nullptr;

	PostTickHandle = FWorldDelegates::OnWorldPostActorTick.AddUObject(this, &ADropSweatShotMode::PostActorTick);
	WitnessPhase = 0;
	WitnessPhaseElapsed = 0.0;
	WitnessTotalElapsed = 0.0;
	WitnessPhaseFrames = 0;
	bWitnessOffscreenPhase = false;
	bWitnessFrostStarted = false;
	WitnessFirstFrostMs = 0.0;
	WitnessMaxSkeletonLagCm = 0.0;
	WitnessLagFrames.Reset();
	WitnessSkinnedChecks = 0;
	WitnessFrozenLagInvalid = 0;
	WitnessPendingFile.Empty();
	WitnessPhaseJson.Reset();
	ApplyWitnessCamera(0, false);
}

void ADropSweatShotMode::ApplyWitnessCamera(int32 PhaseIndex, bool bLookAway)
{
	if (!CameraActor.IsValid()) return;
	if (bLookAway)
	{
		CameraActor->SetActorLocationAndRotation(WitnessOverviewEye, WitnessOverviewRot + FRotator(0.f, 180.f, 0.f));
		return;
	}
	auto FindSupport = [&](const TCHAR* Name) -> const FWitnessSupport*
	{
		for (const FWitnessSupport& S : WitnessSupports) if (S.Name == Name) return &S;
		return nullptr;
	};
	FVector Eye = WitnessOverviewEye;
	FRotator Rot = WitnessOverviewRot;
	if (PhaseIndex == 2)
	{
		if (const FWitnessSupport* S = FindSupport(TEXT("plant")))
		{
			const FVector C = S->Bounds.GetCenter();
			Eye = C + FVector(8.0, 26.0, 6.0);
			Rot = (C - Eye).Rotation();
		}
	}
	else if (PhaseIndex == 3)
	{
		if (const FWitnessSupport* S = FindSupport(TEXT("ledge")))
		{
			const FVector C = S->Bounds.GetCenter();
			Eye = C + FVector(12.0, 26.0, 4.0);
			Rot = (C - Eye).Rotation();
		}
	}
	else if (PhaseIndex == 4 || PhaseIndex == 8)
	{
		if (const FWitnessSupport* S = FindSupport(TEXT("character")))
		{
			const FVector C = S->Bounds.GetCenter();
			Eye = C + FVector(28.0, 58.0, 10.0);
			Rot = (C - Eye).Rotation();
		}
	}
	CameraActor->SetActorLocationAndRotation(Eye, Rot);
}

FString ADropSweatShotMode::BuildWitnessPhaseJson(const FString& Tag) const
{
	FString SupportsJson;
	for (int32 I = 0; I < WitnessSupports.Num(); ++I)
	{
		const FWitnessSupport& S = WitnessSupports[I];
		const UDropSweatComponent* D = S.Comp.Get();
		if (I > 0) SupportsJson += TEXT(",");
		const double LoopSec = (D && D->Asset) ? D->Asset->LoopDuration : 0.0;
		float MidIntensity = -1.f, MidFrost = -1.f, MidLoopTime = -1.f;
		if (const UMeshComponent* M = S.Mesh.Get())
		{
			if (const UMaterialInterface* Mat = M->GetMaterial(0))
			{
				Mat->GetScalarParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_Intensity")), MidIntensity);
				Mat->GetScalarParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_Frost")), MidFrost);
				Mat->GetScalarParameterValue(FHashedMaterialParameterInfo(TEXT("DropSweat_LoopTime")), MidLoopTime);
			}
		}
		SupportsJson += FString::Printf(
			TEXT("\"%s\":{\"tau\":%.3f,\"loopSeconds\":%.1f,\"instances\":%d,\"lod\":%d,\"intensity\":%.2f,\"frost\":%.2f,\"frozenCount\":%d,\"midIntensity\":%.2f,\"midFrost\":%.2f,\"midLoopTime\":%.3f,\"paused\":%s,\"observedOffscreenPaused\":%s,\"evalMs\":%.3f,\"updateMs\":%.3f,\"asyncMs\":%.3f}"),
			*S.Name,
			D ? D->LoopTime : 0.f,
			LoopSec,
			D ? D->GetStatInstances() : 0,
			D ? D->GetLod() : -1,
			D ? D->Intensity : 0.f,
			D ? D->Frost : 0.f,
			D ? D->GetFrozenCount() : 0,
			MidIntensity,
			MidFrost,
			MidLoopTime,
			(D && D->IsPaused()) ? TEXT("true") : TEXT("false"),
			S.bObservedOffscreenPaused ? TEXT("true") : TEXT("false"),
			D ? D->GetStatEvalMs() : 0.0,
			D ? D->GetStatUpdateMs() : 0.0,
			D ? D->GetStatAsyncMs() : 0.0);
	}
	return FString::Printf(TEXT("{\"tag\":\"%s\",\"simClock\":%.3f,\"supports\":{%s}}"), *Tag, WitnessTotalElapsed, *SupportsJson);
}

void ADropSweatShotMode::WriteWitnessReport() const
{
	FString BuildCfg = TEXT("Development");
#if UE_BUILD_SHIPPING
	BuildCfg = TEXT("Shipping");
#elif UE_BUILD_TEST
	BuildCfg = TEXT("Test");
#endif
	FString SupportsMeta;
	for (int32 I = 0; I < WitnessSupports.Num(); ++I)
	{
		const FWitnessSupport& S = WitnessSupports[I];
		const UDropSweatComponent* D = S.Comp.Get();
		const UMeshComponent* M = S.Mesh.Get();
		UMaterialInterface* Mat = M ? M->GetMaterial(0) : nullptr;
		if (I > 0) SupportsMeta += TEXT(",");
		SupportsMeta += FString::Printf(
			TEXT("\"%s\":{\"asset\":\"%s\",\"binding\":\"%s\",\"material\":\"%s\",\"isSkinned\":%s,\"loopSeconds\":%.1f,\"ismEnabled\":%s}"),
			*S.Name,
			*JsonEscape(D && D->Asset ? D->Asset->GetPathName() : TEXT("")),
			*JsonEscape(D && D->Binding ? D->Binding->GetPathName() : TEXT("")),
			*JsonEscape(Mat ? Mat->GetPathName() : TEXT("")),
			S.bSkinned ? TEXT("true") : TEXT("false"),
			(D && D->Asset) ? D->Asset->LoopDuration : 0.0,
			(D && D->bRenderWithInstancedMesh) ? TEXT("true") : TEXT("false"));
	}
	FString Phases = FString::Join(WitnessPhaseJson, TEXT(",\n    "));
	const FString Report = FString::Printf(
		TEXT("{\n  \"buildConfig\": \"%s\",\n  \"withEditor\": %s,\n  \"withNiagara\": %s,\n  \"niagaraMode\": \"%s\",\n  \"executable\": \"%s\",\n  \"mapName\": \"%s\",\n  \"supportCount\": %d,\n  \"firstFrostMs\": %.2f,\n  \"maxSkeletonLagCm\": %.4f,\n  \"lagFrames\": [%s],\n  \"skinnedChecks\": %d,\n  \"frozenLagInvalid\": %d,\n  \"niagara\": {\"frames\":%d,\"maxDrops\":%d,\"countMismatch\":%d,\"tagMismatch\":%d,\"maxPosCm\":%.4f,\"splashImpacts\":%d,\"splashBorn\":%d,\"splashMaxParticles\":%d,\"splashMismatch\":%d,\"pushMs\":%.3f},\n  \"supports\": {%s},\n  \"phases\": [\n    %s\n  ]\n}\n"),
		*BuildCfg,
#if WITH_EDITOR
		TEXT("true"),
#else
		TEXT("false"),
#endif
#if WITH_DROPSWEAT_NIAGARA
		TEXT("true"),
#else
		TEXT("false"),
#endif
		*JsonEscape(WitnessNiagaraMode),
		*JsonEscape(FPlatformProcess::ExecutablePath()),
		*JsonEscape(GetWorld() ? GetWorld()->GetMapName() : TEXT("")),
		WitnessSupports.Num(),
		WitnessFirstFrostMs,
		WitnessMaxSkeletonLagCm,
		*FString::Join(WitnessLagFrames, TEXT(",")),
		WitnessSkinnedChecks,
		WitnessFrozenLagInvalid,
		NiagaraFrames, NiagaraMaxDrops, NiagaraCountMismatch, NiagaraTagMismatch, NiagaraMaxPos,
		SplashImpacts, SplashBorn, SplashMaxParticles, SplashCountMismatch, NiagaraPushMs,
		*SupportsMeta,
		*Phases);
	FFileHelper::SaveStringToFile(Report, *(OutDir / TEXT("witness-report.json")), FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
}

void ADropSweatShotMode::TickWitness(float DeltaSeconds)
{
	if (GShaderCompilingManager && GShaderCompilingManager->IsCompiling()) return;

	if (!WitnessPendingFile.IsEmpty())
	{
		++WitnessPendingWait;
		if ((!FScreenshotRequest::IsScreenshotRequested() && IFileManager::Get().FileSize(*WitnessPendingFile) > 0) || WitnessPendingWait > MaxWaitFrames)
		{
			WitnessPendingFile.Empty();
			WitnessPendingWait = 0;
			++WitnessPhase;
			WitnessPhaseElapsed = 0.0;
			WitnessPhaseFrames = 0;
			bWitnessOffscreenPhase = false;
			if (WitnessPhase >= 9)
			{
				LogNiagara();
				WriteWitnessReport();
				FPlatformMisc::RequestExit(false, TEXT("DropSweatWitness"));
				return;
			}
			if (WitnessPhase == 1)
			{
				for (FWitnessSupport& S : WitnessSupports) if (S.Comp.IsValid()) S.Comp->Intensity = 1.f;
			}
			else if (WitnessPhase == 8)
			{
				// Premier raccord de la boucle de 60 s du personnage (et 20 s plante / rebord)
				for (FWitnessSupport& S : WitnessSupports)
				{
					if (UDropSweatComponent* D = S.Comp.Get())
					{
						const float LoopSec = D->Asset ? float(D->Asset->LoopDuration) : 20.f;
						D->Seek(FMath::Max(0.f, LoopSec - 0.6f));
					}
				}
			}
			ApplyWitnessCamera(WitnessPhase, WitnessPhase == 7);
		}
		return;
	}

	const double ClampedDt = FMath::Min(double(DeltaSeconds), 0.1);
	WitnessPhaseElapsed += ClampedDt;
	WitnessTotalElapsed += ClampedDt;
	++WitnessPhaseFrames;

	static const TCHAR* PhaseTags[9] = {
		TEXT("01_dry_overview"),
		TEXT("02_wet_overview"),
		TEXT("03_close_plant"),
		TEXT("04_close_ledge"),
		TEXT("05_close_character"),
		TEXT("06_frost_overview"),
		TEXT("07_thaw_overview"),
		TEXT("08_offscreen_return"),
		TEXT("09_wrap_char_60s"),
	};
	static const double PhaseDurations[9] = { 0.8, 4.0, 3.0, 3.0, 3.0, 4.0, 4.5, 4.5, 1.4 };

	if (WitnessPhase == 5)
	{
		// Rampe de gel 0 -> 0,85 sur 4 s
		const float F = FMath::Clamp(float(WitnessPhaseElapsed / 4.0) * 0.85f, 0.01f, 0.85f);
		const double T0 = FPlatformTime::Seconds();
		for (FWitnessSupport& S : WitnessSupports) if (S.Comp.IsValid()) S.Comp->Frost = F;
		if (!bWitnessFrostStarted)
		{
			// Forcer l'initialisation synchrone sur le premier gel pour mesurer le coût réel du fil de jeu
			for (FWitnessSupport& S : WitnessSupports) if (S.Comp.IsValid()) S.Comp->Refresh();
			WitnessFirstFrostMs = (FPlatformTime::Seconds() - T0) * 1000.0;
			bWitnessFrostStarted = true;
		}
	}
	else if (WitnessPhase == 6)
	{
		// Dégel 0,85 -> 0 sur 3 s puis stabilisation 1,5 s (dépasse le premier tour de 20 s plante & rebord)
		const float F = FMath::Clamp(0.85f * (1.f - float(WitnessPhaseElapsed / 3.0)), 0.f, 0.85f);
		for (FWitnessSupport& S : WitnessSupports) if (S.Comp.IsValid()) S.Comp->Frost = F;
	}
	else if (WitnessPhase == 7)
	{
		// 2,5 s hors champ (vérifie bPauseWhenNotRendered) puis 2,0 s de retour
		if (WitnessPhaseElapsed < 2.5)
		{
			if (WitnessPhaseElapsed > 0.5)
			{
				for (FWitnessSupport& S : WitnessSupports)
				{
					if (S.Comp.IsValid() && S.Comp->IsPaused()) S.bObservedOffscreenPaused = true;
				}
			}
		}
		else if (!bWitnessOffscreenPhase)
		{
			bWitnessOffscreenPhase = true;
			ApplyWitnessCamera(7, false);
		}
	}

	if (WitnessPhaseElapsed >= PhaseDurations[WitnessPhase] && WitnessPhaseFrames >= 30)
	{
		const FString Tag = PhaseTags[WitnessPhase];
		WitnessPhaseJson.Add(BuildWitnessPhaseJson(Tag));
		WitnessPendingFile = OutDir / (Tag + TEXT(".png"));
		WitnessPendingWait = 0;
		IFileManager::Get().Delete(*WitnessPendingFile, false, true, true);
		FScreenshotRequest::RequestScreenshot(WitnessPendingFile, false, false);
	}
}
