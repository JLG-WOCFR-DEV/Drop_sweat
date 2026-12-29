// Composant autonome (PLAN §8.3) : à poser sur l'acteur, cible un maillage statique ou squelettique, évalue la trame
// de la boucle à chaque image et la dessine par deux UInstancedStaticMeshComponent transitoires (calottes, gouttes en
// vol). D'autres consommateurs (pont Niagara, gameplay) lisent GetCurrentFrame() ou l'événement OnEvaluated.
#pragma once

#include "CoreMinimal.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/SceneComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatFrost.h"
#include "DropSweatPinch.h"
#include "Engine/EngineBaseTypes.h"
#include "Tasks/Task.h"
#include "DropSweatComponent.generated.h"

class UDropSweatAsset;
class UDropSweatBinding;
class UMaterialInterface;
class UMaterialInstanceDynamic;
class UMeshComponent;
class UTexture2D;
class UStaticMesh;
struct FDropSweatFile;

DECLARE_MULTICAST_DELEGATE_OneParam(FOnDropSweatEvaluated, const FDropSweatFrame& /*Frame*/);

class UDropSweatComponent;

/**
 * Lancement de l'évaluation en tâche de fond : l'évaluation et la préparation des instances tournent dans une tâche ; le
 * tick principal (TG_PostUpdateWork) l'attend et écrit les instances. Support non skinné : lancée en TG_PrePhysics, elle
 * occupe le reste de l'image. Support skinné (`bAfterPose`) : lancée au début de TG_PostUpdateWork, après la pose de
 * l'image (PLAN §8.3), avant toute reprise ; les personnages s'évaluent en même temps au lieu de se suivre.
 */
USTRUCT()
struct FDropSweatKickTickFunction : public FTickFunction
{
	GENERATED_BODY()

	UDropSweatComponent* Target = nullptr;
	bool bAfterPose = false;

	virtual void ExecuteTick(float DeltaTime, ELevelTick TickType, ENamedThreads::Type CurrentThread, const FGraphEventRef& MyCompletionGraphEvent) override;
	virtual FString DiagnosticMessage() override;
	virtual FName DiagnosticContext(bool bDetailed) override;
};

template<>
struct TStructOpsTypeTraits<FDropSweatKickTickFunction> : public TStructOpsTypeTraitsBase2<FDropSweatKickTickFunction>
{
	enum { WithCopy = false };
};

UCLASS(ClassGroup = (Rendering), meta = (BlueprintSpawnableComponent))
class DROPSWEAT_API UDropSweatComponent : public USceneComponent
{
	GENERATED_BODY()

public:
	UDropSweatComponent();

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	TObjectPtr<UDropSweatAsset> Asset;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	TObjectPtr<UDropSweatBinding> Binding;

