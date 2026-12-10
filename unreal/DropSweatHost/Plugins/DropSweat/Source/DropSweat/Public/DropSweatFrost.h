// Givre (PLAN §13.4, jalon 5.6) : port de frostSeed (packages/core/src/mesh/frost.ts) et de FrostHold
// (packages/three/src/frost.ts). Rendu seulement : n'entre ni dans le format ni dans l'évaluateur.
#pragma once

#include "CoreMinimal.h"

struct FDropSweatFrame;

namespace DropSweatFrost
{
	struct FSeedOptions
	{
		/** angle dièdre (degrés) au-delà duquel une arête est vive et amorce le gel */
		double EdgeAngle = 60.0;
		/** distance (m, unités des positions) au-delà de laquelle l'avance donnée par les arêtes est perdue */
		double Reach = 0.015;
		/** taille (m) des taches du bruit de nucléation */
		double NoiseScale = 0.012;
		/** direction du ciel dans le repère des positions (normalisée ici) */
		FVector3d Up = FVector3d(0, 1, 0);
		uint32 Seed = 1;
	};

	/**
	 * Seuil de gel par sommet de `Positions`, dans [0,05 ; 0,95] : une zone gèle quand `frost` dépasse son seuil.
	 * Sommets soudés par position comme buildProxy (grille de pas 1e-6 × diagonale), arêtes vives et de bord comme
	 * sources, distance géodésique le long des arêtes (Dijkstra), exposition au ciel, bruit de valeur. Même résultat que
	 * frostSeed sur le proxy soudé (test DropSweat.Frost.SeedParity).
	 */
	DROPSWEAT_API TArray<float> ComputeSeeds(TConstArrayView<FVector3f> Positions, TConstArrayView<uint32> Indices, const FSeedOptions& Options = FSeedOptions());

	/** Bruit de valeur 3D de la référence (valueNoise3 de packages/core/src/noise.ts), dans [−1, 1]. */
	DROPSWEAT_API double ValueNoise3(double X, double Y, double Z, uint32 Seed);
}

/**
 * Maintien des gouttes gelées sur une trame évaluée (port de FrostHold) :
 * - une goutte posée que le front atteint est copiée et redessinée telle quelle (la piste du fichier continue dessous,
 *   cachée) ; `Misc.Y` = −avancement (0 à 1 : prise en FreezeSeconds ; 1 à 2 : givre sur la goutte) ;
 * - une goutte apparue après le passage du front reste cachée ;
 * - dégel quand `Frost` repasse sous le seuil − 0,02 ; les gouttes en vol ne gèlent pas, et sont cachées à Frost ≥ 0,999.
 * Identité d'une goutte : FDropSweatFrame::Source.
 */
class DROPSWEAT_API FDropSweatFrostHold
{
public:
	static constexpr double FreezeSeconds = 0.4;

	float Frost = 0.f;

	/** Seuils aux points `Points` (repère de la trame) ; la goutte prend le seuil du point le plus proche. */
	void SetSeeds(TArray<FVector3f> Points, TArray<float> Seeds);
	bool HasSeeds() const { return Seeds.Num() > 0; }
	float SeedAt(const FVector3f& P) const;

	int32 FrozenCount() const { return Frozen.Num(); }
	void Reset();

	/** Filtre la trame sur place (copies gelées ajoutées en fin, dans la capacité). */
	void Apply(FDropSweatFrame& Frame, double DeltaSeconds);

private:
	struct FFrozen
	{
		FVector4f PosRadius, NormalStretch, DirPend, Misc;
		uint32 Id = 0;
		double TrackTime = 0;
		double T0 = 0;
		float Seed = 0;
	};
	TArray<FVector3f> Points;
	TArray<float> Seeds;
	TMap<FIntVector, TArray<int32>> Grid;
	double Cell = 1.0;
	TMap<int32, FFrozen> Frozen;
	TMap<int32, uint32> LastSeen;
	TMap<int32, float> SeedCache;
	double Time = 0;
	uint32 FrameIndex = 0;
	bool bWasActive = false;
};
