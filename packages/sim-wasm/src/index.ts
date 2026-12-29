/**
 * Solveur de gouttes compilé depuis Rust (crates/drop-sweat-sim, étape 4.6), exposé avec l'interface de `DropSim`
 * utilisée par le bake : mêmes champs (tableaux typés lus directement dans la mémoire du module), mêmes méthodes,
 * même écouteur. Résultat identique au bit près à `DropSim` (stateHash, loopHash, fichier .dsweat).
 *
 * Usage : `await initSimWasm()` une fois, puis `new WasmDropSim(proxy, params)` comme `new DropSim(proxy, params)`.
 * Le maillage proxy (soudure, repères, BVH) reste construit par `buildProxy` et est recopié dans le module.
 *
 * Les tableaux sont des vues sur la mémoire du module ; elle peut grandir pendant un pas (grille d'humidité), ce qui
 * invalide les vues : les accesseurs les recréent au besoin, il ne faut donc pas garder une vue d'un pas à l'autre.
 */
import { withDefaults, baryPos, computeVertexNormals, dCbrt, DT, loopTicksOf, type DropParams, type Proxy, type SimListener } from '@drop-sweat/core';

interface Exports {
  memory: WebAssembly.Memory;
  ds_params_ptr(): number;
  ds_param_count(): number;
  ds_proxy_new(nVerts: number, nTris: number, nodeCount: number): number;
  ds_proxy_ptr(px: number, field: number): number;
  ds_proxy_set(px: number, shells: number, totalArea: number): void;
  ds_sim_new(px: number, recordWet: number): number;
  ds_sim_free(s: number): void;
  ds_set_listener(s: number, handle: number, mask: number): void;
  ds_step(s: number, n: number): void;
  ds_set_pose(s: number, on: number): void;
  ds_set_pose_gravity(s: number, on: number): void;
  ds_set_rain(s: number, dx: number, dy: number, dz: number): void;
  ds_set_gravity(s: number, x: number, y: number, z: number): void;
  ds_reset_forcing(s: number): void;
  ds_loop_hash(s: number): number;
  ds_state_hash(s: number, withClock: number): number;
  ds_get(s: number, which: number): number;
  ds_counters(s: number): number;
  ds_sim_ptr(s: number, field: number): number;
}

let W: Exports | null = null;
/** solveurs vivants par identifiant d'écouteur (les rappels du module arrivent avec cet identifiant) */
const registry: (WasmDropSim | undefined)[] = [];

const imports = {
  env: {
    ds_on_birth: (h: number, i: number, from: number) => registry[h]?.listener?.onBirth?.(i, from),
    ds_on_death: (h: number, i: number, cause: number, into: number) => registry[h]?.listener?.onDeath?.(i, cause, into),
    ds_on_merge: (h: number, s: number, k: number) => registry[h]?.listener?.onMerge?.(s, k),
    ds_on_arc_start: (h: number, a: number, from: number) => registry[h]?.listener?.onArcStart?.(a, from),
    ds_on_arc_end: (h: number, a: number, landed: number) => registry[h]?.listener?.onArcEnd?.(a, landed),
    ds_on_deposit: (h: number, x: number, y: number, z: number, r: number, tick: number, drop: number) =>
      registry[h]?.listener?.onDeposit?.(x, y, z, r, tick, drop),
  },
};

/**
 * Charge le module (une fois). Sans argument : `../wasm/drop_sweat_sim.wasm` à côté de ce fichier (Node : lecture du
 * fichier ; navigateur : fetch, l'URL est reprise par Vite comme ressource).
 */
