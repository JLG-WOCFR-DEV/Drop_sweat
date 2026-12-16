# Lot 6.3c : lance exporter.py dans la copie de Raider (commandlet, sans rendu, rien de sauvegardé).
# Usage : powershell -File tools/raider-trial/exporter.ps1 -Out <dossier> -Liste "/Game/a.A=a.glb;/Game/b.B=b.glb"
param([Parameter(Mandatory)][string]$Out, [Parameter(Mandatory)][string]$Liste,
      [string]$Engine = 'H:\Unreal_Engine_5.8\UE_5.9\Engine')
$copie = Join-Path $PSScriptRoot '..\..\unreal\target\Raider' | Resolve-Path
New-Item -ItemType Directory -Force $Out, "$copie\Temp" | Out-Null
$env:TEMP = "$copie\Temp"; $env:TMP = "$copie\Temp"; $env:EXPORT_OUT = (Resolve-Path $Out).Path; $env:EXPORT_LISTE = $Liste
& "$Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "$copie\Project\KergDemo.uproject" -run=pythonscript "-script=$PSScriptRoot\exporter.py" `
    -unattended -nosplash -nullrhi -nop4 '-DDC=(InstalledProjectPak,InstalledEnginePak,Local)' "-LocalDataCachePath=$copie\DerivedDataCache" `
    "-UserDir=$copie\UserDataQA" "-abslog=$($env:EXPORT_OUT)\export.log" | Out-Null
Write-Host "commandlet : code $LASTEXITCODE"
$r = Get-Content "$($env:EXPORT_OUT)\export.json" -Raw | ConvertFrom-Json
$r | ForEach-Object { Write-Host ("{0} : ok={1} {2} octets {3}" -f $_.glb, $_.ok, $_.octets, $_.erreur) }
