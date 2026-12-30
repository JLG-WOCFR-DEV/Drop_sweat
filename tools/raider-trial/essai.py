# Lot 6.3c : script exécuté DANS la copie de Raider (-ExecCmds=py), lancé par tools/raider-trial/lancer.mjs.
# Sorties : ESSAI_OUT/essai.json et ESSAI_OUT/captures/*.png. Pont QA de ADemoVisit : ESSAI_PONT (sans extension).
# Écrit comme un générateur : chaque « yield » rend la main au jeu pour une image. Ne sauvegarde rien dans le projet.
import unreal, json, time, traceback, os
from pathlib import Path

OUT = Path(os.environ['ESSAI_OUT']); CAP = OUT / 'captures'; CAP.mkdir(parents=True, exist_ok=True)
PONT = Path(os.environ['ESSAI_PONT']); MODE = os.environ.get('ESSAI_MODE', 'temoin')
R = {'mode': MODE, 'passed': False, 'captures': [], 'log': [], 'releves': {}}
S = {'t': 0.0, 'wall': time.monotonic()}


def save():
    (OUT / 'essai.json').write_text(json.dumps(R, indent=1, default=str, ensure_ascii=False), encoding='utf-8')


def note(cle, val):
    R['releves'][cle] = val; save()


def log(*a):
    R['log'].append(' '.join(str(x) for x in a)); save()


def state():
    try: return json.loads(PONT.with_suffix('.json').read_text(encoding='utf-8-sig'))
    except Exception: return {}


def wait(sec):
    t = S['t'] + sec
    while S['t'] < t: yield


def cmd(action, **kw):
    """Une commande à la fois ; attend l'accusé du pont (seq), 5 s au plus."""
    seq = time.time_ns() // 1000; kw.update(action=action, seq=seq)
    p = PONT.with_suffix('.command.json'); tmp = p.with_suffix('.tmp')
    tmp.write_text(json.dumps(kw), encoding='utf-8'); tmp.replace(p)
    t = S['t'] + 5
    while S['t'] < t:
        if state().get('seq') == seq: break
        yield
    else:
        log('sans accusé', json.dumps(kw))
    yield from wait(0.25)


def console(c):
    unreal.SystemLibrary.execute_console_command(S['world'], c, S['pc'])


def capture(name):
    p = CAP / (name + '.png')
    if p.exists(): p.unlink()
    console('Shot filename=' + p.as_posix() + ' -nosuffix')
    t = S['t'] + 15
    while S['t'] < t and not p.exists(): yield
    yield from wait(0.5)
    R['captures'].append(p.name); save()


def vec(v):
    return [round(v.x, 1), round(v.y, 1), round(v.z, 1)]


# ---------------------------------------------------------------- modes

def temoin():
    """Démarre, joue, une capture au lieu de départ, relevé d'état."""
    q = state()
    note('etat', {k: q.get(k) for k in ('map', 'fps', 'position', 'camera_position', 'third', 'camera_fov', 'hour', 'body', 'cloth', 'version')})
    note('weather_v17', q.get('weather_v17'))
    note('dropsweat_charge', hasattr(unreal, 'DropSweatComponent'))
    yield from capture('temoin-depart')
    yield from wait(5)
    note('fps_apres', state().get('fps'))


def decouverte():
    """Inventaire des maillages : fenêtres, corniches, appuis, personnage (bornes monde, matériaux)."""
    yield from temoin()
    w = S['world']; mots = os.environ.get('ESSAI_MOTS', 'Fenetre,F0,F1,F2,F3,F4,Vitr,Corni,Appui,Bandeau,Facade,Pierre,Chateau,Mur').split(',')
    smc = []
    for c in unreal.ObjectIterator(unreal.StaticMeshComponent):
        try:
            if c.get_world() != w: continue
            m = c.get_editor_property('static_mesh')
            if not m: continue
            path = m.get_path_name(); own = c.get_owner()
            o, e, r = unreal.SystemLibrary.get_component_bounds(c)
            mats = [x.get_path_name().split('.')[-1] if x else None for x in c.get_materials()]
            inst = c.get_instance_count() if isinstance(c, unreal.InstancedStaticMeshComponent) else 0
            tr = c.get_world_transform()
            smc.append({'t': vec(tr.translation), 'r': [round(x, 3) for x in (tr.rotation.rotator().roll, tr.rotation.rotator().pitch, tr.rotation.rotator().yaw)],
                        's': [round(x, 4) for x in (tr.scale3d.x, tr.scale3d.y, tr.scale3d.z)], 'mesh': path, 'owner': own.get_name() if own else None, 'comp': c.get_name(), 'cls': c.get_class().get_name(),
                        'o': vec(o), 'e': vec(e), 'mats': mats, 'inst': inst, 'vis': c.is_visible()})
        except Exception as ex:
            log('smc', repr(ex))
    (OUT / 'maillages.json').write_text(json.dumps(smc, ensure_ascii=False), encoding='utf-8')
    note('maillages', len(smc))
    sk = []
    for c in unreal.ObjectIterator(unreal.SkinnedMeshComponent):
        try:
            if c.get_world() != w: continue
            a = c.get_skinned_asset() if hasattr(c, 'get_skinned_asset') else c.get_editor_property('skeletal_mesh')
            o, e, r = unreal.SystemLibrary.get_component_bounds(c); own = c.get_owner()
            sk.append({'mesh': a.get_path_name() if a else None, 'owner': own.get_name() if own else None, 'comp': c.get_name(),
                       'cls': c.get_class().get_name(), 'o': vec(o), 'e': vec(e), 'vis': c.is_visible(),
                       'parent': c.get_attach_parent().get_name() if c.get_attach_parent() else None})
        except Exception as ex:
            log('sk', repr(ex))
    note('squelettes', sk)


# ---------------------------------------------------------------- essai des gouttes (lot 6.3c)

ESSAI = '/Game/DropSweatEssai/'
# Porteurs : maillages importés du glb découpé, dans le repère de l'asset d'origine (export puis import rendent les
# mêmes coordonnées), posés à la transformation de l'acteur d'origine (vantail SM_F32_Bas_G ; façade 0636 à l'origine).
# abri : point testé devant la façade (+Y), au-delà de l'avant-toit (tracés relevés par le mode « abri »).
# miroir : le vitrage de Raider est un plan à une face tourné vers l'intérieur (opaque, invisible depuis la cour) ; le
# bake pose donc les gouttes côté intérieur. Le plan étant en y = 0, l'échelle Y −1 le retourne sans le déplacer.
SUPPORTS = {
    'vitre': dict(mesh='SM_EssaiVitreF32', asset='DS_vitre_verre_lightRain', binding='DSB_vitre_verre_lightRain', loc=(407.7, 430.6, 125.8), abri=(0, 110, 0), miroir=True),
    'appui': dict(mesh='SM_EssaiAppuiF32', asset='DS_appui_F32_storm', binding='DSB_appui_F32_storm', loc=(0.0, 0.0, 0.0), abri=(0, 60, 0)),
}
VISAGE = dict(asset='DS_visage_sweat', binding='DSB_visage_sweat')
# Prises : caméra libre (flyto : œil, cap, inclinaison) ou caméra du jeu à distance donnée, face au personnage
PRISES = {
    'vitre-0.6m': ('vol', dict(x=444, y=490.6, z=165, value=-90, pitch=-5)),
    'appui-0.6m': ('vol', dict(x=480, y=515, z=152, value=-90, pitch=-37)),
    'perso-3.5m': ('tiers', 350),
    'perso-1.1m': ('tiers', 110),
}
CONDITIONS = {
    'orage': dict(preset='orage', hour=12, settle=20),
    'eclaircie': dict(preset='clair', hour=12, settle=4),
    'nuit': dict(preset='orage', hour=23, settle=15),
}


