# Commandes du plugin DropSweat (PLAN §8.6).
#   powershell -ExecutionPolicy Bypass -File unreal/build.ps1 [-Build] [-Content] [-Test] [-Filter DropSweat] [-Shots [-Scene character|map] [-Niagara drops|splash]]
# Sans option : -Build. Un éditeur Unreal ouvert sur le poste n'est jamais fermé : la compilation passe alors
# -NoHotReloadFromIDE (sinon « Unable to build while Live Coding is active »).
param(
    [switch]$Build,
    [switch]$Content,
    [switch]$Test,
    [switch]$Shots,
    [string]$Filter = 'DropSweat',
    [ValidateSet('ledge', 'character', 'map')] [string]$Scene = 'ledge',
    [ValidateSet('', 'drops', 'splash')] [string]$Niagara = '',
    [string]$Engine = 'C:\Program Files\Epic Games\UE_5.9\Engine'
)
$ErrorActionPreference = 'Stop'
if (-not ($Build -or $Content -or $Test -or $Shots)) { $Build = $true }

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$project = (Resolve-Path (Join-Path $root 'DropSweatHost\DropSweatHost.uproject')).Path
$plugin = Join-Path $root 'DropSweatHost\Plugins\DropSweat'

# Isolation (PLAN §8.1) : le module DropSweat ne dépend pas de Niagara et n'en inclut aucun en-tête.
$core = Join-Path $plugin 'Source\DropSweat'
$hits = @()
foreach ($f in Get-ChildItem -Recurse -File $core -Include *.h, *.cpp, *.cs) {
    # code sans commentaires (/* … */ et // …), chaînes comprises : un include, un type ou un module Niagara y apparaîtrait
    $code = [regex]::Replace((Get-Content -Raw $f.FullName), '(?s)/\*.*?\*/|//[^\r\n]*', '')
    if ($code -match 'Niagara') { $hits += $f.FullName }
}
if ($hits) {
    $hits | ForEach-Object { Write-Host "Niagara hors commentaire : $_" }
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
if ($Shots) {
    # captures de comparaison avec l'exemple Three.js (tools/shots/out/ex26) : rebord sous l'orage à 7,3 et 15,9 s,
    # puis en lecture 1 s après 7,3 s (ue-anim.png : traînées TSR). -Scene character (jalon 3.6) : personnage en
    # sueur à 20 et 45 s, pose figée, puis en lecture (tools/shots/out/ue36 ; retard au squelette dans le journal)
    # -Niagara drops|splash (jalon 3.7) : gouttes dessinées par NS_DropSweat_Drops (rendu ISM coupé, particules
    # comparées aux poses ISM), ou éclaboussures NS_DropSweat_Splash sur les impacts (tools/shots/out/ue37)
    $out = Join-Path (Split-Path -Parent $root) $(if ($Niagara) { 'tools\shots\out\ue37' } elseif ($Scene -ne 'ledge') { 'tools\shots\out\ue36' } else { 'tools\shots\out\ue35' })
    New-Item -ItemType Directory -Force $out | Out-Null
    $logName = $(if ($Niagara) { "DropSweatShot-$Scene-$Niagara.log" } else { "DropSweatShot-$Scene.log" })
    # -Scene map : carte de démonstration générée par -Content, ouverte telle quelle
    $map = $(if ($Scene -eq 'map') { '/Game/DropSweatDemo/L_DropSweat_Demo' } else { '/Engine/Maps/Entry' })
    $shotArgs = @("`"$project`"", "$map`?game=/Script/DropSweatHost.DropSweatShotMode", '-game', '-windowed',
        '-resx=1280', '-resy=800', "-DropSweatShot=`"$out`"", "-DropSweatScene=$Scene", '-DropSweatAnim', '-unattended', '-nosplash', "-log=$logName")
    if ($Niagara) { $shotArgs += "-DropSweatNiagara=$Niagara" }
    $p = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealEditor.exe" -ArgumentList $shotArgs -PassThru -Wait
    Select-String -Path (Join-Path $root "DropSweatHost\Saved\Logs\$logName") -Pattern 'LogDropSweatShot' | ForEach-Object { Write-Host $_.Line }
    if ($p.ExitCode -ne 0) { throw "captures : code $($p.ExitCode)" }
}
