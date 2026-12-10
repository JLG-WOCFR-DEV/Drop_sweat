#include "DropSweatFrost.h"
#include "DropSweatEvaluator.h"

namespace
{
	/** splitmix32 de packages/core/src/rng.ts (arithmétique 32 bits non signée) */
	uint32 SplitMix32(uint32 A)
	{
		A += 0x9e3779b9u;
		uint32 T = A ^ (A >> 16);
		T *= 0x21f0aaadu;
		T ^= T >> 15;
		T *= 0x735a2d97u;
		return T ^ (T >> 15);
	}

	/** hash32(a, b, c, d) de la référence : entiers signés pris modulo 2³² */
	uint32 Hash32(int32 A, int32 B, int32 C, int32 D)
	{
		uint32 H = SplitMix32(uint32(A));
		H = SplitMix32(H ^ uint32(B));
		H = SplitMix32(H ^ uint32(C));
		H = SplitMix32(H ^ uint32(D));
		return H;
	}

	FIntVector CellOf(const FVector3d& P, double Cell)
	{
		return FIntVector(int32(FMath::FloorToDouble(P.X / Cell)), int32(FMath::FloorToDouble(P.Y / Cell)), int32(FMath::FloorToDouble(P.Z / Cell)));
	}
}

double DropSweatFrost::ValueNoise3(double X, double Y, double Z, uint32 Seed)
{
	const double Fx0 = FMath::FloorToDouble(X), Fy0 = FMath::FloorToDouble(Y), Fz0 = FMath::FloorToDouble(Z);
	const int32 Ix = int32(Fx0), Iy = int32(Fy0), Iz = int32(Fz0);
	const double Fx = X - Fx0, Fy = Y - Fy0, Fz = Z - Fz0;
	const double Sx = Fx * Fx * (3 - 2 * Fx), Sy = Fy * Fy * (3 - 2 * Fy), Sz = Fz * Fz * (3 - 2 * Fz);
	auto V = [&](int32 I, int32 J, int32 K) { return double(Hash32(Ix + I, Iy + J, Iz + K, int32(Seed))) / 4294967296.0 * 2 - 1; };
	const double X00 = V(0, 0, 0) + (V(1, 0, 0) - V(0, 0, 0)) * Sx;
	const double X10 = V(0, 1, 0) + (V(1, 1, 0) - V(0, 1, 0)) * Sx;
	const double X01 = V(0, 0, 1) + (V(1, 0, 1) - V(0, 0, 1)) * Sx;
	const double X11 = V(0, 1, 1) + (V(1, 1, 1) - V(0, 1, 1)) * Sx;
	const double Y0 = X00 + (X10 - X00) * Sy;
	const double Y1 = X01 + (X11 - X01) * Sy;
	return Y0 + (Y1 - Y0) * Sz;
}

