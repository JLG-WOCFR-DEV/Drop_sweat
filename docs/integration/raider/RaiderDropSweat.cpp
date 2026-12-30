// Drop_sweat, lot 6.3c : voir RaiderDropSweat.h.
#include "RaiderDropSweat.h"
#include "V17Weather.h"
#include "DemoVisit.h"
#include "V7Environment.h"
#include "ChaosClothAsset/ClothComponent.h"
#include "Components/CapsuleComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/SkinnedAsset.h"
#include "GameFramework/Character.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "DropSweatComponent.h"
#include "DropSweatAsset.h"
#include "Components/StaticMeshComponent.h"
#include "EngineUtils.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonWriter.h"
#include "Serialization/JsonSerializer.h"
#include "UObject/UObjectIterator.h"
#include "HAL/IConsoleManager.h"
#include "Materials/MaterialInstanceDynamic.h"

static AV17Weather* FindWeather(UWorld* World){
 for(TActorIterator<AV17Weather> It(World);It;++It)return *It;
 return nullptr;
}
// au-dessus du support (centre de ses bornes) : le tracé part hors du maillage porteur, qui n'a pas de collision
static FVector ProbeAbove(const UMeshComponent* Mesh,const AActor* Owner){
 return Mesh?Mesh->Bounds.Origin+FVector(0,0,Mesh->Bounds.BoxExtent.Z+2.0):Owner->GetActorLocation();
}

URaiderDropSweatWeather::URaiderDropSweatWeather(){
 PrimaryComponentTick.bCanEverTick=true;
 PrimaryComponentTick.TickGroup=TG_PrePhysics;
}

// gouttes que la météo ne touche pas (sueur réglée par le jeu), posées par AddDropsTo sur un acteur qui a déjà ce raccord
static const FName NoRainTag(TEXT("RaiderNoRain"));

void URaiderDropSweatWeather::BeginPlay(){
 Super::BeginPlay();
 // rien de mouillé avant le premier relevé : les gouttes partent sinon à Intensity 1
 if(bFollowRain)Apply();
}

void URaiderDropSweatWeather::Apply(){
 TInlineComponentArray<UDropSweatComponent*> Comps(GetOwner());
 for(UDropSweatComponent* C:Comps)if(!C->ComponentHasTag(NoRainTag)){C->Intensity=WetIntensity;C->Dryness=Dryness;}
}

void URaiderDropSweatWeather::TickComponent(float Dt,ELevelTick TickType,FActorComponentTickFunction* ThisTickFunction){
 Super::TickComponent(Dt,TickType,ThisTickFunction);
 if(!Weather.IsValid())Weather=FindWeather(GetWorld());
 bWeatherFound=Weather.IsValid();
 if(!bWeatherFound)return;
 TInlineComponentArray<UDropSweatComponent*> Comps(GetOwner());
 if(!Comps.Num())return;
 Rain=Weather->State().Rain;
 PollClock-=Dt;
 if(PollClock<=0){
  PollClock=ShelterPollSeconds;
  bSheltered=Weather->IsSheltered(ProbeAbove(Comps[0]->GetTargetMeshComponent(),GetOwner())+ShelterProbeOffset);
 }
 const bool bDry=bSheltered||Rain<RainThreshold;
 const float Seconds=bDry?(bSheltered?DryUnderShelterSeconds:DryAfterRainSeconds):WetSeconds;
 // premier relevé : sec d'emblée sous abri ou sans pluie, mouillé d'emblée sous la pluie
 if(!bStarted){bStarted=true;Dryness=bDry?1.f:0.f;}
 Dryness=FMath::FInterpConstantTo(Dryness,bDry?1.f:0.f,Dt,1.f/FMath::Max(Seconds,.01f));
 if(!bFollowRain)return;
 // lot 6.4b : la surface garde la force de la dernière pluie pendant qu'elle sèche (Dryness), sinon la pierre
 // s'éclaircirait dès la dernière goutte ; sous une pluie plus faible, elle redescend au rythme du séchage. Sous abri,
 // une pluie qui forcit ne la remouille pas
 const float Target=FMath::Clamp(Rain*RainToIntensity,0.f,1.f);
 if((!bDry&&Target>WetIntensity)||Dryness>=1.f)WetIntensity=Target;
 else if(!bDry)WetIntensity=FMath::FInterpConstantTo(WetIntensity,Target,Dt,1.f/FMath::Max(DryAfterRainSeconds,.01f));
 Apply();
}

