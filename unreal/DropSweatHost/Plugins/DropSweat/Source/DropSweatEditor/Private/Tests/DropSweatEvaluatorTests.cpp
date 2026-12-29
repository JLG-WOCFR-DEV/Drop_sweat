// Jalon 3.3 : parité de FDropSweatEvaluator avec l'évaluateur de référence TypeScript (PLAN §8.7).
// Protocole de tools/golden/dsweat.ts : évaluateur neuf, intensité 1, surface du proxy du fichier, instants dans
// l'ordre, prevTau = instant précédent ; « instances » = arcs et gouttes d'identifiant multiple de 20.
#include "DropSweatEvaluator.h"
#include "DropSweatFile.h"
#include "DropSweatTestUtil.h"
#include "Dom/JsonObject.h"
#include "Misc/AutomationTest.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;
	constexpr int32 IdStride = 20; // GOLDEN_ID_STRIDE
	constexpr double Tol = 1e-4;

	bool LoadGoldenPair(FAutomationTestBase& Test, FDropSweatFile& File, TSharedPtr<FJsonObject>& Eval)
	{
		TArray<uint8> Bytes;
		FString Error, Text;
		if (!Test.TestTrue(TEXT("sphere-sweat.dsweat lu"), DropSweatTest::LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes))) return false;
		if (!Test.TestTrue(TEXT("décodage"), FDropSweatFile::Decode(Bytes, File, Error))) return false;
		if (!Test.TestTrue(TEXT("eval.json lu"), FFileHelper::LoadFileToString(Text, *DropSweatTest::GoldenPath(TEXT("sphere-sweat.eval.json"))))) return false;
		return Test.TestTrue(TEXT("eval.json analysé"), FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Eval) && Eval.IsValid());
	}

	/** Valeurs d'une instance dans l'ordre de GOLDEN_FIELDS. */
	void InstanceRow(const FDropSweatFrame& F, int32 I, double Row[19])
	{
		const FVector4f& P = F.PosRadius[I];
		const FVector4f& N = F.NormalStretch[I];
		const FVector4f& D = F.DirPend[I];
		const FVector4f& M = F.Misc[I];
		const double V[19] = { double(F.Kind[I]), double(F.Id[I]), F.Time[I], P.X, P.Y, P.Z, P.W, N.X, N.Y, N.Z, N.W, D.X, D.Y, D.Z, D.W, M.X, M.Y, M.Z, M.W };
		FMemory::Memcpy(Row, V, sizeof(V));
	}

	double Diff(double A, double B, bool bRelative)
	{
		const double D = FMath::Abs(A - B);
		return bRelative ? D / FMath::Max(1.0, FMath::Abs(B)) : D;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatEvaluatorParityTest, "DropSweat.Evaluator.Parity", TestFlags)
