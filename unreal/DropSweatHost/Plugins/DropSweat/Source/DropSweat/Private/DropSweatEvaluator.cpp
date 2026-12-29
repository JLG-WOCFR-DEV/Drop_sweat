// Portage ligne à ligne de packages/format/src/evaluator.ts : garder le même ordre d'opérations (double partout,
// float là où la référence stocke dans un Float32Array) pour la parité à 1e-4 du fichier de référence.
#include "DropSweatEvaluator.h"

#include "Async/ParallelFor.h"
#include "Async/TaskGraphInterfaces.h"
#include "HAL/IConsoleManager.h"
#include "Misc/App.h"

#include <limits>

// blocs de l'évaluation parallèle : −1 = automatique (au plus 4 par fil, 128 pistes au moins), 1 = un seul fil,
// n = au plus n blocs. Réglage de mesure (banc) : la trame est identique dans tous les cas.
static int32 GDropSweatEvalChunks = -1;
static FAutoConsoleVariableRef CVarDropSweatEvalChunks(TEXT("DropSweat.EvalChunks"), GDropSweatEvalChunks,
	TEXT("Blocs de l'évaluation des pistes : -1 automatique, 1 un seul fil, n au plus n blocs."));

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
	const int32 NT = Indices.Num() / 3;
	VertexNormals.SetNumZeroed(NV * 3);
	double* N = VertexNormals.GetData();
	TArray<double> FaceN, FaceW;
	FaceN.SetNumUninitialized(NT * 3);
	FaceW.SetNumUninitialized(NT * 3);
	TArray<int32> Start;
	Start.SetNumZeroed(NV + 1);
	for (int32 T = 0; T < NT; ++T)
	{
		const uint32 I0 = Indices[T * 3], I1 = Indices[T * 3 + 1], I2 = Indices[T * 3 + 2];
		++Start[I0 + 1]; ++Start[I1 + 1]; ++Start[I2 + 1];
		const FVector3f& A = Positions[I0];
		const FVector3f& B = Positions[I1];
		const FVector3f& C = Positions[I2];
		const double Ux = double(B.X) - double(A.X), Uy = double(B.Y) - double(A.Y), Uz = double(B.Z) - double(A.Z);
		const double Vx = double(C.X) - double(A.X), Vy = double(C.Y) - double(A.Y), Vz = double(C.Z) - double(A.Z);
		// produit vectoriel = normale × 2·aire
		const double Nx = Uy * Vz - Uz * Vy, Ny = Uz * Vx - Ux * Vz, Nz = Ux * Vy - Uy * Vx;
		FaceW[T * 3] = Nx; FaceW[T * 3 + 1] = Ny; FaceW[T * 3 + 2] = Nz;
		double L = Len3(Nx, Ny, Nz);
		if (L == 0) L = 1;
		FaceN[T * 3] = Nx / L; FaceN[T * 3 + 1] = Ny / L; FaceN[T * 3 + 2] = Nz / L;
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
	// normales par coin filtrées par angle de pliure (dot > 0,5, lot 7.1b piste 4 : feuille mince)
	for (int32 V = 0; V < NV; ++V) Start[V + 1] += Start[V];
	TArray<int32> List, Cur = Start;
	List.SetNumUninitialized(NT * 3);
	for (int32 T = 0; T < NT; ++T)
	{
		List[Cur[Indices[T * 3]]++] = T;
		List[Cur[Indices[T * 3 + 1]]++] = T;
		List[Cur[Indices[T * 3 + 2]]++] = T;
	}
	CornerNormals.SetNumUninitialized(NT * 9);
	double* CN = CornerNormals.GetData();
	for (int32 T = 0; T < NT; ++T)
	{
		const int32 T3 = T * 3;
		const double Fnx = FaceN[T3], Fny = FaceN[T3 + 1], Fnz = FaceN[T3 + 2];
		for (int32 K = 0; K < 3; ++K)
		{
			const uint32 V = Indices[T3 + K];
			double Sx = 0, Sy = 0, Sz = 0;
			for (int32 P = Start[V], Pe = Start[V + 1]; P < Pe; ++P)
			{
				const int32 O3 = List[P] * 3;
				if (Fnx * FaceN[O3] + Fny * FaceN[O3 + 1] + Fnz * FaceN[O3 + 2] > 0.5)
				{
					Sx += FaceW[O3]; Sy += FaceW[O3 + 1]; Sz += FaceW[O3 + 2];
				}
			}
			double L = Len3(Sx, Sy, Sz);
			if (L == 0) L = 1;
			const int64 C = int64(T3 + K) * 3;
			CN[C] = Sx / L; CN[C + 1] = Sy / L; CN[C + 2] = Sz / L;
		}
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
	const double* N = CornerNormals.GetData();
	const int64 A = int64(Tri) * 9, B = A + 3, C = A + 6;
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

FVector3d FDropSweatSpace::InverseDirection(const FVector3d& D) const
{
	double Out[3] = { 0.0, 0.0, 0.0 };
	Out[Axis.X] = D.X * Sign.X;
	Out[Axis.Y] = D.Y * Sign.Y;
	Out[Axis.Z] = D.Z * Sign.Z;
	return FVector3d(Out[0], Out[1], Out[2]);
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

void FDropSweatSkinnedSurface::PrepareConcurrentReads() const
{
	ParallelFor(TEXT("DropSweat_SkinAll"), RestP.Num(), 256, [this](int32 V) { Skin(V); });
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
	Source.SetNumZeroed(Capacity);
	AnchorTri.Init(-1, Capacity);
	AnchorUV.SetNumZeroed(Capacity);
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
	Copies = int32(File.NumCopies());
	Cursor.SetNumZeroed(File.Tracks.Num() * Copies);
	LastDir.Init(std::numeric_limits<float>::quiet_NaN(), File.Tracks.Num() * Copies * 3);

	// index par tranches d'environ une seconde : la piste J est active à l'instant Tt ∈ [0, L) pour la copie C ≥ 0 quand
	// T0 ≤ Tt + C·L < T1, soit Tt ∈ [T0 − C·L, T1 − C·L) ; chaque intervalle rogné à [0, L) marque ses tranches
	const double L = LoopTicks;
	Slices = FMath::Clamp(FMath::RoundToInt32(L / FMath::Max(1.0, TickRate)), 1, 1024);
	SliceTicks = L / Slices;
	TArray<TArray<int32>> Lists;
	Lists.SetNum(Slices);
	for (int32 J = 0; J < File.Tracks.Num(); ++J)
	{
		const double T0 = File.Tracks[J].T0, T1 = File.Tracks[J].T1;
		const int32 MaxC = FMath::Max(0, FMath::CeilToInt32(T1 / L)) + 1;
		for (int32 C = 0; C <= MaxC; ++C)
		{
			const double Lo = FMath::Max(0.0, T0 - C * L), Hi = FMath::Min(L, T1 - C * L);
			if (Hi <= Lo) continue;
			const int32 S0 = FMath::Clamp(int32(Lo / SliceTicks), 0, Slices - 1);
			const int32 S1 = FMath::Clamp(int32(Hi / SliceTicks), 0, Slices - 1);
			for (int32 S = S0; S <= S1; ++S)
			{
				// une piste par tranche, même si plusieurs copies la recouvrent
				if (Lists[S].IsEmpty() || Lists[S].Last() != J) Lists[S].Add(J);
			}
		}
	}
	SliceStart.SetNumUninitialized(Slices + 1);
	SliceStart[0] = 0;
	for (int32 S = 0; S < Slices; ++S) SliceStart[S + 1] = SliceStart[S] + Lists[S].Num();
	SliceTracks.Reserve(SliceStart[Slices]);
	for (const TArray<int32>& List : Lists) SliceTracks.Append(List);

	TrackMinRank.SetNumUninitialized(File.Tracks.Num());
	for (int32 J = 0; J < File.Tracks.Num(); ++J)
	{
		const FDropSweatTrack& T = File.Tracks[J];
		uint8 Min = 255;
		for (uint32 Ki = T.KeyStart; Ki < T.KeyStart + T.KeyCount; ++Ki) Min = FMath::Min<uint8>(Min, File.Keys[Ki].Rank);
		TrackMinRank[J] = Min;
	}
}

void FDropSweatEvaluator::ResetPlayback()
{
	WrapCount = 0;
	PrevTt = 0.0;
	bHasPrevTt = false;
	LastDir.Init(std::numeric_limits<float>::quiet_NaN(), File.Tracks.Num() * Copies * 3);
}

int32 FDropSweatEvaluator::StableCopySlot(int32 C) const
{
	const int32 M = (WrapCount - C) % Copies;
	return M < 0 ? M + Copies : M;
}

int32 FDropSweatEvaluator::Evaluate(double TauSeconds, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out,
	const double* PrevTauSeconds, const FDropSweatSpace& Space)
{
	const double L = LoopTicks, Rate = TickRate;
	double Tt = SnapTick(JsMod(TauSeconds * Rate, L));
	if (Tt < 0) Tt += L;
	if (Tt >= L) Tt -= L;
	if (bHasPrevTt)
	{
		const double D = Tt - PrevTt;
		if (D < -L * 0.5) ++WrapCount;
		else if (D > L * 0.5) --WrapCount;
	}
	PrevTt = Tt;
	bHasPrevTt = true;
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
	const int32 Cap = Out.Capacity();
	const int32 Slice = FMath::Clamp(int32(Tt / SliceTicks), 0, Slices - 1);
	const int32 First = bShortcuts ? SliceStart[Slice] : 0;
	const int32 End = bShortcuts ? SliceStart[Slice + 1] : File.Tracks.Num();
	auto TrackAt = [this](int32 Si) { return bShortcuts ? SliceTracks[Si] : Si; };

	// blocs d'au moins 128 pistes, jusqu'à quatre par fil disponible : les gouttes visibles sont inégalement réparties
	// entre les pistes, la répartition dynamique (Unbalanced) équilibre les fils
	constexpr int32 MinTracksPerChunk = 128;
	const int32 Workers = FMath::Min(16, FTaskGraphInterface::IsRunning() ? FTaskGraphInterface::Get().GetNumWorkerThreads() + 1 : 1);
	const int32 MaxChunks = GDropSweatEvalChunks > 0 ? GDropSweatEvalChunks : 4 * Workers;
	const int32 NumChunks = bParallel && FApp::ShouldUseThreadingForPerformance() ? FMath::Clamp((End - First) / MinTracksPerChunk, 1, MaxChunks) : 1;
	if (NumChunks > 1)
	{
		// chaque bloc écrit sa propre trame ; les curseurs et dernières directions sont par piste, donc disjoints
		Surface.PrepareConcurrentReads();
		if (Chunks.Num() < NumChunks) Chunks.SetNum(NumChunks);
		TArray<int32, TInlineAllocator<64>> ChunkN;
		ChunkN.SetNumZeroed(NumChunks);
		ParallelFor(TEXT("DropSweat_EvalTracks"), NumChunks, 1, [&](int32 Ci)
		{
			const int32 A = First + int32(int64(End - First) * Ci / NumChunks), B = First + int32(int64(End - First) * (Ci + 1) / NumChunks);
			// une piste donne au plus Copies gouttes : capacité suffisante par construction
			FDropSweatFrame& F = Chunks[Ci];
			const int32 Need = FMath::Min(Cap, (B - A) * Copies);
			if (F.Capacity() < Need) F.SetCapacity(Need);
			const int32 LocalCap = F.Capacity();
			int32 M = 0;
			for (int32 Si = A; Si < B && M < LocalCap; ++Si) M = EvalTrack(TrackAt(Si), Tt, Intensity, Surface, F, M, LocalCap, Space);
			ChunkN[Ci] = M;
		}, EParallelForFlags::Unbalanced);
		bool bOverflow = false;
		for (int32 Ci = 0; Ci < NumChunks; ++Ci) bOverflow |= ChunkN[Ci] >= Chunks[Ci].Capacity() && ChunkN[Ci] < Cap;
		if (!bOverflow)
		{
			// concaténation dans l'ordre des blocs, tronquée à la capacité comme le parcours sur un fil
			for (int32 Ci = 0; Ci < NumChunks && N < Cap; ++Ci)
			{
				const FDropSweatFrame& F = Chunks[Ci];
				const int32 Count = FMath::Min(ChunkN[Ci], Cap - N);
				FMemory::Memcpy(&Out.PosRadius[N], F.PosRadius.GetData(), Count * sizeof(FVector4f));
				FMemory::Memcpy(&Out.NormalStretch[N], F.NormalStretch.GetData(), Count * sizeof(FVector4f));
				FMemory::Memcpy(&Out.DirPend[N], F.DirPend.GetData(), Count * sizeof(FVector4f));
				FMemory::Memcpy(&Out.Misc[N], F.Misc.GetData(), Count * sizeof(FVector4f));
				FMemory::Memcpy(&Out.Id[N], F.Id.GetData(), Count * sizeof(uint32));
				FMemory::Memcpy(&Out.Kind[N], F.Kind.GetData(), Count * sizeof(uint8));
				FMemory::Memcpy(&Out.Time[N], F.Time.GetData(), Count * sizeof(double));
				FMemory::Memcpy(&Out.Source[N], F.Source.GetData(), Count * sizeof(int32));
				FMemory::Memcpy(&Out.AnchorTri[N], F.AnchorTri.GetData(), Count * sizeof(int32));
				FMemory::Memcpy(&Out.AnchorUV[N], F.AnchorUV.GetData(), Count * sizeof(FVector2f));
				N += Count;
			}
			return N;
		}
		// bloc plein (tranche bien plus dense que la moyenne) : reprise sur un fil. Les curseurs ne sont que des indices
		// de recherche et une dernière direction n'est écrite que là où elle n'est pas lue dans la même image : la
		// reprise donne la même trame.
	}
	for (int32 Si = First; Si < End && N < Cap; ++Si) N = EvalTrack(TrackAt(Si), Tt, Intensity, Surface, Out, N, Cap, Space);
	return N;
}

int32 FDropSweatEvaluator::EvalTrack(int32 J, double Tt, double Intensity, const IDropSweatSurface& Surface, FDropSweatFrame& Out, int32 N, int32 Cap, const FDropSweatSpace& Space)
{
	const double L = LoopTicks, Rate = TickRate;
	const TArray<FDropSweatKey>& K = File.Keys;
	const double CutTicks = CutFadeSeconds * Rate;
	double P1[3], P2[3], N1[3], N2[3];
	// rang interpolé ≥ min(rang de A, rang de B) ≥ rang minimal de la piste (exact en double) : piste éteinte
	if (bShortcuts && TrackMinRank[J] / 255.0 >= Intensity) return N;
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
			// goutte posée (plus de 90 % des gouttes) : même point aux deux clés, même résultat sans le relire
			if (A.Tri == B.Tri && A.U == B.U && A.V == B.V)
			{
				FMemory::Memcpy(P2, P1, sizeof(P1));
				FMemory::Memcpy(N2, N1, sizeof(N1));
			}
			else
			{
				Surface.Position(B.Tri, U2, V2, P2); Surface.Normal(B.Tri, U2, V2, N2);
			}
			const double X = P1[0] + (P2[0] - P1[0]) * F, Y = P1[1] + (P2[1] - P1[1]) * F, Z = P1[2] + (P2[2] - P1[2]) * F;
			double Nx = N1[0] + (N2[0] - N1[0]) * F, Ny = N1[1] + (N2[1] - N1[1]) * F, Nz = N1[2] + (N2[2] - N1[2]) * F;
			double Nl = Len3(Nx, Ny, Nz);
			if (Nl == 0) Nl = 1;
			Nx /= Nl; Ny /= Nl; Nz /= Nl;
			// une part se détache (6.4d.3) : le reliquat arrive d'un tick à l'autre, au premier instant de l'arc ; jusque-là la goutte est entière
			const double Fr = int32(B.Tick) - int32(A.Tick) == 1 && B.Radius < DripRatio * A.Radius ? 0 : F;
			double Radius = (A.Radius + (double(B.Radius) - A.Radius) * Fr) * 1e-6;
			const double Stretch = 1 + (A.Stretch + (double(B.Stretch) - A.Stretch) * F) / 64;
			const double Pend = (A.Pend + (double(B.Pend) - A.Pend) * Fr) / 255;
			const uint8 State = A.State;
			// direction : du point de la clé vers celui de la suivante, dans le plan tangent ; sinon la précédente
			// emplacement stable au raccord (lot 7.1b piste 6c)
			const int32 Source = J * Copies + StableCopySlot(C);
			const int32 Ds = Source * 3;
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
			const bool bSameTri = A.Tri == B.Tri;
			const int32 ATri = (bSameTri || F < 0.5) ? int32(A.Tri) : int32(B.Tri);
			const float AU = float(bSameTri ? (U1 + (U2 - U1) * F) : (F < 0.5 ? U1 : U2));
			const float AV = float(bSameTri ? (V1 + (V2 - V1) * F) : (F < 0.5 ? V1 : V2));
			Write(Out, N++, Space, X, Y, Z, Radius, Nx, Ny, Nz, Stretch, Dx, Dy, Dz, Pend, Fade, 0, ShapeSeed(T.Id), Asym, T.Id, 0, Tk, Source, ATri, AU, AV);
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
				1, 0, 0, 0, 1, 1, ShapeSeed(A.Id), 0, A.Id, 1, Tk, (File.Tracks.Num() + J) * Copies + StableCopySlot(C), -1, 0.f, 0.f);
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
	double Stretch, double Dx, double Dy, double Dz, double Pend, double Fade, double Falling, double Seed, double Asym, uint32 Id, uint8 Kind, double Time, int32 Source,
	int32 AnchorTri, float AnchorU, float AnchorV)
{
	Out.Source[I] = Source;
	Out.AnchorTri[I] = AnchorTri;
	Out.AnchorUV[I] = FVector2f(AnchorU, AnchorV);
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
