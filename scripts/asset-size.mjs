// Reports raw and gzip sizes of served generated output: generated/webroot + generated/assets + generated/data.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(repoRoot, 'generated');
for (const dir of ['webroot', 'assets', 'data']) {
  if (!existsSync(join(root, dir))) {
    console.error(`Missing ${join(root, dir)}; run the importer and client build into generated/ first.`);
    process.exit(1);
  }
}

const groups = new Map();
let totalRaw = 0;
let totalGz = 0;

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs);
      continue;
    }
    const data = readFileSync(abs);
    const gz = gzipSync(data, { level: 9 }).length;
    totalRaw += data.length;
    totalGz += gz;
    const rel = relative(root, abs).split(sep);
    const key =
      rel[0] === 'webroot' ? 'webroot' : rel[0] === 'data' ? `data/${rel.slice(1, 2).join('/')}` : `assets/${rel.slice(1, 3).join('/')}`;
    const g = groups.get(key) ?? { files: 0, raw: 0, gz: 0 };
    g.files += 1;
    g.raw += data.length;
    g.gz += gz;
    groups.set(key, g);
  }
}

for (const dir of ['webroot', 'assets', 'data']) walk(join(root, dir));

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
for (const [key, g] of [...groups].sort((a, b) => b[1].gz - a[1].gz)) {
  console.log(`${key.padEnd(28)} ${String(g.files).padStart(4)} files  raw ${mb(g.raw).padStart(8)}  gzip ${mb(g.gz).padStart(8)}`);
}
console.log(`${'TOTAL (webroot+assets+data)'.padEnd(28)} ${' '.repeat(4)}        raw ${mb(totalRaw).padStart(8)}  gzip ${mb(totalGz).padStart(8)}`);
