// Bilan du 22 décembre 2026 : invariants du lecteur Unreal, chacun né d'un défaut constaté. Fichier refusé plutôt que lu
// hors bornes (docs/FORMAT.md, « Contrôles à la lecture »), lecture arrière, asset remplacé ou réimporté, suspension,
// tick espacé, givre préparé, matériaux du support, soleil porté par un composant, support à l'échelle, reprise par un abonné, dégel.
// Équivalents Web : packages/format/test/robustness.test.ts, packages/three/test/robustness.test.ts.
#include "DropSweatFile.h"
#include "DropSweatSceneUtil.h"
#include "DropSweatTestUtil.h"
#include "Components/DirectionalLightComponent.h"
#include "Engine/Texture2D.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformTime.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	using namespace DropSweatTest;
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	/** même fichier, META remplacé */
	TArray<uint8> WithMeta(TConstArrayView<uint8> Bytes, const FString& Json)
	{
		TArray<uint8> Out;
		FDropSweatFile::StripBlock(Bytes, "META", Out);
		const FTCHARToUTF8 Utf8(*Json);
		const uint32 Len = uint32(Utf8.Length());
		Out.Append(reinterpret_cast<const uint8*>("META"), 4);
		Out.Append(reinterpret_cast<const uint8*>(&Len), 4);
		Out.Append(reinterpret_cast<const uint8*>(Utf8.Get()), int32(Len));
		while (Out.Num() % 4) Out.Add(' ');
		uint32 Blocks;
		FMemory::Memcpy(&Blocks, Out.GetData() + 8, 4);
		++Blocks;
		FMemory::Memcpy(Out.GetData() + 8, &Blocks, 4);
		return Out;
	}

	/** valeur d'un nombre de META remplacée par un texte JSON quelconque */
	FString WithNumber(const FString& Json, const TCHAR* Key, const TCHAR* Value)
	{
		const FString Tag = FString::Printf(TEXT("\"%s\":"), Key);
		const int32 At = Json.Find(Tag, ESearchCase::CaseSensitive);
		if (At == INDEX_NONE) return FString();
		int32 End = At + Tag.Len();
		while (End < Json.Len() && Json[End] != TEXT(',') && Json[End] != TEXT('}')) ++End;
		return Json.Left(At + Tag.Len()) + Value + Json.Mid(End);
	}

	/** octets d'un bloc dans le fichier (INDEX_NONE s'il manque) */
	int32 BlockAt(TConstArrayView<uint8> Bytes, const ANSICHAR* Code)
	{
		for (int32 O = 12; O + 8 <= Bytes.Num();)
		{
			uint32 Len;
			FMemory::Memcpy(&Len, Bytes.GetData() + O + 4, 4);
			if (FMemory::Memcmp(Bytes.GetData() + O, Code, 4) == 0) return O + 8;
			O += 8 + int32((Len + 3) & ~3u);
		}
		return INDEX_NONE;
	}

	void SetU32(TArray<uint8>& Bytes, int32 At, uint32 V) { FMemory::Memcpy(Bytes.GetData() + At, &V, 4); }

	UMaterialInstanceDynamic* HostMid(const FLedgeScene& S)
	{
		return Cast<UMaterialInstanceDynamic>(S.Actor->GetStaticMeshComponent()->GetMaterial(0));
	}

	float HostScalar(const UMaterialInterface* M, const TCHAR* Name)
	{
		float V = -1.f;
		if (M) M->GetScalarParameterValue(FHashedMaterialParameterInfo(Name), V);
		return V;
	}

	UTexture* HostTexture(const UMaterialInterface* M, const TCHAR* Name)
	{
		UTexture* T = nullptr;
		if (M) M->GetTextureParameterValue(FHashedMaterialParameterInfo(Name), T);
		return T;
	}

	/** somme des fondus : mesure ce qui est dessiné au niveau 1 */
	double FadeSum(const FDropSweatFrame& F)
	{
		double Sum = 0;
		for (int32 I = 0; I < F.Num; ++I) Sum += F.Misc[I].X;
		return Sum;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustFormatTest, "DropSweat.Robust.Format", TestFlags)
