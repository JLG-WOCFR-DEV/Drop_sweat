# Lot 7.6c : pied de mur d'essai, créé dans la copie de Raider seulement (/Game/DropSweatEssai, jamais versionnée). Importe
# le soubassement découpé (BOUE_GLB, voir docs/integration/raider/README.md) et duplique le matériau du mur en insérant
# MF_DropSweat_Mud entre ses sorties (couleur, rugosité, normale) et le matériau. Le porteur est poussé de 0,3 mm le long de
# la normale pour ne pas se battre avec le mur, à la même place. À Mud 0, il a l'aspect du mur.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier> -AllowCommandletRendering
import os
import unreal

mel, eal, MP = unreal.MaterialEditingLibrary, unreal.EditorAssetLibrary, unreal.MaterialProperty
# posé par le niveau sur ce mur (le maillage lui-même porte un autre matériau, glTF)
SOURCE = '/Game/RaiderV17/Meteo/ExteriorWetness/MI_Pierre_calcaire_Photo_Bandes_Wet'
DOSSIER = '/Game/DropSweatEssai/'
MAT, INST, MAILLAGE = DOSSIER + 'M_EssaiBoue', DOSSIER + 'MI_EssaiBoue', DOSSIER + 'SM_EssaiPiedMur'
for p in (INST, MAT, MAILLAGE):
    if eal.does_asset_exist(p): eal.delete_asset(p)

t = unreal.AssetImportTask()
for k, v in dict(filename=os.environ['BOUE_GLB'], destination_path=DOSSIER + 'Import', automated=True, replace_existing=True, save=False).items(): t.set_editor_property(k, v)
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([t])
maillages = [a for a in (unreal.load_asset(p) for p in t.get_editor_property('imported_object_paths')) if isinstance(a, unreal.StaticMesh)]
if len(maillages) != 1: raise RuntimeError('un maillage attendu : %s' % t.get_editor_property('imported_object_paths'))
sm = eal.duplicate_asset(maillages[0].get_path_name().split('.')[0], MAILLAGE)

src = unreal.load_asset(SOURCE)
m = eal.duplicate_asset(src.get_base_material().get_path_name().split('.')[0], MAT)
call = mel.create_material_expression(m, unreal.MaterialExpressionMaterialFunctionCall, 600, 0)
call.set_editor_property('material_function', unreal.load_asset('/DropSweat/Materials/MF_DropSweat_Mud'))
liens = []
for prop, nom in ((MP.MP_BASE_COLOR, 'BaseColor'), (MP.MP_ROUGHNESS, 'Roughness'), (MP.MP_NORMAL, 'Normal')):
    n = mel.get_material_property_input_node(m, prop); sortie = mel.get_material_property_input_node_output_name(m, prop)
    liens += [mel.connect_material_expressions(n, sortie, call, nom), mel.connect_material_property(call, nom, prop)]
nrm = mel.create_material_expression(m, unreal.MaterialExpressionVertexNormalWS, 400, 500)
mul = mel.create_material_expression(m, unreal.MaterialExpressionMultiply, 600, 500)
mul.set_editor_property('const_b', 0.03)
liens += [mel.connect_material_expressions(nrm, '', mul, 'A'), mel.connect_material_property(mul, '', MP.MP_WORLD_POSITION_OFFSET)]
mel.recompile_material(m)
eal.save_loaded_asset(m)
i = eal.duplicate_asset(src.get_path_name().split('.')[0], INST)
mel.set_material_instance_parent(i, m)
mel.update_material_instance(i)
eal.save_loaded_asset(i)
sm.set_material(0, i)
eal.save_loaded_asset(sm)
b = sm.get_bounding_box()
unreal.log('DropSweatBoue : liens %s, mur %s, bornes %s %s' % (liens, src.get_name(), b.min, b.max))
if not all(liens): raise RuntimeError('liaison manquante')
