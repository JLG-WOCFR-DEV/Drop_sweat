// Jalon 3.7 : pont Niagara (PLAN §8.7). Système transitoire qui déclare les paramètres User.* du contrat, composant
// Niagara hors monde : la trame poussée doit se relire telle quelle dans les paramètres du composant.
#include "DropSweatComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatNiagaraBridge.h"
#include "NiagaraEmitter.h"
#include "NiagaraEmitterHandle.h"
#include "NiagaraScript.h"
#include "Misc/AutomationTest.h"
#include "NiagaraComponent.h"
#include "NiagaraDataInterfaceArrayFloat.h"
#include "NiagaraDataInterfaceArrayFunctionLibrary.h"
#include "NiagaraSystem.h"
#include "NiagaraTypes.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	UNiagaraComponent* MakeNiagara(bool bDrops, bool bImpacts, bool bScalars)
	{
		UNiagaraSystem* System = NewObject<UNiagaraSystem>(GetTransientPackage(), NAME_None, RF_Transient);
		FNiagaraUserRedirectionParameterStore& Exposed = System->GetExposedParameters();
		const FNiagaraTypeDefinition Array(UNiagaraDataInterfaceArrayFloat4::StaticClass());
		auto Add = [&](const FNiagaraTypeDefinition& Type, const TCHAR* Name) { Exposed.AddParameter(FNiagaraVariable(Type, Name), true, true); };
		if (bDrops)
		{
			Add(FNiagaraTypeDefinition::GetIntDef(), TEXT("User.DropCount"));
			for (const TCHAR* N : { TEXT("User.DropPosRadius"), TEXT("User.DropNormalStretch"), TEXT("User.DropDirPend"), TEXT("User.DropMisc") }) Add(Array, N);
		}
		if (bImpacts)
		{
			Add(FNiagaraTypeDefinition::GetIntDef(), TEXT("User.ImpactCount"));
			for (const TCHAR* N : { TEXT("User.ImpactPosRadius"), TEXT("User.ImpactVelocity"), TEXT("User.ImpactNormal") }) Add(Array, N);
		}
		if (bScalars)
		{
			for (const TCHAR* N : { TEXT("User.Intensity"), TEXT("User.LoopTime"), TEXT("User.Dryness") }) Add(FNiagaraTypeDefinition::GetFloatDef(), N);
		}
		UNiagaraComponent* Niagara = NewObject<UNiagaraComponent>(GetTransientPackage(), NAME_None, RF_Transient);
		Niagara->SetAsset(System);
		return Niagara;
	}

	FDropSweatFrame MakeFrame()
	{
		FDropSweatFrame F;
		F.SetCapacity(8);
		F.Num = 3;
		F.LoopTime = 4.25f;
		for (int32 I = 0; I < F.Num; ++I)
		{
			F.PosRadius[I] = FVector4f(10.f * I, 1.f + I, -2.f * I, 0.1f + 0.05f * I);
			F.NormalStretch[I] = FVector4f(0.f, 0.f, 1.f, 1.f + 0.5f * I);
			F.DirPend[I] = FVector4f(1.f, 0.f, 0.f, 0.25f * I);
			F.Misc[I] = FVector4f(1.f, float(I == 2), 0.3f * I, 0.1f);
		}
		FDropSweatImpact A;
		A.Position = FVector(5, 6, 7);
		A.Normal = FVector(0, 1, 0);
		A.Velocity = FVector(0, 0, -300);
		A.Radius = 0.2f;
		A.Rank = 3.f;
		F.Impacts.Add(A);
		A.Position = FVector(-1, 0, 2);
		F.Impacts.Add(A);
		return F;
	}

	int32 IntParam(UNiagaraComponent* N, const TCHAR* Name)
	{
		return N->GetOverrideParameters().GetParameterValue<int32>(FNiagaraVariableBase(FNiagaraTypeDefinition::GetIntDef(), Name));
	}

	float FloatParam(UNiagaraComponent* N, const TCHAR* Name)
	{
		return N->GetOverrideParameters().GetParameterValue<float>(FNiagaraVariableBase(FNiagaraTypeDefinition::GetFloatDef(), Name));
	}

	double AbsMax(const FVector4& V) { return FMath::Max(FMath::Max(FMath::Abs(V.X), FMath::Abs(V.Y)), FMath::Max(FMath::Abs(V.Z), FMath::Abs(V.W))); }

	double MaxDiff(const TArray<FVector4>& Got, const TArray<FVector4f>& Want, int32 Num)
	{
		if (Got.Num() != Num) return TNumericLimits<double>::Max();
		double M = 0;
		for (int32 I = 0; I < Num; ++I) M = FMath::Max(M, AbsMax(Got[I] - FVector4(Want[I])));
		return M;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatNiagaraBridgeTest, "DropSweat.Niagara.Bridge", TestFlags)
