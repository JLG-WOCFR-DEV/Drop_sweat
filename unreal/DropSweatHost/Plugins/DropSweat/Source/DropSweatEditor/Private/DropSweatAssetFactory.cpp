#include "DropSweatAssetFactory.h"
#include "DropSweatAsset.h"
#include "DropSweatFile.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "EditorFramework/AssetImportData.h"
#include "Editor.h"
#include "Engine/Texture2D.h"
#include "Misc/FeedbackContext.h"
#include "Misc/PackageName.h"
#include "Subsystems/ImportSubsystem.h"
#include "UObject/Package.h"

UDropSweatAssetFactory::UDropSweatAssetFactory()
{
	SupportedClass = UDropSweatAsset::StaticClass();
	bCreateNew = false;
	bEditorImport = true;
	bText = false;
	Formats.Add(TEXT("dsweat;Boucle de gouttes Drop Sweat"));
}

UTexture2D* UDropSweatAssetFactory::CreateWetTexture(UObject* Outer, FName Name, EObjectFlags Flags, const FDropSweatImage& Image)
{
	if (!Image.IsValid()) return nullptr;
	UTexture2D* Tex = NewObject<UTexture2D>(Outer, Name, Flags);
	FillWetTexture(Tex, Image);
	return Tex;
}

void UDropSweatAssetFactory::FillWetTexture(UTexture2D* Tex, const FDropSweatImage& Image)
{
	TArray<uint8> Bgra;
	Bgra.SetNumUninitialized(Image.Data.Num());
	for (int32 I = 0; I + 3 < Image.Data.Num(); I += 4)
	{
		Bgra[I] = Image.Data[I + 2];
		Bgra[I + 1] = Image.Data[I + 1];
		Bgra[I + 2] = Image.Data[I];
		Bgra[I + 3] = Image.Data[I + 3];
	}
	Tex->PreEditChange(nullptr);
	Tex->Source.Init(Image.Width, Image.Height, 1, 1, TSF_BGRA8, Bgra.GetData());
	Tex->SRGB = false;
	Tex->CompressionSettings = TC_VectorDisplacementmap;
	Tex->MipGenSettings = TMGS_NoMipmaps;
	Tex->Filter = TF_Nearest;
	Tex->AddressX = TA_Clamp;
	Tex->AddressY = TA_Clamp;
	Tex->PostEditChange();
}

UTexture2D* UDropSweatAssetFactory::CreateMaskTexture(UObject* Outer, FName Name, EObjectFlags Flags, const FDropSweatImage& Image)
{
	if (!Image.IsValid()) return nullptr;
	UTexture2D* Tex = NewObject<UTexture2D>(Outer, Name, Flags);
	FillMaskTexture(Tex, Image);
	return Tex;
}

void UDropSweatAssetFactory::FillMaskTexture(UTexture2D* Tex, const FDropSweatImage& Image)
{
	Tex->PreEditChange(nullptr);
	Tex->Source.Init(Image.Width, Image.Height, 1, 1, TSF_G8, Image.Data.GetData());
	Tex->SRGB = false;
	Tex->CompressionSettings = TC_Grayscale;
	Tex->MipGenSettings = TMGS_NoMipmaps;
	Tex->Filter = TF_Bilinear;
	Tex->AddressX = TA_Clamp;
	Tex->AddressY = TA_Clamp;
	Tex->PostEditChange();
}

UObject* UDropSweatAssetFactory::FactoryCreateBinary(UClass* InClass, UObject* InParent, FName InName, EObjectFlags Flags, UObject* Context,
	const TCHAR* Type, const uint8*& Buffer, const uint8* BufferEnd, FFeedbackContext* Warn)
{
	UImportSubsystem* Import = GEditor ? GEditor->GetEditorSubsystem<UImportSubsystem>() : nullptr;
	if (Import) Import->BroadcastAssetPreImport(this, InClass, InParent, InName, Type);

	const TConstArrayView<uint8> Bytes(Buffer, int32(BufferEnd - Buffer));
	FDropSweatFile File;
	FString Error;
	if (!FDropSweatFile::Decode(Bytes, File, Error))
	{
		Warn->Logf(ELogVerbosity::Error, TEXT("Import .dsweat : %s"), *Error);
		if (Import) Import->BroadcastAssetPostImport(this, nullptr);
		return nullptr;
	}

	UDropSweatAsset* Asset = NewObject<UDropSweatAsset>(InParent, InClass, InName, Flags);
	// carte d'humidité et masque portés par des textures : retirés du fichier stocké
	TArray<uint8> NoWet, Stored;
	FDropSweatFile::StripBlock(Bytes, "WETM", NoWet);
	FDropSweatFile::StripBlock(NoWet, "MASK", Stored);
	if (!Asset->SetFileData(MoveTemp(Stored), Error))
	{
		Warn->Logf(ELogVerbosity::Error, TEXT("Import .dsweat : %s"), *Error);
		if (Import) Import->BroadcastAssetPostImport(this, nullptr);
		return nullptr;
	}

	// textures dans leur propre paquet, à côté de l'asset (dans le paquet transitoire pour un import de test)
	auto TexturePackage = [&](const FName TexName) -> UObject*
	{
		if (InParent == GetTransientPackage()) return InParent;
		return CreatePackage(*(FPackageName::GetLongPackagePath(InParent->GetOutermost()->GetName()) / TexName.ToString()));
	};
	auto Register = [](UTexture2D* Tex)
	{
		if (!Tex || Tex->GetOutermost() == GetTransientPackage()) return;
		FAssetRegistryModule::AssetCreated(Tex);
		Tex->MarkPackageDirty();
	};
	if (File.WetMap.IsValid())
	{
		const FName TexName(*(InName.ToString() + TEXT("_Wet")));
		Asset->WetTexture = CreateWetTexture(TexturePackage(TexName), TexName, Flags | RF_Public | RF_Standalone, File.WetMap);
		Register(Asset->WetTexture);
	}
	if (File.Mask.IsValid())
	{
		const FName TexName(*(InName.ToString() + TEXT("_Mask")));
		Asset->MaskTexture = CreateMaskTexture(TexturePackage(TexName), TexName, Flags | RF_Public | RF_Standalone, File.Mask);
		Register(Asset->MaskTexture);
	}

	if (Asset->AssetImportData) Asset->AssetImportData->Update(CurrentFilename);
	if (Import) Import->BroadcastAssetPostImport(this, Asset);
	return Asset;
}
