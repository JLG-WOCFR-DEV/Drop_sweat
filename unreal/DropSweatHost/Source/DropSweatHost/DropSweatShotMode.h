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
//     [-DropSweatScene=static] (jalon 3.8 : la capsule du personnage en maillage statique, même boucle)
//     [-DropSweatBench[=images]] (jalon 3.8 : pas de capture ; lecture continue, coût du composant, des fils et du GPU
//     avec les gouttes puis sans (niveau 2), régions de trace DropSweat_on et DropSweat_off pour Insights)
//     [-DropSweatIntensity=x] (intensité du composant)
//     [-DropSweatLodSweep] (jalon 3.8 : caméra reculée puis rapprochée par paliers le long de son axe, niveau de détail
//     choisi par le composant ; à chaque palier px/mm, niveau, gouttes et paramètres d'humidité du support au journal,
//     une capture à l'entrée de chaque niveau)
//     [-DropSweatFilm=images -benchmark -fps=N] (jalon 6.7 : une capture par image à pas fixe, f0000.png…, depuis le
//     premier instant ; [-DropSweatFilmFrost=t:v,…], [-DropSweatFilmDryness=t:v,…], [-DropSweatFilmMud=t:v,…] et
//     [-DropSweatFilmMudDryness=t:v,…] : valeurs selon le temps du film ;
//     [-DropSweatCamera=ex,ey,ez,tx,ty,tz] : œil et cible en mètres, repère du glTF ; lancé par tools/film/film.mjs)
// Hors -DropSweatLodSweep, le niveau 0 est imposé : les captures de comparaison gardent toutes les gouttes.
// La capture attend la fin des compilations de shaders à la demande, puis 90 images de convergence (TSR, Lumen).
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "DropSweatShotMode.generated.h"

class UActorComponent;
class UDropSweatComponent;
class UMeshComponent;
class USkeletalMeshComponent;
#if WITH_DROPSWEAT_NIAGARA
class FNiagaraDataSet;
class FNiagaraSystemInstance;
#endif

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
	TObjectPtr<UActorComponent> Niagara;

	UPROPERTY(Transient)
	TObjectPtr<UActorComponent> Bridge;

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
	// étape 4.2 : boucle bakée sur le personnage animé (-DropSweatPosed), écart des gouttes en glisse à la gravité
	// pendant la lecture (même mesure que « pnpm character --align »)
	bool bPosed = false;
	int64 AlignCount = 0;
	int64 AlignOver20 = 0;
	double AlignSum = 0;
	/** écart max (s) entre l'instant du clip montré par les gouttes et la position de l'animation, après les ticks */
	double MaxClipGap = 0;
	void MeasureAlignment();
	void PostActorTick(UWorld* InWorld, ELevelTick TickType, float DeltaSeconds);

	// Niagara seul : particules contre poses du rendu ISM, après tous les ticks (Niagara tique en dernier)
	bool bNiagaraDrops = false;
	float AnimSeconds = 1.f;

	// film image par image (jalon 6.7)
	int32 FilmFrames = 0;
	TArray<FVector2f> FilmFrost;
	TArray<FVector2f> FilmDryness;
	/** boue du support (lot 7.6b) */
	TArray<FVector2f> FilmMud;
	TArray<FVector2f> FilmMudDryness;
	/** croûte de la semelle (lot 7.6f) */
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Crust;
	void ApplyFilmMud(float T);
	struct FFilmCamKey { float T = 0.f; FVector Eye = FVector::ZeroVector; FVector Target = FVector::ZeroVector; };
	TArray<FFilmCamKey> FilmCamPath;
	TArray<FString> FilmLog;
	FVector FilmTarget = FVector::ZeroVector;
	bool bFilmAutoLod = false;
	bool bFilmWetLod2 = false;
	static float FilmValue(const TArray<FVector2f>& Keys, float T);
	void ApplyFilmCam(float T);
	void StartFilm();
	void TickFilm(float DeltaSeconds);

	// banc de mesure (jalon 3.8) : lecture continue, phases « on » (niveau 0) et « off » (niveau 2), régions de trace
	int32 BenchFrames = 0;
	int32 BenchPhase = 0;
	int32 BenchCount = 0;
	double BenchGpuOn = 0;
	struct FBench
	{
		TArray<float> Component;
		TArray<float> Gpu;
		double Eval = 0, Update = 0, Material = 0, Push = 0, Game = 0, Render = 0, Async = 0;
		int64 Drops = 0, Written = 0, Runs = 0;
	};
	FBench Bench;
	void StartBench();
	void TickBench();

	// balayage des niveaux de détail (jalon 3.8)
	UPROPERTY(Transient)
	TObjectPtr<UMeshComponent> HostMeshComponent;
	TWeakObjectPtr<AActor> CameraActor;
	bool bLodSweep = false;
	int32 SweepStep = 0;
	int32 SweepFrames = 0;
	int32 SweepCaptured = 0; // bit par niveau capturé
	int32 SweepLastLod = -1;
	FString SweepPending;
	FVector SweepTarget = FVector::ZeroVector;
	FVector SweepAxis = FVector::ZeroVector;
	TArray<double> SweepDistances;
	void TickLodSweep();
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
#if WITH_DROPSWEAT_NIAGARA
	void VerifySplash(const FNiagaraDataSet& Data, int32 Count, FNiagaraSystemInstance& Instance);
	void VerifyNiagara();
#endif
	void LogNiagara() const;

	// jalon 6.0 : scène témoin autonome (-DropSweatWitness, fonctionne en Development et en Shipping sans console)
	bool bWitnessMode = false;
	bool bInteractiveMode = false;
	struct FWitnessSupport
	{
		FString Name;
		TWeakObjectPtr<UDropSweatComponent> Comp;
		TWeakObjectPtr<UMeshComponent> Mesh;
		FBox Bounds = FBox(ForceInit);
		bool bSkinned = false;
		bool bObservedOffscreenPaused = false;
	};
	TArray<FWitnessSupport> WitnessSupports;
	FVector WitnessOverviewEye = FVector::ZeroVector;
	FRotator WitnessOverviewRot = FRotator::ZeroRotator;
	int32 WitnessPhase = 0;
	double WitnessPhaseElapsed = 0.0;
	double WitnessTotalElapsed = 0.0;
	int32 WitnessPhaseFrames = 0;
	bool bWitnessOffscreenPhase = false;
	bool bWitnessFrostStarted = false;
	double WitnessFirstFrostMs = 0.0;
	double WitnessMaxSkeletonLagCm = 0.0;
	/** images en retard de plus de 0,01 cm (vingt au plus) : étape, image dans l'étape, retard en cm */
	TArray<FString> WitnessLagFrames;
	int32 WitnessSkinnedChecks = 0;
	int32 WitnessFrozenLagInvalid = 0;
	FString WitnessNiagaraMode;
	FString WitnessPendingFile;
	int32 WitnessPendingWait = 0;
	TArray<FString> WitnessPhaseJson;
	void StartWitness();
	void TickWitness(float DeltaSeconds);
	void ApplyWitnessCamera(int32 PhaseIndex, bool bLookAway);
	FString BuildWitnessPhaseJson(const FString& Tag) const;
	void WriteWitnessReport() const;
};
