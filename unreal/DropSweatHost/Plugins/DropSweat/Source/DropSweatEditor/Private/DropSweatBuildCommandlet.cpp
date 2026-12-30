#include "DropSweatBuildCommandlet.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatBindTools.h"
#include "DropSweatContentBuilder.h"
#include "DropSweatNiagaraBuilder.h"
#include "Animation/AnimSequence.h"
#include "Animation/SkeletalMeshActor.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/SkyLightComponent.h"
#include "Components/LightComponent.h"
#include "DropSweatComponent.h"
#include "Engine/DirectionalLight.h"
#include "Engine/SkyLight.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/TextureCube.h"
#include "Engine/World.h"
#include "GameFramework/PlayerStart.h"
#include "Materials/MaterialInstanceConstant.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "FileHelpers.h"
#include "Materials/Material.h"
#include "Materials/MaterialFunction.h"
#include "Materials/MaterialInterface.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Rendering/SkeletalMeshLODModel.h"
#include "Rendering/SkeletalMeshModel.h"
#include "UObject/Linker.h"
#include "UObject/Package.h"
#include "UObject/SavePackage.h"

DEFINE_LOG_CATEGORY_STATIC(LogDropSweatBuild, Log, All);

namespace
{
	FString RepoPath(const TCHAR* Relative)
	{
		return FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectDir(), TEXT("../.."), Relative));
	}

	using DropSweatBind::EMeshImport;
	using DropSweatBind::SaveAsset;

	TArray<UObject*> Import(const FString& File, const FString& Dest, const FString& Name, EMeshImport As = EMeshImport::Default)
	{
		return DropSweatBind::ImportFile(File, Dest, Name, As);
	}

	template <typename T>
	T* FindFirst(const TArray<UObject*>& Objects)
	{
		for (UObject* O : Objects) if (T* C = Cast<T>(O)) return C;
		return nullptr;
	}

	/** Liaison (créée ou reprise) d'un asset .dsweat à un maillage, enregistrée avec l'asset. Renvoie le nombre d'erreurs. */
	int32 BindAndSave(UDropSweatAsset* Asset, UObject* Mesh, const FString& BindingPackage)
	{
		DropSweatBind::FBindResult R;
		if (!DropSweatBind::BindAndSave(Asset, Mesh, BindingPackage, R))
		{
			UE_LOG(LogDropSweatBuild, Error, TEXT("liaison %s : %s"), *FPackageName::GetShortName(BindingPackage), *R.Error);
			return 1;
		}
		UE_LOG(LogDropSweatBuild, Display, TEXT("%s"), *R.Summary);
		return 0;
	}

	int32 DisableNaniteWithoutUsage(UStaticMesh* Mesh)
	{
		FString Note;
		const int32 Errors = DropSweatBind::DisableNaniteWithoutUsage(Mesh, Note) ? 0 : 1;
		if (!Note.IsEmpty()) UE_LOG(LogDropSweatBuild, Display, TEXT("%s"), *Note);
		return Errors;
	}

	/** Instance du matériau hôte d'exemple à la couleur de peau du personnage (tools/character : 0xc08a6c en sRGB). */
	UMaterialInstanceConstant* BuildSkinMaterial(const FString& PackagePath, FColor Color = FColor(0xc0, 0x8a, 0x6c), float Roughness = -1.f, UMaterialInterface* Parent = nullptr)
	{
		UMaterialInterface* Host = Parent ? Parent : LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
		if (!Host) return nullptr;
		const FString Name = FPackageName::GetShortName(PackagePath);
		UMaterialInstanceConstant* MI = LoadObject<UMaterialInstanceConstant>(nullptr, *(PackagePath + TEXT(".") + Name), nullptr, LOAD_NoWarn | LOAD_Quiet);
		if (!MI)
		{
			MI = NewObject<UMaterialInstanceConstant>(CreatePackage(*PackagePath), *Name, RF_Public | RF_Standalone);
			FAssetRegistryModule::AssetCreated(MI);
		}
		MI->SetParentEditorOnly(Host);
		MI->SetVectorParameterValueEditorOnly(FMaterialParameterInfo(TEXT("HostColor")), FLinearColor::FromSRGBColor(Color));
		if (Roughness >= 0.f) MI->SetScalarParameterValueEditorOnly(FMaterialParameterInfo(TEXT("HostRoughness")), Roughness);
		MI->PostEditChange();
		return SaveAsset(MI) ? MI : nullptr;
	}

	/** Matériau de la plante de démonstration (nervures, dessous, tige, grain + MF_DropSweat_Wetness). */
	UMaterial* BuildLeafMaterial(const FString& PackagePath, bool bCompile, bool bDry = false)
	{
		UMaterialFunction* Wetness = LoadObject<UMaterialFunction>(nullptr, TEXT("/DropSweat/Materials/MF_DropSweat_Wetness.MF_DropSweat_Wetness"));
		if (!Wetness && !bDry) return nullptr;
		const FString Name = FPackageName::GetShortName(PackagePath);
		UMaterial* M = LoadObject<UMaterial>(nullptr, *(PackagePath + TEXT(".") + Name), nullptr, LOAD_NoWarn | LOAD_Quiet);
		if (!M)
		{
			M = NewObject<UMaterial>(CreatePackage(*PackagePath), *Name, RF_Public | RF_Standalone | RF_Transactional);
			FAssetRegistryModule::AssetCreated(M);
		}
		DropSweatContent::FReport Report;
		const bool bOk = DropSweatContent::FillLeafMaterial(M, Wetness, bCompile, Report, bDry);
		for (const FString& N : Report.Notes) UE_LOG(LogDropSweatBuild, Display, TEXT("%s"), *N);
		for (const FString& E : Report.Errors) UE_LOG(LogDropSweatBuild, Error, TEXT("%s"), *E);
		return (bOk && SaveAsset(M)) ? M : nullptr;
	}

	/**
	 * Matériaux secs du banc de charge (lot 6.3d, état « bare ») : hôte d'exemple, peau et feuille identiques à ceux de la
	 * démonstration, sans MF_DropSweat_Wetness. Renvoie le nombre d'erreurs.
	 */
	int32 BuildBenchMaterials(const FString& BenchDest, bool bCompile)
	{
		DropSweatContent::FReport Report;
		const FString HostPath = BenchDest / TEXT("M_Bench_HostDry");
		UMaterial* HostDry = LoadObject<UMaterial>(nullptr, *(HostPath + TEXT(".M_Bench_HostDry")), nullptr, LOAD_NoWarn | LOAD_Quiet);
		if (!HostDry)
		{
			HostDry = NewObject<UMaterial>(CreatePackage(*HostPath), TEXT("M_Bench_HostDry"), RF_Public | RF_Standalone | RF_Transactional);
			FAssetRegistryModule::AssetCreated(HostDry);
		}
		if (!DropSweatContent::FillDemoHostMaterial(HostDry, nullptr, nullptr, bCompile, Report, true)) HostDry = nullptr;
		int32 Errors = Report.Errors.Num() + (HostDry ? 0 : 1);
		for (const FString& E : Report.Errors) UE_LOG(LogDropSweatBuild, Error, TEXT("%s"), *E);
		if (HostDry && !SaveAsset(HostDry)) ++Errors;
		if (HostDry && !BuildSkinMaterial(BenchDest / TEXT("MI_Bench_SkinDry"), FColor(0xc0, 0x8a, 0x6c), -1.f, HostDry)) ++Errors;
		if (!BuildLeafMaterial(BenchDest / TEXT("M_Bench_LeafDry"), bCompile, true)) ++Errors;
		UE_LOG(LogDropSweatBuild, Display, TEXT("banc de charge : matériaux secs dans %s, %d erreurs"), *BenchDest, Errors);
		return Errors;
	}

	UDropSweatComponent* AddDrops(AActor* Actor, UDropSweatBinding* Binding, const FVector& LightDir)
	{
		UDropSweatComponent* Drops = NewObject<UDropSweatComponent>(Actor, TEXT("DropSweat"), RF_Transactional);
		Drops->Asset = Binding->Asset;
		Drops->Binding = Binding;
		Drops->LightDirection = LightDir;
		// non enregistré : le composant est enregistré au chargement de la carte (ses maillages d'instances sont transitoires)
		Drops->SetupAttachment(Actor->GetRootComponent());
		Actor->AddInstanceComponent(Drops);
		return Drops;
	}

	/**
	 * Carte de démonstration (PLAN §8.5) : le rebord sous l'orage, le personnage en sueur et la plante sous la pluie,
	 * chacun avec son composant DropSweat, éclairés comme les captures (soleil de l'exemple, RoomEnvironment).
	 * Renvoie le nombre d'erreurs.
	 */
	int32 BuildDemoMap(const FString& MapPath, UDropSweatBinding* LedgeBinding, UDropSweatBinding* CharBinding, UAnimSequence* Anim, UMaterialInterface* Skin,
		UDropSweatBinding* PlantBinding, UMaterialInterface* Leaf)
	{
		UStaticMesh* Ledge = LedgeBinding ? Cast<UStaticMesh>(LedgeBinding->Mesh.LoadSynchronous()) : nullptr;
		USkeletalMesh* Body = CharBinding ? Cast<USkeletalMesh>(CharBinding->Mesh.LoadSynchronous()) : nullptr;
		UStaticMesh* Plant = PlantBinding ? Cast<UStaticMesh>(PlantBinding->Mesh.LoadSynchronous()) : nullptr;
		if (!Ledge)
		{
			UE_LOG(LogDropSweatBuild, Error, TEXT("carte %s : liaison du rebord absente"), *MapPath);
			return 1;
		}
		// paquet neuf en mémoire (jamais chargé depuis le disque : la carte précédente est remplacée à l'enregistrement)
		UPackage* Package = CreatePackage(*MapPath);
		Package->MarkAsFullyLoaded();
		UWorld* World = UWorld::CreateWorld(EWorldType::Editor, false, FName(*FPackageName::GetShortName(MapPath)), Package);
		World->SetFlags(RF_Public | RF_Standalone);
		UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
		const FDropSweatSpace Space = LedgeBinding->GetSpace();
		const FVector Sun = Space.Point(0.4, 0.8, 0.5).GetSafeNormal();

		AStaticMeshActor* LedgeActor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
		LedgeActor->SetActorLabel(TEXT("Ledge"));
		LedgeActor->SetMobility(EComponentMobility::Movable);
		LedgeActor->GetStaticMeshComponent()->SetStaticMesh(Ledge);
		if (Host) LedgeActor->GetStaticMeshComponent()->SetMaterial(0, Host);
		AddDrops(LedgeActor, LedgeBinding, Sun);
		const FBox LedgeBox = Ledge->GetBoundingBox();
		const double GroundZ = LedgeBox.Min.Z;
		FBox SceneBox = LedgeBox;

		if (Body && Anim)
		{
			// à côté du rebord, posé au même niveau, animation en boucle
			const FVector At(LedgeBox.Max.X + 50.0, 0.0, GroundZ);
			ASkeletalMeshActor* CharActor = World->SpawnActor<ASkeletalMeshActor>(At, FRotator::ZeroRotator);
			CharActor->SetActorLabel(TEXT("Character"));
			// composant désenregistré : en commandlet, la scène n'a pas de rendu squelettique (assertion de
			// SkeletalRenderGPUSkin) ; seules les données sont enregistrées, la carte les enregistre au chargement
			USkeletalMeshComponent* SK = CharActor->GetSkeletalMeshComponent();
			SK->UnregisterComponent();
			SK->SetSkeletalMeshAsset(Body);
			SK->SetAnimationMode(EAnimationMode::AnimationSingleNode);
			SK->AnimationData.AnimToPlay = Anim;
			SK->AnimationData.bSavedLooping = true;
			SK->AnimationData.bSavedPlaying = true;
			if (Skin) SK->SetMaterial(0, Skin);
			AddDrops(CharActor, CharBinding, Sun);
			SceneBox += Body->GetBounds().GetBox().ShiftBy(At);
		}

		if (Plant)
		{
			// plante à gauche du rebord, pied posé sur le sol
			const FBox PlantBox = Plant->GetBoundingBox();
			const FVector At(LedgeBox.Min.X - 38.0, 0.0, GroundZ - PlantBox.Min.Z);
			AStaticMeshActor* PlantActor = World->SpawnActor<AStaticMeshActor>(At, FRotator::ZeroRotator);
			PlantActor->SetActorLabel(TEXT("Plant"));
			PlantActor->SetMobility(EComponentMobility::Movable);
			PlantActor->GetStaticMeshComponent()->SetStaticMesh(Plant);
			if (Leaf) PlantActor->GetStaticMeshComponent()->SetMaterial(0, Leaf);
			else if (Host) PlantActor->GetStaticMeshComponent()->SetMaterial(0, Host);
			AddDrops(PlantActor, PlantBinding, Sun);
			SceneBox += PlantBox.ShiftBy(At);
		}

		const FVector Focus = SceneBox.GetCenter();

		// sol sous les supports (les gouttes qui tombent y disparaissent au lieu de filer dans le vide)
		if (UStaticMesh* Plane = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Plane.Plane")))
		{
			AStaticMeshActor* Floor = World->SpawnActor<AStaticMeshActor>(FVector(Focus.X, Focus.Y, GroundZ - 0.1), FRotator::ZeroRotator);
			Floor->SetActorLabel(TEXT("Floor"));
			Floor->GetStaticMeshComponent()->SetStaticMesh(Plane);
			Floor->SetActorScale3D(FVector(6.0, 6.0, 1.0));
		}

		ADirectionalLight* SunActor = World->SpawnActor<ADirectionalLight>(FVector(0, 0, 300), (-Sun).Rotation());
		SunActor->GetLightComponent()->SetMobility(EComponentMobility::Movable);
		SunActor->GetLightComponent()->SetIntensity(2.2f);
		ASkyLight* Sky = World->SpawnActor<ASkyLight>(FVector(0, 0, 300), FRotator::ZeroRotator);
		USkyLightComponent* SkyC = Sky->GetLightComponent();
		SkyC->SetMobility(EComponentMobility::Movable);
		SkyC->SourceType = SLS_SpecifiedCubemap;
		SkyC->Cubemap = LoadObject<UTextureCube>(nullptr, TEXT("/Game/DropSweatDemo/T_RoomEnvironment.T_RoomEnvironment"), nullptr, LOAD_NoWarn);
		SkyC->bLowerHemisphereIsBlack = false;
		SkyC->Intensity = 0.9f;
		const FVector Eye = Focus + FVector(Plant ? -15.0 : -30.0, Plant ? 195.0 : 170.0, 38.0);
		World->SpawnActor<APlayerStart>(Eye, (Focus - Eye).Rotation());

		const FString File = FPackageName::LongPackageNameToFilename(MapPath, FPackageName::GetMapPackageExtension());
		ResetLoadersForSave(Package, *File);
		FSavePackageArgs Args;
		Args.TopLevelFlags = RF_Standalone;
		const bool bSaved = UPackage::SavePackage(Package, World, *File, Args);
		if (bSaved) FAssetRegistryModule::AssetCreated(World);
		UE_LOG(LogDropSweatBuild, Display, TEXT("carte %s : %s (rebord%s%s)"), *MapPath, bSaved ? TEXT("enregistrée") : TEXT("ÉCHEC"),
			Body && Anim ? TEXT(", personnage") : TEXT(""), Plant ? TEXT(", plante") : TEXT(""));
		World->DestroyWorld(false);
		return bSaved ? 0 : 1;
	}
}

