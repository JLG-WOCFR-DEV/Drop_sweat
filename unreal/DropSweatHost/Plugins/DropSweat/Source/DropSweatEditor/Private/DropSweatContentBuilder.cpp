#include "DropSweatContentBuilder.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "DropSweatAssetFactory.h"
#include "DropSweatFile.h"
#include "DropSweatMaterialCode.h"
#include "DropSweatMeshes.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "MaterialEditingLibrary.h"
#include "MaterialShared.h"
#include "Materials/Material.h"
#include "Materials/MaterialExpressionAdd.h"
#include "Materials/MaterialExpressionComponentMask.h"
#include "Materials/MaterialExpressionConstant.h"
#include "Materials/MaterialExpressionConstant3Vector.h"
#include "Materials/MaterialExpressionCustom.h"
#include "Materials/MaterialExpressionFresnel.h"
#include "Materials/MaterialExpressionFunctionInput.h"
#include "Materials/MaterialExpressionFunctionOutput.h"
#include "Materials/MaterialExpressionLinearInterpolate.h"
#include "Materials/MaterialExpressionLocalPosition.h"
#include "Materials/MaterialExpressionDivide.h"
#include "Materials/MaterialExpressionVertexNormalWS.h"
#include "Materials/MaterialExpressionMaterialFunctionCall.h"
#include "Materials/MaterialExpressionMultiply.h"
#include "Materials/MaterialExpressionPerInstanceCustomData.h"
#include "Materials/MaterialExpressionPixelDepth.h"
#include "Materials/MaterialExpressionPixelNormalWS.h"
#include "Materials/MaterialExpressionPreSkinnedNormal.h"
#include "Materials/MaterialExpressionScalarParameter.h"
#include "Materials/MaterialExpressionSceneColor.h"
#include "Materials/MaterialExpressionSubtract.h"
#include "Materials/MaterialExpressionTextureCoordinate.h"
#include "Materials/MaterialExpressionTextureObjectParameter.h"
#include "Materials/MaterialExpressionTextureSampleParameter2D.h"
#include "Materials/MaterialExpressionTransform.h"
#include "Materials/MaterialExpressionTransformPosition.h"
#include "Materials/MaterialExpressionUtils.h"
#include "Materials/MaterialExpressionVectorParameter.h"
#include "Materials/MaterialExpressionVertexInterpolator.h"
#include "Materials/MaterialFunction.h"
#include "Materials/MaterialInstanceConstant.h"
#include "ImageCore.h"
#include "ImageUtils.h"
#include "MeshDescription.h"
#include "Misc/App.h"
#include "Misc/PackageName.h"
#include "RHIShaderPlatform.h"
#include "UObject/Linker.h"
#include "UObject/Package.h"
#include "UObject/SavePackage.h"

using namespace DropSweatContent;

namespace
{
	template <typename T>
	T* FindOrCreate(const FString& PackageName, FReport& Report)
	{
		if (!PackageName.StartsWith(FString(Root) + TEXT("/")))
		{
			Report.Errors.Add(FString::Printf(TEXT("%s hors de %s : refusé"), *PackageName, Root));
			return nullptr;
		}
		const FString AssetName = FPackageName::GetLongPackageAssetName(PackageName);
		const FString ObjectPath = PackageName + TEXT(".") + AssetName;
		if (T* Existing = FindObject<T>(nullptr, *ObjectPath)) return Existing;
		if (FPackageName::DoesPackageExist(PackageName))
		{
			if (T* Loaded = LoadObject<T>(nullptr, *ObjectPath, nullptr, LOAD_NoWarn)) return Loaded;
			Report.Errors.Add(FString::Printf(TEXT("%s existe mais ne contient pas de %s : laissé tel quel"), *PackageName, *T::StaticClass()->GetName()));
			return nullptr;
		}
		UPackage* Package = CreatePackage(*PackageName);
		Package->FullyLoad();
		T* Asset = NewObject<T>(Package, T::StaticClass(), FName(*AssetName), RF_Public | RF_Standalone | RF_Transactional);
		FAssetRegistryModule::AssetCreated(Asset);
		return Asset;
	}

	template <typename T>
	T* Node(UMaterial* M, int32 X, int32 Y)
	{
		return Cast<T>(UMaterialEditingLibrary::CreateMaterialExpression(M, T::StaticClass(), X, Y));
	}

	template <typename T>
	T* Node(UMaterialFunction* F, int32 X, int32 Y)
	{
		return Cast<T>(UMaterialEditingLibrary::CreateMaterialExpressionInFunction(F, T::StaticClass(), X, Y));
	}

	struct FPin
	{
		UMaterialExpression* Expression = nullptr;
		int32 Output = 0;
		FPin() = default;
		FPin(UMaterialExpression* E, int32 O = 0) : Expression(E), Output(O) {}
	};

	template <typename TOwner>
	UMaterialExpressionScalarParameter* Scalar(TOwner* Owner, const TCHAR* Name, float Default, int32 X, int32 Y)
	{
		auto* P = Node<UMaterialExpressionScalarParameter>(Owner, X, Y);
		P->ParameterName = Name;
		P->DefaultValue = Default;
		P->Group = TEXT("DropSweat");
		return P;
	}

	template <typename TOwner>
	UMaterialExpressionVectorParameter* Vector(TOwner* Owner, const TCHAR* Name, const FLinearColor& Default, int32 X, int32 Y)
	{
		auto* P = Node<UMaterialExpressionVectorParameter>(Owner, X, Y);
		P->ParameterName = Name;
		P->DefaultValue = Default;
		P->Group = TEXT("DropSweat");
		return P;
	}

	template <typename TOwner>
	UMaterialExpressionConstant* Const(TOwner* Owner, float V, int32 X, int32 Y)
	{
		auto* C = Node<UMaterialExpressionConstant>(Owner, X, Y);
		C->R = V;
		return C;
	}

	/** Nœud Custom : corps HLSL, entrées nommées, sorties additionnelles. */
	template <typename TOwner>
	UMaterialExpressionCustom* Custom(TOwner* Owner, const TCHAR* Description, const TCHAR* Code, ECustomMaterialOutputType Type,
		const TArray<TPair<const TCHAR*, FPin>>& Inputs, const TArray<TPair<const TCHAR*, ECustomMaterialOutputType>>& Outputs, int32 X, int32 Y)
	{
		auto* C = Node<UMaterialExpressionCustom>(Owner, X, Y);
		C->Description = Description;
		C->Code = Code;
		C->OutputType = Type;
		C->Inputs.Reset();
		for (const auto& In : Inputs)
		{
			FCustomInput& I = C->Inputs.AddDefaulted_GetRef();
			I.InputName = In.Key;
			I.Input.Connect(In.Value.Output, In.Value.Expression);
		}
		C->AdditionalOutputs.Reset();
		for (const auto& Out : Outputs)
		{
			FCustomOutput& O = C->AdditionalOutputs.AddDefaulted_GetRef();
			O.OutputName = Out.Key;
			O.OutputType = Out.Value;
		}
		C->RebuildOutputs();
		return C;
	}

	/** Axe d'instance en monde (calculé au sommet, interpolé) : instance (Axis) − instance (0). */
	UMaterialExpressionVertexInterpolator* InstanceAxis(UMaterial* M, const FLinearColor& Axis, UMaterialExpression* Origin, int32 X, int32 Y)
	{
		auto* C = Node<UMaterialExpressionConstant3Vector>(M, X, Y);
		C->Constant = Axis;
		auto* T = Node<UMaterialExpressionTransformPosition>(M, X + 200, Y);
		T->TransformSourceType = TRANSFORMPOSSOURCE_Instance;
		T->TransformType = TRANSFORMPOSSOURCE_World;
		T->Input.Connect(0, C);
		auto* D = Node<UMaterialExpressionSubtract>(M, X + 400, Y);
		D->A.Connect(0, T);
		D->B.Connect(0, Origin);
		auto* V = Node<UMaterialExpressionVertexInterpolator>(M, X + 600, Y);
		V->Input.Connect(0, D);
		return V;
	}

