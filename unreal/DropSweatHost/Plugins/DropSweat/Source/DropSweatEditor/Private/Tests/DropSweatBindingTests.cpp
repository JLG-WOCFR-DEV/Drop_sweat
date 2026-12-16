// Jalon 3.4 : recherche de conversion de repère (PLAN §8.7) et orientation des maillages de gouttes générés.
#include "ContentBrowserMenuContexts.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatBindingBuilder.h"
#include "DropSweatEditorMenu.h"
#include "DropSweatFile.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "ToolMenus.h"
#include "UObject/Package.h"
#include "DropSweatMeshes.h"
#include "DropSweatTestUtil.h"
#include "MeshDescription.h"
#include "Misc/AutomationTest.h"
#include "StaticMeshAttributes.h"
#include "StaticMeshOperations.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;

	/** Maillage de test : proxy transformé par `K`, ordre mélangé, sommets dupliqués (coutures). */
	FDropSweatMeshSample Transformed(const FDropSweatFile& File, const TArray<TArray<FVector2f, TInlineAllocator<2>>>& UVs, const FDropSweatSpace& K, const FVector3f& Shift)
	{
		FDropSweatMeshSample S;
		const int32 N = File.NumVerts();
		for (int32 R = 0; R < N; ++R)
		{
			const int32 I = int32((int64(R) * 7919) % N); // permutation (7919 premier, N non multiple)
			const FVector3d P = K.Point(File.Positions[I].X, File.Positions[I].Y, File.Positions[I].Z);
			const int32 Copies = (I % 5 == 0) ? 2 : 1;
			for (int32 C = 0; C < Copies; ++C)
			{
				S.Positions.Add(FVector3f(P) + Shift);
				S.UVs.Add(UVs[I]);
				S.VertexIds.Add(S.VertexIds.Num());
			}
		}
		return S;
	}
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatFindSpaceTest, "DropSweat.Binding.FindSpace", TestFlags)
bool FDropSweatFindSpaceTest::RunTest(const FString& Parameters)
{
	TArray<uint8> Bytes;
	FDropSweatFile File;
	FString Error;
	if (!TestTrue(TEXT("fichier de référence"), DropSweatTest::LoadGolden(TEXT("sphere-sweat.dsweat"), Bytes) && FDropSweatFile::Decode(Bytes, File, Error))) return false;
	TArray<TArray<FVector2f, TInlineAllocator<2>>> UVs;
	DropSweatBindingBuilder::ProxyVertexUVs(File, UVs);
	TestEqual(TEXT("UV par sommet du proxy"), UVs.Num(), File.NumVerts());

	TArray<FDropSweatSpace> Known;
	{
		FDropSweatSpace K;
		K.Axis = FIntVector3(2, 0, 1); K.Sign = FVector3f(-1.f, 1.f, -1.f); K.Scale = 100.0;
		Known.Add(K);
		K.Axis = FIntVector3(0, 2, 1); K.Sign = FVector3f(1.f, 1.f, 1.f); K.Scale = 100.0; // glTF → Unreal (Interchange)
		Known.Add(K);
		K.Axis = FIntVector3(1, 2, 0); K.Sign = FVector3f(1.f, 1.f, 1.f); K.Scale = 1.0;
		Known.Add(K);
	}
	for (const FDropSweatSpace& K : Known)
	{
		const FString Name = FString::Printf(TEXT("axes (%d, %d, %d), signes (%g, %g, %g), échelle %g"), K.Axis.X, K.Axis.Y, K.Axis.Z, K.Sign.X, K.Sign.Y, K.Sign.Z, K.Scale);
		const double Tol = 0.05 * K.Scale / 100.0;
		// avec UV : la conversion exacte est retrouvée malgré les symétries de la sphère et du sol
		FDropSweatSpaceMatch M;
		if (TestTrue(Name + TEXT(" : trouvée"), DropSweatBindingBuilder::FindSpace(File.Positions, UVs, Transformed(File, UVs, K, FVector3f::ZeroVector), Tol, M)))
		{
			double Gap = 0;
			for (const FVector3f& P : File.Positions) Gap = FMath::Max(Gap, (M.Space.Point(P.X, P.Y, P.Z) - K.Point(P.X, P.Y, P.Z)).Size());
			TestTrue(FString::Printf(TEXT("%s : même conversion (écart %.3g, %d candidats sous la tolérance)"), *Name, Gap, M.Ties), Gap < 1e-6 * K.Scale);
			TestTrue(Name + TEXT(" : symétries présentes (plusieurs candidats)"), M.Ties > 1);
			AddInfo(FString::Printf(TEXT("%s : résidu %.3g, écart d'UV %.3g, %d candidats ex aequo"), *Name, M.MaxResidual, M.UVMismatch, M.Ties));
		}
		// maillage différent (décalé de 2 mm) : échec explicite
		FDropSweatSpaceMatch Bad;
		TestFalse(Name + TEXT(" : maillage décalé refusé"), DropSweatBindingBuilder::FindSpace(File.Positions, UVs,
			Transformed(File, UVs, K, FVector3f(0.2f * float(K.Scale / 100.0), 0, 0)), Tol, Bad));
	}
	return true;
}