export async function initSimWasm(source?: BufferSource | WebAssembly.Module | URL | string): Promise<void> {
  if (W) return;
  let mod: WebAssembly.Module;
  if (source instanceof WebAssembly.Module) mod = source;
  else if (source && !(source instanceof URL) && typeof source !== 'string') mod = await WebAssembly.compile(source);
  else {
    const url = source ? new URL(String(source), import.meta.url) : new URL('../wasm/drop_sweat_sim.wasm', import.meta.url);
    let bytes: ArrayBuffer | Uint8Array;
    if (url.protocol === 'file:') {
      const fsName = 'node:fs/promises', urlName = 'node:url';
      const fs = await import(/* @vite-ignore */ fsName) as typeof import('node:fs/promises');
      const nu = await import(/* @vite-ignore */ urlName) as typeof import('node:url');
      bytes = await fs.readFile(nu.fileURLToPath(url));
    } else {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`sim-wasm : ${url} introuvable (${r.status})`);
      bytes = await r.arrayBuffer();
    }
    mod = await WebAssembly.compile(bytes as BufferSource);
  }
  const inst = await WebAssembly.instantiate(mod, imports);
  W = inst.exports as unknown as Exports;
}

export function simWasmReady(): boolean { return W !== null; }

function wasm(): Exports {
  if (!W) throw new Error('sim-wasm : initSimWasm() doit être appelé (et attendu) avant de créer un WasmDropSim');
  return W;
}

/** Ordre des paramètres attendu par `Params::from_slice` (crates/drop-sweat-sim/src/sim.rs). */
function paramArray(p: DropParams): number[] {
  const mode = p.mode === 'sweat' ? 0 : p.mode === 'rain' ? 1 : 2;
  return [
    p.seed, p.gravity[0], p.gravity[1], p.gravity[2], p.maxDrops, p.contactAngle, mode, p.siteDensity, p.growthRate,
    p.siteDelayMin, p.siteDelayMax, p.rainRate, p.rainDir[0], p.rainDir[1], p.rainDir[2], p.rainRadiusMin, p.rainRadiusMax,
    p.pinRadius, p.wetPinScale, p.stopFactor, p.mobility, p.maxSpeed, p.velTau, p.wanderAmp, p.wanderFreq, p.wetAttract,
    p.wind[0], p.wind[1], p.wind[2], p.gustAmp, p.gustFreq, p.filmThickness, p.trailWidth, p.wetLossReduce, p.dryTime,
    p.wetCell, p.beadSpacingMin, p.beadSpacingMax, p.beadFraction, p.beadMinSpeed, p.evaporation, p.mergeFactor,
    p.hangRadius, p.detachFraction, p.edgeAngle, p.edgeEscapeSpeed, p.maxFallTime, p.landKeep, p.splashBeads, p.volMin,
    p.loopDuration, p.wanderSlowAmp, p.wanderSlowFreq,
  ];
}

type TA = Float64Array | Float32Array | Int32Array | Uint32Array | Uint8Array | Int8Array;
type Ctor<T extends TA> = new (buffer: ArrayBuffer, byteOffset: number, length: number) => T;

function uploadProxy(w: Exports, px: Proxy): number {
  const b = px.bvh;
  const h = w.ds_proxy_new(px.nVerts, px.nTris, b.nodeCount);
  const put = <T extends TA>(field: number, C: Ctor<T>, src: ArrayLike<number>, len: number) => {
    const ptr = w.ds_proxy_ptr(h, field);
    new C(w.memory.buffer as ArrayBuffer, ptr, len).set(len === src.length ? src : Array.prototype.slice.call(src, 0, len));
  };
  const nv = px.nVerts, nt = px.nTris, nn = b.nodeCount;
  put(0, Float64Array, px.pos, nv * 3);
  put(1, Uint32Array, px.tri, nt * 3);
  put(2, Float32Array, px.mask, nv);
  put(3, Int32Array, px.nbTri, nt * 3);
  put(4, Int8Array, px.nbEdge, nt * 3);
  put(5, Float64Array, px.e1, nt * 3);
  put(6, Float64Array, px.e2, nt * 3);
  put(7, Float64Array, px.n, nt * 3);
  put(8, Float64Array, px.area, nt);
  put(9, Float64Array, px.l1, nt);
  put(10, Float64Array, px.x2, nt);
  put(11, Float64Array, px.y2, nt);
  put(12, Float64Array, px.edgeCos, nt * 3);
  put(13, Uint8Array, px.edgeConvex, nt * 3);
  put(14, Int32Array, px.shell, nt);
  put(15, Float64Array, b.bounds.subarray(0, nn * 6), nn * 6);
  put(16, Int32Array, b.left.subarray(0, nn), nn);
  put(17, Int32Array, b.right.subarray(0, nn), nn);
  put(18, Int32Array, b.triOrder, nt);
  w.ds_proxy_set(h, px.shells, px.totalArea);
  return h;
}