	bool Compile(UMaterial* M, FReport& Report)
	{
		if (!FApp::CanEverRender())
		{
			Report.Errors.Add(FString::Printf(TEXT("%s : compilation impossible sans rendu (-AllowCommandletRendering)"), *M->GetName()));
			return false;
		}
		const TArray<FString> Errors = UMaterialEditingLibrary::RecompileMaterial(M);
		for (const FString& E : Errors) Report.Errors.Add(FString::Printf(TEXT("%s : %s"), *M->GetName(), *E));
		const FMaterialResource* Resource = M->GetMaterialResource(GMaxRHIShaderPlatform);
		const bool bComplete = Resource && Resource->GetGameThreadShaderMap() && Resource->IsGameThreadShaderMapComplete();
		if (Errors.IsEmpty() && !bComplete)
		{
			Report.Errors.Add(FString::Printf(TEXT("%s : aucune erreur signalée mais jeu de shaders incomplet"), *M->GetName()));
		}
		if (Errors.IsEmpty() && bComplete)
		{
			Report.Notes.Add(FString::Printf(TEXT("%s compilé (%s) : 0 erreur, jeu de shaders complet"), *M->GetName(),
				*LegacyShaderPlatformToShaderFormat(GMaxRHIShaderPlatform).ToString()));
		}
		return Errors.IsEmpty() && bComplete;
	}

	UStaticMesh* FillMesh(const FString& Path, FMeshDescription& MD, FReport& Report)
	{
		UStaticMesh* Mesh = FindOrCreate<UStaticMesh>(Path, Report);
		if (!Mesh) return nullptr;
		Mesh->PreEditChange(nullptr);
		Mesh->GetStaticMaterials().Reset();
		Mesh->GetStaticMaterials().Add(FStaticMaterial(nullptr, TEXT("Drop"), TEXT("Drop")));
		UStaticMesh::FBuildMeshDescriptionsParams Params;
		Params.bBuildSimpleCollision = false;
		Params.bFastBuild = false;
		Params.bCommitMeshDescription = true;
		Params.bMarkPackageDirty = true;
		if (!Mesh->BuildFromMeshDescriptions({ &MD }, Params))
		{
			Report.Errors.Add(Path + TEXT(" : construction du maillage impossible"));
			return nullptr;
		}
		Mesh->bAllowCPUAccess = false;
		Mesh->PostEditChange();
		Report.Assets.Add(Mesh);
		return Mesh;
	}
}

UStaticMesh* DropSweatContent::BuildCapMesh(const FString& Path, int32 Rings, int32 Sectors, double ContactAngleDeg, FReport& Report)
{
	FMeshDescription MD;
	DropSweatMeshes::BuildCap(MD, Rings, Sectors, ContactAngleDeg);
	UStaticMesh* Mesh = FillMesh(Path, MD, Report);
	if (Mesh) Report.Notes.Add(FString::Printf(TEXT("%s : calotte %d × %d à %.0f°, %d triangles"), *Path, Rings, Sectors, ContactAngleDeg, MD.Triangles().Num()));
	return Mesh;
}

UStaticMesh* DropSweatContent::BuildSphereMesh(const FString& Path, int32 Rings, int32 Sectors, FReport& Report)
{
	FMeshDescription MD;
	DropSweatMeshes::BuildSphere(MD, Rings, Sectors);
	UStaticMesh* Mesh = FillMesh(Path, MD, Report);
	if (Mesh) Report.Notes.Add(FString::Printf(TEXT("%s : sphère %d × %d, %d triangles"), *Path, Rings, Sectors, MD.Triangles().Num()));
	return Mesh;
}

UTexture2D* DropSweatContent::BuildDryTexture(const FString& Path, FReport& Report)
{
	UTexture2D* Tex = FindOrCreate<UTexture2D>(Path, Report);
	if (!Tex) return nullptr;
	// mêmes réglages que les cartes importées : RGBA8 nul (aucun passage)
	FDropSweatImage Dry;
	Dry.Width = Dry.Height = 1;
	Dry.Data.Init(0, 4);
	UDropSweatAssetFactory::FillWetTexture(Tex, Dry);
	Report.Assets.Add(Tex);
	return Tex;
}

UTexture2D* DropSweatContent::BuildFullMaskTexture(const FString& Path, FReport& Report, uint8 Value)
{
	UTexture2D* Tex = FindOrCreate<UTexture2D>(Path, Report);
	if (!Tex) return nullptr;
	FDropSweatImage Full;
	Full.Width = Full.Height = 1;
	Full.Data.Init(Value, 1);
	UDropSweatAssetFactory::FillMaskTexture(Tex, Full);
	Report.Assets.Add(Tex);
	return Tex;
}

UTexture2D* DropSweatContent::BuildMudTexture(const FString& Path, const FString& Png, FReport& Report)
{
	FImage Image;
	if (!FImageUtils::LoadImage(*Png, Image))
	{
		Report.Errors.Add(Png + TEXT(" illisible : lancer « pnpm mud »"));
		return nullptr;
	}
	UTexture2D* Tex = FindOrCreate<UTexture2D>(Path, Report);
	if (!Tex) return nullptr;
	Image.GammaSpace = EGammaSpace::Linear; // des données, pas une couleur : aucune conversion depuis sRGB
	Image.ChangeFormat(ERawImageFormat::BGRA8, EGammaSpace::Linear);
	Tex->PreEditChange(nullptr);
	Tex->Source.Init(Image.SizeX, Image.SizeY, 1, 1, TSF_BGRA8, Image.RawData.GetData());
	// l'ordre des taches sert de seuil : RGBA8 sans compression, comme sur le Web ; un bloc BC changerait les contours
	Tex->SRGB = false;
	Tex->CompressionSettings = TC_VectorDisplacementmap;
	Tex->MipGenSettings = TMGS_SimpleAverage;
	Tex->Filter = TF_Trilinear;
	Tex->AddressX = TA_Wrap;
	Tex->AddressY = TA_Wrap;
	Tex->PostEditChange();
	Report.Assets.Add(Tex);
	return Tex;
}