bool FDropSweatNiagaraBridgeTest::RunTest(const FString& Parameters)
{
	using Lib = UNiagaraDataInterfaceArrayFunctionLibrary;
	const FDropSweatFrame Frame = MakeFrame();

	// 1. système complet, repère du maillage : tout le contrat se relit à l'identique
	{
		UNiagaraComponent* N = MakeNiagara(true, true, true);
		FDropSweatNiagaraParams P;
		P.Resolve(N);
		TestEqual(TEXT("complet : 12 paramètres trouvés"), P.Num(), 12);
		const int32 Written = UDropSweatNiagaraBridge::PushFrame(N, Frame, FTransform::Identity, true, true, 0.75f, 0.2f, &P);
		TestEqual(TEXT("complet : 12 paramètres écrits"), Written, 12);
		TestEqual(TEXT("User.DropCount"), IntParam(N, TEXT("User.DropCount")), 3);
		TestTrue(TEXT("User.DropPosRadius"), MaxDiff(Lib::GetNiagaraArrayVector4(N, TEXT("User.DropPosRadius")), Frame.PosRadius, 3) < 1e-6);
		TestTrue(TEXT("User.DropNormalStretch"), MaxDiff(Lib::GetNiagaraArrayVector4(N, TEXT("User.DropNormalStretch")), Frame.NormalStretch, 3) < 1e-6);
		TestTrue(TEXT("User.DropDirPend"), MaxDiff(Lib::GetNiagaraArrayVector4(N, TEXT("User.DropDirPend")), Frame.DirPend, 3) < 1e-6);
		TestTrue(TEXT("User.DropMisc"), MaxDiff(Lib::GetNiagaraArrayVector4(N, TEXT("User.DropMisc")), Frame.Misc, 3) < 1e-6);
		TestEqual(TEXT("User.ImpactCount"), IntParam(N, TEXT("User.ImpactCount")), 2);
		const TArray<FVector4> IP = Lib::GetNiagaraArrayVector4(N, TEXT("User.ImpactPosRadius"));
		const TArray<FVector4> IV = Lib::GetNiagaraArrayVector4(N, TEXT("User.ImpactVelocity"));
		const TArray<FVector4> INor = Lib::GetNiagaraArrayVector4(N, TEXT("User.ImpactNormal"));
		TestTrue(TEXT("impacts : trois tableaux de 2"), IP.Num() == 2 && IV.Num() == 2 && INor.Num() == 2);
		if (IP.Num() == 2 && IV.Num() == 2 && INor.Num() == 2)
		{
			TestTrue(TEXT("User.ImpactPosRadius"), AbsMax(IP[0] - FVector4(5, 6, 7, 0.2)) < 1e-6 && AbsMax(IP[1] - FVector4(-1, 0, 2, 0.2)) < 1e-6);
			TestTrue(TEXT("User.ImpactVelocity (rang en w)"), AbsMax(IV[0] - FVector4(0, 0, -300, 3)) < 1e-4);
			TestTrue(TEXT("User.ImpactNormal"), AbsMax(INor[0] - FVector4(0, 1, 0, 0)) < 1e-6);
		}
		TestEqual(TEXT("User.Intensity"), FloatParam(N, TEXT("User.Intensity")), 0.75f);
		TestEqual(TEXT("User.LoopTime"), FloatParam(N, TEXT("User.LoopTime")), 4.25f);
		TestEqual(TEXT("User.Dryness"), FloatParam(N, TEXT("User.Dryness")), 0.2f);

		// trame vide : compteurs à zéro, tableaux vidés
		FDropSweatFrame Empty;
		Empty.SetCapacity(4);
		UDropSweatNiagaraBridge::PushFrame(N, Empty, FTransform::Identity, true, true, 1.f, 0.f, &P);
		TestEqual(TEXT("trame vide : DropCount 0"), IntParam(N, TEXT("User.DropCount")), 0);
		TestEqual(TEXT("trame vide : DropPosRadius vide"), Lib::GetNiagaraArrayVector4(N, TEXT("User.DropPosRadius")).Num(), 0);
		TestEqual(TEXT("trame vide : ImpactCount 0"), IntParam(N, TEXT("User.ImpactCount")), 0);
	}

	// 2. repère du monde : positions transformées, rayons à l'échelle, directions tournées sans échelle
	{
		UNiagaraComponent* N = MakeNiagara(true, true, false);
		const FTransform T(FRotator(0, 90, 0), FVector(100, 200, 300), FVector(2.0));
		UDropSweatNiagaraBridge::PushFrame(N, Frame, T, true, true, 1.f, 0.f);
		const TArray<FVector4> PR = Lib::GetNiagaraArrayVector4(N, TEXT("User.DropPosRadius"));
		const TArray<FVector4> NS = Lib::GetNiagaraArrayVector4(N, TEXT("User.DropNormalStretch"));
		const TArray<FVector4> DP = Lib::GetNiagaraArrayVector4(N, TEXT("User.DropDirPend"));
		const TArray<FVector4> IP = Lib::GetNiagaraArrayVector4(N, TEXT("User.ImpactPosRadius"));
		if (TestTrue(TEXT("monde : tableaux de 3 et 2"), PR.Num() == 3 && NS.Num() == 3 && DP.Num() == 3 && IP.Num() == 2))
		{
			double MaxP = 0, MaxR = 0, MaxD = 0;
			for (int32 I = 0; I < 3; ++I)
			{
				const FVector4f& S = Frame.PosRadius[I];
				MaxP = FMath::Max(MaxP, FVector::Dist(FVector(PR[I]), T.TransformPosition(FVector(S.X, S.Y, S.Z))));
				MaxR = FMath::Max(MaxR, FMath::Abs(PR[I].W - 2.0 * S.W));
				const FVector4f& D = Frame.DirPend[I];
				MaxD = FMath::Max(MaxD, FVector::Dist(FVector(DP[I]), T.TransformVectorNoScale(FVector(D.X, D.Y, D.Z))));
				MaxD = FMath::Max(MaxD, FMath::Abs(DP[I].W - D.W));
			}
			TestTrue(FString::Printf(TEXT("monde : positions (%.2g)"), MaxP), MaxP < 1e-3);
			TestTrue(FString::Printf(TEXT("monde : rayons × 2 (%.2g)"), MaxR), MaxR < 1e-5);
			TestTrue(FString::Printf(TEXT("monde : directions tournées, facteur pendant intact (%.2g)"), MaxD), MaxD < 1e-5);
			TestTrue(TEXT("monde : impact transformé"), FVector::Dist(FVector(IP[0]), T.TransformPosition(FVector(5, 6, 7))) < 1e-3);
		}
	}

	// 3. système d'éclaboussures (impacts seuls) : seuls ses paramètres sont écrits
	{
		UNiagaraComponent* N = MakeNiagara(false, true, false);
		const int32 Written = UDropSweatNiagaraBridge::PushFrame(N, Frame, FTransform::Identity, true, true, 1.f, 0.f);
		TestEqual(TEXT("impacts seuls : 4 paramètres écrits"), Written, 4);
		TestEqual(TEXT("impacts seuls : ImpactCount"), IntParam(N, TEXT("User.ImpactCount")), 2);
	}

	// 4. sans composant Niagara : rien, sans erreur
	TestEqual(TEXT("composant nul : aucun paramètre"), UDropSweatNiagaraBridge::PushFrame(nullptr, Frame, FTransform::Identity, true, true, 1.f, 0.f), 0);
	return true;
}