TArray<float> DropSweatFrost::ComputeSeeds(TConstArrayView<FVector3f> Positions, TConstArrayView<uint32> Indices, const FSeedOptions& O)
{
	const int32 NSrc = Positions.Num();
	TArray<float> Out;
	Out.Init(0.5f, NSrc);
	if (NSrc == 0) return Out;

	// --- soudure (buildProxy) : grille de pas eps, recherche dans les 27 cases voisines
	FVector3d Mn(TNumericLimits<double>::Max()), Mx(-TNumericLimits<double>::Max());
	for (const FVector3f& P : Positions) { Mn = Mn.ComponentMin(FVector3d(P)); Mx = Mx.ComponentMax(FVector3d(P)); }
	const double Diag = (Mx - Mn).Size();
	const double Eps = FMath::Max(1e-6, 1e-6 * (Diag > 0 ? Diag : 1.0));
	TMap<FIntVector, TArray<int32>> WeldGrid;
	TArray<int32> SrcToProxy;
	SrcToProxy.SetNumUninitialized(NSrc);
	TArray<FVector3d> Pos;
	for (int32 I = 0; I < NSrc; ++I)
	{
		const FVector3d P(Positions[I]);
		const FIntVector C = CellOf(P, Eps);
		int32 Found = -1;
		for (int32 Dx = -1; Dx <= 1 && Found < 0; ++Dx) for (int32 Dy = -1; Dy <= 1 && Found < 0; ++Dy) for (int32 Dz = -1; Dz <= 1 && Found < 0; ++Dz)
		{
			const TArray<int32>* L = WeldGrid.Find(C + FIntVector(Dx, Dy, Dz));
			if (!L) continue;
			for (const int32 J : *L) if ((Pos[J] - P).SizeSquared() <= Eps * Eps) { Found = J; break; }
		}
		if (Found < 0)
		{
			Found = Pos.Add(P);
			WeldGrid.FindOrAdd(C).Add(Found);
		}
		SrcToProxy[I] = Found;
	}
	const int32 NV = Pos.Num();

	// --- triangles valides, normales et aires
	TArray<FIntVector> Tri;
	TArray<FVector3d> TriN;
	TArray<double> TriArea;
	for (int32 T = 0; T + 2 < Indices.Num(); T += 3)
	{
		if (int32(Indices[T]) >= NSrc || int32(Indices[T + 1]) >= NSrc || int32(Indices[T + 2]) >= NSrc) continue;
		const int32 A = SrcToProxy[Indices[T]], B = SrcToProxy[Indices[T + 1]], C = SrcToProxy[Indices[T + 2]];
		if (A == B || B == C || A == C) continue;
		const FVector3d Nr = FVector3d::CrossProduct(Pos[B] - Pos[A], Pos[C] - Pos[A]);
		const double L = Nr.Size();
		if (0.5 * L < 1e-14) continue;
		Tri.Add(FIntVector(A, B, C));
		TriN.Add(Nr / L);
		TriArea.Add(0.5 * L);
	}
	const int32 NT = Tri.Num();

	// --- voisin par arête : celui dont la normale est la plus proche (buildProxy)
	TMap<uint64, TArray<int32>> EdgeMap;
	auto Key = [NV](int32 A, int32 B) { return uint64(FMath::Min(A, B)) * uint64(NV) + uint64(FMath::Max(A, B)); };
	for (int32 T = 0; T < NT; ++T) for (int32 K = 0; K < 3; ++K) EdgeMap.FindOrAdd(Key(Tri[T][K], Tri[T][(K + 1) % 3])).Add(T * 3 + K);
	TArray<int32> NbTri;
	NbTri.Init(-1, NT * 3);
	for (int32 T = 0; T < NT; ++T) for (int32 K = 0; K < 3; ++K)
	{
		const TArray<int32>& L = EdgeMap[Key(Tri[T][K], Tri[T][(K + 1) % 3])];
		if (L.Num() == 1) continue;
		int32 Best = -1;
		double BestDot = -TNumericLimits<double>::Max();
		for (const int32 He : L)
		{
			const int32 Other = He / 3;
			if (Other == T) continue;
			const double D = FVector3d::DotProduct(TriN[T], TriN[Other]);
			if (D > BestDot || (D == BestDot && He < Best)) { BestDot = D; Best = He; }
		}
		if (Best >= 0) NbTri[T * 3 + K] = Best / 3;
	}

	// --- normales de sommet pondérées par l'aire ; sources : sommets des arêtes de bord ou vives
	TArray<FVector3d> VN;
	VN.Init(FVector3d::ZeroVector, NV);
	for (int32 T = 0; T < NT; ++T) for (int32 K = 0; K < 3; ++K) VN[Tri[T][K]] += TriN[T] * TriArea[T];
	const double CosEdge = FMath::Cos(FMath::DegreesToRadians(O.EdgeAngle));
	TArray<double> Dist;
	Dist.Init(TNumericLimits<double>::Max(), NV);
	for (int32 T = 0; T < NT; ++T) for (int32 E = 0; E < 3; ++E)
	{
		const int32 Nb = NbTri[T * 3 + E];
		bool bSharp = Nb < 0;
		if (!bSharp && Nb > T) bSharp = FVector3d::DotProduct(TriN[T], TriN[Nb]) < CosEdge;
		if (bSharp) { Dist[Tri[T][E]] = 0; Dist[Tri[T][(E + 1) % 3]] = 0; }
	}

	// --- Dijkstra multi-sources le long des arêtes, borné à 3 × Reach
	TArray<TArray<int32>> Adj;
	Adj.SetNum(NV);
	for (int32 T = 0; T < NT; ++T) for (int32 K = 0; K < 3; ++K)
	{
		const int32 A = Tri[T][K], B = Tri[T][(K + 1) % 3];
		Adj[A].Add(B); Adj[B].Add(A);
	}
	struct FItem { double D; int32 V; bool operator<(const FItem& R) const { return D < R.D; } };
	TArray<FItem> Heap;
	for (int32 V = 0; V < NV; ++V) if (Dist[V] == 0) Heap.HeapPush(FItem{ 0, V });
	const double Cap = 3 * O.Reach;
	while (Heap.Num())
	{
		FItem It;
		Heap.HeapPop(It, EAllowShrinking::No);
		if (It.D > Dist[It.V] || It.D > Cap) continue;
		for (const int32 W : Adj[It.V])
		{
			const double Nd = It.D + (Pos[It.V] - Pos[W]).Size();
			if (Nd < Dist[W]) { Dist[W] = Nd; Heap.HeapPush(FItem{ Nd, W }); }
		}
	}

	// --- seuil
	const double Ul = O.Up.Size() > 0 ? O.Up.Size() : 1.0;
	TArray<float> Proxy;
	Proxy.SetNumUninitialized(NV);
	for (int32 V = 0; V < NV; ++V)
	{
		const double L = VN[V].Size() > 0 ? VN[V].Size() : 1.0;
		const double Sky = FVector3d::DotProduct(VN[V], O.Up) / (L * Ul);
		const double Edge = FMath::Min(1.0, Dist[V] / O.Reach);
		const FVector3d Q = Pos[V] / O.NoiseScale;
		const double Noise = 0.6 * ValueNoise3(Q.X, Q.Y, Q.Z, O.Seed) + 0.4 * ValueNoise3(Q.X * 2.7, Q.Y * 2.7, Q.Z * 2.7, O.Seed + 1);
		const double S = 0.12 + 0.45 * Edge + 0.22 * (0.5 - 0.5 * Sky) + 0.22 * Noise;
		Proxy[V] = float(FMath::Clamp(S, 0.05, 0.95));
	}
	for (int32 I = 0; I < NSrc; ++I) Out[I] = Proxy[SrcToProxy[I]];
	return Out;
}

