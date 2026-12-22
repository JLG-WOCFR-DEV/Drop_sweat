# Lot 6.4g : façade mouillée d'essai, créée dans la copie de Raider seulement (/Game/DropSweatEssai, jamais versionnée).
# Raider assombrit déjà ses 171 emplacements de pierre et d'enduit avec l'humidité du sol (MPC_Meteo.Wetness), par une
# constante : couleur × 0,80 au plus. Ce script duplique ce matériau et ses 5 instances, et remplace la constante par le
# paramètre RainTint (0,80 par défaut, donc image inchangée). À lancer avant materiau_pierre.py.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier> -AllowCommandletRendering
import unreal

mel, eal = unreal.MaterialEditingLibrary, unreal.EditorAssetLibrary
DOSSIER, ESSAI = '/Game/RaiderV17/Meteo/ExteriorWetness/', '/Game/DropSweatEssai/'
MASTER = 'M_Exterieur_BandesPierre_R1_Wet'
INSTANCES = ['MI_Enduit_facade_Photo_Bandes_Wet', 'MI_Pierre_-_aplat_sans_texture_Photo_Bandes_Wet', 'MI_Pierre_calcaire_Photo_Bandes_Wet',
             'MI_Pierre_claire_Photo_Bandes_Wet', 'MI_Pierre_claire1_Photo_Bandes_Wet']
for n in INSTANCES + [MASTER]:
    if eal.does_asset_exist(ESSAI + n): eal.delete_asset(ESSAI + n)
m = eal.duplicate_asset(DOSSIER + MASTER, ESSAI + MASTER)
teintes = [e for e in mel.get_material_expressions(m) if str(e.get_editor_property('desc')) == 'Base color wet scale']
if len(teintes) != 1: raise RuntimeError('nœud de teinte introuvable : %d' % len(teintes))
p = mel.create_material_expression(m, unreal.MaterialExpressionScalarParameter, -400, -400)
p.set_editor_property('parameter_name', 'RainTint')
p.set_editor_property('default_value', teintes[0].get_editor_property('const_b'))
ok = mel.connect_material_expressions(p, '', teintes[0], 'B')
mel.recompile_material(m)
eal.save_loaded_asset(m)
for n in INSTANCES:
    i = eal.duplicate_asset(DOSSIER + n, ESSAI + n)
    mel.set_material_instance_parent(i, m)
    mel.update_material_instance(i)
    eal.save_loaded_asset(i)
unreal.log('DropSweatFacade : lien %s, constante %.3f, %d instances' % (ok, p.get_editor_property('default_value'), len(INSTANCES)))