UDropSweatComponent* URaiderDropSweatWeather::AddDropsTo(UMeshComponent* Mesh,UDropSweatAsset* Asset,UDropSweatBinding* Binding,bool bRain){
 if(!Mesh||!Mesh->GetOwner())return nullptr;
 AActor* Owner=Mesh->GetOwner();
 UDropSweatComponent* C=NewObject<UDropSweatComponent>(Owner,NAME_None,RF_Transient);
 C->Asset=Asset;C->Binding=Binding;
 if(!bRain)C->ComponentTags.Add(NoRainTag);
 C->SetupAttachment(Mesh);
 // RegisterComponent appelle BeginPlay si l'acteur joue déjà
 C->RegisterComponent();
 Owner->AddInstanceComponent(C);
 URaiderDropSweatWeather* W=Owner->FindComponentByClass<URaiderDropSweatWeather>();
 if(!W){
  W=NewObject<URaiderDropSweatWeather>(Owner,NAME_None,RF_Transient);
  W->RegisterComponent();
  Owner->AddInstanceComponent(W);
 }
 if(bRain&&W->bFollowRain)W->Apply();
 C->Refresh();
 return C;
}

FString URaiderDropSweatWeather::DescribeDrops(UObject* WorldContext){
 UWorld* World=WorldContext?WorldContext->GetWorld():nullptr;
 TArray<TSharedPtr<FJsonValue>> Items;
 for(TObjectIterator<UDropSweatComponent> It;It;++It){
  UDropSweatComponent* C=*It;
  if(!World||C->GetWorld()!=World||!C->IsRegistered())continue;
  auto O=MakeShared<FJsonObject>();
  const UMeshComponent* M=C->GetTargetMeshComponent();
  O->SetStringField(TEXT("owner"),C->GetOwner()?C->GetOwner()->GetName():TEXT(""));
  O->SetStringField(TEXT("mesh"),M?M->GetName():TEXT(""));
  O->SetStringField(TEXT("asset"),C->Asset?C->Asset->GetName():TEXT(""));
  O->SetNumberField(TEXT("instances"),C->GetStatInstances());
  O->SetNumberField(TEXT("lod"),C->GetLod());
  O->SetNumberField(TEXT("px_per_mm"),C->GetStatPxPerMm());
  O->SetBoolField(TEXT("paused"),C->IsPaused());
  O->SetNumberField(TEXT("eval_ms"),C->GetStatEvalMs());
  O->SetNumberField(TEXT("update_ms"),C->GetStatUpdateMs());
  O->SetNumberField(TEXT("material_ms"),C->GetStatMaterialMs());
  O->SetNumberField(TEXT("async_ms"),C->GetStatAsyncMs());
  O->SetNumberField(TEXT("intensity"),C->Intensity);
  O->SetNumberField(TEXT("dryness"),C->Dryness);
  O->SetNumberField(TEXT("loop_time"),C->LoopTime);
  O->SetBoolField(TEXT("target_rendered"),M&&M->WasRecentlyRendered(.25f));
  if(const URaiderDropSweatWeather* W=C->GetOwner()?C->GetOwner()->FindComponentByClass<URaiderDropSweatWeather>():nullptr){
   O->SetNumberField(TEXT("rain"),W->Rain);O->SetBoolField(TEXT("sheltered"),W->bSheltered);O->SetBoolField(TEXT("weather_found"),W->bWeatherFound);
  }
  Items.Add(MakeShared<FJsonValueObject>(O));
 }
 FString Out;auto Writer=TJsonWriterFactory<>::Create(&Out);FJsonSerializer::Serialize(Items,Writer);return Out;
}

int32 URaiderDropSweatWeather::SetDropsVisible(UObject* WorldContext,bool bVisible){
 UWorld* World=WorldContext?WorldContext->GetWorld():nullptr;int32 N=0;
 for(TObjectIterator<UInstancedStaticMeshComponent> It;It;++It){
  if(!World||It->GetWorld()!=World||!It->GetName().StartsWith(TEXT("DropSweat")))continue;
  It->SetVisibility(bVisible,false);++N;
 }
 return N;
}

URaiderMudWeather::URaiderMudWeather(){
 PrimaryComponentTick.bCanEverTick=true;
 PrimaryComponentTick.TickGroup=TG_PrePhysics;
}

