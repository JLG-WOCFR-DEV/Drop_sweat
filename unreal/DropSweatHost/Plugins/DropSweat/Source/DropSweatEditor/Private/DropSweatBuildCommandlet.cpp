#include "DropSweatBuildCommandlet.h"

#include "AssetImportTask.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "AssetToolsModule.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatBindingBuilder.h"
#include "DropSweatContentBuilder.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "FileHelpers.h"
#include "IAssetTools.h"
#include "Materials/Material.h"
#include "Materials/MaterialInterface.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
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

	/** Importe un fichier par les fabriques de l'éditeur (glTF par Interchange, .dsweat par UDropSweatAssetFactory). */
	TArray<UObject*> Import(const FString& File, const FString& Dest, const FString& Name)
	{
		UAssetImportTask* Task = NewObject<UAssetImportTask>();
		Task->Filename = File;
		Task->DestinationPath = Dest;
		Task->DestinationName = Name;
		Task->bReplaceExisting = true;
		Task->bReplaceExistingSettings = true;
		Task->bAutomated = true;
		Task->bSave = true;
		Task->bAsync = false;
		FAssetToolsModule::GetModule().Get().ImportAssetTasks({ Task });
		TArray<UObject*> Out = Task->GetObjects();
		for (const FString& Path : Task->ImportedObjectPaths)
		{
			if (UObject* O = LoadObject<UObject>(nullptr, *Path)) Out.AddUnique(O);
		}
		return Out;
	}

	template <typename T>
	T* FindFirst(const TArray<UObject*>& Objects)
	{
		for (UObject* O : Objects) if (T* C = Cast<T>(O)) return C;
		return nullptr;
	}

	bool SaveAsset(UObject* Asset)
	{
		UPackage* Package = Asset->GetOutermost();
		const FString File = FPackageName::LongPackageNameToFilename(Package->GetName(), FPackageName::GetAssetPackageExtension());
		ResetLoadersForSave(Package, *File); // un paquet relu depuis le disque garde son fichier ouvert (verrou sous Windows)
		FSavePackageArgs Args;
		Args.TopLevelFlags = RF_Public | RF_Standalone;
		const bool bSaved = UPackage::SavePackage(Package, Asset, *File, Args);
		if (!bSaved) UE_LOG(LogDropSweatBuild, Error, TEXT("enregistrement de %s dans %s : échec"), *Asset->GetPathName(), *File);
		return bSaved;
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

	// ---------------------------------------------------------------- contenu du plugin (PLAN §8.5)
	{
		using namespace DropSweatContent;
		const bool bCompile = !FParse::Param(*Params, TEXT("NoCompile"));
		const FString R = Root;
		FReport Report;
		// calottes à 90° (le composant ajuste la hauteur à l'angle de chaque goutte) : 6 × 12 de près, 3 × 8 en jeu
		BuildCapMesh(R / TEXT("Meshes/SM_DropCap_Hi"), 6, 12, 90.0, Report);
		BuildCapMesh(R / TEXT("Meshes/SM_DropCap_Lo"), 3, 8, 90.0, Report);
		BuildSphereMesh(R / TEXT("Meshes/SM_DropSphere"), 8, 12, Report);
		UTexture2D* Dry = BuildDryTexture(R / TEXT("Textures/T_DropSweat_Dry"), Report);
		BuildDropMaterial(R / TEXT("Materials/M_DropSweat_Drop"), bCompile, Report);
		UMaterialFunction* Wetness = BuildWetnessFunction(R / TEXT("Materials/MF_DropSweat_Wetness"), Dry, Report);
		BuildDemoHostMaterial(R / TEXT("Materials/M_DropSweat_DemoHost"), Wetness, bCompile, Report);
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
	// Interchange active Nanite sur le maillage, mais ses matériaux glTF (/InterchangeAssets/gltf) n'ont pas l'usage
	// Nanite : matériau par défaut en jeu. Contenu de plugin, jamais modifié : Nanite est coupé sur ce maillage de
	// démonstration (le matériau hôte de démonstration arrive au jalon 3.5).
	if (Mesh->IsNaniteEnabled())
	{
		for (const FStaticMaterial& Slot : Mesh->GetStaticMaterials())
		{
			const UMaterial* Base = Slot.MaterialInterface ? Slot.MaterialInterface->GetMaterial() : nullptr;
			if (Base && !Base->GetUsageByFlag(MATUSAGE_Nanite))
			{
				UE_LOG(LogDropSweatBuild, Display, TEXT("%s : matériau de base %s sans usage Nanite, Nanite coupé sur le maillage"),
					*Slot.MaterialSlotName.ToString(), *Base->GetPathName());
				FMeshNaniteSettings Settings = Mesh->GetNaniteSettings();
				Settings.bEnabled = false;
				Mesh->SetNaniteSettings(Settings);
				Mesh->Build(true);
				Mesh->PostEditChange();
				Errors += SaveAsset(Mesh) ? 0 : 1;
				break;
			}
		}
	}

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

	const FString BindingPackage = Dest / TEXT("DSB_LedgeStorm");
	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, *(BindingPackage + TEXT(".DSB_LedgeStorm")), nullptr, LOAD_NoWarn | LOAD_Quiet);
	if (!Binding)
	{
		Binding = NewObject<UDropSweatBinding>(CreatePackage(*BindingPackage), TEXT("DSB_LedgeStorm"), RF_Public | RF_Standalone);
		FAssetRegistryModule::AssetCreated(Binding);
	}
	FString Error;
	FDropSweatSpaceMatch Match;
	if (!DropSweatBindingBuilder::Build(Asset, Mesh, Binding, Error, &Match))
	{
		UE_LOG(LogDropSweatBuild, Error, TEXT("liaison : %s"), *Error);
		return 1;
	}
	UE_LOG(LogDropSweatBuild, Display, TEXT("liaison : axes (%d, %d, %d), signes (%g, %g, %g), échelle %g ; résidu max %.4f cm, moyen %.4f cm ; écart d'UV %.3g ; %d candidats ex aequo"),
		Binding->AxisMap.X, Binding->AxisMap.Y, Binding->AxisMap.Z, Binding->SignMap.X, Binding->SignMap.Y, Binding->SignMap.Z, Binding->Scale,
		Binding->MaxResidualCm, Binding->MeanResidualCm, Match.UVMismatch, Match.Ties);
	Errors += SaveAsset(Binding) ? 0 : 1;
	Errors += SaveAsset(Asset) ? 0 : 1;

	UE_LOG(LogDropSweatBuild, Display, TEXT("DropSweatBuild : %s"), Errors ? TEXT("ÉCHEC d'enregistrement") : TEXT("terminé"));
	return Errors ? 1 : 0;
}
