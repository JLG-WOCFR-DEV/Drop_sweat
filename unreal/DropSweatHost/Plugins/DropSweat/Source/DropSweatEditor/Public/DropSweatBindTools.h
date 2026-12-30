// Outils partagés de liaison (lot 6.3b) : import d'un glTF ou d'un .dsweat, enregistrement, liaison d'une boucle à un
// maillage. Utilisés par -run=DropSweatBuild (démonstration), -run=DropSweatBind (n'importe quel maillage) et l'action
// « Lier à un maillage… » du Content Browser.
#pragma once

#include "CoreMinimal.h"
#include "DropSweatBindingBuilder.h"

class UDropSweatAsset;
class UDropSweatBinding;

namespace DropSweatBind
{
	/** Type de maillage imposé à l'import d'un glTF (Default : choix d'Interchange). */
	enum class EMeshImport { Default, Skeletal, Static };

	/**
	 * Importe un fichier par les fabriques de l'éditeur (glTF par Interchange, .dsweat par UDropSweatAssetFactory) dans
	 * `Dest` sous le nom `Name`, en remplaçant l'existant, et enregistre. Interchange range les maillages statiques dans
	 * `Dest/<nom du fichier>/StaticMeshes/` : chercher les objets dans le résultat, pas par chemin.
	 */
	DROPSWEATEDITOR_API TArray<UObject*> ImportFile(const FString& File, const FString& Dest, const FString& Name, EMeshImport As = EMeshImport::Default);

	/**
	 * Croûte de boue écrite par `pnpm mud:crust` (lot 7.6f) : tangentes du fichier gardées, sans Nanite, avec
	 * M_DropSweat_MudCrust. UStaticMesh, ou USkeletalMesh si le fichier a des os. Nul en cas d'échec.
	 */
	DROPSWEATEDITOR_API UObject* ImportMudCrust(const FString& File, const FString& Dest, const FString& Name);

	/** glTF (.glb ou .gltf) avec au moins un squelette (`skins`) ; faux si le fichier est illisible. */
	DROPSWEATEDITOR_API bool GltfHasSkin(const FString& File);

	/** Enregistre le paquet de l'asset sur le disque. */
	DROPSWEATEDITOR_API bool SaveAsset(UObject* Asset);

	/**
	 * Interchange active Nanite sur un maillage importé, mais ses matériaux glTF (/InterchangeAssets/gltf) n'ont pas
	 * l'usage Nanite : matériau par défaut en jeu. Contenu de plugin, jamais modifié : Nanite est coupé sur le maillage
	 * (reconstruit et enregistré). `OutNote` décrit le changement ; faux si l'enregistrement échoue.
	 */
	DROPSWEATEDITOR_API bool DisableNaniteWithoutUsage(class UStaticMesh* Mesh, FString& OutNote);

	/** Enregistre un .dsweat importé avec ses textures (carte d'humidité, masque). */
	DROPSWEATEDITOR_API bool SaveDropSweatAsset(UDropSweatAsset* Asset);

	struct FBindResult
	{
		UDropSweatBinding* Binding = nullptr;
		FDropSweatSpaceMatch Match;
		/** message d'échec (désigne le maillage ou le canal à corriger) */
		FString Error;
		/** une ligne : repère, échelle, résidus, écart d'UV, ex æquo, os */
		FString Summary;
	};

	/**
	 * Liaison (créée ou reprise) d'un asset .dsweat à un UStaticMesh ou un USkeletalMesh dans le paquet
	 * `BindingPackage` (chemin long, ex. /Game/X/DSB_Y), enregistrée avec l'asset si `bSave`.
	 */
	DROPSWEATEDITOR_API bool BindAndSave(UDropSweatAsset* Asset, UObject* Mesh, const FString& BindingPackage, FBindResult& Out, bool bSave = true);

	/** Paquet de liaison par défaut : à côté de la boucle, DS_X → DSB_X (sinon DSB_<nom>). */
	DROPSWEATEDITOR_API FString DefaultBindingPackage(const UDropSweatAsset* Asset, const FString& Folder = FString());
}
