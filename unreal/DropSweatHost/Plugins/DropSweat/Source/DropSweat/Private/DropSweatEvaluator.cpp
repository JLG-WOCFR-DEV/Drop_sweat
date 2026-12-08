// Portage ligne à ligne de packages/format/src/evaluator.ts : garder le même ordre d'opérations (double partout,
// float là où la référence stocke dans un Float32Array) pour la parité à 1e-4 du fichier de référence.
#include "DropSweatEvaluator.h"

#include <limits>

namespace
{
	constexpr uint8 Running = 2;

	/** Hachage entier identique à splitmix32 de la référence (arithmétique 32 bits non signée). */
	uint32 SplitMix32(uint32 A)
	{
		A = A + 0x9e3779b9u;
		uint32 T = A ^ (A >> 16);
		T = T * 0x21f0aaadu;
		T = T ^ (T >> 15);
		T = T * 0x735a2d97u;
		return T ^ (T >> 15);
	}

	/** Recale sur le tick entier un temps qui en est à 1e-6 près. */
	double SnapTick(double T)
	{
		const double R = FMath::FloorToDouble(T + 0.5);
		return FMath::Abs(T - R) < 1e-6 ? R : T;
	}

	/** Reste flottant de même signe que le dividende (opérateur % de JavaScript). */
	double JsMod(double A, double B) { return FMath::Fmod(A, B); }

	double Len3(double X, double Y, double Z) { return FMath::Sqrt(X * X + Y * Y + Z * Z); }
}

// ------------------------------------------------------------------------------------------------ surface du proxy

FDropSweatProxySurface::FDropSweatProxySurface(const FDropSweatFile& File)
	: Positions(File.Positions), Indices(File.Indices)
{
	const int32 NV = Positions.Num();
	VertexNormals.SetNumZeroed(NV * 3);
	double* N = VertexNormals.GetData();
	for (int32 T = 0; T < Indices.Num() / 3; ++T)
	{
		const FVector3f& A = Positions[Indices[T * 3]];
		const FVector3f& B = Positions[Indices[T * 3 + 1]];
		const FVector3f& C = Positions[Indices[T * 3 + 2]];
		const double Ux = double(B.X) - double(A.X), Uy = double(B.Y) - double(A.Y), Uz = double(B.Z) - double(A.Z);
		const double Vx = double(C.X) - double(A.X), Vy = double(C.Y) - double(A.Y), Vz = double(C.Z) - double(A.Z);
		// produit vectoriel = normale × 2·aire
		const double Nx = Uy * Vz - Uz * Vy, Ny = Uz * Vx - Ux * Vz, Nz = Ux * Vy - Uy * Vx;
		for (int32 K = 0; K < 3; ++K)
		{
			const int64 O = int64(Indices[T * 3 + K]) * 3;
			N[O] += Nx; N[O + 1] += Ny; N[O + 2] += Nz;
		}
	}
	for (int32 V = 0; V < NV; ++V)
	{
		double L = Len3(N[V * 3], N[V * 3 + 1], N[V * 3 + 2]);
		if (L == 0) L = 1;
		N[V * 3] /= L; N[V * 3 + 1] /= L; N[V * 3 + 2] /= L;
	}
}

void FDropSweatProxySurface::Position(uint32 Tri, double U, double V, double Out[3]) const
{
	const FVector3f& A = Positions[Indices[Tri * 3]];
	const FVector3f& B = Positions[Indices[Tri * 3 + 1]];
	const FVector3f& C = Positions[Indices[Tri * 3 + 2]];
	const double W = 1 - U - V;
	Out[0] = W * A.X + U * B.X + V * C.X;
	Out[1] = W * A.Y + U * B.Y + V * C.Y;
	Out[2] = W * A.Z + U * B.Z + V * C.Z;
}

void FDropSweatProxySurface::Normal(uint32 Tri, double U, double V, double Out[3]) const
{
	const double* N = VertexNormals.GetData();
	const int64 A = int64(Indices[Tri * 3]) * 3, B = int64(Indices[Tri * 3 + 1]) * 3, C = int64(Indices[Tri * 3 + 2]) * 3;
	const double W = 1 - U - V;
	double X = W * N[A] + U * N[B] + V * N[C], Y = W * N[A + 1] + U * N[B + 1] + V * N[C + 1], Z = W * N[A + 2] + U * N[B + 2] + V * N[C + 2];
	double L = Len3(X, Y, Z);
	if (L == 0) L = 1;
	Out[0] = X / L; Out[1] = Y / L; Out[2] = Z / L;
}

