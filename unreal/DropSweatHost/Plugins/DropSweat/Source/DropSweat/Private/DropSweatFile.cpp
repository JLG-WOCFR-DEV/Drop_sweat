#include "DropSweatFile.h"

#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

namespace
{
	constexpr int32 TrackSize = 24;
	constexpr int32 KeySize = 16;
	constexpr int32 ArcSize = 68;

	// Lecture petit-boutiste sans contrainte d'alignement.
	struct FReader
	{
		const uint8* P;
		uint32 U32(int64 O) const { return uint32(P[O]) | (uint32(P[O + 1]) << 8) | (uint32(P[O + 2]) << 16) | (uint32(P[O + 3]) << 24); }
		uint16 U16(int64 O) const { return uint16(P[O] | (P[O + 1] << 8)); }
		uint8 U8(int64 O) const { return P[O]; }
		float F32(int64 O) const
		{
			const uint32 Bits = U32(O);
			float F;
			FMemory::Memcpy(&F, &Bits, 4);
			return F;
		}
	};

	struct FBlockRef
	{
		int64 Offset = -1;
		int64 Length = 0;
		bool IsSet() const { return Offset >= 0; }
	};

	FString CodeOf(const uint8* P)
	{
		return FString::Printf(TEXT("%c%c%c%c"), ANSICHAR(P[0]), ANSICHAR(P[1]), ANSICHAR(P[2]), ANSICHAR(P[3]));
	}

	bool Fail(FString& OutError, const FString& Msg)
	{
		OutError = Msg;
		return false;
	}

	bool ReadImage(const FReader& R, const FBlockRef& B, int32 Channels, const TCHAR* Code, FDropSweatImage& Out, FString& OutError)
	{
		if (!B.IsSet()) return true;
		if (B.Length < 8) return Fail(OutError, FString::Printf(TEXT("bloc %s tronqué"), Code));
		const uint32 W = R.U32(B.Offset), H = R.U32(B.Offset + 4);
		if (W > 16384 || H > 16384 || B.Length != 8 + int64(W) * H * Channels)
		{
			return Fail(OutError, FString::Printf(TEXT("bloc %s : taille incohérente"), Code));
		}
		Out.Width = int32(W);
		Out.Height = int32(H);
		Out.Data.SetNumUninitialized(int32(B.Length - 8));
		FMemory::Memcpy(Out.Data.GetData(), R.P + B.Offset + 8, B.Length - 8);
		return true;
	}

