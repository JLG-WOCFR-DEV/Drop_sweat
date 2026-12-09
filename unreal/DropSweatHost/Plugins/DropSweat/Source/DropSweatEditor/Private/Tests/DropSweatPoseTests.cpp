// Étape 4.2 : support animé pendant le bake (META.pose). Calage du clip sur la boucle, mêmes valeurs que le test
// Three.js (packages/three/test/player.test.ts) et que packages/format/src/pose.ts.
#include "DropSweatComponent.h"
#include "DropSweatFile.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatPoseClockTest, "DropSweat.Pose.Clock", TestFlags)
bool FDropSweatPoseClockTest::RunTest(const FString& Parameters)
{
	// 1. META : bloc pose lu ; absent ou incohérent = support immobile
	const FString Base = TEXT("{\"format\":1,\"tickRate\":120,\"loopDuration\":5,\"loopTicks\":600,\"forcingPeriod\":600,\"keyRate\":30");
	FDropSweatMeta M;
	FString Error;
	TestTrue(TEXT("META avec pose"), FDropSweatFile::ParseMeta(Base + TEXT(",\"pose\":{\"clip\":\"sway\",\"duration\":1,\"cycles\":5}}"), M, Error));
	TestEqual(TEXT("clip"), M.PoseClip, FString(TEXT("sway")));
	TestEqual(TEXT("durée"), M.PoseDuration, 1.0);
	TestEqual(TEXT("cycles"), M.PoseCycles, 5);
	FDropSweatMeta Still;
	TestTrue(TEXT("META sans pose"), FDropSweatFile::ParseMeta(Base + TEXT("}"), Still, Error));
	TestEqual(TEXT("sans pose : cycles 0"), Still.PoseCycles, 0);
	FDropSweatMeta Bad;
	TestTrue(TEXT("META à pose de durée nulle"), FDropSweatFile::ParseMeta(Base + TEXT(",\"pose\":{\"clip\":\"x\",\"duration\":0,\"cycles\":3}}"), Bad, Error));
	TestEqual(TEXT("durée nulle : support immobile"), Bad.PoseCycles, 0);

	// 2. boucle de 5 s, clip de 1 s joué 5 fois par période : instant du clip, puis suivi de l'horloge d'animation
	auto Clip = [](double Tau) { return UDropSweatComponent::ClipTimeAt(Tau, 1.0, 5, 5.0); };
	auto Follow = [](double ClipT, double Prev) { return UDropSweatComponent::LoopTimeFromClip(ClipT, Prev, 1.0, 5, 5.0, 5.0); };
	TestNearlyEqual(TEXT("τ 2,25 → clip 0,25"), Clip(2.25), 0.25, 1e-12);
	TestNearlyEqual(TEXT("clip 0,1 après τ 2,9 → 3,1"), Follow(0.1, 2.9), 3.1, 1e-12);
	TestNearlyEqual(TEXT("clip 0,95 après τ 3,1 → 2,95 (copie la plus proche, en arrière)"), Follow(0.95, 3.1), 2.95, 1e-12);
	TestNearlyEqual(TEXT("retour de boucle : clip 0,05 après τ 4,95 → 0,05"), Follow(0.05, 4.95), 0.05, 1e-12);
	// clip de 0,7 s calé sur une période de 2 s (3 lectures, temps étiré) ; boucle de 2 périodes (cycle 2)
	for (double Tau = 0.0; Tau < 4.0; Tau += 0.137)
	{
		const double C = UDropSweatComponent::ClipTimeAt(Tau, 0.7, 3, 2.0);
		TestTrue(TEXT("clip dans [0, durée)"), C >= 0.0 && C < 0.7);
		TestNearlyEqual(TEXT("aller-retour τ → clip → τ"), UDropSweatComponent::LoopTimeFromClip(C, Tau, 0.7, 3, 2.0, 4.0), Tau, 1e-9);
	}
	TestEqual(TEXT("sans clip : -1"), UDropSweatComponent::ClipTimeAt(1.0, 0.0, 0, 5.0), -1.0);
	TestEqual(TEXT("sans clip : temps inchangé"), UDropSweatComponent::LoopTimeFromClip(0.3, 1.7, 0.0, 0, 5.0, 5.0), 1.7);
	return true;
}

#endif
