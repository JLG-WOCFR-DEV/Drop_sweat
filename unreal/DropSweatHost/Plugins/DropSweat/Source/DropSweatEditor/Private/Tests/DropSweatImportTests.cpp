// Jalon 3.2 : lecture du fichier de référence et import par la fabrique (PLAN §8.7).
#include "DropSweatAsset.h"
#include "DropSweatAssetFactory.h"
#include "DropSweatFile.h"
#include "DropSweatTestUtil.h"
#include "Dom/JsonObject.h"
#include "Engine/Texture2D.h"
#include "Misc/AutomationTest.h"
#include "Misc/FeedbackContext.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/Package.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;
	constexpr int32 GoldenWetRes = 64; // GOLDEN_WET_RES de tools/golden/dsweat.ts
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatReadGoldenTest, "DropSweat.Format.ReadGolden", TestFlags)
bool FDropSweatReadGoldenTest::RunTest(const FString& Parameters)
{
	TArray<uint8> Bytes;
	if (!TestTrue(TEXT("sphere-sweat.dsweat lu"), DropSweatTest::LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes))) return false;
	FDropSweatFile F;
	FString Error;
	if (!TestTrue(FString::Printf(TEXT("décodage (%s)"), *Error), FDropSweatFile::Decode(Bytes, F, Error))) return false;

	const FDropSweatMeta& M = F.Meta;
	TestEqual(TEXT("version"), F.Version, DropSweat::FormatVersion);
	TestEqual(TEXT("META.format"), M.Format, 1);
	TestEqual(TEXT("pistes = META.counts.tracks"), F.Tracks.Num(), M.CountTracks);
	TestEqual(TEXT("clés = META.counts.keys"), F.Keys.Num(), M.CountKeys);
	TestEqual(TEXT("arcs = META.counts.arcs"), F.Arcs.Num(), M.CountArcs);
	TestEqual(TEXT("sommets = META.mesh.nVerts"), F.NumVerts(), M.MeshVerts);
	TestEqual(TEXT("triangles = META.mesh.nTris"), F.NumTris(), M.MeshTris);
	TestEqual(TEXT("UV par coin"), F.CornerUV.Num(), F.NumTris() * 3);
	TestEqual(TEXT("loopTicks = loopDuration × tickRate"), double(M.LoopTicks), FMath::RoundToDouble(M.LoopDuration * M.TickRate));
	TestEqual(TEXT("carte d'humidité (largeur)"), F.WetMap.Width, GoldenWetRes);
	TestEqual(TEXT("carte d'humidité (hauteur)"), F.WetMap.Height, GoldenWetRes);
	TestTrue(TEXT("au moins une piste et un arc"), F.Tracks.Num() > 0 && F.Arcs.Num() > 0);

	// boîte englobante de META = celle des positions du proxy
	FBox3f Box(ForceInit);
	for (const FVector3f& P : F.Positions) Box += P;
	TestTrue(TEXT("bboxMin"), Box.Min.Equals(M.BBoxMin, 1e-6f));
	TestTrue(TEXT("bboxMax"), Box.Max.Equals(M.BBoxMax, 1e-6f));

	// fichier d'évaluation de référence : même durée de boucle
	FString EvalText;
	TestTrue(TEXT("sphere-sweat.eval.json lu"), FFileHelper::LoadFileToString(EvalText, *DropSweatTest::GoldenPath(TEXT("sphere-sweat.eval.json"))));
	TSharedPtr<FJsonObject> Eval;
	if (TestTrue(TEXT("eval.json analysé"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(EvalText), Eval) && Eval.IsValid()))
	{
		TestEqual(TEXT("loopSeconds"), Eval->GetNumberField(TEXT("loopSeconds")), M.LoopTicks / M.TickRate);
	}

	// refus des fichiers abîmés
	FDropSweatFile Bad;
	TestFalse(TEXT("fichier tronqué refusé"), FDropSweatFile::Decode(TConstArrayView<uint8>(Bytes.GetData(), Bytes.Num() - 4), Bad, Error));
	TArray<uint8> Corrupt = Bytes;
	Corrupt[0] = 'X';
	TestFalse(TEXT("signature refusée"), FDropSweatFile::Decode(Corrupt, Bad, Error));
	Corrupt = Bytes;
	Corrupt[4] = 2;
	TestFalse(TEXT("version 2 refusée"), FDropSweatFile::Decode(Corrupt, Bad, Error));

	// retrait du bloc WETM : même contenu, sans carte
	TArray<uint8> Stripped;
	if (TestTrue(TEXT("StripBlock"), FDropSweatFile::StripBlock(Bytes, "WETM", Stripped)))
	{
		FDropSweatFile S;
		TestTrue(TEXT("décodage sans WETM"), FDropSweatFile::Decode(Stripped, S, Error));
		TestEqual(TEXT("taille sans WETM"), Stripped.Num(), Bytes.Num() - (8 + 8 + GoldenWetRes * GoldenWetRes * 4));
		TestFalse(TEXT("plus de carte"), S.WetMap.IsValid());
		TestEqual(TEXT("mêmes pistes"), S.Tracks.Num(), F.Tracks.Num());
		TestEqual(TEXT("même JSON"), S.MetaJson, F.MetaJson);
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatImportFactoryTest, "DropSweat.Import.Factory", TestFlags)
bool FDropSweatImportFactoryTest::RunTest(const FString& Parameters)
{
	TArray<uint8> Bytes;
	if (!TestTrue(TEXT("sphere-sweat.dsweat lu"), DropSweatTest::LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes))) return false;
	FDropSweatFile F;
	FString Error;
	if (!TestTrue(TEXT("décodage"), FDropSweatFile::Decode(Bytes, F, Error))) return false;

	UDropSweatAssetFactory* Factory = NewObject<UDropSweatAssetFactory>();
	const uint8* Buffer = Bytes.GetData();
	UObject* Created = Factory->FactoryCreateBinary(UDropSweatAsset::StaticClass(), GetTransientPackage(), TEXT("DS_TestImport"), RF_Transient,
		nullptr, TEXT("dsweat"), Buffer, Bytes.GetData() + Bytes.Num(), GWarn);
	UDropSweatAsset* Asset = Cast<UDropSweatAsset>(Created);
	if (!TestNotNull(TEXT("asset créé"), Asset)) return false;

	TestTrue(TEXT("fichier décodé"), Asset->IsValidFile());
	TestEqual(TEXT("pistes"), Asset->NumTracks, F.Tracks.Num());
	TestEqual(TEXT("clés"), Asset->NumKeys, F.Keys.Num());
	TestEqual(TEXT("arcs"), Asset->NumArcs, F.Arcs.Num());
	TestEqual(TEXT("durée de boucle"), double(Asset->LoopDuration), F.Meta.LoopTicks / F.Meta.TickRate, 1e-6);
	TestFalse(TEXT("WETM retiré du fichier stocké"), Asset->GetFile().WetMap.IsValid());

	UTexture2D* Tex = Asset->WetTexture;
	if (TestNotNull(TEXT("texture d'humidité"), Tex))
	{
		TestEqual(TEXT("largeur"), int32(Tex->Source.GetSizeX()), GoldenWetRes);
		TestEqual(TEXT("hauteur"), int32(Tex->Source.GetSizeY()), GoldenWetRes);
		TestEqual(TEXT("format source BGRA8"), int32(Tex->Source.GetFormat()), int32(TSF_BGRA8));
		TestFalse(TEXT("sans sRGB"), bool(Tex->SRGB));
		TestEqual(TEXT("compression"), int32(Tex->CompressionSettings), int32(TC_VectorDisplacementmap));
		TestEqual(TEXT("filtrage"), int32(Tex->Filter), int32(TF_Nearest));
		TestEqual(TEXT("mips"), int32(Tex->MipGenSettings), int32(TMGS_NoMipmaps));

		// texels : RGBA du fichier = BGRA de la source, ligne 0 = ligne 0
		TArray64<uint8> Mip;
		if (TestTrue(TEXT("lecture de la source"), Tex->Source.GetMipData(Mip, 0)))
		{
			int32 Mismatch = 0, NonZero = 0;
			for (int32 I = 0; I < GoldenWetRes * GoldenWetRes; ++I)
			{
				const uint8* S = &F.WetMap.Data[I * 4];
				const uint8* D = &Mip[I * 4];
				if (D[0] != S[2] || D[1] != S[1] || D[2] != S[0] || D[3] != S[3]) ++Mismatch;
				if (S[2] || S[3]) ++NonZero;
			}
			TestEqual(TEXT("texels identiques"), Mismatch, 0);
			TestTrue(TEXT("carte non vide"), NonZero > 0);
		}
	}
	return true;
}

