// Évaluateur d'une boucle .dsweat (PLAN §8.2) : portage ligne à ligne de TrackEvaluator
// (packages/format/src/evaluator.ts, source de vérité du comportement de lecture). Aucune dépendance au rendu.
#pragma once

#include "CoreMinimal.h"
#include "DropSweatFile.h"
#include "DropSweatEvaluator.generated.h"

/** Surface sur laquelle les clés sont posées (pose de repos ou pose courante d'un maillage déformé), repère du fichier. */
class DROPSWEAT_API IDropSweatSurface
{
public:
	virtual ~IDropSweatSurface() = default;
	virtual void Position(uint32 Tri, double U, double V, double Out[3]) const = 0;
	virtual void Normal(uint32 Tri, double U, double V, double Out[3]) const = 0;
};

/**
 * Surface au repos sur le proxy du fichier. Normales de sommets = somme des normales de faces pondérées par l'aire,
 * normalisée, interpolées puis normalisées (comme ProxySampler).
 */
class DROPSWEAT_API FDropSweatProxySurface : public IDropSweatSurface
{
public:
	explicit FDropSweatProxySurface(const FDropSweatFile& File);
	virtual void Position(uint32 Tri, double U, double V, double Out[3]) const override;
	virtual void Normal(uint32 Tri, double U, double V, double Out[3]) const override;

	const TArray<FVector3f>& GetPositions() const { return Positions; }
	const TArray<uint32>& GetIndices() const { return Indices; }
	const TArray<double>& GetVertexNormals() const { return VertexNormals; }

private:
	TArray<FVector3f> Positions;
	TArray<uint32> Indices;
	TArray<double> VertexNormals;
};

struct FDropSweatSpace;

/**
 * Surface skinnée (PLAN §8.3, port de SkinnedSampler de DropSweatPlayer.ts) : chaque sommet du proxy suit jusqu'à
 * quatre os, ceux du sommet du maillage Unreal le plus proche (liaison). Position de repos convertie dans le repère
 * du maillage, transformée par la palette (pose courante × inverse de la pose de référence), puis ramenée dans le
 * repère du fichier pour l'évaluateur ; normale transformée sans translation puis normalisée. Cache par sommet et
 * par image : seuls les sommets des triangles interrogés sont calculés.
 */
class DROPSWEAT_API FDropSweatSkinnedSurface : public IDropSweatSurface
{
public:
	/** `Bones` et `Weights` : un élément par sommet du proxy (poids normalisés, os inutilisés à poids nul). */
	FDropSweatSkinnedSurface(const FDropSweatProxySurface& Rest, const FDropSweatSpace& Space, TConstArrayView<FIntVector4> Bones, TConstArrayView<FVector4f> Weights);

	/** Nouvelle image : palette indexée comme les os du maillage (matrices à vecteur ligne d'Unreal). */
	void BeginFrame(TConstArrayView<FMatrix> Palette);

	virtual void Position(uint32 Tri, double U, double V, double Out[3]) const override;
	virtual void Normal(uint32 Tri, double U, double V, double Out[3]) const override;

	/** Position skinnée d'un sommet du proxy, repère du maillage (unités Unreal). */
	FVector3d SkinnedVertex(int32 Vertex) const { Skin(Vertex); return P[Vertex]; }

private:
	void Skin(int32 Vertex) const;

	const FDropSweatProxySurface& Rest;
	FIntVector3 Axis;
	FVector3d Sign;
	double Scale = 1;
	TArray<FVector3d> RestP, RestN;
	TArray<FIntVector4> Bones;
	TArray<FVector4f> Weights;
	TArray<FMatrix> Palette;
	uint32 Frame = 1;
	mutable TArray<uint32> Stamp;
	mutable TArray<FVector3d> P, N;
};

/** Atterrissage d'un arc (éclaboussures, particules secondaires, son), dans l'espace de la trame. */
USTRUCT(BlueprintType)
struct DROPSWEAT_API FDropSweatImpact
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	FVector Position = FVector::ZeroVector;

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	FVector Normal = FVector::UpVector;

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	FVector Velocity = FVector::ZeroVector;

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	float Radius = 0.f;

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	float Rank = 0.f;

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	int32 Id = 0;
};

/**
 * Passage du repère du fichier (m) à celui de la trame : permutation signée des axes puis échelle.
 * Sortie[i] = Sign[i] × Entrée[Axis[i]] (× Scale pour les positions et les rayons). Identité par défaut.
 */
