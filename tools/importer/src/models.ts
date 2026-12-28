import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GameData } from './items';
import { fileRecord, type FileRecord } from './manifest';
import { ARMS, type ArmsId } from './roster';
import { encodeVtfWebp } from './texture';
import type { VPK } from './vpk';

/** Reference operator models, mapped to original Web-Strike teams inside the importer only. */
export const OPERATOR_MODELS = {
  raiders: 'models/player/tm_phoenix',
  wardens: 'models/player/ctm_sas',
} as const;

const MODEL_URL_PREFIX = '/assets/local/models/';
const MODEL_ASSETS_PREFIX = '/assets/';
/** Default first-person gloves (the default glove model name in client.dll). */
const GLOVE_MODEL_URL = '/assets/local/models/weapons/v_glove_hardknuckle_black';
const GLOVE_MODEL_VPK_BASE = 'models/weapons/v_models/arms/glove_hardknuckle/v_glove_hardknuckle_black';
const MODEL_TEXTURE_MAX_SIZE = 1024;
const MDL_VERSION = 49;

function normalizeVpkPath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .toLowerCase()
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '');
}

function readCString(buf: Buffer, offset: number, what: string): string {
  if (offset < 0 || offset >= buf.length) throw new Error(`Invalid MDL "${what}": string offset ${offset} out of range`);
  const end = buf.indexOf(0, offset);
  return buf.toString('latin1', offset, end === -1 ? buf.length : end);
}

interface MdlMaterialRefs {
  textures: string[];
  cdtextures: string[];
}

/** Reads the texture names and texture directories from a Source MDL v49 header. */
export function parseMdlMaterialRefs(mdl: Buffer, vpkPath: string): MdlMaterialRefs {
  if (mdl.length < 0xdc || mdl.toString('latin1', 0, 4) !== 'IDST') {
    throw new Error(`Invalid MDL "${vpkPath}": missing IDST signature`);
  }
  const version = mdl.readInt32LE(4);
  if (version !== MDL_VERSION) {
    throw new Error(`Unsupported MDL "${vpkPath}": version ${version} (expected ${MDL_VERSION})`);
  }
  const numTextures = mdl.readInt32LE(204);
  const textureIndex = mdl.readInt32LE(208);
  const numCdTextures = mdl.readInt32LE(212);
  const cdTextureIndex = mdl.readInt32LE(216);
  if (
    numTextures < 0 ||
    numCdTextures < 0 ||
    textureIndex < 0 ||
    cdTextureIndex < 0 ||
    textureIndex + numTextures * 64 > mdl.length ||
    cdTextureIndex + numCdTextures * 4 > mdl.length
  ) {
    throw new Error(`Invalid MDL "${vpkPath}": texture tables out of range`);
  }
  const textures: string[] = [];
  for (let i = 0; i < numTextures; i++) {
    const off = textureIndex + i * 64;
    textures.push(readCString(mdl, off + mdl.readInt32LE(off), vpkPath).toLowerCase());
  }
  const cdtextures: string[] = [];
  for (let i = 0; i < numCdTextures; i++) {
    cdtextures.push(normalizeVpkPath(readCString(mdl, mdl.readInt32LE(cdTextureIndex + i * 4), vpkPath)));
  }
  return { textures, cdtextures };
}

/** Reads `mIncludeModel` names (e.g. knife `v_*_anim.mdl` animation models) from an MDL v49 header. */
export function parseMdlIncludeModels(mdl: Buffer): string[] {
  if (mdl.length < 0x158 || mdl.toString('latin1', 0, 4) !== 'IDST' || mdl.readInt32LE(4) !== MDL_VERSION) return [];
  const num = mdl.readInt32LE(336);
  const index = mdl.readInt32LE(340);
  if (num < 0 || num > 64 || index < 0 || index + num * 8 > mdl.length) return [];
  const out: string[] = [];
  for (let i = 0; i < num; i++) {
    const entryOff = index + i * 8;
    if (entryOff + 8 > mdl.length) continue;
    const strOff = entryOff + mdl.readInt32LE(entryOff + 4);
    if (strOff <= 0 || strOff >= mdl.length) continue;
    const end = mdl.indexOf(0, strOff);
    const name = mdl.toString('latin1', strOff, end === -1 ? mdl.length : end).trim();
    if (name) out.push(name);
  }
  return out;
}