bool FDropSweatEvaluatorParityTest::RunTest(const FString& Parameters)
{
	FDropSweatFile File;
	TSharedPtr<FJsonObject> Eval;
	if (!LoadGoldenPair(*this, File, Eval)) return false;

	FDropSweatEvaluator Ev(File);
	const FDropSweatProxySurface Surface(File);
	FDropSweatFrame Frame;
	Frame.SetCapacity(20000);
	TestEqual(TEXT("loopSeconds"), Ev.GetLoopSeconds(), Eval->GetNumberField(TEXT("loopSeconds")));

	const TArray<TSharedPtr<FJsonValue>>& Instants = Eval->GetArrayField(TEXT("instants"));
	TestEqual(TEXT("20 instants"), Instants.Num(), 20);
	double MaxField[19] = {};
	double MaxImpact = 0;
	int32 Compared = 0, Impacts = 0;
	double Prev = 0;
	bool bHasPrev = false;
	for (int32 S = 0; S < Instants.Num(); ++S)
	{
		const TSharedPtr<FJsonObject> In = Instants[S]->AsObject();
		const double Tau = In->GetNumberField(TEXT("tau"));
		const int32 Count = Ev.Evaluate(Tau, 1.0, Surface, Frame, bHasPrev ? &Prev : nullptr);
		TestEqual(FString::Printf(TEXT("instant %d : nombre d'instances"), S), Count, int32(In->GetNumberField(TEXT("count"))));

		// sous-ensemble consigné, dans l'ordre d'évaluation
		const TArray<TSharedPtr<FJsonValue>>& Rows = In->GetArrayField(TEXT("instances"));
		int32 R = 0;
		for (int32 I = 0; I < Count; ++I)
		{
			if (Frame.Kind[I] == 0 && Frame.Id[I] % IdStride != 0) continue;
			if (R >= Rows.Num()) { ++R; continue; }
			const TArray<TSharedPtr<FJsonValue>>& Ref = Rows[R++]->AsArray();
			double Row[19];
			InstanceRow(Frame, I, Row);
			for (int32 C = 0; C < 19; ++C)
			{
				const double D = Diff(Row[C], Ref[C]->AsNumber(), C == 2);
				MaxField[C] = FMath::Max(MaxField[C], D);
			}
			++Compared;
		}
		TestEqual(FString::Printf(TEXT("instant %d : instances consignées"), S), R, Rows.Num());

		const TArray<TSharedPtr<FJsonValue>>& RefImpacts = In->GetArrayField(TEXT("impacts"));
		TestEqual(FString::Printf(TEXT("instant %d : impacts"), S), Frame.Impacts.Num(), RefImpacts.Num());
		for (int32 I = 0; I < FMath::Min(Frame.Impacts.Num(), RefImpacts.Num()); ++I)
		{
			const TArray<TSharedPtr<FJsonValue>>& Ref = RefImpacts[I]->AsArray();
			const FDropSweatImpact& E = Frame.Impacts[I];
			const double V[12] = { double(E.Id), E.Position.X, E.Position.Y, E.Position.Z, E.Normal.X, E.Normal.Y, E.Normal.Z,
				E.Velocity.X, E.Velocity.Y, E.Velocity.Z, E.Radius, E.Rank };
			for (int32 C = 0; C < 12; ++C) MaxImpact = FMath::Max(MaxImpact, Diff(V[C], Ref[C]->AsNumber(), C >= 7 && C <= 9));
			++Impacts;
		}
		Prev = Tau;
		bHasPrev = true;
	}

	static const TCHAR* Names[19] = { TEXT("kind"), TEXT("id"), TEXT("time"), TEXT("x"), TEXT("y"), TEXT("z"), TEXT("radius"), TEXT("nx"), TEXT("ny"), TEXT("nz"),
		TEXT("stretch"), TEXT("dx"), TEXT("dy"), TEXT("dz"), TEXT("pend"), TEXT("fade"), TEXT("falling"), TEXT("seed"), TEXT("asym") };
	FString Report;
	for (int32 C = 0; C < 19; ++C)
	{
		Report += FString::Printf(TEXT(" %s=%.2g"), Names[C], MaxField[C]);
		TestTrue(FString::Printf(TEXT("écart %s ≤ 1e-4 (%.3g)"), Names[C], MaxField[C]), MaxField[C] <= Tol);
	}
	TestTrue(FString::Printf(TEXT("écart des impacts ≤ 1e-4 (%.3g)"), MaxImpact), MaxImpact <= Tol);
	TestTrue(TEXT("instances comparées"), Compared > 0);
	TestTrue(TEXT("impacts comparés"), Impacts > 0);
	AddInfo(FString::Printf(TEXT("%d instances et %d impacts comparés ; écarts max :%s ; impacts %.2g"), Compared, Impacts, *Report, MaxImpact));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatEvaluatorSpaceTest, "DropSweat.Evaluator.Space", TestFlags)
