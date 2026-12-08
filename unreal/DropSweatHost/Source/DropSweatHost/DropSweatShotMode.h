// Captures de comparaison avec Three.js (jalon 3.4) : rebord sous l'orage, même caméra et mêmes instants que l'exemple
// minimal (tools/shots/example26.json). Lancement :
//   UnrealEditor.exe DropSweatHost.uproject /Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatShotMode -game
//     -windowed -resx=1280 -resy=800 -DropSweatShot=<dossier> [-DropSweatTimes=7.3,15.9]
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "DropSweatShotMode.generated.h"

class UDropSweatComponent;

UCLASS()
class ADropSweatShotMode : public AGameModeBase
{
	GENERATED_BODY()

public:
	ADropSweatShotMode();
	virtual void StartPlay() override;
	virtual void Tick(float DeltaSeconds) override;

private:
	UPROPERTY(Transient)
	TObjectPtr<UDropSweatComponent> Drops;

	FString OutDir;
	TArray<float> Times;
	int32 Shot = -1;
	int32 Frames = 0;
	bool bRequested = false;
	void Begin(int32 Index);
};
