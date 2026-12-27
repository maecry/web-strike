import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GEAR_IDS, GRENADE_IDS, ROSTER, WEAPON_IDS } from './roster';
import { openVPK } from './vpk';
import { decodeVTF } from './vtf';

function imageSize(width: number, height: number, format: number): number {
  switch (format) {
    case 0:
    case 1:
    case 12:
      return width * height * 4;
    case 2:
    case 3:
      return width * height * 3;
    case 13:
      return Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * 8;
    case 14:
    case 15:
      return Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * 16;
    default:
      throw new Error(`test helper does not know VTF format ${format}`);
  }
}

interface VtfOptions {
  width: number;
  height: number;
  format: number;
  mip0: Buffer;
  mipCount?: number;
  major?: number;
  minor?: number;
  lowResFormat?: number;
  lowResWidth?: number;
  lowResHeight?: number;
  resources?: number;
}

/** Builds a synthetic single-frame, single-face, 2D VTF following the on-disk header layout. */
function buildVtf(opts: VtfOptions): Buffer {
  const major = opts.major ?? 7;
  const minor = opts.minor ?? 5;
  const mipCount = opts.mipCount ?? 1;
  const resources = opts.resources ?? 0;
  const headerSize = minor >= 3 ? 80 + resources * 8 : minor >= 2 ? 80 : 64;
  const header = Buffer.alloc(headerSize);
  header.write('VTF\0', 0, 'latin1');
  header.writeUInt32LE(major, 4);
  header.writeUInt32LE(minor, 8);
  header.writeUInt32LE(headerSize, 12);
  header.writeUInt16LE(opts.width, 16);
  header.writeUInt16LE(opts.height, 18);
  header.writeUInt32LE(0, 20); // flags
  header.writeUInt16LE(1, 24); // frames
  header.writeUInt16LE(0, 26); // first frame
  header.writeFloatLE(1, 48); // bumpmap scale
  header.writeUInt32LE(opts.format, 52);
  header.writeUInt8(mipCount, 56);
  const lowResFormat = opts.lowResFormat ?? 0xffffffff;
  header.writeUInt32LE(lowResFormat, 57);
  header.writeUInt8(opts.lowResWidth ?? 0, 61);
  header.writeUInt8(opts.lowResHeight ?? 0, 62);
  if (minor >= 2) header.writeUInt16LE(1, 63); // depth
  if (minor >= 3) header.writeUInt32LE(resources, 68);

  const parts: Buffer[] = [header];
  const lowW = opts.lowResWidth ?? 0;
  const lowH = opts.lowResHeight ?? 0;
  if (lowResFormat !== 0xffffffff && lowW > 0 && lowH > 0) {
    parts.push(Buffer.alloc(imageSize(lowW, lowH, lowResFormat), 0xab));
  }
  for (let mip = mipCount - 1; mip >= 1; mip--) {
    const w = Math.max(1, opts.width >> mip);
    const h = Math.max(1, opts.height >> mip);
    parts.push(Buffer.alloc(imageSize(w, h, opts.format), 0xee));
  }
  parts.push(opts.mip0);
  return Buffer.concat(parts);
}

function rgb565(r: number, g: number, b: number): number {
  return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
}

function colorBlock(c0: number, c1: number, indices: number[]): Buffer {
  const block = Buffer.alloc(8);
  block.writeUInt16LE(c0, 0);
  block.writeUInt16LE(c1, 2);
  let bits = 0;
  for (let i = 0; i < 16; i++) bits |= (indices[i] ?? 0) << (2 * i);
  block.writeUInt32LE(bits >>> 0, 4);
  return block;
}

function alphaBlockDxt5(a0: number, a1: number, indices: number[]): Buffer {
  const block = Buffer.alloc(8);
  block.writeUInt8(a0, 0);
  block.writeUInt8(a1, 1);
  let bits = 0n;
  for (let i = 0; i < 16; i++) bits |= BigInt(indices[i] ?? 0) << BigInt(3 * i);
  for (let i = 0; i < 6; i++) block.writeUInt8(Number((bits >> BigInt(8 * i)) & 0xffn), 2 + i);
  return block;
}