def charger(nom):
    a = unreal.load_object(None, ESSAI + nom + '.' + nom)
    if not a: raise RuntimeError('asset absent : ' + ESSAI + nom)
    return a


def poser(materiau=None):
    """Porteurs de la vitre et de l'appui, gouttes du visage ; rend le nombre de composants DropSweat posés."""
    w = S['world']; S['supports'] = {}
    for k, s in SUPPORTS.items():
        tr = unreal.Transform(unreal.Vector(*s['loc']), unreal.Rotator(0, 0, 0), unreal.Vector(1, -1 if s.get('miroir') else 1, 1))
        a = unreal.RaiderDropSweatSupport.spawn_support(w, tr, charger(s['mesh']), charger(s['asset']), charger(s['binding']), materiau)
        a.get_editor_property('weather_link').set_editor_property('shelter_probe_offset', unreal.Vector(*s['abri']))
        o, e, r = unreal.SystemLibrary.get_component_bounds(a.get_editor_property('carrier'))
        S['supports'][k] = a; note('porteur_' + k, {'o': vec(o), 'e': vec(e)})
    visage = None
    for c in unreal.ObjectIterator(unreal.SkeletalMeshComponent):
        try:
            if c.get_world() == w and c.get_name() == 'Face' and 'FaceMesh' in c.get_skinned_asset().get_path_name(): visage = c; break
        except Exception: pass
    if visage is None: log('visage introuvable : personnage non testé')
    else:
        d = unreal.RaiderDropSweatWeather.add_drops_to(visage, charger(VISAGE['asset']), charger(VISAGE['binding']), True)
        note('visage', {'composant': d.get_name() if d else None, 'acteur': visage.get_owner().get_name()})


def releve():
    try: return json.loads(unreal.RaiderDropSweatWeather.describe_drops(S['world']))
    except Exception as e: return repr(e)


def cvars():
    f = unreal.SystemLibrary.get_console_variable_float_value
    return {k: f(k) for k in ('r.ScreenPercentage', 'r.AntiAliasingMethod', 'r.DynamicGlobalIlluminationMethod', 'r.Nanite', 't.MaxFPS')}


def prise(nom, cond):
    kind, p = PRISES[nom]
    if kind == 'vol':
        yield from cmd('flyto', **p)
    else:
        q = state()
        if q.get('godmode') or S.get('tiers') is None:
            yield from cmd('teleport', x=0, y=1320, z=93, value=-90); yield from wait(1.5)
            if S.get('tiers') is None: S['tiers'] = float(state().get('zoom_target_cm') or 350)
        yield from cmd('look', value=90, pitch=-4)
        pas = (S['tiers'] - p) / 40.0
        if abs(pas) > 0.01: yield from cmd('zoom', value=pas); S['tiers'] = float(p)
    yield from wait(3.0)
    def effet(v):
        unreal.RaiderDropSweatWeather.set_drops_visible(S['world'], v)
        if S.get('film'):  # porteur visible : le film d'eau fait partie de l'effet
            for a in S['supports'].values(): a.get_editor_property('carrier').set_visibility(v, False)
    effet(False); yield from wait(0.4)
    yield from capture(f'{cond}-{nom}-sans')
    effet(True); yield from wait(0.4)
    yield from capture(f'{cond}-{nom}-avec')
    q = state()
    R['releves'].setdefault('prises', []).append({'prise': nom, 'condition': cond, 'gouttes': releve(),
        'camera': q.get('camera_position'), 'distance_cm': q.get('camera_distance_cm'), 'fov': q.get('camera_fov'),
        'visual_hidden': q.get('visual_hidden'), 'fps': q.get('fps'), 'pluie': (q.get('weather_v17') or {}).get('rain')})
    save()


def captures():
    note('cvars', cvars())
    yield from cmd('hour', value=12)
    yield from cmd('weather', preset='orage', transition=0)
    S['film'] = os.environ.get('ESSAI_PORTEUR') == 'film'
    poser(charger('M_EssaiFilmHumide') if S['film'] else None)
    yield from wait(2.0); note('apres_pose', releve())
    prises = os.environ.get('ESSAI_PRISES', ','.join(PRISES)).split(',')
    for cond in os.environ.get('ESSAI_CONDITIONS', ','.join(CONDITIONS)).split(','):
        c = CONDITIONS[cond]
        yield from cmd('hour', value=c['hour']); yield from cmd('weather', preset=c['preset'], transition=0)
        yield from wait(c['settle'])
        for nom in prises: yield from prise(nom, cond)
        if cond == 'eclaircie':  # remouiller avant la nuit
            yield from cmd('weather', preset='orage', transition=0); yield from wait(10)


def abri():
    """Tracés d'abri vers le haut (30 m, visibilité, comme AV17Weather::IsSheltered) devant la vitre et l'appui."""
    w = S['world']; out = []
    for nom, base in (('vitre', (444, 430.6, 316)), ('appui', (480, 467, 118)), ('cour', (0, 1320, 200))):
        for dy in (0, 30, 60, 110, 200):
            a = unreal.Vector(base[0], base[1] + dy, base[2]); b = unreal.Vector(base[0], base[1] + dy, base[2] + 3000)
            for complexe in (False, True):
                hit = unreal.SystemLibrary.line_trace_single(w, a, b, unreal.TraceTypeQuery.TRACE_TYPE_QUERY1, complexe, [],
                                                            unreal.DrawDebugTrace.NONE, True)
                h = hit[0] if isinstance(hit, tuple) else hit
                t = h.to_tuple() if h else None
                act = None
                try: act = t[9].get_name() if t and t[9] else None
                except Exception: pass
                comp = None
                try: comp = t[10].get_name() if t and t[10] else None
                except Exception: pass
                out.append({'support': nom, 'dy': dy, 'complexe': complexe, 'touche': bool(t and t[0]), 'acteur': act, 'composant': comp,
                            'z': round(t[4].z, 1) if t and t[0] else None})
    note('abri', out)
    yield from wait(0.5)


# Vues de mesure : celle de l'audit de Raider (Audit/performance_analysis.md, gouttes hors champ), la façade à 0,6 m
# (vitre et appui en LOD 0), le personnage à 1,1 m (visage en LOD 1)
VUES = {
    'audit': ('vol', dict(x=0, y=10500, z=850, value=-90, pitch=-12)),
    'facade': ('vol', dict(x=462, y=520, z=160, value=-90, pitch=-25)),
    'perso': ('tiers', 110),
}


def profil(etiquette, secondes):
    console('csvprofile STARTFILE=' + etiquette); console('csvprofile START')
    yield from wait(secondes)
    console('csvprofile STOP'); yield from wait(2.0)


def vue(nom):
    kind, p = VUES[nom]
    if kind == 'vol': yield from cmd('flyto', **p)
    else:
        yield from cmd('teleport', x=0, y=1320, z=93, value=-90); yield from wait(1.5)
        z = float(state().get('zoom_target_cm') or 350)
        yield from cmd('look', value=90, pitch=-4)
        if abs(z - p) > 1: yield from cmd('zoom', value=(z - p) / 40.0)


def perf():
    """Trois paires sans / avec, 15 s de csvprofile chacune, pluie 0,7, 12 h 30, sans plafond d'images."""
    secondes = float(os.environ.get('ESSAI_SECONDES', '15'))
    yield from cmd('raider_set', id='backgroundFPS', index=7)
    yield from cmd('cvar', name='t.MaxFPS', value='0')
    console('r.GPUCsvStatsEnabled 1')
    yield from cmd('hour', value=12.5)
    yield from cmd('weather', preset='pluie', transition=0)
    note('cvars', cvars())
    yield from wait(10)
    ordre = os.environ.get('ESSAI_ORDRE', 'sans,avec').split(',')
    for phase in ordre:
        if phase == 'avec' and not S.get('pose'):
            poser(); S['pose'] = True; yield from wait(3)
        for nom in VUES:
            yield from vue(nom); yield from wait(6)
            yield from profil(f'essai-{phase}-{nom}', secondes)
            R['releves'].setdefault('perf', []).append({'phase': phase, 'vue': nom, 'gouttes': releve(), 'etat': {k: state().get(k) for k in ('fps', 'camera_position', 'camera_distance_cm', 'godmode')}})
            save()
            yield from capture(f'perf-{phase}-{nom}')