// ------------------------------------------------------------------------------------------------ espace, trame

FVector3d FDropSweatSpace::Point(double X, double Y, double Z) const
{
	const double In[3] = { X, Y, Z };
	return FVector3d(Sign.X * In[Axis.X] * Scale, Sign.Y * In[Axis.Y] * Scale, Sign.Z * In[Axis.Z] * Scale);
}

FVector3d FDropSweatSpace::Direction(double X, double Y, double Z) const
{
	const double In[3] = { X, Y, Z };
	return FVector3d(Sign.X * In[Axis.X], Sign.Y * In[Axis.Y], Sign.Z * In[Axis.Z]);
}

// ---------------------------------------------------------------------------------------------- surface skinnée

FDropSweatSkinnedSurface::FDropSweatSkinnedSurface(const FDropSweatProxySurface& InRest, const FDropSweatSpace& Space,
	TConstArrayView<FIntVector4> InBones, TConstArrayView<FVector4f> InWeights)
	: Rest(InRest), Axis(Space.Axis), Sign(FVector3d(Space.Sign)), Scale(Space.Scale), Bones(InBones), Weights(InWeights)
{
	const TArray<FVector3f>& RP = Rest.GetPositions();
	const TArray<double>& RN = Rest.GetVertexNormals();
	const int32 NV = RP.Num();
	RestP.SetNumUninitialized(NV);
	RestN.SetNumUninitialized(NV);
	for (int32 V = 0; V < NV; ++V)
	{
		RestP[V] = Space.Point(RP[V].X, RP[V].Y, RP[V].Z);
		RestN[V] = Space.Direction(RN[V * 3], RN[V * 3 + 1], RN[V * 3 + 2]);
	}
	Bones.SetNumZeroed(NV);
	Weights.SetNumZeroed(NV);
	Stamp.SetNumZeroed(NV);
	P.SetNumUninitialized(NV);
	N.SetNumUninitialized(NV);
}

void FDropSweatSkinnedSurface::BeginFrame(TConstArrayView<FMatrix> InPalette)
{
	Palette = InPalette;
	++Frame;
}

void FDropSweatSkinnedSurface::Skin(int32 V) const
{
	if (Stamp[V] == Frame) return;
	Stamp[V] = Frame;
	FVector3d Pos(0), Nor(0);
	double Total = 0;
	for (int32 K = 0; K < 4; ++K)
	{
		const double W = Weights[V][K];
		const int32 B = Bones[V][K];
		if (W <= 0 || !Palette.IsValidIndex(B)) continue;
		Pos += W * Palette[B].TransformPosition(RestP[V]);
		Nor += W * Palette[B].TransformVector(RestN[V]);
		Total += W;
	}
	// sommet sans os valide : reste au repos
	P[V] = Total > 0 ? Pos / Total : RestP[V];
	N[V] = (Total > 0 ? Nor : RestN[V]).GetSafeNormal(UE_DOUBLE_SMALL_NUMBER, RestN[V]);
}

void FDropSweatSkinnedSurface::Position(uint32 Tri, double U, double V, double Out[3]) const
{
	const TArray<uint32>& I = Rest.GetIndices();
	const int32 A = I[Tri * 3], B = I[Tri * 3 + 1], C = I[Tri * 3 + 2];
	Skin(A); Skin(B); Skin(C);
	const FVector3d X = (1 - U - V) * P[A] + U * P[B] + V * P[C];
	// repère du maillage → repère du fichier : Sortie[i] = Signe[i] × Entrée[Axe[i]] × Échelle, inversé
	Out[Axis.X] = X.X * Sign.X / Scale;
	Out[Axis.Y] = X.Y * Sign.Y / Scale;
	Out[Axis.Z] = X.Z * Sign.Z / Scale;
}

void FDropSweatSkinnedSurface::Normal(uint32 Tri, double U, double V, double Out[3]) const
{
	const TArray<uint32>& I = Rest.GetIndices();
	const int32 A = I[Tri * 3], B = I[Tri * 3 + 1], C = I[Tri * 3 + 2];
	Skin(A); Skin(B); Skin(C);
	FVector3d X = (1 - U - V) * N[A] + U * N[B] + V * N[C];
	double L = X.Size();
	if (L == 0) L = 1;
	X /= L;
	Out[Axis.X] = X.X * Sign.X;
	Out[Axis.Y] = X.Y * Sign.Y;
	Out[Axis.Z] = X.Z * Sign.Z;
}

