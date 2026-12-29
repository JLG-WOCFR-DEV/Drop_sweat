// Port ligne à ligne de packages/three/src/pinch.ts : toute règle se change là-bas d'abord.
#include "DropSweatPinch.h"

namespace
{
	// phases, en multiples de la durée du col : étirement avant le départ (au plus, au moins), retour sur la trajectoire,
	// arrondi, rétraction ; puis rayon de la boule naissante, distance de la boule entière au support (en rayons), étirement de la boule à la rupture, pendance au plus
	constexpr double StretchMax = 2.25, StretchMin = 1, Hold = 3, RoundOff = 1.5, Retract = 2;
	constexpr double Bud = 0.25, Clear = 0.95, Pull = 1.25, PendMax = 3.6;

	double Smooth(double X)
	{
		const double T = FMath::Clamp(X, 0.0, 1.0);
		return T * T * (3 - 2 * T);
	}
}

TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe> FDropSweatPinchLinks::Build(const FDropSweatFile& File)
{
	const TSharedRef<FDropSweatPinchLinks, ESPMode::ThreadSafe> Out = MakeShared<FDropSweatPinchLinks, ESPMode::ThreadSafe>();
	TArray<FLink>& Links = Out->Links;
	TArray<int32>& TrackStart = Out->TrackStart;
	TArray<int32>& OfArc = Out->OfArc;
	const TArray<FDropSweatKey>& K = File.Keys;
	const uint32 Loop = uint32(FMath::Max(1, File.Meta.LoopTicks)); // comme FDropSweatEvaluator
	TMap<uint32, TArray<int32>> ByTick;
	for (int32 A = 0; A < File.Arcs.Num(); ++A) ByTick.FindOrAdd(File.Arcs[A].T0 % Loop).Add(A);
	OfArc.Init(INDEX_NONE, File.Arcs.Num());
	TrackStart.Reserve(File.Tracks.Num() + 1);
	TrackStart.Add(0);
	auto At = [&](int32 A, int32 Ki)
	{
		const FDropSweatArc& R = File.Arcs[A];
		return R.Tri == K[Ki].Tri && FMath::Abs(double(R.U) * 65535 - K[Ki].U) < 1.5 && FMath::Abs(double(R.V) * 65535 - K[Ki].V) < 1.5;
	};
	auto RestAt = [&](int32 Ki)
	{
		const uint32* T = &File.Indices[K[Ki].Tri * 3];
		const double U = K[Ki].U / 65535.0, V = K[Ki].V / 65535.0;
		return FVector3d(File.Positions[T[0]]) * (1 - U - V) + FVector3d(File.Positions[T[1]]) * U + FVector3d(File.Positions[T[2]]) * V;
	};
	for (int32 J = 0; J < File.Tracks.Num(); ++J)
	{
		const FDropSweatTrack& T = File.Tracks[J];
		const int32 First = int32(T.KeyStart);
		for (int32 Ki = First + 1, End = First + int32(T.KeyCount); Ki < End; ++Ki)
		{
			if (K[Ki].Tick - K[Ki - 1].Tick != 1 || K[Ki].Radius == 0 || K[Ki].Radius >= FDropSweatEvaluator::DripRatio * K[Ki - 1].Radius) continue;
			const uint32 Tick = T.T0 + K[Ki].Tick;
			const TArray<int32>* Arcs = ByTick.Find(Tick % Loop);
			const int32* A = Arcs ? Arcs->FindByPredicate([&](int32 C) { return OfArc[C] < 0 && (At(C, Ki - 1) || At(C, Ki)); }) : nullptr;
			if (!A) continue;
			uint32 Hang = 0;
			const FVector3d P = RestAt(Ki - 1);
			for (int32 B = Ki - 1; B >= First; --B)
			{
				if (FVector3d::Dist(RestAt(B), P) > K[Ki - 1].Radius * 1e-6) break;
				Hang = K[Ki].Tick - K[B].Tick;
			}
			OfArc[*A] = Links.Num();
			FLink& L = Links.AddDefaulted_GetRef();
			L.Arc = *A; L.Track = J; L.Key = Ki; L.Tick = Tick; L.Hang = Hang;
		}
		TrackStart.Add(Links.Num());
	}
	return Out;
}

