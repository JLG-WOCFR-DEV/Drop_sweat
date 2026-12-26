# Commandes du plugin DropSweat (PLAN §8.6).
#   powershell -ExecutionPolicy Bypass -File unreal/build.ps1 [-Build] [-Content] [-Test] [-Filter DropSweat] [-Shots [-Scene character|map|static|plant] [-Niagara drops|splash] [-LodSweep] [-Masked] [-Micro x] [-Posed] [-AnimSeconds x] [-UV]
#     [-Frost x] [-Condensation x] [-FogAge s] [-Close] [-Times a,b] [-CVars ...]]
#     [-Bench [-Scene ledge|static|character] [-Niagara drops] [-Intensity x] [-BenchFrames 600] [-NoTrace] [-CVars 'DropSweat.EvalChunks=1,…']]
#     [-Load plant|character|mixed -Count 1,10,50 [-Pairs 3] [-LoadFrames 2000] [-Insights] [-CVars …]]   (banc de charge, lot 6.3d)
#     [-Cycles [-CycleCount 40] [-CVars …]]   (cycles de chargement et contrôles en jeu, lot 6.3f)
#     [-Bind -Dsweat <fichier ou /Game/…> -Mesh /Game/… [-Glb <fichier>] [-MeshType static|skeletal] [-Dest /Game/…] [-Binding /Game/…] [-Report <f.json>]]
#     [-Shots -Binding /Game/…/DSB_X [-Times a,b]]   (capture d'une liaison quelconque, tools/shots/out/bind)
# Sans option : -Build. Un éditeur Unreal ouvert sur le poste n'est jamais fermé : la compilation passe alors
# -NoHotReloadFromIDE (sinon « Unable to build while Live Coding is active »).
param(
    [switch]$Build,
    [switch]$Content,
    [switch]$Test,
    [switch]$Shots,
    [switch]$Package,
    [switch]$Witness,
    [switch]$Bind,
    [string]$Dsweat = '',
    [string]$Mesh = '',
    [string]$Glb = '',
    [ValidateSet('', 'static', 'skeletal')] [string]$MeshType = '',
    [string]$Dest = '',
    [string]$Binding = '',
    [string]$Report = '',
    [ValidateSet('Development', 'Shipping')] [string]$Config = 'Development',
    [string]$PackageDir = '',
    [switch]$LodSweep,
    [switch]$Masked,
    [double]$Micro = -1,
    [switch]$Posed,
    [double]$AnimSeconds = -1,
    [switch]$UV,
    [double]$Frost = -1,
    [double]$Condensation = -1,
    [double]$FogAge = -1,
    [switch]$Close,
    [string]$Times = '',
    [switch]$Bench,
    [ValidateSet('', 'plant', 'character', 'mixed')] [string]$Load = '',
    [string[]]$Count = @('1'),
    [int]$Pairs = 3,
    [int]$LoadFrames = 2000,
    [switch]$Insights,
    [switch]$Cycles,
    [int]$CycleCount = 40,
    [switch]$NoTrace,
    [int]$BenchFrames = 600,
    [double]$Intensity = -1,
    [string]$CVars = '',
    [string]$Filter = 'DropSweat',
    [ValidateSet('ledge', 'character', 'map', 'static', 'plant')] [string]$Scene = 'ledge',
    [ValidateSet('', 'drops', 'splash')] [string]$Niagara = '',
    [string]$Engine = ''
)
$ErrorActionPreference = 'Stop'
if (-not ($Build -or $Content -or $Test -or $Shots -or $Bench -or $Load -or $Cycles -or $Package -or $Witness -or $Bind)) { $Build = $true }

