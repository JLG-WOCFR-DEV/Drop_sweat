# Jalon 6.0 (PLAN §14.2.4) : test d'une copie isolée d'Unreal sans DropSweatNiagara ni plugin Niagara.
# 1) Vérifie d'abord la compilation éditeur avec DropSweatEditor présent et Niagara désactivé (détecte toute
#    dépendance résiduelle de DropSweatEditor vers Niagara).
# 2) Vérifie ensuite le build/cook/stage/pak + lancement autonome Win64 avec le seul module runtime DropSweat
#    (Niagara désactivé dans .uproject et absent de .uplugin, DropSweatNiagara et Content/Niagara supprimés).
param(
    [ValidateSet('Development', 'Shipping')]
    [string]$Config = 'Development',
    [string]$Engine = ''
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$srcHost = Join-Path $repoRoot 'unreal\DropSweatHost'
$workDir = Join-Path $repoRoot 'tools\dist-check\ue-no-niagara'
$outDir = Join-Path $repoRoot 'tools\dist-check\out\ue\no-niagara'
$stageOut = Join-Path $workDir "Packaged\$Config"

if (-not $Engine) {
    $candidates = @('C:\Program Files\Epic Games\UE_5.9\Engine')
    $regPath = 'HKCU:\Software\Epic Games\Unreal Engine\Builds'
    if (Test-Path $regPath) {
        $regVal = (Get-ItemProperty -Path $regPath -Name '5.9' -ErrorAction SilentlyContinue).'5.9'
        if ($regVal) { $candidates += (Join-Path $regVal 'Engine') }
    }
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c 'Build\BatchFiles\RunUAT.bat')) { $Engine = $c; break }
    }
}
if (-not $Engine) { throw 'Moteur UE 5.9 introuvable.' }
Write-Host "Moteur : $Engine"

if (Test-Path $workDir) { Remove-Item -Recurse -Force $workDir }
New-Item -ItemType Directory -Force -Path $workDir | Out-Null
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# Copie propre du projet hôte sans artefacts intermédiaires
& robocopy $srcHost $workDir /E /NFL /NDL /NJH /NJS /NC /NS /XD Binaries Intermediate Saved DerivedDataCache .vs | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy a échoué avec le code $LASTEXITCODE" }
$LASTEXITCODE = 0

# Suppression du module et du contenu Niagara dans la copie isolée
$niagaraSrc = Join-Path $workDir 'Plugins\DropSweat\Source\DropSweatNiagara'
$niagaraContent = Join-Path $workDir 'Plugins\DropSweat\Content\Niagara'
if (Test-Path $niagaraSrc) { Remove-Item -Recurse -Force $niagaraSrc }
if (Test-Path $niagaraContent) { Remove-Item -Recurse -Force $niagaraContent }

$upluginPath = Join-Path $workDir 'Plugins\DropSweat\DropSweat.uplugin'
$uprojectPath = Join-Path $workDir 'DropSweatHost.uproject'

function Write-Utf8NoBom([string]$Path, [string]$Text) {
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Text, $enc)
}

# 1) Test éditeur avec DropSweatEditor présent mais DropSweatNiagara + Niagara retirés / désactivés
$uplugin = Get-Content $upluginPath -Raw | ConvertFrom-Json
$uplugin.Modules = @($uplugin.Modules | Where-Object { $_.Name -ne 'DropSweatNiagara' })
$uplugin.Plugins = @($uplugin.Plugins | Where-Object { $_.Name -ne 'Niagara' })
Write-Utf8NoBom $upluginPath ($uplugin | ConvertTo-Json -Depth 10)

$uproject = Get-Content $uprojectPath -Raw | ConvertFrom-Json
$uproject.Plugins = @(
    @{ Name = 'DropSweat'; Enabled = $true },
    @{ Name = 'Niagara'; Enabled = $false },
    @{ Name = 'NiagaraSimCaching'; Enabled = $false },
    @{ Name = 'NiagaraPreviewContent'; Enabled = $false },
    @{ Name = 'ChaosNiagara'; Enabled = $false },
    @{ Name = 'NiagaraToolsets'; Enabled = $false }
)
Write-Utf8NoBom $uprojectPath ($uproject | ConvertTo-Json -Depth 10)

