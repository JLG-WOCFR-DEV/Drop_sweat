// Panneau du Studio. Au premier plan, ce qui sert à chaque séance (support, ambiance, bake) ; repliés, les réglages du
// solveur (unités lisibles, nouveau bake), l'aspect (immédiat), le masque, la taille à l'écran du jeu, le diagnostic.
import { Pane } from 'tweakpane';
import { PRESET_NAMES, type DropParams } from '@drop-sweat/core';
import { CAM_LABELS, HOST_MATERIAL_LABELS, LOOP_CONTROL, PARAM_GROUPS, PRESET_LABELS, SCENE_LABELS, displayProxy, optionsOf, type ParamControl } from './controls.ts';
import type { GameView } from './screenSize.ts';
import { CASES, LEGENDS, VIEWS } from './diagnostics.ts';

export interface PanelContext {
  state: any;
  params: DropParams;
  aspect: Record<string, number>;
  /** direction de la lumière principale */
  sun: { x: number; y: number; z: number };
  view: GameView & { report: string };
  scenes: readonly string[];
  testCase?: string;
  development: boolean;
  /** valeur changée par l'utilisateur, une fois l'action faite. `held` : curseur encore tenu */
  onEdit(field: string, label: string, held: boolean): void;
  /** interaction sur le panneau (ouverture de dossier, clic) : réveille la boucle si en veille */
  onActivity?(): void;
  actions: {
    rebuildScene(): void; rebuildSim(): void; exportGlb(): void; setCam(): void; setQuality(): void; applyPreset(name: string): void; setSeed(): void;
    paramChanged(key: keyof DropParams, rebuild: boolean): void; syncAspect(): void; applySupport(): void; refog(): void; gameView(): void;
    setPaintMode(): void; showMask(): void; fillMask(v: number): void; invertMask(): void;
    saveProject(): void; openFiles(): void;
    startBake(): void; cancelBake(): void; downloadBake(): void; refreshBakeStatus(): void; applyWetSource(): void;
    keepAsReference(): void; pickReference(): void; showCompare(): void;
    singleStep(): void; exportReport(): void; openTest(name: string): void;
  };
}

export interface Panel {
  /** relit les valeurs et n'affiche que ce qui concerne le support et l'état du moment */
  refresh(): void;
  /** taille à l'écran : à calculer seulement si le dossier est ouvert */
  readonly viewOpen: boolean;
  readonly diagnosticOpen: boolean;
  toggleDiagnostic(): void;
  downloadDisabled(): boolean;
  /** `loaded` : une boucle bakée ou ouverte est prête à jouer */
  setBake(o: { canDownload: boolean; running: boolean; loaded: boolean }): void;
  toggle(): void;
}

