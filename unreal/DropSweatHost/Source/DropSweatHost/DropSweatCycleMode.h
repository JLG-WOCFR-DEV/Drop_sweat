// Cycles et contrôles fonctionnels en jeu (lot 6.3f), ce que les tests d'automatisation ne peuvent pas jouer : vraie
// boucle de jeu, rendu, évaluation en tâche de fond. Lancement (unreal/build.ps1 -Cycles) :
//   UnrealEditor.exe DropSweatHost.uproject /Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatCycleMode -game
//     -RenderOffscreen -ForceRes -resx=1280 -resy=720 -UseFixedTimeStep -FPS=60 [-DropSweatCyclesOut=<dossier>]
// Étapes, dans l'ordre :
//   1. chauffe : corniche, plante et personnage chargés, joués 120 images, détruits, ramasse-miettes ; état de départ ;
//   2. dix cycles : créer les trois supports et leurs composants, jouer 60 images, détruire, CollectGarbage ; mémoire
//      du processus et objets vivants (composants, ISM, instances de matériau, maillages) relevés après chaque cycle ;
//   3. destruction pendant la tâche : vingt fois, composant ou acteur détruit entre TG_PrePhysics (lancement de
//      l'évaluation) et TG_PostUpdateWork (reprise), ce mode tiquant en TG_PostPhysics ;
//   4. retour après occultation : support hors champ 5 s, puis de retour ; impacts et trame de la première image ;
//   5. image du support sec : séchage 1 contre le matériau sec du banc (deux captures du sec pour le bruit de l'image).
// Résultats : <dossier>/cycles-ue-<date>.json et lignes LogDropSweatCycles du journal.
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "DropSweatCycleMode.generated.h"

class UAnimSequence;
class UCameraComponent;
class UDropSweatBinding;
class UDropSweatComponent;
class UMaterialInterface;
class UMeshComponent;
struct FDropSweatFrame;

UCLASS()
class ADropSweatCycleMode : public AGameModeBase
{
	GENERATED_BODY()

public:
	ADropSweatCycleMode();
	virtual void StartPlay() override;
	virtual void Tick(float DeltaSeconds) override;

private:
	struct FKind
	{
		UDropSweatBinding* Binding = nullptr;
		UMaterialInterface* Wet = nullptr;
		UMaterialInterface* Dry = nullptr;
		UAnimSequence* Anim = nullptr;
		FVector Location = FVector::ZeroVector;
		FVector Center = FVector::ZeroVector;
	};
	struct FSpawned
	{
		TWeakObjectPtr<AActor> Actor;
		TWeakObjectPtr<UMeshComponent> Mesh;
		TWeakObjectPtr<UDropSweatComponent> Drops;
	};
	/** mémoire du processus et objets vivants */
	struct FMem
	{
		double UsedMb = 0;
		int32 Objects = 0, Components = 0, Isms = 0, Mids = 0, Meshes = 0;
		FString ToJson() const;
	};
	/** une évaluation du composant observé (OnEvaluated) */
	struct FEval
	{
		uint64 Frame = 0;
		int32 Impacts = 0;
		int32 Num = 0;
		bool bMatchesFresh = true;
	};
	enum class EPhase : uint8 { Warmup, Cycles, Destroy, Occlusion, Dry, Done };

	UPROPERTY(Transient)
	TArray<TObjectPtr<UObject>> Keep;

	UPROPERTY(Transient)
	TObjectPtr<UCameraComponent> Camera;

	TArray<FKind> Kinds;
	TArray<FSpawned> Live;
	FString OutDir;
	EPhase Phase = EPhase::Warmup;
	int32 F = 0;
	int32 Step = 0;
	bool bReady = false;

	FMem Baseline;
	TArray<FMem> CycleMem;
	TArray<int32> CycleDrops;
	FMem AfterDestroy;
	int32 DestroyTries = 0, DestroyedPending = 0;

	TArray<FEval> Evals;
	FDelegateHandle EvalHandle;
	int32 PausedFrames = 0, OffFrames = 0, BackDrawn = -1, BackNum = -1;
	uint64 BackStartFrame = 0;

	TArray<FColor> ShotWet, ShotDry1, ShotBare1, ShotBare2;
	TArray<FColor>* ShotTarget = nullptr;
	FDelegateHandle ShotHandle;

	FSpawned Spawn(int32 Kind, bool bDrops);
	void DestroyAll();
	FMem Measure() const;
	void Look(const FVector& Eye, const FVector& Target);
	void Next(EPhase To);
	void Watch(UDropSweatComponent* D);
	bool Capture(TArray<FColor>& Into);
	void Finish();
};