def vitre():
    """Diagnostic de la vitre : gouttes masquées / visibles, vitrage de Raider caché, priorité de tri des gouttes relevée."""
    yield from cmd('hour', value=12); yield from cmd('weather', preset='orage', transition=0)
    S['film'] = False; poser(None)
    yield from wait(15)
    yield from cmd('flyto', **PRISES['vitre-0.6m'][1]); yield from wait(3)
    w = S['world']
    ism = [c for c in unreal.ObjectIterator(unreal.InstancedStaticMeshComponent) if c.get_world() == w and c.get_name().startswith('DropSweat')]
    note('ism', [{'nom': c.get_name(), 'parent': c.get_attach_parent().get_name() if c.get_attach_parent() else None, 'instances': c.get_instance_count(),
                  'visible': c.is_visible(), 'tri': c.get_editor_property('translucency_sort_priority')} for c in ism])
    vantail = [c for c in unreal.ObjectIterator(unreal.StaticMeshComponent) if c.get_world() == w and c.get_owner() and c.get_owner().get_name() == 'StaticMeshActor_268']
    mats = []
    for c in vantail:
        for m in c.get_materials():
            try: mats.append({'nom': m.get_name(), 'mode': str(m.get_base_material().get_editor_property('blend_mode'))})
            except Exception as e: mats.append(repr(e))
    note('vitrage', mats)
    unreal.RaiderDropSweatWeather.set_drops_visible(w, False); yield from wait(0.4); yield from capture('vitre-sans')
    unreal.RaiderDropSweatWeather.set_drops_visible(w, True); yield from wait(0.4); yield from capture('vitre-avec')
    for c in vantail: c.set_visibility(False, False)
    yield from wait(0.4); yield from capture('vitre-avec-sans-vitrage')
    unreal.RaiderDropSweatWeather.set_drops_visible(w, False); yield from wait(0.4); yield from capture('vitre-sans-sans-vitrage')
    unreal.RaiderDropSweatWeather.set_drops_visible(w, True)
    for c in vantail: c.set_visibility(True, False)
    for c in ism: c.set_translucent_sort_priority(10)
    yield from wait(0.4); yield from capture('vitre-avec-tri10')
    note('releve', releve())


# Lot 6.4b : la pierre de l'appui avec son vrai matériau (materiau_pierre.py), sous l'orage puis en train de sécher.
# « avant » : une seule horloge et la moyenne au niveau 2 ; « apres » : calcaire de HOST_MATERIALS et carte gardée de loin.
VUES_PIERRE = {
    '0.6m': dict(x=480, y=515, z=152, value=-90, pitch=-37),
    'rasant': dict(x=405, y=492, z=127, value=-12, pitch=-9),
    '3.5m': dict(x=480, y=812, z=190, value=-90, pitch=-13),
}
MATIERES = {
    'avant': dict(Porosity=.85, Darken=.55, Absorb=1, FilmCoat=.4),
    'apres': dict(Porosity=.85, Darken=.55, Absorb=4, FilmCoat=.15),
}


def pierre():
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '12'))); yield from cmd('weather', preset='orage', transition=0)
    w = S['world']; s = SUPPORTS['appui']
    a = unreal.RaiderDropSweatSupport.spawn_support(w, unreal.Transform(unreal.Vector(*s['loc'])), charger(s['mesh']), charger(s['asset']), charger(s['binding']), charger('MI_EssaiPierre'))
    lien, porteur, gouttes = (a.get_editor_property(k) for k in ('weather_link', 'carrier', 'drops'))
    lien.set_editor_property('shelter_probe_offset', unreal.Vector(*s['abri']))
    lien.set_editor_property('dry_after_rain_seconds', 10.0)
    yield from wait(12)

    def matiere(nom):
        mid = porteur.get_material(0)
        for k, v in MATIERES[nom].items(): mid.set_scalar_parameter_value('DropSweat_' + k, v)
        gouttes.set_editor_property('wet_map_at_lod2', nom != 'avant')

    def serie(cond, noms):
        gouttes.set_editor_property('time_scale', 0.0)  # boucle figée : toutes les matières au même instant
        for vue, p in VUES_PIERRE.items():
            yield from cmd('flyto', **p); yield from wait(3)
            porteur.set_visibility(False, False); unreal.RaiderDropSweatWeather.set_drops_visible(w, False)
            yield from wait(.4); yield from capture(f'{cond}-{vue}-sans')
            porteur.set_visibility(True, False); unreal.RaiderDropSweatWeather.set_drops_visible(w, True)
            for nom in noms:
                matiere(nom); yield from wait(.6); yield from capture(f'{cond}-{vue}-{nom}')
            R['releves'].setdefault('pierre', []).append({'cond': cond, 'vue': vue, 'gouttes': releve()}); save()
        gouttes.set_editor_property('time_scale', 1.0)

    yield from serie('orage', ('avant', 'apres'))
    # raccord météo : la pluie s'arrête, la force du mouillé est gardée pendant que la surface sèche
    yield from cmd('weather', preset='clair', transition=0); suivi = []
    for _ in range(4): suivi.append([round(gouttes.get_editor_property(k), 3) for k in ('intensity', 'dryness')]); yield from wait(1.5)
    note('sechage_intensity_dryness', suivi)
    # instant figé : film à 25 %, pour comparer les matières au même moment
    lien.set_editor_property('follow_rain', False)
    gouttes.set_editor_property('intensity', 1.0); gouttes.set_editor_property('dryness', .75)
    yield from serie('apres-pluie', ('avant', 'apres'))
    # saute au passage du niveau 1 au niveau 2 : même caméra, même instant, niveau imposé, moyenne puis carte
    gouttes.set_editor_property('dryness', 0.0); gouttes.set_editor_property('time_scale', 0.0)
    yield from cmd('flyto', **VUES_PIERRE['3.5m']); yield from wait(3); matiere('apres')
    for nom, niveau, carte in (('niveau1', 1, True), ('niveau2-moyenne', 2, False), ('niveau2-carte', 2, True), ('niveau1-bis', 1, True)):
        gouttes.set_editor_property('forced_lod', niveau); gouttes.set_editor_property('wet_map_at_lod2', carte)
        yield from wait(.8); yield from capture('saute-' + nom)
        R['releves'].setdefault('saute', []).append({'nom': nom, 'gouttes': releve()})
    gouttes.set_editor_property('forced_lod', -1); gouttes.set_editor_property('time_scale', 1.0)
    # façade au soleil, encore mouillée : lisibilité du relief sous le film
    for h in os.environ.get('ESSAI_HEURES', '').split(','):
        if h: yield from cmd('hour', value=float(h)); yield from wait(3); yield from serie(f'soleil{h}', ('avant', 'apres'))


# Lot 6.4g : teinte de toute la façade selon l'humidité du sol de Raider (materiau_facade.py, puis materiau_pierre.py).
VUES_METEO = {
    '3.5m': VUES_PIERRE['3.5m'],
    'large': dict(x=300, y=1700, z=190, value=-90, pitch=3),
}
TEINTES = (.80, .70, .62)


def remplacer(choix):
    """Remplace les matériaux retenus par leur version d'essai (même nom, /Game/DropSweatEssai), un matériau dynamique par nom.
    Rend ces matériaux et la liste (composant, emplacement, original, essai)."""
    w, mids, places = S['world'], {}, []
    for c in list(unreal.ObjectIterator(unreal.StaticMeshComponent)):
        try:
            if c.get_world() != w: continue
            for k, m in enumerate(c.get_materials()):
                if not m or not choix(m): continue
                n = m.get_name()
                if n not in mids: mids[n] = unreal.MaterialLibrary.create_dynamic_material_instance(w, charger(n))
                c.set_material(k, mids[n]); places.append((c, k, m, mids[n]))
        except Exception as e: log('remplacer', repr(e))
    return mids, places


