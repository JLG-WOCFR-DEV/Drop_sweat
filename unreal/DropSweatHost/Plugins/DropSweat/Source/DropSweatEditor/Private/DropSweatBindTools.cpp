#include "DropSweatBindTools.h"

#include "AssetImportTask.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "AssetToolsModule.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Materials/Material.h"
#include "Materials/MaterialInterface.h"
#include "IAssetTools.h"
#include "InterchangeGenericAnimationPipeline.h"
#include "InterchangeGenericAssetsPipeline.h"
#include "InterchangeGenericAssetsPipelineSharedSettings.h"
#include "InterchangeGenericMaterialPipeline.h"
#include "InterchangeGenericMeshPipeline.h"
#include "InterchangeManager.h"
#include "Dom/JsonObject.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Linker.h"
#include "UObject/Package.h"
#include "UObject/SavePackage.h"

DEFINE_LOG_CATEGORY_STATIC(LogDropSweatBind, Log, All);

static TArray<UObject*> ImportWith(UAssetImportTask* Task, UInterchangeGenericAssetsPipeline* Pipeline, const FString& File, const FString& Dest, const FString& Name)
{
	if (Pipeline)
	{
		UInterchangePipelineStackOverride* Override = NewObject<UInterchangePipelineStackOverride>(Task);
		Override->AddPipeline(Pipeline);
		Task->Options = Override;
	}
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

TArray<UObject*> DropSweatBind::ImportFile(const FString& File, const FString& Dest, const FString& Name, EMeshImport As)
{
	UAssetImportTask* Task = NewObject<UAssetImportTask>();
	UInterchangeGenericAssetsPipeline* Pipeline = nullptr;
	if (As != EMeshImport::Default)
	{
		// Type de maillage imposé : selon le contenu, le pipeline par défaut fait d'un glTF skinné un maillage statique
		// ou squelettique. En squelettique, la création du physics asset passe par un rendu de maillage squelettique
		// absent en commandlet (assertion SkeletalRenderGPUSkin) : coupée.
		const bool bSkeletal = As == EMeshImport::Skeletal;
		Pipeline = NewObject<UInterchangeGenericAssetsPipeline>(Task);
		Pipeline->CommonMeshesProperties->ForceAllMeshAsType = bSkeletal ? EInterchangeForceMeshType::IFMT_SkeletalMesh : EInterchangeForceMeshType::IFMT_StaticMesh;
		Pipeline->CommonMeshesProperties->bRecomputeNormals = false;
		Pipeline->MeshPipeline->bCreatePhysicsAsset = false;
		Pipeline->AnimationPipeline->bImportAnimations = bSkeletal;
	}
	return ImportWith(Task, Pipeline, File, Dest, Name);
}

UObject* DropSweatBind::ImportMudCrust(const FString& File, const FString& Dest, const FString& Name)
{
	UMaterialInterface* Material = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_MudCrust.M_DropSweat_MudCrust"));
	if (!Material) return nullptr;
	const bool bSkeletal = GltfHasSkin(File);
	UAssetImportTask* Task = NewObject<UAssetImportTask>();
	UInterchangeGenericAssetsPipeline* Pipeline = NewObject<UInterchangeGenericAssetsPipeline>(Task);
	Pipeline->CommonMeshesProperties->ForceAllMeshAsType = bSkeletal ? EInterchangeForceMeshType::IFMT_SkeletalMesh : EInterchangeForceMeshType::IFMT_StaticMesh;
	// la pente du relief est écrite dans le repère des tangentes du fichier
	Pipeline->CommonMeshesProperties->bRecomputeNormals = false;
	Pipeline->CommonMeshesProperties->bRecomputeTangents = false;
	Pipeline->MeshPipeline->bCreatePhysicsAsset = false;
	Pipeline->MeshPipeline->bBuildNanite = false;
	Pipeline->MaterialPipeline->bImportMaterials = false;
	Pipeline->AnimationPipeline->bImportAnimations = false;
	for (UObject* O : ImportWith(Task, Pipeline, File, Dest, Name))
	{
		if (UStaticMesh* Static = Cast<UStaticMesh>(O)) Static->SetMaterial(0, Material);
		else if (USkeletalMesh* Skeletal = Cast<USkeletalMesh>(O))
		{
			TArray<FSkeletalMaterial> Slots = Skeletal->GetMaterials();
			for (FSkeletalMaterial& Slot : Slots) Slot.MaterialInterface = Material;
			Skeletal->SetMaterials(Slots);
		}
		else continue;
		O->PostEditChange();
		return SaveAsset(O) ? O : nullptr;
	}
	return nullptr;
}

bool DropSweatBind::GltfHasSkin(const FString& File)
{
	TArray<uint8> Bytes;
	if (!FFileHelper::LoadFileToArray(Bytes, *File)) return false;
	FString Json;
	if (Bytes.Num() >= 20 && FMemory::Memcmp(Bytes.GetData(), "glTF", 4) == 0)
	{
		// en-tête de 12 octets, puis premier bloc : longueur, type « JSON », contenu
		const uint32 Length = *reinterpret_cast<const uint32*>(Bytes.GetData() + 12);
		if (FMemory::Memcmp(Bytes.GetData() + 16, "JSON", 4) != 0 || 20 + int64(Length) > Bytes.Num()) return false;
		FUTF8ToTCHAR Conv(reinterpret_cast<const ANSICHAR*>(Bytes.GetData() + 20), int32(Length));
		Json = FString(Conv.Length(), Conv.Get());
	}
	else
	{
		FFileHelper::BufferToString(Json, Bytes.GetData(), Bytes.Num());
	}
	TSharedPtr<FJsonObject> Root;
	if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Json), Root) || !Root) return false;
	const TArray<TSharedPtr<FJsonValue>>* Skins = nullptr;
	return Root->TryGetArrayField(TEXT("skins"), Skins) && Skins->Num() > 0;
}