const L_BIRTH = 1, L_DEATH = 2, L_MERGE = 4, L_ARC_START = 8, L_ARC_END = 16, L_DEPOSIT = 32;

/** `DropSim` exécuté par le module Rust (sous-ensemble de l'interface : celui du bake et des outils de mesure). */
export class WasmDropSim {
  readonly px: Proxy;
  /** paramètres (lecture seule : le module garde ceux de la construction) */
  readonly p: DropParams;
  readonly cap: number;
  readonly arcCap: number;
  readonly siteCount: number;
  readonly vertexNormal: Float64Array;
  private readonly w: Exports;
  private ptr: number;
  private readonly handle: number;
  private readonly cTheta: number;
  private readonly g: [number, number, number];
  private _listener: SimListener | null = null;

  private buf: ArrayBuffer | null = null;
  private _tri!: Int32Array; private _u!: Float64Array; private _v!: Float64Array; private _vel!: Float64Array;
  private _vol!: Float64Array; private _state!: Uint8Array; private _id!: Uint32Array; private _rank!: Float64Array;
  private _site!: Int32Array; private _pend!: Float64Array; private _rad!: Float64Array; private _parent!: Int32Array;
  private _birth!: Int32Array; private _edgeOut!: Float64Array;
  private _arcAlive!: Uint8Array; private _arcP0!: Float64Array; private _arcV0!: Float64Array; private _arcPrev!: Float64Array;
  private _arcVol!: Float64Array; private _arcRank!: Float64Array; private _arcTick0!: Int32Array; private _arcTri!: Int32Array;
  private _arcId!: Uint32Array; private _poseBuf!: Float64Array; private _poseGBuf!: Float64Array;

  constructor(px: Proxy, params: Partial<DropParams> = {}, opts: { recordWet?: boolean } = {}) {
    const w = (this.w = wasm());
    this.px = px;
    this.p = withDefaults(params);
    const pa = paramArray(this.p);
    if (pa.length !== w.ds_param_count()) throw new Error('sim-wasm : nombre de paramètres différent du module');
    const pxh = uploadProxy(w, px);
    new Float64Array(w.memory.buffer, w.ds_params_ptr(), pa.length).set(pa);
    this.ptr = w.ds_sim_new(pxh, opts.recordWet ? 1 : 0);
    let h = registry.indexOf(undefined);
    if (h < 0) h = registry.length;
    registry[h] = this;
    this.handle = h;
    this.cap = w.ds_get(this.ptr, 5);
    this.arcCap = w.ds_get(this.ptr, 6);
    this.siteCount = w.ds_get(this.ptr, 7);
    this.cTheta = w.ds_get(this.ptr, 8);
    this.g = [this.p.gravity[0], this.p.gravity[1], this.p.gravity[2]];
    this.vertexNormal = computeVertexNormals(px);
  }

  /** Libère la mémoire du module (le solveur n'est plus utilisable). */
  dispose(): void {
    if (!this.ptr) return;
    this.w.ds_sim_free(this.ptr);
    this.ptr = 0;
    registry[this.handle] = undefined;
  }

