import { existsSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import sharp from 'sharp';
import { buildGameData, loadTuning, SOUND_NAMES, type GameData, type Tuning } from './items';
import {
  fileRecord,
  MAP_MATERIAL_KEYS,
  PARTICLE_KEYS,
  SFX_KEYS,
  type FileRecord,
  type Manifest,
  type MapMaterialKey,
  type ParticleKey,
  type SfxKey,
} from './manifest';
import { GEAR_IDS, GRENADE_IDS, ROSTER, WEAPON_IDS } from './roster';
import { runModelStage } from './models';
import { WEBP_QUALITY, encodeVtfWebp } from './texture';
import { openVPK, type VPK } from './vpk';

export { encodeVtfWebp } from './texture';

export interface CategoryTotals {
  count: number;
  bytes: number;
}

export interface ImportReport {
  stage: 'full';
  sourceDir: string;
  generatedAt: string;
  totalBytes: number;
  categories: {
    icons: CategoryTotals;
    sounds: CategoryTotals;
    materials: CategoryTotals;
    fx: CategoryTotals;
    models: CategoryTotals;
  };
  counts: { weapons: number; grenades: number; gear: number; knives: number };
  warnings: string[];
}

export interface ImportResult {
  files: FileRecord[];
  totalBytes: number;
  warnings: string[];
  weapons: GameData;
  manifest: Manifest;
}

type Category = keyof ImportReport['categories'];

/** Stage 5 media sets; icons are resized to this square bound, preserving aspect and alpha. */
const ICON_MAX_SIZE = 128;
const MATERIAL_MAX_SIZE = 1024;

/**
 * Reads a VPK entry required by the media stage. Rejects unsafe paths (traversal, absolute) and
 * throws an actionable error naming the missing path and what asset needed it.
 */
export function extractVpkFile(vpk: VPK, vpkPath: string, what: string): Buffer {
  const normalized = vpkPath.replace(/\\/g, '/');
  if (
    normalized === '' ||
    normalized.startsWith('/') ||
    normalized.includes('..') ||
    normalized.includes('\0') ||
    normalized.includes(':')
  ) {
    throw new Error(`Refusing to extract unsafe VPK path "${vpkPath}" for ${what}`);
  }
  const entry = vpk.find(normalized);
  if (!entry) throw new Error(`Missing VPK entry "${vpkPath}" required for ${what}`);
  return vpk.read(entry);
}

/** Resolves a VMT's `$basetexture` value to a normalized lowercase VPK path under `materials/`. */
export function resolveBaseTexturePath(vmtText: string, vmtPath: string): string {
  const match = /\$basetexture["']?\s+(?:"([^"]*)"|'([^']*)'|([^\s{}]+))/i.exec(vmtText);
  const raw = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  if (raw === '') throw new Error(`VMT "${vmtPath}" has no $basetexture`);
  let base = raw.replace(/\\/g, '/').toLowerCase();
  if (base.startsWith('materials/')) base = base.slice('materials/'.length);
  if (!base.endsWith('.vtf')) base += '.vtf';
  return `materials/${base}`;
}

/**
 * Removes files under generated/assets/local that the manifest no longer lists (e.g. old raw
 * VTFs), returning the removed public URL paths. Files outside local/ are never touched.
 */
export function pruneStaleAssets(assetsRoot: string, manifest: Manifest): string[] {
  const localRoot = join(assetsRoot, 'local');
  if (!existsSync(localRoot)) return [];
  const keep = new Set(manifest.files.map((file) => file.path));
  const removed: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
        if (readdirSync(abs).length === 0) rmdirSync(abs);
      } else {
        const urlPath = `/assets/${relative(assetsRoot, abs).split(sep).join('/')}`;
        if (!keep.has(urlPath)) {
          unlinkSync(abs);
          removed.push(urlPath);
        }
      }
    }
  };
  walk(localRoot);
  return removed.sort();
}