// Systèmes d'exemple générés par le commandlet (NS_DropSweat_Drops, NS_DropSweat_Splash) : présents, scripts VM compilés
// enregistrés, paramètres User.* du contrat déclarés ; poses des gouttes poussées = UDropSweatComponent::ComputeDropTransform.
// La simulation elle-même est vérifiée en mode capture (build.ps1 -Shots -Niagara drops|splash) : -nullrhi ne simule pas.
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatNiagaraAssetsTest, "DropSweat.Niagara.Assets", TestFlags)
bool FDropSweatNiagaraAssetsTest::RunTest(const FString& Parameters)
{
	using Lib = UNiagaraDataInterfaceArrayFunctionLibrary;
	FDropSweatFrame Frame = MakeFrame();
	for (int32 I = 0; I < Frame.Num; ++I) Frame.Kind[I] = uint8(I == 2);

	auto Load = [&](const TCHAR* Path) -> UNiagaraComponent*
	{
		UNiagaraSystem* System = LoadObject<UNiagaraSystem>(nullptr, Path);
		if (!TestNotNull(FString::Printf(TEXT("%s présent (build.ps1 -Content)"), Path), System)) return nullptr;
		TArray<UNiagaraScript*> Scripts = { System->GetSystemSpawnScript(), System->GetSystemUpdateScript() };
		for (const FNiagaraEmitterHandle& H : System->GetEmitterHandles())
		{
			if (FVersionedNiagaraEmitterData* Data = H.GetEmitterData()) Data->GetScripts(Scripts, true);
		}
		int32 Valid = 0;
		for (const UNiagaraScript* S : Scripts) Valid += S && S->GetVMExecutableData().IsValid() ? 1 : 0;
		TestEqual(FString::Printf(TEXT("%s : scripts VM compilés"), Path), Valid, Scripts.Num());
		TestEqual(FString::Printf(TEXT("%s : un émetteur"), Path), System->GetEmitterHandles().Num(), 1);
		UNiagaraComponent* N = NewObject<UNiagaraComponent>(GetTransientPackage(), NAME_None, RF_Transient);
		N->SetAsset(System);
		return N;
	};

	// 1. gouttes : poses complètes, une particule par goutte
	if (UNiagaraComponent* N = Load(TEXT("/DropSweat/Niagara/NS_DropSweat_Drops.NS_DropSweat_Drops")))
	{
		FDropSweatNiagaraParams P;
		P.Resolve(N);
		TestTrue(TEXT("Drops : DropCount, DropPosition, DropRotation, DropScale, DropKind, LightDir"),
			P.bDropCount && P.bDropPosition && P.bDropRotation && P.bDropScale && P.bDropKind && P.bLightDir);
		TestEqual(TEXT("Drops : 6 paramètres du contrat"), P.Num(), 6);
		FDropSweatNiagaraPush Args;
		Args.ToSpace = FTransform(FRotator(10, 90, 0), FVector(100, 200, 300), FVector(2.0));
		Args.bDrops = true;
		Args.ContactAngle = 70.0;
		Args.CapContactAngle = 90.0;
		Args.LightDir = FVector(0, 0, 2);
		TestEqual(TEXT("Drops : 6 paramètres écrits"), UDropSweatNiagaraBridge::PushFrame(N, Frame, Args, &P), 6);
		TestEqual(TEXT("Drops : DropCount"), IntParam(N, TEXT("User.DropCount")), 3);
		const TArray<FVector> Pos = Lib::GetNiagaraArrayPosition(N, TEXT("User.DropPosition"));
		const TArray<FQuat> Rot = Lib::GetNiagaraArrayQuat(N, TEXT("User.DropRotation"));
		const TArray<FVector> Scale = Lib::GetNiagaraArrayVector(N, TEXT("User.DropScale"));
		const TArray<int32> Kind = Lib::GetNiagaraArrayInt32(N, TEXT("User.DropKind"));
		if (TestTrue(TEXT("Drops : quatre tableaux de 3"), Pos.Num() == 3 && Rot.Num() == 3 && Scale.Num() == 3 && Kind.Num() == 3))
		{
			double MaxP = 0, MaxS = 0, MaxA = 0;
			for (int32 I = 0; I < 3; ++I)
			{
				const FTransform X = UDropSweatComponent::ComputeDropTransform(Frame, I, Args.ContactAngle, Args.CapContactAngle) * Args.ToSpace;
				MaxP = FMath::Max(MaxP, FVector::Dist(Pos[I], X.GetTranslation()));
				MaxS = FMath::Max(MaxS, (Scale[I] - X.GetScale3D()).GetAbsMax());
				MaxA = FMath::Max(MaxA, FMath::RadiansToDegrees(Rot[I].AngularDistance(X.GetRotation())));
				TestEqual(FString::Printf(TEXT("Drops : DropKind[%d]"), I), Kind[I], I == 2 ? 1 : 0);
			}
			TestTrue(FString::Printf(TEXT("Drops : positions (%.2g cm)"), MaxP), MaxP < 1e-3);
			TestTrue(FString::Printf(TEXT("Drops : échelles (%.2g)"), MaxS), MaxS < 1e-5);
			TestTrue(FString::Printf(TEXT("Drops : rotations (%.2g°)"), MaxA), MaxA < 0.05);
		}
		const FVector3f L = N->GetOverrideParameters().GetParameterValue<FVector3f>(FNiagaraVariableBase(FNiagaraTypeDefinition::GetVec3Def(), TEXT("User.LightDir")));
		TestTrue(TEXT("Drops : LightDir normalisée"), FVector3f::Dist(L, FVector3f(0, 0, 1)) < 1e-6f);
	}

	// 2. éclaboussures : impacts en position et normale unité
	if (UNiagaraComponent* N = Load(TEXT("/DropSweat/Niagara/NS_DropSweat_Splash.NS_DropSweat_Splash")))
	{
		FDropSweatNiagaraParams P;
		P.Resolve(N);
		TestTrue(TEXT("Splash : ImpactCount, ImpactPosition, ImpactDirection, LightDir"), P.bImpactCount && P.bImpactPosition && P.bImpactDirection && P.bLightDir);
		TestEqual(TEXT("Splash : 4 paramètres du contrat"), P.Num(), 4);
		FDropSweatNiagaraPush Args;
		Args.ToSpace = FTransform(FRotator(0, 90, 0), FVector(100, 200, 300), FVector(2.0));
		Args.bImpacts = true;
		TestEqual(TEXT("Splash : 4 paramètres écrits"), UDropSweatNiagaraBridge::PushFrame(N, Frame, Args, &P), 4);
		TestEqual(TEXT("Splash : ImpactCount"), IntParam(N, TEXT("User.ImpactCount")), 2);
		const TArray<FVector> Pos = Lib::GetNiagaraArrayPosition(N, TEXT("User.ImpactPosition"));
		const TArray<FVector> Dir = Lib::GetNiagaraArrayVector(N, TEXT("User.ImpactDirection"));
		if (TestTrue(TEXT("Splash : deux tableaux de 2"), Pos.Num() == 2 && Dir.Num() == 2))
		{
			TestTrue(TEXT("Splash : position transformée"), FVector::Dist(Pos[1], Args.ToSpace.TransformPosition(FVector(-1, 0, 2))) < 1e-3);
			TestTrue(TEXT("Splash : normale tournée, unité"), FVector::Dist(Dir[0], Args.ToSpace.TransformVectorNoScale(FVector(0, 1, 0))) < 1e-5);
		}
	}
	return true;
}

