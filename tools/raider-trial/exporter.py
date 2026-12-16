# Lot 6.3c : exporte en GLB des maillages de la copie de Raider (plugin moteur GLTFExporter), sans rien sauvegarder.
# Lancé par : UnrealEditor-Cmd <copie>/Project/KergDemo.uproject -run=pythonscript -script=<ce fichier>
# Entrée : EXPORT_LISTE = « /Game/chemin.Asset=sortie.glb;… », EXPORT_OUT = dossier. Sortie : EXPORT_OUT/export.json.
import unreal, json, os
from pathlib import Path

out = Path(os.environ['EXPORT_OUT']); out.mkdir(parents=True, exist_ok=True)
rapport = []
opts = unreal.GLTFExportOptions()
opts.set_editor_property('bake_material_inputs', unreal.GLTFMaterialBakeMode.DISABLED)
opts.set_editor_property('default_level_of_detail', 0)
opts.set_editor_property('export_source_model', True)
opts.set_editor_property('export_vertex_skin_weights', True)
opts.set_editor_property('export_vertex_colors', False)
opts.set_editor_property('export_morph_targets', False)
opts.set_editor_property('export_animation_sequences', False)
opts.set_editor_property('texture_image_format', unreal.GLTFTextureImageFormat.NONE)
opts.set_editor_property('export_preview_mesh', False)
for item in filter(None, os.environ['EXPORT_LISTE'].split(';')):
    chemin, nom = item.split('=')
    r = {'asset': chemin, 'glb': str(out / nom)}
    try:
        a = unreal.load_asset(chemin)
        if not a: raise RuntimeError('asset introuvable')
        r['classe'] = a.get_class().get_name()
        if isinstance(a, unreal.StaticMesh):
            try:
                r['nanite'] = bool(a.get_editor_property('nanite_settings').enabled)
                r['lod0_sommets'] = a.get_num_vertices(0); r['sections'] = a.get_num_sections(0)
                b = a.get_bounding_box(); r['bornes_cm'] = [[b.min.x, b.min.y, b.min.z], [b.max.x, b.max.y, b.max.z]]
            except Exception as e:
                r['meta'] = repr(e)
        ok = unreal.GLTFExporter.export_to_gltf(a, str(out / nom), opts, set())
        msgs = None
        if isinstance(ok, tuple): ok, msgs = ok
        r['ok'] = bool(ok)
        if msgs is not None:
            try: r['messages'] = {k: [str(x) for x in msgs.get_editor_property(k)] for k in ('errors', 'warnings')}
            except Exception: pass
        r['octets'] = (out / nom).stat().st_size if (out / nom).exists() else 0
    except Exception as e:
        r['ok'] = False; r['erreur'] = repr(e)
    rapport.append(r); unreal.log('DropSweatExport : ' + json.dumps(r, ensure_ascii=False))
(out / 'export.json').write_text(json.dumps(rapport, indent=1, ensure_ascii=False), encoding='utf-8')