UMaterial* DropSweatContent::BuildDropMaterial(const FString& Path, bool bCompile, FReport& Report)
{
	UMaterial* M = FindOrCreate<UMaterial>(Path, Report);
	if (!M) return nullptr;
	UMaterialEditingLibrary::DeleteAllMaterialExpressions(M);
	M->PreEditChange(nullptr);
	M->MaterialDomain = MD_Surface;
	// variante « backdrop » de Three.js : surface couvrante (opacité 1) dont l'émissif est le fond lu dans la couleur
	// de scène à l'UV de la loupe, assombri au bord, plus l'éclairage spéculaire (reflets du ciel, du soleil) ; le
	// diffus est nul (couleur de base noire). Pas de passe de distorsion (voir DropShape dans DropSweatMaterialCode.h).
	M->BlendMode = BLEND_Translucent;
	// avant le flou de profondeur (lot 6.4i) : le fond est lu dans la scène avant les effets plein écran. Dessinée après
	// (réglage par défaut du moteur), la goutte recouvrirait la brume et le flou posés sur son support : un point noir.
	M->TranslucencyPass = MTP_BeforeDOF;
	M->SetShadingModel(MSM_DefaultLit);
	M->TranslucencyLightingMode = TLM_SurfacePerPixelLighting;
	M->bOutputTranslucentVelocity = true; // vecteurs de mouvement : pas de traînée TSR sur les gouttes qui glissent
	M->bScreenSpaceReflections = true;
	M->RefractionMethod = RM_None;
	M->TwoSided = false;
	// normale de la forme (DropWPO) donnée en monde
	M->bTangentSpaceNormal = false;
	bool bRecompile = false;
	for (EMaterialUsage Usage : { MATUSAGE_InstancedStaticMeshes, MATUSAGE_NiagaraMeshParticles }) UMaterialEditingLibrary::SetMaterialUsage(M, Usage, bRecompile);

	// paramètres (PLAN §5.2, lot 6.4a) : rugosité 0,03, F0 0,02 (indice 1,333), bord 0,7, fausse caustique 0,8, loupe 1, lentille 5 (6.4d.4)
	auto* Refract = Scalar(M, TEXT("DropSweat_Refract"), 1.f, -1400, 400);
	auto* Lens = Scalar(M, TEXT("DropSweat_Lens"), 5.f, -1400, 440);
	auto* Roughness = Scalar(M, TEXT("DropSweat_Roughness"), 0.03f, -1400, 300);
	auto* RimDark = Scalar(M, TEXT("DropSweat_RimDark"), 0.7f, -1400, 500);
	auto* Caustic = Scalar(M, TEXT("DropSweat_Caustic"), 0.8f, -1400, 600);
	auto* DirectLight = Scalar(M, TEXT("DropSweat_DirectLight"), 1.f, -1400, 640);
	auto* CausticGain = Scalar(M, TEXT("DropSweat_CausticGain"), 2.5f, -1400, 680);
	auto* RimSide = Scalar(M, TEXT("DropSweat_RimSide"), 1.f, -1400, 720);
	auto* RimView = Scalar(M, TEXT("DropSweat_RimView"), 0.7f, -1400, 760);
	auto* Falling = Scalar(M, TEXT("DropSweat_Falling"), 0.f, -1400, 800);
	auto* LightDir = Vector(M, TEXT("DropSweat_LightDir"), FLinearColor(0.4f, 0.5f, 0.8f, 0.f), -1400, 860);
	auto* Tint = Vector(M, TEXT("DropSweat_Tint"), FLinearColor(1.f, 1.f, 1.f, 0.f), -1400, 920);
	// diagnostic : 1 = bord en rouge et caustique en vert, 2 = UV de lecture du fond, 3 = fond seul à mi-intensité
	auto* Debug = Scalar(M, TEXT("DropSweat_Debug"), 0.f, -1400, 1000);

	auto* UV = Node<UMaterialExpressionTextureCoordinate>(M, -1400, 0);
	auto* Depth = Node<UMaterialExpressionPixelDepth>(M, -1400, 100);
	auto* Zero3 = Node<UMaterialExpressionConstant3Vector>(M, -2400, -400);
	Zero3->Constant = FLinearColor(0, 0, 0, 0);
	auto* Origin = Node<UMaterialExpressionTransformPosition>(M, -2200, -400);
	Origin->TransformSourceType = TRANSFORMPOSSOURCE_Instance;
	Origin->TransformType = TRANSFORMPOSSOURCE_World;
	Origin->Input.Connect(0, Zero3);
	auto* AxisX = InstanceAxis(M, FLinearColor(1, 0, 0, 0), Origin, -2400, -300);
	auto* AxisY = InstanceAxis(M, FLinearColor(0, 1, 0, 0), Origin, -2400, -200);
	auto* AxisZ = InstanceAxis(M, FLinearColor(0, 0, 1, 0), Origin, -2400, -100);

	// forme selon la taille (étape 5, docs/SHAPE.md) : décalage des sommets de la calotte, au sommet. Données par
	// instance écrites par le composant (UpdateInstances) : 0 fondu, 1 pendant, 2 graine, 3 asymétrie, 4 étirement,
	// 5 rayon de contact (unités de la trame), 6 gel ; 0 par défaut (Niagara) : pas de déformation
	auto* Contact = Scalar(M, TEXT("DropSweat_ContactAngle"), 90.f, -3000, 400);
	auto* Drawn = Scalar(M, TEXT("DropSweat_DrawnContact"), 90.f, -3000, 500);
	auto* Capillary = Scalar(M, TEXT("DropSweat_CapillaryLength"), 0.27f, -3000, 600);
	auto* Sag = Scalar(M, TEXT("DropSweat_Sag"), 1.f, -3000, 700);
	auto* Gravity = Vector(M, TEXT("DropSweat_Gravity"), FLinearColor(0.f, 0.f, -1.f, 0.f), -3000, 800);
	auto Data = [&](int32 Index) {
		auto* D = Node<UMaterialExpressionPerInstanceCustomData>(M, -3000, 900 + Index * 100);
		D->DataIndex = Index;
		D->ConstDefaultValue = 0.f;
		return D;
	};
	auto VertexAxis = [&](const FLinearColor& Axis, int32 Y) {
		auto* C = Node<UMaterialExpressionConstant3Vector>(M, -3200, Y);
		C->Constant = Axis;
		auto* T = Node<UMaterialExpressionTransform>(M, -3000, Y);
		T->TransformSourceType = TRANSFORMSOURCE_Instance;
		T->TransformType = TRANSFORM_World;
		T->Input.Connect(0, C);
		return T;
	};
	auto* LocalPos = Node<UMaterialExpressionLocalPosition>(M, -3000, -700);
	LocalPos->LocalOrigin = ELocalPositionOrigin::Instance;
	LocalPos->IncludedOffsets = EPositionIncludedOffsets::ExcludeOffsets;
	auto* VertexN = Node<UMaterialExpressionVertexNormalWS>(M, -3000, -600);
	auto* Wpo = Custom(M, TEXT("DropSweatDropWPO"), DropSweatMaterialCode::DropWPO, CMOT_Float3,
		{ { TEXT("UV"), FPin(UV) }, { TEXT("LocalPos"), FPin(LocalPos) }, { TEXT("VertexN"), FPin(VertexN) },
		  { TEXT("AxisX"), FPin(VertexAxis(FLinearColor(1, 0, 0, 0), -500)) }, { TEXT("AxisY"), FPin(VertexAxis(FLinearColor(0, 1, 0, 0), -400)) },
		  { TEXT("AxisZ"), FPin(VertexAxis(FLinearColor(0, 0, 1, 0), -300)) },
		  { TEXT("CPend"), FPin(Data(1)) }, { TEXT("CSeed"), FPin(Data(2)) }, { TEXT("CAsym"), FPin(Data(3)) },
		  { TEXT("CStretch"), FPin(Data(4)) }, { TEXT("CA"), FPin(Data(5)) }, { TEXT("CFrozen"), FPin(Data(6)) },
		  { TEXT("ContactDeg"), FPin(Contact) }, { TEXT("DrawnDeg"), FPin(Drawn) }, { TEXT("Capillary"), FPin(Capillary) },
		  { TEXT("Sag"), FPin(Sag) }, { TEXT("Gravity"), FPin(Gravity) }, { TEXT("Falling"), FPin(Falling) } },
		{ { TEXT("ShapeN"), CMOT_Float3 }, { TEXT("RimFz"), CMOT_Float3 } }, -2600, -500);
	auto* WpoWorld = Node<UMaterialExpressionTransform>(M, -2300, -600);
	WpoWorld->TransformSourceType = TRANSFORMSOURCE_Instance;
	WpoWorld->TransformType = TRANSFORM_World;
	WpoWorld->Input.Connect(0, Wpo);
	auto* ShapeN = Node<UMaterialExpressionVertexInterpolator>(M, -2300, -500);
	ShapeN->Input.Connect(1, Wpo);
	auto* RimFz = Node<UMaterialExpressionVertexInterpolator>(M, -2300, -400);
	RimFz->Input.Connect(2, Wpo);
	auto* Rim = Node<UMaterialExpressionComponentMask>(M, -2000, -400);
	Rim->R = true; Rim->G = false; Rim->B = false; Rim->A = false;
	Rim->Input.Connect(0, RimFz);
	auto* Frozen = Node<UMaterialExpressionComponentMask>(M, -2000, -300);
	Frozen->R = false; Frozen->G = true; Frozen->B = false; Frozen->A = false;
	Frozen->Input.Connect(0, RimFz);
	auto* LensPart = Node<UMaterialExpressionComponentMask>(M, -2000, -200);
	LensPart->R = false; LensPart->G = false; LensPart->B = true; LensPart->A = false;
	LensPart->Input.Connect(0, RimFz);

	auto* Shape = Custom(M, TEXT("DropSweatDropShape"), DropSweatMaterialCode::DropShape, CMOT_Float4,
		{ { TEXT("UV"), FPin(UV) }, { TEXT("AxisX"), FPin(AxisX) }, { TEXT("AxisY"), FPin(AxisY) }, { TEXT("AxisZ"), FPin(AxisZ) },
		  { TEXT("LightDir"), FPin(LightDir) }, { TEXT("Falling"), FPin(Falling) }, { TEXT("Depth"), FPin(Depth) }, { TEXT("Refract"), FPin(Refract) },
		  { TEXT("Lens"), FPin(Lens) }, { TEXT("LensIn"), FPin(LensPart) }, { TEXT("RimIn"), FPin(Rim) }, { TEXT("ShapeNWS"), FPin(ShapeN) } },
		{ { TEXT("SceneUV"), CMOT_Float2 } }, -1000, -200);

	// fond : couleur de scène (opaques seuls) à l'UV de la loupe (sortie 1 de DropShape)
	auto* Scene = Node<UMaterialExpressionSceneColor>(M, -1000, 300);
	Scene->InputMode = EMaterialSceneAttributeInputMode::Coordinates;
	Scene->Input.Connect(1, Shape);
	// 6.4a — Référence commune (portée à l'identique de packages/three/src/dropMaterial.ts) :
	//   sideEff   = RimSide × DirectLight
	//   bordS     = RimDark × lerp(1, lerp(0.35, 1, Shape.z * 0.5 + 0.5), sideEff)
	//   vueF      = lerp(1, lerp(1, RimView, Shape.w), RimSide)
	//   bord      = 1 − bordS × smoothstep(0.55, 1, Shape.x) × vueF
	//   caustique = Scene.rgb × Caustic × CausticGain × Shape.y × DirectLight × (1 − gel)
	auto* Emissive = Custom(M, TEXT("DropSweatEmissive"),
		TEXT("if (Debug > 2.5) return Scene.rgb * 0.5;\n")
		TEXT("if (Debug > 1.5) return float3(frac(SceneUV * 8.0), 0);\n")
		TEXT("if (Debug > 0.5) return float3(Shape.x, Shape.y, 0) * 4.0;\n")
		TEXT("float SideEff = RimSide * DirectLight;\n")
		TEXT("float BordS = RimDark * lerp(1.0, lerp(0.35, 1.0, Shape.z * 0.5 + 0.5), SideEff);\n")
		TEXT("float VueF = lerp(1.0, lerp(1.0, RimView, Shape.w), RimSide);\n")
		TEXT("float3 Behind = Tint.rgb * (1.0 - BordS * smoothstep(0.55, 1.0, Shape.x) * VueF);\n")
		// glace (dropMaterial.ts) : légère teinte en gelant, givre vers le bord apparent ensuite ; caustique éteinte
		TEXT("float Fz = min(Frozen, 1.0), Rime = saturate(Frozen - 1.0);\n")
		TEXT("float3 IceCol = lerp(float3(0.6, 0.66, 0.72), float3(0.85, 0.89, 0.94), Rime);\n")
		TEXT("float3 Iced = lerp(Scene.rgb * Behind, IceCol, smoothstep(0.0, 1.0, Fz) * 0.1 + Rime * lerp(0.06, 0.3, smoothstep(0.4, 0.95, Shape.x)));\n")
		TEXT("return Iced + Scene.rgb * Caustic * CausticGain * Shape.y * DirectLight * (1.0 - Fz);"), CMOT_Float3,
		{ { TEXT("Shape"), FPin(Shape) }, { TEXT("SceneUV"), FPin(Shape, 1) }, { TEXT("Scene"), FPin(Scene) }, { TEXT("Tint"), FPin(Tint) },
		  { TEXT("RimDark"), FPin(RimDark) }, { TEXT("Caustic"), FPin(Caustic) }, { TEXT("DirectLight"), FPin(DirectLight) },
		  { TEXT("CausticGain"), FPin(CausticGain) }, { TEXT("RimSide"), FPin(RimSide) }, { TEXT("RimView"), FPin(RimView) },
		  { TEXT("Debug"), FPin(Debug) }, { TEXT("Frozen"), FPin(Frozen) } }, {}, -700, 150);
	auto* IceRough = Custom(M, TEXT("DropSweatIceRoughness"),
		TEXT("return lerp(lerp(Roughness, 0.18, min(Frozen, 1.0)), 0.3, saturate(Frozen - 1.0));"), CMOT_Float1,
		{ { TEXT("Roughness"), FPin(Roughness) }, { TEXT("Frozen"), FPin(Frozen) } }, {}, -700, 350);
	auto* Black = Node<UMaterialExpressionConstant3Vector>(M, -400, 200);
	Black->Constant = FLinearColor(0, 0, 0, 0);

	bool bOk = true;
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Black, FString(), MP_BaseColor);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Const(M, 0.25f, -400, 250), FString(), MP_Specular);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(IceRough, FString(), MP_Roughness);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Emissive, FString(), MP_EmissiveColor);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(WpoWorld, FString(), MP_WorldPositionOffset);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(ShapeN, FString(), MP_Normal);
	// couvrante : le fond est déjà dans l'émissif, et le spéculaire n'est pas atténué par l'opacité
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Const(M, 1.f, -400, 300), FString(), MP_Opacity);
	if (!bOk) Report.Errors.Add(Path + TEXT(" : sortie de matériau non connectée"));
	UMaterialEditingLibrary::LayoutMaterialExpressions(M);
	M->PostEditChange();
	Report.Assets.Add(M);
	if (bCompile && !Compile(M, Report)) return nullptr;
	return M;
}

