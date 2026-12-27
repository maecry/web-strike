// Minimal VTF (Valve Texture Format 7.0-7.5) decoder: high-res mip 0 of a 2D texture to RGBA8888.

export interface DecodedVTF {
  width: number;
  height: number;
  rgba: Buffer;
}

export const VTF_SUPPORTED_FORMATS = [0, 1, 2, 3, 12, 13, 14, 15] as const;

const FORMAT_DESCRIPTION =
  '0 RGBA8888, 1 ABGR8888, 2 RGB888, 3 BGR888, 12 BGRA8888, 13 DXT1, 14 DXT3, 15 DXT5';

function formatError(format: number, which: string): Error {
  return new Error(`Unsupported VTF ${which} image format ${format} (supported formats: ${FORMAT_DESCRIPTION})`);
}

/** Size in bytes of one image (one mip, frame, face and depth slice) for a VTF format. */
function imageSize(width: number, height: number, format: number, which: string): number {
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
      throw formatError(format, which);
  }
}

function expand5(v: number): number {
  return (v << 3) | (v >> 2);
}

function expand6(v: number): number {
  return (v << 2) | (v >> 4);
}

/** Decodes one 8-byte DXT colour block into the RGBA buffer at block (bx, by). */
function decodeDxtColorBlock(
  data: Buffer,
  off: number,
  width: number,
  height: number,
  bx: number,
  by: number,
  forceFourColor: boolean,
  writeDxt1Alpha: boolean,
  rgba: Buffer,
): void {
  const c0 = data.readUInt16LE(off);
  const c1 = data.readUInt16LE(off + 2);
  const r = [expand5((c0 >> 11) & 0x1f), expand5((c1 >> 11) & 0x1f), 0, 0];
  const g = [expand6((c0 >> 5) & 0x3f), expand6((c1 >> 5) & 0x3f), 0, 0];
  const b = [expand5(c0 & 0x1f), expand5(c1 & 0x1f), 0, 0];
  const a = [255, 255, 255, 255];
  if (forceFourColor || c0 > c1) {
    r[2] = Math.floor((2 * r[0]! + r[1]!) / 3);
    g[2] = Math.floor((2 * g[0]! + g[1]!) / 3);
    b[2] = Math.floor((2 * b[0]! + b[1]!) / 3);
    r[3] = Math.floor((r[0]! + 2 * r[1]!) / 3);
    g[3] = Math.floor((g[0]! + 2 * g[1]!) / 3);
    b[3] = Math.floor((b[0]! + 2 * b[1]!) / 3);
  } else {
    r[2] = (r[0]! + r[1]!) >> 1;
    g[2] = (g[0]! + g[1]!) >> 1;
    b[2] = (b[0]! + b[1]!) >> 1;
    a[3] = 0;
  }
  const bits = data.readUInt32LE(off + 4);
  for (let i = 0; i < 16; i++) {
    const px = bx * 4 + (i & 3);
    const py = by * 4 + (i >> 2);
    if (px >= width || py >= height) continue;
    const sel = (bits >>> (2 * i)) & 3;
    const di = (py * width + px) * 4;
    rgba[di] = r[sel]!;
    rgba[di + 1] = g[sel]!;
    rgba[di + 2] = b[sel]!;
    if (writeDxt1Alpha) rgba[di + 3] = a[sel]!;
  }
}

function decodeDxt3AlphaBlock(
  data: Buffer,
  off: number,
  width: number,
  height: number,
  bx: number,
  by: number,
  rgba: Buffer,
): void {
  for (let i = 0; i < 16; i++) {
    const px = bx * 4 + (i & 3);
    const py = by * 4 + (i >> 2);
    if (px >= width || py >= height) continue;
    const byte = data[off + (i >> 1)]!;
    const nibble = (i & 1) === 0 ? byte & 0x0f : byte >> 4;
    rgba[(py * width + px) * 4 + 3] = nibble * 17;
  }
}

function read3Bits(data: Buffer, off: number, index: number): number {
  const bit = index * 3;
  const byte = bit >> 3;
  const shift = bit & 7;
  let value = data[off + byte]! >> shift;
  if (shift > 5) value |= data[off + byte + 1]! << (8 - shift);
  return value & 7;
}

function decodeDxt5AlphaBlock(
  data: Buffer,
  off: number,
  width: number,
  height: number,
  bx: number,
  by: number,
  rgba: Buffer,
): void {
  const a0 = data[off]!;
  const a1 = data[off + 1]!;
  const alphas = [a0, a1, 0, 0, 0, 0, 0, 0];
  if (a0 > a1) {
    for (let k = 1; k <= 6; k++) alphas[1 + k] = Math.floor(((7 - k) * a0 + k * a1) / 7);
  } else {
    for (let k = 1; k <= 4; k++) alphas[1 + k] = Math.floor(((5 - k) * a0 + k * a1) / 5);
    alphas[6] = 0;
    alphas[7] = 255;
  }
  for (let i = 0; i < 16; i++) {
    const px = bx * 4 + (i & 3);
    const py = by * 4 + (i >> 2);
    if (px >= width || py >= height) continue;
    rgba[(py * width + px) * 4 + 3] = alphas[read3Bits(data, off + 2, i)]!;
  }
}