	bool Validate(const FDropSweatFile& F, FString& OutError)
	{
		const uint32 NVerts = uint32(F.NumVerts()), NTris = uint32(F.NumTris());
		// ContainsNaN de FVector : vrai pour NaN et pour l'infini
		for (const FVector3f& P : F.Positions)
		{
			if (P.ContainsNaN()) return Fail(OutError, TEXT("PXPS : nombre non fini"));
		}
		for (const FVector2f& P : F.CornerUV)
		{
			if (P.ContainsNaN()) return Fail(OutError, TEXT("PXUV : nombre non fini"));
		}
		for (int32 I = 0; I < F.Indices.Num(); ++I)
		{
			if (F.Indices[I] >= NVerts) return Fail(OutError, FString::Printf(TEXT("indice %d hors bornes"), I));
		}
		if (F.CornerUV.Num() && F.CornerUV.Num() != int32(NTris) * 3) return Fail(OutError, TEXT("PXUV : taille incohérente avec PXIX"));
		const int32 NKeys = F.Keys.Num();
		for (int32 I = 0; I < F.Tracks.Num(); ++I)
		{
			const FDropSweatTrack& T = F.Tracks[I];
			if (T.KeyCount < 1 || uint64(T.KeyStart) + T.KeyCount > uint64(NKeys)) return Fail(OutError, FString::Printf(TEXT("piste %d : clés hors bornes"), I));
			if (T.T1 <= T.T0) return Fail(OutError, FString::Printf(TEXT("piste %d : t1 ≤ t0"), I));
			if (T.T1 - T.T0 > 65535) return Fail(OutError, FString::Printf(TEXT("piste %d : plus de 65 535 ticks"), I));
			const uint32 K0 = T.KeyStart, K1 = K0 + T.KeyCount;
			if (F.Keys[K0].Tick != 0) return Fail(OutError, FString::Printf(TEXT("piste %d : première clé hors de t0"), I));
			for (uint32 K = K0 + 1; K < K1; ++K)
			{
				if (F.Keys[K].Tick <= F.Keys[K - 1].Tick) return Fail(OutError, FString::Printf(TEXT("piste %d : clés non croissantes"), I));
			}
			if (uint64(T.T0) + F.Keys[K1 - 1].Tick >= T.T1) return Fail(OutError, FString::Printf(TEXT("piste %d : clé après t1"), I));
		}
		for (int32 I = 0; I < NKeys; ++I)
		{
			if (F.Keys[I].Tri >= NTris) return Fail(OutError, FString::Printf(TEXT("clé %d : triangle hors bornes"), I));
		}
		for (int32 I = 0; I < F.Arcs.Num(); ++I)
		{
			const FDropSweatArc& A = F.Arcs[I];
			if (A.Tri >= NTris) return Fail(OutError, FString::Printf(TEXT("arc %d : triangle hors bornes"), I));
			if (A.Duration < 1) return Fail(OutError, FString::Printf(TEXT("arc %d : durée nulle"), I));
			const bool bBad = (A.Flags & DropSweat::ArcLanded) ? A.LandTri >= NTris : A.LandTri != DropSweat::NoTri;
			if (bBad) return Fail(OutError, FString::Printf(TEXT("arc %d : triangle d'atterrissage incohérent"), I));
			if (!FMath::IsFinite(A.U) || !FMath::IsFinite(A.V) || A.Offset.ContainsNaN() || A.V0.ContainsNaN() || A.G.ContainsNaN())
			{
				return Fail(OutError, FString::Printf(TEXT("arc %d : nombre non fini"), I));
			}
		}
		return true;
	}

	/**
	 * Durée de boucle et naissances (parseMeta de dsweat.ts) : t0 ≥ loopTicks ferait lire et écrire hors des curseurs
	 * de l'évaluateur, une vie démesurée devant la boucle déborderait leur nombre.
	 */
	bool ValidateLoop(const FDropSweatFile& F, FString& OutError)
	{
		const uint32 L = uint32(F.Meta.LoopTicks);
		for (int32 I = 0; I < F.Tracks.Num(); ++I)
		{
			if (F.Tracks[I].T0 >= L) return Fail(OutError, FString::Printf(TEXT("piste %d : t0 ≥ loopTicks"), I));
		}
		for (int32 I = 0; I < F.Arcs.Num(); ++I)
		{
			if (F.Arcs[I].T0 >= L) return Fail(OutError, FString::Printf(TEXT("arc %d : t0 ≥ loopTicks"), I));
		}
		if ((int64(F.Tracks.Num()) + F.Arcs.Num()) * F.NumCopies() > DropSweat::MaxCopySlots)
		{
			return Fail(OutError, TEXT("trop de copies simultanées pour la durée de boucle"));
		}
		return true;
	}

