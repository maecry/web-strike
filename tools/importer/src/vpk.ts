import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { crc32 } from 'node:zlib';

export interface VPKEntry {
  /** Lowercase forward-slash path inside the VPK, e.g. `models/weapons/v_rif_ak47.mdl`. */
  path: string;
  crc32: number;
  preloadBytes: number;
  archiveIndex: number;
  archiveOffset: number;
  entryLength: number;
  preload: Buffer;
}

export interface VPK {
  find(path: string): VPKEntry | undefined;
  list(prefix: string): VPKEntry[];
  read(entry: VPKEntry): Buffer;
}

const VPK_SIGNATURE = 0x55aa1234;
const EMBEDDED_ARCHIVE = 0x7fff;

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

function assertSafePath(path: string): void {
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.includes(':')) {
    throw new Error(`Refusing to read unsafe VPK path "${path}"`);
  }
  if (path.split('/').some((segment) => segment === '..' || segment === '.' || segment === '')) {
    throw new Error(`Refusing to read unsafe VPK path "${path}" (contains ".." or an empty segment)`);
  }
}

function archivePathFor(dirVpkPath: string, archiveIndex: number): string {
  const suffix = String(archiveIndex).padStart(3, '0');
  const dirMatch = /^(.*)_dir\.vpk$/i.exec(dirVpkPath);
  if (dirMatch) return `${dirMatch[1]}_${suffix}.vpk`;
  const vpkMatch = /^(.*)\.vpk$/i.exec(dirVpkPath);
  return vpkMatch ? `${vpkMatch[1]}_${suffix}.vpk` : `${dirVpkPath}_${suffix}.vpk`;
}

function readExact(fd: number, length: number, position: number, archivePath: string): Buffer {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, out, done, length - done, position + done);
    if (n <= 0) throw new Error(`Unexpected end of VPK archive ${archivePath} at offset ${position + done}`);
    done += n;
  }
  return out;
}

export function openVPK(dirVpkPath: string): VPK {
  let dirBuf: Buffer;
  try {
    dirBuf = readFileSync(dirVpkPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(`Cannot open VPK directory file "${dirVpkPath}": ${code ?? (err as Error).message}`);
  }
  if (dirBuf.length < 12) throw new Error(`Invalid VPK "${dirVpkPath}": file too small for a VPK header`);
  const signature = dirBuf.readUInt32LE(0);
  if (signature !== VPK_SIGNATURE) {
    throw new Error(
      `Invalid VPK "${dirVpkPath}": bad signature 0x${signature.toString(16)} (expected 0x${VPK_SIGNATURE.toString(16)})`,
    );
  }
  const version = dirBuf.readUInt32LE(4);
  let headerSize: number;
  if (version === 1) {
    headerSize = 12;
  } else if (version === 2) {
    if (dirBuf.length < 28) throw new Error(`Invalid VPK "${dirVpkPath}": truncated v2 header`);
    headerSize = 28;
  } else {
    throw new Error(`Unsupported VPK version ${version} in "${dirVpkPath}" (only v1 and v2 are supported)`);
  }
  const treeSize = dirBuf.readUInt32LE(8);
  const dataStart = headerSize + treeSize;
  if (dataStart > dirBuf.length) {
    throw new Error(
      `Invalid VPK "${dirVpkPath}": directory tree size ${treeSize} exceeds file size ${dirBuf.length}`,
    );
  }

  const entries = new Map<string, VPKEntry>();
  let pos = headerSize;
  const treeEnd = dataStart;
  const readCString = (): string => {
    const end = dirBuf.indexOf(0, pos);
    if (end === -1 || end >= treeEnd) {
      throw new Error(`Invalid VPK "${dirVpkPath}": unterminated directory string at offset ${pos}`);
    }
    const value = dirBuf.toString('utf8', pos, end);
    pos = end + 1;
    return value;
  };

  for (let ext = readCString(); ext !== ''; ext = readCString()) {
    for (let dir = readCString(); dir !== ''; dir = readCString()) {
      for (let base = readCString(); base !== ''; base = readCString()) {
        if (pos + 18 > treeEnd) {
          throw new Error(`Invalid VPK "${dirVpkPath}": truncated entry header at offset ${pos}`);
        }
        const entryCrc = dirBuf.readUInt32LE(pos);
        const preloadBytes = dirBuf.readUInt16LE(pos + 4);
        const archiveIndex = dirBuf.readUInt16LE(pos + 6);
        const archiveOffset = dirBuf.readUInt32LE(pos + 8);
        const entryLength = dirBuf.readUInt32LE(pos + 12);
        const terminator = dirBuf.readUInt16LE(pos + 16);
        pos += 18;
        if (terminator !== 0xffff) {
          throw new Error(
            `Invalid VPK "${dirVpkPath}": bad entry terminator 0x${terminator.toString(16)} at offset ${pos - 2}`,
          );
        }
        if (pos + preloadBytes > treeEnd) {
          throw new Error(`Invalid VPK "${dirVpkPath}": preload data for entry exceeds directory tree`);
        }
        const preload = dirBuf.subarray(pos, pos + preloadBytes);
        pos += preloadBytes;
        const fileName = ext === '' ? base : `${base}.${ext}`;
        const fullPath = normalizePath(dir === ' ' || dir === '' ? fileName : `${dir}/${fileName}`);
        entries.set(fullPath, {
          path: fullPath,
          crc32: entryCrc,
          preloadBytes,
          archiveIndex,
          archiveOffset,
          entryLength,
          preload,
        });
      }
    }
  }

  const sorted = [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    find(path: string): VPKEntry | undefined {
      return entries.get(normalizePath(path));
    },
    list(prefix: string): VPKEntry[] {
      const key = normalizePath(prefix);
      return sorted.filter((entry) => entry.path.startsWith(key));
    },
    read(entry: VPKEntry): Buffer {
      assertSafePath(entry.path);
      let data: Buffer;
      if (entry.archiveIndex === EMBEDDED_ARCHIVE) {
        const start = dataStart + entry.archiveOffset;
        const end = start + entry.entryLength;
        if (end > dirBuf.length) {
          throw new Error(
            `VPK entry "${entry.path}" points past the end of "${dirVpkPath}" (${start}+${entry.entryLength} > ${dirBuf.length})`,
          );
        }
        data = dirBuf.subarray(start, end);
      } else {
        const archivePath = archivePathFor(dirVpkPath, entry.archiveIndex);
        let fd: number;
        try {
          fd = openSync(archivePath, 'r');
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          throw new Error(
            `Missing VPK archive "${archivePath}" needed for entry "${entry.path}" (${code ?? (err as Error).message})`,
          );
        }
        try {
          const size = statSync(archivePath).size;
          if (entry.archiveOffset + entry.entryLength > size) {
            throw new Error(
              `VPK entry "${entry.path}" points past the end of "${archivePath}" (${entry.archiveOffset}+${entry.entryLength} > ${size})`,
            );
          }
          data = readExact(fd, entry.entryLength, entry.archiveOffset, archivePath);
        } finally {
          closeSync(fd);
        }
      }
      const full = entry.preloadBytes > 0 ? Buffer.concat([entry.preload, data]) : Buffer.from(data);
      if (entry.crc32 !== 0) {
        const actual = crc32(full) >>> 0;
        if (actual !== entry.crc32) {
          throw new Error(
            `CRC32 mismatch for VPK entry "${entry.path}": expected 0x${entry.crc32.toString(16)}, got 0x${actual.toString(16)}`,
          );
        }
      }
      return full;
    },
  };
}