	/** maillage support ; à défaut, le composant parent s'il est un UMeshComponent */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (UseComponentPicker, AllowedClasses = "/Script/Engine.MeshComponent"))
	FComponentReference TargetMesh;

	/** 0..1 : part des gouttes visibles (rang) et force de l'humidité */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (ClampMin = "0", ClampMax = "1"))
	float Intensity = 1.f;

	/** vitesse de lecture */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	float TimeScale = 1.f;

	/** 0..1 : séchage forcé (abri) ; réduit l'humidité et la part des gouttes visibles */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (ClampMin = "0", ClampMax = "1"))
	float Dryness = 0.f;

	/**
	 * 0..1 : plancher de l'eau absorbée par le support (assombrissement seul), partout sur le maillage : pierre restée
	 * humide entre deux averses. Le réglage du matériau (DropSweat_AbsorbMin) l'emporte s'il est plus grand
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (ClampMin = "0", ClampMax = "1"))
	float AbsorbMin = 0.f;

	/**
	 * distance de disparition des gouttes (cm, 0 = sans limite) : au-delà, entre la vue et la boîte englobante du
	 * support, le composant passe au niveau 2 (plus aucune évaluation)
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	float MaxDrawDistance = 0.f;

	/*
	 * Niveaux de détail (PLAN §5.5, mêmes règles que DropSweatPlayer), en pixels d'écran par millimètre au point du
	 * support le plus proche de la vue :
	 *   0 : gouttes, humidité, micro-condensation ;
	 *   1 (sous Lod1PxPerMm) : sans micro-condensation ; les gouttes dont le diamètre à l'écran passe sous
	 *       DropMinPixels fondent (les plus petites d'abord) ;
	 *   2 (sous Lod2PxPerMm) : plus aucune évaluation de piste, humidité constante (moyenne du fichier).
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail", meta = (ClampMin = "0"))
	float Lod1PxPerMm = 4.f;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail", meta = (ClampMin = "0"))
	float Lod2PxPerMm = 0.5f;

	/** diamètre à l'écran (pixels) sous lequel une goutte fond au niveau 1 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail", meta = (ClampMin = "0"))
	float DropMinPixels = 1.5f;

	/**
	 * au niveau 2, garder la carte d'humidité au lieu de sa moyenne : les traînées restent visibles de loin, sans
	 * saute au changement de niveau ; toujours aucune goutte évaluée
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail")
	bool bWetMapAtLod2 = false;

	/** marge relative entre l'entrée et la sortie d'un niveau (évite le battement) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail", meta = (ClampMin = "0"))
	float LodHysteresis = 0.15f;

	/** niveau imposé (0, 1, 2) ; −1 = calculé */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail", meta = (ClampMin = "-1", ClampMax = "2"))
	int32 ForcedLod = -1;

	/**
	 * en jeu, suspend l'évaluation tant que le maillage support n'est pas dessiné (hors champ, caché, ou jamais
	 * apparu après 0,5 s) : le temps de boucle avance, les instances restent figées, aucun impact n'est remonté
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Détail")
	bool bPauseWhenNotRendered = true;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bAutoPlay = true;

	/**
	 * Support animé pendant le bake (étape 4.2, asset avec PoseClip) : le temps de boucle suit l'horloge de l'animation
	 * du maillage cible (mode « Use Animation Asset », instance à nœud unique) ; la goutte est alors montrée sur la pose
	 * que le bake a utilisée. Sans instance à nœud unique (Animation Blueprint), régler le temps par SyncToClipTime ou
	 * animer depuis GetClipTime.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bFollowAnimation = true;

	/** dessine les gouttes par maillages instanciés (désactiver pour un rendu par Niagara seul) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bRenderWithInstancedMesh = true;

	/** maillage des gouttes posées (calotte unité) ; à défaut, calotte construite à l'angle de contact du fichier */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	TObjectPtr<UStaticMesh> CapMesh;

	/** angle de contact (degrés) de CapMesh : SM_DropCap_Hi et SM_DropCap_Lo du plugin sont des demi-sphères (90°) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "1", ClampMax = "179"))
	float CapMeshContactAngle = 90.f;

	/** maillage des gouttes en vol (sphère unité) ; à défaut, sphère construite */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	TObjectPtr<UStaticMesh> SphereMesh;

	/** matériau des gouttes ; à défaut, /DropSweat/Materials/M_DropSweat_Drop */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	TObjectPtr<UMaterialInterface> DropMaterial;

	/** direction vers la lumière principale (repère monde), pour la fausse caustique et le bord (déduite du soleil si bAutoDirectLight) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	FVector LightDirection = FVector(0.4, 0.5, 0.8);

	/** présence de lumière directe non masquée (0..1 ; utilisée telle quelle si bAutoDirectLight est faux ; lot 6.4a) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0", ClampMax = "1"))
	float DirectLight = 1.f;

	/**
	 * Détection automatique de la lumière directe (lot 6.4a) : cherche la lumière directionnelle active la plus forte du
	 * monde (composant de n'importe quel acteur, SunSky compris), en déduit LightDirection, tire un rayon du centre du support vers elle au plus 4 fois/s (support ignoré)
	 * et lisse le résultat sur 0,3 s. Désactiver pour piloter DirectLight et LightDirection depuis le jeu (ex. Raider).
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	bool bAutoDirectLight = true;

	/** gain de la caustique liée au fond (calé sur la luminance du témoin sous l'éclairage de référence ; lot 6.4a) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0"))
	float CausticGain = 2.5f;

	/** modulation directionnelle et angulaire du bord sombre (0 = anneau uniforme témoin, 1 = formule complète ; lot 6.4a) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0", ClampMax = "1"))
	float RimSide = 1.f;

	/** facteur du bord sombre vu de face (N·V = 1 ; lot 6.4a) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0", ClampMax = "1"))
	float RimView = 0.7f;

	/** valeur effective (lissée en mode automatique) de lumière directe envoyée au matériau des gouttes (lot 6.4a) */
	UFUNCTION(BlueprintPure, Category = "DropSweat|Rendu")
	float GetEffectiveDirectLight() const { return bAutoDirectLight ? SmoothedDirectLight : FMath::Clamp(DirectLight, 0.f, 1.f); }

	/**
	 * Givre (PLAN §13.4), piloté par le jeu : un front de gel part des bords et des arêtes vives puis des faces
	 * tournées vers le ciel du fichier (+Y glTF) ; les gouttes atteintes se figent (pointe, glace), celles nées après
	 * sont cachées ; le support se couvre de givre (MF_DropSweat_Wetness, DropSweat_Frost). Dégel en redescendant.
	 * Seuils calculés au premier givre non nul (DropSweatFrost::ComputeSeeds).
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Givre et buée", meta = (ClampMin = "0", ClampMax = "1"))
	float Frost = 0.f;

	/** buée du support (PLAN §13.3), 0 à 1 : multiplie la densité des gouttelettes de MF_DropSweat_Wetness */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Givre et buée", meta = (ClampMin = "0", ClampMax = "1"))
	float Condensation = 1.f;

	/** temps depuis l'apparition de la buée (s) : les gouttelettes grossissent avec lui ; grand = buée établie */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Givre et buée", meta = (ClampMin = "0"))
	float FogAge = 1e6f;

	/** longueur capillaire (m) de la forme des gouttes selon leur taille (docs/SHAPE.md ; eau : 2,7 mm) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0.0001"))
	float CapillaryLength = 2.7e-3f;

	/** force de l'affaissement des grosses gouttes sur pente (1 = eau, 0 = aucun) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0"))
	float Sag = 1.f;

	/**
	 * durée (s) du col quand une goutte se détache (lot 6.4d.3) : 0 = aucun, 0,04 conseillé. La goutte s'étire, un col la
	 * relie à son reliquat, puis se rompt. Effet artistique, plus lent que la physique ; suspendu sous givre
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu", meta = (ClampMin = "0", ClampMax = "0.2"))
	float PinchTime = 0.f;

	/** pré-calcule en tâche de fond les seuils et la texture de givre dès BeginPlay (6.1c, activation ≤ 2 ms) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Givre et buée")
	bool bPrewarmFrost = false;

	/** gouttes gelées maintenues (givre, hors copies en cours de dégel) */
	int32 GetFrozenCount() const { WaitAsync(); return FrostHold.FrozenCount(); }
	/** copies en cours de fondu de dégel (6.1b) */
	int32 GetThawingCount() const { WaitAsync(); return FrostHold.ThawingCount(); }

	/** Lance en tâche de fond la préparation du givre (base partagée sur l'asset + seuils selon l'orientation + rastérisation UV) (6.1c). */
	UFUNCTION(BlueprintCallable, Category = "DropSweat|Givre et buée")
	void PrepareFrost();

	/** Vrai lorsque la préparation du givre est terminée et prête pour une activation sans pic sur le fil de jeu. */
	UFUNCTION(BlueprintPure, Category = "DropSweat|Givre et buée")
	bool IsFrostPrepared() const;

	/** Recalcule les seuils de givre pour l'orientation monde courante à partir de la base partagée (sans relancer Dijkstra) (6.1c). */
	UFUNCTION(BlueprintCallable, Category = "DropSweat|Givre et buée")
	void RefreshFrostOrientation();

	/**
	 * Règle les paramètres DropSweat_* (carte, temps, boucle, séchage, intensité, sécheresse, mètres par UV) des
	 * matériaux du maillage cible qui les exposent (MF_DropSweat_Wetness), par un MID créé sur chaque emplacement.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	bool bDriveHostMaterials = true;

	/** instant de boucle courant (s) */
	UPROPERTY(VisibleInstanceOnly, BlueprintReadOnly, Category = "DropSweat")
	float LoopTime = 0.f;

	/**
	 * Trame de la dernière évaluation (repère local du maillage, cm). Pendant une évaluation en tâche de fond (entre
	 * TG_PrePhysics et TG_PostUpdateWork), attend la tâche et rend la trame de l'image en cours.
	 */
	const FDropSweatFrame& GetCurrentFrame() const { WaitAsync(); return Frame; }

	/**
	 * appelé après chaque évaluation ; une fois de plus, sans impacts, quand le composant se suspend hors champ, et avec
	 * une trame vide quand l'asset est retiré. Un abonné peut appeler Seek, SyncToClipTime ou Refresh, ou détruire le
	 * composant : Refresh est alors remis à la fin de la mise à jour en cours, et fait une seule fois.
	 */
	FOnDropSweatEvaluated OnEvaluated;

	/** Place la lecture à l'instant `Seconds` (sans remonter d'impacts). */
	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	void Seek(float Seconds);

	/** Instant du clip joué par le bake à l'instant de boucle courant (support animé) ; −1 sans clip. */
	UFUNCTION(BlueprintPure, Category = "DropSweat")
	float GetClipTime() const;

	/** Place la boucle à l'instant qui montre l'instant `ClipSeconds` du clip, au plus près de l'instant courant. */
	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	void SyncToClipTime(float ClipSeconds);

	/** instant du clip à l'instant de boucle `Tau` (packages/format/src/pose.ts, clipTimeAt) */
	static double ClipTimeAt(double Tau, double ClipDuration, int32 Cycles, double ForcingSeconds);

	/** instant de boucle qui montre l'instant `Clip` du clip, copie la plus proche de `Previous` (loopTimeFromClip) */
	static double LoopTimeFromClip(double Clip, double Previous, double ClipDuration, int32 Cycles, double ForcingSeconds, double LoopSeconds);

	/** Évalue et met à jour le rendu pour l'instant courant, sans avancer le temps. */
	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	void Refresh();

	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	UMeshComponent* GetTargetMeshComponent() const;

	/**
	 * Transformation (repère du maillage support) de la goutte `Index` telle que la dessine le rendu ISM : calotte
	 * unité d'angle `CapContactAngle` (°) pour une goutte posée, sphère unité pour une goutte en vol. `ContactAngle`
	 * est l'angle de contact du fichier (hauteur de la calotte de chaque goutte).
	 */
	static FTransform ComputeDropTransform(const FDropSweatFrame& Frame, int32 Index, double ContactAngle, double CapContactAngle);

	/** angle de contact du fichier (°), 90 sans asset */
	double GetContactAngle() const;

	/**
	 * angle de contact (°) de la calotte dessinée par le rendu ISM : CapMesh, sinon celle construite, à l'angle du
	 * fichier lu à sa construction (un autre asset posé ensuite garde cette calotte, ses gouttes sont mises à l'échelle)
	 */
	double GetDrawnCapContactAngle() const { return CapMesh ? double(CapMeshContactAngle) : BuiltCapMesh ? BuiltCapContactAngle : GetContactAngle(); }

	/** vrai entre le lancement de l'évaluation en tâche de fond et sa reprise (TG_PostUpdateWork) */
	bool IsAsyncPending() const { return AsyncState == EAsyncState::Launched; }

	/** vrai si la dernière évaluation a suivi la pose d'un maillage squelettique */
	bool IsFollowingSkeleton() const { return bSkinnedFrame; }

	/**
	 * Écart maximal (cm) entre les gouttes de la trame courante et les mêmes gouttes réévaluées sur la pose actuelle
	 * du squelette : nul si l'évaluation a bien eu lieu après la mise à jour de la pose de l'image (aucun retard).
	 */
	double MeasureSkeletonLag();

	/**
	 * Dernière mesure : instances, puis temps du fil de jeu passé à évaluer et à mettre à jour les instances (ms). En
	 * tâche de fond, l'évaluation compte le lancement et l'attente, et la tâche elle-même est GetStatAsyncMs (hors fil
	 * de jeu, 0 sans tâche). Les matériaux du support (paramètres DropSweat_*) sont comptés à part : GetStatMaterialMs,
	 * mesuré à chaque appel de UpdateMaterials (lot 6.3a ; ils étaient jusque-là hors de toute mesure).
	 */
	int32 GetStatInstances() const { return StatDrops; }
	double GetStatEvalMs() const { return StatEvalMs; }
	double GetStatUpdateMs() const { return StatUpdateMs; }
	double GetStatAsyncMs() const { return StatAsyncMs; }
	double GetStatMaterialMs() const { return StatMaterialMs; }
	/** instances réécrites dans l'ISM à la dernière mise à jour, et appels de l'API ISM (mise à jour sélective) */
	int32 GetStatWritten() const { return StatWritten; }
	int32 GetStatRuns() const { return StatRuns; }

	/** niveau de détail courant (0, 1, 2), pixels par millimètre mesurés (0 sans vue), image suspendue (hors rendu) */
	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	int32 GetLod() const { return Lod; }
	double GetStatPxPerMm() const { return StatPxPerMm; }
	bool IsPaused() const { return bPaused; }

	/** Niveau suivant `Current` pour `PxPerMm` (seuils, marge relative de sortie). */
	static int32 SelectLod(double PxPerMm, int32 Current, double Lod1PxPerMm, double Lod2PxPerMm, double Hysteresis);

	/** Haut du monde dans le repère du fichier, pour un support de transformation `Target` (givre des faces vers le ciel). */
	static FVector3d FrostUpInFileSpace(const FTransform& Target, const FDropSweatSpace& Space);

	/** Niveau 1 : fondu (Misc.x) des gouttes par diamètre à l'écran, smoothstep(min, 2 min) ; PxPerCm au support. */
	static void FadeBySize(FDropSweatFrame& Frame, double PxPerCm, double DropMinPixels);

	virtual void OnRegister() override;
	virtual void OnUnregister() override;
	virtual void BeginPlay() override;
	virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;
	virtual void RegisterComponentTickFunctions(bool bRegister) override;
	virtual void BeginDestroy() override;

	/** lancement de l'évaluation (FDropSweatKickTickFunction) ; `bAfterPose` : passe des supports skinnés */
	void KickAsync(float DeltaTime, bool bAfterPose = false);