bool FDropSweatRobustFormatTest::RunTest(const FString& Parameters)
{
	TArray<uint8> Bytes;
	if (!TestTrue(TEXT("fichier de référence lu"), LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes))) return false;
	FDropSweatFile Good;
	FString Error;
	if (!TestTrue(TEXT("fichier de référence accepté"), FDropSweatFile::Decode(Bytes, Good, Error))) return false;
	FDropSweatFile F;
	TestTrue(TEXT("META réécrit à l'identique accepté"), FDropSweatFile::Decode(WithMeta(Bytes, Good.MetaJson), F, Error));

	struct FCase { const TCHAR* Key; const TCHAR* Value; };
	for (const FCase& C : { FCase{ TEXT("loopTicks"), TEXT("0") }, FCase{ TEXT("loopTicks"), TEXT("-5") }, FCase{ TEXT("loopTicks"), TEXT("960.5") },
		FCase{ TEXT("loopTicks"), TEXT("1e300") }, FCase{ TEXT("loopTicks"), TEXT("null") }, FCase{ TEXT("loopTicks"), TEXT("1") },
		FCase{ TEXT("tickRate"), TEXT("0") }, FCase{ TEXT("tickRate"), TEXT("null") }, FCase{ TEXT("tickRate"), TEXT("-120") },
		FCase{ TEXT("loopDuration"), TEXT("0") }, FCase{ TEXT("loopDuration"), TEXT("null") } })
	{
		const FString Json = WithNumber(Good.MetaJson, C.Key, C.Value);
		if (!TestFalse(TEXT("champ de META trouvé"), Json.IsEmpty())) continue;
		TestFalse(FString::Printf(TEXT("%s = %s refusé"), C.Key, C.Value), FDropSweatFile::Decode(WithMeta(Bytes, Json), F, Error));
	}
	for (const TCHAR* Json : { TEXT("null"), TEXT("[]"), TEXT("{}"), TEXT("{") })
	{
		TestFalse(FString::Printf(TEXT("META = %s refusé"), Json), FDropSweatFile::Decode(WithMeta(Bytes, Json), F, Error));
	}

	const uint32 L = uint32(Good.Meta.LoopTicks);
	{
		TArray<uint8> Bad = Bytes;
		const int32 At = BlockAt(Bad, "TRKS");
		SetU32(Bad, At, L);
		SetU32(Bad, At + 4, L + (Good.Tracks[0].T1 - Good.Tracks[0].T0));
		TestFalse(TEXT("piste : t0 = loopTicks refusé"), FDropSweatFile::Decode(Bad, F, Error));
	}
	{
		TArray<uint8> Bad = Bytes;
		SetU32(Bad, BlockAt(Bad, "ARCS"), L);
		TestFalse(TEXT("arc : t0 = loopTicks refusé"), FDropSweatFile::Decode(Bad, F, Error));
	}
	{
		TArray<uint8> Bad = Bytes;
		SetU32(Bad, BlockAt(Bad, "ARCS") + 4, 0xFFFFFFFFu);
		TestFalse(TEXT("arc de 2³² ticks (copies démesurées) refusé"), FDropSweatFile::Decode(Bad, F, Error));
	}
	for (const uint32 Version : { 0u, 2u })
	{
		TArray<uint8> Bad = Bytes;
		SetU32(Bad, 4, Version);
		TestFalse(FString::Printf(TEXT("version %u refusée"), Version), FDropSweatFile::Decode(Bad, F, Error));
		TestTrue(TEXT("message de version"), Error.Contains(TEXT("non prise en charge")));
	}
	// NaN et infini : une position, puis chaque nombre du premier arc (u, v, décalage, vitesse, gravité)
	for (const uint32 Bits : { 0x7FC00000u, 0x7F800000u })
	{
		TArray<uint8> Bad = Bytes;
		SetU32(Bad, BlockAt(Bad, "PXPS") + 4, Bits);
		TestFalse(TEXT("position non finie refusée"), FDropSweatFile::Decode(Bad, F, Error));
		TestEqual(TEXT("message"), Error, FString(TEXT("PXPS : nombre non fini")));
		for (int32 At = 12; At < 56; At += 4)
		{
			Bad = Bytes;
			SetU32(Bad, BlockAt(Bad, "ARCS") + At, Bits);
			TestFalse(FString::Printf(TEXT("arc, octet %d non fini refusé"), At), FDropSweatFile::Decode(Bad, F, Error));
			TestEqual(TEXT("message"), Error, FString(TEXT("arc 0 : nombre non fini")));
		}
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustReverseTest, "DropSweat.Robust.Reverse", TestFlags)
bool FDropSweatRobustReverseTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	int32 Forward = 0, Backward = 0, BackMax = 0;
	for (int32 I = 0; I < 600; ++I) { S.Tick(1 / 60.f); Forward += S.Frame().Impacts.Num(); }
	S.Drops->TimeScale = -1.f;
	for (int32 I = 0; I < 600; ++I)
	{
		S.Tick(1 / 60.f);
		Backward += S.Frame().Impacts.Num();
		BackMax = FMath::Max(BackMax, S.Frame().Impacts.Num());
	}
	TestTrue(TEXT("lecture avant : des impacts"), Forward > 0);
	TestEqual(FString::Printf(TEXT("lecture arrière : aucun impact (au plus %d par image)"), BackMax), Backward, 0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustAssetTest, "DropSweat.Robust.AssetChange", TestFlags)
bool FDropSweatRobustAssetTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	TArray<uint8> Bytes;
	FDropSweatFile Good;
	FString Error;
	if (!TestTrue(TEXT("fichier de référence"), LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes) && FDropSweatFile::Decode(Bytes, Good, Error))) return false;
	S.Tick(1 / 60.f);

	// 1. autre asset, puis saut immédiat : la durée de boucle est celle du nouvel asset
	UDropSweatAsset* Other = NewObject<UDropSweatAsset>(GetTransientPackage());
	TestTrue(TEXT("asset temporaire"), Other->SetFileData(TArray<uint8>(Bytes), Error));
	const float L0 = Other->LoopDuration;
	S.Drops->Asset = Other;
	S.Drops->Binding = nullptr;
	const float Ask = FMath::Max(L0, S.Asset->LoopDuration) - 0.25f;
	S.Drops->Seek(Ask);
	TestTrue(FString::Printf(TEXT("saut après changement d'asset : %.3f s dans une boucle de %.3f s"), S.Drops->LoopTime, L0),
		FMath::Abs(S.Drops->LoopTime - float(FMath::Fmod(Ask, L0))) < 1e-3f);
	S.Tick(1 / 60.f);

	// 2. réimport sur place : même pointeur d'asset, boucle deux fois plus longue
	FString Json = WithNumber(Good.MetaJson, TEXT("loopTicks"), *FString::FromInt(Good.Meta.LoopTicks * 2));
	Json = WithNumber(Json, TEXT("loopDuration"), *FString::SanitizeFloat(Good.Meta.LoopDuration * 2));
	TestTrue(TEXT("réimport"), Other->SetFileData(WithMeta(Bytes, Json), Error));
	S.Drops->Seek(1.5f * L0);
	TestTrue(FString::Printf(TEXT("saut après réimport sur place : %.3f s au lieu de %.3f"), S.Drops->LoopTime, 1.5f * L0), FMath::Abs(S.Drops->LoopTime - 1.5f * L0) < 1e-3f);
	S.Tick(0.f);
	{
		FDropSweatEvaluator Fresh(Other->GetFile());
		FDropSweatFrame Want;
		Want.SetCapacity(4096);
		Fresh.Evaluate(S.Drops->LoopTime, 1.0, FDropSweatProxySurface(Other->GetFile()), Want);
		TestEqual(TEXT("après réimport : gouttes du nouveau fichier"), S.Frame().Num, Want.Num);
	}

	// 3. asset sans carte d'humidité : le support reprend la carte de son matériau, pas celle de l'asset précédent
	UMaterialInstanceDynamic* Mid = HostMid(S);
	if (TestNotNull(TEXT("matériau du support piloté"), Mid))
	{
		TestTrue(TEXT("corniche : une carte d'humidité"), S.Asset->WetTexture != nullptr);
		TestTrue(TEXT("asset sans carte : carte du matériau parent"), HostTexture(Mid, TEXT("DropSweat_WetMap")) == HostTexture(Mid->Parent, TEXT("DropSweat_WetMap")));
	}

	// 4. asset retiré : une dernière trame vide aux consommateurs (pont Niagara), une seule fois
	int32 Broadcasts = 0, LastNum = -1;
	const FDelegateHandle H = S.Drops->OnEvaluated.AddLambda([&](const FDropSweatFrame& Fr) { ++Broadcasts; LastNum = Fr.Num + Fr.Impacts.Num(); });
	S.Drops->Asset = nullptr;
	for (int32 I = 0; I < 5; ++I) S.Tick(1 / 60.f);
	TestEqual(TEXT("asset retiré : une trame remise"), Broadcasts, 1);
	TestEqual(TEXT("asset retiré : trame vide"), LastNum, 0);
	S.Drops->OnEvaluated.Remove(H);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustPauseTest, "DropSweat.Robust.Pause", TestFlags)
bool FDropSweatRobustPauseTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	S.Drops->bPauseWhenNotRendered = true;
	S.World->TimeSeconds = 100.0;
	S.Actor->GetStaticMeshComponent()->SetLastRenderTime(100.f);
	S.Drops->Seek(0.5f * S.Asset->LoopDuration);
	int32 N = 0;
	do S.Tick(1 / 60.f); while (S.Frame().Impacts.Num() == 0 && ++N < 600);
	if (!TestTrue(TEXT("image avec impacts avant la suspension"), S.Frame().Impacts.Num() > 0)) return false;
	const int32 Drops = S.Frame().Num;
	int32 Broadcasts = 0, Impacts = 0, LastNum = -1;
	S.Drops->OnEvaluated.AddLambda([&](const FDropSweatFrame& Fr) { ++Broadcasts; Impacts += Fr.Impacts.Num(); LastNum = Fr.Num; });
	S.World->TimeSeconds = 200.0; // support plus dessiné depuis longtemps
	for (int32 I = 0; I < 5; ++I) S.Tick(1 / 60.f);
	TestTrue(TEXT("suspendu hors champ"), S.Drops->IsPaused());
	TestEqual(TEXT("suspension : une dernière trame remise"), Broadcasts, 1);
	TestEqual(TEXT("suspension : sans impacts (le pont Niagara garderait les derniers)"), Impacts, 0);
	TestEqual(TEXT("suspension : gouttes conservées"), LastNum, Drops);
	TestEqual(TEXT("suspension : plus d'impacts dans la trame lue par le jeu"), S.Frame().Impacts.Num(), 0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustUnseenTest, "DropSweat.Robust.NeverRendered", TestFlags)
bool FDropSweatRobustUnseenTest::RunTest(const FString& Parameters)
{
	// lot 6.5c : support jamais dessiné, suspendu après 0,5 s ; à son apparition, la trame est celle d'un support toujours évalué
	FLedgeScene S, Ref;
	if (!S.Init(*this) || !Ref.Init(*this)) return false;
	S.Drops->bPauseWhenNotRendered = true;
	S.World->TimeSeconds = 100.0;
	S.Drops->Seek(1.f);
	Ref.Drops->Seek(1.f);
	int32 Evaluated = 0, Impacts = 0;
	S.Drops->OnEvaluated.AddLambda([&](const FDropSweatFrame& Fr) { Impacts += S.Drops->IsPaused() ? Fr.Impacts.Num() : 0; });
	for (int32 I = 0; I < 120; ++I)
	{
		S.Tick(1 / 60.f);
		Ref.Tick(1 / 60.f);
		Evaluated += S.Drops->IsPaused() ? 0 : 1;
	}
	TestTrue(FString::Printf(TEXT("jamais dessiné : %d images évaluées sur 120"), Evaluated), Evaluated >= 28 && Evaluated <= 31);
	TestEqual(TEXT("jamais dessiné : aucun impact une fois suspendu"), Impacts, 0);
	S.Actor->GetStaticMeshComponent()->SetLastRenderTime(100.f);
	S.Tick(1 / 60.f);
	Ref.Tick(1 / 60.f);
	TestFalse(TEXT("première apparition : reprise"), S.Drops->IsPaused());
	TestEqual(TEXT("première apparition : même horloge"), S.Drops->LoopTime, Ref.Drops->LoopTime);
	if (!TestEqual(TEXT("première apparition : mêmes gouttes"), S.Frame().Num, Ref.Frame().Num)) return false;
	double Gap = 0;
	for (int32 I = 0; I < S.Frame().Num; ++I) Gap = FMath::Max(Gap, double((FVector4f(S.Frame().PosRadius[I]) - FVector4f(Ref.Frame().PosRadius[I])).Size()));
	TestTrue(FString::Printf(TEXT("première apparition : écart %g"), Gap), Gap == 0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustTickTest, "DropSweat.Robust.TickInterval", TestFlags)
bool FDropSweatRobustTickTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	// tick espacé (0,1 s) : le lancement anticipé suit chaque image, la reprise non ; le temps doit avancer au rythme réel
	S.Drops->SetComponentTickInterval(0.1f);
	S.Drops->SetComponentTickEnabled(true);
	S.Drops->Seek(1.f);
	for (int32 K = 0; K < 10; ++K)
	{
		for (int32 I = 0; I < 6; ++I) S.Drops->KickAsync(1 / 60.f);
		S.Tick(0.1f);
	}
	TestTrue(FString::Printf(TEXT("1 s jouée par ticks de 0,1 s : boucle à %.3f s au lieu de 2"), S.Drops->LoopTime), FMath::Abs(S.Drops->LoopTime - 2.f) < 1e-2f);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustFrostTest, "DropSweat.Robust.Frost", TestFlags)
