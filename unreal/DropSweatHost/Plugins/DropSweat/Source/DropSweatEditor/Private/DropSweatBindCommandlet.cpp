#include "DropSweatBindCommandlet.h"

#include "Animation/AnimSequence.h"
#include "Dom/JsonObject.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatBindTools.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

DEFINE_LOG_CATEGORY_STATIC(LogDropSweatBindCmd, Log, All);

namespace
{
	template <typename T>
	T* FindFirst(const TArray<UObject*>& Objects)
	{
		for (UObject* O : Objects) if (T* C = Cast<T>(O)) return C;
		return nullptr;
	}

	/** Nom d'asset tiré d'un nom de fichier : lettres, chiffres et « _ » seulement. */
	FString AssetName(const FString& Prefix, const FString& File)
	{
		FString Base = FPaths::GetBaseFilename(File);
		for (TCHAR& C : Base) if (!FChar::IsAlnum(C) && C != TEXT('_')) C = TEXT('_');
		return Prefix + Base;
	}

	/** Chemin d'asset accepté sous les deux formes : /Game/X/Y ou /Game/X/Y.Y */
	FString ObjectPath(const FString& Path)
	{
		return Path.Contains(TEXT(".")) ? Path : Path + TEXT(".") + FPackageName::GetShortName(Path);
	}
}

UDropSweatBindCommandlet::UDropSweatBindCommandlet()
{
	IsClient = false;
	IsEditor = true;
	IsServer = false;
	LogToConsole = true;
}

