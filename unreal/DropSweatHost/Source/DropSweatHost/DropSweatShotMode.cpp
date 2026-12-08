#include "DropSweatShotMode.h"

#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/SkyLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatComponent.h"
#include "Engine/DirectionalLight.h"
#include "Engine/SkyLight.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/TextureCube.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/World.h"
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
	FString TimesArg = TEXT("7.3,15.9");
	FParse::Value(FCommandLine::Get(), TEXT("DropSweatTimes="), TimesArg);
	TArray<FString> Parts;
	TimesArg.ParseIntoArray(Parts, TEXT(","));
	for (const FString& P : Parts) Times.Add(FCString::Atof(*P));
	bAnim = FParse::Param(FCommandLine::Get(), TEXT("DropSweatAnim"));
	Prefix = TEXT("ue");

	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"));
	UStaticMesh* Mesh = Binding ? Cast<UStaticMesh>(Binding->Mesh.LoadSynchronous()) : nullptr;
	if (!Binding || !Mesh || !Binding->Asset)
	{
		UE_LOG(LogDropSweatShot, Error, TEXT("contenu absent : lancer « unreal/build.ps1 -Content »"));
		FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
		return;
	}

	// rebord à l'origine, gouttes figées à l'instant demandé
	AStaticMeshActor* Ledge = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
	Ledge->SetMobility(EComponentMobility::Movable);
	Ledge->GetStaticMeshComponent()->SetStaticMesh(Mesh);
	Drops = NewObject<UDropSweatComponent>(Ledge, TEXT("DropSweat"));
	Drops->Asset = Binding->Asset;
	Drops->Binding = Binding;
	Drops->bAutoPlay = false;
	// support : matériau hôte d'exemple (fonction d'humidité), piloté par le composant
	if (UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost")))
	{
		Ledge->GetStaticMeshComponent()->SetMaterial(0, Host);
	}
	// lumière de l'exemple : soleil en (0,4 ; 0,8 ; 0,5) vers l'origine, glTF → Unreal (x, z, y)
	const FDropSweatSpace Space = Binding->GetSpace();
	auto ToUE = [&](double X, double Y, double Z) { return Space.Point(X, Y, Z); };
	Drops->LightDirection = ToUE(0.4, 0.8, 0.5).GetSafeNormal();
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
		*GetNameSafe(Ledge->GetStaticMeshComponent()->GetMaterial(0)));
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

	// caméra de l'exemple : (0,12 ; 0,04 ; 0,25) vers (0 ; 0 ; 0,02), champ vertical 35° à 1280 × 800
	const FVector Eye = ToUE(0.12, 0.04, 0.25), Target = ToUE(0, 0, 0.02);
	ACameraActor* Cam = World->SpawnActor<ACameraActor>(Eye, (Target - Eye).Rotation());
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
	// EV100 0 vaut une échelle 1/1,2 ; l'ACES de Three.js multiplie par 1/0,6 : log2(1,2 / 0,6) = 1
	PP.AutoExposureBias = 1.f;
	PP.bOverride_MotionBlurAmount = true;
	PP.MotionBlurAmount = 0.f;
	CamC->PostProcessBlendWeight = 1.f;
	if (APlayerController* PC = World->GetFirstPlayerController()) PC->SetViewTarget(Cam);

	UE_LOG(LogDropSweatShot, Display, TEXT("caméra %s → %s, champ horizontal %.2f°"), *Eye.ToString(), *Target.ToString(), CamC->FieldOfView);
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
		bAnimRunning = true;
		AnimStart = Drops->LoopTime;
		return;
	}
	if (!Times.IsValidIndex(Shot))
	{
		FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
		return;
	}
	Drops->Seek(Times[Shot]);
	Drops->Refresh();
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
	if (bAnimRunning && !bRequested)
	{
		if (Drops->LoopTime - AnimStart < 1.f) return; // la lecture continue pendant la capture
	}
	if (!bRequested && (bAnimRunning || Frames >= SettleFrames))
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
			FPlatformMisc::RequestExit(false, TEXT("DropSweatShot"));
			return;
		}
		Begin(Shot + 1);
	}
}