	/** Parcourt les blocs ; Visit(code, offset des données, longueur) pour chacun. Faux si la structure est invalide. */
	template <typename FVisit>
	bool WalkBlocks(TConstArrayView<uint8> Bytes, FString& OutError, FVisit&& Visit)
	{
		const int64 N = Bytes.Num();
		if (N < 12) return Fail(OutError, TEXT("fichier tronqué (en-tête)"));
		const FReader R{ Bytes.GetData() };
		if (FMemory::Memcmp(Bytes.GetData(), "DSWT", 4) != 0) return Fail(OutError, TEXT("signature DSWT absente"));
		const uint32 Version = R.U32(4);
		if (Version < 1 || Version > DropSweat::FormatVersion)
		{
			return Fail(OutError, FString::Printf(TEXT("version %u non prise en charge (de 1 à %u)"), Version, DropSweat::FormatVersion));
		}
		const uint32 NBlocks = R.U32(8);
		int64 O = 12;
		for (uint32 B = 0; B < NBlocks; ++B)
		{
			if (O + 8 > N) return Fail(OutError, TEXT("fichier tronqué (en-tête de bloc)"));
			const int64 Len = R.U32(O + 4), Start = O + 8, Padded = (Len + 3) & ~int64(3);
			if (Start + Padded > N) return Fail(OutError, FString::Printf(TEXT("fichier tronqué (bloc %s)"), *CodeOf(R.P + O)));
			if (!Visit(R.P + O, Start, Len)) return false;
			O = Start + Padded;
		}
		if (O != N) return Fail(OutError, TEXT("octets en trop après le dernier bloc"));
		return true;
	}
}

FVector2d FDropSweatFile::UVStretch() const
{
	const FVector2d One(1.0, 1.0);
	if (CornerUV.Num() != Indices.Num() || !(Meta.MetersPerUV > 0)) return One;
	// médianes pondérées par l'aire : histogrammes en log2, 64 classes par octave, de 2^-20 à 2^20 m
	constexpr int32 Bins = 2560;
	TArray<double> Hu, Hv;
	Hu.SetNumZeroed(Bins);
	Hv.SetNumZeroed(Bins);
	auto Bin = [](double X) { return FMath::Clamp(FMath::FloorToInt32((FMath::Log2(X) + 20.0) * 64.0), 0, Bins - 1); };
	double Total = 0;
	for (int32 I = 0; I + 2 < Indices.Num(); I += 3)
	{
		const FVector3d P0(Positions[Indices[I]]), A = FVector3d(Positions[Indices[I + 1]]) - P0, B = FVector3d(Positions[Indices[I + 2]]) - P0;
		const FVector2d T0(CornerUV[I]), U = FVector2d(CornerUV[I + 1]) - T0, V = FVector2d(CornerUV[I + 2]) - T0;
		const double Area = FVector3d::CrossProduct(A, B).Size(), Det = FMath::Abs(U.X * V.Y - U.Y * V.X);
		if (!(Area > 0 && Det > 0)) continue;
		// dérivées de la position selon U et V
		Hu[Bin((A * V.Y - B * U.Y).Size() / Det)] += Area;
		Hv[Bin((B * U.X - A * V.X).Size() / Det)] += Area;
		Total += Area;
	}
	if (!(Total > 0)) return One;
	auto Median = [Total](const TArray<double>& H)
	{
		int32 K = 0;
		for (double Sum = H[0]; Sum < Total / 2 && K < Bins - 1; Sum += H[++K]) {}
		return FMath::Pow(2.0, (K + 0.5) / 64.0 - 20.0);
	};
	const double Mu = Median(Hu), Mv = Median(Hv);
	return FMath::Abs(Mv / Mu - 1.0) > 0.1 ? FVector2d(Mu, Mv) / Meta.MetersPerUV : One;
}