export function buildPanel(ctx: PanelContext): Panel {
  const pane = new Pane({ title: 'Drop_sweat Studio' }) as any;
  // `pane.refresh()` de Tweakpane n'est pas une simple lecture : une valeur changée par le programme y est arrondie au pas
  // du curseur, réécrite, puis annoncée comme un geste (la scène était reconstruite, le préréglage remis). Pendant un
  // rafraîchissement, le panneau n'écrit donc rien et ne lance rien.
  let refreshing = false;
  const shownOnly = <T extends object>(target: T): T => new Proxy(target, { set: (o, k, v) => refreshing || Reflect.set(o, k, v) });
  const state = shownOnly(ctx.state), params = shownOnly(ctx.params), aspect = shownOnly(ctx.aspect), sun = shownOnly(ctx.sun), view = shownOnly(ctx.view);
  const a = Object.fromEntries(Object.entries(ctx.actions).map(([k, f]) => [k, (...args: unknown[]) => { if (!refreshing) (f as (...x: unknown[]) => void)(...args); }])) as unknown as PanelContext['actions'];

  pane.on('change', (e: { target: { key?: string; label?: string }; last?: boolean }) => { if (!refreshing) ctx.onEdit(e.target.key ?? '', e.target.label ?? '', e.last === false); });

  const fD = pane.addFolder({ title: 'Diagnostic', expanded: !!ctx.testCase || !!state.debugView });
  fD.addBinding(state, 'debugView', { label: 'couches', options: VIEWS }).on('change', () => a.syncAspect());
  fD.addBinding(state, 'hideDrops', { label: 'masquer gouttes' });
  const info = { get legend() { return LEGENDS[state.debugView]; } };
  fD.addBinding(info, 'legend', { readonly: true, multiline: true, rows: 2, label: '' });
  fD.addButton({ title: 'Avancer de 1/120 s (→)' }).on('click', () => a.singleStep());
  fD.addBinding(state, 'stats', { readonly: true, multiline: true, rows: 12, label: '' });
  fD.addButton({ title: 'Télécharger le diagnostic (.json)' }).on('click', () => a.exportReport());
  const cases = CASES.filter((c) => c.name !== 'peau' || ctx.development);
  const test = {
    name: ctx.testCase ?? cases[0].name,
    get check() { return cases.find((c) => c.name === this.name)?.check ?? ''; },
  };
  fD.addBinding(test, 'name', { label: 'essai', options: Object.fromEntries(cases.map((c) => [c.label, c.name])) });
  fD.addBinding(test, 'check', { readonly: true, multiline: true, rows: 2, label: '' });
  fD.addButton({ title: 'Ouvrir dans un nouvel onglet' }).on('click', () => a.openTest(test.name));

  const fScene = pane.addFolder({ title: 'Support' });
  fScene.addButton({ title: 'Ouvrir… (Ctrl+O)' }).on('click', () => a.openFiles());
  fScene.addButton({ title: 'Enregistrer le projet (Ctrl+S)' }).on('click', () => a.saveProject());
  fScene.addBinding(state, 'scene', { options: optionsOf([...ctx.scenes, 'glb'], SCENE_LABELS), label: 'support' }).on('change', () => a.rebuildScene());
  const tilt = fScene.addBinding(state, 'tilt', { min: 0, max: 90, step: 1, label: 'inclinaison (°)' }).on('change', () => a.rebuildScene());
  const forGlb = [
    fScene.addBinding(state, 'animate', { label: 'animation' }).on('change', () => a.rebuildSim()),
    fScene.addBinding(state, 'glbInfo', { readonly: true, multiline: true, rows: 3, label: 'fichier' }),
    fScene.addButton({ title: 'Exporter le glb (atlas de traînées)' }).on('click', () => a.exportGlb()),
  ];
  fScene.addBinding(state, 'cam', { options: optionsOf(Object.keys(CAM_LABELS), CAM_LABELS), label: 'vue' }).on('change', () => a.setCam());
  fScene.addBinding(state, 'quality', { options: { auto: 'auto', 'léger': 'leger', standard: 'standard', studio: 'studio' }, label: 'qualité' }).on('change', () => a.setQuality());

  const fSim = pane.addFolder({ title: 'Simulation' });
  fSim.addBinding(state, 'preset', { options: optionsOf(PRESET_NAMES, PRESET_LABELS), label: 'ambiance' }).on('change', () => a.applyPreset(state.preset));
  fSim.addBinding(state, 'seed', { min: 1, max: 999, step: 1, label: 'graine' }).on('change', () => a.setSeed());
  fSim.addBinding(state, 'intensity', { min: 0, max: 1, step: 0.01, label: 'intensité' });
  fSim.addBinding(state, 'playing', { label: 'lecture' });
  fSim.addBinding(state, 'speed', { min: 0.1, max: 4, step: 0.05, label: 'vitesse' });
  fSim.addButton({ title: 'Recommencer' }).on('click', () => a.rebuildSim());

  const all = displayProxy(params, [...PARAM_GROUPS.flatMap((g) => g.controls), LOOP_CONTROL]);
  const param = (f: any, c: ParamControl) => f.addBinding(all, c.key, { min: c.min, max: c.max, step: c.step, label: c.label }).on('change', () => a.paramChanged(c.key, !!c.rebuild));

  const fBake = pane.addFolder({ title: 'Bake' });
  fBake.addBinding(state, 'bakeStatus', { readonly: true, label: 'état' });
  const start = fBake.addButton({ title: 'Baker la boucle' }).on('click', () => a.startBake());
  const cancel = fBake.addButton({ title: 'Annuler le bake' }).on('click', () => a.cancelBake());
  const download = fBake.addButton({ title: 'Télécharger .dsweat' }).on('click', () => a.downloadBake());
  param(fBake, LOOP_CONTROL);
  fBake.addBinding(state, 'bakeRes', { options: { '1024²': 1024, '2048²': 2048, '4096²': 4096 }, label: 'carte' }).on('change', () => a.refreshBakeStatus());
  const forBaked = [
    fBake.addBinding(state, 'source', { options: { 'simulation': 'live', 'fichier baké': 'file' }, label: 'affichage' }).on('change', () => a.applyWetSource()),
    fBake.addBinding(state, 'showBaked', { label: 'carte du bake' }).on('change', () => a.applyWetSource()),
  ];
  const periodic = fBake.addBinding(state, 'periodic', { label: 'vent périodique' }).on('change', () => a.rebuildSim());
  const report = fBake.addBinding(state, 'bake', { readonly: true, multiline: true, rows: 5, label: 'bilan' });

  const fC = pane.addFolder({ title: 'Comparer A | B', expanded: false });
  const keep = fC.addButton({ title: 'Garder ce fichier comme A' }).on('click', () => a.keepAsReference());
  fC.addButton({ title: 'Choisir A sur le disque…' }).on('click', () => a.pickReference());
  const curtain = fC.addBinding(state, 'compare', { label: 'rideau (C)' }).on('change', () => a.showCompare());
  const sideB = fC.addBinding(state, 'source', { options: { 'simulation': 'live', 'fichier baké': 'file' }, label: 'B, à droite' }).on('change', () => { a.applyWetSource(); a.showCompare(); });
  fC.addBinding(state, 'speed', { options: { '× 0,1': 0.1, '× 0,25': 0.25, '× 1': 1 }, label: 'ralenti' });
  fC.addBinding(state, 'compareInfo', { readonly: true, multiline: true, rows: 6, label: 'A et B' });

  const fParams = pane.addFolder({ title: 'Réglages (nouveau bake)', expanded: false });
  for (const g of PARAM_GROUPS) {
    const f = fParams.addFolder({ title: g.title, expanded: g.title === 'Émission' });
    if (g.title === 'Émission') f.addBinding(params, 'mode', { options: { sueur: 'sweat', pluie: 'rain', 'les deux': 'both' }, label: 'source' }).on('change', () => a.paramChanged('mode', true));
    for (const c of g.controls) param(f, c);
  }

  const fA = pane.addFolder({ title: 'Aspect (immédiat)', expanded: false });
  const look = (k: string, label: string, min: number, max: number, step = 0.01) => fA.addBinding(aspect, k, { min, max, step, label }).on('change', () => a.syncAspect());
  look('refract', 'réfraction', 0, 3); look('lens', 'lentille (pendantes)', 1, 8, 0.1); look('rimDark', 'bord sombre', 0, 1); look('caustic', 'caustique', 0, 2);
  look('sag', 'affaissement', 0, 3);
  const mm = { get capillary() { return +(aspect.capillaryLength * 1e3).toPrecision(9); }, set capillary(v: number) { aspect.capillaryLength = +(v / 1e3).toPrecision(12); } };
  fA.addBinding(mm, 'capillary', { min: 0.5, max: 10, step: 0.1, label: 'capillarité (mm)' }).on('change', () => a.syncAspect());
  const fHost = fA.addFolder({ title: 'Matière du support' });
  fHost.addBinding(state, 'support', { options: optionsOf(Object.keys(HOST_MATERIAL_LABELS), HOST_MATERIAL_LABELS), label: 'matière' }).on('change', () => a.applySupport());
  const host = (k: string, label: string, min: number, max: number, step = 0.01) => fHost.addBinding(aspect, k, { min, max, step, label }).on('change', () => a.syncAspect());
  host('darken', 'teinte mouillée', 0, 1); host('porosity', 'porosité', 0, 1); host('absorb', 'reste sombre ×', 1, 10, 0.1);
  host('absorbMin', 'toujours humide', 0, 1); host('filmCoat', 'éclat du film', 0, 1); host('filmHeight', 'relief du film', 0, 5);
  fHost.addBinding(state, 'dryness', { min: 0, max: 1, step: 0.01, label: 'séchage (abri)' });
  look('microDensity', 'micro-gouttes', 0, 1); look('regrowTime', 'repousse (s)', 0.5, 30, 0.5);
  look('condensation', 'buée', 0, 1); look('fogScale', 'grain de buée', 0.3, 3); look('fogVeil', 'voile', 0, 2);
  fA.addButton({ title: 'Rembuer' }).on('click', () => a.refog());
  fA.addBinding(state, 'frost', { min: 0, max: 1, step: 0.01, label: 'givre' });
  fA.addBinding(state, 'frostRate', { min: -0.2, max: 0.2, step: 0.01, label: 'gel (/s)' });
  fA.addBinding(sun, 'x', { min: -1, max: 1, step: 0.01, label: 'soleil x' });
  fA.addBinding(sun, 'z', { min: -1, max: 1, step: 0.01, label: 'soleil z' });

  const fM = pane.addFolder({ title: 'Masque', expanded: state.paint || state.showMask });
  fM.addBinding(state, 'paint', { label: 'pinceau' }).on('change', () => a.setPaintMode());
  fM.addBinding(state, 'brushMode', { options: { peindre: 'paint', effacer: 'erase' }, label: 'mode' });
  fM.addBinding(state, 'brushMm', { min: 2, max: 80, step: 1, label: 'rayon (mm)' });
  fM.addBinding(state, 'brushStrength', { min: 0.05, max: 1, step: 0.05, label: 'force' });
  fM.addBinding(state, 'showMask', { label: 'afficher' }).on('change', () => a.showMask());
  fM.addButton({ title: 'Tout émettre' }).on('click', () => a.fillMask(1));
  fM.addButton({ title: 'Rien' }).on('click', () => a.fillMask(0));
  fM.addButton({ title: 'Inverser' }).on('click', () => a.invertMask());
  fM.addBinding(state, 'maskInfo', { readonly: true, label: 'étendue' });

  const fV = pane.addFolder({ title: 'Taille à l\'écran du jeu', expanded: false });
  fV.addBinding(view, 'distance', { min: 0.2, max: 15, step: 0.1, label: 'distance (m)' });
  fV.addBinding(view, 'fov', { min: 20, max: 120, step: 1, label: 'champ horiz. (°)' });
  fV.addBinding(view, 'width', { options: { '1280 × 720': 1280, '1920 × 1080': 1920, '2560 × 1440': 2560, '3840 × 2160': 3840 }, label: 'écran' });
  fV.addBinding(view, 'renderScale', { min: 33, max: 100, step: 1, label: 'rendu (%)' });
  fV.addBinding(view, 'report', { readonly: true, multiline: true, rows: 4, label: 'résultat' });
  fV.addButton({ title: 'Voir à cette échelle' }).on('click', () => a.gameView());

  // après un clic, le bouton ou la case rend le clavier aux raccourcis (Tab garde sa cible : detail = 0)
  (pane.element as HTMLElement).addEventListener('click', (e) => {
    ctx.onActivity?.();
    const t = document.activeElement;
    if (e.detail > 0 && t instanceof HTMLElement && t.matches('button, input[type="checkbox"]')) t.blur();
  });

  let hasFile = false, compared = false;
  const refresh = () => {
    tilt.hidden = state.scene !== 'plane';
    for (const b of forGlb) b.hidden = state.scene !== 'glb';
    for (const b of forBaked) b.hidden = !hasFile;
    periodic.hidden = !hasFile && !state.periodic;
    report.hidden = state.bake === 'aucun bake';
    keep.disabled = !hasFile; sideB.hidden = !hasFile;
    curtain.hidden = state.compareInfo.startsWith('aucune');
    if (state.compare && !compared) fC.expanded = true; // le dossier s'ouvre quand une comparaison commence
    compared = state.compare;
    refreshing = true;
    try { pane.refresh(); } finally { refreshing = false; }
  };
  return {
    refresh,
    get viewOpen() { return fV.expanded as boolean; },
    get diagnosticOpen() { return !pane.hidden && fD.expanded; },
    toggleDiagnostic() {
      fD.expanded = pane.hidden || !fD.expanded;
      pane.hidden = false;
      if (fD.expanded) pane.element.scrollTop = 0;
    },
    downloadDisabled: () => Boolean(download.disabled),
    setBake({ canDownload, running, loaded }) {
      download.disabled = !canDownload;
      start.hidden = running; cancel.hidden = !running;
      hasFile = loaded;
      refresh();
    },
    toggle() { pane.hidden = !pane.hidden; },
  };
}
