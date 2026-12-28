import sharp from 'sharp';
import { decodeVTF } from './vtf';

export const WEBP_QUALITY = 82;

/** Decodes a VTF's largest mip and encodes it as WebP, downscaling to fit maxSize x maxSize. */
export async function encodeVtfWebp(
  vtf: Buffer,
  maxSize: number,
  options: { opaque?: boolean } = {},
): Promise<{ data: Buffer; width: number; height: number; hasAlpha: boolean }> {
  const { width, height, rgba } = decodeVTF(vtf);
  const transparent = hasTransparency(rgba);
  const opaque = options.opaque ?? !transparent;
  let pipeline = sharp(rgba, { raw: { width, height, channels: 4 } }).resize(maxSize, maxSize, {
    fit: 'inside',
    withoutEnlargement: true,
  });
  if (opaque) pipeline = pipeline.removeAlpha();
  const { data, info } = await pipeline.webp({ quality: WEBP_QUALITY }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, hasAlpha: !opaque && transparent };
}

/** True when any pixel has alpha below 255; all-opaque textures skip WebP's alpha channel. */
function hasTransparency(rgba: Uint8Array): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) return true;
  }
  return false;
}