FDropSweatPinch::FDropSweatPinch(const FDropSweatEvaluator& InEvaluator, const TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe>& InLinks)
	: Evaluator(InEvaluator), File(InEvaluator.GetFile()), Links(InLinks)
{
	Stretch.SetNumZeroed(NumLinks());
}

void FDropSweatPinch::Select(double P)
{
	SelectedFor = P;
	const TArray<FLink>& All = Links->Links;
	for (int32 I = 0; I < All.Num(); ++I)
	{
		const FLink& L = All[I];
		const double S = FMath::Min(StretchMax * P, double(L.Hang));
		const bool bFree = I == 0 || All[I - 1].Track != L.Track || double(L.Tick) - All[I - 1].Tick >= (1 + Retract) * P + S;
		Stretch[I] = S >= StretchMin * P && File.Arcs[L.Arc].Duration >= Hold * P && double(File.Tracks[L.Track].T1) - L.Tick >= (1 + Retract) * P && bFree ? S : 0;
	}
}

int32 FDropSweatPinch::NumUsable()
{
	Select(Seconds * Evaluator.GetTickRate());
	int32 N = 0;
	for (const double S : Stretch) N += S > 0;
	return N;
}

// pointe d'une goutte posée (docs/SHAPE.md à s = 0), depuis son point d'appui ; renvoie la hauteur h1 (dropShapeConsts)
double FDropSweatPinch::Apex(double InA, double Seed, double Pend, const FVector3d& N, const FVector3d& G, FVector3d& Out) const
{
	const double Gn = N | G, St = FMath::Sqrt(FMath::Max(0.0, 1 - Gn * Gn));
	const double Theta = FMath::Clamp(ContactAngle * (1 + (Seed - 0.5) * 0.25), 0.05, 3.0);
	const double A = FMath::Max(InA, 1e-7);
	const double H0 = A / FMath::Sin(Theta) * (1 - FMath::Cos(Theta));
	const double Q = H0 * FMath::Max(0.0, -Gn) / (2 * CapillaryLength * FMath::Sin(Theta / 2));
	const double H1 = H0 * FMath::Pow(1 + Q * Q * Q * Q, -0.25);
	const double Gl = FMath::Max(FMath::Sqrt(St * St + Gn * Gn), 1e-9), E = 1.2 * Pend / Gl;
	const double Z = H1 * (1 + E * FMath::Max(0.0, Gn));
	const double K = FMath::Min(0.5 * Sag * FMath::Square(A / CapillaryLength) * St, 0.35 * A / FMath::Max(Z, 1e-9));
	const double D = St > 1e-9 ? (K * Z + E * St * H1) / St : 0;
	Out = N * Z + (G - N * Gn) * D;
	return H1;
}

