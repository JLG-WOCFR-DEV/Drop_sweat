// Menu contextuel des assets DropSweat (lot 6.3b), partagé entre le module et ses tests.
#pragma once

#include "CoreMinimal.h"

struct FToolMenuSection;

namespace DropSweatEditorMenu
{
	/** Nom de l'entrée « Lier à un maillage… ». */
	inline const FName BindEntryName(TEXT("DropSweat_BindToMesh"));

	/** Ajoute l'entrée si la sélection du Content Browser compte un seul asset (section dynamique). */
	void AddBindEntry(FToolMenuSection& InSection);
}
