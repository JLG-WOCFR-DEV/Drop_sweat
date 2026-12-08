// Composant autonome (PLAN §8.3) : à poser sur l'acteur, cible un maillage statique ou squelettique, évalue la trame
// de la boucle à chaque image et la dessine par deux UInstancedStaticMeshComponent transitoires (calottes, gouttes en
// vol). D'autres consommateurs (pont Niagara, gameplay) lisent GetCurrentFrame() ou l'événement OnEvaluated.
#pragma once

#include "CoreMinimal.h"
#include "Components/SceneComponent.h"
#include "DropSweatEvaluator.h"
#include "DropSweatComponent.generated.h"

class UDropSweatAsset;
class UDropSweatBinding;
class UInstancedStaticMeshComponent;
class UMaterialInterface;
class UMaterialInstanceDynamic;
class UMeshComponent;
class UStaticMesh;

DECLARE_MULTICAST_DELEGATE_OneParam(FOnDropSweatEvaluated, const FDropSweatFrame& /*Frame*/);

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

	/** distance de disparition des gouttes (cm, 0 = sans limite) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	float MaxDrawDistance = 0.f;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bAutoPlay = true;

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

	/** direction vers la lumière principale (repère monde), pour la fausse caustique du matériau des gouttes */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	FVector LightDirection = FVector(0.4, 0.5, 0.8);

	/**
	 * Règle les paramètres DropSweat_* (carte, temps, boucle, séchage, intensité, sécheresse, mètres par UV) des
	 * matériaux du maillage cible qui les exposent (MF_DropSweat_Wetness), par un MID créé sur chaque emplacement.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat|Rendu")
	bool bDriveHostMaterials = true;

	/** instant de boucle courant (s) */
	UPROPERTY(VisibleInstanceOnly, BlueprintReadOnly, Category = "DropSweat")
	float LoopTime = 0.f;

	/** trame de la dernière évaluation (repère local du maillage, cm) */
	const FDropSweatFrame& GetCurrentFrame() const { return Frame; }

	/** appelé après chaque évaluation */
	FOnDropSweatEvaluated OnEvaluated;

	/** Place la lecture à l'instant `Seconds` (sans remonter d'impacts). */
	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	void Seek(float Seconds);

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

	/** angle de contact (°) de la calotte dessinée par le rendu ISM (CapMesh, sinon celle construite) */
	double GetDrawnCapContactAngle() const { return CapMesh ? double(CapMeshContactAngle) : GetContactAngle(); }

	/** vrai si la dernière évaluation a suivi la pose d'un maillage squelettique */
	bool IsFollowingSkeleton() const { return bSkinnedFrame; }

	/**
	 * Écart maximal (cm) entre les gouttes de la trame courante et les mêmes gouttes réévaluées sur la pose actuelle
	 * du squelette : nul si l'évaluation a bien eu lieu après la mise à jour de la pose de l'image (aucun retard).
	 */
	double MeasureSkeletonLag();

	/** dernière mesure : instances, durée de l'évaluation et de la mise à jour des instances (ms) */
	int32 GetStatInstances() const { return Frame.Num; }
	double GetStatEvalMs() const { return StatEvalMs; }
	double GetStatUpdateMs() const { return StatUpdateMs; }

	virtual void OnRegister() override;
	virtual void OnUnregister() override;
	virtual void BeginPlay() override;
	virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;

private:
	bool EnsureEvaluator();
	void EnsureRenderComponents();
	void DestroyRenderComponents();
	void Evaluate(float DeltaSeconds, bool bCollectImpacts);
	void UpdateInstances();

	FDropSweatFrame Frame;
	TUniquePtr<FDropSweatEvaluator> Evaluator;
	TUniquePtr<FDropSweatProxySurface> RestSurface;
	TUniquePtr<FDropSweatSkinnedSurface> SkinnedSurface;
	TWeakObjectPtr<const UDropSweatBinding> SkinnedBinding;
	TArray<FMatrix> Palette;
	bool bSkinnedFrame = false;
	/** surface de la pose courante : skinnée si la cible est un maillage squelettique lié, sinon le repos */
	const IDropSweatSurface& CurrentSurface();
	TWeakObjectPtr<const UDropSweatAsset> EvaluatedAsset;
	double PrevLoopSeconds = 0;
	bool bHasPrev = false;

	UPROPERTY(Transient)
	TObjectPtr<UInstancedStaticMeshComponent> CapInstances;

	UPROPERTY(Transient)
	TObjectPtr<UInstancedStaticMeshComponent> SphereInstances;

	UPROPERTY(Transient)
	TObjectPtr<UStaticMesh> BuiltCapMesh;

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
	void BindHostMaterials();
	void UpdateMaterials();

	/** emplacement d'instance de chaque goutte de l'image précédente (vecteurs de mouvement corrects) */
	struct FSlots
	{
		TMap<uint64, int32> Prev;
		TMap<uint64, int32> Next;
		TArray<int32> Free;
		TArray<FTransform> Current;
		TArray<FTransform> Previous;
		TArray<float> Custom;
		TArray<bool> Used;
	};
	FSlots CapSlots;
	FSlots SphereSlots;
	void Flush(UInstancedStaticMeshComponent* Ism, FSlots& Slots);

	double StatEvalMs = 0;
	double StatUpdateMs = 0;
};