// Étape 4.1 : masque d'émission peint (bloc MASK, R8) écrit par le bake TypeScript, relu et importé en texture G8.
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatImportMaskTest, "DropSweat.Import.Mask", TestFlags)
bool FDropSweatImportMaskTest::RunTest(const FString& Parameters)
{
	TArray<uint8> Bytes;
	if (!TestTrue(TEXT("sphere-sweat-mask.dsweat lu"), DropSweatTest::LoadGolden(TEXT("sphere-sweat-mask.dsweat"), Bytes))) return false;
	FDropSweatFile F;
	FString Error;
	if (!TestTrue(TEXT("décodage"), FDropSweatFile::Decode(Bytes, F, Error))) return false;
	if (!TestTrue(TEXT("bloc MASK présent"), F.Mask.IsValid())) return false;
	TestEqual(TEXT("masque : largeur de WETM"), F.Mask.Width, F.WetMap.Width);
	TestEqual(TEXT("masque : hauteur de WETM"), F.Mask.Height, F.WetMap.Height);
	TestEqual(TEXT("masque : un octet par texel"), F.Mask.Data.Num(), F.Mask.Width * F.Mask.Height);
	// atlas de référence : sphère à gauche (émet en partie), sol à droite (n'émet pas)
	int64 Left = 0, Right = 0;
	for (int32 Y = 0; Y < F.Mask.Height; ++Y)
		for (int32 X = 0; X < F.Mask.Width; ++X) (X >= F.Mask.Width / 2 + 1 ? Right : Left) += F.Mask.Data[Y * F.Mask.Width + X];
	TestEqual(TEXT("sol sans émission"), Right, int64(0));
	TestTrue(TEXT("sphère en partie émettrice"), Left > 0);

	UDropSweatAssetFactory* Factory = NewObject<UDropSweatAssetFactory>();
	const uint8* Buffer = Bytes.GetData();
	UDropSweatAsset* Asset = Cast<UDropSweatAsset>(Factory->FactoryCreateBinary(UDropSweatAsset::StaticClass(), GetTransientPackage(),
		TEXT("DS_TestImportMask"), RF_Transient, nullptr, TEXT("dsweat"), Buffer, Bytes.GetData() + Bytes.Num(), GWarn));
	if (!TestNotNull(TEXT("asset créé"), Asset)) return false;
	TestTrue(TEXT("fichier décodé"), Asset->IsValidFile());
	TestFalse(TEXT("MASK retiré du fichier stocké"), Asset->GetFile().Mask.IsValid());
	TestFalse(TEXT("WETM retiré du fichier stocké"), Asset->GetFile().WetMap.IsValid());
	TestEqual(TEXT("mêmes pistes"), Asset->NumTracks, F.Tracks.Num());

	UTexture2D* Tex = Asset->MaskTexture;
	if (!TestNotNull(TEXT("texture du masque"), Tex)) return false;
	TestEqual(TEXT("largeur"), int32(Tex->Source.GetSizeX()), F.Mask.Width);
	TestEqual(TEXT("hauteur"), int32(Tex->Source.GetSizeY()), F.Mask.Height);
	TestEqual(TEXT("format source G8"), int32(Tex->Source.GetFormat()), int32(TSF_G8));
	TestFalse(TEXT("sans sRGB"), bool(Tex->SRGB));
	TestEqual(TEXT("compression"), int32(Tex->CompressionSettings), int32(TC_Grayscale));
	TestEqual(TEXT("filtrage"), int32(Tex->Filter), int32(TF_Bilinear));
	TArray64<uint8> Mip;
	if (TestTrue(TEXT("lecture de la source"), Tex->Source.GetMipData(Mip, 0)))
	{
		int32 Mismatch = 0;
		for (int32 I = 0; I < F.Mask.Data.Num(); ++I) Mismatch += Mip[I] != F.Mask.Data[I];
		TestEqual(TEXT("texels identiques (ligne 0 = ligne 0)"), Mismatch, 0);
	}

	// sans bloc MASK : pas de texture (le matériau garde son défaut plein)
	TArray<uint8> Plain;
	if (TestTrue(TEXT("StripBlock MASK"), FDropSweatFile::StripBlock(Bytes, "MASK", Plain)))
	{
		const uint8* B2 = Plain.GetData();
		UDropSweatAsset* NoMask = Cast<UDropSweatAsset>(Factory->FactoryCreateBinary(UDropSweatAsset::StaticClass(), GetTransientPackage(),
			TEXT("DS_TestImportNoMask"), RF_Transient, nullptr, TEXT("dsweat"), B2, Plain.GetData() + Plain.Num(), GWarn));
		if (TestNotNull(TEXT("asset sans masque"), NoMask)) TestNull(TEXT("pas de texture de masque"), NoMask->MaskTexture.Get());
	}
	return true;
}

#endif