UMaterialFunction* DropSweatContent::BuildWetnessFunction(const FString& Path, UTexture2D* Dry, UTexture2D* FullMask, UTexture2D* NoFrost, FReport& Report)
{
	UMaterialFunction* F = FindOrCreate<UMaterialFunction>(Path, Report);
	if (!F || !Dry) return nullptr;
	UMaterialEditingLibrary::DeleteAllMaterialExpressionsInFunction(F);
	F->PreEditChange(nullptr);
	F->Description = TEXT("Drop Sweat : humidité du support (PLAN §5.3). Brancher BaseColor, Roughness, Normal (tangent), UV et, pour un "
		"modèle Clear Coat, ClearCoat et ClearCoatRoughness. Le composant UDropSweatComponent règle les paramètres DropSweat_* par un MID.");
	F->bExposeToLibrary = true;

	auto PinGuid = [](const TCHAR* Kind, const TCHAR* Name)
	{
		const FString Key = FString::Printf(TEXT("DropSweat.Wetness.%s.%s"), Kind, Name);
		return FGuid(
			FCrc::StrCrc32(*Key),
			FCrc::StrCrc32(*(Key + TEXT("#1"))),
			FCrc::StrCrc32(*(Key + TEXT("#2"))),
			FCrc::StrCrc32(*(Key + TEXT("#3"))));
	};

	int32 Sort = 0;
	auto Input = [&](const TCHAR* Name, EFunctionInputType Type, const FVector4f& Preview, int32 Y) {
		auto* I = Node<UMaterialExpressionFunctionInput>(F, -2000, Y);
		I->Id = PinGuid(TEXT("In"), Name);
		I->InputName = Name;
		I->InputType = Type;
		I->PreviewValue = Preview;
		I->bUsePreviewValueAsDefault = true;
		I->SortPriority = Sort++;
		return I;
	};
	auto* InColor = Input(TEXT("BaseColor"), FunctionInput_Vector3, FVector4f(0.5f, 0.5f, 0.5f, 0.f), -400);
	auto* InRough = Input(TEXT("Roughness"), FunctionInput_Scalar, FVector4f(0.5f, 0, 0, 0), -300);
	auto* InNormal = Input(TEXT("Normal"), FunctionInput_Vector3, FVector4f(0, 0, 1, 0), -200);
	auto* InUV = Input(TEXT("UV"), FunctionInput_Vector2, FVector4f(0, 0, 0, 0), -100);
	// entrée débranchée : canal du bake (étape 4.3), lerp(UV0, UV1, DropSweat_UVChannel) réglé par le composant ;
	// un maillage sans second canal lit UV0 (alpha nul, UV1 sans effet)
	auto* TexCoord = Node<UMaterialExpressionTextureCoordinate>(F, -2600, -160);
	auto* TexCoord1 = Node<UMaterialExpressionTextureCoordinate>(F, -2600, -60);
	TexCoord1->CoordinateIndex = 1;
	auto* UVChannel = Scalar(F, TEXT("DropSweat_UVChannel"), 0.f, -2600, 40);
	auto* UVPick = Node<UMaterialExpressionLinearInterpolate>(F, -2300, -100);
	UVPick->A.Connect(0, TexCoord);
	UVPick->B.Connect(0, TexCoord1);
	UVPick->Alpha.Connect(0, UVChannel);
	InUV->Preview.Connect(0, UVPick);
	auto* InCoat = Input(TEXT("ClearCoat"), FunctionInput_Scalar, FVector4f(0, 0, 0, 0), 0);
	auto* InCoatRough = Input(TEXT("ClearCoatRoughness"), FunctionInput_Scalar, FVector4f(0.1f, 0, 0, 0), 100);

	auto* WetMap = Node<UMaterialExpressionTextureObjectParameter>(F, -2000, 300);
	WetMap->ParameterName = TEXT("DropSweat_WetMap");
	WetMap->Group = TEXT("DropSweat");
	WetMap->Texture = Dry;
	WetMap->SamplerType = MaterialExpressionUtils::GetSamplerTypeForTexture(Dry);

	// valeurs par défaut de wetness.ts ; le composant écrase temps, boucle, séchage, intensité, sécheresse, mètres par UV
	int32 Y = 450;
	auto P = [&](const TCHAR* Name, float V) { auto* S = Scalar(F, Name, V, -2000, Y); Y += 90; return S; };
	auto* Time = P(TEXT("DropSweat_LoopTime"), 0.f);
	auto* Loop = P(TEXT("DropSweat_LoopSeconds"), 0.f);
	auto* DryTime = P(TEXT("DropSweat_DryTime"), 8.f);
	auto* Intensity = P(TEXT("DropSweat_Intensity"), 1.f);
	auto* Dryness = P(TEXT("DropSweat_Dryness"), 0.f);
	auto* Darken = P(TEXT("DropSweat_Darken"), 0.6f);
	auto* Porosity = P(TEXT("DropSweat_Porosity"), 0.5f);
	auto* WetRough = P(TEXT("DropSweat_WetRoughness"), 0.08f);
	auto* Film = P(TEXT("DropSweat_FilmHeight"), 1.f);
	auto* Mpu = P(TEXT("DropSweat_MetersPerUV"), 1.f);
	auto* StretchU = P(TEXT("DropSweat_UVStretchU"), 1.f);
	auto* StretchV = P(TEXT("DropSweat_UVStretchV"), 1.f);
	auto* MicroDensity = P(TEXT("DropSweat_MicroDensity"), 0.f);
	auto* MicroMask = P(TEXT("DropSweat_MicroMask"), 1.f);
	auto* Regrow = P(TEXT("DropSweat_RegrowTime"), 6.f);
	auto* Override = P(TEXT("DropSweat_WetOverride"), -1.f);
	// buée et givre (étape 5) : pilotés par le jeu à travers le composant (Condensation, FogAge, Frost)
	auto* Condensation = P(TEXT("DropSweat_Condensation"), 1.f);
	auto* FogAge = P(TEXT("DropSweat_FogAge"), 1e6f);
	auto* FogScale = P(TEXT("DropSweat_FogScale"), 1.f);
	auto* FogVeil = P(TEXT("DropSweat_FogVeil"), 1.f);
	auto* Frost = P(TEXT("DropSweat_Frost"), 0.f);
	// matière du support (lot 6.4b) : 1, 0 et 0,4 redonnent une horloge unique
	auto* Absorb = P(TEXT("DropSweat_Absorb"), 1.f);
	auto* AbsorbMin = P(TEXT("DropSweat_AbsorbMin"), 0.f);
	auto* FilmCoat = P(TEXT("DropSweat_FilmCoat"), 0.4f);

	// masque d'émission (bloc MASK, étape 4.1) et seuil de gel : passés en objets texture pour n'être échantillonnés
	// que dans les branches actives (buée et givre, lot 7.2a).
	auto* MaskMap = Node<UMaterialExpressionTextureObjectParameter>(F, -2000, Y);
	MaskMap->ParameterName = TEXT("DropSweat_MaskMap");
	MaskMap->Group = TEXT("DropSweat");
	MaskMap->Texture = FullMask;
	MaskMap->SamplerType = MaterialExpressionUtils::GetSamplerTypeForTexture(FullMask);
	// seuil de gel (frostSeed) rastérisé à l'UV du support par le composant ; défaut 0,5 (texture grise)
	auto* FrostSeed = Node<UMaterialExpressionTextureObjectParameter>(F, -2000, Y + 250);
	FrostSeed->ParameterName = TEXT("DropSweat_FrostSeed");
	FrostSeed->Group = TEXT("DropSweat");
	FrostSeed->Texture = NoFrost ? NoFrost : FullMask;
	FrostSeed->SamplerType = MaterialExpressionUtils::GetSamplerTypeForTexture(FrostSeed->Texture);
	// position objet en mètres (unités Unreal / 100), avant skinning : le motif du givre suit la peau
	auto* LocalPos = Node<UMaterialExpressionLocalPosition>(F, -2000, Y + 500);
	LocalPos->LocalOrigin = ELocalPositionOrigin::InstancePreSkinning;
	LocalPos->IncludedOffsets = EPositionIncludedOffsets::ExcludeOffsets;
	auto* LocalPosM = Node<UMaterialExpressionMultiply>(F, -1700, Y + 500);
	LocalPosM->A.Connect(0, LocalPos);
	LocalPosM->ConstB = 0.01f;
	// la position avant skinning n'existe qu'au sommet : interpolée vers le pixel
	auto* LocalPosV = Node<UMaterialExpressionVertexInterpolator>(F, -1500, Y + 500);
	LocalPosV->Input.Connect(0, LocalPosM);

	auto* ToWorld = Node<UMaterialExpressionTransform>(F, -1600, -200);
	ToWorld->TransformSourceType = TRANSFORMSOURCE_Tangent;
	ToWorld->TransformType = TRANSFORM_World;
	ToWorld->Input.Connect(0, InNormal);

	// MaskMap / FrostSeed : Texture2D lus seulement dans les branches actives ; LodMask : paramètre DropSweat_MicroMask
	auto* Wet = Custom(F, TEXT("DropSweatWetness"), DropSweatMaterialCode::Wetness, CMOT_Float4,
		{ { TEXT("UV"), FPin(InUV) }, { TEXT("WetMap"), FPin(WetMap) }, { TEXT("NormalWS"), FPin(ToWorld) },
		  { TEXT("LocalPosM"), FPin(LocalPosV) }, { TEXT("FrostSeed"), FPin(FrostSeed) },
		  { TEXT("Time"), FPin(Time) }, { TEXT("Loop"), FPin(Loop) }, { TEXT("DryTime"), FPin(DryTime) },
		  { TEXT("Intensity"), FPin(Intensity) }, { TEXT("Dryness"), FPin(Dryness) }, { TEXT("FilmHeight"), FPin(Film) },
		  { TEXT("MetersPerUV"), FPin(Mpu) }, { TEXT("UVStretchU"), FPin(StretchU) }, { TEXT("UVStretchV"), FPin(StretchV) },
		  { TEXT("MicroDensity"), FPin(MicroDensity) }, { TEXT("MaskMap"), FPin(MaskMap) },
		  { TEXT("LodMask"), FPin(MicroMask) }, { TEXT("RegrowTime"), FPin(Regrow) }, { TEXT("WetOverride"), FPin(Override) },
		  { TEXT("Condensation"), FPin(Condensation) }, { TEXT("FogAge"), FPin(FogAge) }, { TEXT("FogScale"), FPin(FogScale) },
		  { TEXT("FogVeil"), FPin(FogVeil) }, { TEXT("Frost"), FPin(Frost) },
		  { TEXT("Absorb"), FPin(Absorb) }, { TEXT("AbsorbMin"), FPin(AbsorbMin) } },
		{ { TEXT("WetNormal"), CMOT_Float3 }, { TEXT("FrostOut"), CMOT_Float4 }, { TEXT("Sparkle"), CMOT_Float1 },
		  { TEXT("Absorbed"), CMOT_Float1 } }, -1200, 0);

	auto* Apply = Custom(F, TEXT("DropSweatWetApply"), DropSweatMaterialCode::WetApply, CMOT_Float3,
		{ { TEXT("Sample"), FPin(Wet) }, { TEXT("FrostS"), FPin(Wet, 2) }, { TEXT("Sparkle"), FPin(Wet, 3) }, { TEXT("Absorbed"), FPin(Wet, 4) },
		  { TEXT("BaseColor"), FPin(InColor) }, { TEXT("Roughness"), FPin(InRough) },
		  { TEXT("ClearCoat"), FPin(InCoat) }, { TEXT("ClearCoatRoughness"), FPin(InCoatRough) }, { TEXT("Darken"), FPin(Darken) },
		  { TEXT("Porosity"), FPin(Porosity) }, { TEXT("WetRoughness"), FPin(WetRough) }, { TEXT("Intensity"), FPin(Intensity) },
		  { TEXT("FilmCoat"), FPin(FilmCoat) } },
		{ { TEXT("OutRoughness"), CMOT_Float1 }, { TEXT("OutClearCoat"), CMOT_Float1 }, { TEXT("OutClearCoatRoughness"), CMOT_Float1 },
		  { TEXT("OutEmissive"), CMOT_Float3 } }, -800, -300);

	auto* ToTangent = Node<UMaterialExpressionTransform>(F, -800, 0);
	ToTangent->TransformSourceType = TRANSFORMSOURCE_World;
	ToTangent->TransformType = TRANSFORM_Tangent;
	ToTangent->Input.Connect(1, Wet); // sortie additionnelle WetNormal

	auto* WetMask = Node<UMaterialExpressionComponentMask>(F, -800, 200);
	WetMask->R = true; WetMask->G = false; WetMask->B = false; WetMask->A = false;
	WetMask->Input.Connect(0, Wet);

	Sort = 0;
	auto Output = [&](const TCHAR* Name, FPin From, int32 Yo) {
		auto* O = Node<UMaterialExpressionFunctionOutput>(F, -300, Yo);
		O->Id = PinGuid(TEXT("Out"), Name);
		O->OutputName = Name;
		O->SortPriority = Sort++;
		O->A.Connect(From.Output, From.Expression);
		return O;
	};
	Output(TEXT("BaseColor"), FPin(Apply, 0), -400);
	Output(TEXT("Roughness"), FPin(Apply, 1), -300);
	Output(TEXT("Normal"), FPin(ToTangent), -200);
	Output(TEXT("ClearCoat"), FPin(Apply, 2), -100);
	Output(TEXT("ClearCoatRoughness"), FPin(Apply, 3), 0);
	Output(TEXT("Wet"), FPin(WetMask), 100);
	Output(TEXT("Emissive"), FPin(Apply, 4), 200);

	UMaterialEditingLibrary::LayoutMaterialFunctionExpressions(F);
	F->PostEditChange();
	UMaterialEditingLibrary::UpdateMaterialFunction(F, nullptr);
	Report.Assets.Add(F);
	return F;
}