Write-Host '=== Phase 1 : tentative de compilation DropSweatHostEditor sans Niagara (avec DropSweatEditor) ==='
$editorProbeLog = Join-Path $outDir 'editor-probe.log'
& "$Engine\Build\BatchFiles\Build.bat" DropSweatHostEditor Win64 Development $uprojectPath -WaitMutex -FromMsBuild -NoHotReloadFromIDE *>&1 | Tee-Object -FilePath $editorProbeLog | Out-Null
$editorProbeCode = $LASTEXITCODE
Write-Host "Phase 1 (DropSweatHostEditor avec DropSweatEditor) : exit=$editorProbeCode (log : $editorProbeLog)"

# 2) Test empaquetage + lancement autonome avec le seul module runtime DropSweat (DropSweatEditor exclu)
Write-Host "=== Phase 2 : BuildCookRun Win64 ($Config) sans Niagara (runtime DropSweat seul) ==="
$upluginRuntime = Get-Content $upluginPath -Raw | ConvertFrom-Json
$upluginRuntime.Modules = @($upluginRuntime.Modules | Where-Object { $_.Name -eq 'DropSweat' })
$upluginRuntime.Plugins = @()
Write-Utf8NoBom $upluginPath ($upluginRuntime | ConvertTo-Json -Depth 10)

$defaultGamePath = Join-Path $workDir 'Config\DefaultGame.ini'
if (Test-Path $defaultGamePath) {
    $dg = Get-Content $defaultGamePath -Raw
    Write-Utf8NoBom $defaultGamePath $dg
}

$uatLog = Join-Path $outDir 'uat-no-niagara.log'
$uatArgs = @(
    'BuildCookRun',
    "-project=$uprojectPath",
    '-noP4',
    '-platform=Win64',
    "-clientconfig=$Config",
    '-cook', '-build', '-stage', '-pak', '-archive',
    "-archivedirectory=$stageOut",
    '-map=/Game/DropSweatDemo/L_DropSweat_Demo+/Engine/Maps/Entry',
    '-unattended', '-utf8output', '-nopause', '-nodebuginfo'
)
& "$Engine\Build\BatchFiles\RunUAT.bat" @uatArgs *>&1 | Tee-Object -FilePath $uatLog | Select-Object -Last 25
$uatCode = $LASTEXITCODE
if ($uatCode -ne 0) { throw "Phase 2 RunUAT BuildCookRun sans Niagara : code $uatCode (voir $uatLog)" }

$exe = Join-Path $stageOut 'Windows\DropSweatHost.exe'
if (-not (Test-Path $exe)) { throw "Exécutable introuvable : $exe" }

Write-Host "=== Phase 3 : lancement témoin autonome sans Niagara : $exe ==="
$witnessArgs = @(
    '-DropSweatWitness',
    "-DropSweatShot=`"$outDir`"",
    '-windowed', '-resx=1280', '-resy=800',
    '-unattended', '-nosplash'
)
$p = Start-Process -FilePath $exe -ArgumentList $witnessArgs -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "Témoin autonome sans Niagara : code $($p.ExitCode)" }

$summary = @{
    createdAt = (Get-Date).ToString('o')
    config = $Config
    editorProbeWithDropSweatEditorExitCode = $editorProbeCode
    runtimeBuildCookRunExitCode = $uatCode
    witnessExitCode = $p.ExitCode
    executable = $exe
}
Write-Utf8NoBom (Join-Path $outDir 'no-niagara-summary.json') ($summary | ConvertTo-Json -Depth 4)
Write-Host "Rapport témoin : $(Join-Path $outDir 'witness-report.json')"
Get-Content (Join-Path $outDir 'witness-report.json')
