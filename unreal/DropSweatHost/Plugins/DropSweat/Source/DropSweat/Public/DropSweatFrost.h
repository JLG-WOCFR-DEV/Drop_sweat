// Givre (PLAN §13.4, §14.3, jalons 5.6 et 6.1) : port de frostSeed/frostGeometryBase/frostSeedFromBase
// (packages/core/src/mesh/frost.ts) et de FrostHold (packages/three/src/frost.ts).
// Rendu seulement : n'entre ni dans le format ni dans l'évaluateur.
#pragma once

#include "CoreMinimal.h"
#include "DropSweatEvaluator.h"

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
	 * Base géométrique indépendante de l'orientation (6.1c) : soudure, distance géodésique aux arêtes vives/de bord,
	 * normales de sommet et bruit de nucléation. Partagée entre toutes les instances d'un même UDropSweatAsset ; seule
	 * la contribution du ciel `Up` reste à évaluer par instance via ComputeSeedsFromBase.
	 */
	struct DROPSWEAT_API FFrostBase
	{
		int32 NumSourceVerts = 0;
		int32 NumProxyVerts = 0;
		TArray<int32> SrcToProxy;
		/** 0.12 + 0.45 * Edge + 0.22 * Noise (par sommet proxy) */
		TArray<double> BaseTerm;
		/** normale de sommet unitaire (par sommet proxy) */
		TArray<FVector3d> ProxyNormal;

		bool IsValid() const { return NumSourceVerts > 0 && NumProxyVerts > 0; }
	};

	/** Calcule la base géométrique du givre (indépendante de l'orientation Up). */
	DROPSWEAT_API FFrostBase ComputeBase(TConstArrayView<FVector3f> Positions, TConstArrayView<uint32> Indices, const FSeedOptions& Options = FSeedOptions());

	/** Évalue les seuils par sommet [0,05 ; 0,95] à partir d'une base partagée et d'une direction du ciel `Up` (6.1c). */
	DROPSWEAT_API TArray<float> ComputeSeedsFromBase(const FFrostBase& Base, const FVector3d& Up);

	/**
	 * Seuil de gel par sommet de `Positions`, dans [0,05 ; 0,95] : équivalent bit à bit à ComputeSeedsFromBase(ComputeBase(...), Up).
	 * Même résultat que frostSeed sur le proxy soudé (test DropSweat.Frost.SeedParity).
	 */
	DROPSWEAT_API TArray<float> ComputeSeeds(TConstArrayView<FVector3f> Positions, TConstArrayView<uint32> Indices, const FSeedOptions& Options = FSeedOptions());

	/** Rastérise les seuils par sommet dans une image G8 (Res × Res) aux UV de la carte + dilatation 4 texels (tâche de fond sûre). */
	DROPSWEAT_API TArray<uint8> RasterizeSeedsToUV(TConstArrayView<uint32> Indices, TConstArrayView<FVector2f> CornerUV, TConstArrayView<float> Seeds, int32 Res = 512);

	/** Bruit de valeur 3D de la référence (valueNoise3 de packages/core/src/noise.ts), dans [−1, 1]. */
	DROPSWEAT_API double ValueNoise3(double X, double Y, double Z, uint32 Seed);
}

/**
 * Maintien des gouttes gelées sur une trame évaluée (PLAN §13.4 et §14.3, 6.1b) :
 * - identité par copie stable au raccord (`FDropSweatFrame::Source`) ;
 * - attachement barycentrique `(AnchorTri, AnchorUV)` réévalué chaque image sur `Context->Surface` (skinning sans retard) ;
 * - échantillonnage du seuil au point d'appui barycentrique (`Context->VertexSeeds`) ;
 * - dégel lisse (`ThawSeconds = 0.3 s`) : reprise immédiate si la piste vivante est proche, sinon fondu local sans saut.
 */
class DROPSWEAT_API FDropSweatFrostHold
{
public:
	static constexpr double FreezeSeconds = 0.4;
	static constexpr double ThawSeconds = 0.3;

	struct FApplyContext
	{
		const IDropSweatSurface* Surface = nullptr;
		FDropSweatSpace Space;
		TConstArrayView<uint32> Indices;
		TConstArrayView<float> VertexSeeds;
	};

	float Frost = 0.f;
	/** durée du fondu local au dégel quand la piste s'est éloignée ou terminée (s) */
	double ThawDuration = ThawSeconds;

	/** Seuils aux points `Points` (repère de la trame) ; secours si aucun appui barycentrique n'est fourni. */
	void SetSeeds(TArray<FVector3f> Points, TArray<float> Seeds);
	bool HasSeeds() const { return Seeds.Num() > 0; }
	float SeedAt(const FVector3f& P) const;

	/** Nombre de gouttes actuellement gelées (hors copies en cours de dégel). */
	int32 FrozenCount() const;
	/** Nombre de copies en cours de fondu de dégel. */
	int32 ThawingCount() const;
	/** Nombre total d'entrées actives (gelées + en cours de dégel). */
	int32 ActiveCount() const { return Frozen.Num(); }
	void Reset();

	/** Filtre la trame sur place (copies gelées et en cours de dégel ajoutées en fin, dans la capacité). */
	void Apply(FDropSweatFrame& Frame, double DeltaSeconds, const FApplyContext* Context = nullptr);
	/** Position attendue sur `Surface` de la copie gelée de clé `FrameSource` (ancre et écart du lot 6.9f). */
	bool ExpectedFrozenPosition(int32 FrameSource, const IDropSweatSurface& Surface, const FDropSweatSpace& Space, FVector3d& OutPosition) const;

private:
	struct FFrozen
	{
		FVector4f PosRadius, NormalStretch, DirPend, Misc;
		uint32 Id = 0;
		double TrackTime = 0;
		double T0 = 0;
		float Seed = 0;
		int32 AnchorTri = -1;
		float AnchorU = 0.f;
		float AnchorV = 0.f;
		double DirA = 1.0;
		double DirB = 0.0;
		double OffA = 0.0;
		double OffB = 0.0;
		double OffN = 0.0;
		bool bThawing = false;
		double ThawStart = 0.0;
	};
	TArray<FVector3f> Points;
	TArray<float> Seeds;
	TMap<FIntVector, TArray<int32>> Grid;
	double Cell = 1.0;
	TMap<int32, FFrozen> Frozen;
	TMap<int32, uint32> LastSeen;
	TMap<int32, float> SeedCache;
	TMap<int32, int32> LiveIndex;
	double Time = 0;
	uint32 FrameIndex = 0;
	bool bWasActive = false;
};
