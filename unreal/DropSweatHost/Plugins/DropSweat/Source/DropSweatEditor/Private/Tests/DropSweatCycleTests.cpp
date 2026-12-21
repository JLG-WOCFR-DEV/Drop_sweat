// Lot 6.3f : contrôles fonctionnels du composant (intensité, séchage, saut temporel, tours de boucle, changement
// d'asset) sur le contenu de démonstration, dans un monde de jeu sans rendu. Le composant est avancé par TickComponent
// (chemin synchrone, celui d'un support skinné). Les contrôles qui demandent un rendu ou une vraie boucle de jeu (dix
// chargements, destruction pendant la tâche, retour après occultation, image du support sec) sont joués par le mode de
// jeu DropSweatCycleMode (build.ps1 -Cycles). Équivalents Web : packages/three/test/cycles.test.ts.
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatFile.h"
#include "DropSweatLog.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/DirectionalLight.h"
#include "Engine/Engine.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	/** corniche sous l'orage (pluie : beaucoup d'arcs, donc d'impacts) dans un monde de jeu jetable */
	struct FLedgeScene
	{
		UWorld* World = nullptr;
		AStaticMeshActor* Actor = nullptr;
		UDropSweatComponent* Drops = nullptr;
		UDropSweatAsset* Asset = nullptr;
		UDropSweatBinding* Binding = nullptr;

		bool Init(FAutomationTestBase& Test)
		{
			Asset = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/DS_LedgeStorm.DS_LedgeStorm"));
			Binding = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"));
			UStaticMesh* Ledge = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/DropSweatDemo/ledge/StaticMeshes/SM_Ledge.SM_Ledge"));
			UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
			if (!Asset || !Asset->IsValidFile() || !Binding || !Ledge || !Host)
			{
				Test.AddError(TEXT("contenu de démonstration absent (build.ps1 -Content)"));
				return false;
			}
			World = UWorld::CreateWorld(EWorldType::Game, false);
			FWorldContext& Context = GEngine->CreateNewWorldContext(EWorldType::Game);
			Context.SetCurrentWorld(World);
			Actor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
			Actor->SetMobility(EComponentMobility::Movable);
			Actor->GetStaticMeshComponent()->SetStaticMesh(Ledge);
			Actor->GetStaticMeshComponent()->SetMaterial(0, Host);
			Drops = NewObject<UDropSweatComponent>(Actor, NAME_None);
			Drops->Asset = Asset;
			Drops->Binding = Binding;
			Drops->ForcedLod = 0; // aucune vue : niveau imposé
			Drops->SetupAttachment(Actor->GetStaticMeshComponent());
			Drops->RegisterComponent();
			return true;
		}

		~FLedgeScene()
		{
			if (Drops) Drops->DestroyComponent();
			if (World)
			{
				GEngine->DestroyWorldContext(World);
				World->DestroyWorld(false);
			}
		}

		void Tick(float Dt) const { Drops->TickComponent(Dt, LEVELTICK_All, nullptr); }
		const FDropSweatFrame& Frame() const { return Drops->GetCurrentFrame(); }
	};

	/** clé d'une goutte dans une trame : nature, identifiant, tick de piste (comme le test Web) */
	TSet<FString> FrameKeys(const FDropSweatFrame& F, TMap<FString, int32>* OutIndex = nullptr)
	{
		TSet<FString> Keys;
		for (int32 I = 0; I < F.Num; ++I)
		{
			const FString K = FString::Printf(TEXT("%d:%u:%lld"), int32(F.Kind[I]), F.Id[I], int64(FMath::RoundToDouble(F.Time[I])));
			Keys.Add(K);
			if (OutIndex) OutIndex->Add(K, I);
		}
		return Keys;
	}

	/** arcs atterris : identifiant → tick d'atterrissage dans la boucle */
	TMap<uint32, int64> LandTicks(const FDropSweatFile& File)
	{
		TMap<uint32, int64> Out;
		const int64 L = File.Meta.LoopTicks;
		for (const FDropSweatArc& A : File.Arcs)
		{
			if (A.Flags & DropSweat::ArcLanded) Out.Add(A.Id, ((int64(A.T0) + A.Duration) % L + L) % L);
		}
		return Out;
	}

	/** instances dessinées (échelle non nulle) des ISM de l'acteur, en repère local du support */
	TArray<FVector> VisibleInstances(AActor* Actor)
	{
		TArray<FVector> Out;
		TArray<UInstancedStaticMeshComponent*> Isms;
		Actor->GetComponents(Isms);
		for (UInstancedStaticMeshComponent* Ism : Isms)
		{
			for (int32 I = 0; I < Ism->GetInstanceCount(); ++I)
			{
				FTransform X;
				Ism->GetInstanceTransform(I, X, false);
				if (!X.GetScale3D().IsNearlyZero(1e-9)) Out.Add(X.GetTranslation());
			}
		}
		return Out;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatCyclesIntensityTest, "DropSweat.Cycles.Intensity", TestFlags)
bool FDropSweatCyclesIntensityTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	const double L = S.Asset->LoopDuration;
	FString Ratios;
	for (const double T : { 0.17 * L, 0.51 * L, 0.88 * L })
	{
		S.Drops->Seek(float(T));
		S.Drops->Intensity = 1.f;
		S.Drops->Refresh();
		const TSet<FString> All = FrameKeys(S.Frame());
		S.Drops->Intensity = 0.3f;
		S.Drops->Refresh();
		const TSet<FString> Part = FrameKeys(S.Frame());
		S.Drops->Intensity = 0.f;
		S.Drops->Refresh();
		TestEqual(TEXT("intensité 0 : aucune goutte"), S.Frame().Num, 0);
		TestTrue(TEXT("intensité 1 : des gouttes"), All.Num() > 0);
		int32 Outside = 0;
		for (const FString& K : Part) Outside += All.Contains(K) ? 0 : 1;
		TestEqual(TEXT("intensité 0,3 : sous-ensemble des gouttes de l'intensité 1"), Outside, 0);
		Ratios += FString::Printf(TEXT(" %.1f %%"), 100.0 * Part.Num() / FMath::Max(1, All.Num()));
	}
	// rampe de 0 à 1 par pas de 0,01 : une goutte posée entre avec un fondu d'au plus 0,01 / RankFade = 0,2
	S.Drops->Seek(float(0.51 * L));
	TSet<FString> Prev;
	double MaxTrackFade = 0;
	int32 TrackEntries = 0, ArcsFull = 0;
	for (int32 Step = 0; Step <= 100; ++Step)
	{
		S.Drops->Intensity = Step / 100.f;
		S.Drops->Refresh();
		TMap<FString, int32> Index;
		const TSet<FString> Cur = FrameKeys(S.Frame(), &Index);
		for (const TPair<FString, int32>& P : Index)
		{
			if (Prev.Contains(P.Key)) continue;
			const float Fade = S.Frame().Misc[P.Value].X;
			if (S.Frame().Kind[P.Value] == 0) { ++TrackEntries; MaxTrackFade = FMath::Max(MaxTrackFade, double(Fade)); }
			else if (Fade >= 1.f) ++ArcsFull;
		}
		Prev = Cur;
	}
	UE_LOG(LogDropSweat, Display, TEXT("Cycles.Intensity : part à 0,3 :%s ; entrées de pistes %d, fondu max %.3f ; arcs entrés sans fondu %d"), *Ratios, TrackEntries, MaxTrackFade, ArcsFull);
	TestTrue(TEXT("rampe : des gouttes posées entrent"), TrackEntries > 0);
	TestTrue(FString::Printf(TEXT("rampe : fondu d'entrée des gouttes posées ≤ 0,2 (%.3f)"), MaxTrackFade), MaxTrackFade <= 0.2 + 1e-4);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatCyclesDrynessTest, "DropSweat.Cycles.Dryness", TestFlags)
bool FDropSweatCyclesDrynessTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	S.Drops->Seek(0.4f * S.Asset->LoopDuration);
	S.Drops->Refresh();
	TestTrue(TEXT("séchage 0 : des gouttes"), S.Frame().Num > 0);
	S.Drops->Dryness = 1.f;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("séchage 1 : aucune goutte"), S.Frame().Num, 0);
	TestEqual(TEXT("séchage 1 : aucune instance dessinée"), VisibleInstances(S.Actor).Num(), 0);
	// le matériau du support multiplie humidité et buée par Intensité × (1 − Séchage) : l'image se compare en jeu
	UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(S.Actor->GetStaticMeshComponent()->GetMaterial(0));
	float Dry = -1.f;
	TestTrue(TEXT("matériau du support piloté"), Mid && Mid->GetScalarParameterValue(FName(TEXT("DropSweat_Dryness")), Dry));
	TestEqual(TEXT("paramètre DropSweat_Dryness"), Dry, 1.f);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatCyclesSeekTest, "DropSweat.Cycles.Seek", TestFlags)
bool FDropSweatCyclesSeekTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	const float L = S.Asset->LoopDuration;
	int32 Played = 0, MaxSteady = 0;
	for (int32 I = 0; I < 600; ++I)
	{
		S.Tick(1 / 60.f);
		Played += S.Frame().Impacts.Num();
		MaxSteady = FMath::Max(MaxSteady, S.Frame().Impacts.Num());
	}
	TestTrue(TEXT("lecture : des impacts"), Played > 0);
	int32 AfterSeek = 0, Next = 0;
	for (const float Target : { 0.05f * L, 0.7f * L, 0.3f * L })
	{
		S.Drops->Seek(Target);
		S.Tick(1 / 60.f);
		AfterSeek += S.Frame().Impacts.Num();
		S.Tick(1 / 60.f);
		Next = FMath::Max(Next, S.Frame().Impacts.Num());
	}
	UE_LOG(LogDropSweat, Display, TEXT("Cycles.Seek : %d impacts en 600 images (au plus %d par image) ; après trois sauts : %d, image suivante au plus %d"), Played, MaxSteady, AfterSeek, Next);
	TestEqual(TEXT("image qui suit un saut : aucun impact"), AfterSeek, 0);
	TestTrue(TEXT("image d'après : pas de rafale"), Next <= FMath::Max(MaxSteady, 2) * 2);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatCyclesLoopTest, "DropSweat.Cycles.Loop", TestFlags)