void URaiderMudWeather::TickComponent(float Dt,ELevelTick TickType,FActorComponentTickFunction* ThisTickFunction){
 Super::TickComponent(Dt,TickType,ThisTickFunction);
 if(!Targets.Num())if(UMeshComponent* Mesh=GetOwner()->FindComponentByClass<UMeshComponent>())Targets.Add(Mesh);
 if(!Weather.IsValid())Weather=FindWeather(GetWorld());
 if(!Targets.Num()||!Targets[0]||!Weather.IsValid())return;
 const bool bPoll=(PollClock-=Dt)<=0;
 if(bPoll){PollClock=ShelterPollSeconds;bSheltered=Driver.IsValid()?Weather->State().bPlayerSheltered:Weather->IsSheltered(ProbeAbove(Targets[0],GetOwner())+ShelterProbeOffset);}
 static const IConsoleVariable* TimeScale=IConsoleManager::Get().FindConsoleVariable(TEXT("kerg.Weather.TimeScale"));
 const float Step=Dt/FMath::Max(TimeScale?TimeScale->GetFloat():1.f,.001f);
 const float Rain=bSheltered?0.f:Weather->State().Rain;
 // salir et laver en même temps : la boue tend vers l'équilibre des deux, sans saut et sans dépendre du pas de temps
 float Splash=Rain*Weather->State().GroundWetness/FMath::Max(SplashSeconds,.01f);
 float Wash=FMath::Clamp((Rain-WashRain)/FMath::Max(1.f-WashRain,.01f),0.f,1.f)/FMath::Max(WashSeconds,.01f);
 const bool bSoaked=Driver.IsValid()&&AddSteps(bPoll,Splash,Wash);
 if(Splash+Wash>0)Mud=FMath::Lerp(MaxMud*Splash/(Splash+Wash),Mud,FMath::Exp(-(Splash+Wash)*Step));
 const bool bDry=Rain<RainThreshold&&!bSoaked;
 Dryness=FMath::FInterpConstantTo(Dryness,bDry?1.f:0.f,Step,1.f/FMath::Max(bDry?DrySeconds:WetSeconds,.01f));
 // au relevé d'abri aussi : le jeu a pu remplacer un matériau
 if(bPoll||FMath::Abs(Mud-WrittenMud)>.001f||FMath::Abs(Dryness-WrittenDryness)>.002f)Write();
}

bool URaiderMudWeather::AddSteps(bool bPoll,float& Splash,float& Wash){
 const ACharacter* Pawn=Driver->Pawn;const AV7Environment* Env=Driver->Environment;
 if(!Pawn||!Env)return false;
 if(bPoll){
  const FVector Feet=Pawn->GetActorLocation()-FVector(0,0,Pawn->GetCapsuleComponent()->GetScaledCapsuleHalfHeight());
  FHitResult Water,Floor;bInWater=Env->SampleWater(Feet,Water,Floor)&&Water.ImpactPoint.Z>Feet.Z+2;
 }
 // l'eau couvre les pieds : elle lave et rien ne salit
 if(bInWater){Splash=0;Wash+=1.f/FMath::Max(WaterSeconds,.01f);return true;}
 const float Walk=Pawn->GetCharacterMovement()->IsMovingOnGround()?FMath::Min(Pawn->GetVelocity().Size2D()/150.f,4.f):0.f;
 // la vitesse est bridée dans la boue de la terrasse : tout déplacement y compte comme une marche
 if(Env->InMud)Splash+=FMath::Min(Walk*2.f,1.f)/FMath::Max(MudWalkSeconds,.01f);
 else if(!bSheltered)Splash+=Walk*Weather->State().GroundWetness/FMath::Max(StepSeconds,.01f);
 return Env->InMud;
}

// bas du maillage au repos (cm) ; l'asset pour un personnage, dont les bornes suivent la pose et une marge
static float RestBottom(const UMeshComponent* Mesh){
 const USkinnedMeshComponent* Skinned=Cast<USkinnedMeshComponent>(Mesh);
 if(Skinned&&Skinned->GetSkinnedAsset())return Skinned->GetSkinnedAsset()->GetBounds().GetBox().Min.Z;
 return Mesh->CalcBounds(FTransform::Identity).GetBox().Min.Z;
}

void URaiderMudWeather::Write(){
 static const FName MudName(TEXT("DropSweat_Mud")),DryName(TEXT("DropSweat_MudDryness")),ReachName(TEXT("DropSweat_MudReach")),GroundName(TEXT("DropSweat_MudGround"));
 WrittenMud=Mud;WrittenDryness=Dryness;Materials=0;
 // le premier maillage donne le sol : le bas de la tenue est la semelle, celui de la jupe est l'ourlet
 const float Ground=(RestBottom(Targets[0])+GroundOffsetCm)*.01f;
 for(UMeshComponent* Mesh:Targets)if(Mesh)for(int32 i=0;i<Mesh->GetNumMaterials();++i){
  UMaterialInterface* M=Mesh->GetMaterial(i);float V;
  if(!M||!M->GetScalarParameterValue(MudName,V))continue;
  UMaterialInstanceDynamic* D=Cast<UMaterialInstanceDynamic>(M);
  if(!D)D=Mesh->CreateDynamicMaterialInstance(i,M);
  D->SetScalarParameterValue(MudName,Mud);D->SetScalarParameterValue(DryName,Dryness);
  D->SetScalarParameterValue(ReachName,ReachCm*.01f);D->SetScalarParameterValue(GroundName,Ground);
  ++Materials;
 }
}

