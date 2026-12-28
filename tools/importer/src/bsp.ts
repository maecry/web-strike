// Extracts the reference tactical map's BSP world geometry (CS:GO BSP v21):
// brush faces + displacement surfaces -> compact collision triangle soup and
// material-grouped render meshes, plus real spawns / bombsites / buyzones.
// Only the original Web-Strike map id ("siesta") is exposed outside the importer.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeVtfWebp } from './texture';
import type { VPK } from './vpk';

const BSP_VERSION = 21;
const LUMP_ENTITIES = 0;
const LUMP_PLANES = 1;
const LUMP_TEXDATA = 2;
const LUMP_VERTEXES = 3;
const LUMP_TEXINFO = 6;
const LUMP_FACES = 7;
const LUMP_EDGES = 12;
const LUMP_SURFEDGES = 13;
const LUMP_MODELS = 14;
const LUMP_DISPINFO = 26;
const LUMP_DISPVERTS = 33;
const LUMP_PAKFILE = 40;
const LUMP_TEXDATA_STRING_DATA = 43;
const LUMP_TEXDATA_STRING_TABLE = 44;

const MAP_TEXTURE_URL_PREFIX = '/assets/local/maps/materials/';
const MATERIAL_MAX_SIZE = 1024;
const FLAT_DISP_DIST = 1.0;
// The reference BSP parks its 3D-skybox dioramas (a far city backdrop above
// y=3500 and miniature skybox ground below y=-8000) as world faces outside the
// playable band; unlit/fogged they read as floating fragments, and the client
// paints its own sky, so faces wholly outside this band are dropped.
const WORLD_MIN_Y = -600;
const WORLD_MAX_Y = 1500;

export interface BrushRenderGroup {
  tex: string;
  tex2?: string;
  blend?: string;
  pos: number[];
  nor: number[];
  uv: number[];
  alpha?: number[];
  cutout?: boolean;
}

export interface BrushMapData {
  version: number;
  name: string;
  solids: unknown[];
  props: unknown[];
  spawns: Record<string, { pos: { x: number; y: number; z: number }; yaw: number }[]>;
  bombsites: Record<string, { minx: number; maxx: number; minz: number; maxz: number }>;
  buyzones: Record<string, { minx: number; maxx: number; minz: number; maxz: number }>;
  callouts: { name: string; rect: { minx: number; maxx: number; minz: number; maxz: number } }[];
  brush: { tris: number[]; mats: string[]; render: BrushRenderGroup[] };
}

export interface BrushTextureAsset {
  urlPath: string;
  data: Buffer;
}

export interface SiestaBrushResult {
  map: BrushMapData;
  textures: BrushTextureAsset[];
  stats: {
    collisionTriangles: number;
    renderTriangles: number;
    renderGroups: number;
    materials: number;
    textures: number;
  };
  warnings: string[];
}

type P3 = [number, number, number];
interface FaceVert {
  vi: number;
  s: P3; // Source space (x east, y north, z up)
  m: P3; // map space (x, y up, z = -sourceY)
  seam: [number, number];
}

const r2 = (v: number): number => Math.round(v * 100) / 100 || 0;
const r4 = (v: number): number => Math.round(v * 10000) / 10000 || 0;
const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0;

function toMap(x: number, y: number, z: number): P3 {
  return [r2(x), r2(z), r2(-y)];
}

function norm(v: P3): P3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 1, 0];
}

function cross(a: P3, b: P3): P3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function sub(a: P3, b: P3): P3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: P3, b: P3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function parseEntities(raw: Buffer): Record<string, string>[] {
  const text = raw.toString('latin1');
  const out: Record<string, string>[] = [];
  for (const block of text.matchAll(/\{([^{}]*)\}/g)) {
    const e: Record<string, string> = {};
    for (const line of block[1]!.split('\n')) {
      const m = /^\s*"([^"]+)"\s+"([^"]*)"/.exec(line);
      if (m) e[m[1]!] = m[2]!;
    }
    if (e.classname) out.push(e);
  }
  return out;
}

interface PakEntry {
  offset: number;
  size: number;
  method: number;
}