// Original Web-Strike sprites (MIT); the radar glyph is a simple sun-under-an-arch mark, not map art.
const SPRITE_SVGS: Record<ParticleKey, { size: number; svg: string }> = {
  smoke: {
    size: 128,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs><radialGradient id="puff" cx="50%" cy="50%" r="50%">
<stop offset="0" stop-color="#f5f2ec" stop-opacity="0.95"/>
<stop offset="0.55" stop-color="#d5d1c8" stop-opacity="0.7"/>
<stop offset="1" stop-color="#b8b4ac" stop-opacity="0"/>
</radialGradient></defs>
<circle cx="64" cy="64" r="60" fill="url(#puff)"/>
<circle cx="44" cy="52" r="30" fill="url(#puff)" opacity="0.8"/>
<circle cx="86" cy="76" r="32" fill="url(#puff)" opacity="0.8"/>
<circle cx="68" cy="40" r="24" fill="url(#puff)" opacity="0.7"/>
</svg>`,
  },
  muzzle: {
    size: 128,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs><radialGradient id="glow" cx="50%" cy="50%" r="50%">
<stop offset="0" stop-color="#fff3b8" stop-opacity="0.95"/>
<stop offset="0.5" stop-color="#ffb63a" stop-opacity="0.55"/>
<stop offset="1" stop-color="#ff8a1f" stop-opacity="0"/>
</radialGradient></defs>
<circle cx="64" cy="64" r="50" fill="url(#glow)"/>
<path d="M64 6 L74 54 L122 64 L74 74 L64 122 L54 74 L6 64 L54 54 Z" fill="#ffe9a3"/>
<path d="M64 28 L70 58 L100 64 L70 70 L64 100 L58 70 L28 64 L58 58 Z" fill="#ffffff"/>
</svg>`,
  },
  flash: {
    size: 128,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs><radialGradient id="f" cx="50%" cy="50%" r="50%">
<stop offset="0" stop-color="#ffffff" stop-opacity="1"/>
<stop offset="0.25" stop-color="#fff6c8" stop-opacity="0.95"/>
<stop offset="0.55" stop-color="#ffd25a" stop-opacity="0.65"/>
<stop offset="1" stop-color="#ff9b2f" stop-opacity="0"/>
</radialGradient></defs>
<circle cx="64" cy="64" r="62" fill="url(#f)"/>
<path d="M64 4 L71 55 L120 64 L71 73 L64 124 L57 73 L8 64 L57 55 Z" fill="#fffbe8" opacity="0.85"/>
<circle cx="64" cy="64" r="20" fill="#ffffff"/>
</svg>`,
  },
  fire: {
    size: 128,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs><radialGradient id="fire" cx="50%" cy="64%" r="58%">
<stop offset="0" stop-color="#fff3b0" stop-opacity="1"/>
<stop offset="0.35" stop-color="#ffb02e" stop-opacity="0.95"/>
<stop offset="0.7" stop-color="#f2481c" stop-opacity="0.8"/>
<stop offset="1" stop-color="#8f1a0c" stop-opacity="0"/>
</radialGradient></defs>
<path d="M64 8 C78 34 104 46 104 78 C104 102 86 120 64 120 C42 120 24 102 24 78 C24 58 36 48 44 30 C50 42 54 46 58 46 C58 30 60 18 64 8 Z" fill="url(#fire)"/>
</svg>`,
  },
  spark: {
    size: 128,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs><linearGradient id="s" x1="0" y1="0" x2="1" y2="0">
<stop offset="0" stop-color="#fff2b0" stop-opacity="0"/>
<stop offset="0.45" stop-color="#fff8d6" stop-opacity="0.95"/>
<stop offset="0.6" stop-color="#ffd24a" stop-opacity="1"/>
<stop offset="1" stop-color="#ff7a1a" stop-opacity="0"/>
</linearGradient>
<radialGradient id="glow" cx="50%" cy="50%" r="50%">
<stop offset="0" stop-color="#fff6cf" stop-opacity="0.8"/>
<stop offset="1" stop-color="#ffb02e" stop-opacity="0"/>
</radialGradient></defs>
<circle cx="64" cy="64" r="34" fill="url(#glow)"/>
<rect x="18" y="58" width="92" height="12" rx="6" fill="url(#s)" transform="rotate(-20 64 64)"/>
<circle cx="42" cy="73" r="6" fill="#fff9dd"/>
</svg>`,
  },
  explosion: {
    size: 256,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<defs><radialGradient id="e" cx="50%" cy="50%" r="50%">
<stop offset="0" stop-color="#fffbe0" stop-opacity="1"/>
<stop offset="0.3" stop-color="#ffd04a" stop-opacity="0.95"/>
<stop offset="0.62" stop-color="#ff6a1f" stop-opacity="0.8"/>
<stop offset="1" stop-color="#8a1c08" stop-opacity="0"/>
</radialGradient></defs>
<path d="M128 8 L150 92 L216 34 L186 108 L248 128 L186 148 L216 222 L150 164 L128 248 L106 164 L40 222 L70 148 L8 128 L70 108 L40 34 L106 92 Z" fill="url(#e)"/>
<circle cx="128" cy="128" r="56" fill="url(#e)"/>
<circle cx="128" cy="128" r="30" fill="#fff8d0" opacity="0.9"/>
</svg>`,
  },
};