FDropSweatPinch::FBulb FDropSweatPinch::Bulb(const FLink& L, double Q, double E, double P, const FVector3d& N, const FVector3d& G, const FVector3d& Tip) const
{
	const FDropSweatArc& A = File.Arcs[L.Arc];
	const double R = A.Radius * 1e-6, Rate = Evaluator.GetTickRate();
	// la goutte s'allonge jusqu'à ce que la boule entière tienne sous le support
	const double Gn = N | G, Deep = (N | Tip) - Gn * R;
	const double Low = FMath::Min(R, FMath::Max(0.0, Clear * R - Deep)) * FMath::Max(0.0, Gn) * (Q <= 0 ? E : 1) - R;
	FBulb B;
	if (Q <= 0)
	{
		B.R = R * (Bud + (1 - Bud) * E);
		B.C = Tip + G * (Low + R - B.R);
		B.D = G;
		return B;
	}
	// temps retenu : départ sans vitesse, retour sur la trajectoire du fichier à Hold durées
	const double X = FMath::Min(1.0, Q / Hold), W = Q < Hold ? Hold * P * X * X * (2 - X) / Rate : Q * P / Rate;
	const FVector3d O(A.Offset), V0(A.V0), Ga(A.G);
	B.C = O + V0 * W + Ga * (0.5 * W * W) + (Tip + G * Low - O) * (1 - Smooth(X));
	const FVector3d V = V0 + Ga * (W + 0.5 / Rate);
	const double Sp = V.Size(), Turn = Smooth(Q / (1 + RoundOff)), Round = Smooth((Q - 1) / RoundOff);
	B.D = G * (1 - Turn) + (Sp > 0 ? V / Sp : G) * Turn;
	const double Dl = B.D.Size();
	if (Dl > 0) B.D /= Dl;
	const double Pulled = 1 + (Pull - 1) * Smooth(Q), Free = 1 + FMath::Min(1.5, Sp * 0.4);
	B.S = Pulled + (Free - Pulled) * Round;
	// tirée à volume constant
	B.R = R * (FMath::Pow(Pulled, -1.0 / 3) * (1 - Round) + Round);
	return B;
}

double FDropSweatPinch::Reach(const FBulb& B, double A, double Seed, double Q, const FVector3d& N, const FVector3d& G) const
{
	FVector3d T;
	const double H1 = Apex(A, Seed, 0, N, G, T), Gn = N | G, Up = FMath::Max(0.0, Gn);
	const double Goal = (B.C | G) - B.R * B.S * Smooth(Q);
	return FMath::Clamp((Goal - (T | G)) / FMath::Max(1e-9, 1.2 * H1 * (Up * Up + 1 - Gn * Gn)), 0.0, PendMax);
}