bool FDropSweatRobustFrostTest::RunTest(const FString& Parameters)
{
	{
		// orientation rafraîchie pendant une évaluation en tâche de fond : la tâche lit les seuils, elle doit être finie
		FLedgeScene S;
		if (!S.Init(*this)) return false;
		S.Drops->Frost = 0.5f;
		S.Tick(1 / 60.f);
		S.Drops->SetComponentTickEnabled(true);
		S.Drops->KickAsync(1 / 60.f);
		TestTrue(TEXT("évaluation en tâche de fond lancée"), S.Drops->IsAsyncPending());
		S.Drops->RefreshFrostOrientation();
		TestFalse(TEXT("RefreshFrostOrientation termine la tâche en cours"), S.Drops->IsAsyncPending());
	}
	{
		// préparation demandée au démarrage : gardée jusqu'au premier givre
		FLedgeScene S;
		if (!S.Init(*this)) return false;
		S.Drops->bPrewarmFrost = true;
		S.Drops->BeginPlay();
		const double T0 = FPlatformTime::Seconds();
		while (!S.Drops->IsFrostPrepared() && FPlatformTime::Seconds() - T0 < 10.0) FPlatformProcess::Sleep(0.005f);
		TestTrue(TEXT("bPrewarmFrost : givre prêt après BeginPlay"), S.Drops->IsFrostPrepared());
	}
	// support en miroir ou à l'échelle inégale : une face givre selon sa normale dans le monde
	const FDropSweatSpace Space;
	const FVector Faces[] = { FVector(0, 0, 1), FVector(0.6, 0, 0.8), FVector(0, -0.8, 0.6), FVector(0.36, 0.48, -0.8) };
	for (const FVector& Scale : { FVector(1, 1, 1), FVector(1, 1, -1), FVector(-3, 1, 0.5) })
	{
		const FTransform T(FRotator(15, 40, -25), FVector(1, 2, 3), Scale);
		const FVector Up = UDropSweatComponent::FrostUpInFileSpace(T, Space);
		for (const FVector& N : Faces)
		{
			const double World = T.TransformVectorNoScale(N / Scale).Z;
			const double File = FVector::DotProduct(N, Up);
			// même signe : une face tournée vers le ciel l'est aussi pour le calcul des seuils
			TestTrue(FString::Printf(TEXT("%s : face %s (%.3f, %.3f)"), *Scale.ToCompactString(), *N.ToCompactString(), World, File), World * File >= 0);
		}
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustReentryTest, "DropSweat.Robust.Reentry", TestFlags)
bool FDropSweatRobustReentryTest::RunTest(const FString& Parameters)
{
	// lot 6.9b : un abonné d'OnEvaluated commande le composant pendant la diffusion
	constexpr float Dt = 1 / 60.f;
	// gouttes de la trame sans instance à leur place, plus instances en trop (gouttes disparues restées à l'écran)
	auto Wrong = [](const FLedgeScene& S)
	{
		const FDropSweatFrame& F = S.Frame();
		const TArray<FVector> Seen = VisibleInstances(S.Actor);
		int32 Missing = 0;
		for (int32 I = 0; I < F.Num; ++I)
		{
			const FVector P = UDropSweatComponent::ComputeDropTransform(F, I, 70.0, 70.0).GetTranslation();
			Missing += Seen.ContainsByPredicate([&](const FVector& Q) { return FVector::DistSquared(P, Q) < 1e-4; }) ? 0 : 1;
		}
		return Missing + FMath::Abs(Seen.Num() - F.Num);
	};
	constexpr int32 MaxCalls = 50; // garde du test : sans correction, la relance est sans fin

	// 1. Seek puis Refresh à chaque diffusion, évaluation en tâche de fond conclue par Seek, par Refresh ou par le tick
	for (int32 How = 0; How < 3; ++How)
	{
		FLedgeScene S;
		if (!S.Init(*this)) return false;
		S.Drops->SetComponentTickEnabled(true);
		S.Drops->Seek(2.f);
		S.Tick(Dt);
		int32 Calls = 0;
		S.Drops->OnEvaluated.AddLambda([&](const FDropSweatFrame&)
		{
			if (++Calls > MaxCalls) return;
			S.Drops->Seek(1.f);
			S.Drops->SyncToClipTime(0.f);
			S.Drops->Refresh();
		});
		S.Drops->KickAsync(Dt);
		if (!TestTrue(TEXT("évaluation en tâche de fond lancée"), S.Drops->IsAsyncPending())) return false;
		if (How == 0) S.Drops->Seek(3.f);
		else if (How == 1) S.Drops->Refresh();
		else S.Tick(Dt);
		// une diffusion, plus une pour la demande de l'abonné (Refresh en ajoute deux : la sienne et la demande qui suit)
		TestTrue(FString::Printf(TEXT("reprise %d : %d diffusions"), How, Calls), Calls <= (How == 1 ? 4 : 2));
		TestEqual(FString::Printf(TEXT("reprise %d : instant demandé"), How), S.Drops->LoopTime, How == 0 ? 3.f : 1.f);
		if (How) TestEqual(FString::Printf(TEXT("reprise %d : instances fausses"), How), Wrong(S), 0);
	}

	// 2. Refresh demandé à chaque tick : les instances restent celles de la trame, en tâche de fond comme sur place
	for (const bool bAsync : { true, false })
	{
		FLedgeScene S;
		if (!S.Init(*this)) return false;
		S.Drops->SetComponentTickEnabled(true);
		S.Drops->Seek(1.f);
		S.Tick(Dt);
		bool bInside = false;
		S.Drops->OnEvaluated.AddLambda([&](const FDropSweatFrame&)
		{
			if (bInside) return;
			TGuardValue<bool> Guard(bInside, true);
			S.Drops->Refresh();
		});
		int32 Worst = 0;
		for (int32 I = 0; I < 120; ++I)
		{
			if (bAsync) S.Drops->KickAsync(Dt);
			S.Tick(Dt);
			Worst = FMath::Max(Worst, Wrong(S));
		}
		TestEqual(FString::Printf(TEXT("Refresh pendant la diffusion (%s) : instances fausses au pire"), bAsync ? TEXT("tâche de fond") : TEXT("sur place")), Worst, 0);
	}

	// 3. l'abonné détruit le composant : aucun ISM recréé, support sec
	for (int32 How = 0; How < 4; ++How)
	{
		FLedgeScene S;
		if (!S.Init(*this)) return false;
		S.Drops->SetComponentTickEnabled(true);
		S.Drops->Seek(2.f);
		S.Tick(Dt);
		UMaterialInstanceDynamic* Mid = HostMid(S);
		TestTrue(TEXT("support mouillé avant la destruction"), HostScalar(Mid, TEXT("DropSweat_Intensity")) > 0.f);
		int32 Calls = 0;
		S.Drops->OnEvaluated.AddLambda([&](const FDropSweatFrame&)
		{
			if (++Calls > 1) return;
			S.Drops->Refresh();
			S.Drops->DestroyComponent();
		});
		if (How < 2) S.Drops->KickAsync(Dt);
		if (How % 2) S.Drops->Refresh();
		else S.Tick(Dt);
		TArray<UInstancedStaticMeshComponent*> Isms;
		S.Actor->GetComponents(Isms);
		TestEqual(FString::Printf(TEXT("destruction %d : ISM restants"), How), Isms.Num(), 0);
		TestEqual(FString::Printf(TEXT("destruction %d : support sec"), How), HostScalar(Mid, TEXT("DropSweat_Intensity")), 0.f);
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustThawTest, "DropSweat.Robust.ThawSlots", TestFlags)
bool FDropSweatRobustThawTest::RunTest(const FString& Parameters)
{
	// lot 6.9b : au dégel, une goutte et sa copie gelée sont dessinées ensemble. Boucle arrêtée, rien ne se déplace : une
	// pose précédente éloignée de la pose courante est un faux vecteur de mouvement.
	constexpr float Dt = 1 / 60.f;
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	S.Drops->Seek(1.f);
	S.Drops->Frost = 0.6f;
	for (int32 I = 0; I < 120; ++I) S.Tick(Dt); // les pistes s'éloignent sous leur copie gelée
	S.Drops->bAutoPlay = false;
	S.Tick(Dt);
	S.Drops->Frost = 0.f;
	int32 Thawing = 0, Twins = 0, Jumps = 0;
	double Worst = 0;
	for (int32 I = 0; I < 30; ++I)
	{
		S.Tick(Dt);
		Thawing = FMath::Max(Thawing, S.Drops->GetThawingCount());
		TSet<int32> Seen;
		for (int32 K = 0; K < S.Frame().Num; ++K)
		{
			bool bTwin = false;
			Seen.Add(S.Frame().Source[K], &bTwin);
			Twins += bTwin ? 1 : 0;
		}
		TArray<UInstancedStaticMeshComponent*> Isms;
		S.Actor->GetComponents(Isms);
		for (const UInstancedStaticMeshComponent* Ism : Isms)
		{
			for (int32 K = 0; K < Ism->GetInstanceCount(); ++K)
			{
				FTransform X;
				Ism->GetInstanceTransform(K, X, false);
				const double Gap = FVector::Dist(X.GetTranslation(), Ism->PerInstancePrevTransform[K].GetOrigin());
				Worst = FMath::Max(Worst, Gap);
				Jumps += Gap > 0.1 ? 1 : 0; // la copie et sa piste sont à 0,4 cm au moins
			}
		}
	}
	TestTrue(FString::Printf(TEXT("copies en dégel : %d"), Thawing), Thawing > 0);
	TestEqual(TEXT("identités en double dans une trame"), Twins, 0);
	TestEqual(FString::Printf(TEXT("instances qui sautent (au pire %.3f cm)"), Worst), Jumps, 0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustHostTest, "DropSweat.Robust.HostMaterial", TestFlags)
bool FDropSweatRobustHostTest::RunTest(const FString& Parameters)
{
	const TCHAR* IntensityName = TEXT("DropSweat_Intensity");
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	UStaticMeshComponent* Mesh = S.Actor->GetStaticMeshComponent();
	S.Drops->Frost = 0.6f;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("support mouillé"), HostScalar(HostMid(S), IntensityName), 1.f);

	// matériau remplacé par le jeu en cours de lecture : le nouveau est piloté à son tour
	UMaterialInterface* Parent = HostMid(S) ? HostMid(S)->Parent.Get() : nullptr;
	UMaterialInstanceDynamic* Fresh = UMaterialInstanceDynamic::Create(Parent, S.Actor);
	Mesh->SetMaterial(0, Fresh);
	S.Drops->Intensity = 0.4f;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("matériau remplacé : piloté"), HostScalar(Mesh->GetMaterial(0), IntensityName), 0.4f);

	// autre cible : l'ancienne sèche
	AStaticMeshActor* Second = S.World->SpawnActor<AStaticMeshActor>(FVector(500, 0, 0), FRotator::ZeroRotator);
	Second->SetMobility(EComponentMobility::Movable);
	Second->GetStaticMeshComponent()->SetStaticMesh(Mesh->GetStaticMesh());
	Second->GetStaticMeshComponent()->SetMaterial(0, Parent);
	S.Drops->TargetMesh.OtherActor = Second;
	S.Drops->TargetMesh.ComponentProperty = NAME_None;
	S.Tick(1 / 60.f);
	if (TestTrue(TEXT("cible changée"), S.Drops->GetTargetMeshComponent() == Second->GetStaticMeshComponent()))
	{
		TestEqual(TEXT("cible changée : nouvelle cible mouillée"), HostScalar(Second->GetStaticMeshComponent()->GetMaterial(0), IntensityName), 0.4f);
		TestEqual(TEXT("cible changée : ancienne cible sèche"), HostScalar(Mesh->GetMaterial(0), IntensityName), 0.f);
	}

	// composant détruit : le support ne reste ni mouillé ni givré
	S.Drops->DestroyComponent();
	S.Drops = nullptr;
	const UMaterialInterface* Left = Second->GetStaticMeshComponent()->GetMaterial(0);
	TestEqual(TEXT("composant détruit : support sec"), HostScalar(Left, IntensityName), 0.f);
	TestEqual(TEXT("composant détruit : support sans givre"), HostScalar(Left, TEXT("DropSweat_Frost")), 0.f);
	return true;
}

// lot 6.4b : carte gardée au niveau 2, plancher de l'eau absorbée
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatFarWetnessTest, "DropSweat.Robust.FarWetness", TestFlags)
bool FDropSweatFarWetnessTest::RunTest(const FString& Parameters)
{
	const TCHAR* Override = TEXT("DropSweat_WetOverride");
	const TCHAR* Floor = TEXT("DropSweat_AbsorbMin");
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	S.Drops->ForcedLod = 2;
	S.Tick(1 / 60.f);
	const float Mean = float(S.Drops->Asset->GetFile().Meta.WetMean);
	TestEqual(TEXT("niveau 2 : humidité moyenne par défaut"), HostScalar(HostMid(S), Override), Mean);
	S.Drops->bWetMapAtLod2 = true;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("niveau 2, carte gardée : pas d'humidité imposée"), HostScalar(HostMid(S), Override), -1.f);
	TestEqual(TEXT("niveau 2, carte gardée : la carte suit la boucle"), HostScalar(HostMid(S), TEXT("DropSweat_LoopTime")), S.Drops->LoopTime);
	TestEqual(TEXT("niveau 2, carte gardée : aucune goutte"), S.Drops->GetCurrentFrame().Num, 0);

	// plancher : le plus grand du composant et du matériau, réglages du support laissés au matériau
	TestEqual(TEXT("plancher nul par défaut"), HostScalar(HostMid(S), Floor), 0.f);
	S.Drops->AbsorbMin = 0.6f;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("plancher du composant"), HostScalar(HostMid(S), Floor), 0.6f);
	S.Drops->AbsorbMin = 3.f;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("plancher borné à 1"), HostScalar(HostMid(S), Floor), 1.f);
	TestEqual(TEXT("fonction d'humidité : absorption d'une seule horloge par défaut"), HostScalar(HostMid(S), TEXT("DropSweat_Absorb")), 1.f);
	TestEqual(TEXT("fonction d'humidité : vernis du film par défaut"), HostScalar(HostMid(S), TEXT("DropSweat_FilmCoat")), 0.4f);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustSunTest, "DropSweat.Robust.SunComponent", TestFlags)