/** Minimal stored-ZIP reader for the BSP pakfile lump (only VMTs are read). */
function openPak(buf: Buffer, start: number, length: number): (name: string) => Buffer | null {
  const view = buf.subarray(start, start + length);
  let eocd = -1;
  for (let i = view.length - 22; i >= Math.max(0, view.length - 65557); i--) {
    if (view.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('BSP pakfile: ZIP end-of-central-directory not found');
  const count = view.readUInt16LE(eocd + 10);
  const cdSize = view.readUInt32LE(eocd + 12);
  const cdOff = view.readUInt32LE(eocd + 16);
  const entries = new Map<string, PakEntry>();
  let pos = cdOff;
  for (let i = 0; i < count; i++) {
    if (view.readUInt32LE(pos) !== 0x02014b50) throw new Error('BSP pakfile: bad ZIP central directory entry');
    const method = view.readUInt16LE(pos + 10);
    const size = view.readUInt32LE(pos + 20);
    const nameLen = view.readUInt16LE(pos + 28);
    const extraLen = view.readUInt16LE(pos + 30);
    const commentLen = view.readUInt16LE(pos + 32);
    const localOff = view.readUInt32LE(pos + 42);
    const name = view.toString('utf8', pos + 46, pos + 46 + nameLen).toLowerCase();
    entries.set(name, { offset: localOff, size, method });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return (name: string): Buffer | null => {
    const e = entries.get(name.toLowerCase());
    if (!e) return null;
    if (e.method !== 0) throw new Error(`BSP pakfile entry "${name}" is compressed (method ${e.method})`);
    if (view.readUInt32LE(e.offset) !== 0x04034b50) throw new Error(`BSP pakfile: bad local header for "${name}"`);
    const nameLen = view.readUInt16LE(e.offset + 26);
    const extraLen = view.readUInt16LE(e.offset + 28);
    const dataStart = e.offset + 30 + nameLen + extraLen;
    return view.subarray(dataStart, dataStart + e.size);
  };
}

function readVmtVmt(vmt: string, key: string): string | null {
  const re = new RegExp(`\\${key}["']?\\s+(?:"([^"]*)"|'([^']*)'|([^\\s{}]+))`, 'i');
  let base = '';
  for (const raw of vmt.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '');
    const m = re.exec(line);
    if (m) {
      base = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      break;
    }
  }
  if (!base) return null;
  base = base.replace(/\\/g, '/').toLowerCase();
  if (base.startsWith('materials/')) base = base.slice('materials/'.length);
  if (!base.endsWith('.vtf')) base += '.vtf';
  return `materials/${base}`;
}

function readVmtBaseTexture(vmt: string): string | null {
  return readVmtVmt(vmt, '$basetexture');
}

/** Tool materials never render; clip brushes stay solid, triggers/sky/nodraw do not collide. */
function materialUsage(name: string): { render: boolean; collide: boolean } {
  const lower = name.toLowerCase();
  if (lower.startsWith('tools/')) {
    const collide =
      lower.includes('clip') &&
      !/trigger|skybox|nodraw|black|invisible|hint|skip|blocklight|occluder|areaportal/i.test(lower);
    return { render: false, collide };
  }
  return { render: true, collide: true };
}

function sanitizeKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function readCString(buf: Buffer, off: number): string {
  const end = buf.indexOf(0, off);
  return buf.toString('latin1', off, end === -1 ? buf.length : end);
}

const CALLOUTS: { name: string; rect: { minx: number; maxx: number; minz: number; maxz: number } }[] = [
  { name: 'Raider Spawn', rect: { minx: -1280, maxx: -280, minz: 620, maxz: 1080 } },
  { name: 'Warden Spawn', rect: { minx: -280, maxx: 680, minz: -2620, maxz: -1900 } },
  { name: 'Mid Plaza', rect: { minx: -480, maxx: 460, minz: -1400, maxz: 360 } },
  { name: 'A Site', rect: { minx: 900, maxx: 1340, minz: -2720, maxz: -2260 } },
  { name: 'B Site', rect: { minx: -1800, maxx: -1280, minz: -2920, maxz: -2420 } },
  { name: 'Window', rect: { minx: 40, maxx: 520, minz: -2000, maxz: -1500 } },
  { name: 'Catwalk', rect: { minx: 440, maxx: 920, minz: -2100, maxz: -1180 } },
  { name: 'Ticket', rect: { minx: 900, maxx: 1550, minz: -1250, maxz: -300 } },
  { name: 'Market', rect: { minx: -1380, maxx: -760, minz: -2440, maxz: -1780 } },
  { name: 'Bazaar', rect: { minx: -1560, maxx: -800, minz: -1680, maxz: -420 } },
  { name: 'Rambla', rect: { minx: 900, maxx: 1600, minz: -1700, maxz: -900 } },
  { name: 'Long Doors', rect: { minx: 760, maxx: 1280, minz: -900, maxz: -520 } },
  { name: 'Mid Doors', rect: { minx: -380, maxx: 140, minz: -640, maxz: -280 } },
  { name: 'Center Crates', rect: { minx: -280, maxx: 280, minz: -360, maxz: 140 } },
];

/** Triangle / AABB overlap used only for spawn safety and tests. */
function triBoxOverlap(t: number[], i: number, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): boolean {
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const hx = (maxX - minX) / 2;
  const hy = (maxY - minY) / 2;
  const hz = (maxZ - minZ) / 2;
  const v: P3[] = [
    [t[i]! - cx, t[i + 1]! - cy, t[i + 2]! - cz],
    [t[i + 3]! - cx, t[i + 4]! - cy, t[i + 5]! - cz],
    [t[i + 6]! - cx, t[i + 7]! - cy, t[i + 8]! - cz],
  ];
  const axes: P3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    norm(cross(sub(v[1]!, v[0]!), sub(v[2]!, v[0]!))),
  ];
  const e0 = sub(v[1]!, v[0]!);
  const e1 = sub(v[2]!, v[1]!);
  const e2 = sub(v[0]!, v[2]!);
  for (const e of [e0, e1, e2]) {
    for (const u of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ] as P3[]) {
      axes.push(cross(e, u));
    }
  }
  for (const a of axes) {
    const len = Math.hypot(a[0], a[1], a[2]);
    if (len < 1e-9) continue;
    const n: P3 = [a[0] / len, a[1] / len, a[2] / len];
    const p = v.map((q) => dot(q, n));
    const r = hx * Math.abs(n[0]) + hy * Math.abs(n[1]) + hz * Math.abs(n[2]);
    if (Math.min(...p) > r + 1e-6 || Math.max(...p) < -r - 1e-6) return false;
  }
  return true;
}

function rayDownFloor(tris: number[], x: number, z: number, fromY: number): number | null {
  let best = -Infinity;
  for (let i = 0; i < tris.length; i += 9) {
    const x0 = tris[i]!, z0 = tris[i + 2]!;
    const x1 = tris[i + 3]!, z1 = tris[i + 5]!;
    const x2 = tris[i + 6]!, z2 = tris[i + 8]!;
    if (x < Math.min(x0, x1, x2) - 0.01 || x > Math.max(x0, x1, x2) + 0.01) continue;
    if (z < Math.min(z0, z1, z2) - 0.01 || z > Math.max(z0, z1, z2) + 0.01) continue;
    const y0 = tris[i + 1]!, y1 = tris[i + 4]!, y2 = tris[i + 7]!;
    const d = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2);
    if (Math.abs(d) < 1e-9) continue;
    const a = ((z1 - z2) * (x - x2) + (x2 - x1) * (z - z2)) / d;
    const b = ((z2 - z0) * (x - x2) + (x0 - x2) * (z - z2)) / d;
    const c = 1 - a - b;
    if (a < -0.01 || b < -0.01 || c < -0.01) continue;
    const y = a * y0 + b * y1 + c * y2;
    if (y <= fromY + 0.01 && y > best) best = y;
  }
  return Number.isFinite(best) ? best : null;
}

