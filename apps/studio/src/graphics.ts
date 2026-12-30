// Profils graphiques du Studio (auto / léger / standard / studio) : détection matérielle et persistance locale.
import type { DropQuality, WetnessQuality } from '@drop-sweat/three';

export type QualityChoice = 'auto' | 'leger' | 'standard' | 'studio';
export type QualityTier = 'leger' | 'standard' | 'studio';

export const QUALITY_STORAGE_KEY = 'drop-sweat-studio:quality';

export const QUALITY_LABELS: Record<QualityChoice, string> = {
  auto: 'auto',
  leger: 'léger',
  standard: 'standard',
  studio: 'studio',
};

export interface GraphicsProfile {
  tier: QualityTier;
  /** plafond du ratio de pixels (devicePixelRatio) */
  maxDpr: number;
  /** anticrénelage à la création du renderer */
  antialias: boolean;
  /** finesse des gouttes instanciées */
  dropQuality: DropQuality;
  /** qualité du shader d'humidité : 4 lectures / 1 octave en 'lite', 13 lectures / 3 octaves en 'full' */
  wetnessQuality: WetnessQuality;
  /** résolution de la carte d'humidité live (512 = 4 Mo, 1024 = 16 Mo) */
  wetRes: number;
  /** intervalle minimal entre deux envois de la carte d'humidité live au GPU (ms) */
  wetUploadMs: number;
  /** nombre maximal de ticks simulés par image */
  maxTicksPerFrame: number;
  /** budget CPU par image pour le solveur live (ms) */
  maxStepMs: number;
}

export const GRAPHICS_PROFILES: Record<QualityTier, GraphicsProfile> = {
  leger: {
    tier: 'leger',
    maxDpr: 1,
    antialias: false,
    dropQuality: 'game',
    wetnessQuality: 'lite',
    wetRes: 512,
    wetUploadMs: 100,
    maxTicksPerFrame: 3,
    maxStepMs: 6,
  },
  standard: {
    tier: 'standard',
    maxDpr: 1.5,
    antialias: true,
    dropQuality: 'game',
    wetnessQuality: 'full',
    wetRes: 1024,
    wetUploadMs: 50,
    maxTicksPerFrame: 6,
    maxStepMs: 12,
  },
  studio: {
    tier: 'studio',
    maxDpr: 2,
    antialias: true,
    dropQuality: 'studio',
    wetnessQuality: 'full',
    wetRes: 1024,
    wetUploadMs: 50,
    maxTicksPerFrame: 8,
    maxStepMs: Infinity,
  },
};

export interface HardwareHints {
  userAgent?: string;
  coarsePointer?: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  gpuText?: string;
  isFallbackAdapter?: boolean;
  backend?: 'webgpu' | 'webgl2';
}

export function parseQualityChoice(raw: string | null | undefined): QualityChoice | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (v === 'auto' || v === 'leger' || v === 'standard' || v === 'studio') return v;
  return null;
}

export function loadQualityChoice(storage?: Pick<Storage, 'getItem'> | null): QualityChoice {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    return parseQualityChoice(store?.getItem(QUALITY_STORAGE_KEY)) ?? 'auto';
  } catch {
    return 'auto';
  }
}

export function saveQualityChoice(choice: QualityChoice, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(QUALITY_STORAGE_KEY, choice);
  } catch {
    // mode privé ou stockage indisponible : ignoré sans erreur
  }
}

const MOBILE_UA = /android|iphone|ipad|ipod|mobile/i;
const SOFTWARE_GPU = /swiftshader|llvmpipe|lavapipe|software|basic render|warp/i;
const MOBILE_GPU = /adreno|mali-|powervr|apple\s+a\d/i;
const INTEL_DISCRETE = /intel.*arc\s+[ab]\d/i;
const INTEL_GPU = /\bintel\b/i;
const AMD_IGPU = /radeon\s*\(tm\)\s*graphics|vega\s*[3678]\b|radeon\s*[678][4689]0m|renoir|cezanne|rembrandt|phoenix|picasso|raven|lucienne|barcelo/i;
const STRONG_GPU = /\b(rtx|gtx|quadro|titan)\b|radeon\s+(rx|pro)|arc\s+[ab]\d|apple\s+m[1-9]/i;

/** Choisit le palier graphique en mode auto à partir des indices matériels et GPU disponibles. */
export function detectQualityTier(hints: HardwareHints): QualityTier {
  if (hints.isFallbackAdapter) return 'leger';
  if (hints.coarsePointer || (hints.userAgent && MOBILE_UA.test(hints.userAgent))) return 'leger';
  const gpu = hints.gpuText ?? '';
  if (gpu && SOFTWARE_GPU.test(gpu)) return 'leger';
  if (hints.deviceMemory !== undefined && hints.deviceMemory <= 4) return 'leger';
  if (hints.hardwareConcurrency !== undefined && hints.hardwareConcurrency <= 4) return 'leger';
  if (gpu) {
    if (MOBILE_GPU.test(gpu)) return 'leger';
    if (INTEL_GPU.test(gpu) && !INTEL_DISCRETE.test(gpu)) return 'leger';
    if (AMD_IGPU.test(gpu)) return 'leger';
    if (STRONG_GPU.test(gpu)) return 'studio';
  }
  return 'standard';
}

export function resolveGraphicsProfile(choice: QualityChoice, hints: HardwareHints): GraphicsProfile {
  const tier: QualityTier = choice === 'auto' ? detectQualityTier(hints) : choice;
  return GRAPHICS_PROFILES[tier];
}

export function collectBrowserHints(): HardwareHints {
  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  const coarsePointer = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(pointer: coarse)').matches : false;
  return {
    userAgent: nav?.userAgent,
    coarsePointer,
    hardwareConcurrency: nav?.hardwareConcurrency,
    deviceMemory: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : undefined,
  };
}

/** Lit le nom du GPU depuis le backend Three.js (WebGPU adapter.info ou WebGL2 UNMASKED_RENDERER_WEBGL). */
export function collectBackendGpuHints(renderer: unknown, backend: 'webgpu' | 'webgl2'): Partial<HardwareHints> {
  const b = (renderer as { backend?: Record<string, any> } | null)?.backend;
  if (!b) return { backend };
  if (backend === 'webgpu') {
    const adapter = b.adapter as { info?: Record<string, string>; isFallbackAdapter?: boolean } | undefined;
    const info = adapter?.info;
    const gpuText = info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') : '';
    return { backend, gpuText: gpuText || undefined, isFallbackAdapter: Boolean(adapter?.isFallbackAdapter) };
  }
  const gl = b.gl as WebGL2RenderingContext | undefined;
  if (!gl) return { backend };
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return { backend, gpuText: typeof raw === 'string' && raw ? raw : undefined };
  } catch {
    return { backend };
  }
}