  private views(): void {
    const w = this.w, mem = w.memory.buffer as ArrayBuffer, s = this.ptr, cap = this.cap, ac = this.arcCap;
    const v = <T extends TA>(C: Ctor<T>, field: number, len: number) => new C(mem, w.ds_sim_ptr(s, field), len);
    this._tri = v(Int32Array, 0, cap); this._u = v(Float64Array, 1, cap); this._v = v(Float64Array, 2, cap);
    this._vel = v(Float64Array, 3, cap * 3); this._vol = v(Float64Array, 4, cap); this._state = v(Uint8Array, 5, cap);
    this._id = v(Uint32Array, 6, cap); this._rank = v(Float64Array, 7, cap); this._site = v(Int32Array, 8, cap);
    this._pend = v(Float64Array, 9, cap); this._rad = v(Float64Array, 10, cap); this._parent = v(Int32Array, 11, cap);
    this._birth = v(Int32Array, 12, cap); this._edgeOut = v(Float64Array, 13, cap * 3);
    this._arcAlive = v(Uint8Array, 20, ac); this._arcP0 = v(Float64Array, 21, ac * 3); this._arcV0 = v(Float64Array, 22, ac * 3);
    this._arcPrev = v(Float64Array, 23, ac * 3); this._arcVol = v(Float64Array, 24, ac); this._arcRank = v(Float64Array, 25, ac);
    this._arcTick0 = v(Int32Array, 26, ac); this._arcTri = v(Int32Array, 27, ac); this._arcId = v(Uint32Array, 28, ac);
    this._poseBuf = v(Float64Array, 30, this.px.nVerts * 3);
    this._poseGBuf = v(Float64Array, 32, this.px.nTris * 3);
    this.buf = mem;
  }
  /** la mémoire a grandi : l'ancien tampon est détaché (longueur nulle) ; `memory.buffer` est un accesseur lent */
  private fresh(): void { if (this.buf === null || this.buf.byteLength === 0) this.views(); }

  get tri(): Int32Array { this.fresh(); return this._tri; }
  get u(): Float64Array { this.fresh(); return this._u; }
  get v(): Float64Array { this.fresh(); return this._v; }
  get vel(): Float64Array { this.fresh(); return this._vel; }
  get vol(): Float64Array { this.fresh(); return this._vol; }
  get state(): Uint8Array { this.fresh(); return this._state; }
  get id(): Uint32Array { this.fresh(); return this._id; }
  get rank(): Float64Array { this.fresh(); return this._rank; }
  get site(): Int32Array { this.fresh(); return this._site; }
  get pend(): Float64Array { this.fresh(); return this._pend; }
  get rad(): Float64Array { this.fresh(); return this._rad; }
  get parent(): Int32Array { this.fresh(); return this._parent; }
  get birth(): Int32Array { this.fresh(); return this._birth; }
  get edgeOut(): Float64Array { this.fresh(); return this._edgeOut; }
  get arcAlive(): Uint8Array { this.fresh(); return this._arcAlive; }
  get arcP0(): Float64Array { this.fresh(); return this._arcP0; }
  get arcV0(): Float64Array { this.fresh(); return this._arcV0; }
  get arcPrev(): Float64Array { this.fresh(); return this._arcPrev; }
  get arcVol(): Float64Array { this.fresh(); return this._arcVol; }
  get arcRank(): Float64Array { this.fresh(); return this._arcRank; }
  get arcTick0(): Int32Array { this.fresh(); return this._arcTick0; }
  get arcTri(): Int32Array { this.fresh(); return this._arcTri; }
  get arcId(): Uint32Array { this.fresh(); return this._arcId; }

  get tick(): number { return this.w.ds_get(this.ptr, 0); }
  get used(): number { return this.w.ds_get(this.ptr, 1); }
  get alive(): number { return this.w.ds_get(this.ptr, 2); }
  get arcUsed(): number { return this.w.ds_get(this.ptr, 3); }
  get arcCount(): number { return this.w.ds_get(this.ptr, 4); }
  get loopTicks(): number { return loopTicksOf(this.p.loopDuration); }
  /** nombre de cases mouillées de la grille d'humidité du solveur */
  get wetSize(): number { return this.w.ds_get(this.ptr, 9); }

