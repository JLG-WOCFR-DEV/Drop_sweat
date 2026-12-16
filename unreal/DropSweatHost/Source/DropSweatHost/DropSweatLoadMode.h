// Banc de charge (lot 6.3d) : combien de supports DropSweat le jeu supporte, avec des chiffres comparables au Web.
// Lancement (unreal/build.ps1 -Load plant|character|mixed -Count 1,10,50) :
//   UnrealEditor.exe DropSweatHost.uproject /Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatLoadMode -game
//     -RenderOffscreen -ForceRes -resx=2560 -resy=1440 -UseFixedTimeStep -FPS=60 -dpcvars=r.VSync=0,t.MaxFPS=0
//     -DropSweatLoad=plant|character|mixed -DropSweatLoadCount=n [-DropSweatLoadPairs=3] [-DropSweatLoadFrames=2000]
//     -DropSweatLoadOut=<dossier>
// Scènes : plantes sur des grilles (30 % proches, 40 % moyennes, 30 % hors champ ; 15 / 20 / 15 à 50), personnages
// (20 % proches, 40 % intermédiaires, 40 % éloignés ; 2 / 4 / 4 à 10), mixed : les effectifs relevés dans Raider en
// 6.3c (deux supports statiques proches au niveau 0, un personnage à 1,1 m). Boucles décalées par Seek(i × T / n),
// animations décalées de même. Caméra en travelling, fonction du numéro d'image dans le passage : chaque passage voit
// les mêmes images (pas fixe de 1/60 s).
// États alternés dans le même processus, après 300 images de chauffe : full, nodrops (ForcedLod = 2), bare
// (composants retirés, matériau sec sans MF_DropSweat_Wetness, /Game/DropSweatDemo/Bench), répétés par paire. Les
// 60 premières images de chaque passage ne sont pas relevées (temps GPU en retard, mise en pause hors champ).
// Données brutes en mémoire, CSV écrit à la fin : <dossier>/load-ue-<scène>-<n>-<date>.csv (tools/bench/load-report.mjs).
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "DropSweatLoadMode.generated.h"

class UAnimSequence;
class UCameraComponent;
class UDropSweatBinding;
class UDropSweatComponent;
class UMaterialInterface;
class UMeshComponent;
class USkeletalMeshComponent;

UCLASS()
class ADropSweatLoadMode : public AGameModeBase
{
	GENERATED_BODY()

public:
	ADropSweatLoadMode();
	virtual void StartPlay() override;
	virtual void Tick(float DeltaSeconds) override;

private:
	/** un support : maillage, matériau d'humidité et matériau sec, liaison, décalages dans la boucle et l'animation */
	struct FSupport
	{
		TWeakObjectPtr<UMeshComponent> Mesh;
		TWeakObjectPtr<USkeletalMeshComponent> Body;
		TWeakObjectPtr<UDropSweatComponent> Drops;
		UDropSweatBinding* Binding = nullptr;
		UMaterialInterface* Wet = nullptr;
		UMaterialInterface* Dry = nullptr;
		UAnimSequence* Anim = nullptr;
		float LoopOffset = 0.f;
		float AnimOffset = 0.f;
		FVector Light = FVector::UpVector;
		const TCHAR* Group = TEXT("");
	};

	/** une image relevée ; NaN : colonne sans objet (cellule vide du CSV) */
	struct FRow
	{
		int32 Pair = 0;
		int32 State = 0;
		int32 Frame = 0;
		double Values[20];
	};

	/** chargements, maintenus contre le ramasse-miettes (les acteurs appartiennent au niveau) */
	UPROPERTY(Transient)
	TArray<TObjectPtr<UObject>> Keep;

	TArray<FSupport> Supports;
	TArray<FRow> Rows;
	FString Scene;
	FString OutDir;
	int32 Count = 0;
	int32 Pairs = 3;
	int32 PassFrames = 2000;
	bool bReady = false;

	// séquence : -1 chauffe, puis passages (paire, état) ; Frame compte les images du passage en cours
	int32 Pass = -1;
	int32 Frame = 0;
	double LastTime = 0;
	bool bLoggedView = false;

	UPROPERTY(Transient)
	TObjectPtr<UCameraComponent> Camera;

	FVector Focus = FVector::ZeroVector;
	double ViewDistance = 100.0;

	void BuildScene();
	void AddSupport(const FVector& Location, const FRotator& Rotation, UDropSweatBinding* Binding, UMaterialInterface* Wet, UMaterialInterface* Dry,
		UAnimSequence* Anim, const TCHAR* Group, int32 Index, int32 Total);
	void ApplyState(int32 State);
	void EnsureDrops(FSupport& S);
	void SeekAll();
	void PlaceCamera(int32 FrameInPass);
	void Record(int32 State, double FrameMs);
	void Finish();
};
