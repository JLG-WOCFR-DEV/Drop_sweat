# Lot 6.4h : sols mouillés d'essai, créés dans la copie de Raider seulement (/Game/DropSweatEssai, jamais versionnée).
# Gravier, terre et terrasse ignorent la météo de Raider. Ce script duplique leur matériau et y ajoute l'humidité du sol
# (MPC_Meteo.Wetness, W) : couleur × lerp(1, GroundTint, W), rugosité × lerp(1, GroundRough, saturate(2W − 1)). L'éclat part
# donc à mi-séchage, la teinte à la fin (même ordre que 6.4b). W = 0 redonne le matériau d'origine.
# SOL_INSTALLER=1 : installe pour de bon au lieu de faire des copies d'essai. Les 4 instances d'origine changent de parent, le
# matériau des allées et la teinte de la façade (0,80 -> 0,70, lot 6.4g) sont modifiés sur place ; aucun acteur ni niveau touché.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier> -AllowCommandletRendering
import os
import unreal

mel, eal, MP = unreal.MaterialEditingLibrary, unreal.EditorAssetLibrary, unreal.MaterialProperty
INSTALLER = os.environ.get('SOL_INSTALLER') == '1'
ESSAI, V57 = '/Game/RaiderV17/Meteo/SolMouille/' if INSTALLER else '/Game/DropSweatEssai/', '/Game/Kerguehennec_v57/Assets/Kerguehennec_unreal_v57/Materials/'
# matériau : (GroundTint, GroundRough)
# gravier et terre presque mats : à 0,75, le soleil à contre-jour efface le grain et rend le sol trempé plus clair que sec
SOLS = {'Gravier_reference_PCRS_008': (.60, .92), 'Gravier_reference_PCRS_011': (.60, .92), 'Cour_terre_001': (.60, .92), 'Terrasse_blanche': (.70, .55)}
GLTF = '/InterchangeAssets/gltf/M_Default'
mpc = unreal.load_asset('/Game/RaiderV17/Meteo/MPC_Meteo')
registre = unreal.AssetRegistryHelpers.get_asset_registry()
registre.scan_paths_synchronous(['/InterchangeAssets'], True)  # pas encore indexé dans un commandlet


def mouiller(m):
    ok = []

    def n(classe, y, **reglages):
        e = mel.create_material_expression(m, getattr(unreal, 'MaterialExpression' + classe), 900, y)
        for k, v in reglages.items(): e.set_editor_property(k, v)
        return e

    def lien(a, b, entree, sortie=''): ok.append(mel.connect_material_expressions(a, sortie, b, entree))

    w = n('CollectionParameter', -500, collection=mpc, parameter_name='Wetness')
    teinte_w, double, eclat_w = n('Saturate', -400), n('Multiply', -300, const_b=2.0), n('Saturate', -100)
    moins = n('Subtract', -200, const_b=1.0)
    lien(w, teinte_w, ''); lien(teinte_w, double, 'A'); lien(double, moins, 'A'); lien(moins, eclat_w, '')
    for prop, nom, alpha, y in ((MP.MP_BASE_COLOR, 'GroundTint', teinte_w, 0), (MP.MP_ROUGHNESS, 'GroundRough', eclat_w, 400)):
        src, sortie = mel.get_material_property_input_node(m, prop), mel.get_material_property_input_node_output_name(m, prop)
        p, l, x = n('ScalarParameter', y, parameter_name=nom, default_value=.7), n('LinearInterpolate', y + 100, const_a=1.0), n('Multiply', y + 200)
        lien(p, l, 'B'); lien(alpha, l, 'Alpha'); lien(src, x, 'A', sortie); lien(l, x, 'B')
        ok.append(mel.connect_material_property(x, '', prop))
    mel.recompile_material(m); eal.save_loaded_asset(m)
    return all(ok)


CHEMIN, FACADE = '/Game/Kerguehennec_PaysageTemoin/M_Chemin_Gravier', '/Game/RaiderV17/Meteo/ExteriorWetness/M_Exterieur_BandesPierre_R1_Wet'
if INSTALLER:
    touches = [V57 + n for n in SOLS] + [CHEMIN, FACADE]
    absents = [p for p in touches if not eal.does_asset_exist(p)]
    if absents: raise RuntimeError('rien fait, absents : %s' % absents)
    if eal.does_asset_exist(ESSAI + 'M_Sol_Mouille'): raise RuntimeError('rien fait, déjà installé')
    teinte_facade = [e for e in mel.get_material_expressions(unreal.load_asset(FACADE)) if str(e.get_editor_property('desc')) == 'Base color wet scale']
    if len(teinte_facade) != 1: raise RuntimeError('rien fait, nœud de teinte de la façade introuvable')
for nom in [] if INSTALLER else ['M_Sol_Mouille', 'M_Chemin_Gravier'] + list(SOLS):
    if eal.does_asset_exist(ESSAI + nom): eal.delete_asset(ESSAI + nom)
m = eal.duplicate_asset(GLTF, ESSAI + 'M_Sol_Mouille')
ok, parents = [mouiller(m)], {}
for nom, (teinte, rugo) in SOLS.items():
    i = unreal.load_asset(V57 + nom) if INSTALLER else eal.duplicate_asset(V57 + nom, ESSAI + nom)
    # instance > parent intermédiaire (réglages d'opacité) > M_Default : le parent intermédiaire est dupliqué aussi
    parent = i.get_editor_property('parent')
    if parent.get_base_material().get_path_name() != GLTF + '.M_Default': raise RuntimeError('parent inattendu : ' + nom)
    if isinstance(parent, unreal.MaterialInstanceConstant):
        if parent.get_editor_property('parent') != parent.get_base_material(): raise RuntimeError('chaîne trop longue : ' + nom)
        copie = ESSAI + 'Sol_' + parent.get_name()
        if copie not in parents:
            if eal.does_asset_exist(copie): eal.delete_asset(copie)
            parents[copie] = eal.duplicate_asset(str(parent.get_path_name()).split('.')[0], copie)
            mel.set_material_instance_parent(parents[copie], m); mel.update_material_instance(parents[copie]); eal.save_loaded_asset(parents[copie])
        mel.set_material_instance_parent(i, parents[copie])
    else: mel.set_material_instance_parent(i, m)
    mel.set_material_instance_scalar_parameter_value(i, 'GroundTint', teinte)
    mel.set_material_instance_scalar_parameter_value(i, 'GroundRough', rugo)
    mel.update_material_instance(i); eal.save_loaded_asset(i)
# les allées ont leur propre matériau, sans instance
c = unreal.load_asset(CHEMIN) if INSTALLER else eal.duplicate_asset(CHEMIN, ESSAI + 'M_Chemin_Gravier'); ok.append(mouiller(c))
for e in mel.get_material_expressions(c):
    if isinstance(e, unreal.MaterialExpressionScalarParameter) and str(e.get_editor_property('parameter_name')) in ('GroundTint', 'GroundRough'):
        e.set_editor_property('default_value', SOLS['Gravier_reference_PCRS_011'][0 if 'Tint' in str(e.get_editor_property('parameter_name')) else 1])
mel.recompile_material(c); eal.save_loaded_asset(c)
if INSTALLER:
    teinte_facade[0].set_editor_property('const_b', .70); f = unreal.load_asset(FACADE)
    mel.recompile_material(f); eal.save_loaded_asset(f)
unreal.log('DropSweatSol : %s, liens %s, parents %s' % ('installé' if INSTALLER else 'copies d\'essai', ok, sorted(parents)))