def meteo():
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '12'))); yield from cmd('weather', preset='orage', transition=0)
    w = S['world']; s = SUPPORTS['appui']
    a = unreal.RaiderDropSweatSupport.spawn_support(w, unreal.Transform(unreal.Vector(*s['loc'])), charger(s['mesh']), charger(s['asset']), charger(s['binding']), charger('MI_EssaiPierre'))
    lien, porteur, gouttes = (a.get_editor_property(k) for k in ('weather_link', 'carrier', 'drops'))
    lien.set_editor_property('shelter_probe_offset', unreal.Vector(*s['abri']))
    gouttes.set_editor_property('wet_map_at_lod2', True)
    mids, places = remplacer(lambda m: '/ExteriorWetness/' in m.get_path_name())
    note('facade', {'emplacements': len(places), 'instances': sorted(mids)})
    yield from wait(10)
    for k, v in MATIERES['apres'].items(): porteur.get_material(0).set_scalar_parameter_value('DropSweat_' + k, v)

    def teinte(v):
        for m in list(mids.values()) + [porteur.get_material(0)]: m.set_scalar_parameter_value('RainTint', v)

    def sol(v): yield from cmd('weather', set='GroundWetness', value=v)

    for cond in ('orage', 'apres-pluie'):
        if cond == 'apres-pluie':
            yield from cmd('weather', preset='clair', transition=0); lien.set_editor_property('follow_rain', False)
            gouttes.set_editor_property('intensity', 1.0); gouttes.set_editor_property('dryness', .75)
        gouttes.set_editor_property('time_scale', 0.0)
        for vue, p in VUES_METEO.items():
            yield from cmd('flyto', **p); yield from wait(3)
            yield from sol(0.0); yield from wait(.6); yield from capture(f'{cond}-{vue}-sec')
            yield from sol(1.0)
            for t in TEINTES: teinte(t); yield from wait(.6); yield from capture(f'{cond}-{vue}-{t:.2f}')
        gouttes.set_editor_property('time_scale', 1.0)
    # chaîne complète, sans valeur imposée : pluie, arrêt, séchage (mémoire du sol accélérée 20 fois)
    yield from cmd('weather', clear_forces=True); console('kerg.Weather.TimeScale 0.05'); lien.set_editor_property('follow_rain', True)
    lien.set_editor_property('dry_after_rain_seconds', 3.0); yield from cmd('flyto', **VUES_METEO['3.5m'])
    suivi = []
    for cond, duree in (('orage', 7), ('clair', 18)):
        yield from cmd('weather', preset=cond, transition=0); t0 = S['t']; n = 0
        while S['t'] < t0 + duree:
            suivi.append([cond, round(S['t'] - t0, 1), round((state().get('weather_v17') or {}).get('ground_wetness', -1), 3),
                          round(gouttes.get_editor_property('dryness'), 2), round(gouttes.get_editor_property('intensity'), 2)])
            yield from wait(1.5); n += 1
            if cond == 'clair' and n == 4: yield from capture('chaine-4-sechage')
    note('chaine', suivi); yield from capture('chaine-sec')


# Lot 6.4h : gravier, terre et terrasse suivent l'humidité du sol (materiau_facade.py et materiau_sol.py d'abord).
SOLS = ('Gravier_reference_PCRS_008', 'Gravier_reference_PCRS_011', 'Cour_terre_001', 'Terrasse_blanche', 'M_Chemin_Gravier')
VUES_SOL = {
    'large': VUES_METEO['large'],
    'terrasse': dict(x=900, y=1500, z=165, value=-140, pitch=-18),
    'joueur': dict(x=-350, y=2300, z=230, value=-70, pitch=-12),
}


GRAVIER_ECLAT = .92  # comme materiau_sol.py


def sol():
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '12'))); yield from cmd('weather', preset='orage', transition=0)
    facade, _ = remplacer(lambda m: '/ExteriorWetness/' in m.get_path_name())
    for m in facade.values(): m.set_scalar_parameter_value('RainTint', .70)
    sols, places = remplacer(lambda m: m.get_name() in SOLS)
    note('sol', {'emplacements': len(places), 'par_materiau': {n: sum(p[2].get_name() == n for p in places) for n in SOLS}})

    def essai(actif):
        for c, k, original, mouille in places: c.set_material(k, mouille if actif else original)

    def humidite(v): yield from cmd('weather', set='GroundWetness', value=v)

    yield from wait(10)
    for cond, preset in (('orage', 'orage'), ('apres-pluie', 'clair')):
        yield from cmd('weather', preset=preset, transition=0); yield from wait(4)
        for vue, p in VUES_SOL.items():
            yield from cmd('flyto', **p); yield from wait(3)
            if cond == 'apres-pluie':
                yield from humidite(0.0)
                for nom, actif in (('sec-original', False), ('sec-essai', True), ('sec-original-bis', False), ('sec-essai-bis', True)): essai(actif); yield from wait(.8); yield from capture(f'{cond}-{vue}-{nom}')
                yield from humidite(.5); yield from wait(.8); yield from capture(f'{cond}-{vue}-moitie')
            yield from humidite(1.0)
            for nom, actif in (('avant', False), ('apres', True)): essai(actif); yield from wait(.8); yield from capture(f'{cond}-{vue}-{nom}')
            if vue == 'terrasse':  # contre-jour : gravier entièrement mat, pour juger l'éclat
                for n, m in sols.items():
                    if n != 'Terrasse_blanche': m.set_scalar_parameter_value('GroundRough', 1.0)
                yield from wait(.8); yield from capture(f'{cond}-{vue}-mat')
                for n, m in sols.items():
                    if n != 'Terrasse_blanche': m.set_scalar_parameter_value('GroundRough', GRAVIER_ECLAT)
    # coût GPU : quatre passages alternés, sol et façade trempés, vue large
    yield from cmd('raider_set', id='backgroundFPS', index=7); yield from cmd('cvar', name='t.MaxFPS', value='0'); console('r.GPUCsvStatsEnabled 1')
    yield from cmd('flyto', **VUES_SOL['large']); yield from wait(3)
    for n in range(4):
        for phase, actif in (('sans', False), ('avec', True)):
            essai(actif); yield from wait(1.5); yield from profil(f'essai-{phase}-sol{n}', 5)


def installe():
    """Après materiau_sol.py avec SOL_INSTALLER=1 : aucun matériau remplacé ici, le jeu doit réagir seul."""
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '12'))); yield from cmd('weather', preset='clair', transition=0); yield from wait(14)
    for vue, p in VUES_SOL.items():
        yield from cmd('flyto', **p); yield from wait(3)
        for nom, v in (('sec-original', 0.0), ('apres', 1.0)):
            yield from cmd('weather', set='GroundWetness', value=v); yield from wait(.8); yield from capture(f'apres-pluie-{vue}-{nom}')


# Jalon 6.7 : films de recette, une capture par image. À lancer avec --arg -benchmark --arg -fps=30 (pas fixe).
PIECES = {  # vue, ralenti (dilatation du temps), touches tenues pendant le film
    'vitre': ('vitre-0.6m', 1.0, None), 'vitre-lent': ('vitre-0.6m', .1, None),
    'pierre': ('appui-0.6m', 1.0, None), 'pierre-lent': ('appui-0.6m', .1, None),
    'visage': ('perso-1.1m', 1.0, None), 'visage-lent': ('perso-1.1m', .1, None),
    'visage-3.5m': ('perso-3.5m', 1.0, None), 'course-3.5m': ('perso-3.5m', 1.0, 'course'), 'course-1.1m': ('perso-1.1m', 1.0, 'course'),
}