int32 UDropSweatBindCommandlet::Main(const FString& Params)
{
	FString Dsweat, MeshPath, Glb, MeshType, Dest, BindingPath, ReportFile;
	FParse::Value(*Params, TEXT("Dsweat="), Dsweat);
	FParse::Value(*Params, TEXT("Mesh="), MeshPath);
	FParse::Value(*Params, TEXT("Glb="), Glb);
	FParse::Value(*Params, TEXT("MeshType="), MeshType);
	FParse::Value(*Params, TEXT("Dest="), Dest);
	FParse::Value(*Params, TEXT("Binding="), BindingPath);
	FParse::Value(*Params, TEXT("Report="), ReportFile);

	TSharedRef<FJsonObject> Report = MakeShared<FJsonObject>();
	auto Finish = [&](bool bOk, const FString& Message) -> int32
	{
		Report->SetBoolField(TEXT("ok"), bOk);
		if (!bOk) Report->SetStringField(TEXT("error"), Message);
		if (!ReportFile.IsEmpty())
		{
			FString Json;
			FJsonSerializer::Serialize(Report, TJsonWriterFactory<>::Create(&Json));
			FFileHelper::SaveStringToFile(Json, *ReportFile, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
		}
		if (bOk)
		{
			UE_LOG(LogDropSweatBindCmd, Display, TEXT("DropSweatBind : %s"), *Message);
		}
		else
		{
			UE_LOG(LogDropSweatBindCmd, Error, TEXT("DropSweatBind : ÉCHEC : %s"), *Message);
		}
		return bOk ? 0 : 1;
	};

	// croûte de boue seule : aucune boucle à lier
	FString Crust;
	if (FParse::Value(*Params, TEXT("Crust="), Crust))
	{
		const UObject* Made = MeshPath.IsEmpty() ? nullptr : DropSweatBind::ImportMudCrust(FPaths::ConvertRelativePathToFull(Crust),
			FPackageName::GetLongPackagePath(MeshPath), FPackageName::GetShortName(MeshPath));
		return Finish(Made != nullptr, Made ? TEXT("croûte de boue : ") + Made->GetPathName() : TEXT("import de la croûte (-Crust=<fichier.glb> -Mesh=/Game/…/SK_X)"));
	}

	if (Dsweat.IsEmpty() || MeshPath.IsEmpty())
	{
		return Finish(false, TEXT("usage : -run=DropSweatBind -Dsweat=<fichier ou asset> -Mesh=/Game/… [-Glb=<fichier>] [-MeshType=static|skeletal] [-Dest=/Game/…] [-Binding=/Game/…] [-Report=<f.json>]"));
	}
	const FString MeshPackage = FPackageName::ObjectPathToPackageName(MeshPath);
	if (!FPackageName::IsValidLongPackageName(MeshPackage))
	{
		return Finish(false, FString::Printf(TEXT("-Mesh=%s : chemin d'asset invalide (attendu /Game/…)"), *MeshPath));
	}
	if (Dest.IsEmpty()) Dest = FPackageName::GetLongPackagePath(MeshPackage);

	// ---------------------------------------------------------------- maillage : importé ou existant
	UObject* Mesh = nullptr;
	if (!Glb.IsEmpty())
	{
		Glb = FPaths::ConvertRelativePathToFull(Glb);
		if (!FPaths::FileExists(Glb)) return Finish(false, FString::Printf(TEXT("-Glb=%s : fichier introuvable"), *Glb));
		const bool bSkeletal = MeshType.IsEmpty() ? DropSweatBind::GltfHasSkin(Glb) : MeshType.Equals(TEXT("skeletal"), ESearchCase::IgnoreCase);
		const TArray<UObject*> Objects = DropSweatBind::ImportFile(Glb, FPackageName::GetLongPackagePath(MeshPackage), FPackageName::GetShortName(MeshPackage),
			bSkeletal ? DropSweatBind::EMeshImport::Skeletal : DropSweatBind::EMeshImport::Static);
		for (UObject* O : Objects) UE_LOG(LogDropSweatBindCmd, Display, TEXT("  importé : %s (%s)"), *O->GetPathName(), *O->GetClass()->GetName());
		Mesh = bSkeletal ? static_cast<UObject*>(FindFirst<USkeletalMesh>(Objects)) : static_cast<UObject*>(FindFirst<UStaticMesh>(Objects));
		if (!Mesh)
		{
			return Finish(false, FString::Printf(TEXT("%s : import sans maillage %s (%d objets) ; essayer -MeshType=%s"), *FPaths::GetCleanFilename(Glb),
				bSkeletal ? TEXT("squelettique") : TEXT("statique"), Objects.Num(), bSkeletal ? TEXT("static") : TEXT("skeletal")));
		}
		if (UStaticMesh* SM = Cast<UStaticMesh>(Mesh))
		{
			FString Note;
			if (!DropSweatBind::DisableNaniteWithoutUsage(SM, Note)) return Finish(false, FString::Printf(TEXT("%s : enregistrement après coupure de Nanite"), *SM->GetPathName()));
			if (!Note.IsEmpty()) UE_LOG(LogDropSweatBindCmd, Display, TEXT("%s"), *Note);
		}
		if (USkeletalMesh* SK = Cast<USkeletalMesh>(Mesh))
		{
			// clip du glTF : Interchange le nomme <maillage>_Anim, à côté du maillage
			const FString AnimPath = FPackageName::GetLongPackagePath(SK->GetOutermost()->GetName()) / SK->GetName() + TEXT("_Anim");
			if (UAnimSequence* Anim = FindFirst<UAnimSequence>(Objects) ? FindFirst<UAnimSequence>(Objects)
				: LoadObject<UAnimSequence>(nullptr, *ObjectPath(AnimPath), nullptr, LOAD_NoWarn | LOAD_Quiet))
			{
				Report->SetStringField(TEXT("anim"), Anim->GetPathName());
				Report->SetNumberField(TEXT("animSeconds"), Anim->GetPlayLength());
			}
		}
	}
	else
	{
		Mesh = LoadObject<UObject>(nullptr, *ObjectPath(MeshPath), nullptr, LOAD_NoWarn | LOAD_Quiet);
		if (!Mesh) return Finish(false, FString::Printf(TEXT("-Mesh=%s : maillage introuvable (importer le glTF ou passer -Glb)"), *MeshPath));
		if (!Cast<UStaticMesh>(Mesh) && !Cast<USkeletalMesh>(Mesh))
		{
			return Finish(false, FString::Printf(TEXT("%s : %s n'est ni un UStaticMesh ni un USkeletalMesh"), *Mesh->GetName(), *Mesh->GetClass()->GetName()));
		}
	}
	Report->SetStringField(TEXT("mesh"), Mesh->GetPathName());
	Report->SetStringField(TEXT("meshClass"), Mesh->GetClass()->GetName());

	// ---------------------------------------------------------------- boucle : importée ou existante
	UDropSweatAsset* Asset = nullptr;
	if (Dsweat.StartsWith(TEXT("/")) && !FPaths::FileExists(Dsweat))
	{
		Asset = LoadObject<UDropSweatAsset>(nullptr, *ObjectPath(Dsweat), nullptr, LOAD_NoWarn | LOAD_Quiet);
		if (!Asset) return Finish(false, FString::Printf(TEXT("-Dsweat=%s : asset DropSweat introuvable"), *Dsweat));
	}
	else
	{
		Dsweat = FPaths::ConvertRelativePathToFull(Dsweat);
		if (!FPaths::FileExists(Dsweat)) return Finish(false, FString::Printf(TEXT("-Dsweat=%s : fichier introuvable"), *Dsweat));
		Asset = FindFirst<UDropSweatAsset>(DropSweatBind::ImportFile(Dsweat, Dest, AssetName(TEXT("DS_"), Dsweat)));
		if (!Asset || !Asset->IsValidFile()) return Finish(false, FString::Printf(TEXT("%s : import du .dsweat refusé (voir le journal)"), *FPaths::GetCleanFilename(Dsweat)));
		if (!DropSweatBind::SaveDropSweatAsset(Asset)) return Finish(false, FString::Printf(TEXT("%s : enregistrement"), *Asset->GetPathName()));
	}
	Report->SetStringField(TEXT("asset"), Asset->GetPathName());
	Report->SetNumberField(TEXT("loopSeconds"), Asset->LoopDuration);
	Report->SetNumberField(TEXT("tracks"), Asset->NumTracks);
	Report->SetNumberField(TEXT("uvChannel"), Asset->UVChannel);
	Report->SetNumberField(TEXT("poseCycles"), Asset->PoseCycles);

	// ---------------------------------------------------------------- liaison
	if (BindingPath.IsEmpty()) BindingPath = DropSweatBind::DefaultBindingPackage(Asset, Dest);
	BindingPath = FPackageName::ObjectPathToPackageName(BindingPath);
	DropSweatBind::FBindResult R;
	if (!DropSweatBind::BindAndSave(Asset, Mesh, BindingPath, R)) return Finish(false, R.Error);
	Report->SetStringField(TEXT("binding"), R.Binding->GetPathName());
	Report->SetNumberField(TEXT("scale"), R.Binding->Scale);
	Report->SetNumberField(TEXT("maxResidualMm"), R.Binding->MaxResidualCm * 10.0);
	Report->SetNumberField(TEXT("meanResidualMm"), R.Binding->MeanResidualCm * 10.0);
	Report->SetNumberField(TEXT("uvMismatch"), R.Match.UVMismatch);
	Report->SetNumberField(TEXT("ties"), R.Match.Ties);
	Report->SetNumberField(TEXT("bones"), R.Binding->SkinBoneCount);
	return Finish(true, R.Summary);
}