void FDropSweatFrame::SetCapacity(int32 Capacity)
{
	PosRadius.SetNumZeroed(Capacity);
	NormalStretch.SetNumZeroed(Capacity);
	DirPend.SetNumZeroed(Capacity);
	Misc.SetNumZeroed(Capacity);
	Id.SetNumZeroed(Capacity);
	Kind.SetNumZeroed(Capacity);
	Time.SetNumZeroed(Capacity);
	Num = FMath::Min(Num, Capacity);
}

// ------------------------------------------------------------------------------------------------ évaluateur

float FDropSweatEvaluator::ShapeSeed(uint32 Id)
{
	uint32 H = SplitMix32(Id);
	H = SplitMix32(H); H = SplitMix32(H); H = SplitMix32(H);
	return float(double(H & 0xffffu) / 65535.0);
}

FDropSweatEvaluator::FDropSweatEvaluator(const FDropSweatFile& InFile)
	: File(InFile)
{
	TickRate = File.Meta.TickRate;
	LoopTicks = FMath::Max(1, File.Meta.LoopTicks);
	int64 Span = 1;
	for (const FDropSweatTrack& T : File.Tracks) Span = FMath::Max<int64>(Span, int64(T.T1) - T.T0);
	for (const FDropSweatArc& A : File.Arcs) Span = FMath::Max<int64>(Span, A.Duration);
	Copies = int32(Span / LoopTicks) + 2;
	Cursor.SetNumZeroed(File.Tracks.Num() * Copies);
	LastDir.Init(std::numeric_limits<float>::quiet_NaN(), File.Tracks.Num() * Copies * 3);
}

int32 FDropSweatEvaluator::Evaluate(double TauSeconds, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out,
	const double* PrevTauSeconds, const FDropSweatSpace& Space)
{
	const double L = LoopTicks, Rate = TickRate;
	double Tt = SnapTick(JsMod(TauSeconds * Rate, L));
	if (Tt < 0) Tt += L;
	if (Tt >= L) Tt -= L;
	int32 N = 0;
	N = EvalTracks(Tt, Intensity, Surface, Out, N, Space);
	N = EvalArcs(Tt, Intensity, Surface, Out, N, Space);
	Out.Num = N;
	Out.LoopTime = float(Tt / Rate);
	Out.Impacts.Reset();
	if (PrevTauSeconds)
	{
		double Pt = SnapTick(JsMod(*PrevTauSeconds * Rate, L));
		if (Pt < 0) Pt += L;
		if (Pt >= L) Pt -= L;
		double Span = Tt - Pt;
		if (Span < 0) Span += L;
		if (Span > 0) CollectImpacts(Pt, Span, Surface, Out.Impacts, Space);
	}
	return N;
}

int32 FDropSweatEvaluator::KeyAt(int32 J, int32 C, double Rel)
{
	const FDropSweatTrack& T = File.Tracks[J];
	const TArray<FDropSweatKey>& K = File.Keys;
	const int32 K0 = int32(T.KeyStart), K1 = K0 + int32(T.KeyCount);
	const int32 Slot = J * Copies + C;
	int32 Kc = Cursor[Slot];
	if (Kc < K0 || Kc >= K1 || K[Kc].Tick > Rel || (Kc + 8 < K1 && K[Kc + 8].Tick <= Rel))
	{
		int32 Lo = K0, Hi = K1 - 1;
		while (Lo < Hi)
		{
			const int32 M = (Lo + Hi + 1) >> 1;
			if (K[M].Tick <= Rel) Lo = M; else Hi = M - 1;
		}
		Kc = Lo;
	}
	else
	{
		while (Kc + 1 < K1 && K[Kc + 1].Tick <= Rel) ++Kc;
	}
	Cursor[Slot] = Kc;
	return Kc;
}