UMaterialFunction* DropSweatContent::BuildMudFunction(const FString& Path, UTexture2D* MudMap, FReport& Report)
{
	UMaterialFunction* F = FindOrCreate<UMaterialFunction>(Path, Report);
	if (!F || !MudMap) return nullptr;
	UMaterialEditingLibrary::DeleteAllMaterialExpressionsInFunction(F);
	F->Description = TEXT("Drop_sweat : boue en taches, séchage et fissures (portage de mud.ts), à placer avant MF_DropSweat_Wetness");
	F->bExposeToLibrary = true;
	F->LibraryCategoriesText = { FText::FromString(TEXT("DropSweat")) };
	F->PreEditChange(nullptr);
	// identifiants stables : un matériau du projet garde ses liaisons quand le contenu est régénéré
	auto PinGuid = [](const TCHAR* Kind, const TCHAR* Name) {
		const FString Key = FString::Printf(TEXT("DropSweat/MF_DropSweat_Mud/%s/%s"), Kind, Name);
		return FGuid(FCrc::StrCrc32(*Key), FCrc::StrCrc32(*(Key + TEXT("#1"))), FCrc::StrCrc32(*(Key + TEXT("#2"))), FCrc::StrCrc32(*(Key + TEXT("#3"))));
	};
	int32 Sort = 0;
	auto Input = [&](const TCHAR* Name, EFunctionInputType Type, const FVector4f& Preview, int32 Y) {
		auto* I = Node<UMaterialExpressionFunctionInput>(F, -1600, Y);
		I->Id = PinGuid(TEXT("In"), Name);
		I->InputName = Name;
		I->InputType = Type;
		I->PreviewValue = Preview;
		I->bUsePreviewValueAsDefault = true;
		I->SortPriority = Sort++;
		return I;
	};
	auto* InColor = Input(TEXT("BaseColor"), FunctionInput_Vector3, FVector4f(0.5f, 0.5f, 0.5f, 0.f), -500);
	auto* InRough = Input(TEXT("Roughness"), FunctionInput_Scalar, FVector4f(0.5f, 0, 0, 0), -400);
	auto* InNormal = Input(TEXT("Normal"), FunctionInput_Vector3, FVector4f(0, 0, 1, 0), -300);
	auto* InUV = Input(TEXT("UV"), FunctionInput_Vector2, FVector4f(0, 0, 0, 0), -200);
	InUV->Preview.Connect(0, Node<UMaterialExpressionTextureCoordinate>(F, -1900, -200));
	auto* InMask = Input(TEXT("Mask"), FunctionInput_Scalar, FVector4f(1, 0, 0, 0), -100);

	auto* Map = Node<UMaterialExpressionTextureObjectParameter>(F, -1600, 0);
	Map->ParameterName = TEXT("DropSweat_MudMap");
	Map->Group = TEXT("DropSweat");
	Map->Texture = MudMap;
	Map->SamplerType = MaterialExpressionUtils::GetSamplerTypeForTexture(MudMap);

	// valeurs par défaut de mud.ts
	int32 Y = 200;
	auto P = [&](const TCHAR* Name, float V) { auto* S = Scalar(F, Name, V, -1600, Y); Y += 90; return S; };
	auto* Mud = P(TEXT("DropSweat_Mud"), 0.f);
	auto* Dryness = P(TEXT("DropSweat_MudDryness"), 0.f);
	auto* Scale = P(TEXT("DropSweat_MudScale"), 0.5f);
	auto* Thickness = P(TEXT("DropSweat_MudThickness"), 1.f);
	auto* Ground = P(TEXT("DropSweat_MudGround"), 0.f);
	auto* Reach = P(TEXT("DropSweat_MudReach"), 0.f);
	auto* UseUV = P(TEXT("DropSweat_MudUV"), 0.f);
	auto* Mpu = P(TEXT("DropSweat_MetersPerUV"), 1.f);
	auto* Color = Vector(F, TEXT("DropSweat_MudColor"), FLinearColor(FColor(0x80, 0x72, 0x5f)), -1600, Y);

	// position (mètres) et normale de la pose de repos : elles n'existent qu'au sommet, interpolées vers le pixel
	auto* LocalPos = Node<UMaterialExpressionLocalPosition>(F, -1900, Y + 200);
	LocalPos->LocalOrigin = ELocalPositionOrigin::InstancePreSkinning;
	LocalPos->IncludedOffsets = EPositionIncludedOffsets::ExcludeOffsets;
	auto* Meters = Node<UMaterialExpressionMultiply>(F, -1700, Y + 200);
	Meters->A.Connect(0, LocalPos);
	Meters->ConstB = 0.01f;
	auto* PosV = Node<UMaterialExpressionVertexInterpolator>(F, -1500, Y + 200);
	PosV->Input.Connect(0, Meters);
	auto* NormalV = Node<UMaterialExpressionVertexInterpolator>(F, -1500, Y + 300);
	NormalV->Input.Connect(0, Node<UMaterialExpressionPreSkinnedNormal>(F, -1900, Y + 300));

	auto* Layer = Custom(F, TEXT("DropSweatMud"), DropSweatMaterialCode::Mud, CMOT_Float3,
		{ { TEXT("NormalTS"), FPin(InNormal) }, { TEXT("UV"), FPin(InUV) }, { TEXT("Mask"), FPin(InMask) }, { TEXT("MudMap"), FPin(Map) }, { TEXT("LocalPosM"), FPin(PosV) }, { TEXT("LocalN"), FPin(NormalV) },
		  { TEXT("Mud"), FPin(Mud) }, { TEXT("MudDryness"), FPin(Dryness) }, { TEXT("MudScale"), FPin(Scale) }, { TEXT("MudThickness"), FPin(Thickness) },
		  { TEXT("MudGround"), FPin(Ground) }, { TEXT("MudReach"), FPin(Reach) }, { TEXT("MudUV"), FPin(UseUV) }, { TEXT("MetersPerUV"), FPin(Mpu) },
		  { TEXT("MudColor"), FPin(Color) } },
		{ { TEXT("OutRoughness"), CMOT_Float1 }, { TEXT("OutNormal"), CMOT_Float3 }, { TEXT("OutCover"), CMOT_Float1 } }, -900, 0);

	Sort = 0;
	auto Output = [&](const TCHAR* Name, UMaterialExpression* From, int32 Pin, int32 Yo) {
		auto* O = Node<UMaterialExpressionFunctionOutput>(F, -100, Yo);
		O->Id = PinGuid(TEXT("Out"), Name);
		O->OutputName = Name;
		O->SortPriority = Sort++;
		O->A.Connect(Pin, From);
	};
	// couleur et rugosité du support mêlées ici, hors du nœud qui calcule la normale (voir DropSweatMaterialCode::Mud)
	auto Blend = [&](UMaterialExpression* Host, int32 Pin, int32 Yo) {
		auto* L = Node<UMaterialExpressionLinearInterpolate>(F, -400, Yo);
		L->A.Connect(0, Host);
		L->B.Connect(Pin, Layer);
		L->Alpha.Connect(3, Layer);
		return L;
	};
	Output(TEXT("BaseColor"), Blend(InColor, 0, -300), 0, -300);
	Output(TEXT("Roughness"), Blend(InRough, 1, -100), 0, -100);
	Output(TEXT("Normal"), Layer, 2, 0);
	Output(TEXT("Cover"), Layer, 3, 100);

	UMaterialEditingLibrary::LayoutMaterialFunctionExpressions(F);
	F->PostEditChange();
	UMaterialEditingLibrary::UpdateMaterialFunction(F, nullptr);
	Report.Assets.Add(F);
	return F;
}

