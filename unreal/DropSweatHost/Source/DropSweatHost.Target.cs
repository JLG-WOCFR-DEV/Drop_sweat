using UnrealBuildTool;

public class DropSweatHostTarget : TargetRules
{
    public DropSweatHostTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V8;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_9;
        ExtraModuleNames.Add("DropSweatHost");
    }
}
