// Sums raw and gzip sizes of the served files (generated/webroot + generated/assets + generated/data).
// Usage: node scripts/sizes.mjs [repoRoot]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = resolve(process.argv[2] ?? '.');
const dirs = ['generated/webroot', 'generated/assets', 'generated/data'];
const mb = (n) => (n / (1024 * 1024)).toFixed(1);

function walk(dir, onFile) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.keep') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, onFile);
    else if (entry.isFile()) onFile(full);
  }
}

let totalRaw = 0;
let totalGz = 0;
let totalFiles = 0;
for (const rel of dirs) {
  const dir = join(root, rel);
  if (!existsSync(dir)) {
    console.error(`sizes: missing ${rel} (run scripts/prepare.ps1 first)`);
    process.exit(1);
  }
  let raw = 0;
  let gz = 0;
  let files = 0;
  walk(dir, (file) => {
    const data = readFileSync(file);
    raw += data.length;
    gz += gzipSync(data, { level: 6 }).length;
    files++;
  });
  totalRaw += raw;
  totalGz += gz;
  totalFiles += files;
  console.log(`${rel}: ${files} files, ${mb(raw)} MB raw, ${mb(gz)} MB gzip`);
}
console.log(
  `served total: ${totalFiles} files, ${mb(totalRaw)} MB raw (${totalRaw} bytes), ${mb(totalGz)} MB gzip (${totalGz} bytes)`,
);
