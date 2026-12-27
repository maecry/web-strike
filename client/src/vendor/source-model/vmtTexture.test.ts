import { describe, expect, it } from 'vitest';
import { normalizeVmtTexture, resolveVmtTextureUrl } from './vmtTexture';

describe('VMT texture path normalization', () => {
  it('maps .vtf to .webp and lowercases', () => {
    expect(normalizeVmtTexture('Models/Weapons/AK47.VTF')).toBe('models/weapons/ak47.webp');
    expect(normalizeVmtTexture('models/weapons/ak47.webp')).toBe('models/weapons/ak47.webp');
  });

  it('strips materials/ and converts backslashes', () => {
    expect(normalizeVmtTexture('materials\\models\\player\\ctm_sas_head')).toBe('models/player/ctm_sas_head.webp');
    expect(normalizeVmtTexture('MATERIALS/Models/Props/Awning')).toBe('models/props/awning.webp');
  });

  it('strips leading slashes (absolute-looking base textures)', () => {
    expect(normalizeVmtTexture('/models/weapons/awp')).toBe('models/weapons/awp.webp');
    expect(normalizeVmtTexture('\\materials\\metal\\door01.vtf')).toBe('metal/door01.webp');
  });

  it('resolves URLs under the VMT materials folder with the local fallback', () => {
    expect(resolveVmtTextureUrl('models/weapons/ak47', '/assets/local/materials/models/weapons/rif_ak47/ak47.vmt')).toBe(
      '/assets/local/materials/models/weapons/ak47.webp',
    );
    expect(resolveVmtTextureUrl('metal/door01', '/custom/materials/models/a/b.vmt')).toBe(
      '/custom/materials/metal/door01.webp',
    );
    expect(resolveVmtTextureUrl('materials\\metal\\door01', 'relative.vmt')).toBe(
      '/assets/local/materials/metal/door01.webp',
    );
  });
});