if (-not $Engine) {
    $candidates = @('C:\Program Files\Epic Games\UE_5.9\Engine')
    try {
        $reg = Get-ItemProperty 'HKCU:\Software\Epic Games\Unreal Engine\Builds' -ErrorAction SilentlyContinue
        if ($reg -and $reg.'5.9') { $candidates += (Join-Path $reg.'5.9' 'Engine') }
    } catch {}
    $candidates += 'H:\Unreal_Engine_5.8\UE_5.9\Engine'
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c 'Build\BatchFiles\Build.bat')) { $Engine = $c; break }
    }
    if (-not $Engine) { throw 'Moteur UE 5.9 introuvable : passer -Engine <chemin\Engine>.' }
}
Write-Host "Moteur : $Engine"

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
if ($Bind) {
    # liaison d'une boucle à n'importe quel maillage (lot 6.3b) : import facultatif du glTF et du .dsweat, liaison, rapport
    if (-not $Dsweat -or -not $Mesh) { throw '-Bind : -Dsweat et -Mesh sont obligatoires.' }
    $bindArgs = @($project, '-run=DropSweatBind', "-Dsweat=$Dsweat", "-Mesh=$Mesh", '-unattended', '-nosplash')
    if ($Glb) { $bindArgs += "-Glb=$((Resolve-Path $Glb).Path)" }
    if ($MeshType) { $bindArgs += "-MeshType=$MeshType" }
    if ($Dest) { $bindArgs += "-Dest=$Dest" }
    if ($Binding) { $bindArgs += "-Binding=$Binding" }
    if ($Report) { $bindArgs += "-Report=$([IO.Path]::GetFullPath($Report))" }
    & "$Engine\Binaries\Win64\UnrealEditor-Cmd.exe" @bindArgs | Select-String -Pattern 'LogDropSweatBind' | ForEach-Object { Write-Host $_.Line }
    if ($LASTEXITCODE -ne 0) { throw "DropSweatBind : code $LASTEXITCODE" }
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
    # -LodSweep (jalon 3.8) : caméra reculée puis rapprochée, niveaux de détail choisis par le composant (tools/shots/out/ue38)
    # -Masked (étape 4.1, -Scene character) : boucle masquée DS_CharacterSweatMask ; -Micro x : micro-condensation du
    # support à la densité x (tools/shots/out/ue41)
    # -Posed (étape 4.2, -Scene character) : boucle bakée sur le balancement DS_CharacterSweatAnim, l'animation suit la
    # boucle ; -AnimSeconds x : durée de la lecture avant la capture animée ; le journal donne l'écart des gouttes en
    # glisse à la gravité (tools/shots/out/ue42 ; aussi pour la boucle au repos avec -AnimSeconds seul)
    # -UV (étape 4.3, -Scene character) : variante aux UV de texture repliées, carte des traînées dans le second canal
    # (DS_CharacterSweatUV sur SK_CharacterUV, tools/shots/out/ue43) ; même simulation que la boucle au repos
    # -Scene plant (jalon 5.6, « pnpm plant ») : plante à feuilles sous la pluie ; -Frost x, -Condensation x, -FogAge s :
    # givre et buée du composant (toutes scènes) ; -Close : vue rapprochée de la plante ; -Times a,b : instants des
    # captures fixes (tools/shots/out/ue56)
    # -Binding /Game/…/DSB_X (lot 6.3b) : support et boucle de n'importe quelle liaison, cadrés sur le maillage
    # (tools/shots/out/bind) ; squelettique : clip <maillage>_Anim s'il existe
    $step5 = -not $Binding -and ($Scene -eq 'plant' -or $Frost -ge 0 -or $Condensation -ge 0 -or $FogAge -ge 0)
    $out = Join-Path (Split-Path -Parent $root) $(if ($Binding) { 'tools\shots\out\bind' } elseif ($step5) { 'tools\shots\out\ue56' } elseif ($LodSweep) { 'tools\shots\out\ue38' } elseif ($UV) { 'tools\shots\out\ue43' } elseif ($Posed -or $AnimSeconds -ge 0) { 'tools\shots\out\ue42' } elseif ($Masked -or $Micro -ge 0) { 'tools\shots\out\ue41' } elseif ($Niagara) { 'tools\shots\out\ue37' } elseif ($Scene -ne 'ledge') { 'tools\shots\out\ue36' } else { 'tools\shots\out\ue35' })
    New-Item -ItemType Directory -Force $out | Out-Null
    $logName = $(if ($Binding) { "DropSweatShot-bind-$(($Binding -split '[/.]')[-1]).log" } elseif ($step5) { "DropSweatShot-$Scene-56.log" } elseif ($LodSweep) { "DropSweatLod-$Scene.log" } elseif ($UV) { "DropSweatShot-$Scene-43.log" } elseif ($Posed -or $AnimSeconds -ge 0) { "DropSweatShot-$Scene-42$(if ($Posed) { '-posed' }).log" } elseif ($Masked -or $Micro -ge 0) { "DropSweatShot-$Scene-41.log" } elseif ($Niagara) { "DropSweatShot-$Scene-$Niagara.log" } else { "DropSweatShot-$Scene.log" })
    # -Scene map : carte de démonstration générée par -Content, ouverte telle quelle
    $map = $(if ($Scene -eq 'map') { '/Game/DropSweatDemo/L_DropSweat_Demo' } else { '/Engine/Maps/Entry' })
    $shotArgs = @("`"$project`"", "$map`?game=/Script/DropSweatHost.DropSweatShotMode", '-game', '-RenderOffscreen', '-ForceRes',
        '-resx=1280', '-resy=800', "-DropSweatShot=`"$out`"", "-DropSweatScene=$Scene", '-DropSweatAnim', '-unattended', '-nosplash', "-log=$logName")
    if ($Niagara) { $shotArgs += "-DropSweatNiagara=$Niagara" }
    if ($Binding) { $shotArgs += "-DropSweatBinding=$Binding" }
    if ($LodSweep) { $shotArgs += '-DropSweatLodSweep' }
    if ($Masked) { $shotArgs += '-DropSweatMasked' }
    if ($Micro -ge 0) { $shotArgs += "-DropSweatMicro=$($Micro.ToString([Globalization.CultureInfo]::InvariantCulture))" }
    if ($Posed) { $shotArgs += '-DropSweatPosed' }
    if ($UV) { $shotArgs += '-DropSweatUV' }
    if ($AnimSeconds -ge 0) { $shotArgs += "-DropSweatAnimSeconds=$($AnimSeconds.ToString([Globalization.CultureInfo]::InvariantCulture))" }
    if ($Frost -ge 0) { $shotArgs += "-DropSweatFrost=$($Frost.ToString([Globalization.CultureInfo]::InvariantCulture))" }
    if ($Condensation -ge 0) { $shotArgs += "-DropSweatCondensation=$($Condensation.ToString([Globalization.CultureInfo]::InvariantCulture))" }
    if ($FogAge -ge 0) { $shotArgs += "-DropSweatFogAge=$($FogAge.ToString([Globalization.CultureInfo]::InvariantCulture))" }
    if ($Close) { $shotArgs += '-DropSweatClose' }
    if ($Times) { $shotArgs += "-DropSweatTimes=$Times" }
    if ($CVars) { $shotArgs += "-dpcvars=$CVars" }
    $p = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealEditor.exe" -ArgumentList $shotArgs -PassThru -Wait
    Select-String -Path (Join-Path $root "DropSweatHost\Saved\Logs\$logName") -Pattern 'LogDropSweatShot' | ForEach-Object { Write-Host $_.Line }
    if ($p.ExitCode -ne 0) { throw "captures : code $($p.ExitCode)" }
}
if ($Bench) {
    # banc de mesure (jalon 3.8) : 2560 × 1440, synchronisation verticale coupée, lecture continue ; le journal donne le
    # coût du composant, des fils et du GPU avec les gouttes (niveau 0) puis sans (niveau 2) ; la trace Insights porte
    # les régions DropSweat_on et DropSweat_off, exportées en statistiques de minuteurs (tools/bench/out, ignoré par git)
    $out = Join-Path (Split-Path -Parent $root) 'tools\bench\out'
    New-Item -ItemType Directory -Force $out | Out-Null
    $tag = $Scene + $(if ($Niagara) { "-$Niagara" } else { '' }) + $(if ($Intensity -ge 0) { "-i$Intensity" } else { '' })
    $trace = Join-Path $out "bench-$tag.utrace"
    if (Test-Path $trace) { Remove-Item $trace }
    $logName = "DropSweatBench-$tag.log"
    $benchArgs = @("`"$project`"", '/Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatShotMode', '-game', '-RenderOffscreen', '-ForceRes',
        '-resx=2560', '-resy=1440', "-DropSweatScene=$Scene", "-DropSweatBench=$BenchFrames", '-unattended', '-nosplash', "-log=$logName",
        "-dpcvars=r.VSync=0,t.MaxFPS=0$(if ($CVars) { ",$CVars" })")
    if (-not $NoTrace) {
        # -NoTrace : aucune trace ni événement nommé, seuls les minuteurs internes du composant (journal)
        # les compteurs de cycles (DropSweat Evaluate, Instances, Niagara Push) ne sont émis dans la trace qu'avec les
        # événements nommés (GCycleStatsShouldEmitNamedEvents, LaunchEngineLoop)
        $benchArgs += @('-trace=cpu,gpu,frame,region,bookmark,log', "-tracefile=`"$trace`"", '-statnamedevents')
    }
    if ($Niagara) { $benchArgs += "-DropSweatNiagara=$Niagara" }
    if ($Intensity -ge 0) { $benchArgs += "-DropSweatIntensity=$Intensity" }
    $p = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealEditor.exe" -ArgumentList $benchArgs -PassThru -Wait
    Select-String -Path (Join-Path $root "DropSweatHost\Saved\Logs\$logName") -Pattern 'LogDropSweatShot' | ForEach-Object { Write-Host $_.Line }
    if ($p.ExitCode -ne 0) { throw "banc : code $($p.ExitCode)" }
    if ($NoTrace) { return }
    # statistiques des minuteurs par région (une sortie par région, {region} remplacé par Insights)
    $cmds = Join-Path $out "bench-$tag.cmd.txt"
    $csv = (Join-Path $out "bench-$tag-{region}.csv").Replace('\', '/')
    Set-Content -Path $cmds -Encoding UTF8 -Value "TimingInsights.ExportTimerStatistics `"$csv`" -region=DropSweat_on,DropSweat_off"
    $insightsLog = Join-Path $out "bench-$tag.insights.log"
    $q = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealInsights.exe" -PassThru -Wait -ArgumentList @("-OpenTraceFile=`"$trace`"", '-NoUI', '-AutoQuit',
        "-ExecOnAnalysisCompleteCmd=`"@=$cmds`"", "-ABSLOG=`"$insightsLog`"", '-log')
    Get-ChildItem $out -Filter "bench-$tag-*.csv" | ForEach-Object { Write-Host "Insights : $($_.FullName)" }
    if ($q.ExitCode -ne 0) { Write-Host "Insights : code $($q.ExitCode) (voir $insightsLog)" }
}
if ($Cycles) {
    # cycles et contrôles fonctionnels en jeu (lot 6.3f) : hors écran, 1280 × 720, pas fixe de 1/60 s ; 40 chargements
    # (en dessous, l'échauffement du processus, une quinzaine de cycles, passe pour une fuite),
    # destruction pendant la tâche, retour après occultation, image du support sec. Résultats dans
    # tools/bench/out/cycles-ue-<date>.json ; les contrôles sans rendu sont des tests (-Test -Filter DropSweat.Cycles).
    # Rien n'y est chronométré : un autre processus sur le poste ne fausse pas les verdicts.
    $out = Join-Path (Split-Path -Parent $root) 'tools\bench\out'
    New-Item -ItemType Directory -Force $out | Out-Null
    $logName = 'DropSweatCycles.log'
    $cycleArgs = @("`"$project`"", '/Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatCycleMode', '-game', '-RenderOffscreen', '-ForceRes',
        '-resx=1280', '-resy=720', '-UseFixedTimeStep', '-FPS=60', "-DropSweatCyclesOut=`"$out`"", "-DropSweatCycles=$CycleCount", '-unattended', '-nosplash', '-nosound',
        "-log=$logName", "-dpcvars=r.VSync=0,t.MaxFPS=0$(if ($CVars) { ",$CVars" })")
    Write-Host 'cycles et contrôles en jeu'
    $p = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealEditor.exe" -ArgumentList $cycleArgs -PassThru -Wait
    $lines = @(Select-String -Path (Join-Path $root "DropSweatHost\Saved\Logs\$logName") -Pattern 'LogDropSweatCycles|Ensure condition failed|Assertion failed|Fatal error' |
        ForEach-Object { $_.Line })
    $lines | ForEach-Object { Write-Host $_ }
    if ($p.ExitCode -ne 0) { throw "cycles : code $($p.ExitCode)" }
    # l'exécutable sort avec le code 0 même si un verdict est mauvais
    if ($lines -match 'échoué|écriture impossible|condition failed|Assertion failed|Fatal error') { throw 'cycles : au moins un contrôle échoué' }
    if (@($lines -match ' réussi ').Count -ne 4) { throw 'cycles : quatre verdicts attendus' }
}
if ($Load) {
    # banc de charge (lot 6.3d) : un processus par effectif, hors écran, 2560 × 1440, pas fixe de 1/60 s ; états full,
    # nodrops et bare alternés par paire ; CSV écrit à la fin du passage (tools/bench/out/load-ue-<scène>-<n>-<date>.csv),
    # puis rapport commun (tools/bench/load-report.mjs). -Insights : trace Insights du passage, statistiques des minuteurs
    # par état (régions DropSweatLoad_full, _nodrops, _bare). Attend qu'aucun autre Unreal ne tourne sur le poste.
    $out = Join-Path (Split-Path -Parent $root) 'tools\bench\out'
    New-Item -ItemType Directory -Force $out | Out-Null
    $counts = @($Count | ForEach-Object { $_ -split ',' } | Where-Object { $_ } | ForEach-Object { [int]$_ })
    if ($Load -eq 'mixed') { $counts = @(3) }
    $started = Get-Date
    # l'économiseur d'écran dessine sur le GPU (blocs de 1 à 8 s à temps GPU doublé, 6.3d) : affichage maintenu pendant
    # la série (ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED), rendu à la fin ; un économiseur déjà lancé
    # reste à l'écran jusqu'au retour de l'utilisateur
    Add-Type -Namespace DropSweat -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
    [DropSweat.Power]::SetThreadExecutionState([uint32]'0x80000003') | Out-Null
    foreach ($n in $counts) {
        if (Get-Process | Where-Object { $_.Path -like '*.scr' }) { Write-Host 'Attention : économiseur d''écran actif, mesures GPU perturbées.' }
        $waited = $false
        $limit = (Get-Date).AddMinutes(30)
        while (Get-Process -Name 'UnrealEditor', 'UnrealEditor-Cmd' -ErrorAction SilentlyContinue) {
            if (-not $waited) { Write-Host 'Un autre Unreal tourne : attente (30 min au plus).'; $waited = $true }
            if ((Get-Date) -gt $limit) { throw 'banc de charge : un autre Unreal tourne encore après 30 min' }
            Start-Sleep -Seconds 15
        }
        $tag = "$Load-$n"
        $logName = "DropSweatLoad-$tag.log"
        $loadArgs = @("`"$project`"", '/Engine/Maps/Entry?game=/Script/DropSweatHost.DropSweatLoadMode', '-game', '-RenderOffscreen', '-ForceRes',
            '-resx=2560', '-resy=1440', '-UseFixedTimeStep', '-FPS=60', "-DropSweatLoad=$Load", "-DropSweatLoadCount=$n", "-DropSweatLoadPairs=$Pairs",
            "-DropSweatLoadFrames=$LoadFrames", "-DropSweatLoadOut=`"$out`"", '-unattended', '-nosplash', '-nosound', "-log=$logName",
            "-dpcvars=r.VSync=0,t.MaxFPS=0$(if ($CVars) { ",$CVars" })")
        $traceFile = Join-Path $out "load-$tag.utrace"
        if ($Insights) {
            if (Test-Path $traceFile) { Remove-Item $traceFile }
            $loadArgs += @('-trace=cpu,gpu,frame,region,bookmark,log,task', "-tracefile=`"$traceFile`"", '-statnamedevents')
        }
        Write-Host "banc de charge : $Load × $n"
        $p = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealEditor.exe" -ArgumentList $loadArgs -PassThru -Wait
        Select-String -Path (Join-Path $root "DropSweatHost\Saved\Logs\$logName") -Pattern 'LogDropSweatLoad' | ForEach-Object { Write-Host $_.Line }
        if ($p.ExitCode -ne 0) { throw "banc de charge $tag : code $($p.ExitCode)" }
        if ($Insights) {
            $cmds = Join-Path $out "load-$tag.cmd.txt"
            $csv = (Join-Path $out "load-$tag-{region}.csv").Replace('\', '/')
            Set-Content -Path $cmds -Encoding UTF8 -Value "TimingInsights.ExportTimerStatistics `"$csv`" -region=DropSweatLoad_full,DropSweatLoad_nodrops,DropSweatLoad_bare"
            $insightsLog = Join-Path $out "load-$tag.insights.log"
            $q = Start-Process -FilePath "$Engine\Binaries\Win64\UnrealInsights.exe" -PassThru -Wait -ArgumentList @("-OpenTraceFile=`"$traceFile`"", '-NoUI', '-AutoQuit',
                "-ExecOnAnalysisCompleteCmd=`"@=$cmds`"", "-ABSLOG=`"$insightsLog`"", '-log')
            Get-ChildItem $out -Filter "load-$tag-DropSweatLoad_*.csv" | ForEach-Object { Write-Host "Insights : $($_.FullName)" }
            if ($q.ExitCode -ne 0) { Write-Host "Insights : code $($q.ExitCode) (voir $insightsLog)" }
        }
    }
    [DropSweat.Power]::SetThreadExecutionState([uint32]'0x80000000') | Out-Null
    # rapport commun sur les CSV de cette série
    $csvs = @(Get-ChildItem $out -Filter "load-ue-$Load-*.csv" | Where-Object { $_.LastWriteTime -ge $started } | ForEach-Object { $_.FullName })
    if ($csvs.Count) {
        $base = Join-Path $out ("load-ue-$Load-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
        & node (Join-Path (Split-Path -Parent $root) 'tools\bench\load-report.mjs') @csvs --out $base
        if ($LASTEXITCODE -ne 0) { throw "load-report : code $LASTEXITCODE" }
    }
}
if ($Package) {
    # Compilation, cuisson et empaquetage Win64 autonome (jalon 6.0, PLAN §14.2.3)
    $stageOut = if ($PackageDir) { $PackageDir } else { Join-Path $root "Packaged\$Config" }
    New-Item -ItemType Directory -Force $stageOut | Out-Null
    $uatArgs = @(
        'BuildCookRun',
        "-project=$project",
        '-noP4',
        '-platform=Win64',
        "-clientconfig=$Config",
        '-cook', '-build', '-stage', '-pak', '-archive',
        "-archivedirectory=$stageOut",
        '-map=/Game/DropSweatDemo/L_DropSweat_Demo+/Engine/Maps/Entry',
        '-unattended', '-utf8output', '-nopause'
    )
    if ($Config -eq 'Shipping') { $uatArgs += '-nodebuginfo' }
    Write-Host "Empaquetage Win64 ($Config) -> $stageOut"
    & "$Engine\Build\BatchFiles\RunUAT.bat" @uatArgs
    if ($LASTEXITCODE -ne 0) { throw "RunUAT BuildCookRun ($Config) : code $LASTEXITCODE" }

    # Manifeste des artefacts empaquetés
    $winDir = Join-Path $stageOut 'Windows'
    $stagedFiles = Get-ChildItem -Recurse -File $winDir -Include *.exe, *.pak, *.ucas, *.utoc, *.uplugin, *.uproject -ErrorAction SilentlyContinue |
        Select-Object @{n='rel';e={$_.FullName.Substring($winDir.Length + 1)}}, @{n='bytes';e={$_.Length}}
    $manifest = [ordered]@{
        createdAt = (Get-Date).ToString('o')
        config    = $Config
        engine    = $Engine
        stageDir  = $winDir
        files     = @($stagedFiles)
    }
    $manifestPath = Join-Path $stageOut 'package-manifest.json'
    ($manifest | ConvertTo-Json -Depth 5) | Set-Content -Path $manifestPath -Encoding UTF8
    Write-Host "Manifeste écrit : $manifestPath ($(@($stagedFiles).Count) fichiers clés)"
}
if ($Witness) {
    # Exécution autonome de l'exécutable empaqueté (sans éditeur ni commande console)
    $stageOut = if ($PackageDir) { $PackageDir } else { Join-Path $root "Packaged\$Config" }
    $exe = Join-Path $stageOut 'Windows\DropSweatHost.exe'
    if (-not (Test-Path $exe)) { throw "Exécutable introuvable : $exe (lancer d'abord -Package -Config $Config)" }
    $tag = $Config.ToLower() + $(if ($Niagara) { "-niagara-$Niagara" } else { '-ism' })
    $out = Join-Path (Split-Path -Parent $root) "tools\dist-check\out\ue\$tag"
    New-Item -ItemType Directory -Force $out | Out-Null
    $wArgs = @('-DropSweatWitness', "-DropSweatShot=`"$out`"", '-RenderOffscreen', '-ForceRes', '-resx=1280', '-resy=800', '-unattended', '-nosplash')
    if ($Niagara) { $wArgs += "-DropSweatNiagara=$Niagara" }
    Write-Host "Lancement témoin autonome ($tag) : $exe"
    $p = Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) -ArgumentList $wArgs -PassThru -Wait
    $report = Join-Path $out 'witness-report.json'
    if (-not (Test-Path $report)) { throw "Rapport témoin absent : $report (code $($p.ExitCode))" }
    Write-Host "Rapport témoin : $report (code $($p.ExitCode))"
    Get-Content $report -Raw | Write-Host
    if ($p.ExitCode -ne 0) { throw "témoin autonome : code $($p.ExitCode)" }
}
