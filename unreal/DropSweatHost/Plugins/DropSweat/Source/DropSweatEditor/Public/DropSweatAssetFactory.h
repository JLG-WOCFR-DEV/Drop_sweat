// Import des fichiers .dsweat (PLAN §8.2) : crée un UDropSweatAsset et la texture de la carte d'humidité.
#pragma once

#include "CoreMinimal.h"
#include "Factories/Factory.h"
#include "DropSweatAssetFactory.generated.h"

class UTexture2D;
struct FDropSweatImage;

UCLASS(hidecategories = Object)
class DROPSWEATEDITOR_API UDropSweatAssetFactory : public UFactory
{
	GENERATED_BODY()

public:
	UDropSweatAssetFactory();

	virtual UObject* FactoryCreateBinary(UClass* InClass, UObject* InParent, FName InName, EObjectFlags Flags, UObject* Context,
		const TCHAR* Type, const uint8*& Buffer, const uint8* BufferEnd, FFeedbackContext* Warn) override;

	/**
	 * Texture de la carte d'humidité : RGBA8 du fichier recopié en BGRA8, TC_VectorDisplacementmap, sans sRGB, sans mip,
	 * filtrage au plus proche, bords bloqués. La ligne 0 du fichier (v = 0) est la ligne 0 de la texture.
	 */
	static UTexture2D* CreateWetTexture(UObject* Outer, FName Name, EObjectFlags Flags, const FDropSweatImage& Image);

	/** Remplit une texture existante avec la carte (mêmes réglages que CreateWetTexture). */
	static void FillWetTexture(UTexture2D* Tex, const FDropSweatImage& Image);

	/**
	 * Texture du masque d'émission (bloc MASK, R8) : G8 (TC_Grayscale), sans sRGB, sans mip, filtrage bilinéaire, bords
	 * bloqués, même orientation que la carte d'humidité.
	 */
	static UTexture2D* CreateMaskTexture(UObject* Outer, FName Name, EObjectFlags Flags, const FDropSweatImage& Image);
	static void FillMaskTexture(UTexture2D* Tex, const FDropSweatImage& Image);
};
