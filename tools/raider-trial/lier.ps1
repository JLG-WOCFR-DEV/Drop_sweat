# Lot 6.3c : importe un glb et une boucle .dsweat dans la copie de Raider et les lie (commandlet DropSweatBind du lot 6.3b).
# Les assets vont sous /Game/DropSweatEssai de la copie (jamais versionnée) ; rien d'autre du projet n'est sauvegardé.
# Usage : powershell -File tools/raider-trial/lier.ps1 -Dsweat <f.dsweat> -Glb <f.glb> -Nom <SM_X> [-MeshType static|skeletal] [-Mesh /Game/…]
param([Parameter(Mandatory)][string]$Dsweat, [string]$Glb = '', [string]$Nom = '', [string]$Mesh = '', [string]$MeshType = '',
      [string]$Report = '', [string]$Engine = 'H:\Unreal_Engine_5.8\UE_5.9\Engine')
$copie = (Join-Path $PSScriptRoot '..\..\unreal\target\Raider' | Resolve-Path).Path
$env:TEMP = "$copie\Temp"; $env:TMP = "$copie\Temp"
if (-not $Mesh) { $Mesh = "/Game/DropSweatEssai/$Nom" }
if (-not $Report) { $Report = [IO.Path]::ChangeExtension((Resolve-Path $Dsweat).Path, '.bind.json') }
$a = @("$copie\Project\KergDemo.uproject", '-run=DropSweatBind', "-Dsweat=$((Resolve-Path $Dsweat).Path)", "-Mesh=$Mesh",
       '-Dest=/Game/DropSweatEssai', "-Report=$Report", '-unattended', '-nosplash', '-nop4',
       '-DDC=(InstalledProjectPak,InstalledEnginePak,Local)', "-LocalDataCachePath=$copie\DerivedDataCache", "-UserDir=$copie\UserDataQA")
if ($Glb) { $a += "-Glb=$((Resolve-Path $Glb).Path)" }
if ($MeshType) { $a += "-MeshType=$MeshType" }
& "$Engine\Binaries\Win64\UnrealEditor-Cmd.exe" @a | Select-String -Pattern 'DropSweatBind' | ForEach-Object { Write-Host $_.Line }
Write-Host "commandlet : code $LASTEXITCODE"
