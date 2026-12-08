// Maillages unité des gouttes (PLAN §8.5), construits par FMeshDescription : utilisables à l'exécution (maillage
// transitoire du composant) comme par le commandlet (SM_DropCap_Hi, SM_DropCap_Lo, SM_DropSphere).
#pragma once

#include "CoreMinimal.h"

class UStaticMesh;
class UMaterialInterface;
struct FMeshDescription;

namespace DropSweatMeshes
{
	/**
	 * Calotte sphérique de rayon de contact 1 (repère local : Z = normale du support, base dans le plan Z = 0),
	 * d'angle de contact `ContactAngleDeg` : hauteur tan(θ/2). UV0 = (s, azimut / 2π), s = 0 à l'apex, 1 au bord.
	 */
	DROPSWEAT_API void BuildCap(FMeshDescription& Out, int32 Rings, int32 Sectors, double ContactAngleDeg);

	/** Sphère unité centrée (gouttes en vol ; l'axe Z est étiré le long de la vitesse). */
	DROPSWEAT_API void BuildSphere(FMeshDescription& Out, int32 Rings, int32 Sectors);

	/** Hauteur d'une calotte de rayon de contact 1 : (1 − cos θ) / sin θ. */
	DROPSWEAT_API double CapHeight(double ContactAngleDeg);

	/** Construit un UStaticMesh à partir d'une description (commit de la description si bCommit, pour l'enregistrer). */
	DROPSWEAT_API UStaticMesh* CreateStaticMesh(UObject* Outer, FName Name, EObjectFlags Flags, FMeshDescription& Description,
		UMaterialInterface* Material, bool bCommit);
}
