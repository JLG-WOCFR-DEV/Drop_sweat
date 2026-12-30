# Lot 7.6f : importe dans la copie de Raider la croûte des semelles, écrite par `pnpm mud:crust`, lue par AddMudToVisit.
# D'abord : exporter.ps1 sur /Game/Spring/Locomotion_v65/SK_Spring_Outfit_Fitted, puis pnpm mud:crust <tenue.glb> <croute.glb> --material 4
# Usage : powershell -File tools/raider-trial/croute.ps1 -Glb <croute.glb>
param([Parameter(Mandatory)][string]$Glb, [string]$Mesh = '/Game/DropSweatEssai/SK_Croute', [string]$Engine = 'H:\Unreal_Engine_5.8\UE_5.9\Engine')
$copie = (Join-Path $PSScriptRoot '..\..\unreal\target\Raider' | Resolve-Path).Path
$env:TEMP = "$copie\Temp"; $env:TMP = "$copie\Temp"
& "$Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "$copie\Project\KergDemo.uproject" -run=DropSweatBind "-Crust=$((Resolve-Path $Glb).Path)" "-Mesh=$Mesh" `
    -unattended -nosplash -nop4 '-DDC=(InstalledProjectPak,InstalledEnginePak,Local)' "-LocalDataCachePath=$copie\DerivedDataCache" "-UserDir=$copie\UserDataQA" |
    Select-String -Pattern 'DropSweatBind|Error:' | ForEach-Object { Write-Host $_.Line }
Write-Host "commandlet : code $LASTEXITCODE"
exit $LASTEXITCODE
