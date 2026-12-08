// -run=DropSweatBuild (PLAN §8.5, §8.6) : génère le contenu du plugin et de la démonstration. Rien n'est fabriqué à la
// main dans l'éditeur ; tout est régénérable par cette commande.
#pragma once

#include "CoreMinimal.h"
#include "Commandlets/Commandlet.h"
#include "DropSweatBuildCommandlet.generated.h"

UCLASS()
class DROPSWEATEDITOR_API UDropSweatBuildCommandlet : public UCommandlet
{
	GENERATED_BODY()

public:
	UDropSweatBuildCommandlet();
	virtual int32 Main(const FString& Params) override;
};
