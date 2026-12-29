# Lot 7.6d : boue sur la tenue du personnage. Insère MF_DropSweat_Mud à la fin des cinq matériaux humides que le jeu pose sur la
# robe, les collants et les bottes (/Game/RaiderHumidite_v13/W13_*, chargés par SpringWetness.h). Modifie ces fichiers sur place :
# sauvegarder le projet avant. À Mud 0, valeur par défaut, l'aspect ne change pas. S'arrête sans rien changer si un fichier
# manque ou si la boue est déjà là.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier> -AllowCommandletRendering
import unreal

mel, MP = unreal.MaterialEditingLibrary, unreal.MaterialProperty
fn = unreal.load_asset('/DropSweat/Materials/MF_DropSweat_Mud')
mats = [unreal.load_asset('/Game/RaiderHumidite_v13/W13_M_Spring_' + n) for n in ('Lace', 'Mint', 'Ribbon', 'SoftBlackLeather', 'Tights')]
if not fn or not all(mats): raise RuntimeError('fichier manquant')
for m in mats:
    if 'DropSweat_Mud' in [str(n) for n in mel.get_scalar_parameter_names(m)]: raise RuntimeError('déjà fait : ' + m.get_name())
    # normale absente du matériau : la fonction part alors de la surface lisse
    if mel.get_material_property_input_node(m, MP.MP_NORMAL): raise RuntimeError('normale inattendue : ' + m.get_name())
for m in mats:
    call = mel.create_material_expression(m, unreal.MaterialExpressionMaterialFunctionCall, 600, 0)
    call.set_editor_property('material_function', fn)
    liens = []
    for prop, nom in ((MP.MP_BASE_COLOR, 'BaseColor'), (MP.MP_ROUGHNESS, 'Roughness')):
        n = mel.get_material_property_input_node(m, prop); sortie = mel.get_material_property_input_node_output_name(m, prop)
        liens += [mel.connect_material_expressions(n, sortie, call, nom), mel.connect_material_property(call, nom, prop)]
    liens.append(mel.connect_material_property(call, 'Normal', MP.MP_NORMAL))
    if not all(liens): raise RuntimeError('liaison manquante : %s %s' % (m.get_name(), liens))
    mel.recompile_material(m)
for m in mats: unreal.EditorAssetLibrary.save_loaded_asset(m)
unreal.log('DropSweatTenue : %d matériaux' % len(mats))