def cadrer(nom):
    kind, p = PRISES[nom]
    if kind == 'vol': yield from cmd('flyto', **p)
    else:
        yield from cmd('teleport', x=0, y=1320, z=93, value=-90); yield from wait(1.5)
        z = float(state().get('zoom_target_cm') or 350)
        yield from cmd('look', value=90, pitch=-4)
        if abs(z - p) > 1: yield from cmd('zoom', value=(z - p) / 40.0)
    yield from wait(3)


def film():
    n = int(os.environ.get('ESSAI_IMAGES', '300'))
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '12'))); yield from cmd('weather', preset='orage', transition=0)
    poser()
    # appui : vrai calcaire du lot 6.4b ; vitre : film d'eau du lot 6.3c
    pierre_ = S['supports']['appui'].get_editor_property('carrier'); pierre_.set_material(0, charger('MI_EssaiPierre')); pierre_.set_visibility(True, False)
    mid = pierre_.create_dynamic_material_instance(0)
    for k, v in MATIERES['apres'].items(): mid.set_scalar_parameter_value('DropSweat_' + k, v)
    vitre_ = S['supports']['vitre'].get_editor_property('carrier'); vitre_.set_material(0, charger('M_EssaiFilmHumide')); vitre_.set_visibility(True, False)
    yield from wait(12)
    for nom in os.environ.get('ESSAI_PRISES', ','.join(PIECES)).split(','):
        vue_, vitesse, geste = PIECES[nom]; d = CAP / nom; d.mkdir(exist_ok=True)
        yield from cadrer(vue_)
        unreal.GameplayStatics.set_global_time_dilation(S['world'], vitesse)
        for i in range(n):
            if geste and i in (60, 150, 180): yield from cmd('keys', keys={60: ['S', 'LeftShift'], 150: ['Q'], 180: []}[i], duration=3)
            console('Shot filename=' + (d / f'f{i:04d}.png').as_posix() + ' -nosuffix'); yield
        unreal.GameplayStatics.set_global_time_dilation(S['world'], 1.0)
        q = state(); R['releves'].setdefault('films', []).append({'piece': nom, 'gouttes': releve(), 'camera': q.get('camera_position'), 'distance_cm': q.get('camera_distance_cm'),
            'fov': q.get('camera_fov'), 'pluie': (q.get('weather_v17') or {}).get('rain')}); save()
        yield from wait(2)
        R['captures'].append(f'{nom} : {len(list(d.glob("f*.png")))} images'); save()


def eclair():
    """Gouttes du visage pendant un éclair, passe translucide séparée (réglage du jeu) puis non : la brume les couvre-t-elle ?"""
    yield from cmd('hour', value=12); yield from cmd('weather', preset='orage', transition=0); poser(); yield from wait(12)
    yield from cadrer('perso-1.1m')
    for v in (1, 0):
        console(f'r.SeparateTranslucency {v}'); yield from wait(2)
        d = CAP / f'separee{v}'; d.mkdir(exist_ok=True); yield from cmd('weather', strike=1)
        for i in range(40): console('Shot filename=' + (d / f'f{i:04d}.png').as_posix() + ' -nosuffix'); yield
        yield from wait(4)


def regler(composant, nom, valeur):
    """Écrit une propriété d'un composant du personnage comme le ferait le jeu. Sans NEVER, l'éditeur relance la construction
    de l'acteur : ses composants sont détruits puis refaits, et ADemoVisit garde les anciens (Body, Cloth)."""
    composant.set_editor_property(nom, valeur, unreal.PropertyAccessChangeNotifyMode.NEVER)


# Lot 6.9c : le raccord météo lui-même (RaiderDropSweatWeather, porteurs). Valeurs seules, aucune mesure de temps comparée.
def positions(acteur):
    """Positions des gouttes dessinées d'un porteur, une par emplacement d'instance."""
    out = {}
    for c in acteur.get_components_by_class(unreal.InstancedStaticMeshComponent):
        for i in range(0, c.get_instance_count(), 7):
            t = c.get_instance_transform(i, False)
            t = t[1] if isinstance(t, tuple) else t
            if t and t.scale3d.x > 1e-6: out[(c.get_name(), i)] = (t.translation.x, t.translation.y, t.translation.z)
    return out


def pont():
    """Porteur sans matériau, support sous abri dès le départ, sueur et pluie sur un même acteur."""
    w = S['world']; s = SUPPORTS['appui']
    def porteur(materiau, abri):
        a = unreal.RaiderDropSweatSupport.spawn_support(w, unreal.Transform(unreal.Vector(*s['loc'])), charger(s['mesh']), charger(s['asset']), charger(s['binding']), materiau)
        a.get_editor_property('weather_link').set_editor_property('shelter_probe_offset', unreal.Vector(*abri))
        return a, a.get_editor_property('drops')
    def etat(d):
        i, sec = d.get_editor_property('intensity'), d.get_editor_property('dryness')
        return {'intensity': round(i, 3), 'dryness': round(sec, 3), 'mouille': round(i * (1 - sec), 3)}
    def suivi(a):
        x = next(x for x in releve() if x['owner'] == a.get_name())
        return {k: x[k] for k in ('intensity', 'dryness', 'paused', 'instances', 'lod', 'eval_ms', 'update_ms', 'material_ms', 'async_ms')}
    yield from cmd('hour', value=12); yield from cmd('weather', preset='orage', transition=0)
    yield from cmd('flyto', **PRISES['appui-0.6m'][1]); yield from wait(3)

    # 1. sous abri, orage déjà là : relevé à chaque image pendant 8 s (point testé au ras de l'appui, sous l'avant-toit)
    a, d = porteur(charger('MI_EssaiPierre'), (0, 0, 0)); t0 = S['t']; pire = 0; images = []; mouillees = 0
    while S['t'] < t0 + 8:
        yield
        e = etat(d); pire = max(pire, e['mouille']); mouillees += 1 if e['mouille'] > 0 else 0
        if len(images) < 3: images.append(e)
    note('abri', {'mouille_max': pire, 'images_mouillees': mouillees, 'premieres': images, 'fin': etat(d),
                  'abrite': a.get_editor_property('weather_link').get_editor_property('sheltered')})
    a.destroy_actor()

    # 2. porteur sans matériau, puis porteur visible : gouttes en mouvement après 5 s, suspension caméra tournée
    r = {}
    for nom, materiau in (('sans_materiau', None), ('visible', charger('MI_EssaiPierre'))):
        a, d = porteur(materiau, s['abri']); yield from wait(6)
        p0 = positions(a); yield from wait(1); p1 = positions(a); e = suivi(a)
        communes = [k for k in p0 if k in p1]
        e['suivies'] = len(communes); e['bougent'] = sum(1 for k in communes if max(abs(x - y) for x, y in zip(p0[k], p1[k])) > 1e-3)
        yield from capture('porteur-' + nom)
        yield from cmd('flyto', x=480, y=515, z=152, value=90, pitch=0); yield from wait(3)
        ms = []
        for _ in range(60):
            yield
            ms.append(suivi(a))
        e['dos_tourne'] = {**ms[-1], **{k: round(sorted(x[k] for x in ms)[30], 3) for k in ('eval_ms', 'update_ms', 'material_ms', 'async_ms')}}
        r[nom] = e; note('porteurs', r)
        a.destroy_actor(); yield from cmd('flyto', **PRISES['appui-0.6m'][1]); yield from wait(1)

    # 3. mouillé par la pluie, mis sous abri quand elle forcit (l'eau ne doit que baisser), puis séchage après la pluie
    yield from cmd('weather', preset='pluie', transition=0); a, d = porteur(None, s['abri']); yield from wait(2)
    lien = a.get_editor_property('weather_link'); depart = etat(d)
    lien.set_editor_property('shelter_probe_offset', unreal.Vector(0, 0, 0)); yield from cmd('weather', preset='orage', transition=0)
    suite = []; t0 = S['t']
    while S['t'] < t0 + 4: yield; suite.append(etat(d))
    note('forcit_sous_abri', {'depart': depart, 'fin': suite[-1], 'pluie': round(lien.get_editor_property('rain'), 3), 'remontee': round(max(y['mouille'] - x['mouille'] for x, y in zip([depart] + suite, suite)), 4)})
    lien.set_editor_property('shelter_probe_offset', unreal.Vector(*s['abri'])); yield from wait(4); depart = etat(d)
    yield from cmd('weather', preset='clair', transition=0); yield from wait(5)
    note('apres_pluie', {'depart': depart, 'apres_5s': etat(d), 'pluie': round(lien.get_editor_property('rain'), 3)})
    a.destroy_actor(); yield from cmd('weather', preset='orage', transition=0); yield from wait(1)

    # 4. sueur réglée par le jeu, puis pluie, sur le même maillage
    visage = next(c for c in unreal.ObjectIterator(unreal.SkeletalMeshComponent) if c.get_world() == w and c.get_name() == 'Face' and 'FaceMesh' in c.get_skinned_asset().get_path_name())
    f = lambda pluie: unreal.RaiderDropSweatWeather.add_drops_to(visage, charger(VISAGE['asset']), charger(VISAGE['binding']), pluie)
    sueur = f(False); regler(sueur, 'intensity', .4); yield from wait(1)
    seule = etat(sueur); pluie = f(True); yield from wait(3)
    note('deux_usages', {'sueur_seule': seule, 'sueur': etat(sueur), 'pluie': etat(pluie)})


