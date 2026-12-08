using UnrealBuildTool;

public class DropSweatHost : ModuleRules
{
    public DropSweatHost(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "DropSweat", "DropSweatNiagara", "Niagara", "RHI", "RenderCore" });
    }
}