private:
	/** horloge du clip (s) du maillage cible s'il joue un asset d'animation (nœud unique) et que l'asset a un clip */
	bool GetAnimationClipTime(double& OutClip) const;
	/** période de forçage (s) de l'asset */
	double GetForcingSeconds() const;
	bool EnsureEvaluator();
	void EnsureRenderComponents();
	void DestroyRenderComponents();
	void Evaluate(float DeltaSeconds, bool bCollectImpacts);
	void UpdateInstances();
	/** évaluation et rendu à l'instant courant, sur place */
	void UpdateNow();
	/** OnEvaluated ; un Refresh demandé par un abonné attend la fin de la mise à jour (RunRequestedRefresh) */
	void BroadcastFrame();
	void RunRequestedRefresh();
	bool bBroadcasting = false;
	bool bRefreshRequested = false;

	/** une évaluation : préparée sur le fil de jeu, exécutée sur place ou en tâche de fond, conclue sur le fil de jeu */
	struct FEvalJob
	{
		double LoopTime = 0, Prev = 0, Effective = 0, FadePxPerCm = 0, UploadPxPerCm = 0, DropMinPixels = 0;
		FDropSweatSpace Space;
		const IDropSweatSurface* Surface = nullptr;
		bool bImpacts = false, bLod2 = false, bFrost = false, bInstances = false;
		float FrostDeltaSeconds = 0.f;
		FDropSweatFrostHold::FApplyContext FrostContext;
		double Contact = 0, DrawnContact = 0;
		/** col des gouttes qui se détachent ; nul sans effet */
		FDropSweatPinch* Pinch = nullptr;
		double TaskMs = 0;
	};
	bool BeginEvaluate(float DeltaSeconds, bool bCollectImpacts, FEvalJob& Job);
	void RunEvaluate(const FEvalJob& Job);
	void EndEvaluate(const FEvalJob& Job);
	/** composants ISM prêts (fil de jeu) ; faux sans rendu ISM */
	bool PrepareRender();
	/** emplacements et poses des instances, sans toucher aux ISM (tâche possible) */
	void PrepareInstances(double Contact, double DrawnContact, double UploadPxPerCm);
	/** écriture des emplacements modifiés dans les ISM (fil de jeu) */
	void FlushInstances();
	/** suspension hors rendu (temps avancé, rien d'évalué) ; vrai si suspendu */
	bool PauseIfNotRendered(float Dt, float RealDt);
	bool IsTargetSkinned() const;
	/** attente de la tâche, puis fin de l'évaluation, écriture des instances et des matériaux */
	void FinishAsync();
	/** termine une évaluation lancée avant une commande (Seek, Refresh) : le tick principal ne refait rien */
	void SettleAsync();
	void WaitAsync() const { AsyncTask.Wait(); }
	enum class EAsyncState : uint8 { Idle, Launched, Paused, Consumed };
	EAsyncState AsyncState = EAsyncState::Idle;
	UE::Tasks::FTask AsyncTask;
	FEvalJob AsyncJob;
	double AsyncKickMs = 0;
	FDropSweatKickTickFunction KickTick;
	FDropSweatKickTickFunction SkinnedKickTick;
	/** le tick principal attend un tick de TG_PostUpdateWork ou plus tard, autre que les deux lancements */
	bool HasLatePrerequisite();
	bool bFlushPending = false;

	FDropSweatFrame Frame;
	/** temps réel écoulé depuis la dernière évaluation, pour la progression du gel (indépendant de la lecture) */
	float FrostDeltaSeconds = 0.f;
	FDropSweatFrostHold FrostHold;
	/** seuils de gel par sommet du fichier (repère de l'orientation courante), pour échantillonnage barycentrique (6.1b) */
	TArray<float> FrostVertexSeeds;
	/** seuil de gel rastérisé à l'UV de la carte (DropSweat_FrostSeed des matériaux du support) */
	UPROPERTY(Transient)
	TObjectPtr<UTexture2D> FrostSeedTexture;
	struct FFrostPrepResult
	{
		uint32 Generation = 0;
		/** contenu préparé : comparé à celui de l'asset, il invalide une préparation d'avant un réimport */
		TSharedPtr<const FDropSweatFile, ESPMode::ThreadSafe> File;
		TArray<float> Seeds;
		TArray<FVector3f> Points;
		TArray<uint8> Pixels;
		int32 Res = 512;
		/** seuils, points et texture de `File` (tâche possible) */
		bool Compute(const UDropSweatAsset& Source, const FDropSweatSpace& Space, const FVector3d& FileUp);
	};
	uint32 FrostPrepGen = 0;
	UE::Tasks::FTask FrostPrepTask;
	TSharedPtr<FFrostPrepResult, ESPMode::ThreadSafe> FrostPrepResult;
	FVector3d ComputeFrostUpInFileSpace() const;
	void CancelFrostPrep();
	bool ConsumePreparedFrost(bool bWait);
	void ApplyFrostPrepResult(FFrostPrepResult& Result);
	void EnsureFrostSeeds();
	/** seuils calculés sur place pour l'orientation courante */
	bool BuildFrostSeeds();
	TUniquePtr<FDropSweatEvaluator> Evaluator;
	/** construit au premier usage (PinchTime > 0), pour le fichier de `Evaluator` */
	TUniquePtr<FDropSweatPinch> Pinch;
	/** col réglé pour les propriétés courantes ; nul si PinchTime = 0 ou sous givre */
	FDropSweatPinch* CurrentPinch();
	TUniquePtr<FDropSweatProxySurface> RestSurface;
	TUniquePtr<FDropSweatSkinnedSurface> SkinnedSurface;
	TWeakObjectPtr<const UDropSweatBinding> SkinnedBinding;
	TArray<FMatrix> Palette;
	bool bSkinnedFrame = false;
	/** surface de la pose courante : skinnée si la cible est un maillage squelettique lié, sinon le repos */
	const IDropSweatSurface& CurrentSurface();
	/** contenu lu par l'évaluateur, tenu en vie : un réimport en pose un autre sur l'asset */
	TSharedPtr<const FDropSweatFile, ESPMode::ThreadSafe> EvaluatedFile;
	bool IsCurrentFile(const TSharedPtr<const FDropSweatFile, ESPMode::ThreadSafe>& File) const;
	double PrevLoopSeconds = 0;
	bool bHasPrev = false;
	/** les consommateurs d'OnEvaluated ont reçu une trame de l'asset courant */
	bool bFrameLive = false;

	UPROPERTY(Transient)
	TObjectPtr<UInstancedStaticMeshComponent> CapInstances;

	UPROPERTY(Transient)
	TObjectPtr<UInstancedStaticMeshComponent> SphereInstances;

	UPROPERTY(Transient)
	TObjectPtr<UStaticMesh> BuiltCapMesh;
	double BuiltCapContactAngle = 90.0;

	UPROPERTY(Transient)
	TObjectPtr<UStaticMesh> BuiltSphereMesh;

	/** matériaux des gouttes (calottes, gouttes en vol) et du support pilotés par le composant */
	UPROPERTY(Transient)
	TObjectPtr<UMaterialInstanceDynamic> CapMaterial;

	UPROPERTY(Transient)
	TObjectPtr<UMaterialInstanceDynamic> SphereMaterial;

	UPROPERTY(Transient)
	TArray<TObjectPtr<UMaterialInstanceDynamic>> HostMaterials;

	TWeakObjectPtr<UMeshComponent> HostMaterialsOwner;
	/** matériau de chaque emplacement à la dernière liaison : un changement par le jeu relance la liaison */
	TArray<TWeakObjectPtr<UMaterialInterface>> HostSlots;
	void BindHostMaterials();
	/** intensité et givre à zéro sur le support lié (cible changée, asset retiré, composant détruit) */
	void DryHostMaterials();
	/** dernières valeurs écrites dans chaque instance de matériau pilotée (paramètres réécrits seulement s'ils changent) */
	struct FMaterialCache
	{
		static constexpr int32 MaxScalars = 24;
		TWeakObjectPtr<UMaterialInstanceDynamic> Mid;
		float Scalars[MaxScalars] = {};
		uint32 ScalarValidMask = 0;
		TWeakObjectPtr<UTexture> Textures[3];
		FLinearColor Light = FLinearColor::Black;
		bool bLightSet = false;
		bool bParentRead = false;
		TWeakObjectPtr<UMaterialInterface> Parent;
		TWeakObjectPtr<UTexture> ParentMask;
		TWeakObjectPtr<UTexture> ParentWet;
		TWeakObjectPtr<UTexture> ParentFrostSeed;
		float ParentMicroMask = 1.f;
		float ParentWetOverride = -1.f;
		float ParentAbsorbMin = 0.f;
	};
	TArray<FMaterialCache> MaterialCaches;
	FMaterialCache& CacheFor(UMaterialInstanceDynamic* Mid);
	static void SetScalar(FMaterialCache& Cache, int32 Index, float Value);
	void UpdateMaterials();
	void UpdateAutoDirectLight(float DeltaSeconds);
	float SmoothedDirectLight = 1.f;
	float AutoDirectTarget = 1.f;
	float AutoDirectCooldown = 0.f;
	bool bAutoDirectInitialized = false;

	/** emplacement d'instance de chaque goutte de l'image précédente (vecteurs de mouvement corrects) */
	struct FSlots
	{
		TArray<int32> Free;
		TArray<FTransform> Current;
		/** pose courante et pose précédente de chaque emplacement, au format de l'ISM */
		TArray<FInstancedStaticMeshInstanceData> Matrices;
		TArray<FMatrix> PrevMatrices;
		TArray<float> Custom;
		TArray<uint8> Used;
		/** dernière écriture immobile (pose précédente ≈ courante) ; emplacement écrit vide (échelle nulle) ; à réécrire */
		TArray<uint8> Settled;
		TArray<uint8> Hidden;
		TArray<uint8> Dirty;
	};
	FSlots CapSlots;
	FSlots SphereSlots;
	/**
	 * Emplacement de chaque source de goutte (FDropSweatFrame::Source) et numéro de la mise à jour qui l'a écrit : une
	 * goutte est suivie quand sa source a été écrite à la mise à jour précédente. Table directe, sans hachage.
	 */
	struct FSlotEntry
	{
		uint32 Stamp = 0;
		int32 Slot = INDEX_NONE;
	};
	TArray<FSlotEntry> SlotTable;
	uint32 SlotStamp = 1;
	/** emplacement de chaque goutte de la trame et goutte suivie (tableaux de travail gardés d'une image à l'autre) */
	TArray<int32> SlotOf;
	TArray<uint8> Reused;
	TArray<int32> Pending;
	TArray<FTransform> DropTransforms;
	void Flush(UInstancedStaticMeshComponent* Ism, FSlots& Slots);

	double StatEvalMs = 0;
	double StatUpdateMs = 0;
	double StatAsyncMs = 0;
	double StatMaterialMs = 0;
	int32 StatDrops = 0;
	int32 StatWritten = 0;
	int32 StatRuns = 0;

	/** niveau de détail : vue la plus proche (pixels par millimètre au support), niveau retenu */
	int32 ComputeLod();
	bool GetViewScale(double& OutPxPerMm, double& OutDistance) const;
	/** avance signée (s) */
	double AdvanceTime(float DeltaSeconds);
	/** pixels par cm local du support (0 sans vue connue) : tolérance d'envoi selon la distance */
	double GetUploadPxPerCm() const;
	/** pixels par cm de la trame au niveau 1, 0 sans fondu */
	double GetFadePxPerCm() const;
	int32 Lod = 0;
	double StatPxPerMm = 0;
	bool bPaused = false;
	/** maillage support déjà vu dessiné depuis BeginPlay ; sinon, la suspension attend UnseenGraceSeconds */
	bool bSeenRendered = false;
	float UnseenSeconds = 0;
	static constexpr float UnseenGraceSeconds = 0.5f;
	/** instances déjà vidées (niveau 2) : rien à réécrire */
	bool bInstancesEmpty = false;
};
