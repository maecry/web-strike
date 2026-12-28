import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { runImport, type ImportResult } from './media';
import { fileRecord, type FileRecord } from './manifest';
import { extractModelBundle, OPERATOR_MODELS, runModelStage } from './models';
import { KNIFE_IDS } from './roster';
import { openVPK, type VPK } from './vpk';

const sourceDir = process.env.SOURCE_GAME_DIR;
const hasInstall = Boolean(sourceDir && sourceDir.length > 0);
const TUNING_PATH = join(import.meta.dirname, '../../../shared/data/tuning.json');

function urlToGenerated(repoRoot: string, url: string): string {
  expect(url.startsWith('/assets/'), url).toBe(true);
  return join(repoRoot, 'generated', ...url.slice(1).split('/'));
}

describe.skipIf(!hasInstall)('extractModelBundle (reference install)', () => {
  let vpk: VPK;
  let workDir = '';

  beforeAll(() => {
    vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
  });

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('extracts .mdl/.vvd/.dx90.vtx and VMT/WebP materials for the Marauder viewmodel', async () => {
    workDir = mkdtempSync(join(tmpdir(), 'webstrike-model-'));
    const outDir = join(workDir, 'assets');
    const files: FileRecord[] = [];
    const base = '/assets/local/models/weapons/v_rif_ak47';
    await extractModelBundle(vpk, outDir, base, files);

    for (const ext of ['.mdl', '.vvd', '.dx90.vtx']) {
      const abs = join(outDir, 'local', 'models', 'weapons', `v_rif_ak47${ext}`);
      expect(existsSync(abs), ext).toBe(true);
      const data = readFileSync(abs);
      const rec = files.find((f) => f.path === `${base}${ext}`);
      expect(rec, `${ext} in manifest files`).toBeDefined();
      expect(rec!.sha256).toBe(fileRecord(`${base}${ext}`, data).sha256);
      expect(rec!.size).toBe(data.length);
    }

    const mdl = readFileSync(join(outDir, 'local', 'models', 'weapons', 'v_rif_ak47.mdl'));
    expect(mdl.toString('latin1', 0, 4)).toBe('IDST');

    const vmt = files.filter((f) => f.path.endsWith('.vmt'));
    const webp = files.filter((f) => f.path.endsWith('.webp'));
    expect(vmt.length).toBeGreaterThan(0);
    expect(webp.length).toBeGreaterThan(0);
    expect(files.some((f) => f.path.endsWith('.vtf'))).toBe(false);
    for (const f of [...vmt, ...webp]) {
      expect(f.path.startsWith('/assets/local/materials/'), f.path).toBe(true);
      const abs = join(outDir, ...f.path.slice('/assets/'.length).split('/'));
      expect(existsSync(abs), f.path).toBe(true);
      const data = readFileSync(abs);
      expect(f.size).toBe(data.length);
      expect(f.sha256).toBe(fileRecord(f.path, data).sha256);
    }
    for (const f of webp) {
      const data = readFileSync(join(outDir, ...f.path.slice('/assets/'.length).split('/')));
      expect(data.toString('latin1', 0, 4), f.path).toBe('RIFF');
      expect(data.toString('latin1', 8, 12), f.path).toBe('WEBP');
      const meta = await sharp(data).metadata();
      expect(Math.max(meta.width ?? 0, meta.height ?? 0), f.path).toBeLessThanOrEqual(1024);
    }

    // Re-extracting the same bundle appends no duplicate manifest entries.
    const count = files.length;
    await extractModelBundle(vpk, outDir, base, files);
    expect(files.length).toBe(count);
  });

  it('throws naming the missing model base', async () => {
    const files: FileRecord[] = [];
    const missing = '/assets/local/models/weapons/v_does_not_exist';
    await expect(
      extractModelBundle(vpk, join(tmpdir(), 'webstrike-model-missing'), missing, files),
    ).rejects.toThrow(/models\/weapons\/v_does_not_exist/);
    expect(files.length).toBe(0);
  });

  it('extracts the knife animation include model (.mdl/.ani) and returns its URL', async () => {
    workDir = mkdtempSync(join(tmpdir(), 'webstrike-model-knife-'));
    const outDir = join(workDir, 'assets');
    const files: FileRecord[] = [];
    const base = '/assets/local/models/weapons/v_knife_default_ct';
    const result = await extractModelBundle(vpk, outDir, base, files);
    expect(result.animUrl).toBe('/assets/local/models/weapons/v_ct_knife_anim');
    for (const ext of ['.mdl', '.ani']) {
      const path = `${result.animUrl}${ext}`;
      expect(files.some((f) => f.path === path), path).toBe(true);
      expect(existsSync(join(outDir, ...path.slice('/assets/'.length).split('/'))), path).toBe(true);
    }
  });
});

