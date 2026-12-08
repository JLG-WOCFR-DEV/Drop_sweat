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

#endif