struct DROPSWEAT_API FDropSweatSpace
{
	FIntVector3 Axis = FIntVector3(0, 1, 2);
	FVector3f Sign = FVector3f(1.f, 1.f, 1.f);
	double Scale = 1.0;

	bool IsIdentity() const { return Axis == FIntVector3(0, 1, 2) && Sign == FVector3f(1.f, 1.f, 1.f) && Scale == 1.0; }
	FVector3d Point(double X, double Y, double Z) const;
	FVector3d Direction(double X, double Y, double Z) const;
};

/**
 * Trame évaluée à un instant (PLAN §8.2) : 4 tableaux plats au format des attributs du DropField Three.js
 *   PosRadius     x, y, z, rayon
 *   NormalStretch nx, ny, nz, étirement
 *   DirPend       dx, dy, dz, facteur pendant
 *   Misc          fondu, chute (0 piste, 1 arc), graine (0..1), asymétrie
 * plus identifiant, nature (0 piste, 1 arc), temps de piste (ticks) et impacts d'arcs du pas courant.
 * Les tableaux ont la taille de la capacité ; seules les `Num` premières entrées sont valides.
 */
USTRUCT(BlueprintType)
struct DROPSWEAT_API FDropSweatFrame
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	int32 Num = 0;

	/** instant de boucle (s) */
	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	float LoopTime = 0.f;

	UPROPERTY()
	TArray<FVector4f> PosRadius;

	UPROPERTY()
	TArray<FVector4f> NormalStretch;

	UPROPERTY()
	TArray<FVector4f> DirPend;

	UPROPERTY()
	TArray<FVector4f> Misc;

	UPROPERTY()
	TArray<uint32> Id;

	UPROPERTY()
	TArray<uint8> Kind;

	TArray<double> Time;

	UPROPERTY(BlueprintReadOnly, Category = "DropSweat")
	TArray<FDropSweatImpact> Impacts;

	void SetCapacity(int32 Capacity);
	int32 Capacity() const { return PosRadius.Num(); }
};

class DROPSWEAT_API FDropSweatEvaluator
{
public:
	static constexpr double RankFade = 0.05;
	static constexpr double CutFadeSeconds = 0.3;

	/** Le fichier doit survivre à l'évaluateur. */
	explicit FDropSweatEvaluator(const FDropSweatFile& File);

	/**
	 * Instances visibles à l'instant de boucle `TauSeconds` (ramené dans [0, T)), écrites dans `Out` (capacité
	 * fixée par l'appelant). Avec `PrevTauSeconds`, les arcs atterris dans (prevTau, tau] (modulo T, au plus un tour)
	 * sont ajoutés à `Out.Impacts`. Renvoie le nombre d'instances.
	 */
	int32 Evaluate(double TauSeconds, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out,
		const double* PrevTauSeconds = nullptr, const FDropSweatSpace& Space = FDropSweatSpace());

	int32 GetLoopTicks() const { return LoopTicks; }
	double GetTickRate() const { return TickRate; }
	double GetLoopSeconds() const { return LoopTicks / TickRate; }
	int32 GetCopies() const { return Copies; }

	/** Graine de forme d'une goutte (hachage identique à shapeSeed). */
	static float ShapeSeed(uint32 Id);

private:
	int32 KeyAt(int32 J, int32 C, double Rel);
	int32 EvalTracks(double Tt, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out, int32 N, const FDropSweatSpace& Space);
	int32 EvalArcs(double Tt, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out, int32 N, const FDropSweatSpace& Space);
	void CollectImpacts(double Pt, double Span, const IDropSweatSurface& Surface, TArray<FDropSweatImpact>& Impacts, const FDropSweatSpace& Space);
	static void Write(FDropSweatFrame& Out, int32 I, const FDropSweatSpace& Space, double X, double Y, double Z, double R, double Nx, double Ny, double Nz,
		double Stretch, double Dx, double Dy, double Dz, double Pend, double Fade, double Falling, double Seed, double Asym, uint32 Id, uint8 Kind, double Time);

	const FDropSweatFile& File;
	double TickRate = 120.0;
	int32 LoopTicks = 1;
	int32 Copies = 2;
	TArray<int32> Cursor;
	/** dernière direction par copie (float, comme le Float32Array de référence), NaN = aucune */
	TArray<float> LastDir;
};
