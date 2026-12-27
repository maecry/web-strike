import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { openVPK } from './vpk';

interface FakeEntry {
  path: string;
  data: Buffer;
  preload?: number;
  archiveIndex: number;
  /** Offset inside the archive (or inside the embedded data section for 0x7fff). */
  offset: number;
  /** Overrides the CRC32 written to the tree (used to test mismatch handling). */
  crcOverride?: number;
}

function buildVpk(version: 1 | 2, entries: FakeEntry[], dataSection: Buffer): Buffer {
  const chunks: Buffer[] = [];
  const str = (s: string) => Buffer.from(`${s}\0`, 'utf8');
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n);
    return b;
  };
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0);
    return b;
  };

  // Group: extension -> path -> filename (no extension) -> entry
  const tree = new Map<string, Map<string, Map<string, FakeEntry>>>();
  for (const e of entries) {
    const slash = e.path.lastIndexOf('/');
    const dir = slash === -1 ? '' : e.path.slice(0, slash);
    const file = e.path.slice(slash + 1);
    const dot = file.lastIndexOf('.');
    const ext = dot === -1 ? '' : file.slice(dot + 1);
    const base = dot === -1 ? file : file.slice(0, dot);
    if (!tree.has(ext)) tree.set(ext, new Map());
    const paths = tree.get(ext)!;
    if (!paths.has(dir)) paths.set(dir, new Map());
    paths.get(dir)!.set(base, e);
  }
  for (const [ext, paths] of tree) {
    chunks.push(str(ext));
    for (const [dir, files] of paths) {
      chunks.push(str(dir));
      for (const [base, e] of files) {
        chunks.push(str(base));
        const preload = e.data.subarray(0, e.preload ?? 0);
        const rest = e.data.subarray(e.preload ?? 0);
        chunks.push(u32(e.data.length === 0 ? 0 : entryCrc(e, preload, rest)));
        chunks.push(u16(preload.length));
        chunks.push(u16(e.archiveIndex));
        chunks.push(u32(e.offset));
        chunks.push(u32(rest.length));
        chunks.push(u16(0xffff));
        chunks.push(preload);
      }
      chunks.push(str(''));
    }
    chunks.push(str(''));
  }
  chunks.push(str(''));

  const treeBuf = Buffer.concat(chunks);
  const header = Buffer.alloc(version === 1 ? 12 : 28);
  header.writeUInt32LE(0x55aa1234, 0);
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(treeBuf.length, 8);
  if (version === 2) {
    header.writeUInt32LE(dataSection.length, 12);
    // remaining v2 section sizes stay 0
  }
  return Buffer.concat([header, treeBuf, dataSection]);
}

