using UnrealBuildTool;

// Pont optionnel vers Niagara (PLAN §8.1) : lit les trames de DropSweat et alimente un UNiagaraComponent.
public class DropSweatNiagara : ModuleRules
{
    public DropSweatNiagara(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "DropSweat", "Niagara" });
    }
}
