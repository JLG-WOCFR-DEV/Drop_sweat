// -run=DropSweatBind (lot 6.3b) : lie une boucle .dsweat à n'importe quel maillage, sans code.
//   -Dsweat=<fichier .dsweat ou asset /Game/…>   boucle ; un fichier est importé dans -Dest
//   -Mesh=/Game/…/SM_X                           maillage ; avec -Glb, chemin de destination du glTF importé
//   [-Glb=<fichier .glb>]                        glTF à importer (statique ou squelettique selon ses `skins`)
//   [-MeshType=static|skeletal]                  impose le type à l'import du glTF
//   [-Dest=/Game/…]                              dossier de la boucle importée et de la liaison (défaut : celui du maillage)
//   [-Binding=/Game/…/DSB_X]                     paquet de la liaison (défaut : DSB_<nom de la boucle> dans -Dest)
//   [-Report=<fichier.json>]                     résultat détaillé en JSON
//   ou -Crust=<fichier .glb> -Mesh=/Game/…/SK_X  croûte de boue écrite par `pnpm mud:crust` (lot 7.6f), sans boucle
// Écrit une ligne « DropSweatBind : … » (échelle, résidus, écart d'UV, ex æquo) ; code de retour 1 en cas d'échec.
#pragma once

#include "CoreMinimal.h"
#include "Commandlets/Commandlet.h"
#include "DropSweatBindCommandlet.generated.h"

UCLASS()
class DROPSWEATEDITOR_API UDropSweatBindCommandlet : public UCommandlet
{
	GENERATED_BODY()

public:
	UDropSweatBindCommandlet();
	virtual int32 Main(const FString& Params) override;
};