// Lot 6.3b : une liaison refusée dit quel maillage corriger et pourquoi (maillage étranger, canal d'UV absent).
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatBindingErrorsTest, "DropSweat.Binding.Errors", TestFlags)
bool FDropSweatBindingErrorsTest::RunTest(const FString& Parameters)
{
	UDropSweatAsset* Ledge = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/DS_LedgeStorm.DS_LedgeStorm"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	UStaticMesh* Plant = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/DropSweatDemo/Plant/plant/StaticMeshes/SM_Plant.SM_Plant"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	UDropSweatAsset* UVAsset = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/Character/DS_CharacterSweatUV.DS_CharacterSweatUV"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	USkeletalMesh* Plain = LoadObject<USkeletalMesh>(nullptr, TEXT("/Game/DropSweatDemo/Character/SK_Character.SK_Character"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	if (!TestTrue(TEXT("contenu de démonstration présent (unreal/build.ps1 -Content)"), Ledge && Plant && UVAsset && Plain)) return false;

	// boucle du rebord sur la plante : aucun repère ne fait coïncider les deux
	FString Error;
	UDropSweatBinding* Foreign = NewObject<UDropSweatBinding>(GetTransientPackage());
	TestFalse(TEXT("maillage étranger refusé"), DropSweatBindingBuilder::Build(Ledge, Plant, Foreign, Error));
	AddInfo(FString::Printf(TEXT("maillage étranger : %s"), *Error));
	TestTrue(TEXT("message : nom du maillage"), Error.Contains(TEXT("SM_Plant")));
	TestTrue(TEXT("message : nom de la boucle"), Error.Contains(TEXT("DS_LedgeStorm")));
	TestTrue(TEXT("message : cause (résidu)"), Error.Contains(TEXT("résidu")));

	// carte dans UV1, maillage sans second canal
	Error.Reset();
	UDropSweatBinding* NoUV = NewObject<UDropSweatBinding>(GetTransientPackage());
	TestFalse(TEXT("canal d'UV absent refusé"), DropSweatBindingBuilder::Build(UVAsset, Plain, NoUV, Error));
	AddInfo(FString::Printf(TEXT("canal absent : %s"), *Error));
	TestTrue(TEXT("message : nom du maillage"), Error.Contains(TEXT("SK_Character")));
	TestTrue(TEXT("message : canal en cause"), Error.Contains(TEXT("canal d'UV 1")));
	return true;
}

