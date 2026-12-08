// Captures de comparaison avec Three.js (jalon 3.4) : rebord sous l'orage, même caméra et mêmes instants que l'exemple
// minimal (tools/shots/example26.json). Lancement :
//   UnrealEditor.exe DropSweatHost.uproject /Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatShotMode -game
//     -windowed -resx=1280 -resy=800 -DropSweatShot=<dossier> [-DropSweatTimes=7.3,15.9]
//     [-DropSweatAnim] (capture supplémentaire en lecture, 1 s après le premier instant : traînées TSR)
//     [-DropSweatDebug[=1|2|3]] (diagnostic du matériau des gouttes, paramètre DropSweat_Debug)
//     [-DropSweatScene=map] (carte L_DropSweat_Demo ouverte au lieu de /Engine/Maps/Entry : vue du PlayerStart)
//     [-DropSweatScene=character] (jalon 3.6 : personnage squelettique animé en sueur, pose figée pour les captures
//     fixes ; pendant la lecture, retard des gouttes au squelette et coût mesurés après les ticks d'acteurs)
//     [-DropSweatNiagara=drops|splash] (jalon 3.7 : drops, rendu ISM coupé et gouttes dessinées par NS_DropSweat_Drops
//     via UDropSweatNiagaraBridge, particules comparées à chaque image aux poses du rendu ISM ; splash, rendu ISM et
//     éclaboussures NS_DropSweat_Splash sur les impacts, gouttelettes nées comparées aux impacts de l'image)
//     [-DropSweatCapLo] (rendu ISM avec SM_DropCap_Lo, la calotte du système Niagara d'exemple)
// La capture attend la fin des compilations de shaders à la demande, puis 90 images de convergence (TSR, Lumen).
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "DropSweatShotMode.generated.h"

class FNiagaraDataSet;
class FNiagaraSystemInstance;
class UDropSweatComponent;
class UDropSweatNiagaraBridge;
class UNiagaraComponent;
class USkeletalMeshComponent;

UCLASS()
class ADropSweatShotMode : public AGameModeBase
{
	GENERATED_BODY()

public:
	ADropSweatShotMode();
	virtual void StartPlay() override;
	virtual void Tick(float DeltaSeconds) override;
	virtual void EndPlay(const EEndPlayReason::Type Reason) override;

private:
	UPROPERTY(Transient)
	TObjectPtr<UDropSweatComponent> Drops;

	UPROPERTY(Transient)
	TObjectPtr<USkeletalMeshComponent> Body;

	UPROPERTY(Transient)
	TObjectPtr<UNiagaraComponent> Niagara;

	UPROPERTY(Transient)
	TObjectPtr<UDropSweatNiagaraBridge> Bridge;

	FString OutDir;
	FString Prefix;
	bool bAnim = false;
	bool bAnimRunning = false;
	bool bMapScene = false;
	float AnimStart = 0.f;
	TArray<float> Times;
	int32 Shot = -1;
	int32 Frames = 0;
	bool bRequested = false;
	void Begin(int32 Index);

	// personnage : pose des captures fixes, mesure du retard au squelette pendant la lecture
	static constexpr float StillPose = 0.5f;
	FDelegateHandle PostTickHandle;
	FVector PrevHead = FVector::ZeroVector;
	bool bHasPrevHead = false;
	double DeltaSum = 0;
	int32 LagFrames = 0;
	int32 SkinnedFrames = 0;
	double MaxLag = 0;
	double MaxStep = 0;
	double EvalMsSum = 0;
	double EvalMsMax = 0;
	double UpdateMsSum = 0;
	void PostActorTick(UWorld* InWorld, ELevelTick TickType, float DeltaSeconds);

	// Niagara seul : particules contre poses du rendu ISM, après tous les ticks (Niagara tique en dernier)
	bool bNiagaraDrops = false;
	float AnimSeconds = 1.f;
	int32 NiagaraFrames = 0;
	int32 NiagaraCountMismatch = 0;
	int32 NiagaraTagMismatch = 0;
	int32 NiagaraMaxDrops = 0;
	double NiagaraMaxPos = 0;
	double NiagaraMaxScale = 0;
	double NiagaraMaxAngle = 0;
	double NiagaraPushMs = 0;
	int32 SplashMaxParticles = 0;
	int32 SplashImpacts = 0;
	// gouttelettes nées dans l'image : nombre attendu, position contre l'impact, vitesse contre le cône
	int32 SplashBorn = 0;
	int32 SplashCountMismatch = 0;
	double SplashMaxPos = 0;
	double SplashMaxConeAngle = 0;
	double SplashMinSpeed = TNumericLimits<double>::Max();
	double SplashMaxSpeed = 0;
	void VerifySplash(const FNiagaraDataSet& Data, int32 Count, FNiagaraSystemInstance& Instance);
	void VerifyNiagara();
	void LogNiagara() const;
};
