import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  encodeVtfWebp,
  extractVpkFile,
  generateFxSprites,
  pruneStaleAssets,
  resolveBaseTexturePath,
  runImport,
  type ImportResult,
} from './media';
import type { FileRecord } from './manifest';
import { MAP_MATERIAL_KEYS, PARTICLE_KEYS, SFX_KEYS } from './manifest';
import { ROSTER, WEAPON_IDS } from './roster';
import { loadTuning } from './items';
import { openVPK, type VPK } from './vpk';

const TUNING_PATH = join(import.meta.dirname, '../../../shared/data/tuning.json');

/** Maps a manifest/weapons URL (`/assets/local/...`) to the file under <repo>/generated. */
function urlToGenerated(repoRoot: string, url: string): string {
  expect(url.startsWith('/assets/'), url).toBe(true);
  return join(repoRoot, 'generated', ...url.slice(1).split('/'));
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function isWebp(buf: Buffer): boolean {
  return buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
}

function fakeVtf(format: number): Buffer {
  const header = Buffer.alloc(64);
  header.write('VTF\0', 0, 'latin1');
  header.writeUInt32LE(7, 4);
  header.writeUInt32LE(0, 8);
  header.writeUInt32LE(64, 12);
  header.writeUInt16LE(4, 16);
  header.writeUInt16LE(4, 18);
  header.writeUInt32LE(format, 52);
  header.writeUInt8(1, 56);
  header.writeUInt32LE(0xffffffff, 57);
  return Buffer.concat([header, Buffer.alloc(64)]);
}

describe('media helpers', () => {
  it('throws with the VTF format id when encoding a fake VTF with format 99', async () => {
    await expect(encodeVtfWebp(fakeVtf(99), 128)).rejects.toThrow(/99/);
  });

  it('refuses to extract a VPK path containing ".."', () => {
    const vpk = { find: () => undefined, list: () => [], read: () => Buffer.alloc(0) } as unknown as VPK;
    expect(() => extractVpkFile(vpk, '../scripts/items/items_game.txt', 'weapon test sound fire')).toThrow(/\.\./);
    expect(() => extractVpkFile(vpk, 'materials/../../secret.txt', 'weapon test icon')).toThrow(/\.\./);
    expect(() => extractVpkFile(vpk, '/abs/path.wav', 'weapon test sound fire')).toThrow(/unsafe/i);
  });

  it('names the missing VPK path when a required entry is absent', () => {
    const vpk = { find: () => undefined, list: () => [], read: () => Buffer.alloc(0) } as unknown as VPK;
    expect(() => extractVpkFile(vpk, 'sound/weapons/missing.wav', 'weapon marauder sound fire')).toThrow(
      /sound\/weapons\/missing\.wav/,
    );
  });

  it('resolves $basetexture VMT paths to normalized VTF paths', () => {
    expect(resolveBaseTexturePath('LightmappedGeneric {\n $basetexture "anubis/sand_ground01"\n}', 'materials/a.vmt')).toBe(
      'materials/anubis/sand_ground01.vtf',
    );
    expect(
      resolveBaseTexturePath(
        'VertexLitGeneric { "$basetexture" "models\\props\\de_dust\\dust_awning_fabric_01_color" }',
        'materials/b.vmt',
      ),
    ).toBe('materials/models/props/de_dust/dust_awning_fabric_01_color.vtf');
    expect(resolveBaseTexturePath('$basetexture materials\\metal\\door01', 'materials/c.vmt')).toBe(
      'materials/metal/door01.vtf',
    );
    expect(resolveBaseTexturePath('$basetexture "metal/door01.vtf"', 'materials/d.vmt')).toBe(
      'materials/metal/door01.vtf',
    );
    expect(() => resolveBaseTexturePath('LightmappedGeneric { $surfaceprop metal }', 'materials/missing.vmt')).toThrow(
      /materials\/missing\.vmt/,
    );
  });

  it('generates six particle sprites and an original radar glyph as small WebP files', async () => {
    const sprites = await generateFxSprites();
    expect(Object.keys(sprites.particles).sort()).toEqual([...PARTICLE_KEYS].sort());
    for (const key of PARTICLE_KEYS) {
      const data = sprites.particles[key];
      expect(isWebp(data), `${key} webp`).toBe(true);
      const meta = await sharp(data).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width ?? 0).toBeGreaterThan(0);
      expect(meta.width ?? 0).toBeLessThanOrEqual(256);
      expect(meta.height ?? 0).toBeLessThanOrEqual(256);
      expect(meta.hasAlpha, `${key} alpha`).toBe(true);
    }
    expect(isWebp(sprites.radar)).toBe(true);
    const radar = await sharp(sprites.radar).metadata();
    expect(radar.width ?? 0).toBeLessThanOrEqual(256);
    expect(radar.height ?? 0).toBeLessThanOrEqual(256);
    expect(radar.hasAlpha).toBe(true);
  });

  it('prunes only unlisted files under generated/assets/local and keeps manifest files plus outside files', () => {
    const root = mkdtempSync(join(tmpdir(), 'webstrike-prune-'));
    const assetsRoot = join(root, 'assets');
    try {
      const write = (rel: string): void => {
        const abs = join(assetsRoot, ...rel.split('/'));
        mkdirSync(join(abs, '..'), { recursive: true });
        writeFileSync(abs, 'x');
      };
      write('local/models/a.webp');
      write('local/materials/models/old.vtf');
      write('local/materials/nested/stale.bin');
      write('manifest.json');
      write('.keep');
      write('outside-stale.txt');
      write('other/stale.txt');
      mkdirSync(join(assetsRoot, 'local', 'empty'), { recursive: true });
      const manifest = {
        files: [{ path: '/assets/local/models/a.webp' } as FileRecord],
      } as Parameters<typeof pruneStaleAssets>[1];

      const removed = pruneStaleAssets(assetsRoot, manifest);
      expect(removed).toEqual([
        '/assets/local/materials/models/old.vtf',
        '/assets/local/materials/nested/stale.bin',
      ]);
      expect(existsSync(join(assetsRoot, 'local', 'models', 'a.webp'))).toBe(true);
      expect(existsSync(join(assetsRoot, 'local', 'materials', 'models', 'old.vtf'))).toBe(false);
      expect(existsSync(join(assetsRoot, 'local', 'materials', 'nested'))).toBe(false);
      expect(existsSync(join(assetsRoot, 'local', 'empty'))).toBe(false);
      expect(existsSync(join(assetsRoot, 'manifest.json'))).toBe(true);
      expect(existsSync(join(assetsRoot, '.keep'))).toBe(true);
      expect(existsSync(join(assetsRoot, 'outside-stale.txt'))).toBe(true);
      expect(existsSync(join(assetsRoot, 'other', 'stale.txt'))).toBe(true);
      expect(pruneStaleAssets(assetsRoot, manifest)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a missing reference game directory with an actionable message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webstrike-missing-'));
    try {
      await expect(runImport(join(dir, 'nope'), dir)).rejects.toThrow(/items_game\.txt.*pak01_dir\.vpk|pak01_dir\.vpk/s);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const sourceDir = process.env.SOURCE_GAME_DIR;
const hasInstall = Boolean(sourceDir && sourceDir.length > 0);

describe.skipIf(!hasInstall)('runImport (reference install)', () => {
  let repoRoot = '';
  let result: ImportResult;
  let tuning = loadTuning(TUNING_PATH);

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'webstrike-import-'));
    mkdirSync(join(repoRoot, 'shared', 'data'), { recursive: true });
    copyFileSync(TUNING_PATH, join(repoRoot, 'shared', 'data', 'tuning.json'));
    result = await runImport(sourceDir ?? '', repoRoot);
  }, 180_000);

  afterAll(() => {
    if (repoRoot) rmSync(repoRoot, { recursive: true, force: true });
  });

  it('writes a manifest with the exact required shape and verifiable file hashes', () => {
    const manifest = result.manifest;
    expect(Object.keys(manifest).sort()).toEqual(
      ['version', 'materials', 'operators', 'particles', 'sfx', 'radar', 'files'].sort(),
    );
    expect(manifest.version).toBe(1);
    expect(Object.keys(manifest.materials).sort()).toEqual([...MAP_MATERIAL_KEYS].sort());
    expect(Object.keys(manifest.particles).sort()).toEqual([...PARTICLE_KEYS].sort());
    expect(Object.keys(manifest.sfx).sort()).toEqual([...SFX_KEYS].sort());
    expect(Object.keys(manifest.operators).sort()).toEqual(['raiders', 'wardens']);
    expect(typeof manifest.radar.iconUrl).toBe('string');
    expect(manifest.files.length).toBeGreaterThan(80);
    expect(result.files.length).toBe(manifest.files.length);

    const diskManifest = JSON.parse(readFileSync(join(repoRoot, 'generated', 'assets', 'manifest.json'), 'utf8'));
    expect(diskManifest).toEqual(manifest);

    const paths = manifest.files.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual([...paths].sort());
    let total = 0;
    for (const file of manifest.files) {
      const abs = urlToGenerated(repoRoot, file.path);
      expect(existsSync(abs), file.path).toBe(true);
      const data = readFileSync(abs);
      expect(data.length, file.path).toBeGreaterThan(0);
      expect(file.size, file.path).toBe(data.length);
      expect(file.sha256, file.path).toBe(sha256(data));
      total += file.size;
    }
    expect(result.totalBytes).toBe(total);
  });

  it('writes weapons.json and import-report.json with per-category totals', () => {
    const weapons = JSON.parse(
      readFileSync(join(repoRoot, 'generated', 'data', 'weapons.json'), 'utf8'),
    );
    expect(weapons).toEqual(result.weapons);
    const report = JSON.parse(readFileSync(join(repoRoot, 'generated', 'data', 'import-report.json'), 'utf8'));
    expect(report.stage).toBe('full');
    expect(report.warnings).toEqual(result.warnings);
    const categories = report.categories;
    expect(Object.keys(categories).sort()).toEqual(['fx', 'icons', 'materials', 'models', 'sounds'].sort());
    for (const key of ['fx', 'icons', 'materials', 'models', 'sounds']) {
      expect(categories[key].count).toBeGreaterThan(0);
      expect(categories[key].bytes).toBeGreaterThan(0);
    }
    const categoryBytes = Object.values<{ bytes: number }>(categories).reduce((sum, c) => sum + c.bytes, 0);
    expect(categoryBytes).toBe(result.totalBytes);
    expect(report.totalBytes).toBe(result.totalBytes);
  });

  it('resolves every weapon icon, sound, model and item icon to files in generated/', async () => {
    const manifest = result.manifest;
    const vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
    for (const id of WEAPON_IDS) {
      const weapon = result.weapons.weapons[id]!;
      const iconPath = urlToGenerated(repoRoot, weapon.model.icon);
      expect(existsSync(iconPath), `${id} icon`).toBe(true);
      const iconBuf = readFileSync(iconPath);
      expect(isWebp(iconBuf), `${id} icon webp`).toBe(true);
      const meta = await sharp(iconBuf).metadata();
      expect(meta.width ?? 0, `${id} icon width`).toBeGreaterThan(0);
      expect(meta.width ?? 0, `${id} icon width`).toBeLessThanOrEqual(128);
      expect(meta.height ?? 0, `${id} icon height`).toBeLessThanOrEqual(128);
      expect(meta.hasAlpha, `${id} icon alpha`).toBe(true);
      // Task 6 extracts model bundles; here the viewmodel must resolve in the VPK at its URL path.
      expect(weapon.model.view).toMatch(/^\/assets\/local\/models\//);
      expect(vpk.find(`${ROSTER[id]!.viewModel}.mdl`), `${id} viewmodel mdl`).toBeDefined();
      expect(vpk.find(`${ROSTER[id]!.worldModel}.mdl`), `${id} worldmodel mdl`).toBeDefined();

      expect(weapon.sounds.fire, `${id} fire sound`).toMatch(/\.wav$/);
      for (const [name, url] of Object.entries(weapon.sounds)) {
        if (!url) continue;
        const abs = urlToGenerated(repoRoot, url);
        expect(existsSync(abs), `${id} sound ${name}`).toBe(true);
        const wav = readFileSync(abs);
        expect(wav.length, `${id} sound ${name}`).toBeGreaterThan(44);
        expect(wav.toString('latin1', 0, 4), `${id} sound ${name} RIFF`).toBe('RIFF');
        expect(wav.toString('latin1', 8, 12), `${id} sound ${name} WAVE`).toBe('WAVE');
      }
    }
    for (const group of [result.weapons.grenades, result.weapons.gear]) {
      for (const [id, item] of Object.entries(group)) {
        const abs = urlToGenerated(repoRoot, item.icon);
        expect(existsSync(abs), `${id} icon`).toBe(true);
        const meta = await sharp(readFileSync(abs)).metadata();
        expect(meta.width ?? 0, `${id} icon width`).toBeLessThanOrEqual(128);
        expect(meta.height ?? 0, `${id} icon height`).toBeLessThanOrEqual(128);
        expect(meta.format, `${id} icon format`).toBe('webp');
      }
    }
    // Manifest links to the same icons.
    expect(manifest.files.some((f) => f.path === '/assets/local/icons/marauder.webp')).toBe(true);
  });

  it('extracts every map material as a WebP no larger than 1024 px', async () => {
    const manifest = result.manifest;
    for (const key of MAP_MATERIAL_KEYS) {
      const url = manifest.materials[key];
      expect(url, key).toBe(`/assets/local/materials/${key}.webp`);
      const abs = urlToGenerated(repoRoot, url);
      expect(existsSync(abs), key).toBe(true);
      const data = readFileSync(abs);
      expect(data.length, key).toBeGreaterThan(100);
      expect(isWebp(data), key).toBe(true);
      const meta = await sharp(data).metadata();
      expect(meta.format, key).toBe('webp');
      expect(meta.width ?? 0, key).toBeGreaterThan(0);
      expect(meta.height ?? 0, key).toBeGreaterThan(0);
      expect(Math.max(meta.width ?? 0, meta.height ?? 0), key).toBeLessThanOrEqual(1024);
      expect(meta.hasAlpha, key).toBe(false);
    }
    // The 2048x1024 awning source is downscaled, not cropped.
    const awning = await sharp(readFileSync(urlToGenerated(repoRoot, manifest.materials.awning))).metadata();
    expect(awning.width).toBe(1024);
    expect(awning.height).toBe(512);
  });

  it('writes the six particle sprites and the radar icon and links them in the manifest', async () => {
    const manifest = result.manifest;
    for (const key of PARTICLE_KEYS) {
      const url = manifest.particles[key];
      expect(url, key).toBe(`/assets/local/fx/${key}.webp`);
      const abs = urlToGenerated(repoRoot, url);
      expect(existsSync(abs), key).toBe(true);
      const data = readFileSync(abs);
      expect(isWebp(data), key).toBe(true);
      const meta = await sharp(data).metadata();
      expect(meta.width ?? 0, key).toBeGreaterThan(0);
      expect(meta.width ?? 0, key).toBeLessThanOrEqual(256);
      expect(meta.height ?? 0, key).toBeGreaterThan(0);
      expect(meta.height ?? 0, key).toBeLessThanOrEqual(256);
    }
    expect(manifest.radar.iconUrl).toBe('/assets/local/fx/radar.webp');
    const radarPath = urlToGenerated(repoRoot, manifest.radar.iconUrl);
    expect(existsSync(radarPath)).toBe(true);
    expect(isWebp(readFileSync(radarPath))).toBe(true);
    const radar = await sharp(readFileSync(radarPath)).metadata();
    expect(radar.width ?? 0).toBeLessThanOrEqual(256);
    expect(radar.height ?? 0).toBeLessThanOrEqual(256);
    expect(radar.hasAlpha).toBe(true);
  });

  it('extracts all 16 reference SFX WAVs as non-empty files linked in manifest.sfx and manifest.files', () => {
    const manifest = result.manifest;
    expect(Object.keys(manifest.sfx).sort()).toEqual([...SFX_KEYS].sort());
    const filePaths = new Set(manifest.files.map((f) => f.path));
    for (const key of SFX_KEYS) {
      const url = manifest.sfx[key];
      expect(url, key).toBe(`/assets/local/sfx/${key}.wav`);
      expect(filePaths.has(url), `${key} in manifest.files`).toBe(true);
      const abs = urlToGenerated(repoRoot, url);
      expect(existsSync(abs), abs).toBe(true);
      const data = readFileSync(abs);
      expect(data.length, `${key} non-empty`).toBeGreaterThan(1024);
      expect(data.toString('latin1', 0, 4), key).toBe('RIFF');
      expect(data.toString('latin1', 8, 12), key).toBe('WAVE');
    }
  });

  it('fails runImport naming the key when a required SFX entry is missing from tuning.sfx', async () => {
    const badRoot = mkdtempSync(join(tmpdir(), 'webstrike-badsfx-'));
    try {
      mkdirSync(join(badRoot, 'shared', 'data'), { recursive: true });
      for (const key of ['impact_wood', 'charge_beep'] as const) {
        const badTuning = JSON.parse(readFileSync(TUNING_PATH, 'utf8'));
        if (key === 'impact_wood') delete badTuning.sfx.impact_wood;
        else badTuning.sfx.charge_beep = '   ';
        writeFileSync(join(badRoot, 'shared', 'data', 'tuning.json'), JSON.stringify(badTuning));
        await expect(runImport(sourceDir ?? '', badRoot)).rejects.toThrow(new RegExp(`sfx.*${key}`));
      }
    } finally {
      rmSync(badRoot, { recursive: true, force: true });
    }
  });

  it('is deterministic: a second run produces identical manifest and file hashes', async () => {
    const manifestPath = join(repoRoot, 'generated', 'assets', 'manifest.json');
    const before = readFileSync(manifestPath, 'utf8');
    const second = await runImport(sourceDir ?? '', repoRoot);
    expect(second.manifest).toEqual(result.manifest);
    expect(readFileSync(manifestPath, 'utf8')).toBe(before);
    expect(second.files).toEqual(result.files);
    expect(second.totalBytes).toBe(result.totalBytes);
  }, 180_000);

  it('throws naming the VPK path when a required sound or VTF is missing', () => {
    const vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
    const missingSound = 'sound/weapons/does_not_exist_01.wav';
    expect(vpk.find(missingSound)).toBeUndefined();
    expect(() => extractVpkFile(vpk, missingSound, 'weapon marauder sound fire')).toThrow(
      new RegExp(missingSound.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
    const missingIcon = 'materials/icons/does_not_exist.vtf';
    expect(vpk.find(missingIcon)).toBeUndefined();
    expect(() => extractVpkFile(vpk, missingIcon, 'weapon marauder icon')).toThrow(/does_not_exist\.vtf/);
  });

  it('tuning.mapMaterials matches the 12 MAP_MATERIAL_KEYS and real VMTs resolve', () => {
    expect(Object.keys(tuning.mapMaterials ?? {}).sort()).toEqual([...MAP_MATERIAL_KEYS].sort());
    const vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
    for (const key of MAP_MATERIAL_KEYS) {
      const vmtPath = tuning.mapMaterials?.[key];
      expect(typeof vmtPath, key).toBe('string');
      const entry = vpk.find(vmtPath!);
      expect(entry, `${key} VMT ${vmtPath}`).toBeDefined();
      const vtfPath = resolveBaseTexturePath(vpk.read(entry!).toString('latin1'), vmtPath!);
      expect(vpk.find(vtfPath), `${key} VTF ${vtfPath}`).toBeDefined();
    }
    expect(statSync(join(repoRoot, 'generated', 'assets', 'manifest.json')).isFile()).toBe(true);
  });
});