/** Builds the siesta BSP world map + converted material textures from the reference install. */
export async function buildSiestaBrush(sourceDir: string, vpk: VPK): Promise<SiestaBrushResult> {
  const bspPath = join(sourceDir, 'maps', 'de_dust2.bsp');
  if (!existsSync(bspPath)) throw new Error(`Missing reference map "${bspPath}" required for siesta BSP world geometry`);
  const buf = readFileSync(bspPath);
  if (buf.toString('latin1', 0, 4) !== 'VBSP' || buf.readInt32LE(4) !== BSP_VERSION) {
    throw new Error(`Unsupported BSP "${bspPath}": expected VBSP version ${BSP_VERSION}`);
  }
  const lumps: { off: number; len: number }[] = [];
  for (let i = 0; i < 64; i++) {
    const o = 8 + i * 16;
    lumps.push({ off: buf.readInt32LE(o), len: buf.readInt32LE(o + 4) });
  }
  const lump = (i: number): Buffer => buf.subarray(lumps[i]!.off, lumps[i]!.off + lumps[i]!.len);
  const entities = parseEntities(lump(LUMP_ENTITIES));
  const planes = lump(LUMP_PLANES);
  const texdata = lump(LUMP_TEXDATA);
  const verts = lump(LUMP_VERTEXES);
  const texinfo = lump(LUMP_TEXINFO);
  const faces = lump(LUMP_FACES);
  const edges = lump(LUMP_EDGES);
  const surfedges = lump(LUMP_SURFEDGES);
  const models = lump(LUMP_MODELS);
  const dispinfo = lump(LUMP_DISPINFO);
  const dispverts = lump(LUMP_DISPVERTS);
  const strData = lump(LUMP_TEXDATA_STRING_DATA);
  const strTable = lump(LUMP_TEXDATA_STRING_TABLE);
  const readPak = openPak(buf, lumps[LUMP_PAKFILE]!.off, lumps[LUMP_PAKFILE]!.len);
  const warnings: string[] = [];

  const texdataCount = Math.floor(texdata.length / 32);
  const matNames: string[] = [];
  for (let i = 0; i < texdataCount; i++) {
    const idx = texdata.readInt32LE(i * 32 + 12);
    const off = strTable.readInt32LE(idx * 4);
    matNames.push(readCString(strData, off));
  }
  const readVpk = (path: string): Buffer | null => {
    const e = vpk.find(path);
    return e ? vpk.read(e) : null;
  };

  interface MatInfo {
    key: string;
    usage: { render: boolean; collide: boolean };
    texUrl: string;
    tex2Url?: string;
    blendUrl?: string;
    cutout: boolean;
  }
  const matByTexdata = new Map<number, MatInfo>();
  const encodedByVtf = new Map<string, { urlPath: string; data: Buffer; hasAlpha: boolean }>();
  const textures: BrushTextureAsset[] = [];
  const usedKeys = new Set<string>();

  const extractTexture = async (vtfPath: string, maxSize: number, suffix: string): Promise<{ url: string; hasAlpha: boolean }> => {
    const cacheKey = `${vtfPath}@${maxSize}`;
    let asset = encodedByVtf.get(cacheKey);
    if (!asset) {
      const vtf = readVpk(vtfPath) ?? readPak(vtfPath);
      if (!vtf) throw new Error(`Missing reference VTF "${vtfPath}" required for siesta BSP map texture`);
      const { data, hasAlpha } = await encodeVtfWebp(vtf, maxSize);
      const file = `${vtfPath.split('/').pop()!.replace(/\.vtf$/i, '')}${suffix}.webp`;
      asset = { urlPath: `${MAP_TEXTURE_URL_PREFIX}${file}`, data, hasAlpha };
      encodedByVtf.set(cacheKey, asset);
      textures.push({ urlPath: asset.urlPath, data: asset.data });
    }
    return { url: asset.urlPath, hasAlpha: asset.hasAlpha };
  };

  const resolveTexdata = async (td: number): Promise<MatInfo> => {
    const cached = matByTexdata.get(td);
    if (cached) return cached;
    const name = matNames[td];
    if (!name) throw new Error(`Invalid BSP texdata index ${td}`);
    const usage = materialUsage(name);
    let baseKey = sanitizeKey(name);
    if (usageKeys(baseKey, usedKeys)) baseKey = `${baseKey}_${td}`;
    const key = baseKey;
    let texUrl = '';
    let tex2Url: string | undefined;
    let blendUrl: string | undefined;
    let cutout = false;
    if (usage.render) {
      const lower = name.replace(/\\/g, '/').toLowerCase();
      const vmtVpkPath = `materials/${lower}.vmt`;
      let vmt: Buffer | null = readPak(vmtVpkPath);
      let usedPath = `pak:${vmtVpkPath}`;
      if (!vmt) {
        vmt = readVpk(vmtVpkPath);
        usedPath = vmtVpkPath;
      }
      if (!vmt) throw new Error(`Missing reference VMT "${vmtVpkPath}" required for siesta BSP material "${name}"`);
      const vmtText = vmt.toString('latin1');
      // WVT patch VMTs only carry the first layer; the full WorldVertexTransition
      // VMT in the VPK supplies $baseTexture2 and $blendmodulatetexture.
      let fullVmtText = vmtText;
      if (lower.startsWith('maps/')) {
        const orig = lower.replace(/^maps\/de_dust2\//, '').replace(/_wvt_patch$/, '');
        const origVmt = readVpk(`materials/${orig}.vmt`);
        if (origVmt) fullVmtText = origVmt.toString('latin1');
      }
      const vtfPath = readVmtBaseTexture(vmtText) ?? readVmtVmt(fullVmtText, '$basetexture');
      if (!vtfPath) {
        throw new Error(`BSP material VMT "${usedPath}" has no $basetexture (material "${name}")`);
      }
      const base = await extractTexture(vtfPath, MATERIAL_MAX_SIZE, '');
      texUrl = base.url;
      cutout = base.hasAlpha;
      const vtf2 = readVmtVmt(fullVmtText, '$basetexture2');
      if (vtf2 && vtf2 !== vtfPath) {
        tex2Url = (await extractTexture(vtf2, MATERIAL_MAX_SIZE, '')).url;
        const vtfBlend = readVmtVmt(fullVmtText, '$blendmodulatetexture');
        if (vtfBlend) blendUrl = (await extractTexture(vtfBlend, 512, '_blend')).url;
      }
    }
    const info: MatInfo = { key, usage, texUrl, tex2Url, blendUrl, cutout };
    matByTexdata.set(td, info);
    return info;
  };
  // Reserve keys only once a material is actually resolved; call-order is face order.
  function usageKeys(key: string, used: Set<string>): boolean {
    if (used.has(key)) return true;
    used.add(key);
    return false;
  }

  const renderGroups = new Map<string, { group: BrushRenderGroup; count: number }>();
  const collisionTris: number[] = [];
  const collisionMats: string[] = [];
  const model0Faces = models.readInt32LE(40);
  const model0FaceCount = models.readInt32LE(44);

  const faceVerts = (fi: number, origin: P3 = [0, 0, 0]): FaceVert[] => {
    const o = fi * 56;
    const first = faces.readInt32LE(o + 4);
    const ne = faces.readInt16LE(o + 8);
    const out: FaceVert[] = [];
    for (let k = 0; k < ne; k++) {
      const se = surfedges.readInt32LE((first + k) * 4);
      const ei = Math.abs(se);
      const a = edges.readUInt16LE(ei * 4);
      const b = edges.readUInt16LE(ei * 4 + 2);
      const vi = se >= 0 ? a : b;
      const sx = verts.readFloatLE(vi * 12);
      const sy = verts.readFloatLE(vi * 12 + 4);
      const sz = verts.readFloatLE(vi * 12 + 8);
      out.push({ vi, s: [sx, sy, sz], m: toMap(sx + origin[0], sy + origin[1], sz + origin[2]), seam: [0, 0] });
    }
    return out;
  };
  const faceNormal = (fi: number): P3 => {
    const pn = faces.readUInt16LE(fi * 56);
    const n: P3 = [planes.readFloatLE(pn * 20), planes.readFloatLE(pn * 20 + 4), planes.readFloatLE(pn * 20 + 8)];
    return norm([n[0], n[2], -n[1]]);
  };
  const texVecs = (fi: number): { u: number[]; v: number[] } => {
    const ti = faces.readInt16LE(fi * 56 + 10);
    const o = ti * 72;
    return {
      u: [0, 1, 2, 3].map((k) => texinfo.readFloatLE(o + k * 4)),
      v: [0, 1, 2, 3].map((k) => texinfo.readFloatLE(o + 16 + k * 4)),
    };
  };
  // CS:GO BSP v21 stores textureVecs scaled by 1024 (1.0 = 1024 UV units);
  // dividing by 1024 gives the Hammer texture-scale UVs (texture 1024px at scale 0.25 -> 256 u per tile).
  const uvFor = (s: P3, tv: { u: number[]; v: number[] }): [number, number] => [
    r4((tv.u[0]! * s[0] + tv.u[1]! * s[1] + tv.u[2]! * s[2] + tv.u[3]!) / 1024),
    r4((tv.v[0]! * s[0] + tv.v[1]! * s[1] + tv.v[2]! * s[2] + tv.v[3]!) / 1024),
  ];
  const renderGroup = (info: MatInfo): BrushRenderGroup => {
    let g = renderGroups.get(info.key);
    if (!g) {
      g = {
        group: {
          tex: info.texUrl,
          ...(info.tex2Url ? { tex2: info.tex2Url } : {}),
          ...(info.blendUrl ? { blend: info.blendUrl } : {}),
          pos: [],
          nor: [],
          uv: [],
          ...(info.tex2Url ? { alpha: [] } : {}),
          ...(info.cutout ? { cutout: true } : {}),
        },
        count: 0,
      };
      renderGroups.set(info.key, g);
    }
    return g.group;
  };
  const addCollision = (info: MatInfo, a: P3, b: P3, c: P3): void => {
    collisionTris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    collisionMats.push(info.key);
  };
  const addRender = (
    info: MatInfo,
    a: P3,
    b: P3,
    c: P3,
    na: P3,
    nb: P3,
    nc: P3,
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    aa = 0,
    ab = 0,
    ac = 0,
  ): void => {
    const g = renderGroup(info);
    g.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    g.nor.push(r4(na[0]), r4(na[1]), r4(na[2]), r4(nb[0]), r4(nb[1]), r4(nb[2]), r4(nc[0]), r4(nc[1]), r4(nc[2]));
    g.uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    if (g.alpha) g.alpha.push(r3(aa), r3(ab), r3(ac));
    renderGroups.get(info.key)!.count += 1;
  };
  // Adds a triangle oriented to agree with `want` (render winding + collision soup).
  let collideFaces = true;
  const addTri = (
    info: MatInfo,
    a: P3,
    b: P3,
    c: P3,
    want: P3,
    na: P3,
    nb: P3,
    nc: P3,
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    aa = 0,
    ab = 0,
    ac = 0,
    emitCollide = true,
    emitRender = true,
  ): void => {
    const n = cross(sub(b, a), sub(c, a));
    if (Math.hypot(n[0], n[1], n[2]) < 0.01) return;
    const flip = dot(n, want) < 0;
    const [b2, c2, nb2, nc2, ub2, uc2, ab2, ac2] = flip
      ? ([c, b, nc, nb, uc, ub, ac, ab] as const)
      : ([b, c, nb, nc, ub, uc, ab, ac] as const);
    if (info.usage.collide && emitCollide && collideFaces) addCollision(info, a, b2, c2);
    if (info.usage.render && emitRender) addRender(info, a, b2, c2, na, nb2, nc2, ua, ub2, uc2, aa, ab2, ac2);
  };

  // World faces collide; placed brush-entity models (func_brush roofs, beams,
  // door trims) are decorative (Solidity 0) and only render at their entity
  // origin. The CT spawn canopy is such a model (*22).
  const wallFaces: { poly: P3[]; normal: P3; tv: { u: number[]; v: number[] }; info: MatInfo }[] = [];
  const faceJobs: { f: number; origin: P3; world: boolean }[] = [];
  for (let f = model0Faces; f < model0Faces + model0FaceCount; f++) faceJobs.push({ f, origin: [0, 0, 0], world: true });
  const originByModel = new Map<number, P3>();
  for (const e of entities) {
    const mm = /^\*(\d+)$/.exec(e.model ?? '');
    if (!mm || e.StartDisabled === '1') continue;
    const o = (e.origin ?? '0 0 0').trim().split(/\s+/).map(Number);
    if (o.length < 3 || !o.slice(0, 3).every(Number.isFinite)) continue;
    // Skip models parked far outside the playable world (3D skybox pieces).
    if (o[2]! < -512 || o[2]! > 1024 || Math.abs(o[0]!) > 4000 || Math.abs(o[1]!) > 4000) continue;
    originByModel.set(parseInt(mm[1]!, 10), [o[0]!, o[1]!, o[2]!]);
  }
  const modelCount = Math.floor(models.length / 48);
  for (let mi = 1; mi < modelCount; mi++) {
    const origin = originByModel.get(mi);
    if (!origin) continue;
    const first = models.readInt32LE(mi * 48 + 40);
    const count = models.readInt32LE(mi * 48 + 44);
    for (let f = first; f < first + count; f++) faceJobs.push({ f, origin, world: false });
  }
  for (const job of faceJobs) {
    const f = job.f;
    const origin = job.origin;
    collideFaces = job.world;
    const fo = f * 56;
    const fv = faceVerts(f, origin);
    if (fv.length < 3) continue;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of fv) {
      minY = Math.min(minY, v.m[1]);
      maxY = Math.max(maxY, v.m[1]);
    }
    if (minY > WORLD_MAX_Y || maxY < WORLD_MIN_Y) continue;
    const td = texinfo.readInt32LE(faces.readInt16LE(fo + 10) * 72 + 68);
    const info = await resolveTexdata(td);
    if (!info.usage.render && !info.usage.collide) continue;
    const tv = texVecs(f);
    const want = faceNormal(f);
    if (job.world && info.usage.render && !info.cutout && Math.abs(want[1]) <= 0.35) {
      wallFaces.push({ poly: fv.map((v) => v.m), normal: want, tv, info });
    }
    const disp = faces.readInt16LE(fo + 12);
    if (disp < 0) {
      const uv = fv.map((v) => uvFor([v.s[0] + origin[0], v.s[1] + origin[1], v.s[2] + origin[2]], tv));
      for (let k = 1; k + 1 < fv.length; k++) {
        addTri(info, fv[0]!.m, fv[k]!.m, fv[k + 1]!.m, want, want, want, want, uv[0]!, uv[k]!, uv[k + 1]!);
      }
      continue;
    }

    if (fv.length !== 4) continue;
    const doff = disp * 176;
    const start: P3 = [dispinfo.readFloatLE(doff), dispinfo.readFloatLE(doff + 4), dispinfo.readFloatLE(doff + 8)];
    const power = dispinfo.readInt32LE(doff + 20);
    const firstVert = dispinfo.readInt32LE(doff + 12);
    if (power < 2 || power > 4) {
      warnings.push(`siesta BSP: skipped displacement face ${f} with power ${power}`);
      continue;
    }
    let s = fv.findIndex((v) => Math.hypot(v.s[0] - start[0], v.s[1] - start[1], v.s[2] - start[2]) < 0.1);
    if (s < 0) {
      warnings.push(`siesta BSP: displacement face ${f} start corner not found; using corner 0`);
      s = 0;
    }
    const c0 = fv[s]!, c1 = fv[(s + 1) % 4]!, c2 = fv[(s + 2) % 4]!, c3 = fv[(s + 3) % 4]!;
    const n = (1 << power) + 1;
    let maxDist = 0;
    for (let k = 0; k < n * n; k++) {
      maxDist = Math.max(maxDist, Math.abs(dispverts.readFloatLE((firstVert + k) * 20 + 12)));
    }
    // Full displacement grid: final position + WorldVertexTransition blend alpha.
    const pts: { p: P3; uv: [number, number]; alpha: number }[] = [];
    for (let gu = 0; gu < n; gu++) {
      for (let gv = 0; gv < n; gv++) {
        const u = gu / (n - 1);
        const v = gv / (n - 1);
        const idx = firstVert + gu * n + gv;
        const vx = dispverts.readFloatLE(idx * 20);
        const vy = dispverts.readFloatLE(idx * 20 + 4);
        const vz = dispverts.readFloatLE(idx * 20 + 8);
        const dist = dispverts.readFloatLE(idx * 20 + 12);
        const alpha = Math.max(0, Math.min(1, dispverts.readFloatLE(idx * 20 + 16) / 255));
        const w0 = (1 - u) * (1 - v);
        const w1 = u * (1 - v);
        const w2 = u * v;
        const w3 = (1 - u) * v;
        const sx = c0.s[0] * w0 + c1.s[0] * w1 + c2.s[0] * w2 + c3.s[0] * w3 + vx * dist;
        const sy = c0.s[1] * w0 + c1.s[1] * w1 + c2.s[1] * w2 + c3.s[1] * w3 + vy * dist;
        const sz = c0.s[2] * w0 + c1.s[2] * w1 + c2.s[2] * w2 + c3.s[2] * w3 + vz * dist;
        pts.push({ p: toMap(sx + origin[0], sy + origin[1], sz + origin[2]), uv: uvFor([sx + origin[0], sy + origin[1], sz + origin[2]], tv), alpha });
      }
    }
    // Flat (<=1 u displacement) surfaces: 2 collision triangles, and either a 2-tri
    // base quad (single layer) or a coarse 3x3/5x5 grid (WVT blend alpha) for render.
    if (maxDist <= FLAT_DISP_DIST) {
      const uv = [c0, c1, c2, c3].map((v) => uvFor([v.s[0] + origin[0], v.s[1] + origin[1], v.s[2] + origin[2]], tv));
      addTri(info, c0.m, c1.m, c2.m, want, want, want, want, uv[0]!, uv[1]!, uv[2]!, 0, 0, 0, true, false);
      addTri(info, c0.m, c2.m, c3.m, want, want, want, want, uv[0]!, uv[2]!, uv[3]!, 0, 0, 0, true, false);
      if (info.usage.render) {
        if (info.tex2Url) {
          const k = Math.min(n, 3);
          const at = (i: number): number => Math.round((i * (n - 1)) / (k - 1));
          for (let gu = 0; gu < k - 1; gu++) {
            for (let gv = 0; gv < k - 1; gv++) {
              const i00 = at(gu) * n + at(gv);
              const i10 = at(gu + 1) * n + at(gv);
              const i01 = at(gu) * n + at(gv + 1);
              const i11 = at(gu + 1) * n + at(gv + 1);
              for (const [a, b, c] of [
                [i00, i10, i11],
                [i00, i11, i01],
              ] as const) {
                addTri(info, pts[a]!.p, pts[b]!.p, pts[c]!.p, want, want, want, want, pts[a]!.uv, pts[b]!.uv, pts[c]!.uv, pts[a]!.alpha, pts[b]!.alpha, pts[c]!.alpha, false, true);
              }
            }
          }
        } else {
          addTri(info, c0.m, c1.m, c2.m, want, want, want, want, uv[0]!, uv[1]!, uv[2]!, 0, 0, 0, false, true);
          addTri(info, c0.m, c2.m, c3.m, want, want, want, want, uv[0]!, uv[2]!, uv[3]!, 0, 0, 0, false, true);
        }
      }
      continue;
    }
    // Smooth normals from adjacent displaced cell normals, oriented to the face plane.
    const accN: P3[] = new Array(n * n).fill(null).map(() => [0, 0, 0] as P3);
    const triList: { a: number; b: number; c: number }[] = [];
    for (let gu = 0; gu < n - 1; gu++) {
      for (let gv = 0; gv < n - 1; gv++) {
        const i00 = gu * n + gv;
        const i10 = (gu + 1) * n + gv;
        const i01 = gu * n + gv + 1;
        const i11 = (gu + 1) * n + gv + 1;
        for (const [a, b, c] of [
          [i00, i10, i11],
          [i00, i11, i01],
        ] as const) {
          const nn = cross(sub(pts[b]!.p, pts[a]!.p), sub(pts[c]!.p, pts[a]!.p));
          const oriented: P3 = dot(nn, want) < 0 ? [-nn[0], -nn[1], -nn[2]] : nn;
          for (const idx of [a, b, c]) {
            accN[idx]![0] += oriented[0];
            accN[idx]![1] += oriented[1];
            accN[idx]![2] += oriented[2];
          }
          triList.push({ a, b, c });
        }
      }
    }
    const smooth = accN.map((v) => norm(v));
    for (const t of triList) {
      const a = t.a;
      const b = t.b;
      const c = t.c;
      addTri(info, pts[a]!.p, pts[b]!.p, pts[c]!.p, want, smooth[a]!, smooth[b]!, smooth[c]!, pts[a]!.uv, pts[b]!.uv, pts[c]!.uv, pts[a]!.alpha, pts[b]!.alpha, pts[c]!.alpha);
    }
  }

  // Seal see-through openings and seams between wall planes (props/arches in the
  // reference map hide them, but the importer only renders BSP brush faces).
  // Filled panels are render-only so collision and navigation stay unchanged.
  const sealWallGaps = (): void => {
    const STEP = 4;
    const collideRay = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxD: number): number => {
      let best = maxD;
      for (let i = 0; i < collisionTris.length; i += 9) {
        const ax = collisionTris[i]!, ay = collisionTris[i + 1]!, az = collisionTris[i + 2]!;
        const e1x = collisionTris[i + 3]! - ax, e1y = collisionTris[i + 4]! - ay, e1z = collisionTris[i + 5]! - az;
        const e2x = collisionTris[i + 6]! - ax, e2y = collisionTris[i + 7]! - ay, e2z = collisionTris[i + 8]! - az;
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-9) continue;
        const inv = 1 / det;
        const tx = ox - ax, ty = oy - ay, tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (t > 0.1 && t < best) best = t;
      }
      return best;
    };
    const insidePoly = (px: number, py: number, poly: [number, number][]): boolean => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i]![0], yi = poly[i]![1], xj = poly[j]![0], yj = poly[j]![1];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    type WallRec = (typeof wallFaces)[number];
    interface WallItem {
      wf: WallRec;
      poly: P3[];
      uv2: [number, number][];
      off: number;
      umin: number;
      umax: number;
      vmin: number;
      vmax: number;
      normal: P3;
      tv: { u: number[]; v: number[] };
      info: MatInfo;
    }
    interface Cluster {
      nx: number;
      nz: number;
      items: WallItem[];
    }
    const groups = new Map<string, { nx: number; nz: number; items: WallItem[] }>();
    for (const wf of wallFaces) {
      const hl = Math.hypot(wf.normal[0], wf.normal[2]);
      if (hl < 1e-4) continue;
      const hnx = wf.normal[0] / hl, hnz = wf.normal[2] / hl;
      const kx = Math.round(hnx * 4) / 4, kz = Math.round(hnz * 4) / 4;
      const key = `${kx},${kz}`;
      let g = groups.get(key);
      if (!g) {
        const kl = Math.hypot(kx, kz) || 1;
        g = { nx: kx / kl, nz: kz / kl, items: [] };
        groups.set(key, g);
      }
      const u: P3 = [-g.nz, 0, g.nx];
      const uv2 = wf.poly.map((p) => [p[0] * u[0] + p[2] * u[2], p[1]] as [number, number]);
      let off = 0;
      for (const p of wf.poly) off += p[0] * g.nx + p[2] * g.nz;
      off /= wf.poly.length;
      const us = uv2.map((p) => p[0]), vs = uv2.map((p) => p[1]);
      g.items.push({
        wf,
        poly: wf.poly,
        uv2,
        off,
        umin: Math.min(...us),
        umax: Math.max(...us),
        vmin: Math.min(...vs),
        vmax: Math.max(...vs),
        normal: wf.normal,
        tv: wf.tv,
        info: wf.info,
      });
    }
    // Coarse 3D occupancy of all wall faces so edge extensions do not grow in
    // front of unrelated walls.
    const OCC_CELL = 32;
    const occ = new Map<string, { wf: WallRec; minx: number; maxx: number; miny: number; maxy: number; minz: number; maxz: number }[]>();
    const wfBox = new Map<WallRec, { minx: number; maxx: number; miny: number; maxy: number; minz: number; maxz: number }>();
    for (const wf of wallFaces) {
      let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity, minz = Infinity, maxz = -Infinity;
      for (const p of wf.poly) {
        minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]);
        miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]);
        minz = Math.min(minz, p[2]); maxz = Math.max(maxz, p[2]);
      }
      const box = { minx: minx - 2, maxx: maxx + 2, miny: miny - 2, maxy: maxy + 2, minz: minz - 2, maxz: maxz + 2 };
      wfBox.set(wf, box);
      const rec = { wf, minx, maxx, miny, maxy, minz, maxz };
      for (let cx = Math.floor(minx / OCC_CELL); cx <= Math.floor(maxx / OCC_CELL); cx++) {
        for (let cy = Math.floor(miny / OCC_CELL); cy <= Math.floor(maxy / OCC_CELL); cy++) {
          for (let cz = Math.floor(minz / OCC_CELL); cz <= Math.floor(maxz / OCC_CELL); cz++) {
            const key = `${cx},${cy},${cz}`;
            const arr = occ.get(key);
            if (arr) arr.push(rec);
            else occ.set(key, [rec]);
          }
        }
      }
    }
    const occNear = (x: number, y: number, z: number, exclude: Set<WallRec>): boolean => {
      const arr = occ.get(`${Math.floor(x / OCC_CELL)},${Math.floor(y / OCC_CELL)},${Math.floor(z / OCC_CELL)}`);
      if (!arr) return false;
      for (const r of arr) {
        if (exclude.has(r.wf)) continue;
        const b = wfBox.get(r.wf)!;
        if (x >= b.minx && x <= b.maxx && y >= b.miny && y <= b.maxy && z >= b.minz && z <= b.maxz) return true;
      }
      return false;
    };
    let filledHoles = 0;
    let filledSeams = 0;
    for (const g of groups.values()) {
      const n: P3 = [g.nx, 0, g.nz];
      const eu: P3 = [-g.nz, 0, g.nx];
      const items = g.items;
      if (items.length < 2) continue;
      const par = items.map((_, i) => i);
      const find = (i: number): number => {
        while (par[i] !== i) {
          par[i] = par[par[i]!]!;
          i = par[i]!;
        }
        return i;
      };
      const uni = (a: number, b: number): void => {
        const ra = find(a), rb = find(b);
        if (ra !== rb) par[rb] = ra;
      };
      for (let i = 0; i < items.length; i++) {
        const a = items[i]!;
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j]!;
          if (Math.abs(a.off - b.off) > 24) continue;
          if (a.umin > b.umax + 64 || b.umin > a.umax + 64) continue;
          if (a.vmin > b.vmax + 64 || b.vmin > a.vmax + 64) continue;
          uni(i, j);
        }
      }
      const byRoot = new Map<number, WallItem[]>();
      for (let i = 0; i < items.length; i++) {
        const r = find(i);
        const arr = byRoot.get(r);
        if (arr) arr.push(items[i]!);
        else byRoot.set(r, [items[i]!]);
      }
      for (const arr of byRoot.values()) {
        if (arr.length < 2) continue;
        const cl: Cluster = { nx: g.nx, nz: g.nz, items: arr };
        let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
        let offAvg = 0;
        for (const it of arr) {
          umin = Math.min(umin, it.umin);
          umax = Math.max(umax, it.umax);
          vmin = Math.min(vmin, it.vmin);
          vmax = Math.max(vmax, it.vmax);
          offAvg += it.off;
        }
        offAvg /= arr.length;
        const w = Math.ceil((umax - umin) / STEP), h = Math.ceil((vmax - vmin) / STEP);
        if (w < 1 || h < 1 || w * h > 400000) continue;
        const grid = new Uint8Array(w * h);
        for (const it of arr) {
          const su = Math.max(0, Math.floor((it.umin - umin) / STEP) - 1), euI = Math.min(w - 1, Math.ceil((it.umax - umin) / STEP) + 1);
          const sv = Math.max(0, Math.floor((it.vmin - vmin) / STEP) - 1), evI = Math.min(h - 1, Math.ceil((it.vmax - vmin) / STEP) + 1);
          for (let iv = sv; iv <= evI; iv++) {
            for (let iu = su; iu <= euI; iu++) {
              if (grid[iv * w + iu]) continue;
              const px = umin + (iu + 0.5) * STEP, py = vmin + (iv + 0.5) * STEP;
              if (insidePoly(px, py, it.uv2)) grid[iv * w + iu] = 1;
            }
          }
        }
        // Filled-cell presence in each direction on the same row/column.
        const left = new Uint8Array(w * h), right = new Uint8Array(w * h), down = new Uint8Array(w * h), up = new Uint8Array(w * h);
        for (let iv = 0; iv < h; iv++) {
          let seen = 0;
          for (let iu = 0; iu < w; iu++) { left[iv * w + iu] = seen; if (grid[iv * w + iu]) seen = 1; }
          seen = 0;
          for (let iu = w - 1; iu >= 0; iu--) { right[iv * w + iu] = seen; if (grid[iv * w + iu]) seen = 1; }
        }
        for (let iu = 0; iu < w; iu++) {
          let seen = 0;
          for (let iv = 0; iv < h; iv++) { down[iv * w + iu] = seen; if (grid[iv * w + iu]) seen = 1; }
          seen = 0;
          for (let iv = h - 1; iv >= 0; iv--) { up[iv * w + iu] = seen; if (grid[iv * w + iu]) seen = 1; }
        }
        const pickFace = (cands: WallItem[], uc: number, vc: number): WallItem => {
          let best = cands[0]!;
          let bestScore = Infinity;
          let bestOff = -Infinity;
          for (const it of cands) {
            const du = uc < it.umin ? it.umin - uc : uc > it.umax ? uc - it.umax : 0;
            const dv = vc < it.vmin ? it.vmin - vc : vc > it.vmax ? vc - it.vmax : 0;
            const d = Math.hypot(du, dv);
            if (d < bestScore - 1e-6 || (Math.abs(d - bestScore) <= 1e-6 && it.off > bestOff)) {
              best = it;
              bestScore = d;
              bestOff = it.off;
            }
          }
          return best;
        };
        const selectFace = (uc: number, vc: number): WallItem => {
          const hit = arr.filter((it) => insidePoly(uc, vc, it.uv2));
          if (hit.length) {
            let best = hit[0]!;
            for (const it of hit) if (it.off > best.off) best = it;
            return best;
          }
          return pickFace(arr, uc, vc);
        };
        const pAt = (meta: WallItem, uu: number, vv: number): P3 => [
          r2(uu * eu[0] + meta.off * n[0]),
          r2(vv),
          r2(uu * eu[2] + meta.off * n[2]),
        ];
        const emitRect = (meta: WallItem, u0: number, u1: number, v0: number, v1: number): void => {
          const A = pAt(meta, u0, v0), B = pAt(meta, u1, v0), C = pAt(meta, u1, v1), D = pAt(meta, u0, v1);
          const uvOf = (p: P3): [number, number] => uvFor([p[0], -p[2], p[1]], meta.tv);
          const want = meta.normal;
          addTri(meta.info, A, B, C, want, want, want, want, uvOf(A), uvOf(B), uvOf(C), 0, 0, 0, false, true);
          addTri(meta.info, A, C, D, want, want, want, want, uvOf(A), uvOf(C), uvOf(D), 0, 0, 0, false, true);
        };
        const isPassable = (cx: number, cy: number, cz: number, bottom: number, width: number): boolean => {
          if (width <= 36) return false;
          const ax = cl.nx, az = cl.nz;
          const depth = collideRay(cx + ax * 8, cy, cz + az * 8, -ax, 0, -az, 120);
          if (depth < 60) return false;
          const f1 = rayDownFloor(collisionTris, cx - ax * 48, cz - az * 48, bottom + 80);
          const f2 = rayDownFloor(collisionTris, cx - ax * 112, cz - az * 112, bottom + 80);
          return f1 !== null && Math.abs(f1 - bottom) <= 28 && f2 !== null && Math.abs(f2 - bottom) <= 36;
        };
        interface Run {
          s: number;
          e: number;
          v0: number;
          v1: number;
          meta: WallItem;
        }
        const emitRuns = (runs: Run[]): void => {
          for (const r of runs) {
            emitRect(r.meta, umin + r.s * STEP, umin + (r.e + 1) * STEP, vmin + r.v0 * STEP, vmin + (r.v1 + 1) * STEP);
          }
        };
        // Pass 1: enclosed openings (windows, arches, niches, wall holes).
        const seen = new Uint8Array(w * h);
        for (let start = 0; start < w * h; start++) {
          if (grid[start] || seen[start]) continue;
          const stack = [start];
          seen[start] = 1;
          const cells: number[] = [];
          let iu0 = w, iu1 = -1, iv0 = h, iv1 = -1;
          let bl = 0, br = 0, bb = 0, bt = 0;
          while (stack.length) {
            const c = stack.pop()!;
            cells.push(c);
            const iu = c % w, iv = (c / w) | 0;
            if (iu < iu0) iu0 = iu;
            if (iu > iu1) iu1 = iu;
            if (iv < iv0) iv0 = iv;
            if (iv > iv1) iv1 = iv;
            bl += left[c]!;
            br += right[c]!;
            bb += down[c]!;
            bt += up[c]!;
            for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
              const nu = iu + du, nv = iv + dv;
              if (nu < 0 || nu >= w || nv < 0 || nv >= h) continue;
              const ni = nv * w + nu;
              if (seen[ni] || grid[ni]) continue;
              seen[ni] = 1;
              stack.push(ni);
            }
          }
          const cnt = cells.length;
          const fl = bl / cnt, fr = br / cnt, fb = bb / cnt, ft = bt / cnt;
          const ww = (iu1 - iu0 + 1) * STEP, hh = (iv1 - iv0 + 1) * STEP;
          const area = cnt * STEP * STEP;
          const ok =
            (fl > 0.75 && fr > 0.75 && ft > 0.75) ||
            (fl > 0.75 && fr > 0.75 && ww <= 48 && hh <= 320) ||
            (fb > 0.75 && ft > 0.75 && hh <= 48 && ww <= 320);
          if (!ok || area < 16 || ww > 320 || hh > 420) continue;
          const uc = umin + ((iu0 + iu1 + 1) / 2) * STEP;
          const vc = vmin + ((iv0 + iv1 + 1) / 2) * STEP;
          const bottom = vmin + iv0 * STEP;
          const wx = uc * eu[0] + offAvg * n[0], wz = uc * eu[2] + offAvg * n[2];
          if (isPassable(wx, vc, wz, bottom, ww)) continue;
          const contact = new Map<WallItem, number>();
          for (const c of cells) {
            const iu = c % w, iv = (c / w) | 0;
            for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
              const nu = iu + du, nv = iv + dv;
              if (nu < 0 || nu >= w || nv < 0 || nv >= h) continue;
              const ni = nv * w + nu;
              if (grid[ni] !== 1) continue;
              const pu = umin + (nu + 0.5) * STEP, pv = vmin + (nv + 0.5) * STEP;
              for (const it of arr) {
                if (insidePoly(pu, pv, it.uv2)) contact.set(it, (contact.get(it) ?? 0) + 1);
              }
            }
          }
          let meta: WallItem;
          if (contact.size) {
            let bestC = -1;
            meta = arr[0]!;
            for (const [it, cnt] of contact) {
              if (cnt > bestC || (cnt === bestC && it.off > meta.off)) {
                bestC = cnt;
                meta = it;
              }
            }
          } else {
            meta = selectFace(uc, vc);
          }
          const rows = new Map<number, number[]>();
          for (const c of cells) {
            const iu = c % w, iv = (c / w) | 0;
            const row = rows.get(iv);
            if (row) row.push(iu);
            else rows.set(iv, [iu]);
            grid[c] = 1;
          }
          let active: Run[] = [];
          for (let iv = iv0; iv <= iv1; iv++) {
            const ius = (rows.get(iv) ?? []).sort((a, b) => a - b);
            const runs: { s: number; e: number }[] = [];
            for (const iu of ius) {
              const last = runs[runs.length - 1];
              if (last && last.e === iu - 1) last.e = iu;
              else runs.push({ s: iu, e: iu });
            }
            const next: Run[] = [];
            for (const r of runs) {
              const prev = active.find((a) => a.s === r.s && a.e === r.e);
              if (prev) {
                prev.v1 = iv;
                next.push(prev);
              } else {
                next.push({ s: r.s, e: r.e, v0: iv, v1: iv, meta });
              }
            }
            for (const a of active) if (!next.includes(a)) emitRuns([a]);
            active = next;
          }
          emitRuns(active);
          filledHoles++;
        }
        // Pass 1b: extend exposed vertical side edges of wall panels by 12u in-plane
        // so small corner gaps between perpendicular walls stay sealed.
        const arrWfs = new Set(arr.map((it) => it.wf));
        for (const it of arr) {
          if (it.umax - it.umin < 48) continue;
          const poly = it.uv2;
          let cu2 = 0;
          for (const p of poly) cu2 += p[0]!;
          cu2 /= poly.length;
          const extMeta: WallItem = { ...it, off: it.off + 0.1 };
          for (let i = 0; i < poly.length; i++) {
            const j = (i + 1) % poly.length;
            const u1 = poly[i]![0], v1 = poly[i]![1], u2 = poly[j]![0], v2 = poly[j]![1];
            if (Math.abs(u1 - u2) >= 0.5) continue;
            const vlo = Math.min(v1, v2), vhi = Math.max(v1, v2);
            if (vhi - vlo < 4) continue;
            const ue = (u1 + u2) / 2, midV = (vlo + vhi) / 2;
            let dir = cu2 < ue ? 1 : -1;
            if (insidePoly(ue + dir * 2, midV, poly)) dir = -dir;
            let covered = false;
            for (const other of arr) {
              if (other === it) continue;
              if (insidePoly(ue + dir * 3, midV, other.uv2)) { covered = true; break; }
            }
            if (covered) continue;
            const EXT = 12;
            const u0 = dir > 0 ? ue : ue - EXT;
            const u1e = dir > 0 ? ue + EXT : ue;
            const uc = ue + dir * (EXT / 2);
            const nrm = it.wf.normal;
            const nl = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1;
            let blocked = false;
            for (const sv of [vlo + 2, midV, vhi - 2]) {
              const p = pAt(extMeta, uc, sv);
              for (const d of [2, 6, 12, 20, 36, 64]) {
                if (occNear(p[0] - (nrm[0] / nl) * d, p[1] - (nrm[1] / nl) * d, p[2] - (nrm[2] / nl) * d, arrWfs)) {
                  blocked = true;
                  break;
                }
              }
              if (blocked) break;
            }
            if (blocked) continue;
            emitRect(extMeta, u0, u1e, vlo, vhi);
            filledSeams++;
          }
        }
        // Pass 2: narrow vertical seams / notches between wall panels (<=64u wide),
        // scanned exactly per row so sub-cell slits are sealed too.
        for (let yline = vmin + STEP / 2; yline < vmax; yline += STEP) {
          const spans: [number, number][] = [];
          for (const it of arr) {
            if (yline < it.vmin || yline > it.vmax) continue;
            const xs: number[] = [];
            const poly = it.uv2;
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
              const x1 = poly[j]![0], y1 = poly[j]![1], x2 = poly[i]![0], y2 = poly[i]![1];
              if (y1 <= yline !== y2 <= yline) xs.push(x1 + ((yline - y1) * (x2 - x1)) / (y2 - y1));
            }
            xs.sort((a, b) => a - b);
            for (let k = 0; k + 1 < xs.length; k += 2) spans.push([xs[k]!, xs[k + 1]!]);
          }
          if (spans.length < 2) continue;
          spans.sort((a, b) => a[0] - b[0]);
          const merged: [number, number][] = [];
          for (const sp of spans) {
            const last = merged[merged.length - 1];
            if (last && sp[0] <= last[1] + 0.25) last[1] = Math.max(last[1], sp[1]);
            else merged.push([sp[0], sp[1]]);
          }
          for (let k = 1; k < merged.length; k++) {
            const s = merged[k - 1]![1], e = merged[k]![0];
            const width = e - s;
            if (width < 0.5 || width > 64) continue;
            const leftNear = arr.filter((it) => insidePoly(s - 0.1, yline, it.uv2));
            const rightNear = arr.filter((it) => insidePoly(e + 0.1, yline, it.uv2));
            let leftPick = leftNear[0] ?? pickFace(arr, s - 1, yline);
            for (const it of leftNear) if (it.off > leftPick!.off) leftPick = it;
            let rightPick = rightNear[0] ?? pickFace(arr, e + 1, yline);
            for (const it of rightNear) if (it.off > rightPick!.off) rightPick = it;
            const meta = leftPick!.off >= rightPick!.off ? leftPick! : rightPick!;
            // Overlap the recessed side so diagonal sight lines cannot slip around the corner.
            const extS = leftPick!.off < meta.off - 0.5 ? meta.off - leftPick!.off + 8 : 1;
            const extE = rightPick!.off < meta.off - 0.5 ? meta.off - rightPick!.off + 8 : 1;
            emitRect(meta, s - extS, e + extE, yline - STEP / 2, yline + STEP / 2);
            filledSeams++;
          }
        }
      }
    }
  };
  sealWallGaps();

  // Spawns from real info_player_* entities, snapped onto the collision floor.
  const spawns: BrushMapData['spawns'] = { raiders: [], wardens: [] };
  for (const [team, cls] of [
    ['raiders', 'info_player_terrorist'],
    ['wardens', 'info_player_counterterrorist'],
  ] as const) {
    for (const e of entities.filter((x) => x.classname === cls)) {
      if (spawns[team]!.length >= 5) break;
      const [sx, sy, sz] = (e.origin ?? '0 0 0').split(/\s+/).map(Number);
      if (![sx, sy, sz].every(Number.isFinite)) continue;
      const [mx, , mz] = toMap(sx!, sy!, sz!);
      const floor = rayDownFloor(collisionTris, mx, mz, sz! + 64);
      if (floor === null) continue;
      const yawSrc = Number((e.angles ?? '0 0 0').split(/\s+/)[1] ?? 0) || 0;
      const yaw = ((yawSrc - 90 + 540) % 360) - 180;
      const pos = { x: r2(mx), y: r2(floor), z: r2(mz) };
      const blocked = spawns[team]!.some((s) => Math.abs(s.pos.x - pos.x) < 40 && Math.abs(s.pos.z - pos.z) < 40);
      if (!blocked) spawns[team]!.push({ pos, yaw: Math.round(yaw * 100) / 100 });
    }
    if (spawns[team]!.length < 5) {
      throw new Error(`siesta BSP: only ${spawns[team]!.length} usable ${team} spawns found (need 5)`);
    }
  }

  // Bombsites and buyzones come from the real brush-model rectangles.
  const modelsFor = (cls: string): { min: P3; max: P3 }[] =>
    entities
      .filter((e) => e.classname === cls && /^\*\d+$/.test(e.model ?? ''))
      .map((e) => {
        const mi = Number(e.model!.slice(1));
        const o = mi * 48;
        const min: P3 = [models.readFloatLE(o), models.readFloatLE(o + 4), models.readFloatLE(o + 8)];
        const max: P3 = [models.readFloatLE(o + 12), models.readFloatLE(o + 16), models.readFloatLE(o + 20)];
        return { min, max };
      });
  const rectFromBox = (b: { min: P3; max: P3 }): { minx: number; maxx: number; minz: number; maxz: number } => ({
    minx: r2(Math.min(b.min[0], b.max[0])),
    maxx: r2(Math.max(b.min[0], b.max[0])),
    minz: r2(-Math.max(b.min[1], b.max[1])),
    maxz: r2(-Math.min(b.min[1], b.max[1])),
  });
  const bombsites: BrushMapData['bombsites'] = {};
  for (const b of modelsFor('func_bomb_target')) {
    const r = rectFromBox(b);
    bombsites[(r.minx + r.maxx) / 2 < 0 ? 'b' : 'a'] = r;
  }
  const buyzones: BrushMapData['buyzones'] = {};
  for (const b of modelsFor('func_buyzone')) {
    const r = rectFromBox(b);
    buyzones[(b.min[1] + b.max[1]) / 2 < 0 ? 'raiders' : 'wardens'] = r;
  }
  if (!bombsites.a || !bombsites.b) throw new Error('siesta BSP: missing func_bomb_target rectangles');
  if (!buyzones.raiders || !buyzones.wardens) throw new Error('siesta BSP: missing func_buyzone rectangles');

  let renderTriangles = 0;
  const render: BrushRenderGroup[] = [];
  for (const { group, count } of renderGroups.values()) {
    if (count === 0) continue;
    render.push(group);
    renderTriangles += count;
  }

  const map: BrushMapData = {
    version: 1,
    name: 'siesta',
    solids: [],
    props: [],
    spawns,
    bombsites,
    buyzones,
    callouts: CALLOUTS,
    brush: {
      tris: collisionTris,
      mats: collisionMats,
      render,
    },
  };
  return {
    map,
    textures,
    stats: {
      collisionTriangles: collisionMats.length,
      renderTriangles,
      renderGroups: render.length,
      materials: matByTexdata.size,
      textures: textures.length,
    },
    warnings,
  };
}

/** Small exported self-check used by tests: maps a Source point to Web-Strike map space. */
export function sourceToMapPoint(x: number, y: number, z: number): [number, number, number] {
  return toMap(x, y, z);
}

export function triBoxOverlapForTest(tris: number[], triIndex: number, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): boolean {
  return triBoxOverlap(tris, triIndex * 9, minX, maxX, minY, maxY, minZ, maxZ);
}