/** Returns the normalized path under `materials/` for a VMT's `$basetexture`, or null if absent/empty. */
function findBaseTexture(vmtText: string): string | null {
  const match = /\$basetexture["']?\s+(?:"([^"]*)"|'([^']*)'|([^\s{}]+))/i.exec(vmtText);
  let base = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  if (base === '') return null;
  base = normalizeVpkPath(base);
  if (base.startsWith('materials/')) base = base.slice('materials/'.length);
  if (!base.endsWith('.vtf')) base += '.vtf';
  return base;
}

function modelUrlToVpkBase(modelBase: string): string {
  if (!modelBase.startsWith(MODEL_URL_PREFIX)) {
    throw new Error(`Model base "${modelBase}" must start with "${MODEL_URL_PREFIX}"`);
  }
  const rest = modelBase.slice(MODEL_URL_PREFIX.length);
  if (rest === '' || rest.includes('..') || rest.includes('\0') || rest.includes(':')) {
    throw new Error(`Refusing unsafe model base "${modelBase}"`);
  }
  return `models/${rest}`;
}

function urlToOutPath(outDir: string, urlPath: string): string {
  return join(outDir, ...urlPath.slice(MODEL_ASSETS_PREFIX.length).split('/'));
}

function writeAsset(outDir: string, urlPath: string, data: Buffer): void {
  const abs = urlToOutPath(outDir, urlPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, data);
}

/**
 * Extracts a Source model bundle (`.mdl`, `.vvd`, `.dx90.vtx` plus every referenced `$basetexture`
 * material `.vmt` and a downscaled `.webp` of its `.vtf`) from the VPK into `outDir` (the
 * `generated/assets` directory) and appends the written files to `manifestFiles`, skipping paths
 * already listed.
 *
 * `modelBase` is a public URL base such as `/assets/local/models/weapons/v_rif_ak47`.
 */
export async function extractModelBundle(
  vpk: VPK,
  outDir: string,
  modelBase: string,
  manifestFiles: FileRecord[],
  vpkBaseOverride?: string,
): Promise<{ animUrl?: string }> {
  const vpkBase = vpkBaseOverride ?? modelUrlToVpkBase(modelBase);
  const mdlPath = `${vpkBase}.mdl`;
  const mdlEntry = vpk.find(mdlPath);
  if (!mdlEntry) throw new Error(`Missing VPK entry "${mdlPath}" required for model "${modelBase}"`);
  const mdl = vpk.read(mdlEntry);

  const pending: { urlPath: string; data: Buffer }[] = [];
  pending.push({ urlPath: `${modelBase}.mdl`, data: mdl });
  for (const ext of ['.vvd', '.dx90.vtx']) {
    const vpkPath = `${vpkBase}${ext}`;
    const entry = vpk.find(vpkPath);
    if (!entry) throw new Error(`Missing VPK entry "${vpkPath}" required for model "${modelBase}"`);
    pending.push({ urlPath: `${modelBase}${ext}`, data: vpk.read(entry) });
  }
  // External animation block holding viewmodel clips (optional).
  const aniEntry = vpk.find(`${vpkBase}.ani`);
  if (aniEntry) pending.push({ urlPath: `${modelBase}.ani`, data: vpk.read(aniEntry) });
  // Knife viewmodels point at a separate animation MDL/ANI via mIncludeModel
  // (player models also include animation files; those are not viewmodel clips).
  let animUrl: string | undefined;
  for (const include of modelBase.includes('/v_knife') ? parseMdlIncludeModels(mdl) : []) {
    const incBase = normalizeVpkPath(include).replace(/\.mdl$/i, '');
    const incMdl = vpk.find(`${incBase}.mdl`);
    if (!incMdl) continue;
    const incUrl = `/assets/local/${incBase}`;
    pending.push({ urlPath: `${incUrl}.mdl`, data: vpk.read(incMdl) });
    const incAni = vpk.find(`${incBase}.ani`);
    if (incAni) pending.push({ urlPath: `${incUrl}.ani`, data: vpk.read(incAni) });
    if (!animUrl) animUrl = incUrl;
  }

  const { textures, cdtextures } = parseMdlMaterialRefs(mdl, mdlPath);
  if (textures.length > 0 && cdtextures.length === 0) {
    throw new Error(`Invalid MDL "${mdlPath}": has textures but no texture directories`);
  }

  for (const texture of textures) {
    let vmtFound = false;
    const tried: string[] = [];
    for (const dir of cdtextures) {
      const rel = normalizeVpkPath(`${dir}/${texture}`);
      const vmtRel = `${rel}.vmt`;
      const vmtVpkPath = `materials/${vmtRel}`;
      tried.push(vmtVpkPath);
      const vmtEntry = vpk.find(vmtVpkPath);
      if (!vmtEntry) continue;
      vmtFound = true;
      const vmtBuf = vpk.read(vmtEntry);
      pending.push({ urlPath: `/assets/local/materials/${vmtRel}`, data: vmtBuf });

      const baseTexture = findBaseTexture(vmtBuf.toString('latin1'));
      if (baseTexture !== null) {
        const vtfVpkPath = `materials/${baseTexture}`;
        const vtfEntry = vpk.find(vtfVpkPath);
        if (!vtfEntry) {
          throw new Error(
            `Missing VPK entry "${vtfVpkPath}" required for material "${vmtVpkPath}" of model "${modelBase}"`,
          );
        }
        // Model albedo alpha is a phong mask, and the Phong material is opaque, so drop it.
        const { data } = await encodeVtfWebp(vpk.read(vtfEntry), MODEL_TEXTURE_MAX_SIZE, { opaque: true });
        pending.push({ urlPath: `/assets/local/materials/${baseTexture.replace(/\.vtf$/, '.webp')}`, data });
      }
      break;
    }
    if (!vmtFound) {
      throw new Error(
        `Missing VPK entry "${tried[0] ?? `materials/${texture}.vmt`}" required for model "${modelBase}" texture "${texture}" (tried: ${tried.join(', ')})`,
      );
    }
  }

  const listed = new Set(manifestFiles.map((file) => file.path));
  for (const asset of pending) {
    writeAsset(outDir, asset.urlPath, asset.data);
    if (!listed.has(asset.urlPath)) {
      manifestFiles.push(fileRecord(asset.urlPath, asset.data));
      listed.add(asset.urlPath);
    }
  }
  return animUrl ? { animUrl } : {};
}

export interface ModelStageResult {
  operators: { raiders: string; wardens: string };
  arms: { raiders: string; wardens: string };
  /** Viewmodel URL base -> separate animation-model URL base (knives). */
  animModels: Record<string, string>;
  files: FileRecord[];
}

/** Extracts every weapon and knife viewmodel, both operator models and both arm models. */
export async function runModelStage(
  vpk: VPK,
  outDir: string,
  weapons: GameData,
  manifestFiles: FileRecord[],
): Promise<ModelStageResult> {
  const operators: { raiders: string; wardens: string } = {
    raiders: `${MODEL_URL_PREFIX}${OPERATOR_MODELS.raiders.replace(/^models\//, '')}`,
    wardens: `${MODEL_URL_PREFIX}${OPERATOR_MODELS.wardens.replace(/^models\//, '')}`,
  };
  const bases = [
    ...Object.values(weapons.weapons).map((weapon) => weapon.model.view),
    ...weapons.knives.map((knife) => knife.model.view),
    operators.raiders,
    operators.wardens,
  ];
  const added: FileRecord[] = [];
  const animModels: Record<string, string> = {};
  for (const base of bases) {
    const before = manifestFiles.length;
    const extracted = await extractModelBundle(vpk, outDir, base, manifestFiles);
    if (extracted.animUrl) animModels[base] = extracted.animUrl;
    added.push(...manifestFiles.slice(before));
  }
  const arms: { raiders: string; wardens: string } = { raiders: '', wardens: '' };
  for (const id of Object.keys(ARMS) as ArmsId[]) {
    const entry = ARMS[id];
    const before = manifestFiles.length;
    await extractModelBundle(vpk, outDir, entry.model.view, manifestFiles, entry.referenceModelBase);
    added.push(...manifestFiles.slice(before));
    arms[entry.team] = entry.model.view;
  }
  // Default first-person glove model (client.dll default glove; overlays the bare hands).
  {
    const before = manifestFiles.length;
    await extractModelBundle(vpk, outDir, GLOVE_MODEL_URL, manifestFiles, GLOVE_MODEL_VPK_BASE);
    // The glove MDL searches its material under the bare-hands cdtexture, so mirror it there.
    const gloveMaterial = 'materials/models/weapons/v_models/arms/glove_hardknuckle/glove_hardknuckle_black';
    const vmtEntry = vpk.find(`${gloveMaterial}.vmt`);
    const vtfEntry = vpk.find(`${gloveMaterial}.vtf`);
    if (vmtEntry && vtfEntry) {
      const alias = '/assets/local/materials/models/weapons/v_models/arms/bare/glove_hardknuckle_black';
      const pending = [
        { urlPath: `${alias}.vmt`, data: vpk.read(vmtEntry) },
        { urlPath: `${alias}.webp`, data: (await encodeVtfWebp(vpk.read(vtfEntry), MODEL_TEXTURE_MAX_SIZE, { opaque: true })).data },
      ];
      const listed = new Set(manifestFiles.map((file) => file.path));
      for (const asset of pending) {
        writeAsset(outDir, asset.urlPath, asset.data);
        if (!listed.has(asset.urlPath)) {
          manifestFiles.push(fileRecord(asset.urlPath, asset.data));
          listed.add(asset.urlPath);
        }
      }
    }
    added.push(...manifestFiles.slice(before));
  }
  return { operators, arms, animModels, files: added };
}