void FDropSweatPinch::Apply(FDropSweatFrame& F, double Intensity, const IDropSweatSurface& Surface, const FDropSweatSpace& Space)
{
	const double P = Seconds * Evaluator.GetTickRate();
	if (!(P > 0) || !NumLinks()) return;
	if (SelectedFor != P) Select(P);
	const int32 Copies = Evaluator.GetCopies(), NumTracks = File.Tracks.Num(), Num = F.Num, Cap = F.Capacity();
	const TArray<FDropSweatKey>& K = File.Keys;
	const TArray<FLink>& All = Links->Links;
	const TArray<int32>& TrackStart = Links->TrackStart;
	const TArray<int32>& OfArc = Links->OfArc;
	auto Gravity = [](const FDropSweatArc& A) { const FVector3d G(A.G); const double S = G.Size(); return S > 0 ? G / S : G; };
	auto Anchor = [&](const FDropSweatArc& A) { double X[3]; Surface.Position(A.Tri, A.U, A.V, X); return FVector3d(X[0], X[1], X[2]); };
	auto Point = [&](const FVector3d& X) { return Space.Point(X.X, X.Y, X.Z); };
	auto Pose = [&](int32 I, const FVector3d& C, const FBulb& B)
	{
		const FVector3d D = Space.Direction(B.D.X, B.D.Y, B.D.Z);
		F.PosRadius[I] = FVector4f(float(C.X), float(C.Y), float(C.Z), float(B.R * Space.Scale));
		F.NormalStretch[I] = FVector4f(float(D.X), float(D.Y), float(D.Z), float(B.S));
	};
	for (int32 I = 0; I < Num; ++I)
	{
		const int32 S = F.Source[I] / Copies;
		FVector3d Tip;
		if (F.Kind[I] == 1)
		{
			// goutte en vol : retenue, étirée, puis rendue à sa trajectoire
			const int32 J = S - NumTracks, Li = OfArc[J];
			if (Li < 0 || Stretch[Li] == 0) continue;
			const FDropSweatArc& A = File.Arcs[J];
			const double Q = (F.Time[I] - A.T0) / P;
			if (Q >= Hold) continue;
			const FLink& L = All[Li];
			const FVector3d G = Gravity(A);
			double Nx[3];
			Surface.Normal(A.Tri, A.U, A.V, Nx);
			const FVector3d N(Nx[0], Nx[1], Nx[2]);
			const FDropSweatKey& Full = K[L.Key - 1];
			Apex(Full.Radius * 1e-6, FDropSweatEvaluator::ShapeSeed(File.Tracks[L.Track].Id), Full.Pend / 255.0, N, G, Tip);
			const FBulb B = Bulb(L, FMath::Max(Q, 1e-6), 1, P, N, G, Tip);
			Pose(I, Point(Anchor(A) + B.C), B);
			continue;
		}
		// goutte posée : le lien dont la fenêtre contient cet instant
		int32 Li = TrackStart[S];
		const int32 End = TrackStart[S + 1];
		while (Li < End && (Stretch[Li] == 0 || F.Time[I] >= All[Li].Tick + (1 + Retract) * P)) ++Li;
		if (Li == End || F.Time[I] <= All[Li].Tick - Stretch[Li]) continue;
		const FLink& L = All[Li];
		const FDropSweatArc& A = File.Arcs[L.Arc];
		const double Rank = A.Rank / 255.0;
		if (Rank >= Intensity) continue; // la goutte qui tombe n'est pas dessinée
		const double Q = (F.Time[I] - L.Tick) / P, Sq = Stretch[Li] / P, Grow = Smooth(1 + Q / Sq), Seed = F.Misc[I].Z;
		const bool bBefore = Q < 0;
		const FVector3d G = Gravity(A);
		const FVector3d N = Space.InverseDirection(FVector3d(F.NormalStretch[I].X, F.NormalStretch[I].Y, F.NormalStretch[I].Z));
		const double Now = F.PosRadius[I].W / Space.Scale;
		const FDropSweatKey& Full = K[L.Key - 1];
		if (bBefore) Apex(Now, Seed, F.DirPend[I].W, N, G, Tip);
		else Apex(Full.Radius * 1e-6, Seed, Full.Pend / 255.0, N, G, Tip);
		const FBulb B = Bulb(L, FMath::Min(Q, 1.0), Grow, P, N, G, Tip);
		// la base passe du rayon entier à celui du reliquat, jusqu'à la rupture
		const double E = Smooth((Q + Sq) / (Sq + 1)), Drop = (double(Full.Radius) - K[L.Key].Radius) * 1e-6;
		const double Radius = FMath::Max(0.0, Now + (bBefore ? -Drop * E : Drop * (1 - E)));
		const double Pend = Reach(B, Radius, Seed, FMath::Min(Q, 1.0), N, G);
		const double Mix = bBefore ? Grow : 1 - Smooth((Q - 1) / Retract);
		F.PosRadius[I].W = float(Radius * Space.Scale);
		F.DirPend[I].W = float(F.DirPend[I].W + (Pend - F.DirPend[I].W) * Mix);
		if (!bBefore || F.Num >= Cap) continue;
		// boule naissante, cachée dans la goutte ; elle finit au point d'accroche de l'arc
		const int32 M = F.Num++;
		const FVector3d Here(F.PosRadius[I].X, F.PosRadius[I].Y, F.PosRadius[I].Z);
		Pose(M, Here + (Point(Anchor(A)) - Here) * Grow + Point(B.C), B);
		const FVector3d D = Space.Direction(0, 0, 1);
		F.DirPend[M] = FVector4f(float(D.X), float(D.Y), float(D.Z), 0.f);
		F.Misc[M] = FVector4f(float(FMath::Min(1.0, (Intensity - Rank) / FDropSweatEvaluator::RankFade)), 1.f, FDropSweatEvaluator::ShapeSeed(A.Id), 0.f);
		F.Id[M] = A.Id;
		F.Kind[M] = 1;
		F.Time[M] = A.T0 + F.Time[I] - L.Tick;
		F.Source[M] = Evaluator.UpcomingArcSource(L.Arc);
		F.AnchorTri[M] = INDEX_NONE;
		F.AnchorUV[M] = FVector2f::ZeroVector;
	}
}