int32 FDropSweatEvaluator::EvalTracks(double Tt, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out, int32 N, const FDropSweatSpace& Space)
{
	const double L = LoopTicks, Rate = TickRate;
	const TArray<FDropSweatKey>& K = File.Keys;
	const double CutTicks = CutFadeSeconds * Rate;
	const int32 Cap = Out.Capacity();
	double P1[3], P2[3], N1[3], N2[3];
	for (int32 J = 0; J < File.Tracks.Num() && N < Cap; ++J)
	{
		const FDropSweatTrack& T = File.Tracks[J];
		const double T0 = T.T0, T1 = T.T1;
		int32 C = Tt >= T0 ? 0 : int32(FMath::CeilToDouble((T0 - Tt) / L));
		for (double Tk = Tt + C * L; Tk < T1 && N < Cap; ++C, Tk += L)
		{
			const double Rel = Tk - T0;
			const int32 Ki = KeyAt(J, C, Rel);
			const int32 Last = int32(T.KeyStart + T.KeyCount) - 1;
			const int32 K2 = Ki < Last ? Ki + 1 : Ki;
			const FDropSweatKey& A = K[Ki];
			const FDropSweatKey& B = K[K2];
			const double F = K2 == Ki ? 0 : (Rel - A.Tick) / double(B.Tick - A.Tick);
			const double Rank = (A.Rank + (double(B.Rank) - A.Rank) * F) / 255;
			if (Rank >= Intensity) continue;
			double U1 = A.U / 65535.0, V1 = A.V / 65535.0, U2 = B.U / 65535.0, V2 = B.V / 65535.0;
			if (U1 + V1 > 1) { const double S = 1 / (U1 + V1); U1 *= S; V1 *= S; }
			if (U2 + V2 > 1) { const double S = 1 / (U2 + V2); U2 *= S; V2 *= S; }
			Surface.Position(A.Tri, U1, V1, P1); Surface.Normal(A.Tri, U1, V1, N1);
			Surface.Position(B.Tri, U2, V2, P2); Surface.Normal(B.Tri, U2, V2, N2);
			const double X = P1[0] + (P2[0] - P1[0]) * F, Y = P1[1] + (P2[1] - P1[1]) * F, Z = P1[2] + (P2[2] - P1[2]) * F;
			double Nx = N1[0] + (N2[0] - N1[0]) * F, Ny = N1[1] + (N2[1] - N1[1]) * F, Nz = N1[2] + (N2[2] - N1[2]) * F;
			double Nl = Len3(Nx, Ny, Nz);
			if (Nl == 0) Nl = 1;
			Nx /= Nl; Ny /= Nl; Nz /= Nl;
			double Radius = (A.Radius + (double(B.Radius) - A.Radius) * F) * 1e-6;
			const double Stretch = 1 + (A.Stretch + (double(B.Stretch) - A.Stretch) * F) / 64;
			const double Pend = (A.Pend + (double(B.Pend) - A.Pend) * F) / 255;
			const uint8 State = A.State;
			// direction : du point de la clé vers celui de la suivante, dans le plan tangent ; sinon la précédente
			const int32 Ds = J * Copies * 3 + C * 3;
			double Dx = P2[0] - P1[0], Dy = P2[1] - P1[1], Dz = P2[2] - P1[2];
			const double Dn = Dx * Nx + Dy * Ny + Dz * Nz;
			Dx -= Dn * Nx; Dy -= Dn * Ny; Dz -= Dn * Nz;
			const double Dl = Len3(Dx, Dy, Dz);
			float* D = LastDir.GetData();
			if (Dl > 1e-9)
			{
				Dx /= Dl; Dy /= Dl; Dz /= Dl;
				D[Ds] = float(Dx); D[Ds + 1] = float(Dy); D[Ds + 2] = float(Dz);
			}
			else if (!FMath::IsNaN(D[Ds]))
			{
				Dx = D[Ds]; Dy = D[Ds + 1]; Dz = D[Ds + 2];
			}
			else
			{
				Dx = 0; Dy = -1; Dz = 0;
			}
			double Fade = FMath::Min(1.0, (Intensity - Rank) / RankFade);
			if (T.Flags & DropSweat::TrackCut) Radius *= FMath::Min(1.0, (T1 - Tk) / CutTicks);
			if (T.Flags & DropSweat::TrackFadeIn) Radius *= FMath::Min(1.0, (Tk - T0 + 1) / CutTicks);
			const double Asym = State == Running ? FMath::Min(0.45, 0.24 * (Stretch - 1)) : 0;
			if (Fade > 1) Fade = 1;
			Write(Out, N++, Space, X, Y, Z, Radius, Nx, Ny, Nz, Stretch, Dx, Dy, Dz, Pend, Fade, 0, ShapeSeed(T.Id), Asym, T.Id, 0, Tk);
		}
	}
	return N;
}