bool FDropSweatCyclesLoopTest::RunTest(const FString& Parameters)
{
	const UDropSweatAsset* Asset = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/DS_LedgeStorm.DS_LedgeStorm"));
	if (!Asset || !Asset->IsValidFile())
	{
		AddError(TEXT("contenu de démonstration absent (build.ps1 -Content)"));
		return false;
	}
	const TMap<uint32, int64> Land = LandTicks(Asset->GetFile());
	const double Rate = Asset->GetFile().Meta.TickRate;
	TestTrue(TEXT("des arcs atterrissent"), Land.Num() > 0);
	for (const TArray<float>& Steps : { TArray<float>{ 1 / 60.f }, TArray<float>{ 1 / 50.f, 1 / 70.f, 1 / 61.f, 1 / 90.f } })
	{
		FLedgeScene S;
		if (!S.Init(*this)) return false;
		// trois tours entiers entre le premier et le quatrième retour à zéro : le tour k couvre les ticks (kL, (k+1)L]
		int32 PerLap[5] = {};
		int32 Lap = 0, K = 0;
		S.Tick(Steps[0]);
		while (Lap < 4)
		{
			const float PrevTime = S.Drops->LoopTime;
			const double PrevTick = double(PrevTime) * Rate;
			S.Tick(Steps[K++ % Steps.Num()]);
			const bool bWrapped = S.Drops->LoopTime < PrevTime;
			if (bWrapped) ++Lap;
			for (const FDropSweatImpact& E : S.Frame().Impacts)
			{
				const int64* Te = Land.Find(uint32(E.Id));
				if (!Te) { AddError(FString::Printf(TEXT("impact d'un arc non atterri : %d"), E.Id)); continue; }
				const bool bBefore = bWrapped && (double(*Te) > PrevTick || *Te == 0);
				++PerLap[bBefore ? Lap - 1 : Lap];
			}
		}
		UE_LOG(LogDropSweat, Display, TEXT("Cycles.Loop : pas %s : impacts par tour %d, %d, %d (arcs atterris %d)"),
			Steps.Num() == 1 ? TEXT("60 Hz") : TEXT("50/70/61/90 Hz"), PerLap[1], PerLap[2], PerLap[3], Land.Num());
		for (int32 T = 1; T <= 3; ++T) TestEqual(FString::Printf(TEXT("tour %d : chaque arc atterri une fois"), T), PerLap[T], Land.Num());
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatCyclesSwapTest, "DropSweat.Cycles.AssetSwap", TestFlags)
bool FDropSweatCyclesSwapTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	UDropSweatBinding* CharB = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/Character/DSB_CharacterStatic.DSB_CharacterStatic"));
	if (!CharB || !CharB->Asset)
	{
		AddError(TEXT("DSB_CharacterStatic absent (build.ps1 -Content)"));
		return false;
	}
	const double LedgeContact = S.Drops->GetContactAngle();
	// toutes les instances dessinées sont des gouttes de la trame courante, à leur place
	auto Check = [&](const TCHAR* What)
	{
		const FDropSweatFrame& F = S.Frame();
		TArray<FVector> Drawn = VisibleInstances(S.Actor);
		TestEqual(FString::Printf(TEXT("%s : instances dessinées = gouttes de la trame"), What), Drawn.Num(), F.Num);
		int32 Unmatched = 0;
		const double Contact = S.Drops->GetContactAngle(), DrawnContact = S.Drops->GetDrawnCapContactAngle();
		for (int32 I = 0; I < F.Num; ++I)
		{
			const FVector P = UDropSweatComponent::ComputeDropTransform(F, I, Contact, DrawnContact).GetTranslation();
			int32 Best = INDEX_NONE;
			double BestD = 0.02; // cm : au-delà de la tolérance de réécriture des gouttes immobiles
			for (int32 J = 0; J < Drawn.Num(); ++J)
			{
				const double D = FVector::Dist(Drawn[J], P);
				if (D < BestD) { BestD = D; Best = J; }
			}
			if (Best == INDEX_NONE) ++Unmatched;
			else Drawn.RemoveAtSwap(Best);
		}
		TestEqual(FString::Printf(TEXT("%s : gouttes sans instance à leur place"), What), Unmatched, 0);
		return F.Num;
	};
	S.Drops->Seek(0.3f * S.Asset->LoopDuration);
	for (int32 I = 0; I < 60; ++I) S.Tick(1 / 60.f);
	const int32 NLedge = Check(TEXT("corniche"));
	// autre fichier et autre liaison en cours de lecture
	S.Drops->Asset = CharB->Asset;
	S.Drops->Binding = CharB;
	for (int32 I = 0; I < 30; ++I) S.Tick(1 / 60.f);
	const int32 NChar = Check(TEXT("sueur après la corniche"));
	const double CharContact = S.Drops->GetContactAngle();
	TestEqual(TEXT("calotte construite : angle de la construction"), S.Drops->GetDrawnCapContactAngle(), LedgeContact);
	// retour au premier, puis plus d'asset du tout
	S.Drops->Asset = S.Asset;
	S.Drops->Binding = S.Binding;
	for (int32 I = 0; I < 30; ++I) S.Tick(1 / 60.f);
	Check(TEXT("corniche après la sueur"));
	S.Drops->Asset = nullptr;
	S.Tick(1 / 60.f);
	TestEqual(TEXT("sans asset : aucune instance dessinée"), VisibleInstances(S.Actor).Num(), 0);
	UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(S.Actor->GetStaticMeshComponent()->GetMaterial(0));
	float HostIntensity = -1.f;
	TestTrue(TEXT("sans asset : matériau du support toujours piloté"), Mid && Mid->GetScalarParameterValue(FName(TEXT("DropSweat_Intensity")), HostIntensity));
	TestEqual(TEXT("sans asset : support sec (DropSweat_Intensity)"), HostIntensity, 0.f);
	// un asset remis : les gouttes reviennent
	S.Drops->Asset = S.Asset;
	S.Tick(1 / 60.f);
	Check(TEXT("corniche remise"));
	UE_LOG(LogDropSweat, Display, TEXT("Cycles.AssetSwap : corniche %d gouttes (contact %.1f°), sueur %d gouttes (contact %.1f°, calotte dessinée à %.1f°)"),
		NLedge, LedgeContact, NChar, CharContact, LedgeContact);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatDirectLightTest, "DropSweat.Lighting.DirectLight", TestFlags)