function pixel(rgba: Buffer, width: number, x: number, y: number): [number, number, number, number] {
  const o = (y * width + x) * 4;
  return [rgba[o]!, rgba[o + 1]!, rgba[o + 2]!, rgba[o + 3]!];
}

const RED = rgb565(255, 0, 0);
const BLUE = rgb565(0, 0, 255);

describe('decodeVTF synthetic', () => {
  it('decodes format 0 RGBA8888', () => {
    const mip0 = Buffer.from([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
      17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
      33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48,
      49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64,
    ]);
    const vtf = buildVtf({ width: 4, height: 4, format: 0, mip0, minor: 0 });
    const img = decodeVTF(vtf);
    expect(img.width).toBe(4);
    expect(img.height).toBe(4);
    expect(img.rgba.equals(mip0)).toBe(true);
  });

  it('decodes format 1 ABGR8888 and format 12 BGRA8888 swizzles', () => {
    const abgr = Buffer.from(Array.from({ length: 16 }, (_, i) => (i * 11 + 1) & 0xff));
    const img1 = decodeVTF(buildVtf({ width: 2, height: 2, format: 1, mip0: abgr, minor: 0 }));
    expect(pixel(img1.rgba, 2, 0, 0)).toEqual([abgr[3]!, abgr[2]!, abgr[1]!, abgr[0]!]);
    expect(pixel(img1.rgba, 2, 1, 1)).toEqual([abgr[15]!, abgr[14]!, abgr[13]!, abgr[12]!]);

    const bgra = Buffer.from(Array.from({ length: 16 }, (_, i) => (i * 7 + 3) & 0xff));
    const img12 = decodeVTF(buildVtf({ width: 2, height: 2, format: 12, mip0: bgra, minor: 4 }));
    expect(pixel(img12.rgba, 2, 0, 0)).toEqual([bgra[2]!, bgra[1]!, bgra[0]!, bgra[3]!]);
    expect(pixel(img12.rgba, 2, 1, 0)).toEqual([bgra[6]!, bgra[5]!, bgra[4]!, bgra[7]!]);
  });

  it('decodes format 2 RGB888 and format 3 BGR888 with opaque alpha', () => {
    const rgb = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
    const img2 = decodeVTF(buildVtf({ width: 2, height: 2, format: 2, mip0: rgb, minor: 2 }));
    expect(pixel(img2.rgba, 2, 0, 0)).toEqual([10, 20, 30, 255]);
    expect(pixel(img2.rgba, 2, 1, 1)).toEqual([100, 110, 120, 255]);

    const bgr = Buffer.from([30, 20, 10, 60, 50, 40, 90, 80, 70, 120, 110, 100]);
    const img3 = decodeVTF(buildVtf({ width: 2, height: 2, format: 3, mip0: bgr, minor: 0 }));
    expect(pixel(img3.rgba, 2, 0, 0)).toEqual([10, 20, 30, 255]);
    expect(pixel(img3.rgba, 2, 1, 1)).toEqual([100, 110, 120, 255]);
  });

  it('decodes DXT1 four-color blocks, transparent mode, and colour channels', () => {
    const indices = [0, 1, 2, 3, 0, 1, 2, 3, ...Array<number>(8).fill(0)];
    const mip0 = colorBlock(RED, BLUE, indices);
    const img = decodeVTF(buildVtf({ width: 4, height: 4, format: 13, mip0, minor: 0 }));
    expect(pixel(img.rgba, 4, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(img.rgba, 4, 1, 0)).toEqual([0, 0, 255, 255]);
    expect(pixel(img.rgba, 4, 2, 0)).toEqual([170, 0, 85, 255]);
    expect(pixel(img.rgba, 4, 3, 0)).toEqual([85, 0, 170, 255]);

    const transparent = colorBlock(BLUE, RED, [3, 2, 1, 0, ...Array<number>(12).fill(0)]);
    const imgT = decodeVTF(buildVtf({ width: 4, height: 4, format: 13, mip0: transparent, minor: 0 }));
    expect(pixel(imgT.rgba, 4, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(imgT.rgba, 4, 1, 0)).toEqual([127, 0, 127, 255]);
    expect(pixel(imgT.rgba, 4, 2, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(imgT.rgba, 4, 3, 0)).toEqual([0, 0, 255, 255]);
  });

  it('decodes DXT3 explicit alpha and always uses four-colour mode', () => {
    const alphaIndices = [0, 1, 2, 3, 15, 14, 13, 12, 4, 5, 6, 7, 8, 9, 10, 11];
    const alpha = Buffer.alloc(8);
    for (let i = 0; i < 16; i += 2) {
      alpha[i / 2] = ((alphaIndices[i + 1] ?? 0) << 4) | (alphaIndices[i] ?? 0);
    }
    // c0 < c1 must still be four-colour mode for DXT3/DXT5.
    const mip0 = Buffer.concat([alpha, colorBlock(BLUE, RED, [0, 1, 2, 3, ...Array<number>(12).fill(0)])]);
    const img = decodeVTF(buildVtf({ width: 4, height: 4, format: 14, mip0, minor: 0 }));
    expect(pixel(img.rgba, 4, 0, 0)).toEqual([0, 0, 255, 0]);
    expect(pixel(img.rgba, 4, 1, 0)).toEqual([255, 0, 0, 17]);
    expect(pixel(img.rgba, 4, 2, 0)).toEqual([85, 0, 170, 34]);
    expect(pixel(img.rgba, 4, 3, 0)).toEqual([170, 0, 85, 51]);
    expect(pixel(img.rgba, 4, 0, 1)).toEqual([0, 0, 255, 255]);
    expect(pixel(img.rgba, 4, 1, 1)).toEqual([0, 0, 255, 238]);
    expect(pixel(img.rgba, 4, 0, 1)![3]).toBe((15 * 17));
  });

  it('decodes DXT5 interpolated alpha for both alpha modes', () => {
    const alphaIdx = [0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7];
    const mip0 = Buffer.concat([
      alphaBlockDxt5(200, 100, alphaIdx),
      colorBlock(RED, BLUE, Array<number>(16).fill(0)),
    ]);
    const img = decodeVTF(buildVtf({ width: 4, height: 4, format: 15, mip0, minor: 0 }));
    const expected = [200, 100, 185, 171, 157, 142, 128, 114];
    for (let x = 0; x < 4; x++) {
      expect(pixel(img.rgba, 4, x, 0)[3], `x=${x}`).toBe(expected[x]);
      expect(pixel(img.rgba, 4, x, 1)[3], `x=${x} y=1`).toBe(expected[x + 4]);
    }
    expect(pixel(img.rgba, 4, 0, 0)).toEqual([255, 0, 0, 200]);

    const mip0b = Buffer.concat([
      alphaBlockDxt5(100, 200, [6, 7, 0, 1, 2, 5, 3, 4, ...Array<number>(8).fill(0)]),
      colorBlock(RED, BLUE, Array<number>(16).fill(1)),
    ]);
    const imgB = decodeVTF(buildVtf({ width: 4, height: 4, format: 15, mip0: mip0b, minor: 0 }));
    expect(pixel(imgB.rgba, 4, 0, 0)[3]).toBe(0);
    expect(pixel(imgB.rgba, 4, 1, 0)[3]).toBe(255);
    expect(pixel(imgB.rgba, 4, 2, 0)[3]).toBe(100);
    expect(pixel(imgB.rgba, 4, 3, 0)[3]).toBe(200);
    expect(pixel(imgB.rgba, 4, 0, 1)[3]).toBe(Math.floor((4 * 100 + 200) / 5));
  });

  it('skips the low-res thumbnail, smaller mips, depth and 7.3+ header resources', () => {
    const mip0 = Buffer.concat(Array.from({ length: 16 }, () => colorBlock(RED, BLUE, Array<number>(16).fill(1))));
    for (const minor of [2, 3, 4, 5]) {
      const vtf = buildVtf({
        width: 16,
        height: 16,
        format: 13,
        mip0,
        mipCount: 3,
        minor,
        lowResFormat: 13,
        lowResWidth: 8,
        lowResHeight: 8,
        resources: minor >= 3 ? 3 : 0,
      });
      const img = decodeVTF(vtf);
      expect(img.width, `7.${minor}`).toBe(16);
      expect(img.height, `7.${minor}`).toBe(16);
      expect(pixel(img.rgba, 16, 0, 0)).toEqual([0, 0, 255, 255]);
      expect(pixel(img.rgba, 16, 15, 15)).toEqual([0, 0, 255, 255]);
    }
  });

  it('decodes a 7.0 VTF with no low-res image and supports non-square sizes', () => {
    const mip0 = Buffer.alloc(imageSize(2, 1, 2));
    mip0.set([1, 2, 3, 4, 5, 6]);
    const img = decodeVTF(buildVtf({ width: 2, height: 1, format: 2, mip0, minor: 0 }));
    expect(img.width).toBe(2);
    expect(img.height).toBe(1);
    expect([...img.rgba]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });

  it('errors with the format id on unsupported formats and on truncated data', () => {
    const mip0 = Buffer.alloc(imageSize(4, 4, 13));
    const vtf = buildVtf({ width: 4, height: 4, format: 99, mip0, minor: 0 });
    expect(() => decodeVTF(vtf)).toThrow(/99/);
    // A buffer too small for the declared mip 0 must fail.
    const short = buildVtf({ width: 4, height: 4, format: 13, mip0: Buffer.alloc(4), minor: 0 });
    expect(() => decodeVTF(short)).toThrow(/truncated|too small|size/i);
    expect(() => decodeVTF(Buffer.from('nope'))).toThrow(/VTF/);
    expect(() => decodeVTF(buildVtf({ width: 4, height: 4, format: 13, mip0, major: 8, minor: 0 }))).toThrow(/8\.0/);
  });
});

const sourceDir = process.env.SOURCE_GAME_DIR;
const hasInstall = Boolean(sourceDir && sourceDir.length > 0);

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

describe.skipIf(!hasInstall)('decodeVTF (reference install)', () => {
  it('decodes every roster icon VTF including the VGUI gear icons', () => {
    const vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
    for (const id of [...WEAPON_IDS, ...GRENADE_IDS, ...GEAR_IDS]) {
      const path = ROSTER[id]!.icon;
      const entry = vpk.find(path);
      expect(entry, path).toBeDefined();
      const buf = vpk.read(entry!);
      const format = buf.readUInt32LE(52);
      expect([0, 1, 2, 3, 12, 13, 14, 15], `${id} format ${format}`).toContain(format);
      const img = decodeVTF(buf);
      expect(isPowerOfTwo(img.width), `${id} width ${img.width}`).toBe(true);
      expect(isPowerOfTwo(img.height), `${id} height ${img.height}`).toBe(true);
      expect(img.rgba.length, `${id} rgba`).toBe(img.width * img.height * 4);
      let hasAlpha = false;
      for (let i = 3; i < img.rgba.length; i += 4) {
        if (img.rgba[i]! > 0) {
          hasAlpha = true;
          break;
        }
      }
      expect(hasAlpha, `${id} alpha`).toBe(true);
    }
  });

  it('throws an error containing the unsupported format id', () => {
    const vpk = openVPK(join(sourceDir ?? '', 'pak01_dir.vpk'));
    const entry = vpk.find('materials/icons/inventory_icon_weapon_ak47.vtf');
    expect(entry).toBeDefined();
    const buf = Buffer.from(vpk.read(entry!));
    buf.writeUInt32LE(99, 52);
    expect(() => decodeVTF(buf)).toThrow(/99/);
  });
});
