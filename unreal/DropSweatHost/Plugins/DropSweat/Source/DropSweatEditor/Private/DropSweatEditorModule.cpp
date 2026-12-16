// Module éditeur : action « Lier à un maillage… » du Content Browser sur les assets DropSweat (lot 6.3b).
#include "ContentBrowserMenuContexts.h"
#include "ContentBrowserModule.h"
#include "DropSweatAsset.h"
#include "DropSweatBinding.h"
#include "DropSweatBindTools.h"
#include "DropSweatEditorMenu.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "IContentBrowserSingleton.h"
#include "Misc/MessageDialog.h"
#include "Misc/PackageName.h"
#include "Misc/ScopedSlowTask.h"
#include "Modules/ModuleManager.h"
#include "ToolMenus.h"

#define LOCTEXT_NAMESPACE "DropSweatEditor"

namespace
{
	/** Choisit un maillage dans une fenêtre modale, construit la liaison à côté de la boucle, affiche le résultat. */
	void BindSelectedToMesh(const FToolMenuContext& InContext)
	{
		const UContentBrowserAssetContextMenuContext* Context = UContentBrowserAssetContextMenuContext::FindContextWithAssets(InContext);
		if (!Context) return;
		const TArray<UDropSweatAsset*> Assets = Context->LoadSelectedObjects<UDropSweatAsset>();
		if (Assets.Num() != 1 || !Assets[0]) return;
		UDropSweatAsset* Asset = Assets[0];

		FOpenAssetDialogConfig Config;
		Config.DialogTitleOverride = FText::Format(LOCTEXT("PickMesh", "Maillage du bake de {0}"), FText::FromString(Asset->GetName()));
		Config.AssetClassNames = { UStaticMesh::StaticClass()->GetClassPathName(), USkeletalMesh::StaticClass()->GetClassPathName() };
		Config.DefaultPath = FPackageName::GetLongPackagePath(Asset->GetOutermost()->GetName());
		Config.bAllowMultipleSelection = false;
		IContentBrowserSingleton& Browser = FModuleManager::LoadModuleChecked<FContentBrowserModule>("ContentBrowser").Get();
		const TArray<FAssetData> Picked = Browser.CreateModalOpenAssetDialog(Config);
		if (Picked.Num() != 1) return;
		UObject* Mesh = Picked[0].GetAsset();

		DropSweatBind::FBindResult Result;
		bool bOk = false;
		{
			FScopedSlowTask Task(1.f, LOCTEXT("Binding", "Recherche du repère et liaison…"));
			Task.MakeDialog();
			Task.EnterProgressFrame();
			bOk = DropSweatBind::BindAndSave(Asset, Mesh, DropSweatBind::DefaultBindingPackage(Asset), Result);
		}
		const FText Title = LOCTEXT("BindTitle", "DropSweat : liaison");
		if (!bOk)
		{
			FMessageDialog::Open(EAppMsgCategory::Error, EAppMsgType::Ok, FText::Format(LOCTEXT("BindFailed", "Liaison refusée.\n\n{0}"), FText::FromString(Result.Error)), Title);
			return;
		}
		FMessageDialog::Open(EAppMsgType::Ok, FText::Format(LOCTEXT("BindDone", "Liaison enregistrée.\n\n{0}\n\nPoser un composant DropSweat sur le maillage et lui donner cette liaison."),
			FText::FromString(Result.Summary)), Title);
		Browser.SyncBrowserToAssets(TArray<UObject*>{ Result.Binding });
	}
}

void DropSweatEditorMenu::AddBindEntry(FToolMenuSection& InSection)
{
	const UContentBrowserAssetContextMenuContext* Context = InSection.FindContext<UContentBrowserAssetContextMenuContext>();
	if (!Context || Context->SelectedAssets.Num() != 1) return;
	FToolUIAction Action;
	Action.ExecuteAction = FToolMenuExecuteAction::CreateStatic(&BindSelectedToMesh);
	InSection.AddMenuEntry(BindEntryName, LOCTEXT("BindToMesh", "Lier à un maillage…"),
		LOCTEXT("BindToMeshTip", "Cherche la conversion de repère entre le proxy de la boucle et le maillage choisi, puis enregistre la liaison (DSB_…) à côté de la boucle."),
		FSlateIcon(), Action);
}

class FDropSweatEditorModule : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		if (IsRunningCommandlet()) return;
		UToolMenus::RegisterStartupCallback(FSimpleMulticastDelegate::FDelegate::CreateRaw(this, &FDropSweatEditorModule::RegisterMenus));
	}

	virtual void ShutdownModule() override
	{
		UToolMenus::UnRegisterStartupCallback(this);
		UToolMenus::UnregisterOwner(this);
	}

private:
	void RegisterMenus()
	{
		FToolMenuOwnerScoped Owner(this);
		UToolMenu* Menu = UE::ContentBrowser::ExtendToolMenu_AssetContextMenu(UDropSweatAsset::StaticClass());
		FToolMenuSection& Section = Menu->FindOrAddSection("GetAssetActions");
		Section.AddDynamicEntry(NAME_None, FNewToolMenuSectionDelegate::CreateStatic(&DropSweatEditorMenu::AddBindEntry));
	}
};

#undef LOCTEXT_NAMESPACE

IMPLEMENT_MODULE(FDropSweatEditorModule, DropSweatEditor);