  get stats() {
    const c = new Float64Array(this.w.memory.buffer, this.w.ds_counters(this.ptr), 15);
    return { emitted: c[0], merged: c[1], detached: c[2], landed: c[3], beads: c[4], edgeEscapes: c[5], shellJumps: c[6], maxCrossings: c[7], rejectedRain: c[14] };
  }
  get ledger() {
    const c = new Float64Array(this.w.memory.buffer, this.w.ds_counters(this.ptr), 15);
    return { emitted: c[8], deposited: c[9], evaporated: c[10], exited: c[11], culled: c[12], impactRemainder: c[13] };
  }

  get listener(): SimListener | null { return this._listener; }
  set listener(l: SimListener | null) {
    this._listener = l;
    const m = !l ? 0 : (l.onBirth ? L_BIRTH : 0) | (l.onDeath ? L_DEATH : 0) | (l.onMerge ? L_MERGE : 0)
      | (l.onArcStart ? L_ARC_START : 0) | (l.onArcEnd ? L_ARC_END : 0) | (l.onDeposit ? L_DEPOSIT : 0);
    this.w.ds_set_listener(this.ptr, this.handle, m);
  }

  get gravity(): readonly number[] { return this.g; }
  setGravity(x: number, y: number, z: number): void {
    this.g[0] = x; this.g[1] = y; this.g[2] = z;
    this.w.ds_set_gravity(this.ptr, x, y, z);
  }

  setPose(deformed: ArrayLike<number> | null): void {
    if (!deformed) { this.w.ds_set_pose(this.ptr, 0); return; }
    this.fresh();
    this._poseBuf.set(deformed);
    this.w.ds_set_pose(this.ptr, 1);
  }

  /** Tampon de gravité de pose dans la mémoire WASM (3 par triangle) pour écriture directe sans copie. */
  poseGravityBuffer(): Float64Array {
    this.fresh();
    return this._poseGBuf;
  }

  /** Gravité de pose déjà calculée par triangle (3 par triangle, repère de repos) ; évite un second parcours des triangles. */
  setPoseGravity(poseG: Float64Array | null): void {
    if (!poseG) { this.w.ds_set_pose_gravity(this.ptr, 0); return; }
    this.fresh();
    if (poseG !== this._poseGBuf) this._poseGBuf.set(poseG);
    this.w.ds_set_pose_gravity(this.ptr, 1);
  }

  /** Remplace la direction de pluie et l'exposition calculée, puis reconstruit la table d'échantillonnage. */
  setRain(dir: [number, number, number], exposure: Float64Array): void {
    this.p.rainDir = [dir[0], dir[1], dir[2]];
    const ptr = this.w.ds_sim_ptr(this.ptr, 31);
    new Float64Array(this.w.memory.buffer as ArrayBuffer, ptr, this.px.nTris).set(exposure);
    this.w.ds_set_rain(this.ptr, dir[0], dir[1], dir[2]);
  }

  step(): void { this.w.ds_step(this.ptr, 1); }
  /** n pas d'affilée (sans repasser par JavaScript entre deux). */
  steps(n: number): void { this.w.ds_step(this.ptr, n); }
  resetForcing(): void { this.w.ds_reset_forcing(this.ptr); }
  loopHash(): number { return this.w.ds_loop_hash(this.ptr) >>> 0; }
  stateHash(withClock = true): number { return this.w.ds_state_hash(this.ptr, withClock ? 1 : 0) >>> 0; }

  radiusOf(vol: number): number { return dCbrt(vol / this.cTheta); }
  volumeOf(radius: number): number { return this.cTheta * radius * radius * radius; }
  position(i: number, out: number[] | Float64Array): void { baryPos(this.px, this.tri[i], this.u[i], this.v[i], out); }
  arcPosition(a: number, tick: number, out: number[] | Float64Array): void {
    const s = (tick - this.arcTick0[a]) * DT, o = a * 3, g = this.g, P0 = this.arcP0, V0 = this.arcV0;
    out[0] = P0[o] + V0[o] * s + 0.5 * g[0] * s * s;
    out[1] = P0[o + 1] + V0[o + 1] * s + 0.5 * g[1] * s * s;
    out[2] = P0[o + 2] + V0[o + 2] * s + 0.5 * g[2] * s * s;
  }
}
