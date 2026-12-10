// Jalon 5.6 : givre côté Unreal (PLAN §13.4). Seuils de gel identiques à frostSeed de @drop-sweat/core (valeurs de
// référence calculées par la référence TypeScript sur les maillages de packages/core/test/meshes.ts), maintien des
// gouttes gelées comme FrostHold de @drop-sweat/three.
#include "DropSweatEvaluator.h"
#include "DropSweatFrost.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	/** grid(size, n) de meshes.ts : plan XY centré, normale +z, triangles (a, b, d), (a, d, c) */
	void Grid(double Size, int32 N, TArray<FVector3f>& P, TArray<uint32>& I)
	{
		for (int32 J = 0; J <= N; ++J) for (int32 K = 0; K <= N; ++K)
			P.Add(FVector3f(float((double(K) / N - 0.5) * Size), float((double(J) / N - 0.5) * Size), 0.f));
		for (int32 J = 0; J < N; ++J) for (int32 K = 0; K < N; ++K)
		{
			const uint32 A = J * (N + 1) + K, B = A + 1, C = A + N + 1, D = C + 1;
			I.Append({ A, B, D, A, D, C });
		}
	}

	/** uvSphere(radius, ws, hs) de meshes.ts : couture et pôles dupliqués */
	void UVSphere(double Radius, int32 Ws, int32 Hs, TArray<FVector3f>& P, TArray<uint32>& I)
	{
		for (int32 Y = 0; Y <= Hs; ++Y) for (int32 X = 0; X <= Ws; ++X)
		{
			const double U = double(X) / Ws, V = double(Y) / Hs;
			P.Add(FVector3f(float(-Radius * FMath::Cos(U * 2 * PI) * FMath::Sin(V * PI)), float(Radius * FMath::Cos(V * PI)),
				float(Radius * FMath::Sin(U * 2 * PI) * FMath::Sin(V * PI))));
		}
		for (int32 Y = 0; Y < Hs; ++Y) for (int32 X = 0; X < Ws; ++X)
		{
			const uint32 A = Y * (Ws + 1) + X + 1, B = Y * (Ws + 1) + X, C = (Y + 1) * (Ws + 1) + X, D = (Y + 1) * (Ws + 1) + X + 1;
			if (Y != 0) I.Append({ A, B, D });
			if (Y != Hs - 1) I.Append({ B, C, D });
		}
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatFrostSeedTest, "DropSweat.Frost.SeedParity", TestFlags)
bool FDropSweatFrostSeedTest::RunTest(const FString& Parameters)
{
	TestEqual(TEXT("valueNoise3 (1,3 ; −2,7 ; 0,4 ; 1)"), DropSweatFrost::ValueNoise3(1.3, -2.7, 0.4, 1), 0.181779428, 1e-8);
	TestEqual(TEXT("valueNoise3 (−10,25 ; 3,5 ; 7,75 ; 2)"), DropSweatFrost::ValueNoise3(-10.25, 3.5, 7.75, 2), 0.048804990, 1e-8);

	struct FCase { const TCHAR* Name; bool bSphere; FVector3d Up; int32 N; double Sum, V0, V7, V60, VLast; };
	// référence : frostSeed sur buildProxy (packages/core), seuils rapportés aux sommets source
	const FCase Cases[] = {
		{ TEXT("grille, ciel +Y"), false, FVector3d(0, 1, 0), 121, 64.330246, 0.268231, 0.235733, 0.784026, 0.287939 },
		{ TEXT("grille, ciel +Z"), false, FVector3d(0, 0, 1), 121, 51.271309, 0.158231, 0.125733, 0.674026, 0.177939 },
		{ TEXT("sphère UV soudée"), true, FVector3d(0, 1, 0), 153, 104.198156, 0.608684, 0.608684, 0.674998, 0.791883 },
	};
	for (const FCase& C : Cases)
	{
		TArray<FVector3f> P;
		TArray<uint32> I;
		if (C.bSphere) UVSphere(0.05, 16, 8, P, I); else Grid(0.2, 10, P, I);
		DropSweatFrost::FSeedOptions O;
		O.Up = C.Up;
		const TArray<float> S = DropSweatFrost::ComputeSeeds(P, I, O);
		if (!TestEqual(FString::Printf(TEXT("%s : nombre de seuils"), C.Name), S.Num(), C.N)) continue;
		double Sum = 0;
		for (const float V : S) Sum += V;
		TestEqual(FString::Printf(TEXT("%s : somme"), C.Name), Sum, C.Sum, 1e-4);
		TestEqual(FString::Printf(TEXT("%s : sommet 0"), C.Name), double(S[0]), C.V0, 1e-6);
		TestEqual(FString::Printf(TEXT("%s : sommet 7"), C.Name), double(S[7]), C.V7, 1e-6);
		TestEqual(FString::Printf(TEXT("%s : sommet 60"), C.Name), double(S[60]), C.V60, 1e-6);
		TestEqual(FString::Printf(TEXT("%s : dernier sommet"), C.Name), double(S.Last()), C.VLast, 1e-6);
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatFrostHoldTest, "DropSweat.Frost.Hold", TestFlags)
bool FDropSweatFrostHoldTest::RunTest(const FString& Parameters)
{
	// deux points de seuil : gauche (x < 0) 0,3, droite 0,7 ; même scénario que packages/three/test/frost.test.ts
	FDropSweatFrostHold Hold;
	Hold.SetSeeds({ FVector3f(-5, 0, 0), FVector3f(5, 0, 0) }, { 0.3f, 0.7f });
	FDropSweatFrame F;
	F.SetCapacity(16);
	auto Put = [&F](TConstArrayView<int32> Ids, TConstArrayView<float> Xs, int32 FlyingIndex = -1)
	{
		F.Num = Ids.Num();
		for (int32 I = 0; I < Ids.Num(); ++I)
		{
			F.PosRadius[I] = FVector4f(Xs[I], 0.f, 0.f, 0.1f);
			F.NormalStretch[I] = FVector4f(0.f, 0.f, 1.f, 1.f);
			F.DirPend[I] = FVector4f(1.f, 0.f, 0.f, 0.f);
			F.Misc[I] = FVector4f(1.f, I == FlyingIndex ? 1.f : 0.f, 0.5f, 0.f);
			F.Id[I] = 100 + Ids[I];
			F.Kind[I] = I == FlyingIndex ? 1 : 0;
			F.Time[I] = 0;
			F.Source[I] = Ids[I];
		}
	};
	auto Sources = [&F]() { TArray<int32> S(F.Source.GetData(), F.Num); S.Sort(); return S; };
	const double Dt = 1.0 / 60.0;

	Put({ 1, 2 }, { -4.f, 4.f });
	Hold.Apply(F, Dt);
	TestEqual(TEXT("sans givre : rien ne change"), F.Num, 2);

	// le front passe à gauche : 1 gèle (copie en fin de trame, prise d'emblée à la première image), 2 reste liquide
	Hold.Frost = 0.5f;
	Put({ 1, 2 }, { -4.f, 4.f });
	Hold.Apply(F, Dt);
	TestEqual(TEXT("une gelée"), Hold.FrozenCount(), 1);
	TestEqual(TEXT("deux dessinées"), F.Num, 2);
	TestEqual(TEXT("liquide d'abord"), F.Source[0], 2);
	TestEqual(TEXT("gelée en fin"), F.Source[1], 1);
	TestTrue(TEXT("déjà prise"), F.Misc[1].Y < -0.99f);

	// la piste continue sous la glace, la copie ne bouge pas ; une goutte née à gauche après le front est cachée
	Put({ 1, 2, 3 }, { -3.f, 4.f, -2.f });
	Hold.Apply(F, Dt);
	TestEqual(TEXT("née après le front cachée"), Sources(), TArray<int32>({ 1, 2 }));
	TestEqual(TEXT("copie figée"), F.PosRadius[1].X, -4.f);

	// la goutte de droite, connue, gèle progressivement ; la cachée ne réapparaît pas gelée
	Hold.Frost = 0.8f;
	Put({ 1, 2, 3 }, { -3.f, 4.f, -2.f });
	Hold.Apply(F, Dt);
	TestEqual(TEXT("deux gelées"), Hold.FrozenCount(), 2);
	for (int32 I = 0; I < F.Num; ++I)
	{
		if (F.Source[I] == 2) TestTrue(TEXT("prise progressive"), -F.Misc[I].Y <= Dt / FDropSweatFrostHold::FreezeSeconds + 1e-6);
	}

	// tout gelé : une goutte en vol est cachée (elle resterait suspendue)
	Hold.Frost = 1.f;
	Put({ 1, 2, 3, 4 }, { -3.f, 4.f, -2.f, 0.f }, 3);
	Hold.Apply(F, Dt);
	TestEqual(TEXT("en vol cachée à 1"), Sources(), TArray<int32>({ 1, 2 }));

	// dégel sous le seuil (hystérésis) : les gouttes du fichier réapparaissent dès cette image
	Hold.Frost = 0.2f;
	Put({ 1, 2, 3 }, { -3.f, 4.f, -2.f });
	Hold.Apply(F, Dt);
	TestEqual(TEXT("plus de gelée"), Hold.FrozenCount(), 0);
	TestEqual(TEXT("toutes visibles"), F.Num, 3);
	return true;
}

#endif
