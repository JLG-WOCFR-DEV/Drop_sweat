#include "DropSweatAsset.h"
#include "DropSweatLog.h"
#include "EditorFramework/AssetImportData.h"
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
	bDecoded = FDropSweatFile::Decode(FileData, Decoded, OutError);
	if (!bDecoded)
	{
		Decoded = FDropSweatFile();
		return false;
	}
	const FDropSweatMeta& M = Decoded.Meta;
	LoopDuration = float(M.LoopTicks / M.TickRate);
	LoopKind = M.LoopKind;
	NumTracks = Decoded.Tracks.Num();
	NumKeys = Decoded.Keys.Num();
	NumArcs = Decoded.Arcs.Num();
	MaxConcurrent = M.MaxConcurrent;
	ProxyVertices = Decoded.NumVerts();
	ProxyTriangles = Decoded.NumTris();
	WetMean = float(M.WetMean);
	MetersPerUV = float(M.MetersPerUV);
	DryTime = float(M.DryTime);
	PoseClip = M.PoseClip;
	PoseDuration = float(M.PoseDuration);
	PoseCycles = M.PoseCycles;
	UVChannel = M.UVChannel;
	return true;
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
