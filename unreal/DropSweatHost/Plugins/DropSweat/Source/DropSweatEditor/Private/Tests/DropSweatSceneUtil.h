// Scène de contrôle partagée par les tests du composant (cycles, robustesse) : contenu de démonstration dans un monde de
// jeu jetable, sans rendu.
#pragma once

#include "CoreMinimal.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatComponent.h"
#include "Engine/Engine.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "Materials/MaterialInterface.h"
#include "Misc/AutomationTest.h"

namespace DropSweatTest
{
	/** corniche sous l'orage (pluie : beaucoup d'arcs, donc d'impacts) dans un monde de jeu jetable */
	struct FLedgeScene
	{
		UWorld* World = nullptr;
		AStaticMeshActor* Actor = nullptr;
		UDropSweatComponent* Drops = nullptr;
		UDropSweatAsset* Asset = nullptr;
		UDropSweatBinding* Binding = nullptr;

		bool Init(FAutomationTestBase& Test)
		{
			Asset = LoadObject<UDropSweatAsset>(nullptr, TEXT("/Game/DropSweatDemo/DS_LedgeStorm.DS_LedgeStorm"));
			Binding = LoadObject<UDropSweatBinding>(nullptr, TEXT("/Game/DropSweatDemo/DSB_LedgeStorm.DSB_LedgeStorm"));
			UStaticMesh* Ledge = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/DropSweatDemo/ledge/StaticMeshes/SM_Ledge.SM_Ledge"));
			UMaterialInterface* Host = LoadObject<UMaterialInterface>(nullptr, TEXT("/DropSweat/Materials/M_DropSweat_DemoHost.M_DropSweat_DemoHost"));
			if (!Asset || !Asset->IsValidFile() || !Binding || !Ledge || !Host)
			{
				Test.AddError(TEXT("contenu de démonstration absent (build.ps1 -Content)"));
				return false;
			}
			World = UWorld::CreateWorld(EWorldType::Game, false);
			FWorldContext& Context = GEngine->CreateNewWorldContext(EWorldType::Game);
			Context.SetCurrentWorld(World);
			Actor = World->SpawnActor<AStaticMeshActor>(FVector::ZeroVector, FRotator::ZeroRotator);
			Actor->SetMobility(EComponentMobility::Movable);
			Actor->GetStaticMeshComponent()->SetStaticMesh(Ledge);
			Actor->GetStaticMeshComponent()->SetMaterial(0, Host);
			Drops = NewObject<UDropSweatComponent>(Actor, NAME_None);
			Drops->Asset = Asset;
			Drops->Binding = Binding;
			Drops->ForcedLod = 0; // aucune vue : niveau imposé
			Drops->bPauseWhenNotRendered = false; // rien n'est dessiné dans un test : jamais suspendu, sauf demande
			Drops->SetupAttachment(Actor->GetStaticMeshComponent());
			Drops->RegisterComponent();
			return true;
		}

		~FLedgeScene()
		{
			if (Drops) Drops->DestroyComponent();
			if (World)
			{
				GEngine->DestroyWorldContext(World);
				World->DestroyWorld(false);
			}
		}

		void Tick(float Dt) const { Drops->TickComponent(Dt, LEVELTICK_All, nullptr); }
		const FDropSweatFrame& Frame() const { return Drops->GetCurrentFrame(); }
	};

	/** instances dessinées (échelle non nulle) des ISM de l'acteur, en repère local du support */
	inline TArray<FVector> VisibleInstances(AActor* Actor)
	{
		TArray<FVector> Out;
		TArray<UInstancedStaticMeshComponent*> Isms;
		Actor->GetComponents(Isms);
		for (UInstancedStaticMeshComponent* Ism : Isms)
		{
			for (int32 I = 0; I < Ism->GetInstanceCount(); ++I)
			{
				FTransform X;
				Ism->GetInstanceTransform(I, X, false);
				if (!X.GetScale3D().IsNearlyZero(1e-9)) Out.Add(X.GetTranslation());
			}
		}
		return Out;
	}
}