bool FDropSweatDirectLightTest::RunTest(const FString& Parameters)
{
	FLedgeScene S;
	if (!S.Init(*this)) return false;
	// 1. sans lumière directionnelle active : bAutoDirectLight donne 0
	S.Drops->bAutoDirectLight = true;
	S.Drops->Refresh();
	TestEqual(TEXT("sans soleil : lumière directe effective = 0"), S.Drops->GetEffectiveDirectLight(), 0.f);
	// 2. avec soleil actif : LightDirection déduite (-forward) et lumière directe = 1 (avec lissage sur 0,3 s)
	const FVector ExpectedDir = FVector(0.4, 0.5, 0.8).GetSafeNormal();
	ADirectionalLight* Sun = S.World->SpawnActor<ADirectionalLight>(FVector::ZeroVector, FRotator::ZeroRotator);
	Sun->GetLightComponent()->SetMobility(EComponentMobility::Movable);
	Sun->SetActorRotation((-ExpectedDir).Rotation()); // ADirectionalLight a -46° par défaut dans son CDO
	Sun->GetLightComponent()->SetIntensity(2.2f);
	// avancer de 1 s (4 traces + lissage exponentiel 0,3 s)
	for (int32 I = 0; I < 60; ++I) S.Tick(1 / 60.f);
	TestTrue(TEXT("soleil actif : lumière directe > 0,9"), S.Drops->GetEffectiveDirectLight() > 0.9f);
	TestTrue(TEXT("soleil actif : LightDirection alignée"), FVector::DotProduct(S.Drops->LightDirection.GetSafeNormal(), ExpectedDir) > 0.999);
	// 3. soleil éteint : décroissance lissée vers 0
	Sun->GetLightComponent()->SetIntensity(0.f);
	S.Tick(0.26f); // déclenche la trace suivante et amorce le lissage
	const float Mid = S.Drops->GetEffectiveDirectLight();
	TestTrue(TEXT("lissage 0,3 s : valeur intermédiaire après 0,26 s"), Mid > 0.1f && Mid < 0.9f);
	for (int32 I = 0; I < 120; ++I) S.Tick(1 / 60.f);
	TestTrue(TEXT("soleil éteint : lumière directe < 0,05 après 2 s"), S.Drops->GetEffectiveDirectLight() < 0.05f);
	// 4. pilotage manuel (ex. Raider) : bAutoDirectLight = false respecte DirectLight et pousse DropSweat_DirectLight
	S.Drops->bAutoDirectLight = false;
	S.Drops->DirectLight = 0.42f;
	S.Drops->Refresh();
	TestEqual(TEXT("mode manuel : GetEffectiveDirectLight = DirectLight"), S.Drops->GetEffectiveDirectLight(), 0.42f);
	TArray<UActorComponent*> Isms;
	S.Actor->GetComponents(UInstancedStaticMeshComponent::StaticClass(), Isms);
	float MatDirect = -1.f;
	for (UActorComponent* C : Isms)
	{
		if (auto* Ism = Cast<UInstancedStaticMeshComponent>(C))
		{
			if (auto* MidMat = Cast<UMaterialInstanceDynamic>(Ism->GetMaterial(0)))
			{
				MidMat->GetScalarParameterValue(FName(TEXT("DropSweat_DirectLight")), MatDirect);
				break;
			}
		}
	}
	TestEqual(TEXT("paramètre matériau DropSweat_DirectLight"), MatDirect, 0.42f);
	return true;
}

#endif
