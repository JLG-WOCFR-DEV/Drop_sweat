# Lot 6.4b : pierre d'essai, créée dans la copie de Raider seulement (/Game/DropSweatEssai, jamais versionnée). Duplique
# le matériau de façade de Raider et insère MF_DropSweat_Wetness entre ses sorties (couleur, rugosité, normale) et le
# matériau. Le modèle Default Lit est gardé : l'éclat du film ne passe que par la rugosité. Le porteur est poussé de
# 0,3 mm le long de la normale pour ne pas se battre avec la pierre d'origine, à la même place.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier> -AllowCommandletRendering
import unreal

mel, eal, MP = unreal.MaterialEditingLibrary, unreal.EditorAssetLibrary, unreal.MaterialProperty
# version d'essai de la façade (materiau_facade.py) si elle existe : l'appui suit alors la même teinte que le mur
SOURCE = '/Game/DropSweatEssai/MI_Pierre_claire_Photo_Bandes_Wet'
if not eal.does_asset_exist(SOURCE): SOURCE = '/Game/RaiderV17/Meteo/ExteriorWetness/MI_Pierre_claire_Photo_Bandes_Wet'
MAT, INST = '/Game/DropSweatEssai/M_EssaiPierre', '/Game/DropSweatEssai/MI_EssaiPierre'
for p in (INST, MAT):
    if eal.does_asset_exist(p): eal.delete_asset(p)
src = unreal.load_asset(SOURCE)
m = eal.duplicate_asset(src.get_base_material().get_path_name().split('.')[0], MAT)
call = mel.create_material_expression(m, unreal.MaterialExpressionMaterialFunctionCall, 600, 0)
call.set_editor_property('material_function', unreal.load_asset('/DropSweat/Materials/MF_DropSweat_Wetness'))
liens = []
for prop, nom in ((MP.MP_BASE_COLOR, 'BaseColor'), (MP.MP_ROUGHNESS, 'Roughness'), (MP.MP_NORMAL, 'Normal')):
    n = mel.get_material_property_input_node(m, prop); sortie = mel.get_material_property_input_node_output_name(m, prop)
    liens += [mel.connect_material_expressions(n, sortie, call, nom), mel.connect_material_property(call, nom, prop)]
nrm = mel.create_material_expression(m, unreal.MaterialExpressionVertexNormalWS, 400, 500)
pousse = mel.create_material_expression(m, unreal.MaterialExpressionConstant, 400, 600)
pousse.set_editor_property('r', 0.03)
mul = mel.create_material_expression(m, unreal.MaterialExpressionMultiply, 600, 500)
liens += [mel.connect_material_expressions(nrm, '', mul, 'A'), mel.connect_material_expressions(pousse, '', mul, 'B'),
          mel.connect_material_property(mul, '', MP.MP_WORLD_POSITION_OFFSET)]
mel.recompile_material(m)
eal.save_loaded_asset(m)
i = eal.duplicate_asset(SOURCE, INST)
mel.set_material_instance_parent(i, m)
mel.update_material_instance(i)
eal.save_loaded_asset(i)
unreal.log('DropSweatPierre : liens %s, %s <- %s' % (liens, i.get_path_name(), i.get_editor_property('parent').get_path_name()))