UMaterial* DropSweatContent::BuildMudCrustMaterial(const FString& Path, UMaterialFunction* Mud, bool bCompile, FReport& Report)
{
	UMaterial* M = FindOrCreate<UMaterial>(Path, Report);
	if (!M || !Mud) return nullptr;
	UMaterialEditingLibrary::DeleteAllMaterialExpressions(M);
	M->PreEditChange(nullptr);
	M->MaterialDomain = MD_Surface;
	M->BlendMode = BLEND_Opaque;
	M->SetShadingModel(MSM_DefaultLit);
	bool bRecompile = false;
	UMaterialEditingLibrary::SetMaterialUsage(M, MATUSAGE_SkeletalMesh, bRecompile);

	// mêmes paramètres que MF_DropSweat_Mud : la croûte et les taches suivent les mêmes réglages
	auto* MudV = Scalar(M, TEXT("DropSweat_Mud"), 0.f, -1800, -400);
	auto* Reach = Scalar(M, TEXT("DropSweat_MudReach"), 0.f, -1800, -300);
	auto* Ground = Scalar(M, TEXT("DropSweat_MudGround"), 0.f, -1800, -200);
	auto* Dryness = Scalar(M, TEXT("DropSweat_MudDryness"), 0.f, -1800, -100);
	auto* Crust = Scalar(M, TEXT("DropSweat_MudCrust"), 0.005f, -1800, 0);
	auto* Color = Vector(M, TEXT("DropSweat_MudColor"), FLinearColor(FColor(0x80, 0x72, 0x5f)), -1800, 100);
	auto* Slope = Node<UMaterialExpressionTextureCoordinate>(M, -1800, 200);
	auto* Level = Node<UMaterialExpressionTextureCoordinate>(M, -1800, 300);
	Level->CoordinateIndex = 1;
	auto* LocalPos = Node<UMaterialExpressionLocalPosition>(M, -2000, 400);
	LocalPos->LocalOrigin = ELocalPositionOrigin::InstancePreSkinning;
	LocalPos->IncludedOffsets = EPositionIncludedOffsets::ExcludeOffsets;
	auto* Meters = Node<UMaterialExpressionMultiply>(M, -1800, 400);
	Meters->A.Connect(0, LocalPos);
	Meters->ConstB = 0.01f;
	auto* VertexN = Node<UMaterialExpressionVertexNormalWS>(M, -1800, 500);

	auto* Offset = Custom(M, TEXT("DropSweatMudCrustOffset"), DropSweatMaterialCode::MudCrustOffset, CMOT_Float3,
		{ { TEXT("Level"), FPin(Level) }, { TEXT("LocalPosM"), FPin(Meters) }, { TEXT("VertexN"), FPin(VertexN) }, { TEXT("Mud"), FPin(MudV) },
		  { TEXT("MudReach"), FPin(Reach) }, { TEXT("MudGround"), FPin(Ground) }, { TEXT("MudCrust"), FPin(Crust) } },
		{ { TEXT("Over"), CMOT_Float1 } }, -1300, -200);
	auto* Over = Node<UMaterialExpressionVertexInterpolator>(M, -1000, -100);
	Over->Input.Connect(1, Offset);
	auto* PosV = Node<UMaterialExpressionVertexInterpolator>(M, -1000, 400);
	PosV->Input.Connect(0, Meters);
	auto* NormalV = Node<UMaterialExpressionVertexInterpolator>(M, -1000, 500);
	NormalV->Input.Connect(0, Node<UMaterialExpressionPreSkinnedNormal>(M, -1200, 500));
	auto* Base = Custom(M, TEXT("DropSweatMudCrustColor"), DropSweatMaterialCode::MudCrustColor, CMOT_Float3,
		{ { TEXT("Over"), FPin(Over) }, { TEXT("MudDryness"), FPin(Dryness) }, { TEXT("MudColor"), FPin(Color) }, { TEXT("LocalPosM"), FPin(PosV) } },
		{ { TEXT("OutRoughness"), CMOT_Float1 }, { TEXT("Soil"), CMOT_Float3 } }, -800, -200);
	auto* Flat = Node<UMaterialExpressionConstant3Vector>(M, -800, 0);
	Flat->Constant = FLinearColor(0, 0, 1, 0);
	auto* Dirt = Node<UMaterialExpressionMaterialFunctionCall>(M, -500, -200);
	Dirt->SetMaterialFunction(Mud);

	bool bOk = UMaterialEditingLibrary::ConnectMaterialExpressions(Base, TEXT("return"), Dirt, TEXT("BaseColor"));
	bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Base, TEXT("OutRoughness"), Dirt, TEXT("Roughness"));
	bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Flat, FString(), Dirt, TEXT("Normal"));
	// sorties de MF_DropSweat_Mud : 0 BaseColor, 1 Roughness, 2 Normal, 3 Cover
	auto* Normal = Custom(M, TEXT("DropSweatMudCrustNormal"), DropSweatMaterialCode::MudCrustNormal, CMOT_Float3,
		{ { TEXT("NormalTS"), FPin(Dirt, 2) }, { TEXT("Over"), FPin(Over) }, { TEXT("Slope"), FPin(Slope) }, { TEXT("MudCrust"), FPin(Crust) },
		  { TEXT("Soil"), FPin(Base, 2) }, { TEXT("LocalN"), FPin(NormalV) }, { TEXT("Level"), FPin(Level) } }, {}, -200, 0);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Dirt, TEXT("BaseColor"), MP_BaseColor);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Normal, FString(), MP_Normal);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Offset, TEXT("return"), MP_WorldPositionOffset);
	// la terre est rugueuse : ses grains cachent le reflet rasant, sinon chaque paquet frais a un liseré de ciel
	auto* Edge = Node<UMaterialExpressionFresnel>(M, -400, 200);
	Edge->Exponent = 1.f;
	Edge->BaseReflectFraction = 0.f;
	auto* Specular = Custom(M, TEXT("DropSweatMudCrustSpecular"), TEXT("return 0.5 * saturate((1.0 - Edge) * 2.5);"), CMOT_Float1, { { TEXT("Edge"), FPin(Edge) } }, {}, -200, 200);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Specular, FString(), MP_Specular);
	// arête plus fine qu'un pixel : plus rugueuse, sinon elle devient un filet clair (formule de NormalCurvatureToRoughness, sur la normale du relief)
	auto* Rough = Custom(M, TEXT("DropSweatMudCrustRoughness"), TEXT("float3 X = ddx(N), Y = ddy(N);\nreturn max(Rough, saturate(pow(max(dot(X, X), dot(Y, Y)), 1.0 / 3.0)));"), CMOT_Float1,
		{ { TEXT("Rough"), FPin(Dirt, 1) }, { TEXT("N"), FPin(Node<UMaterialExpressionPixelNormalWS>(M, -400, 300)) } }, {}, -200, 300);
	bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Rough, FString(), MP_Roughness);
	if (!bOk) Report.Errors.Add(Path + TEXT(" : sortie de matériau non connectée"));
	UMaterialEditingLibrary::LayoutMaterialExpressions(M);
	M->PostEditChange();
	Report.Assets.Add(M);
	if (bCompile && !Compile(M, Report)) return nullptr;
	return M;
}

