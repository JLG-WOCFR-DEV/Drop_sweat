// Accès aux fichiers de référence partagés TS ↔ C++ (tools/golden, PLAN §6.5).
#pragma once

#include "CoreMinimal.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

namespace DropSweatTest
{
	/** tools/golden/<Name>, relatif au dépôt (le projet hôte est unreal/DropSweatHost). */
	inline FString GoldenPath(const TCHAR* Name)
	{
		return FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectDir(), TEXT("../../tools/golden"), Name));
	}

	inline bool LoadGolden(const TCHAR* Name, TArray<uint8>& Out)
	{
		return FFileHelper::LoadFileToArray(Out, *GoldenPath(Name));
	}
}
