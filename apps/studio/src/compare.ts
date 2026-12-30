// Comparaison A | B (lot 6.6c) : une boucle gardée à gauche du rideau, l'affichage courant (simulation ou fichier) à droite.
// Même support, même caméra, même pose, même instant, même lumière. A garde l'aspect du moment où elle a été choisie.
//
// Deux rendus complets, dans deux textures, assemblés au rideau. Pas de `setScissor` : Three.js r187 découperait aussi la
// passe principale, et une goutte proche du rideau lirait un fond vide de l'autre côté. Ici, A contre A redonne l'image
// simple au pixel près.
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { applyWetness, DropField, DropSweatPlayer, wetSourceFromImage, type DropQuality, type DropSweatAsset, type WetnessQuality } from '@drop-sweat/three';
import { applyAspect, type Aspect, type ShownSolver } from './aspect.ts';

const { screenUV, texture, uniform } = TSLTyped as any;

/** ce que A et B ont en commun à chaque image */
export interface SharedFrame { time: number; dt: number; intensity: number; dryness: number; frost: number; fogAge: number; lightDir: THREE.Vector3 }

export interface ReferenceOptions {
  asset: DropSweatAsset;
  name: string;
  /** tick de la simulation où la boucle commence (τ = 0) */
  start: number;
  host: THREE.Mesh;
  /** matériau neuf du support, avant humidité */
  material: THREE.MeshPhysicalNodeMaterial;
  aspect: Aspect;
  /** valeurs du solveur si le fichier ne les donne pas */
  solver: ShownSolver;
  metersPerUV: number;
  uvChannel: 0 | 1;
  debugView: number;
  maxInstances: number;
  dropQuality?: DropQuality;
  wetnessQuality?: WetnessQuality;
}

/** côté A : lecteur, gouttes et matériau à part, sur le même support que B. Caché hors du rendu de `CurtainView`. */
export class Reference {
  readonly name: string;
  readonly start: number;
  readonly player: DropSweatPlayer;
  readonly field: DropField;
  readonly host: THREE.Mesh;
  private readonly wet: ReturnType<typeof applyWetness>;
  private readonly wetTexture: THREE.Texture;

  constructor(renderer: THREE.WebGPURenderer, o: ReferenceOptions) {
    this.host = o.host; this.name = o.name; this.start = o.start;
    const { file, meta } = o.asset, own = meta.params as Partial<ShownSolver>;
    const solver = { contactAngle: own.contactAngle ?? o.solver.contactAngle, dryTime: own.dryTime ?? o.solver.dryTime };
    // boucle sans carte d'humidité : support sec
    const map = file.wetMap ?? { data: new Uint8Array(4), width: 1, height: 1 };
    const { source, texture: wetTexture } = wetSourceFromImage(map.data, map.width, map.height, meta.loopDuration);
    this.wetTexture = wetTexture;
    // matériau de A : construit sur le support, puis rangé ; `render` le pose le temps d'un rendu
    const shown = o.host.material;
    o.host.material = o.material;
    try { this.wet = applyWetness(o.host, source, { uvChannel: o.uvChannel, metersPerUV: o.metersPerUV, wetnessQuality: o.wetnessQuality }); } finally { o.host.material = shown; }
    this.field = new DropField({ maxInstances: o.maxInstances, quality: o.dropQuality, renderer });
    this.field.commit(0);
    o.host.add(this.field);
    this.player = new DropSweatPlayer(o.asset, o.host, { field: this.field, wet: this.wet, renderer, onWarning: (w) => console.warn(w) });
    applyAspect(this.field, this.wet, o.aspect, solver, o.metersPerUV, o.debugView);
  }

  get material(): THREE.Material { return this.wet.material; }
  set debugView(value: number) { this.wet.uniforms.debugView.value = value; }

  update(f: SharedFrame, camera: THREE.Camera): void {
    const p = this.player;
    p.intensity = f.intensity;
    p.dryness = f.dryness;
    p.frost = f.frost; // avant `syncTime`, qui fige les gouttes de cette image
    p.syncTime(f.time, f.dt, camera);
    this.wet.uniforms.fogAge.value = f.fogAge;
    this.field.material.dropUniforms.lightDir.value.copy(f.lightDir);
  }