bool DropSweatBind::SaveAsset(UObject* Asset)
{
	UPackage* Package = Asset->GetOutermost();
	const FString File = FPackageName::LongPackageNameToFilename(Package->GetName(), FPackageName::GetAssetPackageExtension());
	ResetLoadersForSave(Package, *File); // un paquet relu depuis le disque garde son fichier ouvert (verrou sous Windows)
	FSavePackageArgs Args;
	Args.TopLevelFlags = RF_Public | RF_Standalone;
	const bool bSaved = UPackage::SavePackage(Package, Asset, *File, Args);
	if (!bSaved) UE_LOG(LogDropSweatBind, Error, TEXT("enregistrement de %s dans %s : échec"), *Asset->GetPathName(), *File);
	return bSaved;
}

bool DropSweatBind::DisableNaniteWithoutUsage(UStaticMesh* Mesh, FString& OutNote)
{
	OutNote.Reset();
	if (!Mesh || !Mesh->IsNaniteEnabled()) return true;
	for (const FStaticMaterial& Slot : Mesh->GetStaticMaterials())
	{
		const UMaterial* Base = Slot.MaterialInterface ? Slot.MaterialInterface->GetMaterial() : nullptr;
		if (Base && !Base->GetUsageByFlag(MATUSAGE_Nanite))
		{
			OutNote = FString::Printf(TEXT("%s, %s : matériau de base %s sans usage Nanite, Nanite coupé sur le maillage"), *Mesh->GetName(),
				*Slot.MaterialSlotName.ToString(), *Base->GetPathName());
			FMeshNaniteSettings Settings = Mesh->GetNaniteSettings();
			Settings.bEnabled = false;
			Mesh->SetNaniteSettings(Settings);
			Mesh->Build(true);
			Mesh->PostEditChange();
			return SaveAsset(Mesh);
		}
	}
	return true;
}