UMaterial* DropSweatContent::BuildDemoHostMaterial(const FString& Path, UMaterialFunction* Wetness, UMaterialFunction* Mud, bool bCompile, FReport& Report)
{
	UMaterial* M = FindOrCreate<UMaterial>(Path, Report);
	if (!M || !Wetness) return nullptr;
	if (!FillDemoHostMaterial(M, Wetness, Mud, bCompile, Report)) return nullptr;
	Report.Assets.Add(M);
	return M;
}

bool DropSweatContent::FillDemoHostMaterial(UMaterial* M, UMaterialFunction* Wetness, UMaterialFunction* Mud, bool bCompile, FReport& Report, bool bDry)
{
	if (!M || (!Wetness && !bDry)) return false;
	const FString Path = M->GetPathName();
	UMaterialEditingLibrary::DeleteAllMaterialExpressions(M);
	M->PreEditChange(nullptr);
	M->MaterialDomain = MD_Surface;
	M->BlendMode = BLEND_Opaque;
	// vernis du film d'eau (clearcoatNode de wetness.ts) : modèle Clear Coat (Substrate désactivé dans le projet)
	M->SetShadingModel(MSM_ClearCoat);
	bool bRecompile = false;
	UMaterialEditingLibrary::SetMaterialUsage(M, MATUSAGE_SkeletalMesh, bRecompile);

	// pierre de l'exemple minimal : 0x5f5d58 (sRGB) → linéaire, rugosité 0,85
	auto* Color = Node<UMaterialExpressionVectorParameter>(M, -1000, -300);
	Color->ParameterName = TEXT("HostColor");
	Color->DefaultValue = FLinearColor(FColor(0x5f, 0x5d, 0x58));
	auto* Rough = Scalar(M, TEXT("HostRoughness"), 0.85f, -1000, -200);
	Rough->Group = NAME_None;
	auto* Normal = Node<UMaterialExpressionConstant3Vector>(M, -1000, -100);
	Normal->Constant = FLinearColor(0, 0, 1, 0);

	bool bOk = true;
	if (bDry)
	{
		// sans fonction d'humidité : couleur, rugosité et normale branchées directement, vernis nul (support sec)
		auto* NoCoat = Node<UMaterialExpressionConstant>(M, -1000, 0);
		NoCoat->R = 0.f;
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Color, FString(), MP_BaseColor);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Rough, FString(), MP_Roughness);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Normal, FString(), MP_Normal);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(NoCoat, FString(), MP_CustomData0);
		if (!bOk) Report.Errors.Add(Path + TEXT(" : connexion du matériau sec impossible"));
	}
	else
	{
		auto* Call = Node<UMaterialExpressionMaterialFunctionCall>(M, -600, -200);
		Call->SetMaterialFunction(Wetness);
		// la boue d'abord : l'eau mouille la boue
		UMaterialExpressionMaterialFunctionCall* Dirt = nullptr;
		if (Mud)
		{
			Dirt = Node<UMaterialExpressionMaterialFunctionCall>(M, -800, -200);
			Dirt->SetMaterialFunction(Mud);
		}
		const TPair<UMaterialExpression*, const TCHAR*> Host[] = { { Color, TEXT("BaseColor") }, { Rough, TEXT("Roughness") }, { Normal, TEXT("Normal") } };
		for (const auto& [From, Pin] : Host)
		{
			if (Dirt) bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(From, FString(), Dirt, Pin);
			bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Dirt ? Dirt : From, Dirt ? FString(Pin) : FString(), Call, Pin);
		}
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("BaseColor"), MP_BaseColor);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("Roughness"), MP_Roughness);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("Normal"), MP_Normal);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("ClearCoat"), MP_CustomData0);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("ClearCoatRoughness"), MP_CustomData1);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("Emissive"), MP_EmissiveColor);
		if (!bOk) Report.Errors.Add(Path + TEXT(" : connexion de la fonction d'humidité impossible"));
	}
	UMaterialEditingLibrary::LayoutMaterialExpressions(M);
	M->PostEditChange();
	if (bCompile && !Compile(M, Report)) return false;
	return bOk;
}

