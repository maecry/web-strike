/** Normalizes a VMT `$basetexture` value to the importer's WebP path relative to `materials/`. */
export function normalizeVmtTexture(baseTexture: string): string {
  let base = baseTexture.replace(/\\/g, '/').trim().replace(/^\/+/, '').toLowerCase();
  if (base.startsWith('materials/')) base = base.slice('materials/'.length);
  if (!base.endsWith('.vtf') && !base.endsWith('.webp')) base += '.vtf';
  return base.replace(/\.vtf$/, '.webp');
}

/** Resolves a VMT `$basetexture` to the public WebP URL under the VMT URL's materials folder. */
export function resolveVmtTextureUrl(baseTexture: string, vmtUrl: string): string {
  const normalized = normalizeVmtTexture(baseTexture);
  const lowerUrl = vmtUrl.toLowerCase();
  const materialsIndex = lowerUrl.lastIndexOf('/materials/');
  const basePath =
    materialsIndex === -1 ? '/assets/local/materials/' : vmtUrl.slice(0, materialsIndex + '/materials/'.length);
  return `${basePath}${normalized}`;
}