// Lot 6.3b : l'action « Lier à un maillage… » est déclarée sur le menu contextuel des assets DropSweat, et n'apparaît
// qu'avec un seul asset sélectionné. Le vrai menu n'est pas généré : d'autres extensions (PluginBrowser) y attendent un
// Content Browser ouvert. La section est jouée dans un menu propre au test ; la fenêtre de choix du maillage n'est pas
// ouverte (éditeur sans fenêtre).
IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatBindMenuTest, "DropSweat.Binding.Menu", TestFlags)
bool FDropSweatBindMenuTest::RunTest(const FString& Parameters)
{
	UToolMenus* Menus = UToolMenus::TryGet();
	UDropSweatAsset* Ledge = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/DS_LedgeStorm.DS_LedgeStorm"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	if (!TestNotNull(TEXT("UToolMenus"), Menus) || !TestNotNull(TEXT("DS_LedgeStorm (unreal/build.ps1 -Content)"), Ledge)) return false;
	// extension enregistrée par le module sur ContentBrowser.AssetContextMenu.DropSweatAsset
	UToolMenu* Extension = Menus->ExtendMenu(*(FString(TEXT("ContentBrowser.AssetContextMenu.")) + UDropSweatAsset::StaticClass()->GetName()));
	FToolMenuSection* Actions = Extension ? Extension->FindSection(TEXT("GetAssetActions")) : nullptr;
	TestTrue(TEXT("section GetAssetActions étendue par le module"), Actions && Actions->Blocks.Num() > 0);

	const FName TestMenu(TEXT("DropSweat.Tests.BindMenu"));
	if (!Menus->IsMenuRegistered(TestMenu))
	{
		UToolMenu* M = Menus->RegisterMenu(TestMenu);
		M->AddSection(TEXT("GetAssetActions")).AddDynamicEntry(NAME_None, FNewToolMenuSectionDelegate::CreateStatic(&DropSweatEditorMenu::AddBindEntry));
	}
	auto HasEntry = [&](TArray<FAssetData> Selection)
	{
		UContentBrowserAssetContextMenuContext* Context = NewObject<UContentBrowserAssetContextMenuContext>();
		Context->SelectedAssets = MoveTemp(Selection);
		UToolMenu* M = Menus->GenerateMenu(TestMenu, FToolMenuContext(Context));
		FToolMenuSection* Section = M ? M->FindSection(TEXT("GetAssetActions")) : nullptr;
		return Section && Section->FindEntry(DropSweatEditorMenu::BindEntryName) != nullptr;
	};
	TestTrue(TEXT("entrée « Lier à un maillage… » avec un asset sélectionné"), HasEntry({ FAssetData(Ledge) }));
	TestFalse(TEXT("pas d'entrée avec deux assets"), HasEntry({ FAssetData(Ledge), FAssetData(Ledge) }));
	Menus->RemoveMenu(TestMenu);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatMeshWindingTest, "DropSweat.Meshes.Winding", TestFlags)
bool FDropSweatMeshWindingTest::RunTest(const FString& Parameters)
{
	for (int32 Kind = 0; Kind < 2; ++Kind)
	{
		FMeshDescription MD;
		if (Kind == 0) DropSweatMeshes::BuildCap(MD, 6, 16, 70.0);
		else DropSweatMeshes::BuildSphere(MD, 8, 12);
		FStaticMeshAttributes Attr(MD);
		Attr.RegisterTriangleNormalAndTangentAttributes();
		FStaticMeshOperations::ComputeTriangleTangentsAndNormals(MD);
		TTriangleAttributesConstRef<FVector3f> Faces = Attr.GetTriangleNormals();
		TVertexInstanceAttributesConstRef<FVector3f> Normals = Attr.GetVertexInstanceNormals();
		int32 Agree = 0, Disagree = 0;
		for (const FTriangleID T : MD.Triangles().GetElementIDs())
		{
			FVector3f Sum = FVector3f::ZeroVector;
			for (const FVertexInstanceID I : MD.GetTriangleVertexInstances(T)) Sum += Normals[I];
			(FVector3f::DotProduct(Faces[T], Sum) > 0 ? Agree : Disagree) += 1;
		}
		const TCHAR* Name = Kind == 0 ? TEXT("calotte") : TEXT("sphère");
		TestEqual(FString::Printf(TEXT("%s : faces orientées comme les normales (%d bonnes)"), Name, Agree), Disagree, 0);
		TestTrue(FString::Printf(TEXT("%s : triangles"), Name), Agree > 0);
	}
	TestEqual(TEXT("hauteur de calotte à 90°"), DropSweatMeshes::CapHeight(90.0), 1.0, 1e-12);
	return true;
}

#endif
