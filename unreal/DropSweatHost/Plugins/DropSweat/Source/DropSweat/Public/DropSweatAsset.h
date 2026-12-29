// Boucle bakée importée d'un fichier .dsweat (PLAN §8.2). Le fichier est conservé tel quel, sans les blocs WETM et
// MASK : la carte d'humidité est portée par WetTexture, le masque d'émission par MaskTexture. Le contenu est décodé au chargement (GetFile).
#pragma once

#include "CoreMinimal.h"
#include "Engine/DataAsset.h"
#include "DropSweatFile.h"
#include "DropSweatPinch.h"
#include "Tasks/Task.h"
#include "DropSweatAsset.generated.h"

class UTexture2D;
class UAssetImportData;
namespace DropSweatFrost { struct FFrostBase; }

UCLASS(BlueprintType)
class DROPSWEAT_API UDropSweatAsset : public UDataAsset
{
	GENERATED_BODY()

public:
	/** Carte d'humidité (RGBA8 : instants R, G ; forces B, A), filtrage au plus proche, sans mip ni sRGB. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "DropSweat")
	TObjectPtr<UTexture2D> WetTexture;

	/** Masque d'émission (bloc MASK, G8, filtrage bilinéaire) ; nul si le fichier émet partout. */
	UPROPERTY(EditAnywhere, BlueprintReadOnly, Category = "DropSweat")
	TObjectPtr<UTexture2D> MaskTexture;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	float LoopDuration = 0.f;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	FString LoopKind;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 NumTracks = 0;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 NumKeys = 0;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 NumArcs = 0;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 MaxConcurrent = 0;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 ProxyVertices = 0;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 ProxyTriangles = 0;

	/** humidité moyenne sur la boucle (niveau de détail 2) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	float WetMean = 0.f;

	/** mètres par unité d'UV de la carte */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	float MetersPerUV = 0.f;

	/** étirement des UV de la carte selon U et V, en multiples de MetersPerUV, calculé au chargement : (1, 1) = UV carrées */
	UPROPERTY(VisibleAnywhere, Transient, BlueprintReadOnly, Category = "DropSweat|Fichier")
	FVector2f UVStretch = FVector2f(1.f, 1.f);

	/** durée de séchage (s), paramètre du bake */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	float DryTime = 0.f;

	/** support animé pendant le bake (étape 4.2) : clip joué, vide pour un support immobile */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	FString PoseClip;

	/** durée du clip (s) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	float PoseDuration = 0.f;

	/** lectures du clip par période de forçage (0 sans clip) */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 PoseCycles = 0;

	/** canal d'UV du maillage qui porte la carte d'humidité et le masque (étape 4.3) : 1 quand les UV de texture ne
	 *  convenaient pas et qu'un atlas dédié a été écrit dans le second canal ; le composant règle DropSweat_UVChannel */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "DropSweat|Fichier")
	int32 UVChannel = 0;

#if WITH_EDITORONLY_DATA
	UPROPERTY(VisibleAnywhere, Instanced, Category = "ImportSettings")
	TObjectPtr<UAssetImportData> AssetImportData;
#endif

	/** Remplace le contenu par un fichier .dsweat (de préférence sans WETM). Faux et message si invalide. */
	bool SetFileData(TArray<uint8>&& Bytes, FString& OutError);

	/** Contenu décodé (vide si le fichier est invalide). */
	const FDropSweatFile& GetFile() const { return *Decoded; }
	/**
	 * Même contenu, partagé et immuable : SetFileData (réimport) en pose un autre au lieu de le modifier. Le pointeur
	 * identifie donc le contenu, et un évaluateur ou une tâche de fond garde le sien jusqu'au bout.
	 */
	TSharedRef<const FDropSweatFile, ESPMode::ThreadSafe> GetSharedFile() const { return Decoded; }
	bool IsValidFile() const { return bDecoded; }
	TConstArrayView<uint8> GetFileData() const { return FileData; }

	/**
	 * Base géométrique de givre partagée entre toutes les instances de cet asset (calculée une seule fois, sûre en tâche
	 * de fond) (6.1c). `File` : contenu que l'appelant tient (GetSharedFile) ; un contenu remplacé entre-temps a sa
	 * propre base, hors du cache.
	 */
	TSharedPtr<const DropSweatFrost::FFrostBase, ESPMode::ThreadSafe> GetOrBuildFrostBase(const TSharedRef<const FDropSweatFile, ESPMode::ThreadSafe>& File) const;

	/** Liens entre chutes et gouttes du contenu décodé (col, lot 6.4d.3) : calculés en tâche de fond dès le chargement, partagés. Fichier valide seulement. */
	TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe> GetPinchLinks() const { return PinchLinks.GetResult(); }

	virtual void Serialize(FArchive& Ar) override;
	virtual void PostLoad() override;
	virtual void PostInitProperties() override;
#if WITH_EDITOR
	virtual void GetAssetRegistryTags(FAssetRegistryTagsContext Context) const override;
#endif

private:
	bool DecodeFileData(FString& OutError);

	TArray<uint8> FileData;
	TSharedRef<const FDropSweatFile, ESPMode::ThreadSafe> Decoded = MakeShared<FDropSweatFile, ESPMode::ThreadSafe>();
	bool bDecoded = false;
	mutable UE::Tasks::TTask<TSharedRef<const FDropSweatPinchLinks, ESPMode::ThreadSafe>> PinchLinks;
	mutable FCriticalSection FrostBaseMutex;
	mutable TSharedPtr<const DropSweatFrost::FFrostBase, ESPMode::ThreadSafe> FrostBaseCache;
	/** contenu dont FrostBaseCache est la base (écrits et lus sous FrostBaseMutex) */
	mutable TSharedPtr<const FDropSweatFile, ESPMode::ThreadSafe> FrostBaseFile;
};
