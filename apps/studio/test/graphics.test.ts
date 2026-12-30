import { describe, it, expect } from 'vitest';
import {
  detectQualityTier, GRAPHICS_PROFILES, loadQualityChoice, parseQualityChoice,
  QUALITY_STORAGE_KEY, resolveGraphicsProfile, saveQualityChoice,
} from '../src/graphics.ts';

describe('profils graphiques du Studio', () => {
  it('le profil léger réduit DPR, carte, upload, budget CPU, géométrie et shader', () => {
    const l = GRAPHICS_PROFILES.leger;
    const s = GRAPHICS_PROFILES.studio;
    expect(l.maxDpr).toBe(1);
    expect(l.antialias).toBe(false);
    expect(l.dropQuality).toBe('game');
    expect(l.wetnessQuality).toBe('lite');
    expect(l.wetRes).toBe(512);
    expect(l.wetUploadMs).toBeGreaterThanOrEqual(100);
    expect(l.maxTicksPerFrame).toBeLessThanOrEqual(3);
    expect(Number.isFinite(l.maxStepMs)).toBe(true);
    expect(s.maxDpr).toBe(2);
    expect(s.dropQuality).toBe('studio');
    expect(s.wetnessQuality).toBe('full');
    expect(s.wetRes).toBe(1024);
  });

  it('détecte mobile, iGPU, moteur logiciel et GPU dédié en mode auto', () => {
    expect(detectQualityTier({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' })).toBe('leger');
    expect(detectQualityTier({ coarsePointer: true })).toBe('leger');
    expect(detectQualityTier({ isFallbackAdapter: true, hardwareConcurrency: 16 })).toBe('leger');
    expect(detectQualityTier({ gpuText: 'Google SwiftShader', hardwareConcurrency: 16 })).toBe('leger');
    expect(detectQualityTier({ gpuText: 'Intel(R) UHD Graphics 620', hardwareConcurrency: 8, deviceMemory: 8 })).toBe('leger');
    expect(detectQualityTier({ gpuText: 'AMD Radeon(TM) Graphics', hardwareConcurrency: 8, deviceMemory: 8 })).toBe('leger');
    expect(detectQualityTier({ hardwareConcurrency: 4, deviceMemory: 8 })).toBe('leger');
    expect(detectQualityTier({ hardwareConcurrency: 8, deviceMemory: 4 })).toBe('leger');
    expect(detectQualityTier({ gpuText: 'NVIDIA GeForce RTX 4080', hardwareConcurrency: 16, deviceMemory: 8 })).toBe('studio');
    expect(detectQualityTier({ gpuText: 'Apple M4', hardwareConcurrency: 10, deviceMemory: 8 })).toBe('studio');
    expect(detectQualityTier({ gpuText: 'Intel Arc A770', hardwareConcurrency: 12, deviceMemory: 8 })).toBe('studio');
    expect(detectQualityTier({ hardwareConcurrency: 8, deviceMemory: 8 })).toBe('standard');
  });

  it('persiste et relit le choix dans localStorage', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    expect(loadQualityChoice(storage)).toBe('auto');
    saveQualityChoice('leger', storage);
    expect(map.get(QUALITY_STORAGE_KEY)).toBe('leger');
    expect(loadQualityChoice(storage)).toBe('leger');
    expect(parseQualityChoice('Léger')).toBe('leger');
    expect(parseQualityChoice('invalide')).toBeNull();
    expect(resolveGraphicsProfile('leger', { gpuText: 'NVIDIA RTX 4080' }).tier).toBe('leger');
  });
});