  dispose(): void {
    this.player.dispose();
    this.host.remove(this.field);
    this.field.dispose();
    this.wet.material.dispose();
    this.wetTexture.dispose();
  }
}

/**
 * Les deux rendus et leur assemblage. Un seul exemplaire pour la séance : Three.js garde une copie du fond des gouttes par
 * cible de rendu, et ne la libère pas avec elle.
 */
export class CurtainView {
  private readonly renderer: THREE.WebGPURenderer;
  private readonly targets: THREE.RenderTarget[];
  private readonly pipeline: THREE.RenderPipeline;
  private readonly split = uniform(0.5);
  private readonly size = new THREE.Vector2();
  constructor(renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;
    // mêmes réglages que la cible interne du moteur (`_getFrameBufferTarget`)
    this.targets = [0, 1].map(() => new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, samples: renderer.samples }));
    const [a, b] = this.targets.map((t) => texture(t.texture, screenUV));
    this.pipeline = new THREE.RenderPipeline(renderer, screenUV.x.lessThan(this.split).select(a, b));
  }
  /** `x` : place du rideau, 0 (bord gauche) à 1. `fieldB` : gouttes de B, enfants du même support */
  render(scene: THREE.Scene, camera: THREE.Camera, x: number, a: Reference, fieldB: DropField): void {
    const { renderer } = this, { host, field, material } = a, { width, height } = renderer.getDrawingBufferSize(this.size);
    this.split.value = x;
    for (const t of this.targets) t.setSize(width, height);
    const materialB = host.material, seenB = fieldB.visible;
    try {
      fieldB.visible = false;
      host.material = material;
      renderer.setRenderTarget(this.targets[0]);
      renderer.render(scene, camera);
      fieldB.visible = seenB; field.visible = false;
      host.material = materialB;
      renderer.setRenderTarget(this.targets[1]);
      renderer.render(scene, camera);
    } finally {
      fieldB.visible = seenB; field.visible = false;
      host.material = materialB;
      renderer.setRenderTarget(null);
    }
    this.pipeline.render();
  }
  /** rend la mémoire de la carte graphique ; le prochain rendu la reprend */
  release(): void { for (const t of this.targets) t.dispose(); }
}

/** « boucle exacte de 5 s » : ce que le fichier dit de lui-même */
export function describeLoop({ meta }: DropSweatAsset): string {
  const kind = meta.loop?.kind === 'exact' ? 'exacte' : meta.loop?.kind === 'approx' ? `approchée (${meta.loop.stitched} raccord${meta.loop.stitched > 1 ? 's' : ''})` : 'de nature inconnue';
  return `boucle ${kind} de ${+meta.loopDuration.toFixed(2)} s`;
}

/** Rideau à l'écran : ligne que l'on glisse à la souris ou aux flèches, et noms de A et de B de chaque côté. */
export class CurtainHandle {
  private readonly el = document.getElementById('curtain')!;
  private readonly names = [document.getElementById('curtain-a')!, document.getElementById('curtain-b')!];
  private x = 0.5;
  private readonly onMove?: () => void;
  constructor(onMove?: () => void) {
    this.onMove = onMove;
    this.el.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); this.el.setPointerCapture(e.pointerId); } });
    this.el.addEventListener('pointermove', (e) => { if (this.el.hasPointerCapture(e.pointerId)) this.move(e.clientX / innerWidth); });
    this.el.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowLeft' ? -0.01 : e.key === 'ArrowRight' ? 0.01 : 0;
      if (!step) return;
      e.preventDefault(); e.stopPropagation(); // sinon la flèche droite avance aussi la simulation
      this.move(this.x + step);
    });
  }
  get position(): number { return this.x; }
  move(x: number): void {
    this.x = Math.min(1, Math.max(0, x));
    this.el.style.left = `${this.x * 100}%`;
    this.el.setAttribute('aria-valuenow', String(Math.round(this.x * 100)));
    this.onMove?.();
  }
  show(a: string, b: string): void {
    this.names[0].textContent = `A · ${a}`; this.names[1].textContent = `B · ${b}`;
    this.el.hidden = false;
  }
  hide(): void { this.el.hidden = true; }
}