const RADAR_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#1d3a40"/>
<stop offset="1" stop-color="#102328"/>
</linearGradient>
<radialGradient id="sun" cx="50%" cy="42%" r="55%">
<stop offset="0" stop-color="#fff3bf"/>
<stop offset="0.55" stop-color="#f6b94a"/>
<stop offset="1" stop-color="#e07a32"/>
</radialGradient>
</defs>
<circle cx="64" cy="64" r="60" fill="url(#bg)"/>
<path d="M64 26 V16 M40 34 L33 26 M88 34 L95 26 M24 52 H14 M104 52 H114" stroke="#f6b94a" stroke-width="4" stroke-linecap="round"/>
<path d="M34 98 V64 a30 30 0 0 1 60 0 V98 Z" fill="none" stroke="#f7e2b0" stroke-width="7" stroke-linejoin="round"/>
<circle cx="64" cy="60" r="17" fill="url(#sun)"/>
<rect x="22" y="98" width="84" height="7" rx="3.5" fill="#e07a32"/>
</svg>`;

async function renderSvgSprite(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg, 'utf8')).webp({ quality: WEBP_QUALITY, alphaQuality: 90 }).toBuffer();
}

/** Renders the six original particle sprites and the siesta radar glyph to WebP buffers. */
export async function generateFxSprites(): Promise<{ particles: Record<ParticleKey, Buffer>; radar: Buffer }> {
  const particles = {} as Record<ParticleKey, Buffer>;
  for (const key of PARTICLE_KEYS) particles[key] = await renderSvgSprite(SPRITE_SVGS[key].svg);
  const radar = await renderSvgSprite(RADAR_ICON_SVG);
  return { particles, radar };
}

interface PendingAsset {
  category: Category;
  urlPath: string;
  data: Buffer;
}

function resolveMapMaterials(tuning: Tuning, tuningPath: string): Record<MapMaterialKey, string> {
  if (!tuning.mapMaterials || typeof tuning.mapMaterials !== 'object') {
    throw new Error(`Tuning file "${tuningPath}" is missing "mapMaterials"`);
  }
  const out = {} as Record<MapMaterialKey, string>;
  for (const key of MAP_MATERIAL_KEYS) {
    const value = tuning.mapMaterials[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`Tuning file "${tuningPath}" is missing mapMaterials key "${key}" (reference VMT path)`);
    }
    out[key] = value.trim();
  }
  return out;
}

/** Resolves tuning.sfx to VPK paths, requiring every SFX key to be present and non-empty. */
export function resolveSfx(tuning: Tuning, tuningPath: string): Record<SfxKey, string> {
  const out = {} as Record<SfxKey, string>;
  for (const key of SFX_KEYS) {
    const value = tuning.sfx?.[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`Tuning file "${tuningPath}" is missing sfx key "${key}" (reference WAV path)`);
    }
    out[key] = value.trim();
  }
  return out;
}

/** Full importer: icons, sounds, map materials, FX sprites, manifest and weapons.json. */
export async function runImport(sourceDir: string, repoRoot: string): Promise<ImportResult> {
  const itemsPath = join(sourceDir, 'scripts', 'items', 'items_game.txt');
  const vpkPath = join(sourceDir, 'pak01_dir.vpk');
  const missing = [itemsPath, vpkPath].filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `Invalid reference game directory "${sourceDir}": missing ${missing.join(', ')}. ` +
        'Pass the local reference-game directory that contains scripts/items/items_game.txt and pak01_dir.vpk.',
    );
  }

  const tuningPath = join(repoRoot, 'shared', 'data', 'tuning.json');
  const tuning = loadTuning(tuningPath);
  const weapons = buildGameData(sourceDir, tuning);
  const mapMaterials = resolveMapMaterials(tuning, tuningPath);
  const sfxSources = resolveSfx(tuning, tuningPath);
  const vpk = openVPK(vpkPath);

  const pending: PendingAsset[] = [];
  const add = (category: Category, urlPath: string, data: Buffer): void => {
    pending.push({ category, urlPath, data });
  };

  for (const id of [...WEAPON_IDS, ...GRENADE_IDS, ...GEAR_IDS]) {
    const entry = ROSTER[id]!;
    const what = `${entry.kind} ${id} icon`;
    const vtf = extractVpkFile(vpk, entry.icon, what);
    const { data } = await encodeVtfWebp(vtf, ICON_MAX_SIZE);
    add('icons', `/assets/local/icons/${id}.webp`, data);
  }

  for (const id of WEAPON_IDS) {
    const sounds = tuning.weapons[id]?.sounds;
    if (!sounds) throw new Error(`Weapon ${id}: missing tuning entry "sounds"`);
    for (const name of SOUND_NAMES) {
      const sourcePath = (sounds[name] ?? '').trim();
      if (sourcePath === '') continue;
      const what = `weapon ${id} sound "${name}"`;
      const wav = extractVpkFile(vpk, sourcePath, what);
      if (wav.length < 12 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') {
        throw new Error(`VPK entry "${sourcePath}" required for ${what} is not a RIFF/WAVE file`);
      }
      add('sounds', `/assets/local/sounds/${id}/${name}.wav`, wav);
    }
  }

  for (const key of SFX_KEYS) {
    const sourcePath = sfxSources[key];
    const what = `sfx "${key}"`;
    const wav = extractVpkFile(vpk, sourcePath, what);
    if (wav.length < 12 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') {
      throw new Error(`VPK entry "${sourcePath}" required for ${what} is not a RIFF/WAVE file`);
    }
    add('sounds', `/assets/local/sfx/${key}.wav`, wav);
  }

  for (const key of MAP_MATERIAL_KEYS) {
    const vmtPath = mapMaterials[key].replace(/\\/g, '/');
    const vmtBuf = extractVpkFile(vpk, vmtPath, `map material "${key}" VMT`);
    const vtfPath = resolveBaseTexturePath(vmtBuf.toString('latin1'), vmtPath);
    const vtfBuf = extractVpkFile(vpk, vtfPath, `map material "${key}" ($basetexture from "${vmtPath}")`);
    const { data } = await encodeVtfWebp(vtfBuf, MATERIAL_MAX_SIZE, { opaque: true });
    add('materials', `/assets/local/materials/${key}.webp`, data);
  }

  const sprites = await generateFxSprites();
  for (const key of PARTICLE_KEYS) add('fx', `/assets/local/fx/${key}.webp`, sprites.particles[key]);
  add('fx', `/assets/local/fx/radar.webp`, sprites.radar);

  const files = pending
    .map((asset) => fileRecord(asset.urlPath, asset.data))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const materials = {} as Record<MapMaterialKey, string>;
  for (const key of MAP_MATERIAL_KEYS) materials[key] = `/assets/local/materials/${key}.webp`;
  const particles = {} as Record<ParticleKey, string>;
  for (const key of PARTICLE_KEYS) particles[key] = `/assets/local/fx/${key}.webp`;
  const sfx = {} as Record<SfxKey, string>;
  for (const key of SFX_KEYS) sfx[key] = `/assets/local/sfx/${key}.wav`;

  const categoryTotals: ImportReport['categories'] = {
    icons: { count: 0, bytes: 0 },
    sounds: { count: 0, bytes: 0 },
    materials: { count: 0, bytes: 0 },
    fx: { count: 0, bytes: 0 },
    models: { count: 0, bytes: 0 },
  };
  const assetsRoot = join(repoRoot, 'generated', 'assets');
  for (const asset of pending) {
    const absPath = join(assetsRoot, ...asset.urlPath.slice('/assets/'.length).split('/'));
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, asset.data);
    const totals = categoryTotals[asset.category];
    totals.count += 1;
    totals.bytes += asset.data.length;
  }

  const dataDir = join(repoRoot, 'generated', 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'weapons.json'), `${JSON.stringify(weapons, null, 2)}\n`);

  const modelStage = await runModelStage(vpk, assetsRoot, weapons, files);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  categoryTotals.models.count = modelStage.files.length;
  categoryTotals.models.bytes = modelStage.files.reduce((sum, file) => sum + file.size, 0);

  const manifest: Manifest = {
    version: 1,
    materials,
    operators: modelStage.operators,
    particles,
    sfx,
    radar: { iconUrl: '/assets/local/fx/radar.webp' },
    files,
  };
  mkdirSync(assetsRoot, { recursive: true });
  writeFileSync(join(assetsRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const pruned = pruneStaleAssets(assetsRoot, manifest);
  if (pruned.length > 0) console.log(`Pruned ${pruned.length} stale asset file(s): ${pruned.join(', ')}`);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const warnings: string[] = [];
  const report: ImportReport = {
    stage: 'full',
    sourceDir,
    generatedAt: new Date().toISOString(),
    totalBytes,
    categories: categoryTotals,
    counts: {
      weapons: Object.keys(weapons.weapons).length,
      grenades: Object.keys(weapons.grenades).length,
      gear: Object.keys(weapons.gear).length,
      knives: weapons.knives.length,
    },
    warnings,
  };
  writeFileSync(join(dataDir, 'import-report.json'), `${JSON.stringify(report, null, 2)}\n`);

  return { files, totalBytes, warnings, weapons, manifest };
}