// Support à l'échelle négative ou inégale : une normale suit l'inverse transposée, une direction la transformation même.
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatNiagaraScaleTest, "DropSweat.Niagara.HostScale", TestFlags)
bool FDropSweatNiagaraScaleTest::RunTest(const FString& Parameters)
{
	using Lib = UNiagaraDataInterfaceArrayFunctionLibrary;
	FDropSweatFrame Frame = MakeFrame();
	const FVector3f Nl = FVector3f(0.3f, -0.5f, 0.8f).GetSafeNormal(), Dl = FVector3f(0.8f, 0.f, -0.3f).GetSafeNormal();
	for (int32 I = 0; I < Frame.Num; ++I)
	{
		Frame.Kind[I] = uint8(I == 2); // la troisième vole : sa « normale » est sa vitesse
		Frame.NormalStretch[I] = FVector4f(Nl.X, Nl.Y, Nl.Z, 1.f);
		Frame.DirPend[I] = FVector4f(Dl.X, Dl.Y, Dl.Z, 0.f);
	}
	Frame.Impacts[0].Normal = FVector(Nl);
	for (const FVector& Scale : { FVector(1, 1, -1), FVector(-2, 1, 1), FVector(1, 3, 0.5) })
	{
		const FTransform T(FRotator(20, 90, 10), FVector(1, 2, 3), Scale);
		UNiagaraComponent* N = MakeNiagara(true, true, false);
		UDropSweatNiagaraBridge::PushFrame(N, Frame, T, true, true, 1.f, 0.f);
		const TArray<FVector4> NS = Lib::GetNiagaraArrayVector4(N, TEXT("User.DropNormalStretch"));
		const TArray<FVector4> DP = Lib::GetNiagaraArrayVector4(N, TEXT("User.DropDirPend"));
		const TArray<FVector4> ImN = Lib::GetNiagaraArrayVector4(N, TEXT("User.ImpactNormal"));
		if (!TestTrue(TEXT("tableaux"), NS.Num() == 3 && DP.Num() == 3 && ImN.Num() == 2)) continue;
		const FVector WantN = T.TransformVectorNoScale(FVector(Nl) / Scale).GetSafeNormal();
		const FVector WantV = T.TransformVector(FVector(Nl)).GetSafeNormal();
		const FVector WantD = T.TransformVector(FVector(Dl)).GetSafeNormal();
		const FString S = Scale.ToCompactString();
		TestTrue(FString::Printf(TEXT("%s : normale d'une goutte posée"), *S), FVector::Dist(FVector(NS[0]), WantN) < 1e-5);
		TestTrue(FString::Printf(TEXT("%s : vitesse d'une goutte en vol"), *S), FVector::Dist(FVector(NS[2]), WantV) < 1e-5);
		TestTrue(FString::Printf(TEXT("%s : direction de coulure"), *S), FVector::Dist(FVector(DP[0]), WantD) < 1e-5);
		TestTrue(FString::Printf(TEXT("%s : normale d'impact"), *S), FVector::Dist(FVector(ImN[0]), WantN) < 1e-5);
	}
	return true;
}

#endif