# Lot 7.6c : boue au pied du mur, réglée par la météo (materiau_boue.py d'abord). Mémoire du sol et boue accélérées 20 fois.
VUES_BOUE = {
    '3.5m': dict(x=760, y=815, z=165, value=-90, pitch=-22),
    '1.1m': dict(x=700, y=575, z=70, value=-90, pitch=-25),
}


def boue():
    """Pluie, éclaircie, orage, puis pluie sous abri : la part salie et le séchage relevés à chaque image."""
    w = S['world']; console('kerg.Weather.TimeScale 0.05')
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '16'))); yield from cmd('weather', preset='clair', transition=0)
    yield from cmd('flyto', **VUES_BOUE['3.5m']); yield from wait(18)
    yield from capture('mur-seul')
    a = unreal.RaiderDropSweatSupport.spawn_support(w, unreal.Transform(), charger('SM_EssaiPiedMur'), None, None, charger('MI_EssaiBoue'))
    porteur = a.get_editor_property('carrier')
    b = unreal.RaiderMudWeather.add_mud_to(porteur); b.set_editor_property('shelter_probe_offset', unreal.Vector(700, 110, 0))
    yield from wait(2); yield from capture('porteur-propre')
    suite = []
    def suivre(phase, duree, vues=()):
        t0 = S['t']; vues = list(vues)
        while S['t'] < t0 + duree:
            yield
            mid = porteur.get_material(0); v17 = state().get('weather_v17') or {}
            suite.append([phase, round(S['t'], 3), round(b.get_editor_property('mud'), 4), round(b.get_editor_property('dryness'), 4),
                          round(mid.get_scalar_parameter_value('DropSweat_Mud'), 4), round(v17.get('rain', -1), 2), round(v17.get('ground_wetness', -1), 2)])
            if vues and S['t'] - t0 >= vues[0]: yield from capture(f'{phase}-{vues.pop(0)}s')
    def bilan(phase):
        s = [x for x in suite if x[0] == phase]
        note('boue_' + phase, {'debut': s[0], 'fin': s[-1], 'images': len(s), 'saut_max': round(max(abs(y[2] - x[2]) for x, y in zip(s, s[1:]) if y[1] - x[1] < .1), 4),
                               'materiau_suit': round(max(abs(x[2] - x[4]) for x in s), 4), 'monte': all(y[2] >= x[2] for x, y in zip(s, s[1:])), 'descend': all(y[2] <= x[2] for x, y in zip(s, s[1:])),
                               'abrite': b.get_editor_property('sheltered'), 'materiaux': b.get_editor_property('materials')})
    for phase, preset, duree, vues in (('pluie', 'pluie', 26, (5, 11, 24)), ('eclaircie', 'clair', 18, (7, 16)), ('orage', 'orage', 16, (3, 14))):
        yield from cmd('weather', preset=preset, transition=2); yield from suivre(phase, duree, vues); bilan(phase)
        yield from cmd('flyto', **VUES_BOUE['1.1m']); yield from wait(2); yield from capture(phase + '-1.1m'); yield from cmd('flyto', **VUES_BOUE['3.5m'])
    # sous abri : ni salie ni lavée
    b.set_editor_property('shelter_probe_offset', unreal.Vector(0, 0, 0)); b.set_editor_property('mud', .5); yield from wait(1)
    yield from suivre('abri', 6); bilan('abri')
    (OUT / 'boue.json').write_text(json.dumps(suite), encoding='utf-8')


# Lot 7.6d : boue sur les bottes et le bas de la robe (materiau_tenue.py d'abord). Mémoire du sol et boue accélérées 10 fois.
VUES_TENUE = {
    'pieds': dict(x=60, y=1420, z=45, value=-120, pitch=-10),
    'entier': dict(x=130, y=1580, z=100, value=-117, pitch=-3),
}


def tenue():
    """Immobile puis en marche sous la pluie, éclaircie, dedans, fontaine : part salie et séchage à chaque image.
    ESSAI_PROFIL=<nom> : csvprofile de la fin (dedans, terrasse, fontaine) ; ESSAI_SAUTER : phases sautées (dedans) ou boue (sans notre calcul)."""
    profil_fin, sauter = os.environ.get('ESSAI_PROFIL'), os.environ.get('ESSAI_SAUTER', '').split(',')
    console('kerg.Weather.TimeScale 0.1')
    yield from cmd('hour', value=float(os.environ.get('ESSAI_HEURE', '16'))); yield from cmd('weather', preset='clair', transition=0)
    b = unreal.RaiderMudWeather.add_mud_to_visit(S['d']); suite = []; corps = [c for c in unreal.ObjectIterator(unreal.SkeletalMeshComponent) if c.get_world() == S['world'] and c.get_name() == 'Body']
    if 'boue' in sauter: b.set_component_tick_enabled(False)
    lire = lambda: (round(b.get_editor_property('mud'), 4), round(b.get_editor_property('dryness'), 4))
    def suivre(phase, duree, touches=None):
        if touches: yield from cmd('keys', keys=touches, duration=duree)
        t0 = S['t']; h0 = time.monotonic(); s = []
        while S['t'] < t0 + duree: yield; s.append([phase, round(S['t'], 3), *lire()])
        suite.extend(s)
        note('tenue_' + phase, {'debut': s[0][2:], 'fin': s[-1][2:], 'images': len(s), 'images_par_s': round(len(s) / (time.monotonic() - h0), 1), 'corps': [unreal.SystemLibrary.is_valid(c) for c in corps], 'vitesse_max': round(max(abs(y[2] - x[2]) / (y[1] - x[1]) for x, y in zip(s, s[1:])), 3),
                                'abrite': b.get_editor_property('sheltered'), 'materiaux': b.get_editor_property('materials'), 'position': state().get('position')})
    def poser_en(x, y, z, cap): yield from cmd('teleport', x=x, y=y, z=z, value=cap); yield from wait(1)
    def vues(nom, eclairer=True):
        # au même endroit et de jour, pour comparer ; la boue est figée pendant les captures
        b.set_component_tick_enabled(False); yield from poser_en(0, 1320, 93, 90)
        if eclairer: yield from cmd('weather', preset='clair', transition=0)
        yield from wait(2)
        for v, p in VUES_TENUE.items(): yield from cmd('flyto', **p); yield from wait(2.5); yield from capture(f'{nom}-{v}')
        yield from poser_en(0, 1320, 93, 90); b.set_component_tick_enabled('boue' not in sauter)
    yield from wait(8); yield from vues('propre')
    yield from cmd('weather', preset='pluie', transition=0); yield from cmd('weather', set='GroundWetness', value=1.0)
    yield from suivre('immobile', 4); yield from suivre('marche', 5, ['Z']); yield from vues('marche')
    yield from cmd('weather', preset='pluie', transition=0); yield from suivre('course', 5, ['Z', 'LeftShift']); yield from vues('course')
    yield from cmd('weather', clear_forces=True); yield from suivre('sechage', 26); yield from vues('seche')
    # dedans : le sol reste trempé dehors, la pluie tombe, marcher dans le château ne salit pas
    yield from cmd('weather', preset='pluie', transition=0); yield from cmd('weather', set='GroundWetness', value=1.0)
    if profil_fin: console('r.GPUCsvStatsEnabled 1'); console('csvprofile STARTFILE=' + profil_fin); console('csvprofile START')
    if 'dedans' not in sauter: yield from poser_en(0, 560, 150, -90); yield from suivre('dedans', 3, ['Z'])
    regler(b, 'mud', .1); yield from poser_en(10400, 3000, 800, 90); yield from suivre('terrasse', 4, ['Z'])
    yield from cmd('weather', preset='clair', transition=0); yield from poser_en(0, 6000, 100, 90); yield from suivre('fontaine', 3)
    if profil_fin: console('csvprofile STOP'); yield from wait(2); yield from capture('fin')
    (OUT / 'tenue.json').write_text(json.dumps(suite), encoding='utf-8')