bool FDropSweatFile::Decode(TConstArrayView<uint8> Bytes, FDropSweatFile& Out, FString& OutError)
{
	Out = FDropSweatFile();
	TMap<FString, FBlockRef> Found;
	bool bDuplicate = false;
	const bool bOk = WalkBlocks(Bytes, OutError, [&](const uint8* Code, int64 Start, int64 Len)
	{
		const FString C = CodeOf(Code);
		if (Found.Contains(C))
		{
			OutError = FString::Printf(TEXT("bloc %s en double"), *C);
			bDuplicate = true;
			return false;
		}
		Found.Add(C, FBlockRef{ Start, Len });
		return true;
	});
	if (!bOk || bDuplicate) return false;

	const FReader R{ Bytes.GetData() };
	Out.Version = R.U32(4);
	auto Need = [&](const TCHAR* C, FBlockRef& B)
	{
		const FBlockRef* P = Found.Find(C);
		if (!P) return Fail(OutError, FString::Printf(TEXT("bloc %s manquant"), C));
		B = *P;
		return true;
	};
	auto Multiple = [&](const TCHAR* C, int64 Len, int64 K, int32& Count)
	{
		if (Len % K != 0) return Fail(OutError, FString::Printf(TEXT("bloc %s : longueur %lld non multiple de %lld"), C, Len, K));
		Count = int32(Len / K);
		return true;
	};

	FBlockRef M, PS, IX, TB, KB, AB;
	if (!Need(TEXT("META"), M) || !Need(TEXT("PXPS"), PS) || !Need(TEXT("PXIX"), IX) || !Need(TEXT("TRKS"), TB) || !Need(TEXT("KEYS"), KB) || !Need(TEXT("ARCS"), AB))
	{
		return false;
	}

	{
		const FUTF8ToTCHAR Conv(reinterpret_cast<const ANSICHAR*>(R.P + M.Offset), int32(M.Length));
		Out.MetaJson = FString(Conv.Length(), Conv.Get());
	}

	int32 NV = 0, NT = 0, Count = 0;
	if (!Multiple(TEXT("PXPS"), PS.Length, 12, NV)) return false;
	Out.Positions.SetNumUninitialized(NV);
	for (int32 I = 0; I < NV; ++I)
	{
		const int64 O = PS.Offset + int64(I) * 12;
		Out.Positions[I] = FVector3f(R.F32(O), R.F32(O + 4), R.F32(O + 8));
	}
	if (!Multiple(TEXT("PXIX"), IX.Length, 12, NT)) return false;
	Out.Indices.SetNumUninitialized(NT * 3);
	for (int32 I = 0; I < NT * 3; ++I) Out.Indices[I] = R.U32(IX.Offset + int64(I) * 4);
	if (const FBlockRef* UV = Found.Find(TEXT("PXUV")))
	{
		if (!Multiple(TEXT("PXUV"), UV->Length, 8, Count)) return false;
		Out.CornerUV.SetNumUninitialized(Count);
		for (int32 I = 0; I < Count; ++I) Out.CornerUV[I] = FVector2f(R.F32(UV->Offset + int64(I) * 8), R.F32(UV->Offset + int64(I) * 8 + 4));
	}

	if (!Multiple(TEXT("TRKS"), TB.Length, TrackSize, Count)) return false;
	Out.Tracks.SetNum(Count);
	for (int32 I = 0; I < Count; ++I)
	{
		const int64 P = TB.Offset + int64(I) * TrackSize;
		FDropSweatTrack& T = Out.Tracks[I];
		T.T0 = R.U32(P); T.T1 = R.U32(P + 4); T.KeyStart = R.U32(P + 8); T.KeyCount = R.U32(P + 12); T.Id = R.U32(P + 16);
		T.Flags = R.U16(P + 20); T.Rank0 = R.U8(P + 22); T.Reserved = R.U8(P + 23);
	}
	if (!Multiple(TEXT("KEYS"), KB.Length, KeySize, Count)) return false;
	Out.Keys.SetNum(Count);
	for (int32 I = 0; I < Count; ++I)
	{
		const int64 P = KB.Offset + int64(I) * KeySize;
		FDropSweatKey& K = Out.Keys[I];
		K.Tick = R.U16(P); K.Radius = R.U16(P + 2); K.Tri = R.U32(P + 4); K.U = R.U16(P + 8); K.V = R.U16(P + 10);
		K.Stretch = R.U8(P + 12); K.State = R.U8(P + 13); K.Rank = R.U8(P + 14); K.Pend = R.U8(P + 15);
	}
	if (!Multiple(TEXT("ARCS"), AB.Length, ArcSize, Count)) return false;
	Out.Arcs.SetNum(Count);
	for (int32 I = 0; I < Count; ++I)
	{
		const int64 P = AB.Offset + int64(I) * ArcSize;
		FDropSweatArc& A = Out.Arcs[I];
		A.T0 = R.U32(P); A.Duration = R.U32(P + 4); A.Tri = R.U32(P + 8); A.U = R.F32(P + 12); A.V = R.F32(P + 16);
		A.Offset = FVector3f(R.F32(P + 20), R.F32(P + 24), R.F32(P + 28));
		A.V0 = FVector3f(R.F32(P + 32), R.F32(P + 36), R.F32(P + 40));
		A.G = FVector3f(R.F32(P + 44), R.F32(P + 48), R.F32(P + 52));
		A.Radius = R.U16(P + 56); A.Rank = R.U8(P + 58); A.Flags = R.U8(P + 59); A.Id = R.U32(P + 60); A.LandTri = R.U32(P + 64);
	}

	FBlockRef None;
	const FBlockRef* WB = Found.Find(TEXT("WETM"));
	const FBlockRef* MB = Found.Find(TEXT("MASK"));
	if (!ReadImage(R, WB ? *WB : None, 4, TEXT("WETM"), Out.WetMap, OutError)) return false;
	if (!ReadImage(R, MB ? *MB : None, 1, TEXT("MASK"), Out.Mask, OutError)) return false;

	return Validate(Out, OutError) && ParseMeta(Out.MetaJson, Out.Meta, OutError) && ValidateLoop(Out, OutError);
}