void FDropSweatFrostHold::SetSeeds(TArray<FVector3f> InPoints, TArray<float> InSeeds)
{
	Points = MoveTemp(InPoints);
	Seeds = MoveTemp(InSeeds);
	Grid.Reset();
	SeedCache.Reset();
	FBox3f Box(ForceInit);
	for (const FVector3f& P : Points) Box += P;
	const FVector3f Ext = Box.GetSize();
	// cellule : 1/64 de la plus grande dimension (ProxyVertexGrid), au moins 2 mm en unités du fichier ; ici en unités
	// de la trame, d'où une borne relative
	Cell = FMath::Max(double(Ext.GetMax()) / 64.0, 1e-6);
	for (int32 V = 0; V < Points.Num(); ++V) Grid.FindOrAdd(CellOf(FVector3d(Points[V]), Cell)).Add(V);
}

float FDropSweatFrostHold::SeedAt(const FVector3f& P) const
{
	const FIntVector C = CellOf(FVector3d(P), Cell);
	int32 Best = -1;
	double Bd = TNumericLimits<double>::Max();
	for (int32 R = 1; R <= 3 && Best < 0; ++R)
	{
		for (int32 Dx = -R; Dx <= R; ++Dx) for (int32 Dy = -R; Dy <= R; ++Dy) for (int32 Dz = -R; Dz <= R; ++Dz)
		{
			const TArray<int32>* L = Grid.Find(C + FIntVector(Dx, Dy, Dz));
			if (!L) continue;
			for (const int32 V : *L)
			{
				const double D = (FVector3d(Points[V]) - FVector3d(P)).SizeSquared();
				if (D < Bd) { Bd = D; Best = V; }
			}
		}
	}
	// loin du maillage (goutte en vol, point isolé) : recherche exhaustive
	if (Best < 0)
	{
		for (int32 V = 0; V < Points.Num(); ++V)
		{
			const double D = (FVector3d(Points[V]) - FVector3d(P)).SizeSquared();
			if (D < Bd) { Bd = D; Best = V; }
		}
	}
	return Best >= 0 ? Seeds[Best] : 0.5f;
}