bool FDropSweatRobustSunTest::RunTest(const FString& Parameters)
{
	// soleil porté par un acteur quelconque (Blueprint SunSky du moteur) et non par ADirectionalLight
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	const FVector Dir = FVector(0.4, 0.5, 0.8).GetSafeNormal();
	AActor* Sky = S.World->SpawnActor<AActor>();
	UDirectionalLightComponent* Sun = NewObject<UDirectionalLightComponent>(Sky);
	Sky->SetRootComponent(Sun);
	Sun->SetMobility(EComponentMobility::Movable);
	Sun->RegisterComponent();
	Sun->SetIntensity(3.f);
	Sun->SetWorldRotation((-Dir).Rotation());
	S.Drops->Refresh();
	TestEqual(TEXT("soleil d'un composant : lumière directe"), S.Drops->GetEffectiveDirectLight(), 1.f);
	TestTrue(TEXT("soleil d'un composant : direction"), FVector::DotProduct(S.Drops->LightDirection.GetSafeNormal(), Dir) > 0.999);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatRobustScaleTest, "DropSweat.Robust.HostScale", TestFlags)
bool FDropSweatRobustScaleTest::RunTest(const FString& Parameters)
{
	// support et distance multipliés par le même facteur : même image, donc mêmes gouttes au niveau 1
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	UStaticMeshComponent* Mesh = S.Actor->GetStaticMeshComponent();
	S.Drops->ForcedLod = 1;
	S.Drops->bAutoPlay = false;
	S.Drops->Seek(0.5f * S.Asset->LoopDuration);
	double Sum[2] = {};
	int32 Num[2] = {};
	int32 K = 0;
	for (const double Scale : { 1.0, 5.0 })
	{
		S.Actor->SetActorScale3D(FVector(Scale));
		Mesh->UpdateBounds();
		S.World->ViewLocationsRenderedLastFrame = { Mesh->Bounds.Origin + FVector(Mesh->Bounds.SphereRadius + 150.0 * Scale, 0, 0) };
		S.Tick(1 / 60.f);
		Num[K] = S.Frame().Num;
		Sum[K++] = FadeSum(S.Frame());
	}
	TestTrue(TEXT("niveau 1 : des gouttes, fondues en partie"), Num[0] > 0);
	TestTrue(FString::Printf(TEXT("support × 5 vu de 5 fois plus loin : fondu total %.2f au lieu de %.2f"), Sum[1], Sum[0]), FMath::Abs(Sum[1] - Sum[0]) < 1e-2 * FMath::Max(1.0, Sum[0]));
	return true;
}

#endif