# Lot 6.4i : gouttes noires pendant un éclair. Un éclair qui voile l'image est figé, puis chaque suspect est coupé seul.
def clarte(png, lignes=60):
    """Niveau moyen des premières lignes d'une capture (ciel) ; décodage PNG partiel, sans bibliothèque."""
    import struct, zlib
    b = png.read_bytes(); w = struct.unpack('>I', b[16:20])[0]; n = {2: 3, 6: 4}[b[25]]; o, d = 8, b''
    while o < len(b):
        l = struct.unpack('>I', b[o:o + 4])[0]
        if b[o + 4:o + 8] == b'IDAT': d += b[o + 8:o + 8 + l]
        o += 12 + l
    pas = w * n + 1; brut = zlib.decompressobj().decompress(d, pas * lignes); avant = bytearray(pas - 1); tot = 0
    for y in range(lignes):
        f = brut[y * pas]; r = bytearray(brut[y * pas + 1:(y + 1) * pas])
        for i in range(len(r)):
            a = r[i - n] if i >= n else 0; h = avant[i]; c = avant[i - n] if i >= n else 0
            if f == 1: v = a
            elif f == 2: v = h
            elif f == 3: v = (a + h) >> 1
            elif f == 4:
                pa, pb, pc = abs(h - c), abs(a - c), abs(a + h - 2 * c); v = a if pa <= pb and pa <= pc else h if pb <= pc else c
            else: v = 0
            r[i] = (r[i] + v) & 255
        avant = r
    return sum(avant) / len(avant)


def voile():
    """Éclair figé (jeu en pause) à 1,1 m du visage : image telle quelle, sans matériaux de post-traitement, sans passe séparée."""
    w = S['world']; seuil = float(os.environ.get('ESSAI_SEUIL', '165'))
    yield from cmd('hour', value=12); yield from cmd('weather', preset='orage', transition=0); poser(); yield from wait(12)
    yield from cadrer('perso-1.1m'); essais = []; tenu = False
    for coup in range(12):
        yield from cmd('weather', strike=1)
        unreal.GameplayStatics.set_global_time_dilation(w, .1)
        for i in range(14):
            for _ in range(6): yield
            yield from capture('sonde'); v = clarte(CAP / 'sonde.png', 4); essais.append((coup, i, round(v))); note('sondes', essais)
            if v >= seuil: tenu = True; break
        if tenu: break
        unreal.GameplayStatics.set_global_time_dilation(w, 1.0); yield from wait(1)
    note('voile_trouve', tenu)
    unreal.GameplayStatics.set_game_paused(w, True); yield from wait(1)
    suspects = {'tel-quel': [], 'sans-post-materiaux': ['ShowFlag.PostProcessMaterial 0'], 'sans-passe-separee': ['r.SeparateTranslucency 0'],
                'sans-brouillard': ['ShowFlag.Fog 0'], 'fin': []}
    for nom, cs in suspects.items():
        for c in cs: console(c)
        yield from wait(1.5); yield from capture(nom)
        for c in cs: console(c.rsplit(' ', 1)[0] + (' 1' if c.startswith('r.') else ' 2'))
    unreal.RaiderDropSweatWeather.set_drops_visible(w, False); yield from wait(1.5); yield from capture('sans-gouttes'); unreal.RaiderDropSweatWeather.set_drops_visible(w, True)
    post = []
    for m in unreal.ObjectIterator(unreal.Material):
        if m.get_editor_property('material_domain') == unreal.MaterialDomain.MD_POST_PROCESS: post.append((m.get_name(), str(m.get_editor_property('blendable_location'))))
    note('materiaux_post', post)
    unreal.GameplayStatics.set_game_paused(w, False); unreal.GameplayStatics.set_global_time_dilation(w, 1.0)


# Cadence réelle et corps visible, lieu par lieu : ralentissement de la terrasse et arrêt de tenue-m2 (V7Mud.cpp:50).
# L'horloge du script est plafonnée à 0,125 s par image : ici, le temps vient de l'horloge du PC.
LIEUX = {'cour': (0, 1320, 93, 90), 'terrasse': (10400, 3000, 800, 90), 'fontaine': (0, 6000, 100, 90), 'pelouse': (0, 3700, 100, 90), 'dedans': (0, 560, 150, -90)}