void FDropSweatFrostHold::Reset()
{
	Frozen.Reset();
	LastSeen.Reset();
	SeedCache.Reset();
	bWasActive = false;
}

void FDropSweatFrostHold::Apply(FDropSweatFrame& F, double Dt)
{
	Time += Dt;
	const float Fr = Frost;
	if (Fr <= 0.f && Frozen.Num() == 0) { bWasActive = false; return; }
	const bool bFirst = !bWasActive;
	bWasActive = true;
	const uint32 Fi = ++FrameIndex;
	// dégel d'abord (avec hystérésis), pour que la goutte du fichier reparaisse dès cette image
	for (auto It = Frozen.CreateIterator(); It; ++It) if (Fr < It.Value().Seed - 0.02f) It.RemoveCurrent();

	auto Move = [&F](int32 From, int32 To)
	{
		if (From == To) return;
		F.PosRadius[To] = F.PosRadius[From];
		F.NormalStretch[To] = F.NormalStretch[From];
		F.DirPend[To] = F.DirPend[From];
		F.Misc[To] = F.Misc[From];
		F.Id[To] = F.Id[From];
		F.Kind[To] = F.Kind[From];
		F.Time[To] = F.Time[From];
		F.Source[To] = F.Source[From];
	};
	int32 W = 0;
	for (int32 I = 0; I < F.Num; ++I)
	{
		const int32 Id = F.Source[I];
		if (F.Kind[I] != 0 || F.Misc[I].Y > 0.5f)
		{
			// en vol ; à Frost = 1 plus rien ne coule (référence live), une goutte resterait suspendue
			if (Fr < 0.999f) Move(I, W++);
			continue;
		}
		const bool bKnown = bFirst || LastSeen.Contains(Id);
		LastSeen.Add(Id, Fi);
		if (FFrozen* Fz = Frozen.Find(Id)) { (void)Fz; continue; }
		float* Cached = SeedCache.Find(Id);
		const float Seed = Cached ? *Cached : SeedCache.Add(Id, SeedAt(FVector3f(F.PosRadius[I].X, F.PosRadius[I].Y, F.PosRadius[I].Z)));
		if (Fr > Seed)
		{
			if (bKnown)
			{
				FFrozen Z;
				Z.PosRadius = F.PosRadius[I]; Z.NormalStretch = F.NormalStretch[I]; Z.DirPend = F.DirPend[I]; Z.Misc = F.Misc[I];
				Z.Misc.W = 0.f; // plus d'asymétrie de glisse
				Z.Id = F.Id[I]; Z.TrackTime = F.Time[I];
				// première image du givre (scène chargée déjà gelée) : gouttes déjà prises, sans animation
				Z.T0 = bFirst ? Time - FreezeSeconds : Time;
				Z.Seed = Seed;
				Frozen.Add(Id, Z);
			}
			else LastSeen.Remove(Id); // née après le front : reste inconnue, donc cachée tant que la zone est gelée
			continue;
		}
		Move(I, W++);
	}
	// copies gelées
	const int32 Capacity = F.Capacity();
	for (const TPair<int32, FFrozen>& Kv : Frozen)
	{
		if (W >= Capacity) break;
		const FFrozen& Z = Kv.Value;
		F.PosRadius[W] = Z.PosRadius; F.NormalStretch[W] = Z.NormalStretch; F.DirPend[W] = Z.DirPend; F.Misc[W] = Z.Misc;
		const double Prog = FMath::Min(1.0, (Time - Z.T0) / FreezeSeconds) + FMath::Clamp((double(Fr) - Z.Seed - 0.15) / 0.35, 0.0, 1.0);
		F.Misc[W].Y = -float(FMath::Max(1e-3, Prog));
		F.Id[W] = Z.Id; F.Kind[W] = 0; F.Time[W] = Z.TrackTime; F.Source[W] = Kv.Key;
		++W;
	}
	F.Num = W;
	if ((Fi & 63) == 0)
	{
		for (auto It = LastSeen.CreateIterator(); It; ++It) if (It.Value() + 2 < Fi) It.RemoveCurrent();
		if (SeedCache.Num() > 65536) SeedCache.Reset();
	}
}
