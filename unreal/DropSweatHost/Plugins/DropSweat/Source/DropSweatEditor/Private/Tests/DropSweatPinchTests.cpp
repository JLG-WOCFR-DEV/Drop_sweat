// Lot 6.4d.3 : col d'une goutte qui se détache, mêmes nombres que packages/three/test/pinch.test.ts.
#include "DropSweatEvaluator.h"
#include "DropSweatPinch.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatPinchParityTest, "DropSweat.Pinch.Parity", EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter)
bool FDropSweatPinchParityTest::RunTest(const FString& Parameters)
{
	// goutte de 2 mm sous un plafond incliné, qui lâche un arc au tick 242 de sa piste, donc au tick 2 de la boucle (240)
	FDropSweatFile File;
	File.Meta.TickRate = 120.0;
	File.Meta.LoopTicks = 240;
	File.Meta.LoopDuration = 2.0;
	File.Positions = { FVector3f(0.f, 0.f, 0.f), FVector3f(0.1f, 0.f, 0.f), FVector3f(0.f, 0.03f, 0.1f) };
	File.Indices = { 0, 1, 2 };
	const uint16 Q = uint16(FMath::RoundToInt(0.3 * 65535));
	const uint16 Ticks[4] = { 0, 141, 142, 299 }, Radii[4] = { 2000, 2000, 1170, 1200 };
	const uint8 Pends[4] = { 230, 230, 80, 82 };
	for (int32 I = 0; I < 4; ++I)
	{
		FDropSweatKey& K = File.Keys.AddDefaulted_GetRef();
		K.Tick = Ticks[I]; K.Radius = Radii[I]; K.Pend = Pends[I]; K.U = K.V = Q;
	}
	FDropSweatTrack& T = File.Tracks.AddDefaulted_GetRef();
	T.T0 = 100; T.T1 = 400; T.KeyCount = 4; T.Id = 7;
	FDropSweatArc& A = File.Arcs.AddDefaulted_GetRef();
	A.T0 = 2; A.Duration = 100; A.U = A.V = float(Q / 65535.0); A.Radius = 1900; A.Id = 8;
	A.Offset = FVector3f(0.f, -1.2e-3f, 0.f); A.V0 = FVector3f(0.02f, -0.08f, 0.f); A.G = FVector3f(0.f, -9.81f, 0.f);

	const FDropSweatProxySurface Surface(File);
	// repère du fichier, puis repère d'Unreal (x, z, y) × 100 : même forme
	FDropSweatSpace Unreal;
	Unreal.Axis = FIntVector3(0, 2, 1);
	Unreal.Scale = 100.0;
	struct FRow { double Tick, CapR, Pend, X, Y, Z, R, Stretch; };
	const FRow Table[] = {
		{ -8, 1.92938, 0.85338, 30.00076, 6.98795, 30.16352, 0.71268, 1 },
		{ -3, 1.585, 0.77272, 30.00076, 7.20082, 30.16352, 1.63122, 1 },
		{ 0, 1.35738, 0.94344, 30.00076, 7.26311, 30.16352, 1.9, 1 },
		{ 3, 1.20117, 0.79782, 30.1874, 6.14968, 30.14527, 1.80266, 1.1709 },
		{ 8, 1.17153, 2.59264, 31.07072, -10.74185, 30.06863, 1.8206, 1.2535 },
		{ 13, 1.17248, 0.49134, 32.14695, -57.28129, 30.00508, 1.9, 1.4695 },
	};
	for (const FDropSweatSpace& Space : { FDropSweatSpace(), Unreal })
	{
		FDropSweatEvaluator Evaluator(File);
		FDropSweatPinch Pinch(Evaluator, FDropSweatPinchLinks::Build(File));
		Pinch.Seconds = 0.04;
		Pinch.ContactAngle = FMath::DegreesToRadians(70.0);
		TestEqual(TEXT("un arc lié à sa goutte"), Pinch.NumLinks(), 1);
		TestEqual(TEXT("chute dessinée avec un col"), Pinch.NumUsable(), 1);
		FDropSweatFrame F;
		F.SetCapacity(8);
		const double Mm = 1e3 / Space.Scale;
		auto At = [&](double Tick)
		{
			Evaluator.Evaluate(FMath::Fmod(482.0 + Tick, 240.0) / 120.0, 1.0, Surface, F, nullptr, Space);
			Pinch.Apply(F, 1.0, Surface, Space);
		};
		At(-12);
		TestEqual(TEXT("avant l'étirement : la goutte seule"), F.Num, 1);
		for (const FRow& R : Table)
		{
			At(R.Tick);
			const FString N = FString::Printf(TEXT("tick %.0f, échelle %.0f : "), R.Tick, Space.Scale);
			if (!TestEqual(N + TEXT("goutte et boule"), F.Num, 2)) return false;
			TestTrue(N + TEXT("boule en vol, même identité à travers le raccord"), F.Kind[0] == 0 && F.Kind[1] == 1 && F.Source[1] == 4);
			TestEqual(N + TEXT("rayon posé"), double(F.PosRadius[0].W) * Mm, R.CapR, 1e-3);
			TestEqual(N + TEXT("pendance"), double(F.DirPend[0].W), R.Pend, 1e-3);
			const FVector3d P = Space.InverseDirection(FVector3d(F.PosRadius[1].X, F.PosRadius[1].Y, F.PosRadius[1].Z)) * Mm;
			TestTrue(N + FString::Printf(TEXT("centre %s"), *P.ToString()), P.Equals(FVector3d(R.X, R.Y, R.Z), 1e-3));
			TestEqual(N + TEXT("rayon"), double(F.PosRadius[1].W) * Mm, R.R, 1e-3);
			TestEqual(N + TEXT("étirement"), double(F.NormalStretch[1].W), R.Stretch, 1e-3);
		}
		Pinch.Seconds = 0;
		At(-3);
		TestEqual(TEXT("durée nulle : aucun effet"), F.Num, 1);
	}
	return true;
}

#endif