URaiderMudWeather* URaiderMudWeather::AddMudTo(UMeshComponent* Mesh){
 if(!Mesh||!Mesh->GetOwner())return nullptr;
 URaiderMudWeather* W=NewObject<URaiderMudWeather>(Mesh->GetOwner(),NAME_None,RF_Transient);
 W->Targets.Add(Mesh);
 W->RegisterComponent();
 Mesh->GetOwner()->AddInstanceComponent(W);
 return W;
}

URaiderMudWeather* URaiderMudWeather::AddMudToVisit(ADemoVisit* Visit,USkeletalMesh* Crust){
 if(!Visit||!Visit->Visual||!Visit->Outfit||!Visit->Cloth)return nullptr;
 if(URaiderMudWeather* Old=Visit->Visual->FindComponentByClass<URaiderMudWeather>())return Old;
 URaiderMudWeather* W=NewObject<URaiderMudWeather>(Visit->Visual,NAME_None,RF_Transient);
 if(!Crust)Crust=LoadObject<USkeletalMesh>(nullptr,TEXT("/Game/DropSweatEssai/SK_Croute.SK_Croute"),nullptr,LOAD_NoWarn|LOAD_Quiet);
 W->Driver=Visit;W->Targets={Visit->Outfit.Get(),Visit->Cloth.Get()};W->ReachCm=100.f;W->MaxMud=1.f; // l'ourlet est à 53 cm du sol
 if(Crust){
  // même pose que la tenue, os par os ; cachée sous la semelle tant que la boue est faible
  USkeletalMeshComponent* C=NewObject<USkeletalMeshComponent>(Visit->Visual,NAME_None,RF_Transient);
  C->SetSkeletalMeshAsset(Crust);C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
  C->SetupAttachment(Visit->Outfit);C->RegisterComponent();C->SetLeaderPoseComponent(Visit->Outfit);
  C->bUseAttachParentBound=true;
  Visit->Visual->AddInstanceComponent(C);W->Targets.Add(C);
 }
 W->RegisterComponent();
 Visit->Visual->AddInstanceComponent(W);
 return W;
}

ARaiderDropSweatSupport::ARaiderDropSweatSupport(){
 PrimaryActorTick.bCanEverTick=false;
 Carrier=CreateDefaultSubobject<UStaticMeshComponent>(TEXT("Carrier"));
 Carrier->SetMobility(EComponentMobility::Movable);
 Carrier->SetCollisionEnabled(ECollisionEnabled::NoCollision);
 Carrier->SetCastShadow(false);
 Carrier->SetCanEverAffectNavigation(false);
 RootComponent=Carrier;
 Drops=CreateDefaultSubobject<UDropSweatComponent>(TEXT("Drops"));
 Drops->SetupAttachment(Carrier);
 WeatherLink=CreateDefaultSubobject<URaiderDropSweatWeather>(TEXT("WeatherLink"));
}

void ARaiderDropSweatSupport::Setup(UStaticMesh* Mesh,UDropSweatAsset* Asset,UDropSweatBinding* Binding,UMaterialInterface* CarrierMaterial){
 Carrier->SetStaticMesh(Mesh);
 Drops->Asset=Asset;Drops->Binding=Binding;
 SetCarrierMaterial(CarrierMaterial);
 if(HasActorBegunPlay())Drops->Refresh();
}

void ARaiderDropSweatSupport::SetCarrierMaterial(UMaterialInterface* CarrierMaterial){
 if(CarrierMaterial)for(int32 i=0;i<Carrier->GetNumMaterials();++i)Carrier->SetMaterial(i,CarrierMaterial);
 // porteur invisible : SetVisibility sans propagation, les gouttes (enfants) restent dessinées
 Carrier->SetVisibility(CarrierMaterial!=nullptr,false);
 // jamais dessiné, un porteur caché passerait pour hors champ et ses gouttes se figeraient
 Drops->bPauseWhenNotRendered=CarrierMaterial!=nullptr;
}

ARaiderDropSweatSupport* ARaiderDropSweatSupport::SpawnSupport(UObject* WorldContext,const FTransform& Transform,UStaticMesh* Mesh,UDropSweatAsset* Asset,UDropSweatBinding* Binding,UMaterialInterface* CarrierMaterial){
 UWorld* World=WorldContext?WorldContext->GetWorld():nullptr;
 if(!World)return nullptr;
 ARaiderDropSweatSupport* A=World->SpawnActorDeferred<ARaiderDropSweatSupport>(ARaiderDropSweatSupport::StaticClass(),Transform);
 if(!A)return nullptr;
 A->Setup(Mesh,Asset,Binding,CarrierMaterial);
 A->FinishSpawning(Transform);
 return A;
}
