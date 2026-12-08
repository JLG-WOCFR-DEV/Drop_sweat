# Commandes du plugin DropSweat (PLAN §8.6).
#   powershell -ExecutionPolicy Bypass -File unreal/build.ps1 [-Build] [-Content] [-Test] [-Filter DropSweat]
# Sans option : -Build. Un éditeur Unreal ouvert sur le poste n'est jamais fermé : la compilation passe alors
# -NoHotReloadFromIDE (sinon « Unable to build while Live Coding is active »).
param(
    [switch]$Build,
    [switch]$Content,
    [switch]$Test,
    [string]$Filter = 'DropSweat',
    [string]$Engine = 'C:\Program Files\Epic Games\UE_5.9\Engine'
)
$ErrorActionPreference = 'Stop'
if (-not ($Build -or $Content -or $Test)) { $Build = $true }

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$project = (Resolve-Path (Join-Path $root 'DropSweatHost\DropSweatHost.uproject')).Path
$plugin = Join-Path $root 'DropSweatHost\Plugins\DropSweat'

# Isolation (PLAN §8.1) : le module DropSweat ne dépend pas de Niagara et n'en inclut aucun en-tête.
$core = Join-Path $plugin 'Source\DropSweat'
$hits = Get-ChildItem -Recurse -File $core | Select-String -Pattern 'Niagara' -SimpleMatch |
    Where-Object { $_.Line -notmatch '^\s*//' }
if ($hits) {
    $hits | ForEach-Object { Write-Host "$($_.Path):$($_.LineNumber): $($_.Line.Trim())" }
    throw 'Isolation : le module DropSweat mentionne Niagara hors commentaire.'
}
Write-Host 'Isolation : DropSweat ne mentionne Niagara que dans des commentaires.'

if ($Build) {
    $extra = @()
    if (Get-Process -Name 'UnrealEditor', 'UnrealEditor-Cmd' -ErrorAction SilentlyContinue) {
        Write-Host 'Un éditeur Unreal est ouvert : -NoHotReloadFromIDE.'
        $extra += '-NoHotReloadFromIDE'
    }
    & "$Engine\Build\BatchFiles\Build.bat" DropSweatHostEditor Win64 Development "-Project=$project" -WaitMutex @extra
    if ($LASTEXITCODE -ne 0) { throw "Build.bat : code $LASTEXITCODE" }
}
if ($Content) {
    & "$Engine\Binaries\Win64\UnrealEditor-Cmd.exe" $project -run=DropSweatBuild -AllowCommandletRendering -unattended -nosplash
    if ($LASTEXITCODE -ne 0) { throw "DropSweatBuild : code $LASTEXITCODE" }
}
if ($Test) {
    & "$Engine\Binaries\Win64\UnrealEditor-Cmd.exe" $project "-ExecCmds=Automation RunTests $Filter; Quit" -unattended -nullrhi -nosplash -log | Out-Null
    $code = $LASTEXITCODE
    # résumé tiré du log du projet (la sortie standard de l'éditeur ne contient pas les résultats)
    $log = Join-Path $root 'DropSweatHost\Saved\Logs\DropSweatHost.log'
    $done = Select-String -Path $log -Pattern 'Test Completed\. Result=\{(\w+)\}.*Path=\{([^}]+)\}'
    $done | ForEach-Object { Write-Host ("{0,-8} {1}" -f $_.Matches[0].Groups[1].Value, $_.Matches[0].Groups[2].Value) }
    Select-String -Path $log -Pattern 'LogAutomationController: Error' | ForEach-Object { Write-Host $_.Line }
    $failed = @($done | Where-Object { $_.Matches[0].Groups[1].Value -ne 'Success' }).Count
    if (-not $done) { throw 'Automation : aucun test exécuté' }
    if ($code -ne 0 -or $failed) { throw "Automation : $failed échec(s), code $code" }
}
