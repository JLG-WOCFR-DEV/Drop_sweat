using UnrealBuildTool;

// Module indépendant (PLAN §8.1) : aucune dépendance éditeur, aucune dépendance Niagara, aucun code tiers.
// Le pont Niagara vit dans DropSweatNiagara, qui dépend de ce module (jamais l'inverse).
public class DropSweat : ModuleRules
{
    public DropSweat(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine" });
        PrivateDependencyModuleNames.AddRange(new[] { "Json", "MeshDescription", "StaticMeshDescription" });
    }
}