UDropSweatBuildCommandlet::UDropSweatBuildCommandlet()
{
	IsClient = false;
	IsEditor = true;
	IsServer = false;
	LogToConsole = true;
}

int32 UDropSweatBuildCommandlet::Main(const FString& Params)
{
	FString Glb = RepoPath(TEXT("examples/minimal/public/ledge.glb"));
	FString Dsweat = RepoPath(TEXT("examples/minimal/public/ledge-storm.dsweat"));
	FString Dest = TEXT("/Game/DropSweatDemo");
	FParse::Value(*Params, TEXT("Glb="), Glb);
	FParse::Value(*Params, TEXT("Dsweat="), Dsweat);
	FParse::Value(*Params, TEXT("Dest="), Dest);
	int32 Errors = 0;
	const bool bCompile = !FParse::Param(*Params, TEXT("NoCompile"));

	// ---------------------------------------------------------------- contenu du plugin (PLAN §8.5)
	{
		using namespace DropSweatContent;
		const FString R = Root;
		FReport Report;
		// calottes à 90° (le composant ajuste la hauteur à l'angle de chaque goutte) : 6 × 12 de près, 3 × 8 en jeu
		BuildCapMesh(R / TEXT("Meshes/SM_DropCap_Hi"), 6, 12, 90.0, Report);
		UStaticMesh* CapLo = BuildCapMesh(R / TEXT("Meshes/SM_DropCap_Lo"), 3, 8, 90.0, Report);
		UStaticMesh* Sphere = BuildSphereMesh(R / TEXT("Meshes/SM_DropSphere"), 8, 12, Report);
		UTexture2D* Dry = BuildDryTexture(R / TEXT("Textures/T_DropSweat_Dry"), Report);
		UMaterial* Drop = BuildDropMaterial(R / TEXT("Materials/M_DropSweat_Drop"), bCompile, Report);
		UMaterialInterface* Falling = BuildFallingDropInstance(R / TEXT("Materials/MI_DropSweat_DropFalling"), Drop, Report);
		UTexture2D* FullMask = BuildFullMaskTexture(R / TEXT("Textures/T_DropSweat_FullMask"), Report);
		// seuil de gel neutre (0,5) tant que le composant n'a pas rastérisé le sien
		UTexture2D* NoFrost = BuildFullMaskTexture(R / TEXT("Textures/T_DropSweat_FrostSeed"), Report, 128);
		UMaterialFunction* Wetness = BuildWetnessFunction(R / TEXT("Materials/MF_DropSweat_Wetness"), Dry, FullMask, NoFrost, Report);
		UTexture2D* MudMap = BuildMudTexture(R / TEXT("Textures/T_DropSweat_Mud"), RepoPath(TEXT("packages/three/assets/mud.png")), Report);
		UMaterialFunction* Mud = BuildMudFunction(R / TEXT("Materials/MF_DropSweat_Mud"), MudMap, Report);
		BuildMudCrustMaterial(R / TEXT("Materials/M_DropSweat_MudCrust"), Mud, bCompile, Report);
		BuildDemoHostMaterial(R / TEXT("Materials/M_DropSweat_DemoHost"), Wetness, Mud, bCompile, Report);
		// systèmes Niagara d'exemple (jalon 3.7) : recette du README construite par l'API de pile de l'éditeur
		DropSweatNiagaraContent::bListInputs = FParse::Param(*Params, TEXT("NiagaraInputs"));
		const DropSweatNiagaraContent::FDropMeshes DropMeshes{ CapLo, Sphere, Drop, Falling };
		DropSweatNiagaraContent::BuildSplashSystem(R / TEXT("Niagara/NS_DropSweat_Splash"), DropMeshes, Report);
		DropSweatNiagaraContent::BuildDropsSystem(R / TEXT("Niagara/NS_DropSweat_Drops"), DropMeshes, Report);
		for (UObject* A : Report.Assets) Save(A, Report);
		for (const FString& N : Report.Notes) UE_LOG(LogDropSweatBuild, Display, TEXT("%s"), *N);
		for (const FString& E : Report.Errors) UE_LOG(LogDropSweatBuild, Error, TEXT("%s"), *E);
		UE_LOG(LogDropSweatBuild, Display, TEXT("contenu du plugin : %d assets, %d erreurs"), Report.Assets.Num(), Report.Errors.Num());
		Errors += Report.Errors.Num();
		if (FParse::Param(*Params, TEXT("PluginOnly"))) return Errors ? 1 : 0;
	}

	// ---------------------------------------------------------------- démonstration statique : rebord sous l'orage
	if (!FPaths::FileExists(Glb) || !FPaths::FileExists(Dsweat))
	{
		UE_LOG(LogDropSweatBuild, Error, TEXT("ressources absentes (%s, %s) : lancer « pnpm --filter example-minimal assets »"), *Glb, *Dsweat);
		return 1;
	}
	const TArray<UObject*> MeshObjects = Import(Glb, Dest, TEXT("SM_Ledge"));
	UStaticMesh* Mesh = FindFirst<UStaticMesh>(MeshObjects);
	if (!Mesh)
	{
		UE_LOG(LogDropSweatBuild, Error, TEXT("import de %s : aucun UStaticMesh (%d objets)"), *Glb, MeshObjects.Num());
		for (UObject* O : MeshObjects) UE_LOG(LogDropSweatBuild, Display, TEXT("  %s"), *O->GetPathName());
		return 1;
	}
	UE_LOG(LogDropSweatBuild, Display, TEXT("maillage : %s (Nanite %s)"), *Mesh->GetPathName(), Mesh->IsNaniteEnabled() ? TEXT("oui") : TEXT("non"));
	Errors += DisableNaniteWithoutUsage(Mesh);

	// environnement d'éclairage des exemples Three.js (RoomEnvironment), exporté par « pnpm envmap »
	const FString Env = RepoPath(TEXT("tools/envmap/room.hdr"));
	if (FPaths::FileExists(Env))
	{
		UObject* Cube = FindFirst<UObject>(Import(Env, Dest, TEXT("T_RoomEnvironment")));
		UE_LOG(LogDropSweatBuild, Display, TEXT("environnement : %s (%s)"), *GetPathNameSafe(Cube), Cube ? *Cube->GetClass()->GetName() : TEXT("échec"));
		if (!Cube) ++Errors;
	}
	else
	{
		UE_LOG(LogDropSweatBuild, Warning, TEXT("%s absent : lancer « pnpm envmap » (captures éclairées par la cubemap du moteur)"), *Env);
	}

	UDropSweatAsset* Asset = FindFirst<UDropSweatAsset>(Import(Dsweat, Dest, TEXT("DS_LedgeStorm")));
	if (!Asset || !Asset->IsValidFile())
	{
		UE_LOG(LogDropSweatBuild, Error, TEXT("import de %s : échec"), *Dsweat);
		return 1;
	}
	UE_LOG(LogDropSweatBuild, Display, TEXT("boucle : %s (%.1f s, %d pistes, %d arcs, carte %s)"), *Asset->GetPathName(), Asset->LoopDuration,
		Asset->NumTracks, Asset->NumArcs, Asset->WetTexture ? *FString::Printf(TEXT("%dx%d"), int32(Asset->WetTexture->Source.GetSizeX()), int32(Asset->WetTexture->Source.GetSizeY())) : TEXT("aucune"));
	if (Asset->WetTexture) Errors += SaveAsset(Asset->WetTexture) ? 0 : 1;
	if (Asset->MaskTexture) Errors += SaveAsset(Asset->MaskTexture) ? 0 : 1;

	Errors += BindAndSave(Asset, Mesh, Dest / TEXT("DSB_LedgeStorm"));

	// ---------------------------------------------------------------- personnage squelettique (jalon 3.6)
	const FString CharGlb = RepoPath(TEXT("tools/character/out/character.glb"));
	const FString CharDsweat = RepoPath(TEXT("tools/character/out/character-sweat.dsweat"));
	UDropSweatBinding* CharBinding = nullptr;
	UAnimSequence* CharAnim = nullptr;
	UMaterialInterface* Skin = nullptr;
	if (!FPaths::FileExists(CharGlb) || !FPaths::FileExists(CharDsweat))
	{
		UE_LOG(LogDropSweatBuild, Warning, TEXT("personnage absent (%s) : lancer « pnpm character »"), *CharGlb);
	}
	else
	{
		const FString CharDest = Dest / TEXT("Character");
		const TArray<UObject*> CharObjects = Import(CharGlb, CharDest, TEXT("SK_Character"), EMeshImport::Skeletal);
		USkeletalMesh* Skel = FindFirst<USkeletalMesh>(CharObjects);
		UAnimSequence* Anim = FindFirst<UAnimSequence>(CharObjects);
		// réimport : Interchange ne renvoie que le maillage, l'animation déjà présente est mise à jour sur place
		if (!Anim) Anim = LoadObject<UAnimSequence>(nullptr, *(CharDest / TEXT("SK_Character_Anim.SK_Character_Anim")), nullptr, LOAD_NoWarn | LOAD_Quiet);
		for (UObject* O : CharObjects) UE_LOG(LogDropSweatBuild, Display, TEXT("  importé : %s (%s)"), *O->GetPathName(), *O->GetClass()->GetName());
		UDropSweatAsset* CharAsset = FindFirst<UDropSweatAsset>(Import(CharDsweat, CharDest, TEXT("DS_CharacterSweat")));
		if (!Skel || !Anim || !CharAsset || !CharAsset->IsValidFile())
		{
			UE_LOG(LogDropSweatBuild, Error, TEXT("personnage : maillage %s, animation %s, boucle %s"), *GetPathNameSafe(Skel), *GetPathNameSafe(Anim), *GetPathNameSafe(CharAsset));
			++Errors;
		}
		else
		{
			UE_LOG(LogDropSweatBuild, Display, TEXT("personnage : %s (%d os), animation %s (%.2f s), boucle %.1f s, %d pistes"), *Skel->GetPathName(),
				Skel->GetRefSkeleton().GetRawBoneNum(), *Anim->GetPathName(), Anim->GetPlayLength(), CharAsset->LoopDuration, CharAsset->NumTracks);
			if (CharAsset->WetTexture) Errors += SaveAsset(CharAsset->WetTexture) ? 0 : 1;
			if (CharAsset->MaskTexture) Errors += SaveAsset(CharAsset->MaskTexture) ? 0 : 1;
			Errors += BindAndSave(CharAsset, Skel, CharDest / TEXT("DSB_Character"));
			CharBinding = LoadObject<UDropSweatBinding>(nullptr, *(CharDest / TEXT("DSB_Character.DSB_Character")));
			CharAnim = Anim;
			Skin = BuildSkinMaterial(CharDest / TEXT("MI_DropSweat_Skin"));
			if (!Skin) ++Errors;

			// même capsule en maillage statique et même boucle : support statique des mesures du jalon 3.8 (PLAN §11,
			// 1 500 gouttes sur support statique)
			UStaticMesh* CharStatic = FindFirst<UStaticMesh>(Import(CharGlb, CharDest, TEXT("SM_CharacterStatic"), EMeshImport::Static));
			if (!CharStatic)
			{
				UE_LOG(LogDropSweatBuild, Error, TEXT("personnage statique : import de %s sans UStaticMesh"), *CharGlb);
				++Errors;
			}
			else
			{
				Errors += DisableNaniteWithoutUsage(CharStatic);
				Errors += BindAndSave(CharAsset, CharStatic, CharDest / TEXT("DSB_CharacterStatic"));
			}

			// variante masquée (étape 4.1, « pnpm character --mask ») : seul le haut du tronc transpire ; même maillage
			const FString CharMaskDsweat = RepoPath(TEXT("tools/character/out/character-sweat-mask.dsweat"));
			if (FPaths::FileExists(CharMaskDsweat))
			{
				UDropSweatAsset* MaskAsset = FindFirst<UDropSweatAsset>(Import(CharMaskDsweat, CharDest, TEXT("DS_CharacterSweatMask")));
				if (!MaskAsset || !MaskAsset->IsValidFile() || !MaskAsset->MaskTexture)
				{
					UE_LOG(LogDropSweatBuild, Error, TEXT("personnage masqué : boucle %s, masque %s"), *GetPathNameSafe(MaskAsset),
						MaskAsset ? *GetPathNameSafe(MaskAsset->MaskTexture) : TEXT("-"));
					++Errors;
				}
				else
				{
					UE_LOG(LogDropSweatBuild, Display, TEXT("personnage masqué : %d pistes, masque %dx%d"), MaskAsset->NumTracks,
						int32(MaskAsset->MaskTexture->Source.GetSizeX()), int32(MaskAsset->MaskTexture->Source.GetSizeY()));
					if (MaskAsset->WetTexture) Errors += SaveAsset(MaskAsset->WetTexture) ? 0 : 1;
					Errors += SaveAsset(MaskAsset->MaskTexture) ? 0 : 1;
					Errors += BindAndSave(MaskAsset, Skel, CharDest / TEXT("DSB_CharacterMask"));
				}
			}

			// variante animée (étape 4.2, « pnpm character --anim ») : balancement joué pendant le bake ; le composant suit
			// l'horloge de l'animation (bFollowAnimation) pour montrer chaque goutte sur la pose du bake
			const FString CharAnimDsweat = RepoPath(TEXT("tools/character/out/character-sweat-anim.dsweat"));
			if (FPaths::FileExists(CharAnimDsweat))
			{
				UDropSweatAsset* AnimAsset = FindFirst<UDropSweatAsset>(Import(CharAnimDsweat, CharDest, TEXT("DS_CharacterSweatAnim")));
				if (!AnimAsset || !AnimAsset->IsValidFile() || AnimAsset->PoseCycles < 1)
				{
					UE_LOG(LogDropSweatBuild, Error, TEXT("personnage animé : boucle %s sans clip (PoseCycles %d)"), *GetPathNameSafe(AnimAsset), AnimAsset ? AnimAsset->PoseCycles : -1);
					++Errors;
				}
				else
				{
					UE_LOG(LogDropSweatBuild, Display, TEXT("personnage animé : %d pistes, clip « %s » %.2f s × %d par période"), AnimAsset->NumTracks,
						*AnimAsset->PoseClip, AnimAsset->PoseDuration, AnimAsset->PoseCycles);
					if (AnimAsset->WetTexture) Errors += SaveAsset(AnimAsset->WetTexture) ? 0 : 1;
					Errors += BindAndSave(AnimAsset, Skel, CharDest / TEXT("DSB_CharacterAnim"));
				}
			}

			// variante aux UV de texture repliées (étape 4.3, « pnpm character --uv ») : atlas des traînées dans le second
			// canal (TEXCOORD_1), sommets dédoublés aux coutures ; la boucle lit UV1 (DropSweat_UVChannel = 1)
			const FString CharUVGlb = RepoPath(TEXT("tools/character/out/character-uv.glb"));
			const FString CharUVDsweat = RepoPath(TEXT("tools/character/out/character-sweat-uv.dsweat"));
			if (FPaths::FileExists(CharUVGlb) && FPaths::FileExists(CharUVDsweat))
			{
				const TArray<UObject*> UVObjects = Import(CharUVGlb, CharDest, TEXT("SK_CharacterUV"), EMeshImport::Skeletal);
				USkeletalMesh* SkelUV = FindFirst<USkeletalMesh>(UVObjects);
				for (UObject* O : UVObjects) UE_LOG(LogDropSweatBuild, Display, TEXT("  importé : %s (%s)"), *O->GetPathName(), *O->GetClass()->GetName());
				UDropSweatAsset* UVAsset = FindFirst<UDropSweatAsset>(Import(CharUVDsweat, CharDest, TEXT("DS_CharacterSweatUV")));
				const int32 Channels = SkelUV && SkelUV->GetImportedModel() && SkelUV->GetImportedModel()->LODModels.Num()
					? int32(SkelUV->GetImportedModel()->LODModels[0].NumTexCoords) : 0;
				if (!SkelUV || !UVAsset || !UVAsset->IsValidFile() || UVAsset->UVChannel != 1 || Channels < 2)
				{
					UE_LOG(LogDropSweatBuild, Error, TEXT("personnage UV : maillage %s (%d canaux d'UV), boucle %s (canal %d)"), *GetPathNameSafe(SkelUV), Channels,
						*GetPathNameSafe(UVAsset), UVAsset ? UVAsset->UVChannel : -1);
					++Errors;
				}
				else
				{
					UE_LOG(LogDropSweatBuild, Display, TEXT("personnage UV : %s (%d canaux d'UV), %d pistes, carte dans UV%d"), *SkelUV->GetPathName(), Channels,
						UVAsset->NumTracks, UVAsset->UVChannel);
					if (UVAsset->WetTexture) Errors += SaveAsset(UVAsset->WetTexture) ? 0 : 1;
					Errors += BindAndSave(UVAsset, SkelUV, CharDest / TEXT("DSB_CharacterUV"));
				}
			}
		}
	}

	// ---------------------------------------------------------------- plante à feuilles sous la pluie (jalon 5.6)
	const FString PlantGlb = RepoPath(TEXT("tools/plant/out/plant.glb"));
	const FString PlantDsweat = RepoPath(TEXT("tools/plant/out/plant-leafrain.dsweat"));
	UDropSweatBinding* PlantBinding = nullptr;
	UMaterialInterface* Leaf = nullptr;
	if (!FPaths::FileExists(PlantGlb) || !FPaths::FileExists(PlantDsweat))
	{
		UE_LOG(LogDropSweatBuild, Warning, TEXT("plante absente (%s) : lancer « pnpm plant »"), *PlantGlb);
	}
	else
	{
		const FString PlantDest = Dest / TEXT("Plant");
		UStaticMesh* PlantMesh = FindFirst<UStaticMesh>(Import(PlantGlb, PlantDest, TEXT("SM_Plant")));
		UDropSweatAsset* PlantAsset = FindFirst<UDropSweatAsset>(Import(PlantDsweat, PlantDest, TEXT("DS_PlantLeafRain")));
		const int32 PlantUVs = PlantMesh ? PlantMesh->GetNumUVChannels(0) : 0;
		if (!PlantMesh || !PlantAsset || !PlantAsset->IsValidFile() || PlantUVs < 3)
		{
			UE_LOG(LogDropSweatBuild, Error, TEXT("plante : maillage %s (%d canaux d'UV, 3 attendus pour dsLeaf), boucle %s"), *GetPathNameSafe(PlantMesh), PlantUVs, *GetPathNameSafe(PlantAsset));
			++Errors;
		}
		else
		{
			UE_LOG(LogDropSweatBuild, Display, TEXT("plante : %s (%d canaux d'UV), boucle %.1f s, %d pistes, %d arcs"), *PlantMesh->GetPathName(), PlantUVs, PlantAsset->LoopDuration,
				PlantAsset->NumTracks, PlantAsset->NumArcs);
			Errors += DisableNaniteWithoutUsage(PlantMesh);
			if (PlantAsset->WetTexture) Errors += SaveAsset(PlantAsset->WetTexture) ? 0 : 1;
			Errors += BindAndSave(PlantAsset, PlantMesh, PlantDest / TEXT("DSB_PlantLeafRain"));
			PlantBinding = LoadObject<UDropSweatBinding>(nullptr, *(PlantDest / TEXT("DSB_PlantLeafRain.DSB_PlantLeafRain")));
			// matériau de feuille à nervures (port de plantColorNode dans Three.js + MF_DropSweat_Wetness)
			Leaf = BuildLeafMaterial(PlantDest / TEXT("M_DropSweat_Leaf"), bCompile);
			if (!Leaf) ++Errors;
		}
	}

	// ---------------------------------------------------------------- canette et vitre pour les films (lot 6.7d)
	auto ImportFilmSupport = [&](const FString& Label, const FString& GlbRel, const FString& DsweatRel, const FString& SubDir, const TCHAR* MeshName, const TCHAR* AssetName, const TCHAR* BindName)
	{
		const FString GlbPath = RepoPath(*GlbRel);
		const FString DsPath = RepoPath(*DsweatRel);
		if (!FPaths::FileExists(GlbPath) || !FPaths::FileExists(DsPath))
		{
			UE_LOG(LogDropSweatBuild, Warning, TEXT("%s absent (%s) : lancer « pnpm film:assets »"), *Label, *GlbPath);
			return;
		}
		const FString SubDest = Dest / SubDir;
		UStaticMesh* Mesh = FindFirst<UStaticMesh>(Import(GlbPath, SubDest, MeshName));
		UDropSweatAsset* Asset = FindFirst<UDropSweatAsset>(Import(DsPath, SubDest, AssetName));
		if (!Mesh || !Asset || !Asset->IsValidFile())
		{
			UE_LOG(LogDropSweatBuild, Error, TEXT("%s : maillage %s, boucle %s"), *Label, *GetPathNameSafe(Mesh), *GetPathNameSafe(Asset));
			++Errors;
			return;
		}
		Errors += DisableNaniteWithoutUsage(Mesh);
		if (Asset->WetTexture) Errors += SaveAsset(Asset->WetTexture) ? 0 : 1;
		Errors += BindAndSave(Asset, Mesh, SubDest / BindName);
		UE_LOG(LogDropSweatBuild, Display, TEXT("%s : %s, boucle %.1f s, %d pistes"), *Label, *Mesh->GetPathName(), Asset->LoopDuration, Asset->NumTracks);
	};
	ImportFilmSupport(TEXT("canette"), TEXT("tools/film/out/assets/can.glb"), TEXT("tools/film/out/assets/can-condensation.dsweat"),
		TEXT("Can"), TEXT("SM_Can"), TEXT("DS_CanCondensation"), TEXT("DSB_CanCondensation"));
	if (FPaths::FileExists(RepoPath(TEXT("tools/film/out/assets/can.glb"))))
	{
		if (!BuildSkinMaterial(Dest / TEXT("Can/MI_DropSweat_Can"), FColor(0xb8, 0x30, 0x30), 0.35f)) ++Errors;
	}
	ImportFilmSupport(TEXT("vitre"), TEXT("tools/film/out/assets/glass.glb"), TEXT("tools/film/out/assets/glass-rain.dsweat"),
		TEXT("Glass"), TEXT("SM_Glass"), TEXT("DS_GlassRain"), TEXT("DSB_GlassRain"));

	// supports de la boue (lot 7.6b) : mur de pierre et chaussure
	ImportFilmSupport(TEXT("mur"), TEXT("tools/film/out/assets/wall.glb"), TEXT("tools/film/out/assets/wall-rain.dsweat"),
		TEXT("Wall"), TEXT("SM_Wall"), TEXT("DS_WallRain"), TEXT("DSB_WallRain"));
	ImportFilmSupport(TEXT("chaussure"), TEXT("tools/film/out/assets/shoe.glb"), TEXT("tools/film/out/assets/shoe-rain.dsweat"),
		TEXT("Shoe"), TEXT("SM_Shoe"), TEXT("DS_ShoeRain"), TEXT("DSB_ShoeRain"));
	if (FPaths::FileExists(RepoPath(TEXT("tools/film/out/assets/shoe.glb"))))
	{
		if (!BuildSkinMaterial(Dest / TEXT("Shoe/MI_DropSweat_Shoe"), FColor(0x2a, 0x30, 0x40), 0.6f)) ++Errors;
	}

	// croûte de boue autour de la semelle (lot 7.6f)
	const FString CrustGlb = RepoPath(TEXT("tools/film/out/assets/shoe-crust.glb"));
	if (FPaths::FileExists(CrustGlb) && !DropSweatBind::ImportMudCrust(CrustGlb, Dest / TEXT("Shoe"), TEXT("SM_ShoeCrust")))
	{
		UE_LOG(LogDropSweatBuild, Error, TEXT("croûte de boue : import impossible (%s)"), *CrustGlb);
		++Errors;
	}

	// ---------------------------------------------------------------- banc de charge (lot 6.3d)
	Errors += BuildBenchMaterials(Dest / TEXT("Bench"), bCompile);

	// ---------------------------------------------------------------- carte de démonstration
	Errors += BuildDemoMap(Dest / TEXT("L_DropSweat_Demo"), LoadObject<UDropSweatBinding>(nullptr, *(Dest / TEXT("DSB_LedgeStorm.DSB_LedgeStorm"))),
		CharBinding, CharAnim, Skin, PlantBinding, Leaf);

	UE_LOG(LogDropSweatBuild, Display, TEXT("DropSweatBuild : %s"), Errors ? TEXT("ÉCHEC d'enregistrement") : TEXT("terminé"));
	return Errors ? 1 : 0;
}
