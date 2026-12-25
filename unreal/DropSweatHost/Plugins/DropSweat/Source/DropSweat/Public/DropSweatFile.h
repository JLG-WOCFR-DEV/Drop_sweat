// Fichier .dsweat, version 1 (contrat : docs/FORMAT.md ; référence : packages/format/src/dsweat.ts).
// Décodage pur, sans dépendance au rendu : utilisable en jeu, en éditeur et dans les tests.
#pragma once

#include "CoreMinimal.h"

namespace DropSweat
{
	constexpr uint32 FormatVersion = 1;

	// drapeaux de piste (TRKS.flags)
	constexpr uint16 TrackCut = 1;
	constexpr uint16 TrackFromArc = 2;
	constexpr uint16 TrackLooped = 4;
	constexpr uint16 TrackFadeIn = 8;

	// drapeaux d'arc (ARCS.flags)
	constexpr uint8 ArcLanded = 1;
	constexpr uint32 NoTri = 0xFFFFFFFFu;

	/** emplacements de copie au plus par fichier, (pistes + arcs) × copies simultanées (MAX_COPY_SLOTS de dsweat.ts) */
	constexpr int64 MaxCopySlots = int64(1) << 24;
}

/** Piste (TRKS, 24 octets). */
struct FDropSweatTrack
{
	uint32 T0 = 0;
	uint32 T1 = 0;
	uint32 KeyStart = 0;
	uint32 KeyCount = 0;
	uint32 Id = 0;
	uint16 Flags = 0;
	uint8 Rank0 = 0;
	uint8 Reserved = 0;
};

/** Clé (KEYS, 16 octets), valeurs quantifiées telles que stockées. */
struct FDropSweatKey
{
	uint16 Tick = 0;
	uint16 Radius = 0;
	uint32 Tri = 0;
	uint16 U = 0;
	uint16 V = 0;
	uint8 Stretch = 0;
	uint8 State = 0;
	uint8 Rank = 0;
	uint8 Pend = 0;
};

/** Goutte en chute (ARCS, 68 octets). */
struct FDropSweatArc
{
	uint32 T0 = 0;
	uint32 Duration = 0;
	uint32 Tri = 0;
	float U = 0.f;
	float V = 0.f;
	FVector3f Offset = FVector3f::ZeroVector;
	FVector3f V0 = FVector3f::ZeroVector;
	FVector3f G = FVector3f::ZeroVector;
	uint16 Radius = 0;
	uint8 Rank = 0;
	uint8 Flags = 0;
	uint32 Id = 0;
	uint32 LandTri = DropSweat::NoTri;
};

/** Image d'un bloc WETM (RGBA8) ou MASK (R8), lignes de bas en haut (v croissant). */
struct FDropSweatImage
{
	int32 Width = 0;
	int32 Height = 0;
	TArray<uint8> Data;

	bool IsValid() const { return Width > 0 && Height > 0; }
};

/** Champs de META utiles au lecteur (le JSON complet reste dans FDropSweatFile::MetaJson). */
struct FDropSweatMeta
{
	int32 Format = 0;
	double TickRate = 120.0;
	double LoopDuration = 0.0;
	int32 LoopTicks = 0;
	int32 ForcingPeriod = 0;
	double KeyRate = 0.0;
	FString LoopKind;
	int32 Periods = 0;
	int32 Stitched = 0;
	int32 Looped = 0;
	int32 Cycle = 1;
	int32 CountTracks = 0;
	int32 CountKeys = 0;
	int32 CountArcs = 0;
	int32 MaxConcurrent = 0;
	int32 MeshVerts = 0;
	int32 MeshTris = 0;
	FVector3f BBoxMin = FVector3f::ZeroVector;
	FVector3f BBoxMax = FVector3f::ZeroVector;
	uint32 MeshHash = 0;
	double WetMean = 0.0;
	double MetersPerUV = 0.0;
	/** params.contactAngle (degrés) et params.dryTime (s), lus par le rendu */
	double ContactAngle = 70.0;
	double DryTime = 6.0;
	/**
	 * support animé pendant le bake (étape 4.2, META.pose) : clip joué PoseCycles fois par période de forçage ;
	 * instant du clip = frac(τ · TickRate / ForcingPeriod · PoseCycles) · PoseDuration. PoseCycles = 0 sans clip.
	 */
	FString PoseClip;
	double PoseDuration = 0.0;
	int32 PoseCycles = 0;
	/** canal d'UV du maillage qui porte PXUV, WETM et MASK (étape 4.3, META.uvChannel) : 1 = atlas dédié aux traînées */
	int32 UVChannel = 0;
};

/** Contenu décodé d'un fichier .dsweat. */
struct DROPSWEAT_API FDropSweatFile
{
	uint32 Version = 0;
	FString MetaJson;
	FDropSweatMeta Meta;
	/** proxy : positions (m, repère local de repos), indices, UV par coin (facultatif) */
	TArray<FVector3f> Positions;
	TArray<uint32> Indices;
	TArray<FVector2f> CornerUV;
	TArray<FDropSweatTrack> Tracks;
	TArray<FDropSweatKey> Keys;
	TArray<FDropSweatArc> Arcs;
	FDropSweatImage WetMap;
	FDropSweatImage Mask;

	int32 NumVerts() const { return Positions.Num(); }
	int32 NumTris() const { return Indices.Num() / 3; }
	/** copies simultanées possibles d'une même source : partie entière de la plus longue vie / boucle, + 2 (copiesOf) */
	int64 NumCopies() const;
	/** étirement des UV selon U et V, en multiples de Meta.MetersPerUV ; (1, 1) si les UV sont
	 *  carrées ou absentes ; même calcul que uvStretchOf (packages/bake/src/uvChoice.ts) */
	FVector2d UVStretch() const;

	/** Décode et valide (mêmes contrôles que validateDsweat et parseMeta, docs/FORMAT.md). Faux et message en cas d'erreur. */
	static bool Decode(TConstArrayView<uint8> Bytes, FDropSweatFile& Out, FString& OutError);

	/** Analyse les champs de META utiles au lecteur. */
	static bool ParseMeta(const FString& Json, FDropSweatMeta& Out, FString& OutError);

	/**
	 * Recopie le fichier sans le bloc `Code` (par exemple "WETM", porté par une texture dans Unreal).
	 * Faux si l'en-tête ou la suite des blocs est invalide.
	 */
	static bool StripBlock(TConstArrayView<uint8> Bytes, const ANSICHAR* Code, TArray<uint8>& Out);
};
