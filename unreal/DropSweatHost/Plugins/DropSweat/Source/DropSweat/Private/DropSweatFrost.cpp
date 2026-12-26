#include "DropSweatFrost.h"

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

	bool TriBasis(const IDropSweatSurface& Surface, const FDropSweatSpace& Space, int32 Tri, const FVector3d& N, FVector3d& OutT1, FVector3d& OutT2)
	{
		double P0[3], P1[3];
		Surface.Position(uint32(Tri), 0.0, 0.0, P0);
		Surface.Position(uint32(Tri), 1.0, 0.0, P1);
		const FVector3d FP0 = Space.IsIdentity() ? FVector3d(P0[0], P0[1], P0[2]) : Space.Point(P0[0], P0[1], P0[2]);
		const FVector3d FP1 = Space.IsIdentity() ? FVector3d(P1[0], P1[1], P1[2]) : Space.Point(P1[0], P1[1], P1[2]);
		FVector3d E = FP1 - FP0;
		E -= N * FVector3d::DotProduct(E, N);
		const double L = E.Size();
		if (L < 1e-12) return false;
		OutT1 = E / L;
		OutT2 = FVector3d::CrossProduct(N, OutT1);
		return true;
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

DropSweatFrost::FFrostBase DropSweatFrost::ComputeBase(TConstArrayView<FVector3f> Positions, TConstArrayView<uint32> Indices, const FSeedOptions& O)
{
	FFrostBase Base;
	const int32 NSrc = Positions.Num();
	Base.NumSourceVerts = NSrc;
	if (NSrc == 0) return Base;

	// --- soudure (buildProxy) : grille de pas eps, recherche dans les 27 cases voisines
	FVector3d Mn(TNumericLimits<double>::Max()), Mx(-TNumericLimits<double>::Max());
	for (const FVector3f& P : Positions) { Mn = Mn.ComponentMin(FVector3d(P)); Mx = Mx.ComponentMax(FVector3d(P)); }
	const double Diag = (Mx - Mn).Size();
	const double Eps = FMath::Max(1e-6, 1e-6 * (Diag > 0 ? Diag : 1.0));
	TMap<FIntVector, TArray<int32>> WeldGrid;
	Base.SrcToProxy.SetNumUninitialized(NSrc);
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
		Base.SrcToProxy[I] = Found;
	}
	const int32 NV = Pos.Num();
	Base.NumProxyVerts = NV;

	// --- triangles valides, normales et aires
	TArray<FIntVector> Tri;
	TArray<FVector3d> TriN;
	TArray<double> TriArea;
	for (int32 T = 0; T + 2 < Indices.Num(); T += 3)
	{
		if (int32(Indices[T]) >= NSrc || int32(Indices[T + 1]) >= NSrc || int32(Indices[T + 2]) >= NSrc) continue;
		const int32 A = Base.SrcToProxy[Indices[T]], B = Base.SrcToProxy[Indices[T + 1]], C = Base.SrcToProxy[Indices[T + 2]];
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

	// --- base indépendante de l'orientation Up
	Base.BaseTerm.SetNumUninitialized(NV);
	Base.ProxyNormal.SetNumUninitialized(NV);
	for (int32 V = 0; V < NV; ++V)
	{
		const double L = VN[V].Size() > 0 ? VN[V].Size() : 1.0;
		Base.ProxyNormal[V] = VN[V] / L;
		const double Edge = FMath::Min(1.0, Dist[V] / O.Reach);
		const FVector3d Q = Pos[V] / O.NoiseScale;
		const double Noise = 0.6 * ValueNoise3(Q.X, Q.Y, Q.Z, O.Seed) + 0.4 * ValueNoise3(Q.X * 2.7, Q.Y * 2.7, Q.Z * 2.7, O.Seed + 1);
		Base.BaseTerm[V] = 0.12 + 0.45 * Edge + 0.22 * Noise;
	}
	return Base;
}

TArray<float> DropSweatFrost::ComputeSeedsFromBase(const FFrostBase& Base, const FVector3d& Up)
{
	TArray<float> Out;
	Out.Init(0.5f, Base.NumSourceVerts);
	if (!Base.IsValid()) return Out;
	const double Ul = Up.Size() > 0 ? Up.Size() : 1.0;
	const FVector3d U = Up / Ul;
	TArray<float> Proxy;
	Proxy.SetNumUninitialized(Base.NumProxyVerts);
	for (int32 V = 0; V < Base.NumProxyVerts; ++V)
	{
		const double Sky = FVector3d::DotProduct(Base.ProxyNormal[V], U);
		const double S = Base.BaseTerm[V] + 0.22 * (0.5 - 0.5 * Sky);
		Proxy[V] = float(FMath::Clamp(S, 0.05, 0.95));
	}
	for (int32 I = 0; I < Base.NumSourceVerts; ++I) Out[I] = Proxy[Base.SrcToProxy[I]];
	return Out;
}

TArray<float> DropSweatFrost::ComputeSeeds(TConstArrayView<FVector3f> Positions, TConstArrayView<uint32> Indices, const FSeedOptions& O)
{
	return ComputeSeedsFromBase(ComputeBase(Positions, Indices, O), O.Up);
}

TArray<uint8> DropSweatFrost::RasterizeSeedsToUV(TConstArrayView<uint32> Indices, TConstArrayView<FVector2f> CornerUV, TConstArrayView<float> Seeds, int32 Res)
{
	TArray<uint8> Px;
	Px.Init(0, Res * Res);
	TBitArray<> Set(false, Res * Res);
	const int32 NT = FMath::Min(Indices.Num(), CornerUV.Num()) / 3;
	for (int32 T = 0; T < NT; ++T)
	{
		FVector2f Uv[3];
		float Sv[3];
		for (int32 K = 0; K < 3; ++K)
		{
			Uv[K] = CornerUV[T * 3 + K] * float(Res);
			const uint32 V = Indices[T * 3 + K];
			Sv[K] = Seeds.IsValidIndex(int32(V)) ? Seeds[V] : 0.5f;
		}
		const float Area = (Uv[1].X - Uv[0].X) * (Uv[2].Y - Uv[0].Y) - (Uv[2].X - Uv[0].X) * (Uv[1].Y - Uv[0].Y);
		if (FMath::Abs(Area) < 1e-12f) continue;
		const int32 X0 = FMath::Clamp(FMath::FloorToInt32(FMath::Min3(Uv[0].X, Uv[1].X, Uv[2].X)), 0, Res - 1);
		const int32 X1 = FMath::Clamp(FMath::CeilToInt32(FMath::Max3(Uv[0].X, Uv[1].X, Uv[2].X)), 0, Res - 1);
		const int32 Y0 = FMath::Clamp(FMath::FloorToInt32(FMath::Min3(Uv[0].Y, Uv[1].Y, Uv[2].Y)), 0, Res - 1);
		const int32 Y1 = FMath::Clamp(FMath::CeilToInt32(FMath::Max3(Uv[0].Y, Uv[1].Y, Uv[2].Y)), 0, Res - 1);
		for (int32 Y = Y0; Y <= Y1; ++Y) for (int32 X = X0; X <= X1; ++X)
		{
			const FVector2f P(X + 0.5f, Y + 0.5f);
			const float W1 = ((P.X - Uv[0].X) * (Uv[2].Y - Uv[0].Y) - (Uv[2].X - Uv[0].X) * (P.Y - Uv[0].Y)) / Area;
			const float W2 = ((Uv[1].X - Uv[0].X) * (P.Y - Uv[0].Y) - (P.X - Uv[0].X) * (Uv[1].Y - Uv[0].Y)) / Area;
			const float W0 = 1.f - W1 - W2;
			if (W0 < -1e-4f || W1 < -1e-4f || W2 < -1e-4f) continue;
			Px[Y * Res + X] = uint8(FMath::Clamp(FMath::RoundToInt32((W0 * Sv[0] + W1 * Sv[1] + W2 * Sv[2]) * 255.f), 0, 255));
			Set[Y * Res + X] = true;
		}
	}
	for (int32 Pass = 0; Pass < 4; ++Pass)
	{
		TBitArray<> Next = Set;
		for (int32 Y = 0; Y < Res; ++Y) for (int32 X = 0; X < Res; ++X)
		{
			if (Set[Y * Res + X]) continue;
			int32 Sum = 0, N = 0;
			for (const FIntPoint D : { FIntPoint(1, 0), FIntPoint(-1, 0), FIntPoint(0, 1), FIntPoint(0, -1) })
			{
				const int32 Xn = X + D.X, Yn = Y + D.Y;
				if (Xn < 0 || Yn < 0 || Xn >= Res || Yn >= Res || !Set[Yn * Res + Xn]) continue;
				Sum += Px[Yn * Res + Xn]; ++N;
			}
			if (N) { Px[Y * Res + X] = uint8(Sum / N); Next[Y * Res + X] = true; }
		}
		Set = MoveTemp(Next);
	}
	for (int32 I = 0; I < Res * Res; ++I) if (!Set[I]) Px[I] = 128;
	return Px;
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

int32 FDropSweatFrostHold::FrozenCount() const
{
	int32 C = 0;
	for (const TPair<int32, FFrozen>& Kv : Frozen) if (!Kv.Value.bThawing) ++C;
	return C;
}

int32 FDropSweatFrostHold::ThawingCount() const
{
	int32 C = 0;
	for (const TPair<int32, FFrozen>& Kv : Frozen) if (Kv.Value.bThawing) ++C;
	return C;
}

void FDropSweatFrostHold::Reset()
{
	Frozen.Reset();
	LastSeen.Reset();
	SeedCache.Reset();
	LiveIndex.Reset();
	bWasActive = false;
}

bool FDropSweatFrostHold::ExpectedFrozenPosition(int32 FrameSource, const IDropSweatSurface& Surface, const FDropSweatSpace& Space, FVector3d& OutPosition) const
{
	const FFrozen* Z = Frozen.Find(~FrameSource);
	if (!Z) Z = Frozen.Find(FrameSource);
	if (!Z || Z->AnchorTri < 0) return false;
	double P[3], N[3];
	Surface.Position(uint32(Z->AnchorTri), Z->AnchorU, Z->AnchorV, P);
	Surface.Normal(uint32(Z->AnchorTri), Z->AnchorU, Z->AnchorV, N);
	const FVector3d FP = Space.IsIdentity() ? FVector3d(P[0], P[1], P[2]) : Space.Point(P[0], P[1], P[2]);
	const FVector3d FN = (Space.IsIdentity() ? FVector3d(N[0], N[1], N[2]) : Space.Direction(N[0], N[1], N[2])).GetSafeNormal(UE_DOUBLE_SMALL_NUMBER, FVector3d(0, 0, 1));
	FVector3d T1, T2;
	if (TriBasis(Surface, Space, Z->AnchorTri, FN, T1, T2))
	{
		OutPosition = FP + Z->OffA * T1 + Z->OffB * T2 + Z->OffN * FN;
	}
	else
	{
		OutPosition = FP;
	}
	return true;
}

void FDropSweatFrostHold::Apply(FDropSweatFrame& F, double Dt, const FApplyContext* Ctx)
{
	Time += FMath::Max(0.0, Dt);
	const float Fr = Frost;
	if (Fr <= 0.f && Frozen.Num() == 0) { bWasActive = false; return; }
	const bool bFirst = !bWasActive;
	bWasActive = true;
	const uint32 Fi = ++FrameIndex;
	const bool bHasAnchors = F.AnchorTri.Num() >= F.Num && F.AnchorUV.Num() >= F.Num;
	const IDropSweatSurface* Surface = Ctx ? Ctx->Surface : nullptr;
	const FDropSweatSpace Space = Ctx ? Ctx->Space : FDropSweatSpace();
	const double Scale = Space.Scale;

	// Index des gouttes posées présentes dans cette trame (décision reprise immédiate vs fondu au dégel)
	LiveIndex.Reset();
	for (int32 I = 0; I < F.Num; ++I)
	{
		if (F.Kind[I] == 0 && F.Misc[I].Y <= 0.5f) LiveIndex.Add(F.Source[I], I);
	}

	// 1. Mise à jour sur la surface courante (skinning) + gestion du dégel (hystérésis 0,02)
	for (auto It = Frozen.CreateIterator(); It; ++It)
	{
		FFrozen& Z = It.Value();
		if (Z.AnchorTri >= 0 && Surface)
		{
			double P[3], N[3];
			Surface->Position(uint32(Z.AnchorTri), Z.AnchorU, Z.AnchorV, P);
			Surface->Normal(uint32(Z.AnchorTri), Z.AnchorU, Z.AnchorV, N);
			const FVector3d FP = Space.IsIdentity() ? FVector3d(P[0], P[1], P[2]) : Space.Point(P[0], P[1], P[2]);
			const FVector3d FN = (Space.IsIdentity() ? FVector3d(N[0], N[1], N[2]) : Space.Direction(N[0], N[1], N[2])).GetSafeNormal(UE_DOUBLE_SMALL_NUMBER, FVector3d(0, 0, 1));
			Z.NormalStretch.X = float(FN.X); Z.NormalStretch.Y = float(FN.Y); Z.NormalStretch.Z = float(FN.Z);
			FVector3d T1, T2;
			if (TriBasis(*Surface, Space, Z.AnchorTri, FN, T1, T2))
			{
				const FVector3d Pos = FP + Z.OffA * T1 + Z.OffB * T2 + Z.OffN * FN;
				Z.PosRadius.X = float(Pos.X); Z.PosRadius.Y = float(Pos.Y); Z.PosRadius.Z = float(Pos.Z);
				const FVector3d D = (Z.DirA * T1 + Z.DirB * T2).GetSafeNormal(UE_DOUBLE_SMALL_NUMBER, T1);
				Z.DirPend.X = float(D.X); Z.DirPend.Y = float(D.Y); Z.DirPend.Z = float(D.Z);
			}
			else
			{
				Z.PosRadius.X = float(FP.X); Z.PosRadius.Y = float(FP.Y); Z.PosRadius.Z = float(FP.Z);
			}
		}
		if (!Z.bThawing)
		{
			if (Fr < Z.Seed - 0.02f)
			{
				if (const int32* Li = LiveIndex.Find(It.Key()))
				{
					const FVector3d LP(F.PosRadius[*Li].X, F.PosRadius[*Li].Y, F.PosRadius[*Li].Z);
					const FVector3d ZP(Z.PosRadius.X, Z.PosRadius.Y, Z.PosRadius.Z);
					const double Near = FMath::Max(4.0 * double(Z.PosRadius.W), 4e-3 * Scale);
					if (FVector3d::Dist(LP, ZP) <= Near || ThawDuration <= 0.0)
					{
						It.RemoveCurrent();
						continue;
					}
				}
				else if (ThawDuration <= 0.0)
				{
					It.RemoveCurrent();
					continue;
				}
				Z.bThawing = true;
				Z.ThawStart = Time;
			}
		}
		else
		{
			if (Fr > Z.Seed)
			{
				Z.bThawing = false;
				Z.T0 = Time;
			}
			else if (Time - Z.ThawStart >= ThawDuration)
			{
				It.RemoveCurrent();
			}
		}
	}

	auto Move = [&F, bHasAnchors](int32 From, int32 To)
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
		if (bHasAnchors)
		{
			F.AnchorTri[To] = F.AnchorTri[From];
			F.AnchorUV[To] = F.AnchorUV[From];
		}
	};

	auto SampleSeed = [&](int32 I, int32 Id, int32 Tri, float U, float V) -> float
	{
		if (Tri >= 0 && Ctx && Ctx->VertexSeeds.Num() > 0 && Ctx->Indices.Num() >= (Tri + 1) * 3)
		{
			const uint32 A = Ctx->Indices[Tri * 3], B = Ctx->Indices[Tri * 3 + 1], C = Ctx->Indices[Tri * 3 + 2];
			if (Ctx->VertexSeeds.IsValidIndex(int32(A)) && Ctx->VertexSeeds.IsValidIndex(int32(B)) && Ctx->VertexSeeds.IsValidIndex(int32(C)))
			{
				const float W = 1.f - U - V;
				return W * Ctx->VertexSeeds[A] + U * Ctx->VertexSeeds[B] + V * Ctx->VertexSeeds[C];
			}
		}
		float* Cached = SeedCache.Find(Id);
		return Cached ? *Cached : SeedCache.Add(Id, SeedAt(FVector3f(F.PosRadius[I].X, F.PosRadius[I].Y, F.PosRadius[I].Z)));
	};

	// 2. Filtrage des gouttes vivantes
	int32 W = 0;
	for (int32 I = 0; I < F.Num; ++I)
	{
		const int32 Id = F.Source[I];
		if (F.Kind[I] != 0 || F.Misc[I].Y > 0.5f)
		{
			if (Fr < 0.999f) Move(I, W++);
			continue;
		}
		const bool bKnown = bFirst || LastSeen.Contains(Id);
		LastSeen.Add(Id, Fi);
		if (FFrozen* Fz = Frozen.Find(Id))
		{
			if (!Fz->bThawing) continue; // gelée : la piste reste cachée dessous
			const float ThawFrac = float(FMath::Clamp((Time - Fz->ThawStart) / FMath::Max(1e-6, ThawDuration), 0.0, 1.0));
			Move(I, W);
			F.Misc[W].X *= ThawFrac;
			++W;
			continue;
		}
		const int32 Tri = bHasAnchors ? F.AnchorTri[I] : -1;
		const float U = bHasAnchors ? F.AnchorUV[I].X : 0.f;
		const float V = bHasAnchors ? F.AnchorUV[I].Y : 0.f;
		const float Seed = SampleSeed(I, Id, Tri, U, V);
		if (Fr > Seed)
		{
			if (bKnown)
			{
				FFrozen Z;
				Z.PosRadius = F.PosRadius[I]; Z.NormalStretch = F.NormalStretch[I]; Z.DirPend = F.DirPend[I]; Z.Misc = F.Misc[I];
				Z.Misc.W = 0.f; // plus d'asymétrie de glisse
				Z.Id = F.Id[I]; Z.TrackTime = F.Time[I];
				Z.T0 = bFirst ? Time - FreezeSeconds : Time;
				Z.Seed = Seed;
				Z.AnchorTri = Tri; Z.AnchorU = U; Z.AnchorV = V;
				if (Tri >= 0 && Surface)
				{
					double P[3], N[3];
					Surface->Position(uint32(Tri), U, V, P);
					Surface->Normal(uint32(Tri), U, V, N);
					const FVector3d FP = Space.IsIdentity() ? FVector3d(P[0], P[1], P[2]) : Space.Point(P[0], P[1], P[2]);
					const FVector3d FN = (Space.IsIdentity() ? FVector3d(N[0], N[1], N[2]) : Space.Direction(N[0], N[1], N[2])).GetSafeNormal(UE_DOUBLE_SMALL_NUMBER, FVector3d(0, 0, 1));
					FVector3d T1, T2;
					if (TriBasis(*Surface, Space, Tri, FN, T1, T2))
					{
						const FVector3d D(Z.DirPend.X, Z.DirPend.Y, Z.DirPend.Z);
						Z.DirA = FVector3d::DotProduct(D, T1);
						Z.DirB = FVector3d::DotProduct(D, T2);
						const FVector3d Off = FVector3d(Z.PosRadius.X, Z.PosRadius.Y, Z.PosRadius.Z) - FP;
						Z.OffA = FVector3d::DotProduct(Off, T1);
						Z.OffB = FVector3d::DotProduct(Off, T2);
						Z.OffN = FVector3d::DotProduct(Off, FN);
					}
				}
				Frozen.Add(Id, Z);
			}
			else LastSeen.Remove(Id); // née après le front : reste cachée tant que la zone est gelée
			continue;
		}
		Move(I, W++);
	}

	// 3. Copies gelées et en cours de dégel (respect strict de F.Capacity())
	const int32 Capacity = F.Capacity();
	for (const TPair<int32, FFrozen>& Kv : Frozen)
	{
		if (W >= Capacity) break;
		const FFrozen& Z = Kv.Value;
		F.PosRadius[W] = Z.PosRadius; F.NormalStretch[W] = Z.NormalStretch; F.DirPend[W] = Z.DirPend; F.Misc[W] = Z.Misc;
		double Prog = FMath::Min(1.0, (Time - Z.T0) / FreezeSeconds) + FMath::Clamp((double(Fr) - Z.Seed - 0.15) / 0.35, 0.0, 1.0);
		if (Z.bThawing)
		{
			const double Keep = FMath::Clamp(1.0 - (Time - Z.ThawStart) / FMath::Max(1e-6, ThawDuration), 0.0, 1.0);
			F.Misc[W].X *= float(Keep);
			Prog *= Keep;
		}
		F.Misc[W].Y = -float(FMath::Max(1e-3, Prog));
		F.Id[W] = Z.Id; F.Kind[W] = 0; F.Time[W] = Z.TrackTime; F.Source[W] = ~Kv.Key; // la piste, dessinée aussi au dégel, garde la sienne
		if (bHasAnchors) { F.AnchorTri[W] = Z.AnchorTri; F.AnchorUV[W] = FVector2f(Z.AnchorU, Z.AnchorV); }
		++W;
	}
	F.Num = W;
	if ((Fi & 63) == 0)
	{
		for (auto It = LastSeen.CreateIterator(); It; ++It) if (It.Value() + 2 < Fi) It.RemoveCurrent();
		if (SeedCache.Num() > 65536) SeedCache.Reset();
	}
}