describe.skipIf(!hasInstall)('runImport model stage (reference install)', () => {
  let repoRoot = '';
  let result: ImportResult;

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'webstrike-model-import-'));
    mkdirSync(join(repoRoot, 'shared', 'data'), { recursive: true });
    copyFileSync(TUNING_PATH, join(repoRoot, 'shared', 'data', 'tuning.json'));
    result = await runImport(sourceDir ?? '', repoRoot);
  }, 300_000);

  afterAll(() => {
    if (repoRoot) rmSync(repoRoot, { recursive: true, force: true });
  });

  it('sets manifest operators to non-empty URLs with extracted .mdl files', () => {
    const { operators } = result.manifest;
    for (const team of ['raiders', 'wardens'] as const) {
      expect(operators[team], `operators.${team}`).toMatch(/^\/assets\/local\/models\//);
      expect(OPERATOR_MODELS[team]).toMatch(/^models\/player\//);
      const mdlUrl = `${operators[team]}.mdl`;
      expect(result.manifest.files.some((f) => f.path === mdlUrl), mdlUrl).toBe(true);
      const abs = urlToGenerated(repoRoot, mdlUrl);
      expect(existsSync(abs), mdlUrl).toBe(true);
      expect(readFileSync(abs).toString('latin1', 0, 4)).toBe('IDST');
      expect(existsSync(urlToGenerated(repoRoot, `${operators[team]}.vvd`))).toBe(true);
      expect(existsSync(urlToGenerated(repoRoot, `${operators[team]}.dx90.vtx`))).toBe(true);
    }
  });

  it('extracts all 14 weapon viewmodel bundles and lists them in manifest files', () => {
    const ids = Object.keys(result.weapons.weapons);
    expect(ids.length).toBe(14);
    for (const id of ids) {
      const view = result.weapons.weapons[id]!.model.view;
      for (const ext of ['.mdl', '.vvd', '.dx90.vtx']) {
        const url = `${view}${ext}`;
        expect(result.manifest.files.some((f) => f.path === url), url).toBe(true);
        expect(existsSync(urlToGenerated(repoRoot, url)), url).toBe(true);
      }
    }
    expect(result.manifest.files.some((f) => f.path.endsWith('.vmt'))).toBe(true);
    expect(result.manifest.files.some((f) => f.path.endsWith('.webp'))).toBe(true);
  });

  it('extracts all knife viewmodel bundles and lists them in manifest files', () => {
    const knives = result.weapons.knives;
    expect(knives.map((knife) => knife.id)).toEqual([...KNIFE_IDS]);
    for (const knife of knives) {
      const view = knife.model.view;
      expect(view, knife.id).toMatch(/^\/assets\/local\/models\/weapons\/v_knife_/);
      for (const ext of ['.mdl', '.vvd', '.dx90.vtx']) {
        const url = `${view}${ext}`;
        expect(result.manifest.files.some((f) => f.path === url), url).toBe(true);
        const abs = urlToGenerated(repoRoot, url);
        expect(existsSync(abs), url).toBe(true);
        if (ext === '.mdl') expect(readFileSync(abs).toString('latin1', 0, 4), url).toBe('IDST');
      }
    }
  });

  it('extracts both team arm models and lists them in manifest files', () => {
    for (const team of ['raiders', 'wardens'] as const) {
      const view = result.weapons.arms[team];
      expect(view, `arms.${team}`).toMatch(/^\/assets\/local\/models\/weapons\//);
      for (const ext of ['.mdl', '.vvd', '.dx90.vtx']) {
        const url = `${view}${ext}`;
        expect(result.manifest.files.some((f) => f.path === url), url).toBe(true);
        const abs = urlToGenerated(repoRoot, url);
        expect(existsSync(abs), url).toBe(true);
        if (ext === '.mdl') expect(readFileSync(abs).toString('latin1', 0, 4), url).toBe('IDST');
      }
      expect(result.manifest.files.some((f) => f.path.startsWith('/assets/local/materials/models/weapons/v_models/arms/'))).toBe(true);
    }
  });

  it('converts every model texture VTF to WebP and emits no raw VTFs', async () => {
    const manifest = result.manifest;
    expect(manifest.files.some((f) => f.path.endsWith('.vmt'))).toBe(true);
    expect(manifest.files.some((f) => f.path.endsWith('.webp'))).toBe(true);
    expect(manifest.files.some((f) => f.path.endsWith('.vtf'))).toBe(false);
    for (const f of manifest.files.filter((entry) => entry.path.startsWith('/assets/local/materials/models/'))) {
      const data = readFileSync(urlToGenerated(repoRoot, f.path));
      if (f.path.endsWith('.webp')) {
        expect(data.toString('latin1', 0, 4), f.path).toBe('RIFF');
        expect(data.toString('latin1', 8, 12), f.path).toBe('WEBP');
        expect(f.size, f.path).toBeLessThan(1024 * 1024);
        const meta = await sharp(data).metadata();
        expect(Math.max(meta.width ?? 0, meta.height ?? 0), f.path).toBeLessThanOrEqual(1024);
      } else {
        expect(f.path.endsWith('.vmt'), f.path).toBe(true);
      }
    }
  });

  it('throws naming the missing knife model when a knife viewmodel is absent', async () => {
    const vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
    const bad = structuredClone(result.weapons);
    const missing = '/assets/local/models/weapons/v_knife_does_not_exist';
    bad.weapons = {};
    bad.knives = [{ ...bad.knives[0]!, model: { view: missing } }];
    await expect(runModelStage(vpk, join(tmpdir(), 'webstrike-knife-missing'), bad, [])).rejects.toThrow(
      /models\/weapons\/v_knife_does_not_exist\.mdl/,
    );
  });
});