bool DropSweatBind::SaveDropSweatAsset(UDropSweatAsset* Asset)
{
	bool bOk = SaveAsset(Asset);
	if (Asset->WetTexture) bOk &= SaveAsset(Asset->WetTexture);
	if (Asset->MaskTexture) bOk &= SaveAsset(Asset->MaskTexture);
	return bOk;
}

FString DropSweatBind::DefaultBindingPackage(const UDropSweatAsset* Asset, const FString& Folder)
{
	FString Name = Asset->GetName();
	Name = Name.StartsWith(TEXT("DS_")) ? TEXT("DSB_") + Name.RightChop(3) : TEXT("DSB_") + Name;
	const FString Dir = Folder.IsEmpty() ? FPackageName::GetLongPackagePath(Asset->GetOutermost()->GetName()) : Folder;
	return Dir / Name;
}

bool DropSweatBind::BindAndSave(UDropSweatAsset* Asset, UObject* Mesh, const FString& BindingPackage, FBindResult& Out, bool bSave)
{
	Out = FBindResult();
	if (!Asset || !Mesh)
	{
		Out.Error = FString::Printf(TEXT("boucle %s, maillage %s : l'un des deux manque"), *GetPathNameSafe(Asset), *GetPathNameSafe(Mesh));
		return false;
	}
	if (!FPackageName::IsValidLongPackageName(BindingPackage))
	{
		Out.Error = FString::Printf(TEXT("chemin de liaison invalide : %s (attendu /Game/…)"), *BindingPackage);
		return false;
	}
	const FString Name = FPackageName::GetShortName(BindingPackage);
	// Build ne touche à la liaison qu'après avoir trouvé le repère : une liaison existante reste intacte en cas d'échec,
	// et une nouvelle n'entre dans son paquet qu'en cas de succès
	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, *(BindingPackage + TEXT(".") + Name), nullptr, LOAD_NoWarn | LOAD_Quiet);
	const bool bNew = !Binding;
	if (bNew) Binding = NewObject<UDropSweatBinding>(GetTransientPackage(), NAME_None, RF_Transactional);
	else Binding->Modify();
	if (!DropSweatBindingBuilder::Build(Asset, Mesh, Binding, Out.Error, &Out.Match)) return false;
	if (bNew)
	{
		Binding->Rename(*Name, CreatePackage(*BindingPackage), REN_DontCreateRedirectors | REN_NonTransactional);
		Binding->SetFlags(RF_Public | RF_Standalone);
		FAssetRegistryModule::AssetCreated(Binding);
		Binding->MarkPackageDirty();
	}
	Out.Binding = Binding;
	Out.Summary = FString::Printf(TEXT("liaison %s : %s sur %s ; axes (%d, %d, %d), signes (%g, %g, %g), échelle %g ; résidu max %.4f mm, moyen %.4f mm ; écart d'UV %.3g ; %d candidats ex aequo ; %d os (poids du rendu sur %d sommets, de la description sur %d)"),
		*Binding->GetPathName(), *Asset->GetName(), *Mesh->GetName(), Binding->AxisMap.X, Binding->AxisMap.Y, Binding->AxisMap.Z, Binding->SignMap.X, Binding->SignMap.Y,
		Binding->SignMap.Z, Binding->Scale, Binding->MaxResidualCm * 10.0, Binding->MeanResidualCm * 10.0, Out.Match.UVMismatch, Out.Match.Ties, Binding->SkinBoneCount,
		Out.Match.RenderWeights, Out.Match.DescriptionWeights);
	if (bSave && !(SaveAsset(Binding) && SaveAsset(Asset)))
	{
		Out.Error = FString::Printf(TEXT("liaison %s construite, mais l'enregistrement a échoué (fichier verrouillé ?)"), *Binding->GetPathName());
		return false;
	}
	return true;
}
