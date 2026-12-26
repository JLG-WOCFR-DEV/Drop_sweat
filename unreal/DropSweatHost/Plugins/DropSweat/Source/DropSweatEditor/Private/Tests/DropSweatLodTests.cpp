// Jalon 3.8 : niveaux de détail du composant (PLAN §5.5, mêmes règles que DropSweatPlayer côté Three.js).
#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatSceneUtil.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatLodTest, "DropSweat.Lod", TestFlags)
bool FDropSweatLodTest::RunTest(const FString& Parameters)
{
	// 1. sélection : seuils 4 et 0,5 px/mm, marge 0,15 (défauts du composant et du lecteur Three.js)
	auto Next = [](double Px, int32 Current) { return UDropSweatComponent::SelectLod(Px, Current, 4.0, 0.5, 0.15); };
	TestEqual(TEXT("0 reste 0 au-dessus du seuil"), Next(5.0, 0), 0);
	TestEqual(TEXT("0 → 1 sous 4"), Next(3.9, 0), 1);
	TestEqual(TEXT("1 reste 1 sous 4 × 1,15"), Next(4.5, 1), 1);
	TestEqual(TEXT("1 → 0 à 4 × 1,15"), Next(4.6, 1), 0);
	TestEqual(TEXT("1 → 2 sous 0,5"), Next(0.49, 1), 2);
	TestEqual(TEXT("0 → 2 d'un coup sous 0,5"), Next(0.3, 0), 2);
	TestEqual(TEXT("2 reste 2 sous 0,5 × 1,15"), Next(0.55, 2), 2);
	TestEqual(TEXT("2 → 1 à 0,6"), Next(0.6, 2), 1);
	TestEqual(TEXT("2 → 0 au-dessus de 4,6"), Next(5.0, 2), 0);
	TestEqual(TEXT("niveau courant hors bornes ramené"), Next(5.0, 7), 0);

	// 2. fondu par taille : diamètre à l'écran 2 r × px/cm, smoothstep(min, 2 min), gouttes éteintes retirées
	FDropSweatFrame F;
	F.SetCapacity(8);
	F.Num = 4;
	const float Radii[] = { 0.05f, 0.1125f, 0.2f, 0.5f }; // cm ; à 10 px/cm : 1, 2,25, 4 et 10 px de diamètre
	for (int32 I = 0; I < F.Num; ++I)
	{
		F.PosRadius[I] = FVector4f(float(I), 0.f, 0.f, Radii[I]);
		F.NormalStretch[I] = FVector4f(0.f, 0.f, 1.f, 1.f);
		F.DirPend[I] = FVector4f(1.f, 0.f, 0.f, 0.f);
		F.Misc[I] = FVector4f(I == 3 ? 0.5f : 1.f, 0.f, 0.f, 0.f);
		F.Id[I] = 100 + I;
		F.Kind[I] = uint8(I == 2);
		F.Time[I] = I;
	}
	UDropSweatComponent::FadeBySize(F, 10.0, 1.5);
	if (TestEqual(TEXT("fondu : la goutte de 1 px (< 1,5) sort de la trame"), F.Num, 3))
	{
		// 2,25 px : x = (2,25 − 1,5) / 1,5 = 0,5, smoothstep = 0,5
		TestEqual(TEXT("fondu : ordre conservé (identifiants)"), F.Id[0] + F.Id[1] * 1000 + F.Id[2] * 1000000, 101u + 102u * 1000u + 103u * 1000000u);
		TestTrue(FString::Printf(TEXT("fondu : 2,25 px → 0,5 (%.4f)"), F.Misc[0].X), FMath::Abs(F.Misc[0].X - 0.5f) < 1e-6f);
		TestTrue(TEXT("fondu : 4 px (≥ 3) intact"), F.Misc[1].X == 1.f && F.Kind[1] == 1 && F.Time[1] == 2.0);
		TestTrue(TEXT("fondu : fondu d'origine conservé au-delà de 2 min"), F.Misc[2].X == 0.5f && F.PosRadius[2].X == 3.f);
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatLodBoxDistanceTest, "DropSweat.LodBoxDistance", TestFlags)
bool FDropSweatLodBoxDistanceTest::RunTest(const FString& Parameters)
{
	// Lot 7.2d : support long et mince (appui de fenêtre / vitre) ; la caméra à 60 cm de la face entre dans la sphère
	// englobante (~140 cm de rayon), mais reste à 60 cm de la boîte englobante, y compris après rotation et miroir.
	DropSweatTest::FLedgeScene S;
	if (!S.Init(*this)) return false;
	UStaticMeshComponent* Mesh = S.Actor->GetStaticMeshComponent();
	const UStaticMesh* SM = Mesh->GetStaticMesh();
	const FBox LocalBox = SM->GetBoundingBox();
	const FVector LocalCenter = LocalBox.GetCenter();
	// 1920 px de large, champ horizontal 90° (défaut hors PlayerController), distance 60 cm → 1,60 px/mm (niveau 1)
	const double ExpectedPxPerMm = 1920.0 / (2.0 * 60.0 * FMath::Tan(FMath::DegreesToRadians(45.0))) * 0.1;
	S.Drops->ForcedLod = -1;
	S.Drops->bAutoPlay = false;

	struct FCase { const TCHAR* Name; FRotator Rot; FVector Scale; };
	const FCase Cases[] = {
		{ TEXT("aligné"), FRotator::ZeroRotator, FVector(0.5, 14.0, 0.5) },
		{ TEXT("tourné 45°"), FRotator(0.0, 45.0, 0.0), FVector(0.5, 14.0, 0.5) },
		{ TEXT("retourné (échelle Y -1)"), FRotator::ZeroRotator, FVector(0.5, -14.0, 0.5) },
	};
	for (const FCase& C : Cases)
	{
		S.Actor->SetActorLocationAndRotation(FVector::ZeroVector, C.Rot);
		S.Actor->SetActorScale3D(C.Scale);
		Mesh->UpdateBounds();
		const FTransform T = Mesh->GetComponentTransform();
		const FVector FacePt = T.TransformPosition(FVector(LocalBox.Max.X, LocalCenter.Y, LocalCenter.Z));
		const FVector Normal = C.Rot.RotateVector(FVector(1.0, 0.0, 0.0));
		const FVector View = FacePt + Normal * 60.0;
		TestTrue(FString::Printf(TEXT("%s : caméra bien dans la sphère englobante"), C.Name),
			FVector::Dist(View, Mesh->Bounds.Origin) < Mesh->Bounds.SphereRadius);
		S.World->ViewLocationsRenderedLastFrame = { View };
		S.Tick(1 / 60.f);
		const double Px = S.Drops->GetStatPxPerMm();
		TestTrue(FString::Printf(TEXT("%s : px/mm = %.3f (attendu %.3f)"), C.Name, Px, ExpectedPxPerMm),
			FMath::Abs(Px - ExpectedPxPerMm) < 0.02);
		TestEqual(FString::Printf(TEXT("%s : niveau 1 attendu"), C.Name), S.Drops->GetLod(), 1);
	}
	return true;
}

#endif
