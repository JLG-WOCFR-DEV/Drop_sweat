using UnrealBuildTool;

// Éditeur (PLAN §8.1) : import du .dsweat, liaison, commandlet de génération du contenu, tests d'automatisation.
public class DropSweatEditor : ModuleRules
{
    public DropSweatEditor(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "DropSweat" });
        PrivateDependencyModuleNames.AddRange(new[] { "UnrealEd", "AssetRegistry", "AssetTools", "Json", "ImageCore", "MeshDescription", "StaticMeshDescription", "SkeletalMeshDescription", "AnimationCore", "InterchangeEngine", "InterchangeCore", "InterchangePipelines", "MaterialEditor", "ToolMenus", "ContentBrowser", "ContentBrowserData", "Slate", "SlateCore", "RHI", "RenderCore", "Niagara", "NiagaraCore", "NiagaraEditor", "NiagaraShader" });
    }
}
