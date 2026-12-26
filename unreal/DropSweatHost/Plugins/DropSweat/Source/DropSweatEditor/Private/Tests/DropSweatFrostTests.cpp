// Jalons 5.6 et 6.1 : givre côté Unreal (PLAN §13.4, §14.3). Seuils de gel identiques à frostSeed de @drop-sweat/core,
// base partagée entre orientations (6.1c), maintien des gouttes gelées avec identité stable au raccord, attachement
// barycentrique au skinning et dégel progressif 0,3 s (6.1b).
#include "DropSweatAsset.h"
#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatFrost.h"
#include "HAL/PlatformTime.h"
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

	/** Surface déformable synthétique pour tester le suivi barycentrique des gouttes gelées (6.1b.2). */
	class FShiftingTestSurface : public IDropSweatSurface
	{
	public:
		FVector3d Shift = FVector3d::ZeroVector;
		virtual void Position(uint32 Tri, double U, double V, double Out[3]) const override
		{
			Out[0] = Shift.X + U * 0.1;
			Out[1] = Shift.Y + V * 0.1;
			Out[2] = Shift.Z;
		}
		virtual void Normal(uint32 Tri, double U, double V, double Out[3]) const override
		{
			Out[0] = 0.0; Out[1] = 0.0; Out[2] = 1.0;
		}
	};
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

	// 6.1c : même FFrostBase partagée pour deux orientations opposées (+Z vs -Z)
	{
		TArray<FVector3f> P;
		TArray<uint32> I;
		Grid(0.2, 10, P, I);
		const DropSweatFrost::FFrostBase Base = DropSweatFrost::ComputeBase(P, I);
		const TArray<float> UpZ = DropSweatFrost::ComputeSeedsFromBase(Base, FVector3d(0, 0, 1));
		const TArray<float> DownZ = DropSweatFrost::ComputeSeedsFromBase(Base, FVector3d(0, 0, -1));
		TestTrue(TEXT("orientations opposées : centre face sol > face ciel + 0,15"), DownZ[60] - UpZ[60] > 0.15f);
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
			F.AnchorTri[I] = -1;
			F.AnchorUV[I] = FVector2f::ZeroVector;
		}
	};
	// pistes dessinées, liquides ou gelées (copie gelée : ~source de sa piste)
	auto Sources = [&F]() { TArray<int32> S; for (int32 I = 0; I < F.Num; ++I) S.Add(F.Source[I] < 0 ? ~F.Source[I] : F.Source[I]); S.Sort(); return S; };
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
	TestEqual(TEXT("gelée en fin, identité distincte de sa piste"), F.Source[1], ~1);
	TestTrue(TEXT("déjà prise"), F.Misc[1].Y < -0.99f);

	// la piste continue sous la glace (éloignée de 1,0 > 4*0,1), la copie ne bouge pas ; la 3 née après le front est cachée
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
		if (F.Source[I] == ~2) TestTrue(TEXT("prise progressive"), -F.Misc[I].Y <= Dt / FDropSweatFrostHold::FreezeSeconds + 1e-6);
	}

	// tout gelé : une goutte en vol est cachée (elle resterait suspendue)
	Hold.Frost = 1.f;
	Put({ 1, 2, 3, 4 }, { -3.f, 4.f, -2.f, 0.f }, 3);
	Hold.Apply(F, Dt);
	TestEqual(TEXT("en vol cachée à 1"), Sources(), TArray<int32>({ 1, 2 }));

	// dégel sous le seuil (6.1b.3) : la 2 est restée sur place (reprise immédiate), la 1 s'est éloignée (fondu 0,3 s)
	Hold.Frost = 0.2f;
	Put({ 1, 2, 3 }, { -3.f, 4.f, -2.f });
	Hold.Apply(F, Dt);
	TestEqual(TEXT("plus de gelée"), Hold.FrozenCount(), 0);
	TestEqual(TEXT("une copie en dégel"), Hold.ThawingCount(), 1);
	TestEqual(TEXT("3 vivantes + 1 copie fondante"), F.Num, 4);

	// à mi-dégel : fondu entrant de la piste 1 et fondu sortant de la copie 1
	Put({ 1, 2, 3 }, { -3.f, 4.f, -2.f });
	Hold.Apply(F, FDropSweatFrostHold::ThawSeconds * 0.5);
	TestEqual(TEXT("toujours 1 en dégel"), Hold.ThawingCount(), 1);
	TestEqual(TEXT("piste 1 à mi-fondu"), double(F.Misc[0].X), 0.5, 0.05);
	TestEqual(TEXT("copie 1 à mi-fondu"), double(F.Misc[3].X), 0.5, 0.05);

	// fin du dégel : plus aucun doublon
	Put({ 1, 2, 3 }, { -3.f, 4.f, -2.f });
	Hold.Apply(F, FDropSweatFrostHold::ThawSeconds);
	TestEqual(TEXT("dégel achevé"), Hold.ActiveCount(), 0);
	TestEqual(TEXT("exactement 3 pistes"), F.Num, 3);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatFrostSkinnedAndWrapTest, "DropSweat.Frost.SkinnedAndWrap", TestFlags)