function entryCrc(e: FakeEntry, preload: Buffer, rest: Buffer): number {
  if (e.crcOverride !== undefined) return e.crcOverride;
  return crc32(Buffer.concat([preload, rest]));
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ws-vpk-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('openVPK (synthetic)', () => {
  it('reads external archive entries with preload bytes and embedded entries (v1)', () => {
    const dir = tempDir();
    const files: FakeEntry[] = [
      { path: 'models/test/a.mdl', data: Buffer.from('IDST-hello'), preload: 4, archiveIndex: 0, offset: 0 },
      { path: 'scripts/root.txt', data: Buffer.from('embedded'), archiveIndex: 0x7fff, offset: 0 },
    ];
    // External entry carries 4 preload bytes, so only the tail lives in the archive.
    const archive0 = Buffer.from('-hello');
    const embedded = Buffer.from('embedded');
    const dirVpk = join(dir, 'pak01_dir.vpk');
    writeFileSync(dirVpk, buildVpk(1, files, embedded));
    writeFileSync(join(dir, 'pak01_000.vpk'), archive0);

    const vpk = openVPK(dirVpk);
    expect(vpk.list('').map((e) => e.path).sort()).toEqual(['models/test/a.mdl', 'scripts/root.txt']);
    expect(vpk.find('MODELS/TEST/A.MDL')?.path).toBe('models/test/a.mdl');
    expect(vpk.find('models/test/missing.mdl')).toBeUndefined();
    expect(vpk.find('models/test/a.mdl') && vpk.read(vpk.find('models/test/a.mdl')!).toString()).toBe('IDST-hello');
    expect(vpk.read(vpk.find('scripts/root.txt')!).toString()).toBe('embedded');
    expect(vpk.list('models/').map((e) => e.path)).toEqual(['models/test/a.mdl']);
  });

  it('reads v2 directories with embedded data', () => {
    const dir = tempDir();
    const embedded = Buffer.from('v2-data');
    const entries: FakeEntry[] = [
      { path: 'materials/x.vmt', data: Buffer.from('v2-data'), archiveIndex: 0x7fff, offset: 0 },
    ];
    const dirVpk = join(dir, 'pak01_dir.vpk');
    writeFileSync(dirVpk, buildVpk(2, entries, embedded));

    const vpk = openVPK(dirVpk);
    const entry = vpk.find('materials/x.vmt');
    expect(entry).toBeDefined();
    expect(vpk.read(entry!).toString()).toBe('v2-data');
  });

  it('rejects CRC mismatches and parent-directory paths', () => {
    const dir = tempDir();
    const embedded = Buffer.from('tampered');
    const bad: FakeEntry[] = [
      { path: 'scripts/bad.txt', data: Buffer.from('tampered'), archiveIndex: 0x7fff, offset: 0, crcOverride: 123 },
      { path: '../escape.txt', data: Buffer.from('tampered'), archiveIndex: 0x7fff, offset: 0 },
    ];
    const dirVpk = join(dir, 'pak01_dir.vpk');
    writeFileSync(dirVpk, buildVpk(1, bad, embedded));
    const vpk = openVPK(dirVpk);
    expect(() => vpk.read(vpk.find('scripts/bad.txt')!)).toThrow(/CRC/i);
    expect(() => vpk.read(vpk.find('../escape.txt')!)).toThrow(/\.\./);
  });

  it('throws an actionable error for non-VPK files and missing archives', () => {
    const dir = tempDir();
    const bogus = join(dir, 'pak01_dir.vpk');
    writeFileSync(bogus, 'not a vpk at all');
    expect(() => openVPK(bogus)).toThrow(/signature/i);
    expect(() => openVPK(join(dir, 'missing_dir.vpk'))).toThrow(/ENOENT|not found/i);

    const vpkPath = join(dir, 'good_dir.vpk');
    writeFileSync(
      vpkPath,
      buildVpk(1, [{ path: 'a/b.txt', data: Buffer.from('data'), archiveIndex: 3, offset: 0 }], Buffer.alloc(0)),
    );
    const vpk = openVPK(vpkPath);
    expect(() => vpk.read(vpk.find('a/b.txt')!)).toThrow(/good_003\.vpk/);
  });
});

const sourceDir = process.env.SOURCE_GAME_DIR;
const hasInstall = Boolean(sourceDir && sourceDir.length > 0);

describe.skipIf(!hasInstall)('openVPK (reference install)', () => {
  const vpkPath = join(sourceDir ?? '', 'pak01_dir.vpk');

  it('lists at least 15000 entries and finds ak47 viewmodel files', () => {
    const vpk = openVPK(vpkPath);
    expect(vpk.list('').length).toBeGreaterThanOrEqual(15000);
    const mdl = vpk.find('models/weapons/v_rif_ak47.mdl');
    const vvd = vpk.find('models/weapons/v_rif_ak47.vvd');
    expect(mdl).toBeDefined();
    expect(vvd).toBeDefined();
    const data = vpk.read(mdl!);
    expect(data.subarray(0, 4).toString('ascii')).toBe('IDST');
    expect(data.length).toBeGreaterThan(1000);
    expect(vpk.read(vvd!).length).toBeGreaterThan(1000);
  });

  it('finds ak47 weapon sounds', () => {
    const vpk = openVPK(vpkPath);
    const sounds = vpk.list('sound/weapons/ak47/');
    expect(sounds.length).toBeGreaterThan(0);
    expect(vpk.read(sounds[0]!).length).toBeGreaterThan(100);
  });
});
