#pragma once
// Drop_sweat, lot 6.3c : raccord de DropSweat à la météo de Raider, et support porteur posé à l'exécution.
// Copie de référence : Drop_sweat/docs/integration/raider/. Rien d'autre du projet n'en dépend.
#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "GameFramework/Actor.h"
#include "RaiderDropSweat.generated.h"
class AV17Weather;class UDropSweatComponent;class UDropSweatAsset;class UDropSweatBinding;
class UStaticMesh;class UStaticMeshComponent;class UMeshComponent;class UMaterialInterface;

// Pilote les UDropSweatComponent de son acteur depuis le directeur météo AV17Weather :
// Intensity suit State().Rain, gardée pendant le séchage ; Dryness monte en quelques secondes sous abri (IsSheltered), plus lentement quand la
// pluie s'arrête, et redescend vite quand la pluie revient. Au premier relevé, un support sous abri est déjà sec.
UCLASS(ClassGroup=(DropSweat),meta=(BlueprintSpawnableComponent))
class KERGDEMO_API URaiderDropSweatWeather : public UActorComponent {
 GENERATED_BODY()
public:
 URaiderDropSweatWeather();
 virtual void BeginPlay() override;
 virtual void TickComponent(float Dt,ELevelTick TickType,FActorComponentTickFunction* ThisTickFunction) override;

 // false : ni Intensity ni Dryness ne sont touchés (sueur réglée par le jeu) ; pluie et abri restent relevés
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") bool bFollowRain=true;
 // Intensity = clamp(Rain × RainToIntensity, 0, 1)
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") float RainToIntensity=1.f;
 // pluie sous laquelle la surface sèche comme sous abri
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") float RainThreshold=.02f;
 // secondes pour passer de mouillé à sec : sous abri, puis après la pluie ; et de sec à mouillé sous la pluie
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") float DryUnderShelterSeconds=6.f;
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") float DryAfterRainSeconds=30.f;
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") float WetSeconds=1.5f;
 // décalage (monde, cm) du point testé : devant une surface verticale, vers l'extérieur ; un tracé partant de la vitre
 // même touche l'arc de la fenêtre et la croirait abritée, alors que la pluie poussée par le vent la mouille
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") FVector ShelterProbeOffset=FVector::ZeroVector;
 // période du tracé d'abri (30 m vers le haut, ECC_Visibility)
 UPROPERTY(EditAnywhere,BlueprintReadWrite,Category="DropSweat") float ShelterPollSeconds=.5f;

 UPROPERTY(VisibleInstanceOnly,BlueprintReadOnly,Category="DropSweat") float Rain=0;
 UPROPERTY(VisibleInstanceOnly,BlueprintReadOnly,Category="DropSweat") bool bSheltered=false;
 UPROPERTY(VisibleInstanceOnly,BlueprintReadOnly,Category="DropSweat") float Dryness=0;
 UPROPERTY(VisibleInstanceOnly,BlueprintReadOnly,Category="DropSweat") float WetIntensity=0;
 UPROPERTY(VisibleInstanceOnly,BlueprintReadOnly,Category="DropSweat") bool bWeatherFound=false;

 // Ajoute des gouttes sur un maillage déjà dans le monde (visage, mains) et ce raccord sur son acteur. bRain faux (sueur) :
 // la météo ne touche pas à ces gouttes-là, le jeu règle leur Intensity ; les autres gouttes de l'acteur gardent leur réglage.
 UFUNCTION(BlueprintCallable,Category="DropSweat")
 static UDropSweatComponent* AddDropsTo(UMeshComponent* Mesh,UDropSweatAsset* Asset,UDropSweatBinding* Binding,bool bRain);
 // Relevé de tous les composants DropSweat du monde, en JSON : instances, LOD, px/mm, pause, temps du fil de jeu (ms)
 UFUNCTION(BlueprintCallable,Category="DropSweat",meta=(WorldContext="WorldContext"))
 static FString DescribeDrops(UObject* WorldContext);
 // Gouttes dessinées ou non (captures « avec » et « sans »), sans suspendre leur évaluation
 UFUNCTION(BlueprintCallable,Category="DropSweat",meta=(WorldContext="WorldContext"))
 static int32 SetDropsVisible(UObject* WorldContext,bool bVisible);
private:
 void Apply();
 TWeakObjectPtr<AV17Weather> Weather;
 float PollClock=0;
 bool bStarted=false;
};

// Support porteur : un maillage statique posé à l'endroit d'un morceau du décor (vitre, appui), qui porte les gouttes.
// Matériau nul : porteur invisible, gouttes seules sur la pierre déjà mouillée par Raider ; jamais suspendues hors champ.
UCLASS()
class KERGDEMO_API ARaiderDropSweatSupport : public AActor {
 GENERATED_BODY()
public:
 ARaiderDropSweatSupport();
 UPROPERTY(VisibleAnywhere,BlueprintReadOnly,Category="DropSweat") TObjectPtr<UStaticMeshComponent> Carrier;
 UPROPERTY(VisibleAnywhere,BlueprintReadOnly,Category="DropSweat") TObjectPtr<UDropSweatComponent> Drops;
 UPROPERTY(VisibleAnywhere,BlueprintReadOnly,Category="DropSweat") TObjectPtr<URaiderDropSweatWeather> WeatherLink;
 // À appeler entre BeginDeferredActorSpawnFromClass et FinishSpawningActor (ou suivi d'un Refresh des gouttes).
 UFUNCTION(BlueprintCallable,Category="DropSweat")
 void Setup(UStaticMesh* Mesh,UDropSweatAsset* Asset,UDropSweatBinding* Binding,UMaterialInterface* CarrierMaterial);
 // Pose un support dans le monde (transformation de l'acteur d'origine ; échelle Y −1 pour un glb réimporté)
 UFUNCTION(BlueprintCallable,Category="DropSweat",meta=(WorldContext="WorldContext"))
 static ARaiderDropSweatSupport* SpawnSupport(UObject* WorldContext,const FTransform& Transform,UStaticMesh* Mesh,UDropSweatAsset* Asset,UDropSweatBinding* Binding,UMaterialInterface* CarrierMaterial);
 // Porteur visible ou non, sans toucher aux gouttes
 UFUNCTION(BlueprintCallable,Category="DropSweat")
 void SetCarrierMaterial(UMaterialInterface* CarrierMaterial);
};