bool FDropSweatEvaluatorSpaceTest::RunTest(const FString& Parameters)
{
	FDropSweatFile File;
	TSharedPtr<FJsonObject> Eval;
	if (!LoadGoldenPair(*this, File, Eval)) return false;
	const FDropSweatProxySurface Surface(File);

	// (x, y, z) m → (x, −z, y) cm : passage Y-haut → Z-haut d'Unreal
	FDropSweatSpace Space;
	Space.Axis = FIntVector3(0, 2, 1);
	Space.Sign = FVector3f(1.f, -1.f, 1.f);
	Space.Scale = 100.0;

	FDropSweatEvaluator A(File), B(File);
	FDropSweatFrame Fa, Fb;
	Fa.SetCapacity(20000);
	Fb.SetCapacity(20000);
	const double Prev = 1.2, Tau = 2.7;
	A.Evaluate(Tau, 1.0, Surface, Fa, &Prev);
	B.Evaluate(Tau, 1.0, Surface, Fb, &Prev, Space);
	if (!TestEqual(TEXT("même nombre"), Fb.Num, Fa.Num)) return false;
	double MaxP = 0, MaxD = 0;
	for (int32 I = 0; I < Fa.Num; ++I)
	{
		const FVector4f& P = Fa.PosRadius[I];
		const FVector4f& Q = Fb.PosRadius[I];
		MaxP = FMath::Max(MaxP, FMath::Max3(FMath::Abs(Q.X - P.X * 100), FMath::Abs(Q.Y + P.Z * 100), FMath::Abs(Q.Z - P.Y * 100)));
		MaxP = FMath::Max(MaxP, double(FMath::Abs(Q.W - P.W * 100)));
		const FVector4f& N = Fa.NormalStretch[I];
		const FVector4f& M = Fb.NormalStretch[I];
		MaxD = FMath::Max(MaxD, FMath::Max3(FMath::Abs(M.X - N.X), FMath::Abs(M.Y + N.Z), FMath::Abs(M.Z - N.Y)));
	}
	TestTrue(FString::Printf(TEXT("positions et rayons en cm (écart %.3g cm)"), MaxP), MaxP < 1e-4);
	TestTrue(FString::Printf(TEXT("normales permutées (écart %.3g)"), MaxD), MaxD < 1e-6);
	TestEqual(TEXT("mêmes impacts"), Fb.Impacts.Num(), Fa.Impacts.Num());
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatEvaluatorThinCreaseAndSeamTest, "DropSweat.Evaluator.ThinCreaseAndSeam", TestFlags)
bool FDropSweatEvaluatorThinCreaseAndSeamTest::RunTest(const FString& Parameters)
{
	// Lot 7.1b pistes 4 et 6c :
	// 1. Feuille mince (deux faces opposées partageant une arête à 180°) : la normale ne s'annule pas au bord.
	FDropSweatFile File;
	File.Meta.TickRate = 120.0;
	File.Meta.LoopTicks = 120;
	File.Meta.LoopDuration = 1.0;
	File.Positions = { FVector3f(0.f, 0.001f, 0.f), FVector3f(1.f, 0.f, 0.f), FVector3f(0.f, 0.f, 1.f), FVector3f(0.f, -0.001f, 0.f) };
	File.Indices = { 0, 2, 1, 3, 1, 2 };
	const FDropSweatProxySurface Surface(File);
	double NTop[3], NBot[3];
	Surface.Normal(0, 0.49, 0.49, NTop);
	Surface.Normal(1, 0.49, 0.49, NBot);
	TestTrue(FString::Printf(TEXT("normale dessus +Y (%.3f)"), NTop[1]), NTop[1] > 0.95);
	TestTrue(FString::Printf(TEXT("normale dessous -Y (%.3f)"), NBot[1]), NBot[1] < -0.95);

	// 2. Continuité de direction au raccord de boucle (LastDir indexé par StableCopySlot).
	FDropSweatFile SeamFile;
	SeamFile.Meta.TickRate = 120.0;
	SeamFile.Meta.LoopTicks = 120;
	SeamFile.Meta.LoopDuration = 1.0;
	SeamFile.Positions = { FVector3f(0.f, 0.f, 0.f), FVector3f(1.f, 0.f, 0.f), FVector3f(0.f, 1.f, 0.f) };
	SeamFile.Indices = { 0, 1, 2 };
	FDropSweatTrack Tr{};
	Tr.T0 = 0; Tr.T1 = 200; Tr.KeyStart = 0; Tr.KeyCount = 3; Tr.Id = 1;
	SeamFile.Tracks.Add(Tr);
	auto MakeKey = [](uint16 Tick, double U, double V, uint8 State)
	{
		FDropSweatKey K{};
		K.Tick = Tick; K.Radius = 1000; K.Tri = 0;
		K.U = uint16(FMath::RoundToInt(U * 65535.0));
		K.V = uint16(FMath::RoundToInt(V * 65535.0));
		K.Stretch = 32; K.State = State; K.Rank = 0; K.Pend = 0;
		return K;
	};
	SeamFile.Keys = { MakeKey(0, 0.1, 0.1, 2), MakeKey(115, 0.6, 0.1, 1), MakeKey(199, 0.6, 0.1, 1) };
	FDropSweatEvaluator Ev(SeamFile);
	const FDropSweatProxySurface SeamSurf(SeamFile);
	FDropSweatFrame Frame;
	Frame.SetCapacity(8);
	Ev.Evaluate(100.0 / 120.0, 1.0, SeamSurf, Frame);
	TestTrue(TEXT("glisse +X avant raccord"), Frame.Num == 1 && Frame.DirPend[0].X > 0.99f);
	Ev.Evaluate(119.0 / 120.0, 1.0, SeamSurf, Frame);
	TestTrue(TEXT("arrêtée +X juste avant raccord"), Frame.Num == 1 && Frame.DirPend[0].X > 0.99f);
	Ev.Evaluate(0.0, 1.0, SeamSurf, Frame);
	if (TestEqual(TEXT("2 copies à τ = 0"), Frame.Num, 2))
	{
		const int32 C1 = Frame.Time[0] >= 120.0 ? 0 : 1;
		TestTrue(FString::Printf(TEXT("copie 1 garde +X au raccord (%.3f)"), Frame.DirPend[C1].X), Frame.DirPend[C1].X > 0.99f);
	}

	// 3. Lot 6.4d.3 : une goutte qui lâche une part garde son rayon jusqu'au départ de l'arc, un tick plus tard.
	FDropSweatFile DripFile;
	DripFile.Meta = SeamFile.Meta;
	DripFile.Positions = SeamFile.Positions;
	DripFile.Indices = SeamFile.Indices;
	Tr.T1 = 100; Tr.KeyCount = 4;
	DripFile.Tracks.Add(Tr);
	DripFile.Keys = { MakeKey(0, 0.3, 0.3, 3), MakeKey(50, 0.3, 0.3, 3), MakeKey(51, 0.3, 0.3, 3), MakeKey(99, 0.3, 0.3, 3) };
	const uint16 Radii[4] = { 1900, 2000, 1160, 1200 };
	for (int32 I = 0; I < 4; ++I) DripFile.Keys[I].Radius = Radii[I];
	FDropSweatEvaluator Drip(DripFile);
	const FDropSweatProxySurface DripSurf(DripFile);
	auto RadiusAt = [&](double Tick) { Drip.Evaluate(Tick / 120.0, 1.0, DripSurf, Frame); return Frame.Num == 1 ? Frame.PosRadius[0].W * 1e3f : 0.f; };
	TestEqual(TEXT("rayon interpolé loin de la chute"), RadiusAt(25), 1.95f, 1e-4f);
	TestEqual(TEXT("rayon entier juste avant le départ"), RadiusAt(50.9), 2.f, 1e-4f);
	TestEqual(TEXT("reliquat au départ"), RadiusAt(51), 1.16f, 1e-4f);
	return true;
}

#endif