function decodeDxt(data: Buffer, width: number, height: number, format: 13 | 14 | 15): Buffer {
  const rgba = Buffer.alloc(width * height * 4);
  const blockBytes = format === 13 ? 8 : 16;
  const blocksX = Math.max(1, Math.ceil(width / 4));
  const blocksY = Math.max(1, Math.ceil(height / 4));
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      const off = (by * blocksX + bx) * blockBytes;
      if (format === 13) {
        decodeDxtColorBlock(data, off, width, height, bx, by, false, true, rgba);
      } else {
        if (format === 14) decodeDxt3AlphaBlock(data, off, width, height, bx, by, rgba);
        else decodeDxt5AlphaBlock(data, off, width, height, bx, by, rgba);
        decodeDxtColorBlock(data, off + 8, width, height, bx, by, true, false, rgba);
      }
    }
  }
  return rgba;
}

function decodeUncompressed(data: Buffer, width: number, height: number, format: 0 | 1 | 2 | 3 | 12): Buffer {
  const count = width * height;
  const rgba = Buffer.alloc(count * 4);
  for (let i = 0; i < count; i++) {
    const si = format === 2 || format === 3 ? i * 3 : i * 4;
    const di = i * 4;
    switch (format) {
      case 0: // RGBA8888
        rgba[di] = data[si]!;
        rgba[di + 1] = data[si + 1]!;
        rgba[di + 2] = data[si + 2]!;
        rgba[di + 3] = data[si + 3]!;
        break;
      case 1: // ABGR8888
        rgba[di] = data[si + 3]!;
        rgba[di + 1] = data[si + 2]!;
        rgba[di + 2] = data[si + 1]!;
        rgba[di + 3] = data[si]!;
        break;
      case 2: // RGB888
        rgba[di] = data[si]!;
        rgba[di + 1] = data[si + 1]!;
        rgba[di + 2] = data[si + 2]!;
        rgba[di + 3] = 255;
        break;
      case 3: // BGR888
        rgba[di] = data[si + 2]!;
        rgba[di + 1] = data[si + 1]!;
        rgba[di + 2] = data[si]!;
        rgba[di + 3] = 255;
        break;
      case 12: // BGRA8888
        rgba[di] = data[si + 2]!;
        rgba[di + 1] = data[si + 1]!;
        rgba[di + 2] = data[si]!;
        rgba[di + 3] = data[si + 3]!;
        break;
    }
  }
  return rgba;
}

/** Decodes the largest mip (level 0, frame 0) of a VTF 7.0-7.5 texture to top-down RGBA8888. */
export function decodeVTF(buf: Buffer): DecodedVTF {
  if (buf.length < 63 || buf.toString('latin1', 0, 4) !== 'VTF\0') {
    throw new Error('Invalid VTF: missing "VTF\\0" signature');
  }
  const major = buf.readUInt32LE(4);
  const minor = buf.readUInt32LE(8);
  if (major !== 7 || minor > 5) {
    throw new Error(`Unsupported VTF version ${major}.${minor} (supported versions: 7.0-7.5)`);
  }
  const expectedHeader = minor >= 2 ? 80 : 63;
  const headerSize = buf.readUInt32LE(12);
  if (headerSize < expectedHeader || headerSize > buf.length) {
    throw new Error(`Invalid VTF header size ${headerSize} for version 7.${minor} (expected at least ${expectedHeader})`);
  }
  const width = buf.readUInt16LE(16);
  const height = buf.readUInt16LE(18);
  if (width === 0 || height === 0) throw new Error(`Invalid VTF dimensions ${width}x${height}`);
  const flags = buf.readUInt32LE(20);
  const frames = Math.max(1, buf.readUInt16LE(24));
  const highResFormat = buf.readUInt32LE(52);
  const mipCount = Math.max(1, buf.readUInt8(56));
  const lowResFormat = buf.readUInt32LE(57);
  const lowResWidth = buf.readUInt8(61);
  const lowResHeight = buf.readUInt8(62);
  // 7.2+ adds depth; 7.3+ adds a resource dictionary inside headerSize and 8 bytes of padding.
  const depth = minor >= 2 ? Math.max(1, buf.readUInt16LE(63)) : 1;
  if (minor >= 3 && headerSize < 80) {
    throw new Error(`Invalid VTF 7.${minor} header size ${headerSize} (expected at least 80)`);
  }
  if (!(VTF_SUPPORTED_FORMATS as readonly number[]).includes(highResFormat)) {
    throw formatError(highResFormat, 'high-res');
  }
  const faces = (flags & 0x4000) !== 0 ? 6 : 1;

  // The low-res thumbnail follows the header (and resource dictionary); high-res mips follow it,
  // stored smallest to largest, each mip holding frames x faces x depth slices.
  const lowResBytes =
    lowResFormat === 0xffffffff || lowResWidth === 0 || lowResHeight === 0
      ? 0
      : imageSize(lowResWidth, lowResHeight, lowResFormat, 'low-res');
  const mip0Offset =
    headerSize +
    lowResBytes +
    (() => {
      let skipped = 0;
      for (let mip = mipCount - 1; mip >= 1; mip--) {
        const w = Math.max(1, width >> mip);
        const h = Math.max(1, height >> mip);
        skipped += imageSize(w, h, highResFormat, 'high-res') * frames * faces * depth;
      }
      return skipped;
    })();
  const mip0Size = imageSize(width, height, highResFormat, 'high-res');
  if (mip0Offset + mip0Size > buf.length) {
    throw new Error(
      `Truncated VTF: mip 0 needs ${mip0Size} bytes at offset ${mip0Offset} but the buffer is ${buf.length} bytes`,
    );
  }
  const data = buf.subarray(mip0Offset, mip0Offset + mip0Size);
  const rgba =
    highResFormat === 13 || highResFormat === 14 || highResFormat === 15
      ? decodeDxt(data, width, height, highResFormat)
      : decodeUncompressed(data, width, height, highResFormat as 0 | 1 | 2 | 3 | 12);
  return { width, height, rgba };
}
