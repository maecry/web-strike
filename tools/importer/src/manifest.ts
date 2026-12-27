import { createHash } from 'node:crypto';

export const MAP_MATERIAL_KEYS = [
  'sand_floor',
  'cobble_floor',
  'sand_wall',
  'plaster_wall',
  'stone_wall',
  'terracotta',
  'wood_door',
  'wood_crate',
  'metal',
  'shutter',
  'dark_stone',
  'awning',
] as const;

export type MapMaterialKey = (typeof MAP_MATERIAL_KEYS)[number];

export const PARTICLE_KEYS = ['smoke', 'muzzle', 'flash', 'fire', 'spark', 'explosion'] as const;

export type ParticleKey = (typeof PARTICLE_KEYS)[number];

export const SFX_KEYS = [
  'impact_concrete',
  'impact_metal',
  'impact_wood',
  'impact_flesh',
  'footstep',
  'charge_beep',
  'bounce',
  'explosion',
  'flash_pop',
  'fire_loop',
  'round_start',
  'round_win',
  'round_lose',
  'buy',
  'click',
  'empty',
] as const;

export type SfxKey = (typeof SFX_KEYS)[number];

export interface FileRecord {
  /** Public URL path under `/assets/` (e.g. `/assets/local/icons/marauder.webp`). */
  path: string;
  sha256: string;
  size: number;
}

export interface Manifest {
  version: 1;
  materials: Record<MapMaterialKey, string>;
  /** Operator model base URLs; filled by the model stage (Task 6). */
  operators: { raiders: string; wardens: string };
  particles: Record<ParticleKey, string>;
  sfx: Record<SfxKey, string>;
  radar: { iconUrl: string };
  files: FileRecord[];
}

export function fileRecord(assetUrlPath: string, data: Buffer): FileRecord {
  return {
    path: assetUrlPath,
    sha256: createHash('sha256').update(data).digest('hex'),
    size: data.length,
  };
}
