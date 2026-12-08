// Pont Niagara (PLAN §8.3, jalon 3.7) : après chaque évaluation d'un UDropSweatComponent, pousse la trame dans les
// paramètres utilisateur d'un UNiagaraComponent. Le module DropSweat n'en sait rien (abonnement à OnEvaluated).
//
// Contrat des paramètres (tous facultatifs dans le système : seuls ceux qu'il déclare sont écrits) :
//   User.DropCount (int)              User.DropPosRadius, DropNormalStretch, DropDirPend, DropMisc (Array<Vector4>)
//   User.ImpactCount (int)            User.ImpactPosRadius (xyz, rayon), User.ImpactVelocity (xyz, rang),
//                                     User.ImpactNormal (xyz, 0 ; extension du contrat)
//   User.Intensity, User.LoopTime, User.Dryness (float)
// Les quatre tableaux de gouttes suivent FDropSweatFrame (x, y, z, rayon ; normale, étirement ; direction, facteur
// pendant ; fondu, chute, graine, asymétrie). Positions et rayons en cm.
//
// Extension prête à dessiner (types natifs de Niagara, lus tels quels par les entrées dynamiques Select*FromArray) :
//   User.DropPosition (Array<Position>), User.DropRotation (Array<Quat>), User.DropScale (Array<Vector>) : pose du
//       maillage unité de chaque goutte, identique à celle du rendu ISM (UDropSweatComponent::ComputeDropTransform) ;
//   User.DropKind (Array<int>) : 0 posée (calotte), 1 en vol (sphère) ;
//   User.ImpactPosition (Array<Position>), User.ImpactDirection (Array<Vector>, normale unité au point d'impact) ;
//   User.LightDir (Vector) : direction de la lumière du composant DropSweat (paramètre DropSweat_LightDir).
#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "DropSweatNiagaraBridge.generated.h"

class UDropSweatComponent;
class UNiagaraComponent;
struct FDropSweatFrame;

UENUM(BlueprintType)
enum class EDropSweatNiagaraSpace : uint8
{
	/** repère du monde : émetteurs Niagara en espace monde (défaut d'un émetteur) */
	World,
	/** repère du maillage support : émetteurs en espace local, composant Niagara attaché au maillage */
	TargetMesh,
};

/** Paramètres trouvés dans le système Niagara, résolus une fois par système. */
struct DROPSWEATNIAGARA_API FDropSweatNiagaraParams
{
	bool bDropCount = false, bDropPosRadius = false, bDropNormalStretch = false, bDropDirPend = false, bDropMisc = false;
	bool bImpactCount = false, bImpactPosRadius = false, bImpactVelocity = false, bImpactNormal = false;
	bool bIntensity = false, bLoopTime = false, bDryness = false;
	bool bDropPosition = false, bDropRotation = false, bDropScale = false, bDropKind = false;
	bool bImpactPosition = false, bImpactDirection = false, bLightDir = false;

	void Resolve(const UNiagaraComponent* Niagara);
	int32 Num() const;
};

/** Réglages d'une poussée de trame. */
struct DROPSWEATNIAGARA_API FDropSweatNiagaraPush
{
	/** du repère du maillage support à celui des paramètres */
	FTransform ToSpace = FTransform::Identity;
	bool bDrops = true;
	bool bImpacts = true;
	float Intensity = 1.f;
	float Dryness = 0.f;
	/** angle de contact du fichier et de la calotte dessinée par Niagara (°), pour User.DropScale */
	double ContactAngle = 90.0;
	double CapContactAngle = 90.0;
	/** direction de la lumière (repère monde, non transformée) */
	FVector LightDir = FVector(0.4, 0.5, 0.8);
};

UCLASS(ClassGroup = (Rendering), meta = (BlueprintSpawnableComponent))
class DROPSWEATNIAGARA_API UDropSweatNiagaraBridge : public UActorComponent
{
	GENERATED_BODY()

public:
	UDropSweatNiagaraBridge();

	/** composant DropSweat lu ; à défaut, le premier de l'acteur */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (UseComponentPicker, AllowedClasses = "/Script/DropSweat.DropSweatComponent"))
	FComponentReference DropSweat;

	/** composant Niagara alimenté ; à défaut, le premier de l'acteur */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (UseComponentPicker, AllowedClasses = "/Script/Niagara.NiagaraComponent"))
	FComponentReference Niagara;

	/** gouttes (mode Niagara seul : couper bRenderWithInstancedMesh sur le composant DropSweat) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bPushDrops = true;

	/** impacts d'arcs (éclaboussures, mode hybride) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bPushImpacts = true;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	EDropSweatNiagaraSpace Space = EDropSweatNiagaraSpace::World;

	/**
	 * Fait tiquer le système Niagara en dernier (ENiagaraTickBehavior::ForceTickLast) : il consomme la trame de l'image
	 * courante, poussée en TG_PostUpdateWork, au lieu de celle de l'image précédente.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat")
	bool bForceNiagaraTickLast = true;

	/** angle de contact (°) de la calotte dessinée par le système Niagara (SM_DropCap_Lo et _Hi : 90) */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "DropSweat", meta = (ClampMin = "1", ClampMax = "179"))
	float NiagaraCapContactAngle = 90.f;

	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	UDropSweatComponent* GetDropSweatComponent() const;

	UFUNCTION(BlueprintCallable, Category = "DropSweat")
	UNiagaraComponent* GetNiagaraComponent() const;

	/**
	 * Pousse une trame dans `Target` (nul : rien). `ToSpace` passe du repère du maillage support à celui des
	 * paramètres. Renvoie le nombre de paramètres écrits.
	 */
	static int32 PushFrame(UNiagaraComponent* Target, const FDropSweatFrame& Frame, const FTransform& ToSpace, bool bDrops, bool bImpacts,
		float Intensity, float Dryness, FDropSweatNiagaraParams* Cache = nullptr);
	static int32 PushFrame(UNiagaraComponent* Target, const FDropSweatFrame& Frame, const FDropSweatNiagaraPush& Args, FDropSweatNiagaraParams* Cache = nullptr);

	/** dernière poussée : paramètres écrits, gouttes, impacts */
	int32 GetStatParams() const { return StatParams; }
	int32 GetStatDrops() const { return StatDrops; }
	int32 GetStatImpacts() const { return StatImpacts; }
	double GetStatPushMs() const { return StatPushMs; }

	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type Reason) override;

	/** Branche le pont sur les composants (appelé par BeginPlay ; utile hors jeu). */
	void Bind();
	void Unbind();

private:
	void OnEvaluated(const FDropSweatFrame& Frame);

	TWeakObjectPtr<UDropSweatComponent> BoundDropSweat;
	TWeakObjectPtr<UNiagaraComponent> ResolvedFor;
	TWeakObjectPtr<UObject> ResolvedAsset;
	FDropSweatNiagaraParams Params;
	FDelegateHandle Handle;
	int32 StatParams = 0;
	int32 StatDrops = 0;
	int32 StatImpacts = 0;
	double StatPushMs = 0;
};