int32 FDropSweatEvaluator::EvalArcs(double Tt, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out, int32 N, const FDropSweatSpace& Space)
{
	const double L = LoopTicks, Rate = TickRate;
	const int32 Cap = Out.Capacity();
	double P[3];
	for (int32 J = 0; J < File.Arcs.Num() && N < Cap; ++J)
	{
		const FDropSweatArc& A = File.Arcs[J];
		const double Rank = A.Rank / 255.0;
		if (Rank >= Intensity) continue;
		const double T0 = A.T0, T1 = T0 + A.Duration;
		int32 C = Tt >= T0 ? 0 : int32(FMath::CeilToDouble((T0 - Tt) / L));
		for (double Tk = Tt + C * L; Tk < T1 && N < Cap; ++C, Tk += L)
		{
			const double S = (Tk - T0) / Rate;
			Surface.Position(A.Tri, A.U, A.V, P);
			const double X = P[0] + A.Offset.X + A.V0.X * S + 0.5 * A.G.X * S * S;
			const double Y = P[1] + A.Offset.Y + A.V0.Y * S + 0.5 * A.G.Y * S * S;
			const double Z = P[2] + A.Offset.Z + A.V0.Z * S + 0.5 * A.G.Z * S * S;
			const double Sv = S + 0.5 / Rate;
			const double Vx = A.V0.X + A.G.X * Sv, Vy = A.V0.Y + A.G.Y * Sv, Vz = A.V0.Z + A.G.Z * Sv;
			double Sp = Len3(Vx, Vy, Vz);
			if (Sp == 0) Sp = 1;
			Write(Out, N++, Space, X, Y, Z, A.Radius * 1e-6, Vx / Sp, Vy / Sp, Vz / Sp, 1 + FMath::Min(1.5, Sp * 0.4),
				1, 0, 0, 0, 1, 1, ShapeSeed(A.Id), 0, A.Id, 1, Tk);
		}
	}
	return N;
}

void FDropSweatEvaluator::CollectImpacts(double Pt, double Span, const IDropSweatSurface& Surface, TArray<FDropSweatImpact>& Impacts, const FDropSweatSpace& Space)
{
	const double L = LoopTicks, Rate = TickRate;
	double P[3], Nn[3];
	for (const FDropSweatArc& A : File.Arcs)
	{
		if ((A.Flags & DropSweat::ArcLanded) == 0) continue;
		const double Te = double(A.T0) + A.Duration;
		double D = JsMod(Te - Pt, L);
		if (D < 0) D += L;
		if (D <= 0 || D > Span) continue;
		const double S = A.Duration / Rate;
		Surface.Position(A.Tri, A.U, A.V, P);
		Surface.Normal(A.LandTri, 1.0 / 3, 1.0 / 3, Nn);
		FDropSweatImpact& E = Impacts.AddDefaulted_GetRef();
		E.Position = Space.Point(P[0] + A.Offset.X + A.V0.X * S + 0.5 * A.G.X * S * S,
			P[1] + A.Offset.Y + A.V0.Y * S + 0.5 * A.G.Y * S * S,
			P[2] + A.Offset.Z + A.V0.Z * S + 0.5 * A.G.Z * S * S);
		E.Normal = Space.Direction(Nn[0], Nn[1], Nn[2]);
		E.Velocity = Space.Direction(A.V0.X + A.G.X * S, A.V0.Y + A.G.Y * S, A.V0.Z + A.G.Z * S) * Space.Scale;
		E.Radius = float(A.Radius * 1e-6 * Space.Scale);
		E.Rank = float(A.Rank / 255.0);
		E.Id = int32(A.Id);
	}
}

void FDropSweatEvaluator::Write(FDropSweatFrame& Out, int32 I, const FDropSweatSpace& Space, double X, double Y, double Z, double R, double Nx, double Ny, double Nz,
	double Stretch, double Dx, double Dy, double Dz, double Pend, double Fade, double Falling, double Seed, double Asym, uint32 Id, uint8 Kind, double Time)
{
	if (Space.IsIdentity())
	{
		Out.PosRadius[I] = FVector4f(float(X), float(Y), float(Z), float(R));
		Out.NormalStretch[I] = FVector4f(float(Nx), float(Ny), float(Nz), float(Stretch));
		Out.DirPend[I] = FVector4f(float(Dx), float(Dy), float(Dz), float(Pend));
	}
	else
	{
		const FVector3d P = Space.Point(X, Y, Z), Nv = Space.Direction(Nx, Ny, Nz), Dv = Space.Direction(Dx, Dy, Dz);
		Out.PosRadius[I] = FVector4f(float(P.X), float(P.Y), float(P.Z), float(R * Space.Scale));
		Out.NormalStretch[I] = FVector4f(float(Nv.X), float(Nv.Y), float(Nv.Z), float(Stretch));
		Out.DirPend[I] = FVector4f(float(Dv.X), float(Dv.Y), float(Dv.Z), float(Pend));
	}
	Out.Misc[I] = FVector4f(float(Fade), float(Falling), float(Seed), float(Asym));
	Out.Id[I] = Id;
	Out.Kind[I] = Kind;
	Out.Time[I] = Time;
}
