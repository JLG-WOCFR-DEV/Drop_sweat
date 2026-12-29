// Col d'une goutte qui se détache (lot 6.4d.3, docs/SHAPE.md « Col ») : port de packages/three/src/pinch.ts, source de
// vérité. Passe facultative sur la trame évaluée ; rien n'entre dans le format ni dans l'évaluateur.
#pragma once

#include "CoreMinimal.h"
#include "DropSweatEvaluator.h"

class DROPSWEAT_API FDropSweatPinch
{
public:
	/** L'évaluateur doit survivre à cet objet. `Rest` : surface au repos, lue ici seulement. */
	FDropSweatPinch(const FDropSweatEvaluator& Evaluator, const IDropSweatSurface& Rest);

	/** durée du col (s) ; 0 : aucun effet */
	double Seconds = 0;
	/** forme des gouttes, celle du matériau : angle de contact (rad), longueur capillaire (m), affaissement */
	double ContactAngle = 1.0;
	double CapillaryLength = 2.7e-3;
	double Sag = 1.0;

	/** Reprend la trame sur place ; boules naissantes ajoutées à la fin, dans la capacité. */
	void Apply(FDropSweatFrame& Frame, double Intensity, const IDropSweatSurface& Surface, const FDropSweatSpace& Space = FDropSweatSpace());

	/** Chutes reconnues dans le fichier, et chutes dessinées avec un col pour la durée courante. */
	int32 NumLinks() const { return Links.Num(); }
	int32 NumUsable();

private:
	struct FLink
	{
		int32 Arc = 0;
		int32 Track = 0;
		/** première clé du reliquat */
		int32 Key = 0;
		/** départ de l'arc, dans l'horloge de la piste */
		uint32 Tick = 0;
		/** attente avant le départ, à moins d'un rayon du point de chute (ticks) */
		uint32 Hang = 0;
		/** étirement (ticks) pour la durée `SelectedFor` ; 0 : chute dessinée sans col */
		double Stretch = 0;
	};
	struct FBulb { FVector3d C, D; double S = 1, R = 0; };

	void Select(double P);
	double Apex(double A, double Seed, double Pend, const FVector3d& N, const FVector3d& G, FVector3d& Out) const;
	FBulb Bulb(const FLink& L, double Q, double E, double P, const FVector3d& N, const FVector3d& G, const FVector3d& Tip) const;
	double Reach(const FBulb& B, double A, double Seed, double Q, const FVector3d& N, const FVector3d& G) const;

	const FDropSweatEvaluator& Evaluator;
	const FDropSweatFile& File;
	TArray<FLink> Links;
	/** liens de la piste J : TrackStart[J] à TrackStart[J + 1] ; lien d'un arc, ou −1 */
	TArray<int32> TrackStart;
	TArray<int32> OfArc;
	double SelectedFor = 0;
};