int64 FDropSweatFile::NumCopies() const
{
	int64 Span = 1;
	for (const FDropSweatTrack& T : Tracks) Span = FMath::Max<int64>(Span, int64(T.T1) - T.T0);
	for (const FDropSweatArc& A : Arcs) Span = FMath::Max<int64>(Span, A.Duration);
	return Span / FMath::Max(1, Meta.LoopTicks) + 2;
}

bool FDropSweatFile::ParseMeta(const FString& Json, FDropSweatMeta& Out, FString& OutError)
{
	TSharedPtr<FJsonObject> Root;
	if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Json), Root) || !Root.IsValid())
	{
		return Fail(OutError, TEXT("META : JSON invalide"));
	}
	Out = FDropSweatMeta();
	auto Num = [](const TSharedPtr<FJsonObject>& O, const TCHAR* Name, double Default)
	{
		double V = Default;
		if (O.IsValid()) O->TryGetNumberField(Name, V);
		return V;
	};
	auto Obj = [](const TSharedPtr<FJsonObject>& O, const TCHAR* Name)
	{
		const TSharedPtr<FJsonObject>* P = nullptr;
		return O.IsValid() && O->TryGetObjectField(Name, P) && P ? *P : TSharedPtr<FJsonObject>();
	};
	auto Vec = [](const TSharedPtr<FJsonObject>& O, const TCHAR* Name)
	{
		const TArray<TSharedPtr<FJsonValue>>* A = nullptr;
		if (!O.IsValid() || !O->TryGetArrayField(Name, A) || !A || A->Num() != 3) return FVector3f::ZeroVector;
		return FVector3f(float((*A)[0]->AsNumber()), float((*A)[1]->AsNumber()), float((*A)[2]->AsNumber()));
	};

	Out.Format = int32(Num(Root, TEXT("format"), 0));
	// absents, non finis, nuls ou négatifs : refusés avant toute conversion en entier
	Out.TickRate = Num(Root, TEXT("tickRate"), 0);
	Out.LoopDuration = Num(Root, TEXT("loopDuration"), 0);
	const double LoopTicks = Num(Root, TEXT("loopTicks"), 0);
	for (const TPair<const TCHAR*, double>& P : { TPair<const TCHAR*, double>(TEXT("tickRate"), Out.TickRate),
		TPair<const TCHAR*, double>(TEXT("loopDuration"), Out.LoopDuration), TPair<const TCHAR*, double>(TEXT("loopTicks"), LoopTicks) })
	{
		if (!FMath::IsFinite(P.Value) || !(P.Value > 0)) return Fail(OutError, FString::Printf(TEXT("META : %s doit être un nombre positif"), P.Key));
	}
	if (LoopTicks != FMath::FloorToDouble(LoopTicks) || LoopTicks > double(MAX_int32)) return Fail(OutError, TEXT("META : loopTicks doit être entier"));
	Out.LoopTicks = int32(LoopTicks);
	Out.ForcingPeriod = int32(Num(Root, TEXT("forcingPeriod"), Out.LoopTicks));
	Out.KeyRate = Num(Root, TEXT("keyRate"), 0);
	Out.WetMean = Num(Root, TEXT("wetMean"), 0);
	Out.MetersPerUV = Num(Root, TEXT("metersPerUV"), 0);
	Out.UVChannel = int32(Num(Root, TEXT("uvChannel"), 0));
	if (Out.UVChannel != 0 && Out.UVChannel != 1) return Fail(OutError, FString::Printf(TEXT("META : uvChannel %d (0 ou 1 attendu)"), Out.UVChannel));

	const TSharedPtr<FJsonObject> Loop = Obj(Root, TEXT("loop"));
	if (Loop.IsValid()) Loop->TryGetStringField(TEXT("kind"), Out.LoopKind);
	Out.Periods = int32(Num(Loop, TEXT("periods"), 0));
	Out.Stitched = int32(Num(Loop, TEXT("stitched"), 0));
	Out.Looped = int32(Num(Loop, TEXT("looped"), 0));
	Out.Cycle = int32(Num(Loop, TEXT("cycle"), 1));

	const TSharedPtr<FJsonObject> Counts = Obj(Root, TEXT("counts"));
	Out.CountTracks = int32(Num(Counts, TEXT("tracks"), 0));
	Out.CountKeys = int32(Num(Counts, TEXT("keys"), 0));
	Out.CountArcs = int32(Num(Counts, TEXT("arcs"), 0));
	Out.MaxConcurrent = int32(Num(Counts, TEXT("maxConcurrent"), 0));

	const TSharedPtr<FJsonObject> Mesh = Obj(Root, TEXT("mesh"));
	Out.MeshVerts = int32(Num(Mesh, TEXT("nVerts"), 0));
	Out.MeshTris = int32(Num(Mesh, TEXT("nTris"), 0));
	Out.BBoxMin = Vec(Mesh, TEXT("bboxMin"));
	Out.BBoxMax = Vec(Mesh, TEXT("bboxMax"));
	Out.MeshHash = uint32(int64(Num(Mesh, TEXT("hash"), 0)));

	const TSharedPtr<FJsonObject> Params = Obj(Root, TEXT("params"));
	Out.ContactAngle = Num(Params, TEXT("contactAngle"), Out.ContactAngle);
	Out.DryTime = Num(Params, TEXT("dryTime"), Out.DryTime);

	const TSharedPtr<FJsonObject> Pose = Obj(Root, TEXT("pose"));
	if (Pose.IsValid())
	{
		Pose->TryGetStringField(TEXT("clip"), Out.PoseClip);
		Out.PoseDuration = Num(Pose, TEXT("duration"), 0);
		Out.PoseCycles = int32(Num(Pose, TEXT("cycles"), 0));
		if (!(Out.PoseDuration > 0) || Out.PoseCycles < 1) { Out.PoseDuration = 0; Out.PoseCycles = 0; }
	}

	return true;
}

bool FDropSweatFile::StripBlock(TConstArrayView<uint8> Bytes, const ANSICHAR* Code, TArray<uint8>& Out)
{
	Out.Reset();
	FString Error;
	if (Bytes.Num() < 12) return false;
	Out.Append(Bytes.GetData(), 12);
	uint32 Kept = 0;
	const bool bOk = WalkBlocks(Bytes, Error, [&](const uint8* Header, int64 Start, int64 Len)
	{
		if (FMemory::Memcmp(Header, Code, 4) == 0) return true;
		const int64 Padded = (Len + 3) & ~int64(3);
		Out.Append(Header, int32(8 + Padded));
		++Kept;
		return true;
	});
	if (!bOk)
	{
		Out.Reset();
		return false;
	}
	FMemory::Memcpy(Out.GetData() + 8, &Kept, 4); // petit-boutiste (toutes les plateformes visées)
	return true;
}
