// Étape 4.3 : supports sans UV propres. Variante du personnage aux UV de texture repliées (SK_CharacterUV), carte des
// traînées dans le second canal (DS_CharacterSweatUV, META.uvChannel = 1).
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatBindingBuilder.h"
#include "Engine/SkeletalMesh.h"
#include "Materials/MaterialInterface.h"
#include "Misc/AutomationTest.h"
#include "Rendering/SkeletalMeshLODModel.h"
#include "Rendering/SkeletalMeshModel.h"
#include "UObject/Package.h"

#if WITH_DEV_AUTOMATION_TESTS

namespace
{
	constexpr EAutomationTestFlags TestFlags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ProductFilter;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDropSweatUVChannelTest, "DropSweat.UV.Channel", TestFlags)
bool FDropSweatUVChannelTest::RunTest(const FString& Parameters)
{
	UDropSweatBinding* Binding = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/Character/DSB_CharacterUV.DSB_CharacterUV"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	USkeletalMesh* Mesh = Binding ? Cast<USkeletalMesh>(Binding->Mesh.LoadSynchronous()) : nullptr;
	if (!TestTrue(TEXT("DSB_CharacterUV et SK_CharacterUV présents (pnpm character --uv, puis unreal/build.ps1 -Content)"), Binding && Mesh && Binding->Asset && Binding->Asset->IsValidFile())) return false;
	UDropSweatAsset* Asset = Binding->Asset;
	TestEqual(TEXT("canal d'UV de la boucle (META.uvChannel)"), Asset->UVChannel, 1);
	const FSkeletalMeshModel* Model = Mesh->GetImportedModel();
	TestTrue(TEXT("SK_CharacterUV : deux canaux d'UV importés"), Model && Model->LODModels.Num() > 0 && Model->LODModels[0].NumTexCoords >= 2);

	// liaison reconstruite : les UV du second canal du maillage sont celles du bake (PXUV), au flottant près
	FString Error;
	FDropSweatSpaceMatch Match;
	UDropSweatBinding* Fresh = NewObject<UDropSweatBinding>(GetTransientPackage());
	if (TestTrue(TEXT("liaison sur SK_CharacterUV"), DropSweatBindingBuilder::Build(Asset, Mesh, Fresh, Error, &Match)))
	{
		AddInfo(FString::Printf(TEXT("résidu %.4f cm, écart d'UV (canal 1) %.3g, %d candidats ex aequo"), Match.MaxResidual, Match.UVMismatch, Match.Ties));
		TestTrue(TEXT("écart d'UV du canal 1 au bake < 1e-5"), Match.UVMismatch >= 0 && Match.UVMismatch < 1e-5);
	}
	// le canal 0 (UV de texture repliées) ne correspond pas à la carte : écart mesuré pour comparaison
	{
		FDropSweatMeshSample Sample0;
		TArray<TArray<FVector2f, TInlineAllocator<2>>> ProxyUVs;
		DropSweatBindingBuilder::ProxyVertexUVs(Asset->GetFile(), ProxyUVs);
		FDropSweatSpaceMatch M0;
		if (DropSweatBindingBuilder::SampleMesh(Mesh, 0, Sample0, Error) && DropSweatBindingBuilder::FindSpace(Asset->GetFile().Positions, ProxyUVs, Sample0, 0.05, M0))
		{
			AddInfo(FString::Printf(TEXT("écart d'UV au canal 0 (UV de texture repliées) : %.3g"), M0.UVMismatch));
			TestTrue(TEXT("canal 0 : UV différentes de la carte"), M0.UVMismatch > 1e-2);
		}
	}
	// maillage sans le second canal (personnage d'origine) : refus explicite
	USkeletalMesh* Plain = LoadObject<USkeletalMesh>(nullptr, TEXT("/Game/DropSweatDemo/Character/SK_Character.SK_Character"), nullptr, LOAD_NoWarn | LOAD_Quiet);
	if (TestNotNull(TEXT("SK_Character"), Plain))
	{
		FString PlainError;
		UDropSweatBinding* Refused = NewObject<UDropSweatBinding>(GetTransientPackage());
		TestFalse(TEXT("liaison refusée sur un maillage sans UV1"), DropSweatBindingBuilder::Build(Asset, Plain, Refused, PlainError));
		TestTrue(FString::Printf(TEXT("message : %s"), *PlainError), PlainError.Contains(TEXT("canal d'UV 1")));
	}
	// matériau hôte : paramètre du canal présent, 0 par défaut (le composant le règle depuis l'asset)
	UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
	float Default = -1.f;
	TestTrue(TEXT("M_DropSweat_DemoHost : DropSweat_UVChannel"), Host && Host->GetScalarParameterDefaultValue(FHashedMaterialParameterInfo(TEXT("DropSweat_UVChannel")), Default));
	TestEqual(TEXT("DropSweat_UVChannel par défaut"), Default, 0.f);
	// étirement des UV (lot 6.4e.0) : rectangle de 40 × 10 cm sur l'image entière, puis atlas du personnage (UV carrées)
	FDropSweatFile Rect;
	Rect.Positions = { { 0, 0, 0 }, { 0.4f, 0, 0 }, { 0.4f, 0.1f, 0 }, { 0, 0.1f, 0 } };
	Rect.Indices = { 0, 1, 2, 0, 2, 3 };
	Rect.CornerUV = { { 0, 0 }, { 1, 0 }, { 1, 1 }, { 0, 0 }, { 1, 1 }, { 0, 1 } };
	Rect.Meta.MetersPerUV = 0.2;
	const FVector2d Stretch = Rect.UVStretch();
	TestNearlyEqual(TEXT("étirement selon U d'un rectangle"), Stretch.X, 2.0, 0.02);
	TestNearlyEqual(TEXT("étirement selon V d'un rectangle"), Stretch.Y, 0.5, 0.005);
	TestTrue(TEXT("UV de l'atlas : carrées"), Asset->UVStretch == FVector2f(1.f, 1.f));
	TestTrue(TEXT("M_DropSweat_DemoHost : DropSweat_UVStretchU"), Host && Host->GetScalarParameterDefaultValue(FHashedMaterialParameterInfo(TEXT("DropSweat_UVStretchU")), Default));
	TestEqual(TEXT("DropSweat_UVStretchU par défaut"), Default, 1.f);
	return true;
}

#endif