bool DropSweatContent::FillLeafMaterial(UMaterial* M, UMaterialFunction* Wetness, bool bCompile, FReport& Report, bool bDry)
{
	if (!M || (!Wetness && !bDry)) return false;
	UMaterialEditingLibrary::DeleteAllMaterialExpressions(M);
	M->PreEditChange(nullptr);
	M->MaterialDomain = MD_Surface;
	M->BlendMode = BLEND_Opaque;
	M->SetShadingModel(MSM_ClearCoat);

	// dsLeaf exporté par tools/plant/make.ts : UV1 = (s, t), UV2 = (face, 0) ; position objet en mètres
	auto* UV1 = Node<UMaterialExpressionTextureCoordinate>(M, -1400, -400);
	UV1->CoordinateIndex = 1;
	auto* UV2 = Node<UMaterialExpressionTextureCoordinate>(M, -1400, -300);
	UV2->CoordinateIndex = 2;
	auto* LocalPos = Node<UMaterialExpressionLocalPosition>(M, -1600, -200);
	LocalPos->LocalOrigin = ELocalPositionOrigin::InstancePreSkinning;
	LocalPos->IncludedOffsets = EPositionIncludedOffsets::ExcludeOffsets;
	auto* LocalPosM = Node<UMaterialExpressionMultiply>(M, -1400, -200);
	LocalPosM->A.Connect(0, LocalPos);
	LocalPosM->ConstB = 0.01f;
	auto* LocalPosV = Node<UMaterialExpressionVertexInterpolator>(M, -1200, -200);
	LocalPosV->Input.Connect(0, LocalPosM);

	auto* Color = Custom(M, TEXT("DropSweatLeafColor"), DropSweatMaterialCode::LeafColor, CMOT_Float3,
		{ { TEXT("LeafST"), FPin(UV1) }, { TEXT("LeafFace"), FPin(UV2) }, { TEXT("LocalPosM"), FPin(LocalPosV) } }, {}, -950, -350);
	// feuille de Three.js (scenes.ts, demo.ts) : rugosité 0,5, vernis cireux 0,3 / 0,35
	auto* Rough = Scalar(M, TEXT("HostRoughness"), 0.5f, -950, -180);
	Rough->Group = NAME_None;
	auto* Coat = Scalar(M, TEXT("HostClearCoat"), 0.3f, -950, -100);
	Coat->Group = NAME_None;
	auto* CoatRough = Scalar(M, TEXT("HostClearCoatRoughness"), 0.35f, -950, -20);
	CoatRough->Group = NAME_None;
	auto* Normal = Node<UMaterialExpressionConstant3Vector>(M, -950, 80);
	Normal->Constant = FLinearColor(0, 0, 1, 0);

	bool bOk = true;
	if (bDry)
	{
		// sans fonction d'humidité : la feuille sèche, vernis cireux d'origine
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Color, FString(), MP_BaseColor);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Rough, FString(), MP_Roughness);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Normal, FString(), MP_Normal);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Coat, FString(), MP_CustomData0);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(CoatRough, FString(), MP_CustomData1);
		if (!bOk) Report.Errors.Add(M->GetPathName() + TEXT(" : connexion du matériau sec impossible"));
	}
	else
	{
		auto* Call = Node<UMaterialExpressionMaterialFunctionCall>(M, -600, -200);
		Call->SetMaterialFunction(Wetness);
		bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Color, FString(), Call, TEXT("BaseColor"));
		bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Rough, FString(), Call, TEXT("Roughness"));
		bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Normal, FString(), Call, TEXT("Normal"));
		bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(Coat, FString(), Call, TEXT("ClearCoat"));
		bOk &= UMaterialEditingLibrary::ConnectMaterialExpressions(CoatRough, FString(), Call, TEXT("ClearCoatRoughness"));
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("BaseColor"), MP_BaseColor);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("Roughness"), MP_Roughness);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("Normal"), MP_Normal);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("ClearCoat"), MP_CustomData0);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("ClearCoatRoughness"), MP_CustomData1);
		bOk &= UMaterialEditingLibrary::ConnectMaterialProperty(Call, TEXT("Emissive"), MP_EmissiveColor);
		if (!bOk) Report.Errors.Add(M->GetPathName() + TEXT(" : connexion de la fonction d'humidité impossible"));
	}
	UMaterialEditingLibrary::LayoutMaterialExpressions(M);
	M->PostEditChange();
	if (bCompile && !Compile(M, Report)) return false;
	return bOk;
}

UMaterialInstanceConstant* DropSweatContent::BuildFallingDropInstance(const FString& Path, UMaterialInterface* Drop, FReport& Report)
{
	if (!Drop) return nullptr;
	UMaterialInstanceConstant* MI = FindOrCreate<UMaterialInstanceConstant>(Path, Report);
	if (!MI) return nullptr;
	MI->SetParentEditorOnly(Drop);
	MI->SetScalarParameterValueEditorOnly(FMaterialParameterInfo(TEXT("DropSweat_Falling")), 1.f);
	MI->PostEditChange();
	Report.Assets.Add(MI);
	return MI;
}

bool DropSweatContent::Save(UObject* Asset, FReport& Report)
{
	UPackage* Package = Asset->GetOutermost();
	const FString File = FPackageName::LongPackageNameToFilename(Package->GetName(), FPackageName::GetAssetPackageExtension());
	ResetLoadersForSave(Package, *File);
	FSavePackageArgs Args;
	Args.TopLevelFlags = RF_Public | RF_Standalone;
	if (!UPackage::SavePackage(Package, Asset, *File, Args))
	{
		Report.Errors.Add(FString::Printf(TEXT("enregistrement de %s dans %s : échec"), *Asset->GetPathName(), *File));
		return false;
	}
	return true;
}
