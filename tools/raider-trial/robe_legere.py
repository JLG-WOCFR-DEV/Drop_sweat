"""Lot 7.6i : robe simulée avec moins de sommets. Écrit /Game/DropSweatEssai/CA_Robe_<colonnes>, sans enregistrer la robe d'origine.
À lancer éditeur fermé, comme materiau_sol.py : -run=pythonscript -script=<ce fichier> -NullRHI. ROBE_COLONNES=72 (défaut, robe choisie), 64 ou 48.
Le maillage caché du calcul est une grille fermée de 96 colonnes sur 49 rangées : elle est relue, puis réduite. Le maillage affiché ne change pas."""
import math
import os
from collections import Counter, defaultdict

import unreal

SOURCE = '/Game/Spring/Locomotion_v67/'
COLONNES = int(os.environ.get('ROBE_COLONNES', '72'))
RANGEES = COLONNES // 2 + 1
CIBLE = f'/Game/DropSweatEssai/CA_Robe_{COLONNES}'


def lire_rangees(points, indices):
    """Rangées de la grille, du bas vers la taille : le bord du bas, puis de proche en proche."""
    voisins, aretes, bord = defaultdict(set), Counter(), defaultdict(list)
    for k in range(0, len(indices), 3):
        t = indices[k:k + 3]
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            voisins[a].add(b); voisins[b].add(a); aretes[(min(a, b), max(a, b))] += 1
    for (a, b), n in aretes.items():
        if n == 1: bord[a].append(b); bord[b].append(a)
    rang = [min(bord, key=lambda i: points[i][2])]; rang.append(bord[rang[0]][0])
    while True:
        suivant = next(q for q in bord[rang[-1]] if q != rang[-2])
        if suivant == rang[0]: break
        rang.append(suivant)
    rangees, vus = [rang], set(rang)
    while len(vus) < len(points):
        rang = [min((q for q in voisins[i] if q not in vus), key=lambda q: math.dist(points[i], points[q])) for i in rangees[-1]]
        if len(set(rang)) != len(rang): raise RuntimeError('le maillage simulé n\'est plus une grille : rien n\'est écrit')
        rangees.append(rang); vus |= set(rang)
    aller = any((indices[k + j], indices[k + (j + 1) % 3]) == (rangees[0][0], rangees[0][1]) for k in range(0, len(indices), 3) for j in range(3))
    return [[points[i] for i in r] for r in rangees], aller


def reduire(ligne, n, fermee):
    """n points répartis sur la ligne, en droite ligne entre deux sommets d'origine."""
    m = len(ligne); sortie = []
    for k in range(n):
        x = k * m / n if fermee else k * (m - 1) / (n - 1); i = int(x); f = x - i
        a = ligne[i % m]; b = ligne[(i + 1) % m] if fermee else ligne[min(i + 1, m - 1)]
        sortie.append([p + (q - p) * f for p, q in zip(a, b)])
    return sortie


def remplacer(maillage, rangees, aller):
    """Remplace le maillage simulé en mémoire seulement, puis calcule ses normales."""
    colonnes = [reduire(c, RANGEES, False) for c in zip(*[reduire(r, COLONNES, True) for r in rangees])]
    d = maillage.create_static_mesh_description(); d.empty(); groupe = d.create_polygon_group(); s = {}
    for j in range(RANGEES):
        for i in range(COLONNES):
            v = d.create_vertex(); d.set_vertex_position(v, unreal.Vector(*colonnes[i][j])); s[i, j] = d.create_vertex_instance(v)
    for j in range(RANGEES - 1):
        for i in range(COLONNES):
            a, b, c, e = s[i, j], s[(i + 1) % COLONNES, j], s[(i + 1) % COLONNES, j + 1], s[i, j + 1]
            for x, y, z in ((a, b, c), (a, c, e)): d.create_triangle(groupe, [x, y, z] if aller else [x, z, y])
    maillage.build_from_static_mesh_descriptions([d], False, True)
    outils = unreal.GeometryScript_AssetUtils; m = unreal.DynamicMesh()
    outils.copy_mesh_from_static_mesh_v2(maillage, m, unreal.GeometryScriptCopyMeshFromAssetOptions(), unreal.GeometryScriptMeshReadLOD())
    o = unreal.GeometryScriptSplitNormalsOptions(); o.set_editor_property('split_by_opening_angle', False); o.set_editor_property('split_by_face_group', False)
    unreal.GeometryScript_Normals.compute_split_normals(m, o, unreal.GeometryScriptCalculateNormalsOptions())
    outils.copy_mesh_to_static_mesh(m, maillage, unreal.GeometryScriptCopyMeshToAssetOptions(), unreal.GeometryScriptMeshWriteLOD())


def main():
    if unreal.EditorAssetLibrary.does_asset_exist(CIBLE): raise RuntimeError(CIBLE + ' existe déjà : rien n\'est écrit')
    maillage = unreal.load_asset(SOURCE + 'SM_Spring_Simulation_Fine'); graphe = unreal.load_asset(SOURCE + 'DF_Spring_Skirt')
    if not maillage or not graphe: raise RuntimeError('robe d\'origine absente de ' + SOURCE)
    r = unreal.ProceduralMeshLibrary.get_section_from_static_mesh(maillage, 0, 0)
    rangees, aller = lire_rangees([(p.x, p.y, p.z) for p in r[0]], list(r[1]))
    remplacer(maillage, rangees, aller)
    robe = unreal.EditorAssetLibrary.duplicate_asset(SOURCE + 'CA_Spring_Skirt', CIBLE)
    if not unreal.DataflowBlueprintLibrary.evaluate_dataflow(graphe, robe): raise RuntimeError('calcul de la robe refusé')
    if not unreal.EditorAssetLibrary.save_loaded_asset(robe, False): raise RuntimeError('robe non enregistrée')
    unreal.log(f'robe : {len(rangees)} x {len(rangees[0])} sommets, réduite à {RANGEES} x {COLONNES}, écrite dans {CIBLE}')


main()
