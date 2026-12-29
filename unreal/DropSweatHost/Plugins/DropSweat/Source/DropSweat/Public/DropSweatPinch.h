// Col d'une goutte qui se détache (lot 6.4d.3, docs/SHAPE.md « Col ») : port de packages/three/src/pinch.ts, source de
// vérité. Passe facultative sur la trame évaluée ; rien n'entre dans le format ni dans l'évaluateur.
#pragma once

#include "CoreMinimal.h"
#include "DropSweatEvaluator.h"

/** Chaque arc et la goutte qui l'a lâché, triés par piste : une fois par fichier, immuable (`pinchLinks` de pinch.ts). */
struct FDropSweatPinchLinks
{
	struct FLink
	{
		int32 Arc = 0;
		int32 Track = 0;
		/** première clé du reliquat */
		int32 Key = 0;
		/** départ de l'arc, dans l'horloge de la piste */
		uint32 Tick = 0;
		/** attente avant le départ, à moins d'un rayon du point de chute (ticks, support au repos) */
		uint32 Hang = 0;
	};
	TArray<FLink> Links;
	/** liens de la piste J : TrackStart[J] à TrackStart[J + 1] ; lien d'un arc, ou −1 */
	TArray<int32> TrackStart;
	TArray<int32> OfArc;

	/** Lit toutes les clés du fichier : 9 ms pour 1,4 million de clés, à faire hors du fil de jeu. */
	DROPSWEAT_API static TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe> Build(const FDropSweatFile& File);
};

class DROPSWEAT_API FDropSweatPinch
{
public:
	/** L'évaluateur doit survivre à cet objet. `Links` : ceux du même fichier (UDropSweatAsset::GetPinchLinks). */
	FDropSweatPinch(const FDropSweatEvaluator& Evaluator, const TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe>& Links);

	/** durée du col (s) ; 0 : aucun effet */
	double Seconds = 0;
	/** forme des gouttes, celle du matériau : angle de contact (rad), longueur capillaire (m), affaissement */
	double ContactAngle = 1.0;
	double CapillaryLength = 2.7e-3;
	double Sag = 1.0;

	/** Reprend la trame sur place ; boules naissantes ajoutées à la fin, dans la capacité. */
	void Apply(FDropSweatFrame& Frame, double Intensity, const IDropSweatSurface& Surface, const FDropSweatSpace& Space = FDropSweatSpace());

	/** Chutes reconnues dans le fichier, et chutes dessinées avec un col pour la durée courante. */
	int32 NumLinks() const { return Links->Links.Num(); }
	int32 NumUsable();

private:
	using FLink = FDropSweatPinchLinks::FLink;
	struct FBulb { FVector3d C, D; double S = 1, R = 0; };

	void Select(double P);
	double Apex(double A, double Seed, double Pend, const FVector3d& N, const FVector3d& G, FVector3d& Out) const;
	FBulb Bulb(const FLink& L, double Q, double E, double P, const FVector3d& N, const FVector3d& G, const FVector3d& Tip) const;
	double Reach(const FBulb& B, double A, double Seed, double Q, const FVector3d& N, const FVector3d& G) const;

	const FDropSweatEvaluator& Evaluator;
	const FDropSweatFile& File;
	TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe> Links;
	/** étirement de chaque lien (ticks) pour la durée `SelectedFor` ; 0 : chute dessinée sans col */
	TArray<double> Stretch;
	double SelectedFor = 0;
};