bool FDropSweatFrostSkinnedAndWrapTest::RunTest(const FString& Parameters)
{
	// 6.1b.2 : suivi barycentrique sur surface déformable (0 cm de retard) + seuil lu au point d'appui
	{
		FShiftingTestSurface Surf;
		FDropSweatSpace Space;
		Space.Scale = 100.0; // m -> cm
		const TArray<uint32> Idx = { 0, 1, 2 };
		const TArray<float> VSeeds = { 0.2f, 0.2f, 0.2f };
		FDropSweatFrostHold::FApplyContext Ctx;
		Ctx.Surface = &Surf;
		Ctx.Space = Space;
		Ctx.Indices = Idx;
		Ctx.VertexSeeds = VSeeds;

		FDropSweatFrostHold Hold;
		Hold.SetSeeds({ FVector3f(0, 0, 0) }, { 0.99f }); // secours volontairement haut pour vérifier l'usage de VertexSeeds
		FDropSweatFrame F;
		F.SetCapacity(8);
		auto PutOne = [&]()
		{
			double P[3];
			Surf.Position(0, 0.25, 0.5, P);
			const FVector3d FP = Space.Point(P[0], P[1], P[2]);
			F.Num = 1;
			F.PosRadius[0] = FVector4f(float(FP.X), float(FP.Y), float(FP.Z), 0.1f);
			F.NormalStretch[0] = FVector4f(0.f, 0.f, 1.f, 1.f);
			F.DirPend[0] = FVector4f(1.f, 0.f, 0.f, 0.f);
			F.Misc[0] = FVector4f(1.f, 0.f, 0.5f, 0.f);
			F.Id[0] = 7; F.Kind[0] = 0; F.Time[0] = 0; F.Source[0] = 0;
			F.AnchorTri[0] = 0; F.AnchorUV[0] = FVector2f(0.25f, 0.5f);
		};
		Hold.Frost = 0.5f;
		PutOne();
		Hold.Apply(F, 1.0 / 60.0, &Ctx);
		TestEqual(TEXT("gelée via VertexSeeds"), Hold.FrozenCount(), 1);
		TestEqual(TEXT("position repos X"), double(F.PosRadius[0].X), 2.5, 1e-4);

		// La surface skinnée se déplace de (+0,3 m ; -0,2 m) = (+30 cm ; -20 cm)
		Surf.Shift = FVector3d(0.3, -0.2, 0.0);
		PutOne();
		Hold.Apply(F, 1.0 / 60.0, &Ctx);
		TestEqual(TEXT("toujours gelée"), Hold.FrozenCount(), 1);
		TestEqual(TEXT("suit la peau X (0 cm retard)"), double(F.PosRadius[0].X), 32.5, 1e-4);
		TestEqual(TEXT("suit la peau Y (0 cm retard)"), double(F.PosRadius[0].Y), -15.0, 1e-4);
	}

	// 6.1b.1 : stabilité de FDropSweatFrame::Source au franchissement du raccord de boucle
	{
		FDropSweatFile File;
		File.Meta.TickRate = 120.0;
		File.Meta.LoopTicks = 120; // boucle de 1 s
		File.Positions = { FVector3f(0, 0, 0), FVector3f(0.1f, 0, 0), FVector3f(0, 0.1f, 0) };
		File.Indices = { 0, 1, 2 };
		FDropSweatTrack Tr;
		Tr.Id = 42; Tr.T0 = 0; Tr.T1 = 180; Tr.KeyStart = 0; Tr.KeyCount = 2; Tr.Flags = 0;
		File.Tracks.Add(Tr);
		FDropSweatKey K0; K0.Tick = 0; K0.Tri = 0; K0.U = 20000; K0.V = 20000; K0.Radius = 1000; K0.Rank = 0; K0.State = 1;
		FDropSweatKey K1 = K0; K1.Tick = 179; K1.U = 25000; K1.State = 2;
		File.Keys.Append({ K0, K1 });

		FDropSweatProxySurface Rest(File);
		FDropSweatEvaluator Ev(File);
		FDropSweatFrame F;
		F.SetCapacity(8);
		Ev.Evaluate(0.95, 1.0, Rest, F);
		TestEqual(TEXT("1 copie avant raccord"), F.Num, 1);
		const int32 KeyBefore = F.Source[0];
		Ev.Evaluate(0.05, 1.0, Rest, F);
		TestEqual(TEXT("2 copies après raccord"), F.Num, 2);
		TestEqual(TEXT("même identité Source après raccord"), F.Source[1], KeyBefore);
		TestNotEqual(TEXT("nouvelle copie a une autre Source"), F.Source[0], KeyBefore);
		TestEqual(TEXT("AnchorTri renseigné"), F.AnchorTri[1], 0);
	}
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatFrostNoJumpTest, "DropSweat.Frost.NoJumpOnFreeze", TestFlags)
bool FDropSweatFrostNoJumpTest::RunTest(const FString& Parameters)
{
	// 6.9f : une goutte interpolée entre deux triangles (décalée par rapport à son ancre) gèle sans sauter,
	// sur support immobile puis animé (translation + rotation de 90° autour de Z).
	class FRotatingTestSurface : public IDropSweatSurface
	{
	public:
		double Angle = 0.0;
		FVector3d Shift = FVector3d::ZeroVector;
		virtual void Position(uint32 Tri, double U, double V, double Out[3]) const override
		{
			const double Lx = U * 0.1, Ly = V * 0.1;
			const double Ca = FMath::Cos(Angle), Sa = FMath::Sin(Angle);
			Out[0] = Shift.X + Ca * Lx - Sa * Ly;
			Out[1] = Shift.Y + Sa * Lx + Ca * Ly;
			Out[2] = Shift.Z;
		}
		virtual void Normal(uint32 Tri, double U, double V, double Out[3]) const override
		{
			Out[0] = 0.0; Out[1] = 0.0; Out[2] = 1.0;
		}
	};

	FRotatingTestSurface Surf;
	FDropSweatSpace Space;
	Space.Scale = 100.0; // m -> cm
	const TArray<uint32> Idx = { 0, 1, 2 };
	const TArray<float> VSeeds = { 0.2f, 0.2f, 0.2f };
	FDropSweatFrostHold::FApplyContext Ctx;
	Ctx.Surface = &Surf;
	Ctx.Space = Space;
	Ctx.Indices = Idx;
	Ctx.VertexSeeds = VSeeds;

	FDropSweatFrostHold Hold;
	Hold.Frost = 0.8f;
	FDropSweatFrame F;
	F.SetCapacity(8);

	// Ancre (0.2, 0.3) -> (2, 3, 0) cm ; goutte interpolée entre deux triangles : décalée de (+0.4, +0.2, +0.05) cm
	const FVector3f OffCm(0.4f, 0.2f, 0.05f);
	const FVector3f FreezePos(2.0f + OffCm.X, 3.0f + OffCm.Y, OffCm.Z);
	auto PutOne = [&](const FVector3f& Pos)
	{
		F.Num = 1;
		F.PosRadius[0] = FVector4f(Pos.X, Pos.Y, Pos.Z, 0.1f);
		F.NormalStretch[0] = FVector4f(0.f, 0.f, 1.f, 1.f);
		F.DirPend[0] = FVector4f(1.f, 0.f, 0.f, 0.f);
		F.Misc[0] = FVector4f(1.f, 0.f, 0.5f, 0.f);
		F.Id[0] = 9; F.Kind[0] = 0; F.Time[0] = 0; F.Source[0] = 0;
		F.AnchorTri[0] = 0; F.AnchorUV[0] = FVector2f(0.2f, 0.3f);
	};

	// 1. Support immobile : gel à l'image 0, contrôle à l'image 1 (aucun saut vers l'ancre)
	PutOne(FreezePos);
	Hold.Apply(F, 1.0 / 60.0, &Ctx);
	TestEqual(TEXT("gelée"), Hold.FrozenCount(), 1);

	PutOne(FreezePos + FVector3f(0.5f, 0.f, 0.f)); // la piste continue dessous
	Hold.Apply(F, 1.0 / 60.0, &Ctx);
	const double StaticJump = FVector3d::Dist(FVector3d(F.PosRadius[0].X, F.PosRadius[0].Y, F.PosRadius[0].Z), FVector3d(FreezePos));
	TestEqual(TEXT("support immobile : aucun saut au gel (cm)"), StaticJump, 0.0, 1e-4);

	// 2. Support animé : rotation +90° autour de Z et translation (+30, -20, 0) cm
	Surf.Angle = UE_HALF_PI;
	Surf.Shift = FVector3d(0.3, -0.2, 0.0);
	PutOne(FVector3f(27.0f, -18.0f, 0.f));
	Hold.Apply(F, 1.0 / 60.0, &Ctx);
	const FVector3d Expected(30.0 - (3.0 + OffCm.Y), -20.0 + (2.0 + OffCm.X), double(OffCm.Z));
	const double AnimErr = FVector3d::Dist(FVector3d(F.PosRadius[0].X, F.PosRadius[0].Y, F.PosRadius[0].Z), Expected);
	TestEqual(TEXT("support animé : écart suit le triangle (cm)"), AnimErr, 0.0, 1e-4);
	FVector3d ExpectedCheck = FVector3d::ZeroVector;
	TestTrue(TEXT("ExpectedFrozenPosition trouvée"), Hold.ExpectedFrozenPosition(F.Source[0], Surf, Space, ExpectedCheck));
	TestEqual(TEXT("ExpectedFrozenPosition concorde (cm)"), FVector3d::Dist(ExpectedCheck, Expected), 0.0, 1e-4);
	return true;
}

#endif
