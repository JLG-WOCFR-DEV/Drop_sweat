#include "DropSweatAsset.h"
#include "DropSweatFrost.h"
#include "DropSweatLog.h"
#include "EditorFramework/AssetImportData.h"
#include "Misc/ScopeLock.h"
#include "UObject/AssetRegistryTagsContext.h"

void UDropSweatAsset::PostInitProperties()
{
	Super::PostInitProperties();
#if WITH_EDITORONLY_DATA
	if (!HasAnyFlags(RF_ClassDefaultObject | RF_NeedLoad))
	{
		AssetImportData = NewObject<UAssetImportData>(this, TEXT("AssetImportData"));
	}
#endif
}

void UDropSweatAsset::Serialize(FArchive& Ar)
{
	Super::Serialize(Ar);
	Ar << FileData; // tableau d'octets : sérialisé d'un bloc
}

void UDropSweatAsset::PostLoad()
{
	Super::PostLoad();
	FString Error;
	if (FileData.Num() && !DecodeFileData(Error))
	{
		UE_LOG(LogDropSweat, Error, TEXT("%s : fichier .dsweat invalide (%s)"), *GetPathName(), *Error);
	}
}

bool UDropSweatAsset::SetFileData(TArray<uint8>&& Bytes, FString& OutError)
{
	FileData = MoveTemp(Bytes);
	return DecodeFileData(OutError);
}

bool UDropSweatAsset::DecodeFileData(FString& OutError)
{
	const TSharedRef<FDropSweatFile, ESPMode::ThreadSafe> File = MakeShared<FDropSweatFile, ESPMode::ThreadSafe>();
	bDecoded = FDropSweatFile::Decode(FileData, *File, OutError);
	if (!bDecoded) *File = FDropSweatFile();
	Decoded = File;
	{
		FScopeLock Lock(&FrostBaseMutex);
		FrostBaseFile = File;
		FrostBaseCache.Reset();
	}
	if (!bDecoded) return false;
	PinchLinks = UE::Tasks::Launch(TEXT("DropSweat_PinchLinks"), [File]() { return FDropSweatPinchLinks::Build(*File); });
	const FDropSweatMeta& M = File->Meta;
	LoopDuration = float(M.LoopTicks / M.TickRate);
	LoopKind = M.LoopKind;
	NumTracks = File->Tracks.Num();
	NumKeys = File->Keys.Num();
	NumArcs = File->Arcs.Num();
	MaxConcurrent = M.MaxConcurrent;
	ProxyVertices = File->NumVerts();
	ProxyTriangles = File->NumTris();
	WetMean = float(M.WetMean);
	MetersPerUV = float(M.MetersPerUV);
	UVStretch = FVector2f(File->UVStretch());
	DryTime = float(M.DryTime);
	PoseClip = M.PoseClip;
	PoseDuration = float(M.PoseDuration);
	PoseCycles = M.PoseCycles;
	UVChannel = M.UVChannel;
	return true;
}

TSharedPtr<const DropSweatFrost::FFrostBase, ESPMode::ThreadSafe> UDropSweatAsset::GetOrBuildFrostBase(const TSharedRef<const FDropSweatFile, ESPMode::ThreadSafe>& File) const
{
	if (!File->NumTris()) return nullptr;
	auto Build = [&File]() { return MakeShared<DropSweatFrost::FFrostBase, ESPMode::ThreadSafe>(DropSweatFrost::ComputeBase(File->Positions, File->Indices)); };
	{
		FScopeLock Lock(&FrostBaseMutex);
		if (FrostBaseFile == File)
		{
			if (!FrostBaseCache.IsValid()) FrostBaseCache = Build();
			return FrostBaseCache;
		}
	}
	// contenu remplacé pendant la préparation : base propre à l'appelant, sans tenir le verrou
	return Build();
}

#if WITH_EDITOR
void UDropSweatAsset::GetAssetRegistryTags(FAssetRegistryTagsContext Context) const
{
#if WITH_EDITORONLY_DATA
	if (AssetImportData)
	{
		Context.AddTag(FAssetRegistryTag(SourceFileTagName(), AssetImportData->GetSourceData().ToJson(), FAssetRegistryTag::TT_Hidden));
	}
#endif
	Super::GetAssetRegistryTags(Context);
}
#endif
