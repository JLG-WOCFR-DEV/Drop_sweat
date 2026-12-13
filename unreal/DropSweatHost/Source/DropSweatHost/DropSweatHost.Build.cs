using System.IO;
using UnrealBuildTool;

public class DropSweatHost : ModuleRules
{
    public DropSweatHost(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "DropSweat", "RHI", "RenderCore" });

        // Jalon 6.0 (§14.2.4) : permet de compiler une copie isolée sans DropSweatNiagara ni dépendance Niagara.
        string NiagaraModDir = Path.Combine(ModuleDirectory, "../../Plugins/DropSweat/Source/DropSweatNiagara");
        if (Directory.Exists(NiagaraModDir))
        {
            PublicDependencyModuleNames.AddRange(new[] { "DropSweatNiagara", "Niagara" });
            PublicDefinitions.Add("WITH_DROPSWEAT_NIAGARA=1");
        }
        else
        {
            PublicDefinitions.Add("WITH_DROPSWEAT_NIAGARA=0");
        }
    }
}