def lieux():
    """ESSAI_LIEUX : suite de lieux (« + » : en marchant) et d'actions (!boue, !trempe, !clair, !pluie, !nom valeur) ; ESSAI_PLUIE=0 : sans pluie."""
    w = S['world']; suite = []; t0 = time.monotonic()
    corps = [c for c in unreal.ObjectIterator(unreal.SkeletalMeshComponent) if c.get_world() == w and c.get_name() == 'Body']
    note('corps', [c.get_path_name() for c in corps]); vus = [True] * len(corps)
    def surveiller():
        for i, c in enumerate(corps):
            ok = unreal.SystemLibrary.is_valid(c)
            if ok != vus[i]: vus[i] = ok; log(f'corps {i} valide={ok} à {time.monotonic() - t0:.1f} s, lieu {S["lieu"]}')
    def attendre(sec):
        fin = time.monotonic() + sec; images = []; avant = time.monotonic()
        while time.monotonic() < fin:
            yield; surveiller(); n = time.monotonic(); images.append((n - avant) * 1000); avant = n
        return sorted(images)
    S['lieu'] = 'depart'
    yield from cmd('raider_set', id='backgroundFPS', index=7); yield from cmd('cvar', name='t.MaxFPS', value='0'); console('r.GPUCsvStatsEnabled 1')
    yield from cmd('hour', value=16); yield from cmd('weather', preset='pluie' if os.environ.get('ESSAI_PLUIE', '1') != '0' else 'clair', transition=0)
    for i, lieu in enumerate(os.environ.get('ESSAI_LIEUX', 'cour,terrasse,fontaine,cour,pelouse').split(',')):
        if lieu[0] == '!':
            if lieu == '!boue': unreal.RaiderMudWeather.add_mud_to_visit(S['d'])
            elif lieu == '!trempe': yield from cmd('weather', set='GroundWetness', value=1.0)
            elif lieu in ('!clair', '!pluie'): yield from cmd('weather', preset=lieu[1:], transition=0)
            else: console(lieu[1:])
            yield from attendre(1); continue
        x, y, z, cap = LIEUX[lieu.rstrip('+')]; S['lieu'] = f'{i}-{lieu}'
        yield from cmd('teleport', x=x, y=y, z=z, value=cap); yield from attendre(4)
        if lieu[-1] == '+': yield from cmd('keys', keys=['Z'], duration=5)
        nom = f'lieu-{i:02}-{lieu}'; console('csvprofile STARTFILE=' + nom); console('csvprofile START')
        im = yield from attendre(4); console('csvprofile STOP'); yield from attendre(1)
        suite.append({'lieu': lieu, 'images': len(im), 'mediane_ms': round(im[len(im) // 2], 1), 'max_ms': round(im[-1], 1), 'position': state().get('position'), 'corps': vus[:]})
        note('lieux', suite); console('obj gc'); yield from attendre(1); yield from capture(nom)


# Attente du tissu de la robe : passes de calcul et découpage entre les cœurs, comparés dans un même jeu.
SEUILS_TISSU = {'PBDEvolution.MinParallelBatchSize': 300, 'Spring.ParallelConstraintCount': 100, 'XPBDSpring.ParallelConstraintCount': 100, 'AxialSpring.ParallelConstraintCount': 100,
                'Bending.ParallelConstraintCount': 100, 'XPBDBending.ParallelConstraintCount': 100, 'PBDLongRangeConstraints.MinParallelBatchSize': 500, 'SelfCollisionSphere.ParallelCount': 100,
                'PerParticleCollision.ISPC.ParallelBatchSize': 128, 'SoftBodyCollision.ISPC.ParallelBatchSize': 128}


def tissu():
    """ESSAI_TISSU : variantes, relevées chacune ESSAI_TOURS fois en alternance ; csvprofile tissu-<tour>-<variante>. À lancer avec --arg -csvCategories=Animation."""
    robe = next(c for c in unreal.ObjectIterator(unreal.ChaosClothComponent) if unreal.SystemLibrary.is_valid(c) and c.get_world() == S['world'] and c.get_cloth_outfit_interactor())
    i = robe.get_cloth_outfit_interactor(); note('robe', [robe.get_path_name(), robe.get_asset().get_path_name()])
    try: note('reglages', [str(x) for x in i.get_all_properties(0)])
    except Exception as e: log('reglages', repr(e))
    ccd = i.get_int_property_value('UseCCD', 0, -1); note('ccd', [ccd, i.get_int_property_value('NumSubsteps', 0, -1), i.get_int_property_value('NumIterations', 0, -1), i.get_int_property_value('MaxNumIterations', 0, -1)])
    defauts = {k: unreal.SystemLibrary.get_console_variable_int_value('p.Chaos.' + k) for k in SEUILS_TISSU}; note('seuils', defauts)
    origine = robe.get_asset(); matieres = robe.get_materials()
    def changer_robe(actif):
        nonlocal i
        robe.set_asset(actif); i = robe.get_cloth_outfit_interactor()
        if not i: raise RuntimeError('robe sans réglages : ' + actif.get_name())
        for k, m in enumerate(matieres): robe.set_material(k, m)
        for k, v in (('NumSubsteps', 2), ('NumIterations', 4), ('MaxNumIterations', 6), ('UseCCD', ccd)): i.set_int_property_value(k, -1, v)
    def poser_variante(nom, oui):
        for m in nom.split('-'):
            if m[:4] == 'robe': changer_robe(charger('CA_Robe_' + m[4:]) if oui else origine)
            if m == 'uncoeur': console(f'p.Chaos.DisablePhysicsParallelFor {int(oui)}')
            if m == 'seuils':
                for k, v in defauts.items(): console(f'p.Chaos.{k} {1000000 if oui else v}')
            if m[:3] == 'max': i.set_int_property_value('MaxNumIterations', -1, int(m[3:]) if oui else 6)
            if m[:3] == 'ccd': i.set_int_property_value('UseCCD', -1, int(m[3:]) if oui else ccd)
            if m[:3] == 'ips': console(f't.MaxFPS {m[3:] if oui else 0}')
    yield from cmd('raider_set', id='backgroundFPS', index=7); yield from cmd('cvar', name='t.MaxFPS', value='0')
    yield from cmd('hour', value=16); yield from cmd('weather', preset='clair', transition=0); yield from cmd('teleport', x=0, y=1320, z=93, value=90); yield from wait(6)
    variantes = os.environ.get('ESSAI_TISSU', 'ref,ccd1,max4,uncoeur,seuils,ips60,ips30').split(',')
    for tour in range(int(os.environ.get('ESSAI_TOURS', '3'))):
        for v in variantes:
            poser_variante(v, True); yield from wait(1)
            console(f'csvprofile STARTFILE=tissu-{tour}-{v}'); console('csvprofile START'); yield from wait(3); console('csvprofile STOP'); yield from wait(.5)
            poser_variante(v, False)
    for v in filter(None, os.environ.get('ESSAI_VUES', '').split(',')):
        poser_variante(v, True)
        for k in range(6):  # arrêt, marche deux fois, course trois fois ; un départ par image : la capture arrête le jeu un instant et remet la robe à zéro
            yield from cmd('teleport', x=0, y=1320, z=93, value=90); yield from wait(1)
            if k: yield from cmd('keys', keys=['Z'] if k < 3 else ['Z', 'LeftShift'], duration=1.3 + k * .09 + 1)
            yield from wait(1.3 + k * .09); yield from capture(f'{v}-{k}'); yield from wait(1)
        poser_variante(v, False)
    if os.environ.get('ESSAI_TRACE'):
        poser_variante(os.environ['ESSAI_TRACE'], True); yield from wait(1)
        console('stat namedevents'); console(f'Trace.File {(OUT / "tissu.utrace").as_posix()} cpu'); yield from wait(3); console('Trace.Stop'); yield from wait(2)
    yield from capture('fin')


MODES = {'tissu': tissu, 'lieux': lieux, 'tenue': tenue, 'boue': boue, 'voile': voile, 'pont': pont, 'film': film, 'eclair': eclair, 'installe': installe, 'sol': sol, 'meteo': meteo, 'pierre': pierre, 'temoin': temoin, 'decouverte': decouverte, 'captures': captures, 'abri': abri, 'perf': perf, 'vitre': vitre}


def finish():
    unreal.unregister_slate_post_tick_callback(HANDLE)
    try: unreal.SystemLibrary.quit_game(S['world'], S['pc'], unreal.QuitPreference.QUIT, False)
    except Exception:
        for x in unreal.ObjectIterator(unreal.DemoVisit): unreal.SystemLibrary.execute_console_command(x, 'quit'); break


def main():
    while True:
        ds = [x for x in unreal.ObjectIterator(unreal.DemoVisit) if x.ready]
        if ds: break
        yield
    d = ds[0]; w = d.get_world(); S.update(world=w, d=d, pc=unreal.GameplayStatics.get_player_controller(w, 0))
    R['map'] = w.get_path_name(); R['pret_s'] = round(S['t'], 1); save()
    yield from wait(float(os.environ.get('ESSAI_READY', '20')))
    yield from cmd('menu', value=0); d.set_menu(False)
    yield from MODES[MODE]()
    R['passed'] = True; R['elapsed_s'] = round(S['t'], 1); save()


GEN = main()


def tick(dt):
    try:
        S['t'] += dt
        next(GEN)
        if time.monotonic() - S['wall'] > float(os.environ.get('ESSAI_TIMEOUT', '1500')):
            R['timeout'] = True; save(); finish()
    except StopIteration:
        finish()
    except Exception:
        R['error'] = traceback.format_exc(); save(); unreal.log_error(R['error']); finish()


HANDLE = unreal.register_slate_post_tick_callback(tick)
save()
