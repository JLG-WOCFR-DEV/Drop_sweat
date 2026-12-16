# Lot 6.3c : matériau d'essai du porteur visible, créé dans la copie de Raider seulement (/Game/DropSweatEssai, jamais
# versionné). Film d'eau translucide piloté par MF_DropSweat_Wetness : opacité = Wet × 0,55, rugosité basse, éclairage
# de surface par pixel (reflets), poussé de 0,8 mm le long de la normale pour ne pas se battre avec la pierre.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier>
import unreal

mel = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary
dossier, nom = '/Game/DropSweatEssai', 'M_EssaiFilmHumide'
if eal.does_asset_exist(dossier + '/' + nom): eal.delete_asset(dossier + '/' + nom)
m = unreal.AssetToolsHelpers.get_asset_tools().create_asset(nom, dossier, unreal.Material, unreal.MaterialFactoryNew())
m.set_editor_property('blend_mode', unreal.BlendMode.BLEND_TRANSLUCENT)
m.set_editor_property('shading_model', unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
m.set_editor_property('translucency_lighting_mode', unreal.TranslucencyLightingMode.TLM_SURFACE_PER_PIXEL_LIGHTING)
m.set_editor_property('two_sided', False)

fn = unreal.load_asset('/DropSweat/Materials/MF_DropSweat_Wetness')
call = mel.create_material_expression(m, unreal.MaterialExpressionMaterialFunctionCall, -700, 0)
call.set_editor_property('material_function', fn)
couleur = mel.create_material_expression(m, unreal.MaterialExpressionConstant3Vector, -1000, -100)
couleur.set_editor_property('constant', unreal.LinearColor(0.02, 0.025, 0.03, 1))
rugo = mel.create_material_expression(m, unreal.MaterialExpressionConstant, -1000, 0)
rugo.set_editor_property('r', 0.05)
ok = [mel.connect_material_expressions(couleur, '', call, 'BaseColor'), mel.connect_material_expressions(rugo, '', call, 'Roughness')]
ok += [mel.connect_material_property(call, 'BaseColor', unreal.MaterialProperty.MP_BASE_COLOR),
       mel.connect_material_property(call, 'Roughness', unreal.MaterialProperty.MP_ROUGHNESS),
       mel.connect_material_property(call, 'Normal', unreal.MaterialProperty.MP_NORMAL)]
gain = mel.create_material_expression(m, unreal.MaterialExpressionConstant, -500, 200)
gain.set_editor_property('r', 0.55)
mul = mel.create_material_expression(m, unreal.MaterialExpressionMultiply, -300, 200)
ok += [mel.connect_material_expressions(call, 'Wet', mul, 'A'), mel.connect_material_expressions(gain, '', mul, 'B'),
       mel.connect_material_property(mul, '', unreal.MaterialProperty.MP_OPACITY)]
nrm = mel.create_material_expression(m, unreal.MaterialExpressionVertexNormalWS, -500, 400)
pousse = mel.create_material_expression(m, unreal.MaterialExpressionConstant, -500, 500)
pousse.set_editor_property('r', 0.08)
mul2 = mel.create_material_expression(m, unreal.MaterialExpressionMultiply, -300, 400)
ok += [mel.connect_material_expressions(nrm, '', mul2, 'A'), mel.connect_material_expressions(pousse, '', mul2, 'B'),
       mel.connect_material_property(mul2, '', unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)]
mel.recompile_material(m)
eal.save_loaded_asset(m)
unreal.log('DropSweatFilm : liens %s, %s' % (ok, m.get_path_name()))
